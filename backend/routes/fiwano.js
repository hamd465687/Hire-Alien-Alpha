/* =====================================================================
   routes/fiwano.js — connecting and receiving through Fiwano
   ---------------------------------------------------------------------
   Three things happen here:

     1. The owner presses Connect. We ask Fiwano for a setup URL and
        send the business through Meta's own consent screen.
     2. They come back with a one-time code, which we exchange for a
        channel id and a webhook secret.
     3. Their customers' messages arrive on the webhook, and are handed
        to the SAME delivery path every other channel uses — so a
        Fiwano message gets the same documents, the same CRM record and
        the same reply as a direct Meta one. Nothing about the AI
        changes; only how the message reached us.

   Their published requirement that shapes this file: "Your endpoint
   must respond with HTTP 2xx within 5 seconds." Anything slower is
   retried up to seven times over about twelve minutes, so a slow reply
   does not just delay the answer — it produces the same message again
   and again. The webhook therefore acknowledges first and works after,
   and deduplicates on data.message_id.
===================================================================== */

const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const db = require('../db');
const { requireAuth } = require('../middleware');
const fiwano = require('../channels/fiwano');

const SUPPORTED = ['whatsapp', 'instagram', 'messenger'];

/* WHICH EVENTS WE ASK FIWANO FOR.
   -------------------------------------------------------------------
   message.received is the AI's work. message.failed is why the AI's
   work never arrived, and leaving it out made a real failure invisible:
   a reply was sent, Meta refused it because the business's WhatsApp
   account was locked, and the only place that appeared was Fiwano's own
   dashboard. Nothing in this product knew, so the owner saw a reply
   that had apparently been sent and a customer who never heard back.

   Deliberately NOT subscribing to message.sent, message.delivered or
   message.read: each one triples the webhook traffic on a free
   instance, none of them needs an action, and logging every read
   receipt would bury the failures that do. */
const WEBHOOK_EVENTS = ['message.received', 'message.failed'];

/* The address Fiwano sends the customer back to, and the address it
   delivers messages to. Both have to be absolute and reachable.

   DERIVED FROM THE REQUEST when PUBLIC_BACKEND_URL is not set. This
   used to require the setting, and the failure was badly misleading:
   an owner who had pasted a Fiwano key and nothing else was told to
   set META_APP_ID, because Fiwano reported itself unavailable for want
   of a delivery address and the page then fell back to the direct Meta
   route. The server already knows its own address — the browser
   reached it on that host a moment ago. */
const { publicBase: derivePublicBase, reachableFromOutside, canonicalBase } = require('../public-url');

function publicBase(req) {
  return derivePublicBase(req);
}

/* THE ADDRESS MUST NOT REDIRECT.
   -------------------------------------------------------------------
   Fiwano's own event log, from a live deployment:

       could not deliver to https://hirealien.com/.../webhook
       HTTP 307 — Dropped after 8 attempts

   Every customer message lost. The site's canonical host is
   www.hirealien.com and the bare domain redirects to it; Fiwano does
   not follow redirects, and should not — following one on a signed
   POST means re-sending the body and signature to a new address.

   So the address is resolved through its own redirect before it is
   handed over. Nothing else about the connect flow changes. */
async function addresses(req) {
  const c = await canonicalBase(req);
  return {
    base: c.base,
    redirectUri: `${c.base}/api/channels/fiwano/connected`,
    webhookUrl: `${c.base}/api/channels/fiwano/webhook`,
    canonical: c,
  };
}

/* Kept for the places that only need the shape, not a live probe. */
function redirectUri(req) {
  return `${publicBase(req)}/api/channels/fiwano/connected`;
}
function webhookUrl(req) {
  return `${publicBase(req)}/api/channels/fiwano/webhook`;
}

