/* =====================================================================
   routes/phone.js — connecting a business phone, and answering it
   ---------------------------------------------------------------------
   Two audiences in one file, deliberately separated below:

     the OWNER, in a browser, with a session   — the wizard
     the PROVIDER, calling our webhook          — the call itself

   The provider half never trusts anything in the request body to decide
   whose business a call belongs to. It looks up the number that was
   DIALLED, which only the carrier can set. Trusting a body field would
   let anyone route a call into anyone's agent.
===================================================================== */

const express = require('express');
const router = express.Router();
const db = require('../db');
const { canonicalBase, probeNoRedirect } = require('../public-url');
const agentLink = require('../agent-link');
const { requireAuth , verifyCarrierSignature } = require('../middleware');
const voice = require('../voice/connection');
const { createProvider } = require('../channels/voice-provider');

/* ---------------------------------------------------------------------
   THE OWNER'S WIZARD
--------------------------------------------------------------------- */

const carriers = require('../voice/carrier-rules');
const provisioning = require('../voice/provisioning');
/* In-progress calls, held in memory so the audio socket can find a call
   the instant it arrives — before the database write has landed. See
   voice/live-calls.js for why answering the carrier first matters. */
const liveCalls = require('../voice/live-calls');

/* =====================================================================
   THE NUMBER A CUSTOMER ACTUALLY DIALS
   ---------------------------------------------------------------------
   A connection can hold two numbers and they mean different things:

     phone_number   the business's OWN existing number, which they
                    forward to us. Null when they have not got one —
                    deliberately null rather than a placeholder, so an
                    invented number can never be mistaken for a real one.

     forward_to     the number we bought for the AI, which is what
                    callers reach when there is no existing number.

   Six messages read `phone_number` directly, and every one of them
   said "null" for the ordinary case of a business with no existing
   number. One of those was the instruction telling the owner to test
   their line — "Call null from a different phone now." The connection
   log read "First call received on null" at the exact moment the thing
   finally worked.

   Whichever number a customer would really dial, this returns it.
===================================================================== */
function dialledNumber(conn) {
  if (!conn) return null;
  return conn.phone_number || conn.forward_to || null;
}

/* For a message that must name a number and has none to name. */
function dialledOrUnknown(conn) {
  return dialledNumber(conn) || 'your AI number';
}

/* Who provides this number's service?

   Twilio's Lookup API returns carrier and line type. Without credentials
   we do not guess — we ask. Guessing "AT&T" from an area code would be
   worse than useless, because AT&T wireless and AT&T landline need
   different codes. */
