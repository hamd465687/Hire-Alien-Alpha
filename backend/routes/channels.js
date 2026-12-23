/* =====================================================================
   routes/channels.js
   ONE set of routes serving every channel. Adding a channel adds no
   route here — the :channelId parameter is resolved through the
   registry, so a new adapter is reachable the moment its file exists.
===================================================================== */
const express = require('express');
const router = express.Router();
const db = require('../db');
const { requireAuth } = require('../middleware');
const registry = require('../channels/registry');
const channelRouter = require('../channels/router');
/* Answers "why did my message not get a reply?" against the real Graph
   API, including the access-level requirement that produces total
   silence. See channels/meta-readiness.js. */
const metaReadiness = require('../channels/meta-readiness');

registry.loadAll();
const webSession = require('../channels/website-session');
const agentLink = require('../agent-link');

/* =====================================================================
   WHAT MAY REACH A BROWSER
   Built as an ALLOW-LIST, not by deleting known-bad keys. A deny-list
   silently starts leaking the moment an adapter adds a field.

   This exists because it was already happening: the Telegram and
   WooCommerce adapters return the generated webhook secret in their
   details so it can be stored, and that object was being sent straight
   to the dashboard. Anyone with the secret can forge messages into the
   agent.
===================================================================== */
const PUBLIC_DETAIL_KEYS = new Set([
  'number', 'business', 'quality', 'account', 'handle', 'shop', 'store',
  'currency', 'bot', 'name', 'note', 'deliversTo', 'numbers', 'snippet',
  'domain', 'subscribed', 'topics', 'manualStep', 'provisioned', 'scopes',
]);

function publicDetails(details) {
  if (!details || typeof details !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(details)) {
    if (PUBLIC_DETAIL_KEYS.has(k)) out[k] = v;
  }
  return out;
}

/* WHICH CHANNELS THIS PRODUCT ACTUALLY OFFERS.
   ---------------------------------------------------------------------
   Declared here, above the catalogue, because the catalogue must not be
   able to advertise a channel that cannot be connected.

   An adapter can exist in the folder without being sold. Telegram and
   WooCommerce are written and working but not offered; Shopify was
   removed from the product entirely. All of them were still listed by
   the catalogue, so any dashboard reading it would have shown a
   business a channel whose Connect button answers

       "That channel is not available."

   which reads as a broken product rather than as a channel that was
   never on sale. One list now decides both, so the two cannot drift. */
const ALLOWED_CHANNELS = new Set(['whatsapp', 'instagram', 'messenger', 'website', 'voice', 'phone']);

/* The catalogue the dashboard renders. Public: it is a menu, not data. */
router.get('/catalogue', (req, res) => {
  res.json({ channels: registry.catalogue().filter(c => ALLOWED_CHANNELS.has(c.id)) });
});

/* Setup instructions for one channel, written for a non-technical
   reader. Kept server-side so wording can be fixed without asking
   anyone to update an app. */
router.get('/:channelId/setup', (req, res) => {
  const A = registry.get(req.params.channelId);
  if (!A) return res.status(404).json({ error: 'No such channel.' });
  res.json({ id: A.id, label: A.label, icon: A.icon, description: A.description, setup: A.setup, capabilities: A.capabilities });
});

/* Runs the five connect steps for one agent's channel.
   Credentials arrive here once, are used, and are stored encrypted —
   never returned to the browser afterwards.
   ALLOWED_CHANNELS is declared above, beside the catalogue, so the list
   of what is offered and the list of what will connect are the same. */