/* ---------------------------------------------------------------------
   IS IT AVAILABLE AT ALL?
--------------------------------------------------------------------- */
router.get('/status', requireAuth, async (req, res) => {
  if (!fiwano.isConfigured()) {
    return res.json({
      configured: false,
      available: false,
      reason: 'This platform has no Fiwano key, so channels connect directly to Meta instead.',
      fix: 'Add FIWANO_API_KEY (it starts with mip_live_) in your hosting environment.',
    });
  }
  /* The address is derived from this very request when the setting is
     absent, so the only remaining failure is an address a provider
     genuinely cannot reach — a laptop, a private network. */
  const base = publicBase(req);
  if (!base) {
    return res.json({
      configured: true,
      available: false,
      reason: 'This server could not work out its own public address, so Fiwano has nowhere to deliver messages.',
      fix: 'Set PUBLIC_BACKEND_URL to this site\'s address, for example https://your-service.onrender.com',
    });
  }
  if (!reachableFromOutside(base)) {
    return res.json({
      configured: true,
      available: false,
      reason: `This server is reachable only as ${base}, which Fiwano cannot deliver to from the internet.`,
      fix: 'Deploy it where it has a public address, or set PUBLIC_BACKEND_URL to that address.',
      derivedFrom: base,
    });
  }

  /* THE KEY IS ACTUALLY TRIED, AND THE ANSWER IS THE TRUTH.
     ------------------------------------------------------------------
     This used to report available: true whatever came back, pushing
     the real problem into a side field nobody read. So a key Fiwano
     REFUSED still looked fine: the dashboard went ahead, the connect
     failed, the page fell back to the direct Meta route, and the owner
     was told to paste a Fiwano key they had already pasted. Reported
     from a live deployment, on a trial key.

     A key that does not work is not "available". Each way it can fail
     gets its own words and its own fix, because "it is not working" is
     no use to someone who cannot read the logs. */
  try {
    const raw = await fiwano.subscription();
    const sub = fiwano.summariseSubscription(raw);

    /* NEVER BLOCK ON A REPLY WE DID NOT UNDERSTAND.
       ----------------------------------------------------------------
       This is the rule that was missing, and it cost a paying customer
       their first connection. A guessed reading of their reply decided
       a $12 Starter plan had no slots and refused to go on. Fiwano
       answers 409 no_free_slot when a slot is genuinely missing, and
       that answer is theirs to give. Ours is only ever a courtesy
       heads-up, so it may inform and must not obstruct. */
    if (!sub.understood) {
      return res.json({
        configured: true,
        available: true,
        subscriptionNote: 'Fiwano\'s plan details could not be read, so capacity is not shown here. '
          + 'Connecting still works — Fiwano will say if a slot is missing.',
        subscription: raw,
      });
    }

    /* An expired or cancelled subscription cannot carry a channel, and
       Fiwano says so plainly in `status`. */
    if (sub.status && sub.status.toLowerCase() !== 'active') {
      return res.json({
        configured: true, available: false, keyWorks: true,
        reason: `Your Fiwano subscription is ${sub.status}, so no channel can be connected.`,
        fix: 'Renew it on fiwano.com.',
        subscription: sub,
      });
    }

    /* Only now, with a reply we understood and a live subscription, is
       a zero meaningful. */
    if (sub.totalFree === 0) {
      return res.json({
        configured: true,
        available: false,
        keyWorks: true,
        reason: `Your Fiwano ${sub.tier || ''} plan has no free channel slots left`.replace(/\s+/g, ' ')
          + ', so another business cannot be connected yet.',
        fix: 'Free a slot by disconnecting a channel you are not using, or add slots on fiwano.com. '
          + 'Each connected channel of each business uses one.',
        subscription: sub,
      });
    }

    /* REPAIR AN ADDRESS THAT TURNED OUT TO REDIRECT.
       ----------------------------------------------------------------
       A live deployment lost every customer message to HTTP 307: the
       webhook address it had given Fiwano was the bare domain, and the
       host redirects that to the www one. Fiwano does not follow
       redirects, so eight attempts were made and the event dropped.

       Reconnecting would fix it and cost a subscription slot. So the
       stored address is compared with the canonical one, and corrected
       in place through Fiwano's own update call. Opening this page is
       enough; the owner does nothing. */
    const repairs = await repairWebhookAddresses(req);

    return res.json({
      configured: true,
      available: true,
      plan: sub.tier,
      freeSlots: sub.freeByChannel,
      expiresAt: sub.expiresAt,
      subscription: sub,
      ...(repairs.length ? { repaired: repairs } : {}),
    });
  } catch (err) {
    /* Fiwano answered, and the answer was no. Which "no" matters. */
    const code = err.code || '';
    const message = String(err.message || '');

    if (code === 'fiwano_no_subscription' || /no active subscription/i.test(message)) {
      return res.json({
        configured: true, available: false, keyWorks: true,
        reason: 'Fiwano accepted the key but says this account has no active subscription, '
          + 'so no channel can be connected.',
        fix: 'Start or renew a plan on fiwano.com. A free trial may not include API access — '
          + 'check that it does, or use the direct Meta route in the meantime.',
      });
    }

    if (/invalid api key|unauthor|forbidden|401|403/i.test(message) || /api access/i.test(message)) {
      return res.json({
        configured: true, available: false, keyWorks: false,
        /* The message already reads "Fiwano refused that: ..." so it
           is not prefixed again — doubled wording reads like a bug. */
        reason: message.replace(/^Fiwano refused that:\s*/i, 'Fiwano refused this key: '),
        fix: 'Check the key is copied whole from fiwano.com with nothing missing, and that your '
          + 'plan includes API access — a free trial often does not. The key is read from '
          + 'FIWANO_API_KEY, and the server must be redeployed after you change it.',
        /* Enough to confirm WHICH key is in use, without printing it. */
        keyInUse: fiwano.keyFingerprint(),
      });
    }

    return res.json({
      configured: true, available: false,
      reason: `Fiwano could not be reached or did not answer as expected: ${message}`,
      fix: 'If this persists, the direct Meta route still works — see the manual, Part 3.',
      keyInUse: fiwano.keyFingerprint(),
    });
  }
});