async function lookupCarrier(e164) {
  /* Telnyx has its own lookup, and it is cheaper — $0.0015 a query
     against Twilio's $0.005. Routed through the provider so the carrier
     in use answers its own question, rather than always asking Twilio
     even when Twilio is not the carrier (which would mean paying Twilio
     for a Telnyx deployment, and failing outright if the Twilio
     credentials were removed). */
  if ((process.env.VOICE_PROVIDER || 'telnyx').toLowerCase() === 'telnyx') {
    try {
      const { createProvider } = require('../channels/voice-provider');
      const p = createProvider('telnyx', { apiKey: process.env.TELNYX_API_KEY });
      const r = await p.lookupCarrier(e164);
      if (r && r.carrierName) {
        /* THE SHAPE MATTERS AS MUCH AS THE ANSWER.

           This returned { carrier, line }. The caller reads `.known` and
           `.lineType`, so the carrier was looked up, paid for, returned
           — and silently thrown away. Every customer got the generic
           forwarding code instead of the exact one for their carrier,
           and nothing in any log said so.

           Same keys as the Twilio branch now, so the caller cannot tell
           which carrier answered. */
        return {
          known: true,
          carrier: r.carrierName,
          lineType: r.lineType === 'mobile' ? carriers.LINE.MOBILE
            : r.lineType === 'landline' ? carriers.LINE.LANDLINE
            : r.lineType === 'voip' ? carriers.LINE.VOIP
            : carriers.LINE.UNKNOWN,
        };
      }
    } catch (err) {
      /* A failed lookup is not fatal: a generic forwarding code works on
         most carriers, so the customer is not blocked. */
      console.warn('[phone] Telnyx carrier lookup failed:', err.message);
    }
    return { known: false, carrier: null, lineType: carriers.LINE.UNKNOWN, reason: 'lookup_failed' };
  }

  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!sid || !token) return { known: false, reason: 'no_lookup_configured' };

  const base = process.env.TWILIO_LOOKUP_BASE || 'https://lookups.twilio.com/v2';
  try {
    const res = await fetch(`${base}/PhoneNumbers/${encodeURIComponent(e164)}?Fields=line_type_intelligence`, {
      headers: { Authorization: 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64') },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { known: false, reason: 'lookup_failed' };
    const d = await res.json();
    const lti = d.line_type_intelligence || {};
    const type = String(lti.type || '').toLowerCase();

    /* Twilio's vocabulary mapped onto ours. "fixedVoip" and
       "nonFixedVoip" both mean a system with a dashboard, not a handset
       with a keypad — a different instruction entirely. */
    const lineType =
      type === 'mobile' ? carriers.LINE.MOBILE
      : type === 'landline' ? carriers.LINE.LANDLINE
      : /voip/.test(type) ? carriers.LINE.VOIP
      : carriers.LINE.UNKNOWN;

    return {
      known: !!lti.carrier_name,
      carrier: lti.carrier_name || null,
      lineType,
      raw: type || null,
    };
  } catch {
    return { known: false, reason: 'lookup_error' };
  }
}

/* Step 1–2: what can this number actually do? */
router.post('/check-number', requireAuth, async (req, res) => {
  const raw = String(req.body?.phoneNumber || '').trim();
  if (raw.replace(/\D/g, '').length < 7) {
    return res.status(400).json({ error: 'That does not look like a phone number.' });
  }
  const e164 = voice.normalise(raw);
  const options = voice.availableMethods(raw);

  /* Try to identify the service. If we can, the customer gets the
     exact code for THEIR carrier. If we cannot, they pick from a list
     — which is slower for them and correct, rather than fast and
     wrong. */
  const detected = await lookupCarrier(e164);
  const rule = detected.known
    ? carriers.findRule({ carrier: detected.carrier, lineType: detected.lineType })
    : null;

  res.json({
    phoneNumber: e164,
    ...options,
    detected: {
      carrier: detected.carrier || null,
      lineType: detected.lineType || 'unknown',
      identified: !!rule,
    },
    /* Named so nobody mistakes it for a finished instruction — the AI
       number is only known once the connection is created. */
    carrierRuleId: rule ? rule.id : null,
    needsProviderChoice: !rule,
    providerOptions: rule ? null : carriers.pickerOptions(),
  });
});

/* If we could not identify them, they tell us. */
router.get('/providers', requireAuth, (req, res) => {
  res.json({ providers: carriers.pickerOptions() });
});

/* Step 3: start the connection and hand back what to do. */
router.post('/connect/:agentId', requireAuth, async (req, res) => {
  {
    /* Asked about THIS AI employee: a plan belongs to an employee, so
       all three ways in have to ask the same question about the same
       employee, or an uncovered one reaches a channel by whichever
       route was left asking about the account. */
    const denied = require('../plan-guard').checkChannel(req.userId, 'phone', req.params.agentId);
    if (denied) return res.status(denied.status).json(denied.body);
  }
  const { agentId } = req.params;
  const agent = db.getAgentById(agentId, req.userId);
  if (!agent) return res.status(404).json({ error: 'Agent not found.' });

  const method = String(req.body?.method || '');
  const phoneNumber = String(req.body?.phoneNumber || '');
  if (!Object.values(voice.METHODS).includes(method)) {
    return res.status(400).json({ error: 'Choose how you want to connect.' });
  }

  /* Taking a brand-new number needs no existing one. Forwarding does,
     because their line is the thing being forwarded. */
  const country = String(req.body?.country || 'US').toUpperCase();
  if (!phoneNumber && method !== voice.METHODS.PROVISIONED) {
    return res.status(400).json({ error: 'Enter the phone number your customers already call.' });
  }

  /* §12 IDEMPOTENCY.

     Someone clicks Connect, nothing seems to happen, they click again.
     Four times. Without this we would buy four phone numbers and bill
     ourselves for all of them — and the customer would end up with
     three orphaned connections nobody is watching.

     An existing live connection for the same business and number is
     RETURNED, not duplicated. */
  const normalised = phoneNumber ? voice.normalise(phoneNumber) : null;
  const existing = db.listPhoneConnections(req.userId).find(x => {
    if (x.agent_id !== agentId) return false;
    /* With no existing number to match on, the agent already having a
       provisioned connection IS the duplicate — otherwise clicking
       twice would buy a second number, which is exactly what the
       idempotency rule below exists to prevent. */
    if (!normalised) return x.connection_method === voice.METHODS.PROVISIONED;
    return x.phone_number === normalised;
  });

  /* =====================================================================
     THE AGENT MAY ALREADY OWN A NUMBER, BOUGHT WHEN IT WAS CREATED
     ---------------------------------------------------------------------
     Every new AI employee now has a number bought and attached as part
     of being created. So by the time somebody presses Connect to set up
     FORWARDING from their existing business line, the line to forward TO
     already exists and is already paid for.

     Without this, forwarding would not match that connection — it
     matches on the business's own number, which an auto-bought
     connection does not have — and a SECOND number would be bought and
     billed every month for the same employee. The customer would also
     be given forwarding instructions pointing at the new number while
     the first one sat answering nobody.

     So the existing connection is ADOPTED: their number and carrier are
     written onto it and the number it already owns becomes the one they
     forward to. Nothing is bought.
  ===================================================================== */
  const adoptable = (!existing && normalised && method === voice.METHODS.FORWARDING)
    ? db.listPhoneConnections(req.userId).find(x =>
      x.agent_id === agentId && x.forward_to && !x.phone_number)
    : null;

  if (adoptable) {
    adoptable.phone_number = normalised;
    adoptable.connection_method = voice.METHODS.FORWARDING;

    const wantedRuleId = String(req.body?.carrierRuleId || '');
    let adoptRule = wantedRuleId ? carriers.ruleById(wantedRuleId) : null;
    let adoptDetected = null;
    if (!adoptRule) {
      adoptDetected = await lookupCarrier(normalised);
      if (adoptDetected.known) {
        adoptRule = carriers.findRule({ carrier: adoptDetected.carrier, lineType: adoptDetected.lineType });
      }
    }
    if (adoptRule) {
      adoptable.carrier = adoptRule.carrier;
      adoptable.carrier_rule_id = adoptRule.id;
      adoptable.service = adoptRule.service;
    }
    await db.savePhoneConnection(adoptable);

    await db.logIntegrationEvent(agentId, {
      channel: 'phone', type: 'connection_started', ok: true,
      detail: `forwarding ${normalised} to the number this employee already owns `
        + `(${adoptable.forward_to})${adoptRule ? ' via ' + adoptRule.carrier : ''}`,
    });

    return res.json({
      connectionId: adoptable.id,
      status: adoptable.status,
      phoneNumber: adoptable.phone_number,
      aiNumber: adoptable.forward_to,
      detectedCarrier: adoptDetected && adoptDetected.known
        ? { carrier: adoptDetected.carrier, lineType: adoptDetected.lineType }
        : null,
      instructions: adoptRule
        ? carriers.buildInstructions(adoptRule, adoptable.forward_to)
        : voice.setupInstructions(adoptable),
      carrierKnown: !!adoptRule,
      confidence: adoptRule ? adoptRule.confidence : 'UNKNOWN',
      providerOptions: adoptRule ? null : carriers.pickerOptions(),
      /* Said plainly, because it is the difference between one monthly
         charge and two. */
      reusedOwnNumber: true,
    });
  }

  if (existing) {
    const priorRule = existing.carrier_rule_id ? carriers.ruleById(existing.carrier_rule_id) : null;
    return res.json({
      connectionId: existing.id,
      status: existing.status,
      phoneNumber: existing.phone_number,
      aiNumber: existing.forward_to,
      instructions: priorRule
        ? carriers.buildInstructions(priorRule, existing.forward_to)
        : voice.setupInstructions(existing),
      carrierKnown: !!priorRule,
      confidence: priorRule ? priorRule.confidence : 'UNKNOWN',
      reused: true,          // nothing new was provisioned
    });
  }

  let conn;
  try {
    conn = voice.newConnection({ businessId: req.userId, agentId, phoneNumber, method, country });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  /* For forwarding we need a number for them to forward TO. For a
     provisioned number we buy one. Either way the customer never sees a
     provider, a credential, or an API. */
  if (method === voice.METHODS.PROVISIONED || method === voice.METHODS.FORWARDING) {
    /* BUY THIS BUSINESS ITS OWN NUMBER.

       Previously everyone was handed the same PLATFORM_VOICE_NUMBER, so
       two businesses forwarded to one line and the only thing telling
       their calls apart was the dialled number — which breaks the
       moment someone forwards from a number we do not have on file.

       Their own area code is tried first, because a local-looking
       number is one a customer trusts when they see it in the
       forwarding instructions. */
    /* THE ADDRESS MUST REACH US, NOT REDIRECT.
       ----------------------------------------------------------------
       Telnyx fetches call instructions from this address. If it gets a
       redirect instead of a TeXML document, the caller hears Telnyx's
       own "We are sorry. An application error has occurred." and the
       call ends — which is exactly what an owner reported, on a site
       whose bare domain 307-redirects to its www address.

       Resolved through the redirect here for the same reason it is for
       Fiwano: handing a carrier an address that redirects means every
       call fails while everything looks configured. */
    const resolved = await canonicalBase(req).catch(() => null);
    const base = (resolved && resolved.base)
      || (process.env.PUBLIC_BACKEND_URL || '').replace(/\/$/, '');
    if (!base) {
      /* SAY WHICH SETTING, IN THE LOG AT LEAST.

         A customer reported that typing their number "does not buy a
         number from Telnyx and the whole flow does not work". Two
         different settings produce that, and this one answered with
         "This platform is not fully configured. Please contact
         support." — which named nothing, logged nothing, and left the
         owner of the deployment with no way to tell this apart from a
         missing carrier key. The customer still gets a calm message;
         the operator now gets the variable. */
      console.error('[phone] PUBLIC_BACKEND_URL is not set, so no number can be bought: '
        + 'a number is useless until the carrier has an address to send calls to. '
        + 'Set PUBLIC_BACKEND_URL to your https domain and redeploy.');
      return res.status(503).json({
        error: 'We cannot set up phone calls yet because this platform is still being configured. Please contact support.',
        code: 'public_url_unset',
      });
    }

    const got = await provisioning.provisionNumberFor({
      businessNumber: conn.phone_number,
      webhookBase: base,
      /* BEFORE BUYING, REUSE WHAT THIS ACCOUNT ALREADY PAYS FOR.

         A free hosting plan throws the database away on every deploy, so
         the record of a bought number disappears while the number keeps
         being billed on Telnyx. Buying again each time leaves a trail of
         paid-for numbers answering nobody.

         This answers "is any business here already using that number?".
         It must be exact: a wrong "no" would hand a working number to a
         second business and break the first one's phone line. */
      isNumberInUse: (e164) => !!db.findConnectionByNumber(e164)
        || !!db.findConnectionByAiNumber?.(e164),
      log: (m) => console.log(`[provision] ${m}`),
    });

    if (got.ok) {
      conn.forward_to = got.number;
      conn.provider_number_id = got.providerNumberId;
      conn.number_is_local = !!got.local;
      conn.number_area_code = got.areaCode || null;
      await db.logIntegrationEvent(agentId, {
        channel: 'phone', type: 'number_provisioned', ok: true,
        detail: `${got.number}${got.local ? ' (same area code)' : ''}`,
      });
    } else if (process.env.PLATFORM_VOICE_NUMBER) {
      /* Fall back to the shared number rather than failing setup. It is
         worse than a dedicated number but far better than a customer
         who cannot connect at all, and the log says which happened. */
      /* ONLY IF NOBODY ELSE IS ALREADY USING IT.

         Call minutes are billed per business and counted from the number
         that was dialled, so two businesses on one number means one is
         charged for the other's calls — and neither could tell. What was
         a routing inconvenience became a billing error the moment
         minutes were metered. The second business gets an honest
         refusal instead of a quietly wrong bill. */
      const inUse = db.findConnectionByNumber(process.env.PLATFORM_VOICE_NUMBER);
      if (inUse && inUse.agent_id !== conn.agent_id) {
        console.error(`[provision] refused to share ${process.env.PLATFORM_VOICE_NUMBER}: already used by ${inUse.agent_id}.`);
        return res.status(503).json({
          error: 'We could not get a phone number for your AI just now. Please try again shortly, or contact support.',
          code: 'no_number_available',
          hint: got.error,
        });
      }
      conn.forward_to = process.env.PLATFORM_VOICE_NUMBER;
      conn.provider_number_id = process.env.PLATFORM_VOICE_NUMBER_SID || null;
      conn.number_is_shared = true;
      console.warn(`[provision] fell back to the shared number for ${dialledOrUnknown(conn)}: ${got.error}`);
    } else {
      /* PUT THE CARRIER'S OWN REASON WHERE THE OPERATOR WILL SEE IT.

         The customer gets a calm message with no provider names in it.
         The person who can actually fix this is reading the server log,
         and until now that log held only the same vague sentence the
         customer saw — so the one useful fact, the carrier's own
         refusal, existed nowhere. */
      if (got.operatorFix) {
        console.error(`[provision] could not buy a number for ${dialledOrUnknown(conn)}: ${got.operatorFix}`);
      }
      await db.logIntegrationEvent(agentId, {
        channel: 'phone', type: 'number_provision_failed', ok: false,
        detail: got.operatorFix || got.error,
      });
      return res.status(503).json({
        error: got.error,
        code: got.code,
        /* The diagnosis travels with the refusal, so an owner who is
           also the operator — which, on a platform this size, is
           usually the same person — does not have to go and find the
           log to learn what to do. It names no credential. */
        operatorFix: got.operatorFix || null,
      });
    }
  }

  /* The carrier-specific instruction. Either we identified them, or
     they told us which provider they use. Only then do we produce a
     code — a generic one would be wrong for roughly half of US mobile
     customers and would fail without any error they could see. */
  const ruleId = String(req.body?.carrierRuleId || '');
  /* THE CARRIER IS DETECTED HERE TOO, NOT ONLY IN /check-number.

     This route used the rule the browser passed in, and nothing else.
     If the page had not called /check-number first — or the customer
     skipped the picker — the reply fell back to a generic "*72", which
     is right for most US carriers and wrong for the rest. The owner
     then dialled a code their carrier does not use and nothing
     happened, with nothing to explain why.

     So: use the rule they chose if they chose one; otherwise ask Twilio
     who the carrier is and use the exact code for it. */
  let rule = ruleId ? carriers.ruleById(ruleId) : null;
  let detectedCarrier = null;
  if (!rule) {
    detectedCarrier = await lookupCarrier(conn.phone_number);
    if (detectedCarrier.known) {
      rule = carriers.findRule({ carrier: detectedCarrier.carrier, lineType: detectedCarrier.lineType });
    }
  }
  if (rule) {
    conn.carrier = rule.carrier;
    conn.carrier_rule_id = rule.id;
    conn.service = rule.service;
  }
  await db.savePhoneConnection(conn);

  await db.logIntegrationEvent(agentId, {
    channel: 'phone', type: 'connection_started', ok: true,
    detail: `${method} for ${dialledOrUnknown(conn)}${rule ? ' via ' + rule.carrier : ''}`,
  });

  const carrierInstructions = rule ? carriers.buildInstructions(rule, conn.forward_to) : null;

  res.json({
    connectionId: conn.id,
    status: conn.status,
    phoneNumber: conn.phone_number,
    aiNumber: conn.forward_to,
    /* What we worked out, so the page can say "we detected Verizon"
       rather than leaving the owner guessing whether the code is theirs. */
    detectedCarrier: detectedCarrier && detectedCarrier.known
      ? { carrier: detectedCarrier.carrier, lineType: detectedCarrier.lineType }
      : null,
    /* Carrier-specific when we know the carrier; the generic fallback
       only when we genuinely do not, and it says so. */
    instructions: carrierInstructions || voice.setupInstructions(conn),
    carrierKnown: !!rule,
    confidence: rule ? rule.confidence : 'UNKNOWN',
    providerOptions: rule ? null : carriers.pickerOptions(),
  });
});

/* Step 4: they say they have done it; we wait for a real call. */
router.post('/:connectionId/verify', requireAuth, async (req, res) => {
  const conn = db.getPhoneConnection(req.params.connectionId, req.userId);
  if (!conn) return res.status(404).json({ error: 'Connection not found.' });

  conn.status = voice.STATUS.VERIFYING;
  await db.savePhoneConnection(conn);
  res.json({
    ok: true,
    status: conn.status,
    /* Verification is a real call, not a button. Marking it active
       because someone clicked would mean discovering it never worked
       when a customer calls. */
    next: `Call ${dialledOrUnknown(conn)} from a different phone now. This page will update when the call reaches us.`,
  });
});

/* =====================================================================
   "WHY DOES MY NUMBER NOT WORK?" — answered before the next call
   ---------------------------------------------------------------------
   An owner called their number and heard an announcement about an
   application error. That is Telnyx's own message, played when it
   cannot get a valid TeXML document from the address on its
   application — and there was nothing on any screen here to say so.

   Everything checkable is checked, and the one thing no API can
   confirm is stated. The most common cause is first: an address that
   redirects, which a carrier will not follow.
===================================================================== */
router.get('/readiness/:agentId', requireAuth, async (req, res) => {
  const agent = db.getAgentById(req.params.agentId, req.userId);
  if (!agent) return res.status(404).json({ error: 'Agent not found.' });

  const LEVEL = { BLOCKER: 'blocker', WARNING: 'warning', OK: 'ok' };
  const findings = [];
  const add = (level, title, detail, fix) => findings.push({ level, title, detail, fix: fix || null });

  const configured = (process.env.PUBLIC_BACKEND_URL || '').trim().replace(/\/+$/, '');
  const resolved = await canonicalBase(req).catch(() => null);
  const base = (resolved && resolved.base) || configured;
  const voiceUrl = base ? `${base}/api/phone/incoming` : null;

  /* 1. The address Telnyx fetches instructions from. */
  if (!base) {
    add(LEVEL.BLOCKER, 'This site does not know its own public address',
      'Telnyx has nowhere to fetch call instructions from, so no call can be answered.',
      'Set PUBLIC_BACKEND_URL to this site\'s address and redeploy.');
  } else {
    if (resolved && resolved.redirected && resolved.from) {
      add(LEVEL.WARNING, 'This site answers on two addresses, and one redirects',
        `${resolved.from} redirects to ${resolved.base} (HTTP ${resolved.status || '3xx'}). `
        + 'A carrier will not follow a redirect, so a number pointed at the redirecting address '
        + 'fails every call — the caller hears Telnyx say an application error has occurred.',
        `Calls are now pointed at ${resolved.base}. Setting PUBLIC_BACKEND_URL to it makes that permanent.`);
    }

    const probe = await probeNoRedirect(voiceUrl).catch(() => null);
    if (probe && probe.ok) {
      /* A 403 is the right answer to an UNSIGNED probe — but it is
         also exactly what a real call gets when the public key is
         missing, which is why that is checked separately above. Saying
         only "reachable" here would have hidden the real fault. */
      add(LEVEL.OK, 'Telnyx can reach this site for call instructions',
        `A request to ${voiceUrl} reached this server (HTTP ${probe.status}). `
        + (probe.status === 403
          ? 'A refusal is expected for this unsigned test — but a REAL call is refused the same '
            + 'way if TELNYX_PUBLIC_KEY is missing, so check that line too.'
          : 'A refusal here is expected and correct: an unsigned request is not a real call.'));
    } else if (probe && probe.reason === 'redirect') {
      add(LEVEL.BLOCKER, 'The address Telnyx uses redirects, so calls cannot be answered',
        `${voiceUrl} answers HTTP ${probe.status}${probe.location ? ` pointing at ${probe.location}` : ''}. `
        + 'Telnyx does not follow redirects, so it never receives call instructions and the caller '
        + 'hears an application error.',
        'Set PUBLIC_BACKEND_URL to the address this site actually serves on — the one that does not '
        + 'redirect — then redeploy and press Check again.');
    } else {
      add(LEVEL.WARNING, 'This site could not be reached from inside itself',
        (probe && probe.error) || 'The check did not complete.',
        'Some hosts refuse a request a service makes to its own address. This may be nothing — '
        + 'if calls work, ignore it.');
    }
  }

  /* 1c. CAN WE PROVE A CALL WEBHOOK IS REALLY FROM TELNYX?
     ------------------------------------------------------------------
     This is the single most likely reason a call is answered and then
     goes silent, and it had no check at all.

     Telnyx signs every call webhook with Ed25519. Without the public
     key we refuse the webhook — correctly: a call we cannot verify is
     one anybody who found the address could fake, spending the
     business's minutes and putting words in its mouth. But the refusal
     is a 403 and a line in a server log, so from the outside the
     number simply does not work. Telnyx gets no instructions, and the
     caller hears silence or Telnyx's own error announcement.

     Checkable without touching the network, so it belongs here. */
  const provider = (process.env.VOICE_PROVIDER || 'telnyx').toLowerCase();
  if (provider === 'telnyx') {
    if (!String(process.env.TELNYX_PUBLIC_KEY || '').trim()) {
      add(LEVEL.BLOCKER, 'TELNYX_PUBLIC_KEY is not set, so every call is refused',
        'Telnyx signs each call webhook, and without its public key this server cannot tell a '
        + 'real call from a forged one — so it refuses them all. Telnyx then gets no instructions '
        + 'and the caller hears silence or an error announcement. Nothing else about your setup '
        + 'needs to change.',
        'In the Telnyx portal go to Account → Keys and copy the Public Key. Add it in Render as '
        + 'TELNYX_PUBLIC_KEY, then redeploy.');
    } else {
      add(LEVEL.OK, 'Call webhooks can be verified',
        'TELNYX_PUBLIC_KEY is set, so a real call can be told apart from a forged one.');
    }

    if (!String(process.env.TELNYX_API_KEY || '').trim()) {
      add(LEVEL.BLOCKER, 'TELNYX_API_KEY is not set',
        'Without it no number can be bought or pointed at this site.',
        'In the Telnyx portal go to Account → Keys, create an API key (it starts with KEY), and '
        + 'add it in Render as TELNYX_API_KEY.');
    }
  }

  /* 2. Is a number actually pointed at us, at the RIGHT address? */
  const connections = db.listPhoneConnections(req.userId)
    .filter(c => c.agent_id === req.params.agentId);
  const live = connections.find(c => c.status === 'active');
  if (!live) {
    add(LEVEL.BLOCKER, 'No phone number is connected to this AI employee',
      'There is nothing for a caller to reach.',
      'Press Connect on the Phone channel.');
  } else {
    add(LEVEL.OK, 'A number is connected', `Calls to ${dialledOrUnknown(live)} come here.`);

    /* RE-POINT A NUMBER BOUGHT WHEN THE ADDRESS WAS DIFFERENT.
       ----------------------------------------------------------------
       The number carries whatever address was configured the day it
       was bought. If that address redirects — or the site has moved
       since — every call fails with Telnyx's application-error
       announcement, and buying another number would not help. So the
       carrier is re-pointed at the working address, which is a free
       configuration change, not a purchase. */
    /* A NUMBER THIS SERVER DID NOT BUY CANNOT BE RE-POINTED FOR YOU.
       ----------------------------------------------------------------
       During testing an existing Telnyx number is usually attached by
       hand rather than bought through this site, so there is no
       provider id on file and the automatic re-point below is skipped.
       It used to be skipped SILENTLY — the check reported everything
       healthy while the number still pointed somewhere else, and every
       call was answered by Telnyx and then dropped.

       There is nothing to fix on this server in that case, so this
       hands over the one address that has to be set by hand. */
    if (voiceUrl && !live.provider_number_id) {
      add(LEVEL.WARNING, 'This number was attached by hand, so its address must be set by hand',
        'This site did not buy this number, so it has no way to re-point it for you. If the '
        + 'number does not fetch its call instructions from the exact address below, Telnyx '
        + 'answers the call, gets nothing it understands, and the caller hears silence or an '
        + 'application-error announcement before the line drops.',
        `In the Telnyx portal open the TeXML Application this number uses and set its Webhook URL `
        + `to exactly ${voiceUrl} — with https, no trailing slash, and the same hostname shown `
        + 'here (a redirecting address fails, because carriers do not follow redirects). Set the '
        + 'HTTP method to POST.');
    }

    if (voiceUrl && live.provider_number_id && live.voice_url !== voiceUrl) {
      const aimed = await provisioning.pointAtUs({
        providerNumberId: live.provider_number_id,
        webhookBase: base,
      }).catch(err => ({ ok: false, error: err.message }));

      if (aimed && aimed.ok) {
        /* Recorded on the connection so the next check knows it is
           already right and does not call the carrier again. An
           existing number has no voice_url on file, so it is
           re-pointed once and then left alone. */
        await db.savePhoneConnection({ ...live, voice_url: voiceUrl }).catch(() => {});
        await db.logIntegrationEvent(req.params.agentId, {
          channel: 'phone', provider: 'telnyx', type: 'voice_url_repointed', ok: true,
          detail: `Calls were pointed at ${live.voice_url || 'an older address'}, which is not the `
            + `address this site answers on. Telnyx now fetches call instructions from ${voiceUrl}.`,
        }).catch(() => {});
        add(LEVEL.OK, 'The number has been re-pointed at the working address',
          `Telnyx now fetches call instructions from ${voiceUrl}. Try the call again.`);
      } else if (aimed) {
        add(LEVEL.BLOCKER, 'The number is pointed at the wrong address and could not be corrected',
          `It fetches call instructions from ${live.voice_url || 'an older address'}, not ${voiceUrl}. `
          + `Telnyx refused the change: ${aimed.error}`,
          'Check TELNYX_API_KEY is set and valid, then press Check again.');
      }
    }
  }

  /* 3. Is the AI employee there to answer? */
  const online = agentLink.isOnline(req.params.agentId);
  if (online) {
    add(LEVEL.OK, 'Your AI employee is connected', 'It can answer a call.');
  } else {
    add(LEVEL.BLOCKER, 'Your AI employee is not connected',
      'The call would be answered and then have nobody to talk to, because the AI runs on your '
      + 'own computer and reaches this site through a connection it opens outward.',
      'Open the Hire Alien app on that computer, choose this AI employee and press Start.');
  }

  /* 3.5 WILL THE VOICE MODEL ACTUALLY ANSWER?
     ------------------------------------------------------------------
     The hop that was broken, and the only one no check could see. A
     call reached the carrier, the carrier reached us, we reached the
     AI employee — and then OpenAI refused the voice connection at the
     handshake, which the caller heard as silence followed by the line
     dropping.

     This asks OpenAI the same question a real call asks, and hangs up
     as soon as it is answered. Nothing is billed: billing starts with
     audio, and no audio is sent. */
  try {
    const { preflightVoiceModel } = require('../voice/realtime-bridge');
    /* The connection record carries the business the call is billed to;
       an agent with no number yet falls back to its owner, which is the
       same thing for a single-business account. */
    const businessId = (live && live.business_id) || agent.businessId || req.userId;
    const aiSettings = db.getAiSettings(businessId);
    const voiceKey = aiSettings && aiSettings.managedAiEnabled
      ? process.env.MANAGED_AI_KEY
      : (agent.aiKeyForVoice || null);

    const pre = await preflightVoiceModel({ apiKey: voiceKey });

    if (pre.ok) {
      add(LEVEL.OK, 'The voice model will answer', pre.detail);
    } else if (pre.reason === 'timeout') {
      add(LEVEL.WARNING, 'OpenAI did not answer in time when asked just now', pre.detail,
        'Press Check again. If it keeps timing out, the server cannot reach api.openai.com.');
    } else {
      add(LEVEL.BLOCKER, 'OpenAI will not accept a voice call on this account', pre.detail,
        pre.status === 403 || pre.status === 401
          ? 'Open platform.openai.com → Settings → Billing and make sure the account has a '
            + 'payment on it, then check OPENAI_API_KEY / MANAGED_AI_KEY in Render.'
          : 'Press Check again, and if it persists check MANAGED_AI_KEY in Render.');
      await db.logIntegrationEvent(req.params.agentId, {
        channel: 'phone', provider: 'openai', type: 'voice_model_preflight', ok: false,
        detail: pre.detail,
      }).catch(() => {});
    }
  } catch (err) {
    add(LEVEL.WARNING, 'The voice model could not be checked',
      'This check failed to run: ' + err.message,
      'It does not mean calls are broken. Press Check again.');
  }

  /* 4. What no check can see. */
  add(LEVEL.WARNING, 'A sleeping free-tier site cannot answer the first call',
    'On Render\'s free plan the site sleeps after 15 minutes and takes about a minute to wake. '
    + 'Telnyx waits about two seconds for call instructions, so the first call after a quiet spell '
    + 'fails even when everything is configured correctly.',
    'Open the site in a browser and wait for it to load, then call within 15 minutes — or move to '
    + 'a paid plan before a real customer calls.');

  const blockers = findings.filter(f => f.level === LEVEL.BLOCKER);
  await db.logIntegrationEvent(req.params.agentId, {
    channel: 'phone', provider: 'telnyx', type: 'readiness_check', ok: blockers.length === 0,
    detail: blockers.length === 0
      ? 'Checked: nothing found that would stop a call being answered.'
      : `Checked: ${blockers.length} thing(s) would stop a call being answered.`,
  }).catch(() => {});

  res.json({
    provider: 'telnyx',
    channel: 'phone',
    ready: blockers.length === 0,
    blockers: blockers.length,
    findings,
    voiceUrl,
    configuredAddress: configured || null,
    workingAddress: base || null,
  });
});

router.get('/status/:agentId', requireAuth, (req, res) => {
  const agent = db.getAgentById(req.params.agentId, req.userId);
  if (!agent) return res.status(404).json({ error: 'Agent not found.' });

  const connections = db.listPhoneConnections(req.userId)
    .filter(c => c.agent_id === req.params.agentId);

  res.json({
    /* WHETHER PHONE IS AVAILABLE IS NOT WHETHER A SHARED NUMBER EXISTS.

       This read PLATFORM_VOICE_NUMBER, which stopped meaning anything
       when each business started getting its own number bought for it;
       that variable is now only an emergency fallback. A correctly
       configured Telnyx deployment therefore reported phone as
       unavailable. What actually decides it is whether the carrier can
       be reached and an address exists to send calls to. */
    available: !!(provisioning.platformProvider() && process.env.PUBLIC_BACKEND_URL)
      || !!process.env.PLATFORM_VOICE_NUMBER,
    connections: connections.map(c => ({
      id: c.id,
      phoneNumber: c.phone_number,
      country: c.country,
      method: c.connection_method,
      status: c.status,
      verified: c.verification_status === 'verified',
      verifiedAt: c.verified_at,
      forwardTo: c.forward_to,
      settings: c.settings,
      instructions: c.status === voice.STATUS.AWAITING_SETUP ? voice.setupInstructions(c) : null,
    })),
    stats: db.callStats(req.userId),
  });
});

router.patch('/:connectionId/settings', requireAuth, async (req, res) => {
  const conn = db.getPhoneConnection(req.params.connectionId, req.userId);
  if (!conn) return res.status(404).json({ error: 'Connection not found.' });

  const s = req.body || {};
  if (s.answerMode && ['always', 'after_hours', 'staff_first'].includes(s.answerMode)) {
    conn.settings.answerMode = s.answerMode;
  }
  if (s.transferEnabled !== undefined) conn.settings.transferEnabled = !!s.transferEnabled;
  if (s.transferNumber !== undefined) {
    conn.settings.transferNumber = s.transferNumber ? voice.normalise(s.transferNumber, conn.country) : null;
  }
  /* Recording is off unless deliberately switched on, and the law
     differs by country. We do not decide this for them. */
  if (s.recordingEnabled !== undefined) conn.settings.recordingEnabled = !!s.recordingEnabled;
  if (s.transcriptionEnabled !== undefined) conn.settings.transcriptionEnabled = !!s.transcriptionEnabled;
  if (s.consentMessage !== undefined) conn.settings.consentMessage = String(s.consentMessage || '').slice(0, 300) || null;

  await db.savePhoneConnection(conn);
  res.json({ ok: true, settings: conn.settings });
});

router.delete('/:connectionId', requireAuth, async (req, res) => {
  const conn = db.getPhoneConnection(req.params.connectionId, req.userId);
  if (!conn) return res.status(404).json({ error: 'Connection not found.' });
  conn.status = voice.STATUS.DISCONNECTED;
  await db.savePhoneConnection(conn);

  /* Hand the number back. A number nobody uses still bills every
     month, and a platform that quietly accumulates them has a cost that
     grows with nothing to explain it. Never the shared one. */
  if (conn.provider_number_id && !conn.number_is_shared) {
    provisioning.releaseNumber({
      providerNumberId: conn.provider_number_id,
      log: (m, level) => console[level === 'error' ? 'error' : 'log'](`[provision] ${m}`),
    }).catch(() => {});
  }
  res.json({
    ok: true,
    reminder: conn.connection_method === voice.METHODS.FORWARDING
      ? 'Remember to turn off call forwarding on your phone — dial ##21# — or your calls will go nowhere.'
      : null,
  });
});

router.get('/calls/:agentId', requireAuth, (req, res) => {
  const agent = db.getAgentById(req.params.agentId, req.userId);
  if (!agent) return res.status(404).json({ error: 'Agent not found.' });
  const calls = db.listCalls(req.userId, { limit: 100 });
  res.json({
    calls: calls.map(c => ({
      callId: c.call_id,
      at: c.start_time,
      from: c.caller_number,
      seconds: c.duration_seconds,
      status: c.status,
      transferred: c.transfer_status === 'completed',
      summary: c.summary,
      orderId: c.order_id,
      leadId: c.lead_id,
      appointmentId: c.appointment_id,
      complaintId: c.complaint_id,
    })),
    stats: db.callStats(req.userId),
  });
});

/* ---------------------------------------------------------------------
   THE PROVIDER'S WEBHOOK — a real call arriving
--------------------------------------------------------------------- */

function twiml(body) {
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>`;
}

function say(text) {
  const safe = String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<Say>${safe}</Say>`;
}

/* Never leave a caller in silence — §28. Every failure below ends in a
   spoken sentence, not a dropped call. */
/* =====================================================================
   A CALL ENDED — count its minutes against the plan.

   Twilio posts here with CallStatus "completed" and CallDuration in
   seconds. Rounded UP to whole minutes, the way every carrier bills,
   so our count agrees with the Twilio invoice.

   Counted once per call: Twilio retries a status callback that did not
   get a quick answer, so the CallSid is remembered.
===================================================================== */
const _countedCalls = new Set();
router.post('/status', verifyCarrierSignature, express.urlencoded({ extended: false }), async (req, res) => {
  res.type('text/xml').send('<Response/>');

  const status = String(req.body?.CallStatus || req.body?.call_status || '');
  const sid = String(req.body?.CallSid || '');
  const seconds = Number(req.body?.CallDuration || req.body?.call_duration_secs || 0);
  if (status !== 'completed' || !sid || !(seconds > 0)) return;
  if (_countedCalls.has(sid)) return;
  _countedCalls.add(sid);
  if (_countedCalls.size > 50000) _countedCalls.clear();

  const conn = db.findConnectionByNumber(req.body?.To || req.body?.Called);
  if (!conn) return;
  const agent = db.getAgentByIdPublic(conn.agent_id);
  if (!agent) return;
  /* THE SAME ONCE-ONLY WRITE THE LIVE CALL USES.

     This webhook is no longer the only place minutes are counted — the
     audio bridge counts them when the call ends, because it knows the
     duration without needing anything configured on the carrier. This
     path stays for a call that never reached the bridge.

     Both go through recordCallMinutesOnce, which checks the call's own
     record, so a call that arrives here after the bridge already
     counted it is not billed a second time. The in-memory guard above
     is kept as well, but it cannot survive a deploy and so was never
     enough on its own. */
  try {
    const r = await db.recordCallMinutesOnce({
      providerCallId: sid,
      userId: agent.ownerId,
      seconds,
      agentId: agent.id,
    });
    if (r.counted) {
      console.log(`[phone] ${r.minutes} min counted for ${agent.ownerId} (${r.minutesUsed} this month).`);
    } else {
      console.log(`[phone] call ${sid} was already counted (${r.reason}); not counting it again.`);
    }
  } catch (err) {
    console.error('[phone] could not count minutes:', err.message);
  }
});

router.post('/incoming', verifyCarrierSignature, express.urlencoded({ extended: false }), async (req, res) => {
  res.type('text/xml');

  /* TeXML is deliberately TwiML-compatible, so Telnyx posts the same
     field names Twilio does: To, From, CallSid. The snake_case
     alternatives are accepted as well, because a carrier renaming a
     field would otherwise show up as "we could not find that number"
     on a live call — an error that points nowhere near the cause. */
  const called = req.body?.To || req.body?.Called || req.body?.to;
  const caller = req.body?.From || req.body?.from;
  const providerCallId = req.body?.CallSid || req.body?.call_control_id || req.body?.call_sid;

  /* Whose call is this? Answered from the number the CARRIER says was
     dialled. Nothing in the body chooses the business. */
  const conn = db.findConnectionByNumber(called);
  if (!conn) {
    return res.send(twiml(say('Sorry, this number is not set up to take calls right now. Please try again later.')));
  }

  // A redelivered webhook must not create a second call record.
  const existing = db.findCallByProviderId(providerCallId);
  if (existing) {
    return res.send(twiml(streamInstruction(existing.call_id, req)));
  }

  const agent = db.getAgentByIdPublic(conn.agent_id);
  if (!agent) {
    return res.send(twiml(say('Sorry, we are unable to take your call at the moment. Please try again shortly.')));
  }

  /* OUT OF MINUTES. Minutes are what we pay Twilio for, so past the
     plan's allowance the AI stops answering — but the caller hears
     something human, not a dead line. The owner's billing page shows
     the minutes used, so they know why. */
  {
    /* THIS employee's own minutes. Read from the account total, one
       employee's calls silenced the whole business's phone lines. */
    const allow = db.agentAllowance(agent.id);
    if (allow.active && allow.plan.phone && allow.minutesLeft <= 0) {
      return res.send(twiml(say('Thank you for calling. We cannot take calls on this line right now. Please send us a message instead, or try again later.')));
    }
  }

  /* CAN THE AI ACTUALLY ANSWER? CHECKED BEFORE WE PROMISE IT CAN.

     The audio bridge used to find out for itself: if no AI key was
     available it closed the WebSocket. By then Telnyx had already
     connected the stream, so the caller heard the line go quiet and
     then die — indistinguishable from a broken phone, and invisible to
     the owner.

     The same question answered here, before any stream is offered,
     means the caller hears a sentence instead of silence, and the
     reason lands in the log where it can be fixed. */
  /* A SUSPENDED AGENT DOES NOT TAKE CALLS EITHER.
     The same enforcement as every channel message: a freeze must hold
     on the next call, not on the app's next poll. The caller hears a
     sentence rather than silence, because dead air is the one thing a
     caller cannot interpret. */
  if (!db.isAgentApproved(agent)) {
    console.warn(`[voice] a call to ${called} was refused: agent ${agent.id} is suspended.`);
    await db.logIntegrationEvent(agent.id, {
      channel: 'phone', type: 'blocked_suspended', ok: false,
      detail: 'Somebody called, but this AI employee is suspended, so the call was not answered.',
    }).catch(() => {});
    return res.send(twiml(say(
      'Sorry, this line is not taking calls at the moment. Please try again later.')));
  }

  {
    const settings = db.getAiSettings(conn.business_id) || {};
    const platformReady = process.env.MANAGED_AI_ENABLED === 'true' && !!process.env.MANAGED_AI_KEY;
    const usingOurs = !!settings.managedAiEnabled;
    const ownKey = !usingOurs && !!agent.aiKeyForVoice;

    if (usingOurs && !platformReady) {
      console.error(
        `[voice] a call to ${called} cannot be answered: ${conn.business_id} uses Hire Alien AI but this `
        + 'deployment has no MANAGED_AI_KEY (and MANAGED_AI_ENABLED must be "true"). '
        + 'The caller was told we cannot take the call rather than being connected to silence.');
      return res.send(twiml(say(
        'Thank you for calling. We are not able to take your call right now. Please try again shortly.')));
    }
    if (!usingOurs && !ownKey) {
      console.error(
        `[voice] a call to ${called} cannot be answered: ${conn.business_id} has no AI connected. `
        + 'Either switch on Hire Alien AI for this account, or add their own key in the app.');
      return res.send(twiml(say(
        'Thank you for calling. We are not able to take your call right now. Please try again shortly.')));
    }
  }

  const call = voice.newCallRecord({
    businessId: conn.business_id,
    agentId: conn.agent_id,
    connectionId: conn.id,
    callerNumber: caller,
    calledNumber: called,
    providerCallId,
  });

  /* §14 — the call must reach the RIGHT business.

     Marking a connection verified because A call arrived is not enough.
     If two customers both forwarded to us and one typed the wrong
     number, the wrong agent would answer and we would call that a
     success. The binding is checked explicitly: the connection we are
     about to verify must be the one that owns the number that was
     dialled, and its agent must belong to the same business. */
  if (conn.agent_id !== agent.id || conn.business_id !== agent.ownerId) {
    console.error(`[voice] Routing mismatch on ${called}: connection ${conn.id} does not match agent ${agent.id}.`);
    return res.send(twiml(say('Sorry, this number is not set up correctly. Please contact the business.')));
  }

  call.status = voice.CALL_STATUS.ANSWERED;

  /* =====================================================================
     ANSWER THE CARRIER FIRST. SAVE AFTERWARDS.

     TELNYX ALLOWS 2000ms, RETRIES ONCE, THEN GIVES UP — and a call it
     gave up on is answered and connected to nothing, which is the
     "picks up and nobody speaks" fault.

     What used to sit between the caller and being answered: three
     database writes, each one re-serialising the entire database to
     disk, plus the reads above which each re-parse it. Measured at 283ms
     on a database of six thousand calls, on a fast machine, idle. That
     grows with the business's own history and is several times worse on
     a small instance — and because the writes are synchronous, two
     simultaneous calls do not overlap, they queue.

     None of those writes affects what we say to the carrier. So the
     answer goes out now, and the record is persisted after. The call is
     registered in memory FIRST (synchronously) so the audio socket,
     which arrives milliseconds from now, can find it without waiting
     for the disk. Registering before the write is what stops this fix
     from causing the very silence it removes.
  ===================================================================== */
  liveCalls.begin(call);

  const parts = [];
  /* Consent, where the business has configured it. Said before anything
     is recorded, which is the only order that means anything. */
  if (conn.settings.recordingEnabled && conn.settings.consentMessage) {
    parts.push(say(conn.settings.consentMessage));
  }
  parts.push(streamInstruction(call.call_id, req));
  res.send(twiml(parts.join('')));

  /* The caller is already being connected. These are the billing and
     transcript records, and a failure here must be logged rather than
     thrown into a request that has already been answered. */
  try {
    /* The first real call is what proves the connection works. Clicking
       a button never did. */
    if (conn.verification_status !== 'verified') {
      conn.verification_status = 'verified';
      conn.verified_at = new Date().toISOString();
      conn.status = voice.STATUS.ACTIVE;
      await db.savePhoneConnection(conn);
      await db.logIntegrationEvent(conn.agent_id, {
        channel: 'phone', type: 'verified', ok: true,
        detail: `First call received on ${dialledOrUnknown(conn)}.`,
      });
    }
    await db.saveCallRecord(call);
  } catch (err) {
    console.error(`[voice] the call ${call.call_id} was answered but its record could not be saved: ${err.message}`);
  }
});

/* =====================================================================
   THE AUDIO-STREAM INSTRUCTION, FOR EITHER CARRIER
   ---------------------------------------------------------------------
   Twilio and Telnyx both read an XML instruction when a call arrives,
   and the two dialects are the same except for this one element.

   Twilio:  <Connect><Stream url="wss://..."/></Connect>
            Two-way audio is implied by <Connect>.

   Telnyx:  <Connect><Stream url="wss://..." track="inbound_track"
                     codec="PCMU" bidirectionalMode="rtp"
                     bidirectionalCodec="PCMU"
                     bidirectionalSamplingRate="8000"/></Connect>
            Two-way audio must be asked for by name.

   Two things in that Telnyx line were learned the hard way, and this
   note used to describe neither:

   <Connect> IS REQUIRED, AND NO <Pause> BELONGS HERE. A bare <Stream>
   is rejected, and <Start><Stream> only forks the audio and returns —
   neither holds the call. <Connect> is synchronous and holds it for as
   long as the stream lives. An earlier version of this comment
   recommended a bare <Stream> followed by <Pause length="3600">, which
   is the shape that produced a caller hearing silence.

   track="inbound_track" IS THE CALLER, AND NOTHING ELSE. This comment
   also used to say both_tracks, which additionally streams back the
   audio we are playing INTO the call. Fed to the speech model, that is
   the AI listening to itself: it decides it is being interrupted and
   cuts its own sentence off — "thank you", a pause, then nonsense.

   PCMU is G.711 mu-law — the same audio Twilio sends — so nothing
   downstream changes. Getting this element wrong is the difference
   between a conversation and a caller hearing silence.
===================================================================== */
function streamInstruction(callId, req) {
  const url = streamUrl(callId, req);
  if (voiceProviderId() === 'telnyx') {
    /* =================================================================
       <Stream> MUST BE NESTED INSIDE <Start>. THIS IS THE ROBOT VOICE.

       A caller rang the number, it answered, and a recorded voice said
       something about an "application" before hanging up. That is
       Telnyx's own "an application error has occurred" — the message it
       plays when its TeXML translator cannot make sense of the document
       we returned.

       We were returning the Stream verb bare, directly inside
       <Response>:

           <Response><Stream url="..."/><Pause/></Response>

       Telnyx's TeXML grammar puts <Stream> inside <Start> (Twilio's
       TwiML uses <Connect>, which is where the mistake came from — the
       two dialects are similar enough to copy and different enough to
       break). Misplaced, the whole document is rejected, so the AI was
       never connected to the call at all and the caller heard an error
       instead of an employee.

       My own test asserted only that the output contained "<Stream" and
       "bidirectional", which the broken markup satisfied perfectly. It
       now asserts the nesting.

       The Pause stays, and stays OUTSIDE the Start block: <Start> only
       begins the stream and returns immediately, so without something
       holding the line the call would end the instant it connected.
    ================================================================= */
    /* <Connect>, NOT <Start>. This has now been wrong in two
       different ways, so here is the whole story.

       Originally we sent the Stream verb bare, directly inside
       <Response>. Telnyx could not parse the document and played its
       own "an application error has occurred" — the robot voice the
       owner heard.

       I then moved it inside <Start>, because Telnyx's Stream verb
       reference documents that form. The document parsed, the call was
       answered... and the caller heard silence. <Start> FORKS a copy of
       the call's audio to a socket and returns immediately; it is for
       observing a call, not for being one side of it. Nothing we sent
       back became the caller's audio, which is why a <Pause> was
       needed to stop the call ending instantly — a clue that should
       have been read as "this is the wrong verb".

       <Connect> hands the call's audio TO the socket and holds the
       call there for as long as the stream lives. It is what every
       working bidirectional Telnyx integration uses, and it needs no
       Pause because connecting IS the thing holding the line.

       The lesson I keep relearning here: these two dialects are close
       enough to copy between and different enough to break, and the
       only way to know is to check each verb against what it is FOR,
       not whether the document parses.

       VERIFIED AGAINST TELNYX'S OWN REFERENCE, so this stops being
       re-litigated: the Connect verb reference lists Stream among its
       accepted child nouns ("Start media stream over websocket") and
       states that Connect starts the nested service in SYNCHRONOUS
       mode — "the following instructions will be executed when the
       service is stopped". Synchronous is precisely why the call is
       held and no Pause belongs here.

       Every attribute below is spelled as that reference spells it,
       with values from its allowed list:
         track                     inbound_track | outbound_track | both_tracks
         bidirectionalMode         mp3 | rtp            (default mp3)
         bidirectionalCodec        PCMU | PCMA | G722 | OPUS | AMR-WB
         bidirectionalSamplingRate 8000 | 16000 | 24000
         codec                     PCMU | PCMA | G722 | OPUS | AMR-WB | default

       The default for bidirectionalMode is mp3, which cannot carry live
       speech back into a call — leaving it unset is one of the ways
       this ends in silence.

       `codec` IS SET EXPLICITLY, and that is deliberate. Its documented
       default is "default", meaning whatever the call negotiates. We
       tell the speech model the audio is G.711 mu-law at 8kHz, so if a
       call ever negotiated G722 the model would be fed one format while
       expecting another — which is not silence but something worse:
       audible noise, or a transcript of nonsense. Naming PCMU makes the
       inbound audio match what the model is told, by instruction rather
       than by luck. (The bridge also reads the format Telnyx announces
       in its `start` message and tells the model what actually arrived,
       so the two agree even if this is ever overridden.) */
    /* =================================================================
       track="both_tracks" — THE ONE THAT PROVABLY CARRIES THE CALLER
       -----------------------------------------------------------------
       Six builds have now been on a real phone line. Read together:

         both_tracks, nothing filtered      caller heard + the AI heard
                                            itself
         inbound_track + a label filter     nothing heard
         both_tracks  + a label filter      nothing heard
         both_tracks  + byte matching       caller heard + the AI heard
                                            itself (the echo comes back
                                            re-encoded, so matching
                                            cannot see it)
         inbound_track, NOTHING filtered    nothing heard

       That last one is decisive, because it is the clean experiment:
       no filter of any kind, just the documented "caller only" track.
       It delivered silence. `inbound_track` does not carry the caller
       on a TeXML <Connect> stream for an INBOUND call.

       Telnyx's own OpenAI example uses inbound_track and calls it "the
       audio spoken by the called party" — but that example places an
       OUTBOUND call through Call Control, where the called party is
       the human. Our calls come IN to our number, so the same word
       points at the other side of the conversation. It is the one
       detail that makes the documented value wrong here, and it is why
       the frames we do receive arrive labelled "outbound".

       So this asks for the tracks that are PROVEN to include the
       caller. Both sides therefore arrive on this one socket, and it
       is the BRIDGE that has to tell them apart.

       How it does so is worth knowing from here, because the obvious
       answer was tried and it broke the product. The obvious answer is
       to stop listening whenever we are speaking: an echo of our own
       voice can only exist while our voice is playing, so a plain
       half-duplex gate removes it with no label, no byte match and no
       guess about direction. It also removes THE CALLER. Every caller
       who answered our greeting while it was still finishing was
       discarded in full, which is exactly the fault reported as "it
       greets me, then hears nothing" — measured as 0 of 50 frames
       reaching the model half a second after the greeting began.

       The next answer was to LEARN which label the caller arrives on
       from the frames that reach us before we have played anything —
       sound in principle, since an echo cannot precede its own sound.
       Measured, that window is EMPTY: the carrier sends nothing in it,
       so nothing was learned and the caller was silenced exactly as
       before. A fix that depends on winning a race is not a fix.

       What the bridge does now is compare the WAVEFORM of each track
       against the audio we actually played, at every plausible delay,
       in quarter-second pieces. Our own voice coming back is the same
       sound a moment later; the caller's is not. Where the comparison
       cannot tell, the audio is HELD rather than dropped or passed on,
       and the moment our own voice stops, anything still speaking is
       the caller beyond argument. See voice/echo-classifier.js, which
       carries the measurements. Nothing below depends on which word
       Telnyx chooses for either side — a test runs the whole exchange
       with the two labels swapped.
    ================================================================= */
    return '<Connect>'
         + `<Stream url="${url}" track="both_tracks" codec="PCMU" bidirectionalMode="rtp"`
         + ` bidirectionalCodec="PCMU" bidirectionalSamplingRate="8000" />`
         + '</Connect>';
  }
  /* Twilio's dialect, deliberately different: there, Connect is correct
     and the call is held open by Connect itself. */
  return `<Connect><Stream url="${url}" /></Connect>`;
}

function voiceProviderId() {
  return (process.env.VOICE_PROVIDER || 'telnyx').toLowerCase();
}

/* THE AUDIO SOCKET ADDRESS COMES FROM THE REQUEST THAT JUST ARRIVED.
   ---------------------------------------------------------------------
   This read PUBLIC_BACKEND_URL directly, and that was the last cause of
   silence on a call. The TeXML address had been fixed to resolve
   through the host's redirect, but THIS was still built from the raw
   setting — so a deployment whose bare domain redirects to its www one
   handed Telnyx a working address for the instructions and a
   redirecting address for the audio. A WebSocket cannot follow a
   redirect, so the stream never opened, <Connect> had nothing to hold,
   and the call ended after a few seconds of silence. Two addresses
   built from two different sources is the whole bug.

   The request's own host is used, because it is PROOF rather than
   configuration: Telnyx fetched these instructions from it a moment
   ago, so it is reachable and it is not a redirect. x-forwarded-host
   and x-forwarded-proto are what a host puts the original values in.

   Deliberately NO network probe here. Telnyx allows roughly two
   seconds for call instructions; a check that reached out over the
   network would spend that budget and produce the very silence it was
   added to prevent. This is all header reading, and free.

   PUBLIC_BACKEND_URL remains the fallback, for the case where there is
   no usable host header at all. */
function streamUrl(callId, req) {
  const first = v => String(v || '').split(',')[0].trim();

  const host = req
    ? (first(req.headers && req.headers['x-forwarded-host'])
       || first(req.get && req.get('host'))
       || first(req.headers && req.headers.host))
    : '';

  if (host) {
    const proto = first(req.headers && req.headers['x-forwarded-proto'])
      || (req.secure ? 'https' : '')
      || first(req.protocol)
      || 'https';
    /* wss for https, ws for a plain-http local run. Twilio refuses
       anything but wss in production; Telnyx accepts either. */
    const scheme = /^https$/i.test(proto) ? 'wss' : 'ws';
    return `${scheme}://${host}/api/phone/media/${callId}`;
  }

  const configured = (process.env.PUBLIC_BACKEND_URL || '').trim();
  const base = configured.replace(/^https?:\/\//, '').replace(/\/+$/, '');
  const scheme = /^http:\/\//i.test(configured) ? 'ws' : 'wss';
  return `${scheme}://${base}/api/phone/media/${callId}`;
}

/* Status callbacks: ended, failed, no answer. */
router.post('/status', express.urlencoded({ extended: false }), async (req, res) => {
  res.type('text/xml').send(twiml(''));

  const providerCallId = req.body?.CallSid;
  /* In-progress calls are checked too: a call that failed instantly can
     report its status before its record has finished being written. */
  const call = db.findCallByProviderId(providerCallId)
    || liveCalls.getByProviderId(providerCallId);
  if (!call) return;

  const status = String(req.body?.CallStatus || '').toLowerCase();
  if (call.status === voice.CALL_STATUS.COMPLETED) return;   // already closed

  if (status === 'completed') call.status = voice.CALL_STATUS.COMPLETED;
  else if (status === 'no-answer' || status === 'busy') call.status = voice.CALL_STATUS.MISSED;
  else if (status === 'failed') call.status = voice.CALL_STATUS.FAILED;

  call.end_time = new Date().toISOString();
  call.duration_seconds = Number(req.body?.CallDuration) || call.duration_seconds || 0;
  await db.saveCallRecord(call);

  /* The call is over, so it is no longer a live call. The sweeper would
     get it eventually; releasing it here keeps the map truthful. */
  liveCalls.end(call.call_id);
});

/* Handing a live call to a person — §10. */
async function transferCall(callId, reason) {
  const call = db.getCallRecord(callId);
  if (!call) return { ok: false, error: 'Unknown call.' };

  const conn = db.getPhoneConnection(call.phone_connection_id);
  if (!conn || !conn.settings.transferEnabled || !conn.settings.transferNumber) {
    return { ok: false, error: 'This business has not set up call transfer.' };
  }

  try {
    /* Whichever carrier this platform actually uses. Hardcoding 'twilio'
       meant that on a Telnyx deployment, transferring a call to a human
       asked Twilio about a call it had never heard of — and the caller
       was left holding. */
    const provider = provisioning.platformProvider();
    if (!provider) {
      return { ok: false, error: 'Call transfer is not available: no carrier is configured.' };
    }
    await provider.transferCall(call.provider_call_id, conn.settings.transferNumber);

    call.status = voice.CALL_STATUS.TRANSFERRED;
    call.transfer_status = 'completed';
    call.transfer_target = conn.settings.transferNumber;
    call.transfer_reason = reason || 'requested';
    await db.saveCallRecord(call);
    return { ok: true, transferredTo: conn.settings.transferNumber };
  } catch (err) {
    call.transfer_status = 'failed';
    call.transfer_reason = err.message;
    await db.saveCallRecord(call);
    return { ok: false, error: err.message };
  }
}

/* If a connection was verified but has taken no calls for a long time,
   the customer may have switched forwarding off without telling us.
   Flagged rather than disconnected — a quiet shop is not a fault, and
   silently disabling someone's phone line would be worse than a
   warning they can ignore. */
function checkConnectionHealth(businessId) {
  const QUIET_DAYS = 14;
  const cutoff = new Date(Date.now() - QUIET_DAYS * 86400000).toISOString();

  return db.listPhoneConnections(businessId).map(conn => {
    if (conn.status !== 'active') return { id: conn.id, status: conn.status };
    const calls = db.listCalls(businessId, { limit: 1 })
      .filter(c => c.phone_connection_id === conn.id);
    const last = calls[0] ? calls[0].start_time : conn.verified_at;
    const quiet = !last || last < cutoff;
    return {
      id: conn.id,
      phoneNumber: conn.phone_number,
      status: quiet ? 'needs_attention' : 'active',
      lastCallAt: last || null,
      warning: quiet
        ? `No calls in ${QUIET_DAYS} days. If your phone should be busy, check forwarding is still on — dial your own number to test.`
        : null,
    };
  });
}

router.get('/health/:agentId', requireAuth, (req, res) => {
  const agent = db.getAgentById(req.params.agentId, req.userId);
  if (!agent) return res.status(404).json({ error: 'Agent not found.' });
  res.json({ connections: checkConnectionHealth(req.userId) });
});

module.exports = router;
module.exports.transferCall = transferCall;
module.exports.checkConnectionHealth = checkConnectionHealth;
module.exports.streamUrl = streamUrl;
