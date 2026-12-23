/* =====================================================================
   routes/runtime.js
   Endpoints called BY the business's own Runtime or desktop app (not
   by a logged-in user's browser). Authenticated with the agent's
   runtimeKey — a secret generated when the agent is created, never
   the user's login session.
===================================================================== */

const express = require('express');
const db = require('../db');
const waOnboard = require('../whatsapp-onboarding');
const signing = require('../license-signing');
const agentLink = require('../agent-link');

const router = express.Router();

function checkRuntimeKey(req, res, next) {
  const key = req.headers['x-runtime-key'];
  const agent = db.getAgentByRuntimeKey(req.params.agentId, key);
  if (!agent) {
    /* THE APP NEEDS TO KNOW WHICH OF TWO THINGS HAPPENED.

       A deleted agent and a wrong key both failed this check with the
       same 401, so the app told owners their key had been revoked when
       in fact they had deleted the agent — the wrong instruction at the
       worst moment.

       The STATUS stays 401 in both cases on purpose: a 404 for a
       missing agent would let anyone probe which agent ids exist. The
       difference goes in a code the app reads instead, and the code is
       only meaningful to whoever already holds a valid key for
       something on this account. */
    const exists = !!db.getAgentByIdPublic(req.params.agentId);
    return res.status(401).json({
      error: 'Invalid agent id or runtime key.',
      code: exists ? 'bad_key' : 'agent_gone',
    });
  }
  req.agent = agent;
  next();
}

router.post('/:agentId/stats', checkRuntimeKey, async (req, res) => {
  const { responseMs } = req.body || {};
  const stats = await db.recordAgentUsage(req.params.agentId, req.headers['x-runtime-key'], {
    responseMs: req.body?.responseMs,
    // Counts only — never what was said or captured.
    captured: !!req.body?.captured,
    needsHuman: !!req.body?.needsHuman,
    lowConfidence: !!req.body?.lowConfidence,
  });
  res.json({ ok: true, stats });
});

/* Called by the desktop app right after it opens a public tunnel
   (Easy Connect), so phone/WhatsApp calls routed through this backend
   reach the agent's current address instead of a stale one. */
router.patch('/:agentId/runtime-url', checkRuntimeKey, async (req, res) => {
  const { runtime_url } = req.body || {};
  if (typeof runtime_url !== 'string' || !/^https?:\/\//.test(runtime_url)) {
    return res.status(400).json({ error: 'runtime_url must be a valid http(s) URL.' });
  }
  const agent = await db.updateAgent(req.params.agentId, req.agent.ownerId, { runtimeUrl: runtime_url.slice(0, 500) });
  res.json({ ok: true, runtimeUrl: agent.runtimeUrl });
});

module.exports = router;

/* =====================================================================
   LICENSE CHECK
   The ONLY thing the desktop app asks this server about an agent.

   What the app sends: the agent's id and its runtime key. Nothing else.
   No documents, no conversations, no AI provider key, no customer data
   — none of that ever leaves the business's own computer, and this
   endpoint has no way to receive it.

   What comes back: whether this agent is currently paid for, and a
   plain-English reason. That is the whole exchange.
===================================================================== */
router.get('/:agentId/license', checkRuntimeKey, (req, res) => {
  const license = db.getAgentLicense(req.params.agentId);
  // How long the app may keep trusting this answer if it later cannot
  // reach us. Sent by the server so the policy can be changed here
  // without shipping a new version of the app.
  license.offlineGraceDays = 7;

  // The app identifies its machine so the signed verdict can be bound
  // to it — a licence copied to a second computer will not verify.
  const machineId = typeof req.headers['x-machine-id'] === 'string'
    ? req.headers['x-machine-id'].slice(0, 128)
    : null;

  const signed = signing.signLicense(license, { agentId: req.params.agentId, machineId });
  res.json(signed);
});


/* The app checks in here. It reports whether it is running, and finds
   out whether the owner has asked it to start or stop from the
   dashboard. Nothing reaches into the computer — the computer asks. */