/* Corrects any connected Fiwano channel whose stored delivery address
   is not the canonical one. Returns what it changed, for the record. */
async function repairWebhookAddresses(req) {
  const changed = [];
  try {
    const addr = await addresses(req);
    if (!addr.base) return changed;

    /* The status route is not per-agent, so every AI employee of this
       owner is considered. */
    const agents = db.getAgentsForUser(req.userId) || [];

    for (const agent of agents) {
      const mine = db.getChannelBindings(agent.id, req.userId) || {};
      for (const [channelId, binding] of Object.entries(mine)) {
        const d = (binding && binding.details) || {};
        if (d.provider !== 'fiwano' || !d.fiwanoChannelId) continue;
        if (binding.disconnected) continue;
        /* An address that is right but an event list that is missing
           message.failed still needs correcting — a channel connected
           before that event was requested reports no delivery failures
           at all. */
        const eventsOk = Array.isArray(d.fiwanoWebhookEvents)
          && WEBHOOK_EVENTS.every(e => d.fiwanoWebhookEvents.includes(e));
        if (d.fiwanoWebhookUrl === addr.webhookUrl && eventsOk) continue;

        const secrets = db.decryptChannelSecrets(binding) || {};
        try {
          await fiwano.setWebhook(d.fiwanoChannelId, {
            webhookUrl: addr.webhookUrl,
            /* The secret is re-sent so it stays ours and in force. */
            webhookSecret: secrets.fiwanoWebhookSecret || undefined,
            events: WEBHOOK_EVENTS,
          });

          await db.saveChannelBinding(agent.id, req.userId, channelId, {
            secrets,
            details: { ...d, fiwanoWebhookUrl: addr.webhookUrl, fiwanoWebhookEvents: WEBHOOK_EVENTS },
          });

          await db.logIntegrationEvent(agent.id, {
            channel: channelId, provider: 'fiwano', type: 'webhook_repointed', ok: true,
            detail: `Fiwano was delivering to ${d.fiwanoWebhookUrl || 'an older address'}, `
              + `which is not this site's canonical address. It now delivers to ${addr.webhookUrl}.`,
          });

          changed.push({ channel: channelId, from: d.fiwanoWebhookUrl || null, to: addr.webhookUrl });
        } catch (err) {
          await db.logIntegrationEvent(agent.id, {
            channel: channelId, provider: 'fiwano', type: 'webhook_repoint_failed', ok: false,
            detail: `Could not correct the delivery address with Fiwano: ${err.message}`,
          }).catch(() => {});
        }
      }
    }
  } catch {
    /* A repair is a courtesy. It must never make the status call fail. */
  }
  return changed;
}