router.post('/:channelId/connect/:agentId', requireAuth, async (req, res) => {
  /* The third way in. All three share one rule, so a customer cannot
     reach the phone by picking whichever route was left unguarded. */
  {
    /* Asked about THIS AI employee: a plan belongs to an employee, so
       all three ways in have to ask the same question about the same
       employee, or an uncovered one reaches a channel by whichever
       route was left asking about the account. */
    const denied = require('../plan-guard').checkChannel(req.userId, req.params.channelId, req.params.agentId);
    if (denied) return res.status(denied.status).json(denied.body);
  }
  /* An adapter may exist in the folder without being offered. Shopify
     was removed from the product but its adapter would still have been
     reachable by anyone posting to its URL directly — a channel the
     owner cannot see or disconnect. */
  if (!ALLOWED_CHANNELS.has(req.params.channelId)) {
    return res.status(400).json({ error: 'That channel is not available.' });
  }
  const { channelId, agentId } = req.params;
  const agent = db.getAgentById(agentId, req.userId);
  if (!agent) return res.status(404).json({ error: 'Agent not found.' });
  if (!registry.has(channelId)) return res.status(404).json({ error: 'No such channel.' });

  const publicBase = (process.env.PUBLIC_BACKEND_URL || '').replace(/\/$/, '');
  const publicUrl = agent.runtimeUrl && !/localhost|127\.0\.0\.1/.test(agent.runtimeUrl)
    ? agent.runtimeUrl : publicBase;

  try {
    const result = await channelRouter.connectChannel({
      channelId,
      config: { agentId, tenantId: req.userId, cdnBase: publicBase },
      secrets: req.body?.secrets || {},
      publicUrl,
      log: (m, level) => db.logIntegrationEvent(agentId, { channel: channelId, type: 'connect_step', ok: level !== 'error', detail: m }),
    });

    await db.logIntegrationEvent(agentId, {
      channel: channelId, provider: channelId, type: 'connect', ok: result.ok,
      detail: result.ok ? 'Connected.' : `Failed at ${result.failedAt}: ${result.error}`,
    });

    if (!result.ok) {
      return res.status(400).json({ ok: false, failedAt: result.failedAt, error: result.error, steps: result.steps });
    }

    /* THE IDS AN INBOUND MESSAGE IS ROUTED BY MUST BE STORED.

       findAgentByMetaAccountId matches an incoming webhook to an agent
       by the Meta ids held in binding.details. The adapter's own
       details describe the account for a human — the number, the
       business name, the quality rating — and carry no ids at all. So a
       channel connected through this route was reachable in the
       dashboard and completely unroutable: every message Meta
       delivered was logged as "no AI employee is connected to it".

       The ids come in with the secrets, which must never leave the
       server. These particular ones are not secret — Meta puts them in
       every webhook it sends — so they are copied out into details
       where the router can see them, and the credentials stay where
       they belong. */
    const secrets = req.body?.secrets || {};
    const routingIds = {};
    for (const k of ['phoneNumberId', 'wabaId', 'pageId', 'igId', 'accountId', 'externalAccountId']) {
      if (secrets[k]) routingIds[k] = String(secrets[k]);
    }

    await db.saveChannelBinding(agentId, req.userId, channelId, {
      secrets,
      details: { ...(result.details || {}), ...routingIds },
    });

    /* Only safe facts go back. A token that reached a browser would be
       one screenshot away from being public. */
    res.json({
      ok: true,
      steps: result.steps.map(s => ({ step: s.step, ok: s.ok !== false })),
      details: publicDetails(result.details),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/* Which channels this agent has, and whether they are actually working. */
router.get('/status/:agentId', requireAuth, async (req, res) => {
  const agent = db.getAgentById(req.params.agentId, req.userId);
  if (!agent) return res.status(404).json({ error: 'Agent not found.' });
  const bindings = db.getChannelBindings(req.params.agentId, req.userId) || {};

  /* Same filter as the catalogue: a status row for a channel nobody can
     connect would show a business a permanently "Not connected" tile it
     has no way to act on. */
  const out = registry.catalogue().filter(c => ALLOWED_CHANNELS.has(c.id)).map(c => {
    const b = bindings[c.id];
    return {
      ...c,
      connected: !!b,
      status: b ? (b.lastHealth?.ok === false ? 'error' : 'connected') : 'not_connected',
      details: b ? publicDetails(b.details) : null,
      lastError: b?.lastHealth?.error || null,
      connectedAt: b?.connectedAt || null,
    };
  });
  res.json({ channels: out });
});

/* Asks the provider whether the connection still works, rather than
   trusting a flag set at connect time. */
router.post('/:channelId/health/:agentId', requireAuth, async (req, res) => {
  const { channelId, agentId } = req.params;
  const agent = db.getAgentById(agentId, req.userId);
  if (!agent) return res.status(404).json({ error: 'Agent not found.' });
  const binding = (db.getChannelBindings(agentId, req.userId) || {})[channelId];
  if (!binding) return res.status(400).json({ error: 'That channel is not connected.' });

  try {
    const adapter = registry.create(channelId, {
      config: { agentId, tenantId: req.userId },
      secrets: db.decryptChannelSecrets(binding),
      log: () => {},
    });
    const health = await adapter.healthCheck();
    await db.saveChannelHealth(agentId, req.userId, channelId, health);
    await db.logIntegrationEvent(agentId, { channel: channelId, type: 'health_check', ok: health.ok, detail: health.error || 'Healthy.' });
    res.json(health);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

/* =====================================================================
   "WHY DID MY MESSAGE NOT GET A REPLY?" — ANSWERED BEFORE TESTING AGAIN

   A health check confirms we can reach Meta. It cannot tell the owner
   whether Meta will DELIVER a message to us, and that is the fault that
   cost days: a second personal account messaged the business, Meta
   dropped it because that account has no role on the Meta app, and
   every screen here correctly said the channel was connected.

   This checks everything that can be checked — the token's validity and
   its actual permissions, the app-level webhook subscription and its
   callback address, the account's own subscription — and always states
   the access-level requirement, which no API call can confirm.
===================================================================== */
router.get('/:channelId/readiness/:agentId', requireAuth, async (req, res) => {
  const { channelId, agentId } = req.params;
  if (!['whatsapp', 'instagram', 'messenger'].includes(channelId)) {
    return res.status(400).json({ error: 'This check is for the Meta channels: WhatsApp, Instagram and Messenger.' });
  }
  const agent = db.getAgentById(agentId, req.userId);
  if (!agent) return res.status(404).json({ error: 'Agent not found.' });

  const binding = (db.getChannelBindings(agentId, req.userId) || {})[channelId];
  if (!binding) return res.status(400).json({ error: 'That channel is not connected.' });

  /* A FIWANO CHANNEL GETS A FIWANO DIAGNOSIS.
     ------------------------------------------------------------------
     The Meta checks below are about OUR Meta app — its token, its
     access level, its App Review. A Fiwano channel has none of those,
     and running them produced advice that was actively wrong: "this
     channel has no saved access token, disconnect and connect again".
     There is no token on this route by design, and reconnecting costs
     a paid subscription slot while fixing nothing.

     Reported by an owner whose messages were failing with HTTP 307 —
     a redirecting delivery address, which this check names first. */
  const d = (binding.details) || {};
  if (d.provider === 'fiwano' || d.connectedVia === 'fiwano') {
    const { canonicalBase } = require('../public-url');
    const canonical = await canonicalBase(req).catch(() => null);
    const expectedWebhook = canonical && canonical.base
      ? `${canonical.base}/api/channels/fiwano/webhook` : null;

    const report = await require('../channels/fiwano-readiness').check({
      channelId,
      secrets: db.decryptChannelSecrets(binding),
      details: d,
      expectedWebhook,
      canonical,
      agentOnline: agentLink.isOnline(agentId),
    });

    await db.logIntegrationEvent(agentId, {
      channel: channelId, provider: 'fiwano', type: 'readiness_check', ok: report.ready,
      detail: report.ready
        ? 'Checked: nothing found that would stop a message being answered.'
        : `Checked: ${report.blockers} thing(s) would stop a message being answered.`,
    }).catch(() => {});

    return res.json(report);
  }

  try {
    const report = await metaReadiness.check({
      channelId,
      secrets: db.decryptChannelSecrets(binding),
      appId: process.env.META_APP_ID,
      appSecret: process.env.META_APP_SECRET,
      publicBackendUrl: process.env.PUBLIC_BACKEND_URL,
    });

    /* Recorded, so the owner can see when it was last checked and what
       it said — and so a blocker found here is visible in the same place
       as everything else that went wrong. */
    await db.logIntegrationEvent(agentId, {
      channel: channelId, provider: 'meta', type: 'readiness_check', ok: report.ready,
      detail: report.ready
        ? 'Everything we can check is in order.'
        : `${report.blockers} thing${report.blockers === 1 ? '' : 's'} would stop a message arriving: `
          + report.findings.filter(f => f.level === 'blocker').map(f => f.title).join('; '),
    });

    res.json(report);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

router.delete('/:channelId/:agentId', requireAuth, async (req, res) => {
  const { channelId, agentId } = req.params;
  const binding = (db.getChannelBindings(agentId, req.userId) || {})[channelId];
  if (binding) {
    try {
      const adapter = registry.create(channelId, { config: { agentId }, secrets: db.decryptChannelSecrets(binding), log: () => {} });
      if (typeof adapter.disconnect === 'function') await adapter.disconnect();
    } catch { /* disconnecting from our side must still succeed */ }
  }
  const ok = await db.removeChannelBinding(agentId, req.userId, channelId);
  if (!ok) return res.status(404).json({ error: 'Agent not found.' });
  await db.logIntegrationEvent(agentId, { channel: channelId, type: 'disconnect', ok: true, detail: 'Disconnected.' });
  res.json({ ok: true });
});

/* THE UNIVERSAL WEBHOOK.
   Every provider delivers here. No channel needs its own endpoint. */
/* =====================================================================
   THE APP-LEVEL META WEBHOOK
   ---------------------------------------------------------------------
   Meta gives you ONE callback URL per app for Messenger and Instagram,
   and it never carries an agent id. Every delivery identifies only the
   Page or Instagram account:

       { "entry": [ { "id": "<page id>", "messaging": [ ... ] } ] }

   The per-agent route below cannot serve this: Meta has no way to know
   the agent id, and the verification handshake fails on a URL with a
   placeholder in it — so the webhook could not even be saved.

   This is the URL to paste into the Meta dashboard:

       https://yourdomain.com/api/channels/meta/webhook

   GET  answers Meta's verification using META_WEBHOOK_VERIFY_TOKEN.
   POST checks the signature, finds whose account it is, and hands the
        message to that agent.
===================================================================== */
router.get('/meta/webhook', (req, res) => {
  const q = req.query || {};
  const expected = process.env.META_WEBHOOK_VERIFY_TOKEN;
  if (q['hub.mode'] !== 'subscribe') return res.status(400).send('Expected a subscribe request.');
  if (!expected) {
    console.warn('[meta] a webhook verification arrived but META_WEBHOOK_VERIFY_TOKEN is not set. See COMPLETE-MANUAL.md, Part O.');
    return res.status(503).send('This server has no webhook verify token configured yet.');
  }
  /* Compared in constant time: a token checked with === leaks its length
     and content to anyone willing to measure. */
  const given = String(q['hub.verify_token'] || '');
  const a = Buffer.from(given);
  const b = Buffer.from(String(expected));
  const same = a.length === b.length && require('crypto').timingSafeEqual(a, b);
  if (!same) return res.status(403).send('Verification failed.');
  /* Raw text, not JSON. Sending JSON here is the classic reason a
     verification fails while looking correct. */
  return res.type('text/plain').send(String(q['hub.challenge'] || ''));
});

router.post('/meta/webhook', async (req, res) => {
  /* Meta retries anything that is not answered quickly, so this replies
     first and does the work afterwards. */
  res.status(200).send('EVENT_RECEIVED');

  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body || {}));
  const secret = process.env.META_APP_SECRET;
  const sig = String(req.headers['x-hub-signature-256'] || '');

  if (!secret) {
    console.error('[meta] a webhook arrived but META_APP_SECRET is not set — refusing to trust it.');
    return;
  }
  const expected = 'sha256=' + require('crypto').createHmac('sha256', secret).update(raw).digest('hex');
  const sa = Buffer.from(sig); const sb = Buffer.from(expected);
  if (sa.length !== sb.length || !require('crypto').timingSafeEqual(sa, sb)) {
    console.warn('[meta] a webhook failed its signature check and was ignored.');
    return;
  }

  let payload;
  try { payload = JSON.parse(raw.toString('utf-8')); } catch { return; }

  /* Which channel is this? Meta says so in "object". */
  const object = String(payload.object || '');
  const channelId = object === 'instagram' ? 'instagram'
    : object === 'page' ? 'messenger'
    : object === 'whatsapp_business_account' ? 'whatsapp'
    : null;
  if (!channelId) {
    console.warn(`[meta] ignored a webhook for an unknown object type "${object}".`);
    return;
  }

  for (const entry of payload.entry || []) {
    /* For WhatsApp the account id is on the change value, not the entry. */
    const candidates = [entry.id];
    for (const ch of entry.changes || []) {
      const md = ch.value && ch.value.metadata;
      if (md && md.phone_number_id) candidates.push(md.phone_number_id);
    }

    let found = null;
    for (const id of candidates.filter(Boolean)) {
      found = db.findAgentByMetaAccountId(channelId, id);
      if (found) break;
    }
    if (!found) {
      console.warn(`[meta] a ${channelId} message arrived for account ${candidates.join('/')} `
        + 'but no AI employee is connected to it. It was probably disconnected here without being removed in Meta.');
      continue;
    }

    try {
      /* Reuses the per-agent path so there is one delivery route, not
         two that can drift apart. */
      const binding = db.getChannelBindingPublic(found.agentId, channelId);
      if (!binding) {
        console.warn(`[meta] ${found.agentId} is connected to ${channelId} but has no stored credentials yet.`);
        continue;
      }
      const one = Buffer.from(JSON.stringify({ object, entry: [entry] }));
      const result = await channelRouter.handleInbound({
        channelId,
        rawBody: one,
        /* The signature was already checked above, against the whole
           body. Re-checking it here against this single entry would
           fail, because the bytes differ. */
        headers: { ...req.headers, 'x-hub-signature-256': undefined, 'x-signature-verified': 'platform' },
        query: {},
        binding: {
          tenantId: binding.tenantId,
          agentId: found.agentId,
          config: { agentId: found.agentId, tenantId: binding.tenantId },
          secrets: db.decryptChannelSecrets(binding),
        },
        runtime: async (event) => forwardToAgent(found.agentId, binding, event),
        log: (m, level) => db.logIntegrationEvent(found.agentId, {
          channel: channelId, type: 'inbound', ok: level !== 'error', detail: m,
        }),
      });
      if (!result.ok) {
        console.warn(`[meta] ${channelId} message for ${found.agentId} was rejected: ${result.reason}`);
        await db.logIntegrationEvent(found.agentId, {
          channel: channelId, provider: 'meta', type: 'inbound_rejected', ok: false,
          detail: result.reason || 'The message was not accepted.',
        });
      }

      /* =================================================================
         A REPLY META REFUSED LEFT NO TRACE AT ALL.

         The hardest failure in this whole system to diagnose, and the
         one behind "I message the connected account and no reply comes
         back": the webhook arrived, the agent was asked, it answered
         correctly, the reply was handed to Meta — and Meta said no.
         Expired page token, the 24-hour reply window, a recipient it
         will not accept. From the outside: silence. From the inside:
         nothing written anywhere. The dashboard showed a healthy
         connection and the integration log showed only "Connected".

         The router does call its log callback for this, and that
         callback writes an event — but a refused send was observed
         producing no event at all, so it is no longer left to that
         alone. Every per-message outcome is recorded HERE, where the
         agent is known for certain and the write can be awaited.
      ================================================================= */
      for (const r of (result.results || [])) {
        if (r.sendError) {
          await db.logIntegrationEvent(found.agentId, {
            channel: channelId, provider: 'meta', type: 'reply_refused', ok: false,
            detail: `Your AI answered, but ${channelId} refused to deliver the reply: ${r.sendError}`,
          });
          console.error(`[meta] ${channelId} refused our reply for ${found.agentId}: ${r.sendError}`);
        } else if (r.error) {
          await db.logIntegrationEvent(found.agentId, {
            channel: channelId, provider: 'meta', type: 'reply_failed', ok: false,
            detail: r.offline
              ? `A customer messaged on ${channelId} but your AI employee was not running, so nobody answered them.`
              : `Your AI employee could not answer a ${channelId} message: ${r.error}`,
          });
        } else if (r.replied) {
          await db.logIntegrationEvent(found.agentId, {
            channel: channelId, provider: 'meta', type: 'replied', ok: true,
            detail: `Answered a ${channelId} message.`,
          });
        }
      }
    } catch (err) {
      console.error(`[meta] could not deliver a ${channelId} message to ${found.agentId}: ${err.message}`);
      await db.logIntegrationEvent(found.agentId, {
        channel: channelId, provider: 'meta', type: 'inbound_error', ok: false,
        detail: err.message,
      }).catch(() => { /* the console line above is the fallback */ });
    }
  }
});

router.post('/:channelId/webhook/:agentId', async (req, res) => {
  const { channelId, agentId } = req.params;
  const binding = db.getChannelBindingPublic(agentId, channelId);
  if (!binding) return res.status(404).send('Unknown channel binding.');

  const result = await channelRouter.handleInbound({
    channelId,
    rawBody: req.body,
    headers: req.headers,
    query: req.query,
    binding: {
      tenantId: binding.tenantId,
      agentId,
      config: { agentId, tenantId: binding.tenantId },
      secrets: db.decryptChannelSecrets(binding),
    },
    runtime: async (event) => forwardToAgent(agentId, binding, event),
    log: (m, level) => db.logIntegrationEvent(agentId, { channel: channelId, type: 'inbound', ok: level !== 'error', detail: m }),
  });

  if (!result.ok) return res.status(result.status || 400).send(result.reason || 'Rejected.');
  res.json({ ok: true, handled: result.handled });
});

/* Providers verify a webhook with a GET before sending anything. */
router.get('/:channelId/webhook/:agentId', async (req, res) => {
  const { channelId, agentId } = req.params;
  const binding = db.getChannelBindingPublic(agentId, channelId);

  /* A VERIFICATION WITH THE RIGHT TOKEN IS ANSWERED EVEN WITHOUT A
     BINDING.

     This returned 404 whenever no binding existed, and Meta reported it
     as "(#2200) callback verification failed ... HTTP status code 404",
     which reads like a missing route and sends people hunting through
     permissions. The connect flow no longer asks for verification
     before the binding exists, so that specific race is gone — but Meta
     re-verifies a callback whenever it is re-saved in the dashboard,
     and at that moment there may legitimately be no binding for this
     agent yet.

     Echoing the challenge reveals nothing: the value came from Meta in
     the first place. What must be checked is the verify token, so that
     is what is checked — against the platform token, since there is no
     binding to hold a per-account one. Without a token configured we
     refuse, rather than echo for anybody who asks. */
  if (!binding) {
    const mode = req.query['hub.mode'];
    const sent = req.query['hub.verify_token'];
    const expected = process.env.META_WEBHOOK_VERIFY_TOKEN || '';

    if (mode === 'subscribe' && expected && sent === expected) {
      return res.type('text/plain').send(String(req.query['hub.challenge'] || ''));
    }
    if (mode === 'subscribe') {
      /* 403, not 404. The address exists; the caller did not prove it
         was Meta. Saying "not found" about a route that is right there
         is what made this so hard to place. */
      console.warn(`[webhook] verification for ${channelId}/${agentId} refused: `
        + (expected ? 'the verify token did not match META_WEBHOOK_VERIFY_TOKEN.' : 'META_WEBHOOK_VERIFY_TOKEN is not set.'));
      return res.status(403).send('Verification failed.');
    }
    return res.status(404).send('Unknown channel binding.');
  }
  try {
    const adapter = registry.create(channelId, { config: { agentId }, secrets: db.decryptChannelSecrets(binding), log: () => {} });
    const verdict = await adapter.receiveEvent({ rawBody: Buffer.from(''), headers: req.headers, query: req.query });
    if (verdict.ok && verdict.challengeResponse !== undefined) {
      // Must be raw text. Sending JSON here is the classic reason a
      // webhook verification fails while looking correct.
      return res.type('text/plain').send(verdict.challengeResponse);
    }
    res.status(403).send('Verification failed.');
  } catch (err) {
    res.status(500).send('Verification error.');
  }
});

/* Hands a universal event to the agent runtime on the customer's own
   machine. The runtime never learns which channel it came from. */
async function forwardToAgent(agentId, binding, event) {
  /* A FROZEN AGENT ANSWERS NOBODY, IMMEDIATELY.
     ------------------------------------------------------------------
     Suspending an agent set a flag and asked the desktop app to stop
     itself on its next poll. That is cooperation, not enforcement: the
     flag was written, exported as isAgentApproved — and then called
     from nowhere at all. So between the admin pressing Freeze and the
     app noticing, a suspended agent kept answering customers; and an
     app that never polled kept answering indefinitely.

     Checked here, where every channel's messages pass through, so a
     freeze takes effect on the very next message whatever the app is
     doing. The same check guards the phone and the website widget.

     This is the enforcement half of "the admin can freeze any agent at
     any time", and without it the button was decoration. */
  const frozen = db.getAgentByIdPublic(agentId);
  if (frozen && !db.isAgentApproved(frozen)) {
    await db.logIntegrationEvent(agentId, {
      channel: (event && event.channel) || 'unknown',
      type: 'blocked_suspended', ok: false,
      detail: 'A customer messaged, but this AI employee is suspended, so it did not answer.',
    }).catch(() => {});
    const e = new Error('This AI employee has been suspended by the administrator.');
    e.code = 'agent_suspended';
    throw e;
  }

  /* DOWN THE LINE THE COMPUTER ALREADY OPENED — FIRST CHOICE, ALWAYS.

     This function used to go straight to agent.runtimeUrl, which is
     http://localhost:8787 on the owner's own machine unless they had
     manually started a tunnel and kept it running. A shop's laptop
     behind a home router is not reachable from the internet, so every
     inbound WhatsApp, Instagram and Messenger message failed here with
     "has not been opened to the internet yet" — a line in OUR log that
     the business owner never saw. The dashboard said Connected, Meta
     delivered faithfully, and the customer got silence.

     The desktop app now holds an outbound connection open, so we hand
     the message down that instead. Nothing has to be reachable, no
     tunnel, no port, no router. See agent-link.js. */
  /* UP, not merely parked: see the note in agent-link's ask(). A
     message that arrives in the gap between two of the app's requests
     is queued and collected on the next one, rather than falling
     through to a tunnel that a home computer does not have. */
  if (agentLink.isUp(agentId, db)) {
    return agentLink.ask(agentId, event, { db });
  }

  const agent = db.getAgentByIdPublic(agentId);

  /* The tunnel path is kept as a fallback, because an agent genuinely
     published at a public address should still work — but it is no
     longer the only way, and no longer the normal way. */
  if (!agent?.runtimeUrl || /localhost|127\.0\.0\.1/.test(agent.runtimeUrl)) {
    const err = new Error(
      'This AI employee is not connected right now. Open the Hire Alien app on the computer where it runs '
      + 'and make sure it says Running.');
    err.code = 'agent_offline';
    throw err;
  }

  console.log(`[inbound] no open link for ${agentId}; falling back to its published address.`);

  const r = await fetch(agent.runtimeUrl.replace(/\/$/, '') + '/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: event.text,
      channel: event.channel,
      conversation_id: event.conversationId,
    }),
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw new Error(`The AI employee replied ${r.status}.`);
  const data = await r.json();
  return { reply: data.reply, extracted: data.extracted_data };
}

/* The Web SDK posts here. Kept separate from the provider webhook
   because the reply travels back on this same request — a website
   visitor is watching a typing indicator, not waiting for a push. */
/* Issues a session for a visitor. Called once when the widget loads.

   This is where the domain is checked: a page on a domain the business
   never connected gets nothing, so a stranger cannot embed the widget
   on their own site and spend someone else's AI credit. */
router.post('/website/session/:agentId', express.json({ limit: '4kb' }), async (req, res) => {
  const { agentId } = req.params;
  const agent = db.getAgentByIdPublic(agentId);
  if (!agent) return res.status(404).json({ error: 'Unknown agent.' });

  let binding = db.getChannelBindingPublic(agentId, 'website');

  /* =====================================================================
     SET UP IN ONE STORE AND NOT THE OTHER — REPAIR IT AND CARRY ON
     ---------------------------------------------------------------------
     THE OWNER'S REPORT: the bubble says "this chat is not switched on
     for this site", on a website they had added in their dashboard.

     This is where that sentence comes from, and for a business that set
     its website up on an older release it was permanent: the connection
     record held the domains they typed, the binding the widget reads did
     not exist, and the one screen that could have created it reported
     success without doing so.

     So before refusing a visitor, the binding is rebuilt from the
     owner's own connection record. It invents nothing — the allow-list
     is still exactly the domains they configured — and it only acts when
     a website connection is already there and not disconnected. See
     db.repairWebsiteBinding.

     Never allowed to throw: a repair that fails must still end in an
     honest refusal rather than a 500. */
  if (!binding && typeof db.repairWebsiteBinding === 'function') {
    binding = await db.repairWebsiteBinding(agentId).catch(() => null);
  }

  if (!binding || binding.disconnected) {
    return res.status(403).json({ error: 'This chat is not switched on.' });
  }

  /* The browser cannot lie about Origin — it is set by the browser
     itself, not by page script. That is what makes it usable here. */
  const origin = req.get('origin') || req.get('referer') || '';
  const connected = webSession.connectedDomainsOf(binding);

  if (connected.length && !webSession.originAllowed(origin, connected)) {
    /* =====================================================================
       A REFUSAL THE OWNER CAN ACTUALLY SEE AND FIX
       ---------------------------------------------------------------------
       THE OWNER'S REPORT: "the code snippet doesn't work — I paste it in
       Bolt where I created my website and it doesn't work."

       This is where that ended up. The widget loaded correctly, asked for
       a session from the preview domain Bolt had given the site, and was
       refused because that is not the domain typed into the dashboard.
       The visitor saw "Could not reach us just now"; the owner saw
       nothing at all, anywhere. A server log line they will never read is
       not a diagnosis.

       The refusal is now RECORDED AGAINST THE CONNECTION, naming the
       exact domain that was turned away — so it appears in the same
       "what each connection actually did" list the owner already checks,
       and the fix is to add that domain rather than to guess.

       Recorded once per domain per hour: a page that keeps retrying must
       not fill the log, and the owner only needs to be told once.
    ===================================================================== */
    const refusedFrom = webSession.normaliseDomain(origin) || '(no domain)';
    console.warn(`[widget] refused ${refusedFrom} for agent ${agentId} — connected: ${connected.join(', ')}.`);

    /* =====================================================================
       "ADD IT TO THIS CONNECTION" IS NOT ADVICE THE OWNER CAN TAKE
       ---------------------------------------------------------------------
       THE OWNER'S REPORT quoted this very message back, with the address
       in it:

         zp1v56uxy8rdx5ypatb0ockcb9tr6a-oci3--5173--0df13572.local-
         credentialless.webcontainer-api.io

       That is a session id, a port and a hash. A site builder generates
       a new one every time the owner opens their project, so by the time
       they have read this message the address has already changed.
       Telling them to add it is telling them to chase something that no
       longer exists.

       What IS stable is the family it belongs to. So where the refused
       address is a known builder's sandbox, the event says so and the
       dashboard offers the decision that actually helps — in one click,
       made by the owner, visible in their allowed list, removable at
       any time. See channels/preview-hosts.js.
    ===================================================================== */
    const advice = require('../channels/preview-hosts').adviceFor(refusedFrom);

    if (shouldReportRefusal(agentId, refusedFrom)) {
      await db.logIntegrationEvent(agentId, {
        channel: 'website', type: 'domain_not_allowed', ok: false,
        detail: `The chat bubble loaded on ${refusedFrom}, but that website is not on this `
          + `connection's list (${connected.join(', ')}), so it was not allowed to answer. `
          + (advice ? advice.explain
            : `If ${refusedFrom} is your site — a preview from a site builder, a staging `
              + 'address, or a new domain — add it below and it will work immediately.'),
        /* What the owner can do about it, as data. The dashboard turns
           each of these into one button. */
        allow: [
          { domain: refusedFrom, label: `Allow ${refusedFrom}` },
          ...(advice ? [{ domain: advice.family, label: advice.allowFamilyLabel }] : []),
        ],
      }).catch(() => {});
    }

    return res.status(403).json({
      error: 'This chat is not enabled for this website.',
      code: 'domain_not_allowed',
      /* Named so the widget can print something a developer pasting a
         snippet can act on, in the one place they are looking: the
         browser console. */
      domain: refusedFrom,
      allowed: connected,
      /* So a developer reading the browser console is told the same
         thing the dashboard shows, rather than having to find it. */
      previewFamily: advice ? advice.family : null,
    });
  }

  /* IT IS INSTALLED, AND THE OWNER SHOULD BE TOLD SO.
     -------------------------------------------------------------------
     The widget now asks for a session as soon as it loads, so this is
     the moment we learn the snippet is on a real page. Until now a
     connection stayed "Configuring" until somebody actually chatted, so
     an owner who pasted the code correctly had no way to tell whether
     they had. */
  markInstalled(agentId, binding, webSession.normaliseDomain(origin)).catch(() => {});

  res.json({
    session: webSession.issueSession(agentId),
    agentName: agent.name || 'Assistant',
    welcome: binding.welcomeMessage || null,
  });
});

/* One report per domain per hour. A page that reloads in a loop must
   not fill the owner's log with the same sentence. */
const refusalsReported = new Map();
function shouldReportRefusal(agentId, domain) {
  const key = `${agentId}:${domain}`;
  const last = refusalsReported.get(key) || 0;
  if (Date.now() - last < 3600_000) return false;
  refusalsReported.set(key, Date.now());
  /* Bounded: one entry per domain that has ever been refused, and a
     platform with a lot of those has a bigger problem than memory. */
  if (refusalsReported.size > 2000) refusalsReported.clear();
  return true;
}

/* Marks the website connection as live the first time the widget is
   seen on a page, and records which domain it was seen on.

   TWO GUARDS, BECAUSE THEY ARE GUARDING DIFFERENT THINGS.
   -------------------------------------------------------------------
   There used to be one, and it was the reason a card stuck on
   "Finishing setup" could never recover.

   The old guard was set the moment this function was ENTERED, so from
   the second page view onwards — every page view for the rest of the
   process's life — it returned immediately. When the underlying fix
   for the stuck card went into db.markWebsiteInstalled, this guard
   meant the one code path that could apply it was never reached again.
   Measured: a card reset to `configuring` stayed `configuring` through
   further page views from the connected domain.

   So:
     - `logged` stops the owner's activity log filling with the same
       "the bubble is live on your site" line on every page view. That
       is cosmetic and once-per-process is right for it.
     - `confirmed` records WHEN the connection record was last seen
       CONNECTED. Until it has been, every page view retries, so a card
       left stuck by an older release heals on the next page view.

   WHY `confirmed` HOLDS A TIME AND NOT JUST A FLAG.
   -------------------------------------------------------------------
   A plain flag was the first version, and it meant "this agent's card
   is right, and will be for the life of this process". That is an
   assumption about the database, held indefinitely, by a cache that
   cannot be told otherwise. A card that went stale afterwards — by a
   disconnect and reconnect, a restore, an admin edit — could never be
   corrected again, because the one code path that fixes it had already
   decided it had nothing to do.

   Found by a test that reset a confirmed card and then loaded a page:
   the card stayed wrong. In production that sequence arrives via a
   deploy, which restarts the process and empties this cache, so it
   would have looked fine. It would also have been one restart away
   from looking fine for the wrong reason.

   So the answer is re-checked once a minute per agent. Steady state is
   one database read per agent per minute however busy the site is, and
   anything that puts a card out of step self-corrects within a minute
   rather than never. */
const installLogged = new Set();
const installConfirmed = new Map();
/* Tunable so a test can exercise the RE-CHECK rather than only the
   fresh-process case. Without a knob the only honest test would wait a
   real minute, and the tempting alternative — testing a freshly started
   server — proves the easy half and silently skips the half that was
   wrong. */
const RECONFIRM_AFTER_MS = Number(process.env.WEBSITE_RECONFIRM_MS) > 0
  ? Number(process.env.WEBSITE_RECONFIRM_MS)
  : 60_000;

async function markInstalled(agentId, binding, domain) {
  const key = `${agentId}:${domain || ''}`;

  if (!installLogged.has(key)) {
    installLogged.add(key);
    if (installLogged.size > 5000) installLogged.clear();
    await db.logIntegrationEvent(agentId, {
      channel: 'website', type: 'widget_loaded', ok: true,
      detail: `The chat bubble is live on ${domain || 'your website'}.`,
    }).catch(() => {});
  }

  const lastConfirmed = installConfirmed.get(agentId) || 0;
  if (Date.now() - lastConfirmed < RECONFIRM_AFTER_MS) return;
  if (typeof db.markWebsiteInstalled !== 'function') return;

  const result = await db.markWebsiteInstalled(agentId, domain).catch(() => null);
  /* Recorded only once it is genuinely right. markWebsiteInstalled
     reports the connection it left behind, so this is the record
     speaking rather than our assumption about it. */
  if (result && result.connectionConnected) {
    installConfirmed.set(agentId, Date.now());
    if (installConfirmed.size > 5000) installConfirmed.clear();
  }
}

router.post('/website/message/:agentId', express.json({ limit: '32kb' }), async (req, res) => {
  const { agentId } = req.params;
  const agent = db.getAgentByIdPublic(agentId);
  if (!agent) return res.status(404).json({ error: 'Unknown agent.' });

  /* A disconnected website must stop answering. Previously the widget
     kept working after the owner disconnected it, which is both a
     surprise and a bill they did not agree to. */
  let binding = db.getChannelBindingPublic(agentId, 'website');
  /* The same repair as the session endpoint, and it has to be here too.
     A visitor who got a session from a repaired binding would otherwise
     have their first message refused by this check — the chat would
     open, accept what they typed, and then say it was switched off,
     which reads worse than never opening. */
  if (!binding && typeof db.repairWebsiteBinding === 'function') {
    binding = await db.repairWebsiteBinding(agentId).catch(() => null);
  }
  if (!binding || binding.disconnected) {
    return res.status(403).json({ error: 'This chat has been switched off.' });
  }

  /* The session must be one WE issued, for THIS agent. The visitor id
     comes out of it rather than out of the request body — a visitor
     supplying someone else's id was being handed that person's
     conversation. */
  const session = webSession.readSession(req.body?.session, agentId);
  if (!session) {
    return res.status(401).json({ error: 'Your chat session has expired. Refresh the page.', code: 'session_invalid' });
  }

  const origin = req.get('origin') || req.get('referer') || '';
  const connected = webSession.connectedDomainsOf(binding);
  if (connected.length && !webSession.originAllowed(origin, connected)) {
    return res.status(403).json({
      error: 'This chat is not enabled for this website.',
      code: 'domain_not_allowed',
      domain: webSession.normaliseDomain(origin) || '(no domain)',
    });
  }

  const rate = webSession.checkRate(agentId, session.visitorId);
  if (!rate.allowed) {
    res.set('Retry-After', Math.ceil((rate.retryAfterMs || 60000) / 1000));
    return res.status(429).json({
      error: rate.scope === 'visitor'
        ? 'You are sending messages very quickly. Please wait a moment.'
        : 'This chat is very busy right now. Please try again shortly.',
    });
  }

  const message = String(req.body?.message || '').trim();
  if (!message) return res.status(400).json({ error: 'A message is required.' });

  /* A suspended agent does not answer the website either. Checked here
     as well as in forwardToAgent, because the widget is a separate way
     in and a freeze that covered only some doors would not be a freeze. */
  {
    const a = db.getAgentByIdPublic(agentId);
    if (a && !db.isAgentApproved(a)) {
      return res.status(403).json({
        error: 'This chat is not available at the moment.',
        code: 'agent_suspended',
      });
    }
  }
  if (message.length > 4000) return res.status(400).json({ error: 'That message is too long.' });

  const visitorId = session.visitorId;

  /* The website widget had the same blind spot as the Meta webhooks: it
     refused outright whenever the agent was on localhost, which is
     every agent that has not been tunnelled. The open link removes the
     requirement entirely. */
  /* UP, not merely parked. This one line is what told a visitor on the
     owner's website "We are not available right now" while the owner's
     own channels page showed the employee connected — the banner reads
     a recent heartbeat too, and this did not. See ask() in
     agent-link.js.

     The budget is shorter than the link's own: somebody is watching a
     typing indicator, and twenty seconds of that is already a long
     time to look at. */
  if (agentLink.isUp(agentId, db)) {
    try {
      const out = await agentLink.ask(agentId, {
        text: message,
        channel: 'website',
        conversationId: `website:${visitorId}`,
      }, { db, timeoutMs: 20000 });
      await db.logIntegrationEvent(agentId, {
        channel: 'website', provider: 'widget', type: 'replied', ok: true,
        detail: 'Answered a website message.',
      }).catch(() => { /* a log line is never worth failing an answer for */ });
      return res.json({ reply: out.reply });
    } catch (err) {
      /* =====================================================================
         THE EMPLOYEE READ IT AND COULD NOT ANSWER IT

         Three releases went into delivering the question, and the
         question was arriving all along: it is in the owner's CRM.
         What was missing was an AI on that computer to compose a
         reply with — no key of the owner's, and Hire Alien's own AI
         not switched on for them.

         Two separate people need two different things here, and
         before this neither got either.

         THE VISITOR gets a true sentence. "Something went wrong,
         please try again" asks a stranger to retry something that
         cannot work. Their message HAS been kept — it is in the CRM,
         which is the whole point of the employee taking it — so the
         honest thing is to say so, in the ordinary chat bubble, and
         let them leave their question and go.

         THE OWNER gets the real reason, written to the connection
         history like every other channel already does. The website is
         the channel an owner tests first and the only one that
         recorded nothing at all, which is why the dashboard could
         show a healthy connection while every visitor was being
         turned away.
      ===================================================================== */
      const offline = err.code === 'agent_offline';
      const timedOut = err.code === 'agent_timeout';
      const why = String((err && err.message) || '').slice(0, 300);

      await db.logIntegrationEvent(agentId, {
        channel: 'website', provider: 'widget',
        type: offline ? 'not_running' : 'reply_failed', ok: false,
        detail: offline
          ? 'Someone messaged on your website but your AI employee was not running, so nobody '
            + 'answered them. Their message is in your CRM — open the app on the computer where '
            + 'it runs, make sure it says Running, and reply to them yourself.'
          : timedOut
            ? `Someone messaged on your website and your AI employee did not answer in time. `
              + 'Their message is in your CRM.'
            : `Your AI employee could not answer a website message: ${why} `
              + 'If that mentions the AI endpoint, no AI is connected to that computer: open '
              + 'Connect AI in the app and add a key, or switch on a plan that includes the AI.',
      }).catch(() => { /* the reply below still has to go out */ });

      /* 200, deliberately. There is nothing for the visitor to retry
         and nothing broken on their side; this is the shop being
         unattended, and the widget should say so in a normal bubble
         rather than a red error that invites them to try again. */
      return res.json({
        reply: offline
          ? 'Thanks for your message — nobody is at the desk right now, but it has been passed '
            + 'on and somebody will come back to you.'
          : 'Thanks for your message — I cannot answer it myself just now, but it has been '
            + 'passed on and somebody will get back to you shortly.',
        answered: false,
        code: offline ? 'agent_offline' : (timedOut ? 'agent_timeout' : 'agent_could_not_answer'),
      });
    }
  }

  if (!agent.runtimeUrl || /localhost|127\.0\.0\.1/.test(agent.runtimeUrl)) {
    return res.status(503).json({ error: 'This AI employee is not online.' });
  }

  try {
    const r = await fetch(agent.runtimeUrl.replace(/\/$/, '') + '/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, channel: 'website', conversation_id: `website:${visitorId}` }),
      signal: AbortSignal.timeout(30000),
    });
    if (!r.ok) return res.status(502).json({ error: 'The AI employee could not answer.' });
    const data = await r.json();
    res.json({ reply: data.reply });
  } catch (err) {
    res.status(504).json({ error: 'The AI employee took too long to answer.' });
  }
});

module.exports = router;

/* Shared with the Fiwano route, so a message that arrived through a
   provider takes the identical path to the business's own computer as
   one that came straight from Meta: the same documents, the same CRM
   record, the same offline handling. Two copies of this logic would
   drift, and the one that drifted would be the one nobody tested. */
module.exports.forwardToAgent = forwardToAgent;