router.post('/:agentId/heartbeat', checkRuntimeKey, async (req, res) => {
  const agent = await db.recordHeartbeat(req.params.agentId, req.headers['x-runtime-key'], {
    running: !!req.body?.running,
    /* Only the computer itself knows whether it has an AI to answer
       with. Passed through untouched, and only when the app has an
       opinion — an older app says nothing and must not be read as
       saying "no". */
    ...(typeof req.body?.aiReady === 'boolean'
      ? { aiReady: req.body.aiReady, aiReason: req.body.aiReason }
      : {}),
  });
  if (!agent) return res.status(404).json({ error: 'Agent not found.' });
  /* Whether the AI is provided by us, decided by the business's plan
     RIGHT NOW. Sent on every heartbeat rather than frozen into the
     config file, because a customer often downloads the config during
     the trial and pays afterwards — a value baked in at download would
     leave them with no AI after paying. */
  const allowance = db.agentAllowance(agent.id);
  const aiSettings = db.getAiSettings(agent.ownerId) || {};
  const entitled = !!((allowance.active && allowance.plan.aiIncluded) || aiSettings.managedAiEnabled);

  /* =====================================================================
     BEING ENTITLED TO THE AI IS NOT THE SAME AS THE AI WORKING.

     This answered purely from the business's plan. So an owner whose
     plan includes the AI was told managedAi:true, the app switched its
     AI on — and then every single call to the platform came back 503,
     because the PLATFORM had no OpenAI key configured
     (MANAGED_AI_ENABLED / MANAGED_AI_KEY).

     The result was the worst kind of failure: everything said it was
     on. The app showed Managed AI enabled, the dashboard showed the
     plan active, and then documents would not index, the owner's own
     "talk to your agent" said nothing useful, WhatsApp never replied
     and a phone call connected to silence. Four unrelated-looking
     symptoms, one missing environment variable, and nothing anywhere
     naming it.

     So the answer now depends on BOTH: the business is entitled to it,
     AND this deployment can actually serve it. When those disagree the
     app is told why, so it can say "the AI is not available" instead of
     failing silently four different ways.
  ===================================================================== */
  const platformAiReady = process.env.MANAGED_AI_ENABLED === 'true' && !!process.env.MANAGED_AI_KEY;
  const managedAi = entitled && platformAiReady;

  if (entitled && !platformAiReady) {
    /* Loud, and once per heartbeat is fine — this is a deployment that
       cannot serve any of its customers' AI, which is worth repeating
       in the log until someone fixes it. */
    console.error(
      `[runtime] ${agent.ownerId} is entitled to Hire Alien AI but this deployment cannot provide it: `
      + `MANAGED_AI_ENABLED must be "true" and MANAGED_AI_KEY must hold an OpenAI key. `
      + 'Until both are set, documents cannot be read, channels cannot reply, and calls cannot be answered.');
  }

  res.json({
    ok: true,
    /* HOW MUCH WORK IS WAITING FOR THIS COMPUTER.

       The app collects by parking a request here for twenty-five
       seconds. Plenty of office networks, and some home routers, cut
       an idle connection well before that — so the app heartbeats
       perfectly every twenty seconds, the owner can see it running,
       and its collection never once completes. An order taken on a
       call then waits in the queue for ever.

       The heartbeat is the one request that definitely gets through on
       such a network, so it carries the count. An app that is told
       there is work goes and gets it immediately rather than waiting
       on a request its network will not allow. */
    pendingWork: (() => {
      try { return (db.pendingAgentDeliveries(req.params.agentId) || []).length; }
      catch { return 0; }
    })(),
    managedAi,
    /* The app shows this rather than inventing an explanation. */
    aiUnavailableReason: (entitled && !platformAiReady)
      ? 'Hire Alien AI is not switched on for this platform yet. Your plan includes it — please contact support.'
      : null,
    desiredState: agent.desiredState || null,
    desiredStateAt: agent.desiredStateAt || null,
  });
});