/* ---------------------------------------------------------------------
   1. CONNECT — send the business to Meta's consent screen
--------------------------------------------------------------------- */
router.post('/connect/:channelId/:agentId', requireAuth, async (req, res) => {
  const { channelId, agentId } = req.params;

  if (!SUPPORTED.includes(channelId)) {
    return res.status(400).json({ error: `Fiwano carries WhatsApp, Instagram and Messenger — not "${channelId}".` });
  }
  const agent = db.getAgentById(agentId, req.userId);
  if (!agent) return res.status(404).json({ error: 'Agent not found.' });
  const base = publicBase(req);
  if (!base || !reachableFromOutside(base)) {
    return res.status(400).json({
      error: base
        ? `Fiwano cannot deliver messages to ${base} — it is not reachable from the internet. `
          + 'Deploy this where it has a public address, or set PUBLIC_BACKEND_URL.'
        : 'This server could not work out its own public address. Set PUBLIC_BACKEND_URL to this site\'s address.',
      code: 'public_url_unusable',
    });
  }

  try {
    /* OUR OWN NONCE, CARRIED ON THE RETURN ADDRESS.
       ----------------------------------------------------------------
       This is how the returning customer is matched back to the right
       agent, and it was the cause of a real failure: every connection
       ended with "This connection link has expired or was already
       used", on all three channels, after the customer had already
       approved on Meta.

       The reason: the Fiwano session id from setup-url was stored as
       the key, and the return was looked up by a `session_id` query
       parameter. Their documentation is explicit that session_id is
       NOT among the parameters they send back — they send `code`,
       `status` and `channel_type`, and they PRESERVE a `state` value
       that we put on the redirect address ourselves. So the lookup key
       never arrived, every return looked like an expired link, and the
       approval was wasted.

       So the nonce goes in the return address, where their documented
       behaviour guarantees it comes back. It is also what a `state`
       is for: proof the return belongs to a flow we started. */
    const state = crypto.randomBytes(18).toString('hex');
    const addr = await addresses(req);
    const back = `${addr.redirectUri}?state=${state}`;

    const { setupUrl, sessionId, expiresAt } = await fiwano.setupUrl({
      channelId,
      redirectUri: back,
      /* One whitelisted pattern covers every flow's nonce. */
      redirectPattern: `${addr.redirectUri}?*`,
    });

    /* Stored under BOTH keys: our nonce, which their docs promise to
       return, and their own session id, so a return carrying either
       one is recognised. Belt and braces on the step that cost a
       customer their approval. */
    const remember = {
      agentId, ownerId: req.userId, channelId,
      expiresAt: expiresAt || new Date(Date.now() + 10 * 60000).toISOString(),
    };
    await db.rememberFiwanoSession(state, remember);
    if (sessionId && sessionId !== state) {
      await db.rememberFiwanoSession(sessionId, remember);
    }

    res.json({ ok: true, setupUrl, expiresAt });
  } catch (err) {
    const status = err.code === 'fiwano_no_free_slot' ? 409
      : err.code === 'fiwano_no_subscription' ? 402 : 502;
    res.status(status).json({ error: err.message, code: err.code || 'fiwano_error' });
  }
});

/* Fiwano's `message` is free-form text from a third party, and it is
   placed into the page below. Escaped, because anything that reaches a
   browser as markup is an injection waiting to happen — and this one
   arrives from outside our control entirely. */
function escapeText(t) {
  return String(t)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/* ---------------------------------------------------------------------
   2. THEY COME BACK — exchange the code for a channel
--------------------------------------------------------------------- */
router.get('/connected', async (req, res) => {
  const code = String(req.query.code || '');
  const sessionId = String(req.query.session_id || req.query.state || '');

  const done = (ok, message) => {
    /* A plain page, because the customer's browser lands here and a
       JSON blob would be baffling. */
    res.type('html').send(`<!doctype html><html><head><meta charset="utf-8">
      <title>${ok ? 'Connected' : 'Could not connect'}</title>
      <style>body{font-family:system-ui,sans-serif;background:#0b0f14;color:#e8eef6;
        display:grid;place-items:center;height:100vh;margin:0;text-align:center;padding:24px}
        .c{max-width:30rem}h1{font-size:1.25rem}p{color:#9fb0c3;line-height:1.6}
        code{background:rgba(255,255,255,.07);padding:2px 6px;border-radius:4px}</style></head>
      <body><div class="c"><h1>${ok ? 'Channel connected' : 'Could not connect'}</h1>
      <p>${message}</p>
      <p>${ok ? 'You can close this window and go back to Hire Alien.' : ''}</p>
      </div></body></html>`);
  };

  /* THEIR DOCUMENTED FAILURES, IN THE OWNER'S WORDS.
     ------------------------------------------------------------------
     On failure they send `error` and a free-form `message`. Their
     documentation says to branch on `error` only, because `message` is
     English for display and may change. Four values are defined, and
     each one needs a different action — shown as a flat failure they
     are indistinguishable, and the business is left guessing. */
  const failed = String(req.query.error || '');
  if (failed) {
    const theirs = String(req.query.message || '').slice(0, 300);
    const explain = {
      access_denied:
        'The permission screen was cancelled, or permission was not granted. '
        + 'Press Connect again and accept each permission Meta asks for.',
      slot_occupied:
        'A different Meta account is already using this Fiwano slot. Either connect that same '
        + 'account, or free the slot in Fiwano first — disconnect the channel there, or add a slot.',
      session_expired:
        'This took longer than the setup link allows. Press Connect again and complete it in one go.',
      setup_failed:
        'Meta did not offer an account this could connect to. For Instagram the account must be a '
        + 'Business or Creator account linked to a Facebook Page, and you must sign in as a full '
        + 'admin of the Business Portfolio that owns them. For Messenger you must be a full admin '
        + 'of the Page.',
    }[failed];

    return done(false, (explain || 'Fiwano could not complete the connection.')
      + (theirs ? `<br><br><small>Fiwano said: ${escapeText(theirs)}</small>` : ''));
  }

  if (!code) return done(false, 'Meta did not send a code back, so there is nothing to connect.');

  const session = db.findFiwanoSession(sessionId);
  if (!session) {
    /* The message that was shown for every connection before the nonce
       was carried properly. It is kept for the case it really
       describes, and says what to check. */
    console.warn(
      `[fiwano] a customer came back with a code but no recognised state. `
      + `Query keys seen: ${Object.keys(req.query).join(', ') || '(none)'}. `
      + 'If "state" is absent, Fiwano did not preserve it on the return address.');
    return done(false,
      'This connection link has expired or was already used — a setup link is good for a few '
      + 'minutes only. Press Connect again and finish without pausing.');
  }

  try {
    /* A secret of our own per channel, so each one's webhooks are
       verifiable independently. It is returned only on this call and
       never again, so it is stored in the same step. */
    const webhookSecret = crypto.randomBytes(24).toString('hex');

    const addr = await addresses(req);
    const { channelId: fiwanoChannelId, channelType, webhookSecret: confirmed } = await fiwano.exchangeCode({
      code, webhookUrl: addr.webhookUrl, webhookSecret, events: WEBHOOK_EVENTS,
    });

    await db.saveChannelBinding(session.agentId, session.ownerId, session.channelId, {
      secrets: {
        /* No Meta token here at all: Fiwano holds it. What we hold is
           the channel id and the secret that proves a webhook is real. */
        fiwanoChannelId,
        fiwanoWebhookSecret: confirmed || webhookSecret,
      },
      details: {
        provider: 'fiwano',
        /* What Fiwano was actually told to deliver to. Stored so a
           later change of domain can be detected and corrected
           without the owner reconnecting. */
        fiwanoWebhookUrl: addr.webhookUrl,
        fiwanoWebhookEvents: WEBHOOK_EVENTS,
        fiwanoChannelId,
        fiwanoChannelType: channelType || null,
        connectedVia: 'fiwano',
        displayName: null,
        displayIdentifier: null,
      },
    });

    await db.logIntegrationEvent(session.agentId, {
      channel: session.channelId, provider: 'fiwano', type: 'connect', ok: true,
      detail: 'Connected through Fiwano. Messages will arrive without a Meta app of our own.',
    });

    await db.consumeFiwanoSession(sessionId);
    done(true, `Your ${session.channelId} account is connected. Messages will now be answered by your AI employee.`);
  } catch (err) {
    await db.logIntegrationEvent(session.agentId, {
      channel: session.channelId, provider: 'fiwano', type: 'connect', ok: false,
      detail: err.message,
    }).catch(() => {});
    done(false, err.message);
  }
});

/* ---------------------------------------------------------------------
   3. THE WEBHOOK — answer in under five seconds, then work
--------------------------------------------------------------------- */

/* Messages already handled, so a retry does not answer twice. Their
   documentation is explicit that a slow response is retried and the
   same event can arrive more than once. Bounded, because this is a
   long-running process. */
const seen = new Map();
const SEEN_MAX = 5000;
const SEEN_TTL_MS = 30 * 60 * 1000;

function alreadyHandled(messageId) {
  if (!messageId) return false;
  const now = Date.now();
  if (seen.size > SEEN_MAX) {
    for (const [k, at] of seen) { if (now - at > SEEN_TTL_MS) seen.delete(k); }
    if (seen.size > SEEN_MAX) seen.clear();
  }
  if (seen.has(messageId)) return true;
  seen.set(messageId, now);
  return false;
}

function _resetSeen() { seen.clear(); }

router.post('/webhook', async (req, res) => {
  /* ACKNOWLEDGED FIRST, ALWAYS.

     Five seconds is the deadline, and generating an AI reply takes
     longer than that on purpose. Answering after the work would put
     this endpoint into their retry loop — seven deliveries of the same
     message, each one answered by the AI, and the customer receiving
     the reply several times. */
  res.status(200).json({ ok: true });

  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body || {}));

  let payload;
  try { payload = JSON.parse(raw.toString('utf-8')); } catch {
    console.warn('[fiwano] a webhook arrived that was not JSON.');
    return;
  }

  /* A DELIVERY FAILURE IS NEWS, AND IT HAS ITS OWN PATH.
     ------------------------------------------------------------------
     Fiwano sends message.failed when Meta would not deliver a reply
     the AI had already written. Before this was handled, that reply
     looked sent from here and the customer simply never heard back —
     the explanation existed only in Fiwano's dashboard.

     Handled before parseInbound, which is about customer messages and
     correctly ignores everything else. */
  if (payload && payload.event === 'message.failed') {
    const status = fiwano.parseStatus(payload);
    if (!status) return;

    const owner = db.findAgentByFiwanoChannel(status.fiwanoChannelId);
    if (!owner) return;

    const secrets = db.decryptChannelSecrets(owner.binding) || {};
    const proof = fiwano.verifySignature({
      rawBody: raw,
      header: req.get('X-Webhook-Signature'),
      secret: secrets.fiwanoWebhookSecret,
    });
    if (!proof.ok) {
      console.warn(`[fiwano] a delivery-failure notice was ignored: ${proof.reason}.`);
      return;
    }
    if (alreadyHandled(`failed:${status.messageId}`)) return;

    const e = status.explanation;

    /* THE LOG LINE IS SHORT ON PURPOSE.
       An activity entry is capped at 300 characters, which is the right
       size for a log. So it carries what happened, the cause, and the
       one thing not to do — and the full explanation is attached to the
       channel for "Why no reply?" to show, where there is room for it. */
    await db.logIntegrationEvent(owner.agentId, {
      channel: status.channel,
      provider: 'fiwano',
      type: 'reply_rejected_by_meta',
      ok: false,
      detail: [
        `Your AI answered a customer on ${status.channel}, but Meta would not deliver it.`,
        e.what,
        e.terminal ? 'Retrying or reconnecting will not help.' : null,
        'Press "Why no reply?" on this channel for what to do.',
        e.code ? `(Meta error ${e.code}.)` : null,
      ].filter(Boolean).join(' ').slice(0, 300),
    }).catch(() => {});

    /* Kept on the channel so the check can explain it in full, and so
       a failure is still findable tomorrow. */
    try {
      const d = (owner.binding && owner.binding.details) || {};
      await db.saveChannelBinding(owner.agentId, owner.binding.tenantId, owner.channelId, {
        secrets,
        details: {
          ...d,
          lastSendFailure: {
            at: status.at,
            recipient: status.recipient,
            code: e.code || null,
            what: e.what, why: e.why || null, fix: e.fix || null,
            terminal: !!e.terminal,
          },
        },
      });
    } catch { /* the log entry above is the important part */ }

    console.warn(
      `[fiwano] Meta refused a ${status.channel} reply for ${owner.agentId}`
      + `${e.code ? ` (error ${e.code})` : ''}: ${e.what}`);
    return;
  }

  const inbound = fiwano.parseInbound(payload);
  if (!inbound) return;                       // a status, an echo, or a non-text message

  const found = db.findAgentByFiwanoChannel(inbound.fiwanoChannelId);
  if (!found) {
    console.warn(
      `[fiwano] a ${inbound.channel} message arrived for channel ${inbound.fiwanoChannelId} `
      + 'but no AI employee is connected to it. It was probably disconnected here but not in Fiwano.');
    return;
  }

  /* THE SIGNATURE, CHECKED AGAINST THE RAW BYTES.

     Verified after the agent is known, because the secret is per
     channel. Anyone can reach this address, so without this a stranger
     could put words in a business's mouth. */
  const secrets = db.decryptChannelSecrets(found.binding) || {};
  const verdict = fiwano.verifySignature({
    rawBody: raw,
    header: req.get('X-Webhook-Signature'),
    secret: secrets.fiwanoWebhookSecret,
  });
  if (!verdict.ok) {
    console.warn(`[fiwano] a webhook for ${found.agentId} was ignored: ${verdict.reason}.`);
    await db.logIntegrationEvent(found.agentId, {
      channel: inbound.channel, provider: 'fiwano', type: 'webhook_rejected', ok: false,
      detail: `A message arrived that could not be proved genuine: ${verdict.reason}.`,
    }).catch(() => {});
    return;
  }

  if (alreadyHandled(inbound.messageId)) return;

  try {
    const { forwardToAgent } = require('./channels');
    const reply = await forwardToAgent(found.agentId, found.binding, {
      text: inbound.text,
      channel: inbound.channel,
      conversationId: inbound.conversationId,
      sender: inbound.sender,
    });

    const answer = typeof reply === 'string' ? reply : (reply && (reply.reply || reply.text));
    if (!answer) {
      await db.logIntegrationEvent(found.agentId, {
        channel: inbound.channel, provider: 'fiwano', type: 'reply_empty', ok: false,
        detail: 'Your AI employee was asked but produced no answer, so nothing was sent.',
      });
      return;
    }

    await fiwano.sendText({
      channelId: inbound.fiwanoChannelId,
      recipient: inbound.sender.id,
      text: answer,
    });

    await db.logIntegrationEvent(found.agentId, {
      channel: inbound.channel, provider: 'fiwano', type: 'replied', ok: true,
      detail: `Answered a ${inbound.channel} message.`,
    });
  } catch (err) {
    /* Every outcome recorded, because a reply that vanishes with no
       trace is the fault that cost the most time on the direct Meta
       path and must not be repeated here. */
    const offline = err.code === 'agent_offline';
    await db.logIntegrationEvent(found.agentId, {
      channel: inbound.channel, provider: 'fiwano', type: offline ? 'agent_offline' : 'reply_failed', ok: false,
      detail: offline
        ? `A customer messaged on ${inbound.channel} but your AI employee was not running, so nobody answered them.`
        : `Your AI answered, but the reply could not be delivered: ${err.message}`,
    }).catch(() => {});
    console.error(`[fiwano] could not answer a ${inbound.channel} message for ${found.agentId}: ${err.message}`);
  }
});

module.exports = router;
module.exports._resetSeen = _resetSeen;
module.exports._alreadyHandled = alreadyHandled;