/* =====================================================================
   COLLECTING CUSTOMER MESSAGES — the open line, over plain HTTP
   ---------------------------------------------------------------------
   An AI employee runs on the owner's own computer. For a WhatsApp
   message to be answered, this server has to get the message to that
   computer — and a shop's laptop behind a home router cannot be
   reached from the internet. Delivery used to try anyway, by calling
   agent.runtimeUrl, which is localhost unless the owner had manually
   started a tunnel and kept it running. So every inbound message
   failed in our log while the dashboard said Connected and the
   customer got silence.

   The computer asks US instead, and we hold the request open until
   there is something to send. Nothing listens on their machine; no
   port, no tunnel, no router setting. The same shape as the heartbeat
   they already make, just held open.

   Why not a WebSocket: the app ships without a WebSocket client, and a
   fix that requires every customer to download a new build is no use to
   the business waiting today. The server accepts a socket too, for a
   future build — see agent-link.js.
===================================================================== */
router.get('/:agentId/pull', checkRuntimeKey, async (req, res) => {
  /* A suspended or unpaid agent collects nothing. Enforced here as
     well as at the licence, because this is the single door every
     channel's messages come through. */
  const licence = db.getAgentLicense(req.params.agentId);
  if (licence && licence.licensed === false) {
    return res.status(403).json({ error: licence.reason || 'This AI employee is switched off.', code: 'not_licensed' });
  }

  /* Long-poll. The connection is held open with nothing written until
     a message arrives or the window closes, so an idle shop costs one
     parked request rather than constant traffic. */
  req.setTimeout(0);
  let finished = false;
  res.on('close', () => { finished = true; });

  /* ANYTHING THAT WAS WAITING FOR THIS COMPUTER GOES FIRST.
     -------------------------------------------------------------------
     An order taken while the laptop was shut is held on the platform
     until the app comes back for it. This is where it comes back. Done
     before the long poll parks, so the owner's Orders screen catches up
     the moment they open the lid rather than on the next customer. */
  /* REGISTER FIRST, THEN FLUSH. The order is the whole fix: flushing
     stops at the first item if this agent does not count as present,
     and it only counted as present once waitForWork below had run. So
     the queue was skipped on exactly the pull that had something in
     it. See notePolling in agent-link for the full account.

     Still not awaited: each handover waits for the app to confirm it
     has filed the record, and holding this request open for that would
     stop the app collecting anything else. */
  agentLink.notePolling(req.params.agentId, req.headers['x-machine-id'] || null);
  agentLink.flushPending(db, req.params.agentId).catch(() => { /* retried next poll */ });

  /* The owner's page needs to tell "not running" apart from "running
     but never able to collect", because those need opposite actions.
     Written at most once every few minutes, so a poll every twenty-five
     seconds does not become a database write every twenty-five
     seconds. */
  db.noteAgentCollected(req.params.agentId).catch(() => { /* a note, not the job */ });

  /* A COLLECTION THAT DOES NOT WAIT.

     The long poll is the efficient way to listen and it needs a
     network that will hold a request open for twenty-five seconds.
     Where that is not allowed, the app asks with ?nowait=1 instead —
     told by its heartbeat that there is something here — and gets
     whatever is queued, or nothing, straight away. Slower and chattier
     than holding the line, and it works everywhere. */
  if (req.query && (req.query.nowait === '1' || req.query.nowait === 'true')) {
    const ready = agentLink.takeQueued(req.params.agentId);
    if (finished) return;
    if (!ready) return res.status(204).end();
    return res.json(ready);
  }

  const work = await agentLink.waitForWork(req.params.agentId, {
    machineId: req.headers['x-machine-id'] || null,
  });

  if (finished) return;                       // the app gave up first

  /* 204 rather than an error: nothing happened is the normal case, and
     the app simply asks again. */
  if (!work) return res.status(204).end();

  /* THE KIND OF WORK IS PART OF THE WORK.

     This response used to name each field of a chat message
     individually, which silently dropped everything else — so when a
     second kind of work appeared (a line of a phone call, to be filed
     rather than answered) the app received it with no `type`, treated
     it as a customer message, and handed it to the agent as a chat.
     The agent answered 400, and the call never reached the CRM.

     Listing fields rather than spreading the object is the right
     instinct — the app should receive only what it needs — so `type`
     and the push fields are named explicitly alongside the chat ones. */
  res.json({
    id: work.id,
    /* 'chat' by default, so an older app that predates pushes keeps
       behaving exactly as it did. */
    type: work.type || 'chat',

    // A customer's message, to be answered.
    message: work.message,
    channel: work.channel,
    conversationId: work.conversationId,
    customer: work.customer,

    /* =================================================================
       THE FLAGS THAT WERE BUILT AND THEN NOT HANDED OVER
       -----------------------------------------------------------------
       Listing fields rather than spreading is the right instinct, and
       it has a cost: a field added upstream is silently dropped here.
       That is what happened to `internal`.

       A document lookup during a phone call is marked internal in
       agent-link, so the owner's app can tell it from a customer
       message and NOT open a CRM card for the agent's own question.
       Over the held websocket that marking arrives. Over THIS route —
       the long poll, which is what an app uses when the socket is not
       up — it was built, listed nowhere, and thrown away.

       So on that transport every lookup during every call still opened
       a junk card in the owner's Orders section, titled with the
       call's id. The guard was real, it was tested, and the test
       covered one of the two ways the question travels. The owner kept
       seeing the card.

       `documents_only` is carried for the same reason, on the same
       route, in the same breath — a flag that exists on one transport
       and not the other is a fault waiting for its turn.
    ================================================================= */
    internal: work.internal === true,
    documents_only: work.documents_only === true,

    // Something to file: a call transcript line, or an order.
    ...(work.type === 'push' ? { kind: work.kind, payload: work.payload } : {}),

    /* So the app knows how long it has before we stop waiting for it
       and the customer is told we could not answer. */
    replyWithinMs: agentLink.REQUEST_TIMEOUT_MS,
  });
});

/* The answer, coming back up the same way. */
router.post('/:agentId/reply', checkRuntimeKey, (req, res) => {
  const id = String(req.body?.id || '');
  if (!id) return res.status(400).json({ error: 'Which message is this a reply to?' });

  const accepted = agentLink.deliverReply(req.params.agentId, {
    id,
    reply: typeof req.body?.reply === 'string' ? req.body.reply : '',
    extracted: req.body?.extracted || null,
    error: req.body?.error || null,
  });

  /* Not an error worth retrying: the customer's request has already
     timed out and been answered, or this is a duplicate. Saying so
     plainly stops the app resending it forever. */
  if (!accepted) return res.json({ ok: true, stale: true });
  res.json({ ok: true });
});

/* The desktop app collects the WhatsApp credentials the business
   connected on the website. Authenticated by the agent's runtime key,
   which only exists on that machine, and decrypted only here — the
   token is never stored in plain text. */
router.get('/:agentId/whatsapp-credentials', checkRuntimeKey, (req, res) => {
  const conn = db.getWhatsappConnectionByRuntimeKey(req.params.agentId, req.headers['x-runtime-key']);
  if (!conn) return res.json({ connected: false });

  const token = waOnboard.decryptToken(conn.encryptedToken);
  if (!token) {
    return res.status(500).json({ error: 'Stored WhatsApp token could not be read. Reconnect WhatsApp from your dashboard.' });
  }
  res.json({
    connected: true,
    accessToken: token,
    verifyToken: conn.verifyToken,
    phoneNumberId: conn.phoneNumberId,
    wabaId: conn.wabaId,
    displayNumber: conn.displayNumber,
    connectedAt: conn.connectedAt,
  });
});


/* Receives the end-of-day report from an agent. Counts only. */
router.post('/:agentId/daily-report', checkRuntimeKey, async (req, res) => {
  const body = req.body || {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body.date || ''))) {
    return res.status(400).json({ error: 'A date in YYYY-MM-DD form is required.' });
  }
  const saved = await db.saveDailyReport(req.params.agentId, req.headers['x-runtime-key'], body);
  if (!saved) return res.status(404).json({ error: 'Agent not found.' });
  res.json({ ok: true, saved });
});


/* The app calls this once it has a public address, so Meta can be told
   where to deliver THAT business's messages.

   This is the piece that makes WhatsApp genuinely work: without it,
   Meta delivers to this server, which has no way to reach a laptop.
   With it, messages go from Meta straight to the business's own
   machine and never pass through here at all. */
router.post('/:agentId/whatsapp-route', checkRuntimeKey, async (req, res) => {
  const { publicUrl } = req.body || {};
  /* Meta requires https for a callback. Plain http is allowed only for
     localhost, which is how the automated tests exercise this path
     without a real tunnel — it can never apply to a real deployment,
     because Meta cannot reach a localhost address anyway. */
  const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/.test(publicUrl || '');
  if (!publicUrl || (!/^https:\/\//.test(publicUrl) && !isLocal)) {
    return res.status(400).json({
      error: 'A public https address is required. Open the app on that computer and press Start — '
        + 'it opens one by itself.',
    });
  }

  const conn = db.getWhatsappConnectionByRuntimeKey(req.params.agentId, req.headers['x-runtime-key']);
  if (!conn) return res.json({ ok: false, connected: false, note: 'No WhatsApp account is connected to this agent.' });

  const token = waOnboard.decryptToken(conn.encryptedToken);
  if (!token) return res.status(500).json({ error: 'Stored WhatsApp token could not be read. Reconnect from your dashboard.' });

  const callbackUrl = publicUrl.replace(/\/$/, '') + '/whatsapp/webhook';
  try {
    await waOnboard.routeWabaToAgent({
      wabaId: conn.wabaId,
      token,
      callbackUrl,
      verifyToken: conn.verifyToken || req.body.verifyToken,
    });
    await db.saveWhatsappRouting(req.params.agentId, req.headers['x-runtime-key'], callbackUrl);
    await db.logIntegrationEvent(req.params.agentId, {
      channel: 'whatsapp', provider: 'meta', type: 'route', ok: true,
      detail: 'Meta now delivers straight to this computer.',
    });
    res.json({ ok: true, routedTo: callbackUrl });
  } catch (err) {
    await db.logIntegrationEvent(req.params.agentId, {
      channel: 'whatsapp', provider: 'meta', type: 'route', ok: false, detail: err.message,
    });
    res.status(400).json({ error: err.message });
  }
});
