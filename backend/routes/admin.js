/* =====================================================================
   routes/admin.js — the owner's control panel
   ---------------------------------------------------------------------
   Every agent on the platform, and a switch to turn each one on or off.
   This exists because a seat check alone is not enough: a trial agent,
   a failed payment that slipped through, or someone gaming the free
   period all need a human to be able to say no.

   THE KEY
   One shared secret, and it must be treated as the crown jewel:
     - compared in CONSTANT TIME, or the comparison itself leaks the key
       one character at a time to anyone who can measure a response
     - minimum length enforced at startup, because a short admin key is
       worse than none: it looks like security and is not
     - rate limited hard, so guessing is not practical
     - never logged, never echoed back, not even in an error

   WHAT IT DELIBERATELY CANNOT DO
   Read anyone's documents or conversations — those are not on this
   server at all. It sees accounts, agents, and counts. That limit is
   structural, not a policy: there is nothing else here to see.
===================================================================== */

const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const db = require('../db');
const netCheck = require('../net-check');

const MIN_KEY_LENGTH = 24;

/* Guessing must be impractical. Deliberately strict: a real admin logs
   in occasionally, an attacker needs thousands of tries. */
const attempts = new Map();   // ip -> { count, until }
const MAX_ATTEMPTS = 5;
const LOCKOUT_MS = 15 * 60 * 1000;

function keyConfigured() {
  const k = process.env.ADMIN_KEY || process.env.ADMIN_TOKEN;
  return !!(k && k.length >= MIN_KEY_LENGTH);
}

function requireAdminKey(req, res, next) {
  const configured = process.env.ADMIN_KEY || process.env.ADMIN_TOKEN;

  if (!configured) {
    /* NAME THE SETTING.

       The owner of the deployment is the only person who ever sees
       this, and "not switched on" gave them nothing to act on — not
       which variable, not where, not how long it has to be. Worse, the
       setup self-checks that diagnose everything else live behind this
       same gate, so an unset key made the whole diagnostic surface
       unreachable with no clue why. */
    return res.status(503).json({
      error: 'The admin panel is not switched on for this deployment.',
      code: 'admin_key_unset',
      fix: `Set ADMIN_KEY in your hosting environment to at least ${MIN_KEY_LENGTH} random characters, then redeploy. `
         + 'Generate one with: openssl rand -hex 32',
      where: 'Render → your service → Environment → Add Environment Variable',
    });
  }
  if (configured.length < MIN_KEY_LENGTH) {
    /* Refusing to work with a weak key is the point. A 6-character
       admin key that "works" is a false sense of safety. */
    console.error(`[admin] ADMIN_KEY is too short (${configured.length} chars). It must be at least ${MIN_KEY_LENGTH}. The admin panel is disabled until it is longer.`);
    return res.status(503).json({ error: 'The admin panel is not configured safely. Check the server log.' });
  }

  const ip = req.ip || req.connection?.remoteAddress || 'unknown';
  const record = attempts.get(ip);
  if (record && record.until > Date.now()) {
    const mins = Math.ceil((record.until - Date.now()) / 60000);
    return res.status(429).json({ error: `Too many failed attempts. Try again in ${mins} minute(s).` });
  }

  /* THE KEY IS ACCEPTED IN A HEADER ONLY — NEVER IN THE URL.

     This used to fall back to req.query.key, and the admin panel used
     that path for one of its checks. OWASP lists sensitive values in a
     query string as an information-exposure vulnerability, and notes
     that "simply using HTTPS does not resolve" it, because the URL
     itself is recorded in places the encryption never covers:

       - the hosting platform's own request logs (Render logs every
         request line, so the admin key would sit in plain text in a
         log the support team and anyone with dashboard access can read)
       - Referer headers sent to any third party the page links to
       - browser history and cache
       - shared or proxied systems

     An admin key is the key to every business account on the platform
     and to the backup endpoint that hands over all of them in one file.
     It does not belong anywhere it can be written down by accident. */
  const provided = req.get('X-Admin-Key') || '';

  /* Constant time. A plain === returns faster on an early mismatch,
     which is enough to recover the key character by character over
     enough requests. Hashing both sides first also removes the length
     comparison as a signal. */
  const a = crypto.createHash('sha256').update(String(provided)).digest();
  const b = crypto.createHash('sha256').update(String(configured)).digest();
  if (!crypto.timingSafeEqual(a, b)) {
    /* Keep the EXISTING record so failures accumulate. The earlier
       version created a fresh { count: 0 } on every miss unless already
       locked out — so the counter never passed 1 and the lockout could
       never trigger. It looked like rate limiting and was not. */
    const next = record || { count: 0, until: 0 };
    next.count++;
    if (next.count >= MAX_ATTEMPTS) {
      next.until = Date.now() + LOCKOUT_MS;
      next.count = 0;
      console.warn(`[admin] ${MAX_ATTEMPTS} failed admin attempts from ${ip} — locked out for 15 minutes.`);
    }
    attempts.set(ip, next);
    // Never say whether the key was close, long enough, or anything else.
    return res.status(401).json({ error: 'Not authorised.' });
  }

  attempts.delete(ip);

  /* =====================================================================
     NOTHING BEHIND THIS DOOR MAY BE CACHED.

     These responses contain every business's account details, and the
     backup response contains every Meta access token on the platform.
     Without an explicit instruction, a browser, a CDN or any proxy in
     between is entitled to keep a copy — and on a shared computer the
     next person can reach it with the back button, having never had
     the key.

     no-store is the strongest of these and the only one that means
     "do not write this down anywhere"; the others are there for older
     caches that predate it.
  ===================================================================== */
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  /* Admin pages must never be indexed, and a search engine that has the
     URL will try. */
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');

  /* =====================================================================
     AN AUDIT TRAIL, BECAUSE A DOOR WITH NO RECORD OF WHO CAME THROUGH
     IS NOT A SECURITY DOOR.

     Two endpoints behind here can end a business: the backup, which
     hands over every account and token in one file, and the restore,
     which replaces all of them. There was no record that either had
     ever been used. If the key ever leaks, the difference between "we
     know exactly what was taken and when" and "we have no idea" is
     this log.

     Only what is needed to answer that question is kept: the time, the
     action, the outcome, and a HASH of the address it came from. The
     raw IP is not stored — it is personal data under the GDPR, and the
     hash is enough to tell "the same visitor again" from "somebody
     else" without holding an identifier for every visit.
  ===================================================================== */
  const started = Date.now();
  res.on('finish', () => {
    /* Reads of the overview are the bulk of the traffic and are not
       interesting; what changes something, or removes data, is. */
    const interesting = req.method !== 'GET'
      || /\/(backup|restore|storage)$/.test(req.path);
    if (!interesting) return;

    db.recordAdminAction({
      action: `${req.method} ${req.path}`,
      ok: res.statusCode < 400,
      status: res.statusCode,
      ms: Date.now() - started,
      /* Truncated hash: enough to group visits, useless as an
         identifier on its own. */
      origin: crypto.createHash('sha256').update('admin-ip:' + ip).digest('hex').slice(0, 12),
      userAgent: String(req.get('user-agent') || '').slice(0, 120),
    }).catch(err => console.error('[admin] could not record an admin action:', err.message));
  });

  next();
}

router.get('/status', (req, res) => {
  res.json({ configured: keyConfigured() });
});

router.use(requireAdminKey);

/* =====================================================================
   BACKUP AND RESTORE — the stopgap for a database that does not survive
   ---------------------------------------------------------------------
   The owner's phone number disappeared on every deploy. The number was
   the visible part: on a host that rebuilds the application folder, the
   whole database goes with it, which means every account.

   The real fix is a durable disk, and the manual says so. But that
   needs a paid plan, and until then there has to be SOME way to not
   lose everything — so the database can be downloaded whole before a
   deploy and put back afterwards.

   It is a stopgap and it is described as one. A backup taken by hand is
   only as good as the last time somebody remembered.
===================================================================== */
router.get('/backup', (req, res) => {
  const storage = require('../storage-check').healthSummary();
  let payload;
  try {
    payload = require('fs').readFileSync(storage.path, 'utf-8');
  } catch (err) {
    return res.status(500).json({ error: `Could not read the database at ${storage.path}: ${err.message}` });
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="hirealien-backup-${stamp}.json"`);
  /* Sent as-is rather than re-serialised: a backup must be a faithful
     copy, not this server's interpretation of one. */
  res.send(payload);
});

/* The body is parsed in server.js, mounted ahead of the global 200kb
   parser with a 64MB limit and its own error handler — a real backup is
   megabytes, and under the global limit every genuine restore would
   have been refused. */
router.post('/restore', async (req, res) => {
  const body = req.body;

  /* A restore overwrites everything, so the thing being restored is
     checked before anything is replaced. Restoring a truncated or
     wrong-shaped file would turn a bad day into an unrecoverable one. */
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ error: 'That is not a Hire Alien backup file.' });
  }
  if (!Array.isArray(body.users) || !Array.isArray(body.agents)) {
    return res.status(400).json({
      error: 'That file is missing its accounts, so it is not a usable backup. '
        + 'Nothing has been changed.',
    });
  }

  const storage = require('../storage-check').healthSummary();
  const fs = require('fs');

  try {
    /* THE CURRENT DATABASE IS KEPT BEFORE IT IS REPLACED.

       If the file being restored is wrong in a way these checks did not
       catch, the only copy of the live data must not already be gone. */
    if (fs.existsSync(storage.path)) {
      fs.copyFileSync(storage.path, storage.path + '.before-restore');
    }

    const tmp = storage.path + '.restoring';
    fs.writeFileSync(tmp, JSON.stringify(body, null, 2));
    fs.renameSync(tmp, storage.path);   // atomic, so no half-restored state

    /* The in-memory copy is now wrong by definition. */
    db._invalidateCache();

    const counts = {
      users: body.users.length,
      agents: body.agents.length,
      calls: (body.voice && Array.isArray(body.voice.calls)) ? body.voice.calls.length : 0,
      conversations: Array.isArray(body.conversations) ? body.conversations.length : 0,
    };
    console.log(`[admin] database restored: ${counts.users} account(s), ${counts.agents} agent(s).`);

    res.json({
      ok: true,
      restored: counts,
      note: 'The previous database was kept alongside it with a .before-restore suffix.',
    });
  } catch (err) {
    res.status(500).json({ error: `The restore failed and nothing was changed: ${err.message}` });
  }
});

/* Is the data safe, and how big is it? Shown in the admin panel so the
   risk is visible somewhere other than the startup log. */
router.get('/storage', (req, res) => {
  res.json({
    ...require('../storage-check').healthSummary(),
    /* Whether customers' Meta access tokens can be protected at all.
       Meta's data security requirements expect User Data at rest to be
       encrypted and credentials to live in a vault; if this deployment
       has no secret long enough to key that vault, channel connections
       are refused rather than stored unprotected — and the owner needs
       to see that somewhere other than a failed connection. */
    tokenVault: db.vaultStatus(),
  });
});

/* Who has been through this door, and what they did.

   A log nobody can read is not much better than no log, so it is
   surfaced in the panel. If the key ever leaks, this is where you find
   out whether a backup was taken and when. */
router.get('/audit', (req, res) => {
  const limit = Math.max(1, Math.min(Number(req.query.limit) || 100, 500));
  res.json({ actions: db.listAdminActions({ limit }) });
});

/* Everything sold, and whether it is running. */
router.get('/overview', (req, res) => {
  const snapshot = db.adminSnapshot();

  /* WHICH AGENTS CAN ACTUALLY BE REACHED.

     `online` on each row comes from the heartbeat, which only proves
     the app was open twenty seconds ago. It does NOT prove a customer's
     WhatsApp message can be delivered — that needs the agent to be
     holding its collection request open. The two came apart in exactly
     the case that matters: an app that was running but not collecting
     looked perfectly healthy here while every message failed.

     So the link state is reported alongside it, per agent, with no
     message content of any kind. */
  const agentLink = require('../agent-link');
  const linked = new Map(agentLink.snapshot().map(l => [l.agentId, l]));

  if (Array.isArray(snapshot.agents)) {
    snapshot.agents = snapshot.agents.map(a => {
      const l = linked.get(a.id) || null;
      return {
        ...a,
        /* Named for what it means to the operator, not for how it
           works: can this agent be handed a customer message right
           now? */
        canReceiveMessages: !!l,
        link: l ? {
          transport: l.transport,
          since: l.connectedAt,
          secondsSinceSeen: l.secondsSinceSeen,
          waitingToBeCollected: l.queued,
          answering: l.inflight,
          machineId: l.machineId,
        } : null,
      };
    });
  }

  snapshot.totals = {
    ...(snapshot.totals || {}),
    reachable: linked.size,
  };

  res.json(snapshot);
});

/* Turn one agent on or off.

   Suspending does NOT delete anything. The customer's documents are on
   their own computer and untouched; the agent simply stops being
   licensed, and the app stops it at the next heartbeat. Reversible in
   one click, which is what makes it safe to use. */
router.post('/agents/:agentId/:action', async (req, res) => {
  const { agentId, action } = req.params;
  if (!['approve', 'suspend'].includes(action)) {
    return res.status(400).json({ error: 'Action must be approve or suspend.' });
  }
  const reason = String(req.body?.reason || '').slice(0, 300);
  const updated = await db.setAgentApproval(agentId, action === 'approve' ? 'approved' : 'suspended', reason);
  if (!updated) return res.status(404).json({ error: 'Agent not found.' });

  await db.logIntegrationEvent(agentId, {
    channel: 'admin', type: action, ok: true,
    detail: action === 'approve' ? 'Approved by the administrator.' : `Suspended: ${reason || 'no reason given'}`,
  });

  res.json({ ok: true, agentId, approval: updated.approval, reason: updated.approvalReason || null });
});

/* =====================================================================
   SENDING A BUSINESS A MESSAGE
   ---------------------------------------------------------------------
   THE OWNER'S REQUEST: a notification bell "in which notifications from
   the admin or other regarding account come into".

   This is the admin half of it. Until now the operator of the platform
   had no way to tell a business anything at all — not planned
   maintenance, not "your card failed", not an answer to a support
   ticket. The only channel was email, which needs SMTP configured, and
   a reply to a ticket that the business never sees is the same as no
   reply.

   One business by id, or every business at once. Deliberately plain
   text: a notification is read inside the dashboard, and anything that
   accepted markup would be a way to put a link of somebody's choosing
   in front of every customer.
===================================================================== */
router.post('/notify', async (req, res) => {
  const title = String(req.body?.title || '').trim();
  const body = String(req.body?.body || '').trim();
  const userId = req.body?.userId ? String(req.body.userId) : null;

  if (!title) return res.status(400).json({ error: 'A title is required.' });
  if (title.length > 160) return res.status(400).json({ error: 'Keep the title under 160 characters.' });

  if (userId) {
    const user = db.findUserById(userId);
    if (!user) return res.status(404).json({ error: 'No such business.' });
    const row = await db.addNotification(userId, { title, body, kind: 'admin', from: 'admin' });
    return res.json({ ok: true, sentTo: 1, notification: row });
  }

  const sent = await db.broadcastNotification({ title, body, kind: 'admin' });
  res.json({ ok: true, sentTo: sent });
});

/* Suspend or restore an entire account at once — for a chargeback or a
   customer who has stopped paying, where doing it agent by agent would
   be slow and easy to get half-done. */
router.post('/accounts/:userId/:action', async (req, res) => {
  const { userId, action } = req.params;
  if (!['approve', 'suspend'].includes(action)) {
    return res.status(400).json({ error: 'Action must be approve or suspend.' });
  }
  const reason = String(req.body?.reason || '').slice(0, 300);
  const n = await db.setAccountApproval(userId, action === 'approve' ? 'approved' : 'suspended', reason);
  if (n === null) return res.status(404).json({ error: 'Account not found.' });
  res.json({ ok: true, userId, agentsAffected: n });
});

/* =====================================================================
   PUTTING A BUSINESS ON A PLAN BY HAND
   ---------------------------------------------------------------------
   Added when the free trial was removed, because removing it took away
   the only way an account could ever work without a payment — and
   there are honest reasons for one to:

     - a customer whose card failed while you sort it out;
     - a business you have agreed to comp;
     - someone you want to let evaluate the product properly;
     - fixing a payment that arrived but did not land.

   Without this the answer to all of those is "tell them to pay again",
   which is not an answer.

   It is behind the admin key, it is written to the plan history with a
   reference saying who granted it, and it grants a real plan rather
   than a special free one — so every limit, meter and renewal behaves
   exactly as it does for a paying customer. A separate "comped" state
   would be a second billing model to keep in step with the first, and
   this project has paid for that mistake before.

   Pass planId: null to take the plan away again.
===================================================================== */
router.post('/accounts/:userId/plan', async (req, res) => {
  const plans = require('../plans');
  const { userId } = req.params;
  const planId = req.body && req.body.planId ? String(req.body.planId) : null;
  const reason = String(req.body?.reason || '').slice(0, 300);

  const user = db.findUserById(userId);
  if (!user) return res.status(404).json({ error: 'Account not found.' });

  if (!planId) {
    await db.lapseUserPlan(userId, `admin:${reason || 'removed by the administrator'}`);
    return res.json({ ok: true, userId, plan: null });
  }

  const plan = plans.getPlan(planId);
  if (!plan) {
    return res.status(400).json({
      error: `There is no plan called "${planId}".`,
      plans: plans.PLANS.map(p => p.id),
    });
  }

  await db.setUserPlan(userId, plan.id, {
    reference: `admin:${reason || 'granted by the administrator'}`,
  });

  res.json({ ok: true, userId, plan: { id: plan.id, name: plan.name } });
});

/* =====================================================================
   MANAGED AI — the admin view
   Revenue, real provider cost, and the margin between them. Kept apart
   from platform subscription revenue, because mixing them hides which
   half of the business is actually earning.
===================================================================== */
const aiPricing = require('../ai/pricing');

router.get('/ai/overview', (req, res) => {
  const snap = db.aiPlatformSnapshot();
  const $ = aiPricing.formatDollars;

  res.json({
    totals: {
      aiRevenue: $(snap.totals.aiRevenueMicros),
      providerCost: $(snap.totals.providerCostMicros),
      grossMargin: $(snap.totals.grossMarginMicros),
      marginPercent: snap.totals.marginPercent,
      marginPercentOfRevenue: snap.totals.marginPercentOfRevenue,
      markupPercentOnCost: snap.totals.markupPercentOnCost,
      creditsPurchased: $(snap.totals.creditsPurchasedMicros),
      /* Credit bought but not yet consumed. This is money received for
         a service not yet delivered — a liability, not revenue. Shown
         separately so it is never mistaken for profit. */
      unusedCredits: $(snap.totals.unusedCreditsMicros),
      requests: snap.totals.requests,
      managedBusinesses: snap.totals.managedBusinesses,
    },
    businesses: snap.businesses.map(b => ({
      businessId: b.businessId,
      company: b.company,
      email: b.email,
      balance: $(b.balanceMicros),
      purchased: $(b.purchasedMicros),
      used: $(b.usedMicros),
      aiRevenue: $(b.aiRevenueMicros),
      providerCost: $(b.providerCostMicros),
      grossMargin: $(b.grossMarginMicros),
      marginPercent: b.marginPercent,
      requests: b.requests,
      enabled: b.settings.managedAiEnabled,
      paused: b.settings.paused,
      model: b.settings.model,
      lowBalance: b.balanceMicros < (b.settings.rechargeThresholdMicros || 0),
    })),
  });
});

/* Pricing, editable without a deploy — OpenAI changes prices and a code
   release is the wrong response to that. */
router.get('/ai/pricing', (req, res) => {
  res.json({ pricing: db.getAllAiPricing() });
});

router.put('/ai/pricing', async (req, res) => {
  const rows = req.body?.pricing;
  if (!Array.isArray(rows) || !rows.length) {
    return res.status(400).json({ error: 'Send a pricing array.' });
  }
  for (const r of rows) {
    if (!r.provider || !r.model) return res.status(400).json({ error: 'Every row needs a provider and a model.' });
    if (!Number.isFinite(Number(r.inputPer1k)) || Number(r.inputPer1k) < 0) {
      return res.status(400).json({ error: `Bad input rate for ${r.model}.` });
    }
    if (!Number.isFinite(Number(r.outputPer1k)) || Number(r.outputPer1k) < 0) {
      return res.status(400).json({ error: `Bad output rate for ${r.model}.` });
    }
    const markup = Number(r.markupPercent);
    if (!Number.isFinite(markup) || markup < 0 || markup > 500) {
      return res.status(400).json({ error: `Markup for ${r.model} must be between 0 and 500 percent.` });
    }
  }

  /* Changing a rate affects FUTURE requests only. Past usage records
     keep the cost and charge they were written with, so last month's
     invoice cannot silently change. */
  const saved = await db.setAiPricing(rows.map(r => ({
    provider: String(r.provider),
    model: String(r.model),
    inputPer1k: Math.round(Number(r.inputPer1k)),
    outputPer1k: Math.round(Number(r.outputPer1k)),
    markupPercent: Number(r.markupPercent),
  })));
  res.json({ ok: true, pricing: saved, note: 'Applies to new requests. Existing usage records are unchanged.' });
});

/* A manual correction. Declared BEFORE the /:action route below —
   Express matches in declaration order, so /ai/:businessId/:action was
   swallowing /ai/:businessId/adjust and rejecting "adjust" as an
   invalid action. The endpoint returned an error and the balance never
   moved, which is a silent failure on an operation about money. */
/* A manual correction. Always appended, never an edit, and always with
   a reason — an unexplained balance change is indistinguishable from
   tampering when someone audits this later. */
router.post('/ai/:businessId/adjust', async (req, res) => {
  const amount = Number(req.body?.amount);
  const reason = String(req.body?.reason || '').trim();
  if (!Number.isFinite(amount) || amount === 0) return res.status(400).json({ error: 'Give a non-zero amount.' });
  if (!reason) return res.status(400).json({ error: 'An adjustment must have a reason.' });

  const result = await db.appendCreditTransaction(req.params.businessId, {
    type: 'ADJUSTMENT',
    amountMicros: aiPricing.toMicros(amount),
    description: reason,
    metadata: { by: 'admin' },
  });
  res.json({ ok: true, transaction: result.transaction, balance: aiPricing.formatDollars(db.getAiBalance(req.params.businessId)) });
});

/* Pause or resume one business's Hire Alien AI. */
router.post('/ai/:businessId/:action', async (req, res) => {
  const { businessId, action } = req.params;
  if (!['pause', 'resume'].includes(action)) {
    return res.status(400).json({ error: 'Action must be pause or resume.' });
  }
  const settings = await db.setAiSettings(businessId, {
    paused: action === 'pause',
    pausedReason: action === 'pause' ? (String(req.body?.reason || '').slice(0, 200) || 'Paused by an administrator') : null,
  });
  res.json({ ok: true, businessId, paused: settings.paused });
});


/* Carrier rules health — which are stale, which are unverified, and
   where each came from. A rule with no provenance is a rumour. */
/* =====================================================================
   TWILIO SELF-CHECK
   ---------------------------------------------------------------------
   Phone calls need three things right: two credentials and a public
   address Twilio can reach. Getting one wrong produces symptoms that
   look nothing like the cause — numbers that buy but never ring, or a
   carrier that shows as "unknown".

   This checks each one FOR REAL against Twilio, so the owner can
   confirm their setup before asking a friend in another country to
   dial a code.
===================================================================== */
/* =====================================================================
   META SELF-CHECK
   ---------------------------------------------------------------------
   "Can't load URL: the domain of this URL isn't included in the app's
   domains" is Meta complaining about the redirect_uri WE send it — not
   about the address in the browser's bar.

   That redirect is built from PUBLIC_BACKEND_URL. If that is still the
   onrender.com address, or has www when the allow-list does not, or is
   http, then the domain Meta sees is not the domain that was
   allow-listed, and the error repeats however many times the domain is
   added.

   Guessing is useless here. This prints the EXACT strings so they can be
   compared with the Meta dashboard character by character.
===================================================================== */
router.get('/meta/selfcheck', async (req, res) => {
  const checks = [];
  /* A FOURTH ARGUMENT, BECAUSE TWO CHECKS NOW HAVE SOMETHING TO SAY
     WHEN THEY PASS.

     This took three arguments while the carrier check beside it took
     four. Passing a note here was therefore dropped on the floor with
     no error: the reachability line lost the hostname it had just
     tested, and the credential check lost the app name Meta returned —
     which is the one thing that reveals the "two similarly named apps"
     mistake. The page already renders `note`; only this was missing. */
  const add = (name, ok, fix, note) => checks.push({ name, ok, fix: ok ? null : fix, note: note || null });

  const appId = process.env.META_APP_ID;
  const secret = process.env.META_APP_SECRET;
  const configId = process.env.META_CONFIG_ID;
  const verify = process.env.META_WEBHOOK_VERIFY_TOKEN;
  const tokenKey = process.env.WHATSAPP_TOKEN_KEY;
  const configured = (process.env.PUBLIC_BACKEND_URL || '').trim().replace(/\/$/, '');

  add('META_APP_ID is set', !!appId, 'App settings → Basic → App ID');
  add('META_APP_SECRET is set', !!secret, 'App settings → Basic → App secret (click Show)');
  add('META_CONFIG_ID is set', !!configId,
      'Facebook Login for Business → Configurations → the configuration ID');
  add('META_WEBHOOK_VERIFY_TOKEN is set', !!verify, 'Any phrase you choose; it must match the Meta dashboard');
  add('WHATSAPP_TOKEN_KEY is set', !!tokenKey && tokenKey.length >= 32,
      'Needs 64 random hex characters. It encrypts customers\' stored tokens.');
  add('PUBLIC_BACKEND_URL is set', !!configured,
      'Must be the address customers actually use, e.g. https://yourdomain.com');

  /* The things that cause this exact error. */
  let host = null;
  if (configured) {
    try { host = new URL(configured).host; } catch { host = null; }
    add('PUBLIC_BACKEND_URL uses https', /^https:\/\//i.test(configured),
        'Meta refuses http for live apps. Use https://');
    add('PUBLIC_BACKEND_URL is your own domain, not onrender.com',
        !!host && !/\.onrender\.com$/i.test(host),
        `It is currently "${host}". Meta is given that domain, so adding your own domain to App Domains cannot help. Change PUBLIC_BACKEND_URL to https://yourdomain.com and redeploy.`);
    add('PUBLIC_BACKEND_URL has no trailing path',
        !/\/[^/]/.test(configured.replace(/^https?:\/\//i, '')),
        'It should be just the domain: https://yourdomain.com');
  }

  /* The exact strings to paste or compare. */
  const channels = ['whatsapp', 'instagram', 'messenger'];
  const redirects = {};
  for (const ch of channels) {
    redirects[ch] = configured ? `${configured}/api/oauth/meta/${ch}/callback` : null;
  }

  let sampleDialog = null;
  if (appId && configured) {
    const u = new URL('https://www.facebook.com/v22.0/dialog/oauth');
    u.searchParams.set('client_id', appId);
    u.searchParams.set('redirect_uri', redirects.whatsapp);
    u.searchParams.set('state', 'EXAMPLE');
    u.searchParams.set('scope', 'whatsapp_business_management,whatsapp_business_messaging,business_management');
    u.searchParams.set('response_type', 'code');
    if (configId) {
      u.searchParams.set('config_id', configId);
      u.searchParams.set('override_default_response_type', 'true');
    }
    sampleDialog = u.toString();
  }

  /* DOES THE ADDRESS WE HAND META ACTUALLY ANSWER?

     Every check above reads a setting. None of them proved that the
     address in the setting exists. A customer reported landing on
     "ERR_SSL_VERSION_OR_CIPHER_MISMATCH" after pressing Continue on
     Meta's own dialog: Meta had sent the browser to exactly the
     redirect_uri we gave it, and that hostname had no certificate.
     Nothing on this page could have shown that, so this opens a real
     TLS connection to it and reports what came back. */
  const reach = await netCheck.probe(configured, { fresh: req.query.fresh === '1' });
  add('The address Meta sends customers back to is reachable over https',
      reach.ok,
      reach.fix,
      reach.summary);

  /* ASK META WHETHER THE ID AND SECRET BELONG TOGETHER.

     Every check above only proves a value is present. A customer got
     all the way through Meta's login and permissions and then hit
     "Error validating client secret", because META_APP_SECRET came
     from a different app than META_APP_ID — something no amount of
     reading our own environment can detect.

     Meta will answer this directly: an app access token needs only the
     two values and no user at all, so a wrong pair is refused in one
     request. Doing it here means the mismatch is found before a
     customer is sent on a journey that cannot finish. */
  let credentialError = null;
  let appName = null;
  if (appId && secret) {
    try {
      const graph = (process.env.META_GRAPH_BASE || 'https://graph.facebook.com').replace(/\/$/, '');
      const u = new URL(`${graph}/oauth/access_token`);
      u.searchParams.set('client_id', appId);
      u.searchParams.set('client_secret', secret);
      u.searchParams.set('grant_type', 'client_credentials');
      const r = await fetch(u.toString(), { signal: AbortSignal.timeout(10000) });
      const d = await r.json().catch(() => ({}));

      if (!r.ok || !d.access_token) {
        const m = d.error?.message || `Meta replied ${r.status}.`;
        credentialError = /client secret/i.test(m)
          ? 'Meta rejected the pair: "' + m + '". META_APP_SECRET does not belong to META_APP_ID. '
            + 'Open App settings → Basic in the SAME app the App ID came from, click Show next to App secret, '
            + 'and copy the whole value. Do not copy the Client token — it sits on the same page and is a different thing. '
            + 'If you reset the secret in Meta, the previous one stopped working the moment you did.'
          : 'Meta rejected these credentials: "' + m + '".';
      } else {
        /* Name the app back to them. Two apps with similar names is a
           common way to end up with a mismatched pair, and seeing the
           wrong name here is instant. */
        try {
          const who = await fetch(`${graph}/${encodeURIComponent(appId)}?fields=name&access_token=`
            + encodeURIComponent(d.access_token), { signal: AbortSignal.timeout(8000) });
          const wd = await who.json().catch(() => ({}));
          appName = wd.name || null;
        } catch { /* the pair is valid either way, which is the point */ }
      }
    } catch (err) {
      /* Our own network, not their settings. Say so rather than
         blaming a value that may be perfectly correct. */
      credentialError = `Could not reach Meta to check these credentials (${err.message}). `
        + 'This is a network problem at our end, not necessarily a wrong value. Try again.';
    }
  }
  add('META_APP_ID and META_APP_SECRET are from the same Meta app',
      !credentialError,
      credentialError,
      appName ? `Meta accepted them. The app is called "${appName}".` : null);

  const failed = checks.filter(c => !c.ok);
  res.json({
    ready: failed.length === 0,

    reachability: {
      url: reach.url || configured || null,
      ok: !!reach.ok,
      kind: reach.kind,
      httpStatus: reach.status || null,
      detail: reach.summary,
      fix: reach.ok ? null : reach.fix,
      workingAlternative: reach.workingAlternative || null,
      note: 'Checked by opening a real https connection to this address from the server. '
          + 'If this fails, Meta authorisation cannot complete no matter what the dashboard says, '
          + 'because the browser is refused before it ever reaches this application.',
    },

    pasteIntoMeta: {
      'App settings → Basic → App Domains': host || '(set PUBLIC_BACKEND_URL first)',
      'App settings → Basic → Add Platform → Website → Site URL': configured ? configured + '/' : null,
      'App settings → Basic → Privacy Policy URL': configured ? configured + '/privacy.html' : null,
      'Facebook Login for Business → Settings → Valid OAuth Redirect URIs': channels.map(ch => redirects[ch]),
      'All three webhook sections → Callback URL': configured ? configured + '/api/channels/meta/webhook' : null,
      'All three webhook sections → Verify token': verify ? '(matches META_WEBHOOK_VERIFY_TOKEN)' : '(not set)',
    },

    whatMetaReceives: {
      redirect_uri: redirects.whatsapp,
      note: 'This is the URL Meta complains about. Its domain must appear in App Domains, '
          + 'and the whole URL must appear in Valid OAuth Redirect URIs, exactly as written here.',
      fullDialogUrl: sampleDialog,
    },

    checks,
    summary: failed.length === 0
      ? 'Everything the server needs is set. If Meta still refuses, compare the strings above with the dashboard character by character.'
      : `${failed.length} thing(s) to fix before a channel will connect.`,
  });
});

/* =====================================================================
   IS THE AI ACTUALLY WORKING? — the check that was missing entirely
   ---------------------------------------------------------------------
   Everything about the AI depends on two settings on this server:
   MANAGED_AI_ENABLED and MANAGED_AI_KEY. Without them the platform
   cannot serve AI to anybody — and the failure shows up as four
   unrelated-looking complaints:

     - the agent says it cannot access documents (they cannot be indexed)
     - the owner's own chat with their agent says nothing useful
     - WhatsApp, Instagram and Messenger never reply
     - a phone call connects and goes silent

   Meanwhile every screen says the AI is on, because the BUSINESS's
   setting is on. Nothing distinguished "this customer is entitled to
   the AI" from "this deployment can provide it".

   This asks the real question, with a real request to OpenAI.
===================================================================== */
router.get('/ai/selfcheck', async (req, res) => {
  const checks = [];
  const add = (name, ok, fix, note) => checks.push({ name, ok, fix: ok ? null : fix, note: note || null });

  const enabled = process.env.MANAGED_AI_ENABLED === 'true';
  const key = process.env.MANAGED_AI_KEY;
  /* Asked, not restated. This screen used to name a different default
     model from the one conversations actually ran on, so it confirmed
     the readiness of a model nobody was talking to. */
  const aiModels = require('../ai/models');
  const model = aiModels.brainModel();
  const embedModel = aiModels.embedModel();

  add('MANAGED_AI_ENABLED is "true"', enabled,
      'Set MANAGED_AI_ENABLED=true in your hosting environment. Without it, no customer can use Hire Alien AI '
      + 'no matter what their plan says — their documents will not be read and their channels will not reply.');
  add('MANAGED_AI_KEY is set', !!key,
      'Set MANAGED_AI_KEY to an OpenAI API key (starts with "sk-"). This is YOUR key: it pays for the AI on every '
      + 'plan that includes it, and customers never see it.');
  add('MANAGED_AI_KEY looks like an OpenAI key', !key || /^sk-/.test(key),
      'OpenAI keys start with "sk-". Check you pasted the API key and not an organisation or project id.');

  /* The models have to be PRICED, or usage is served for free and the
     platform quietly loses money on every conversation. */
  const brainPrice = db.getAiPricing('openai', model);
  const embedPrice = db.getAiPricing('openai', embedModel);
  add(`the conversation model (${model}) has a price configured`, !!brainPrice,
      `No price is configured for "${model}", so conversations cannot be billed. Either set MANAGED_AI_MODEL to a `
      + 'priced model, or add this one under pricing in the admin panel.');
  add(`the document model (${embedModel}) has a price configured`, !!embedPrice,
      `No price is configured for "${embedModel}". Documents will still be read, but the cost will not be recorded.`);

  /* A REAL REQUEST. Everything above reads settings; only this proves
     the key works, which is what actually decides whether a customer's
     AI answers. */
  let live = null;
  if (enabled && key) {
    try {
      const { createProvider } = require('../ai/provider');
      const provider = createProvider('openai', {
        apiKey: key,
        projectId: process.env.MANAGED_AI_PROJECT || null,
        organizationId: process.env.MANAGED_AI_ORG || null,
      });
      const v = await provider.verifyCredentials();
      live = v.ok ? null : (v.error || 'OpenAI refused the key.');
    } catch (err) {
      live = err.message;
    }
  }
  add('OpenAI accepts this key', enabled && key ? !live : false,
      live || 'Cannot be checked until MANAGED_AI_ENABLED and MANAGED_AI_KEY are both set.');

  /* =====================================================================
     AND THE MODEL ACTUALLY ANSWERS.

     "The key works" is not "a customer gets a reply". Every check above
     passed for an owner whose website and WhatsApp replies were all
     failing, because what was refusing was the MODEL — the name, or a
     parameter it will not take — and nothing here ever asked it to say
     a word. One real completion, costing a fraction of a penny, is the
     difference between a screen that confirms the settings and a
     screen that confirms the product works.

     Whatever OpenAI says back is shown verbatim. That sentence is the
     whole diagnosis, and it used to exist only in a server console.
  ===================================================================== */
  let spoke = null;
  let answeredWith = null;
  if (enabled && key && !live) {
    try {
      const { createProvider } = require('../ai/provider');
      const provider = createProvider('openai', {
        apiKey: key,
        projectId: process.env.MANAGED_AI_PROJECT || null,
        organizationId: process.env.MANAGED_AI_ORG || null,
      });
      const out = await provider.complete({
        model,
        systemPrompt: 'Reply with exactly one word.',
        userMessage: 'Say: ready',
        maxTokens: 5,
        temperature: 0,
      });
      answeredWith = out.model || model;
      if (!out.reply) spoke = 'The model answered with nothing at all.';
    } catch (err) {
      spoke = String(err.message || 'The model refused.').slice(0, 300);
    }
  }
  add(`the conversation model (${model}) actually answers`,
      enabled && key && !live ? !spoke : false,
      spoke
        ? `OpenAI said: "${spoke}" — this is what every website, WhatsApp, Instagram and `
          + 'Messenger reply is hitting. Phone calls take a different route and can keep '
          + 'working while this is broken, which is what makes it so confusing to diagnose.'
        : 'Cannot be checked until the key is accepted.',
      answeredWith && answeredWith !== model ? `answered by ${answeredWith}` : null);

  const failed = checks.filter(c => !c.ok);
  res.json({
    ready: failed.length === 0,
    models: { conversation: model, documents: embedModel },
    checks,
    whatBreaksWithoutThis: [
      'Documents cannot be indexed, so the agent answers "I cannot access your documents".',
      'The owner\'s own chat with their agent cannot answer.',
      'WhatsApp, Instagram, Messenger and website messages get no reply.',
      'Phone calls connect and then go silent.',
    ],
    summary: failed.length === 0
      ? 'Hire Alien AI is working. Customers on AI-included plans will be served by this key.'
      : `${failed.length} thing(s) to fix — until then, NO customer's AI can work, whatever their plan says.`,
  });
});

/* =====================================================================
   WHY CAN'T WE BUY A NUMBER? — the steps, run for real, one at a time
   ---------------------------------------------------------------------
   The self-check below reports settings and a balance, and it passed
   while buying a number still failed. It had to: it never performed
   the thing that was failing.

   Buying a number is four separate calls to Telnyx, any one of which
   can refuse for its own reason. Those reasons were being collapsed
   into one sentence for the customer — "We could not get a phone
   number just now. Try again in a moment." — which is the right thing
   to tell a shop owner and useless to the person who has to fix it.

   This runs the same four steps against the real account and reports
   what Telnyx actually said at each one, verbatim. Nothing is bought
   unless ?buy=1 is passed, so it is safe to click as often as you
   like.
===================================================================== */
router.get('/carrier/provision-test', async (req, res) => {
  const which = (process.env.VOICE_PROVIDER || 'telnyx').toLowerCase();
  const steps = [];
  const step = (name, ok, detail, extra) =>
    steps.push({ step: name, ok, detail: detail || null, ...(extra || {}) });

  const key = process.env.TELNYX_API_KEY;
  const publicUrl = (process.env.PUBLIC_BACKEND_URL || '').replace(/\/$/, '');
  const areaCode = String(req.query.areaCode || '415').replace(/\D/g, '').slice(0, 3) || '415';
  const reallyBuy = req.query.buy === '1';

  if (which !== 'telnyx') {
    return res.json({ carrier: which, skipped: 'This check is for Telnyx. Set VOICE_PROVIDER=telnyx to use it.' });
  }
  if (!key) {
    return res.json({
      carrier: 'telnyx', ready: false,
      steps: [{ step: 'credentials', ok: false, detail: 'TELNYX_API_KEY is not set, so nothing can be tried.' }],
    });
  }
  if (!publicUrl) {
    return res.json({
      carrier: 'telnyx', ready: false,
      steps: [{ step: 'credentials', ok: false, detail: 'PUBLIC_BACKEND_URL is not set. A number cannot be bought until there is an address to send calls to.' }],
    });
  }

  const { createProvider } = require('../channels/voice-provider');
  const provider = createProvider('telnyx', { apiKey: key });
  const voiceUrl = `${publicUrl}/api/phone/incoming`;

  /* 1. Does the key work and is there money. */
  try {
    const v = await provider.verifyCredentials();
    step('the API key works', !!v.ok, v.ok ? `Balance: ${v.details?.balance} ${v.details?.currency || ''}`.trim() : v.error,
      { balance: v.details?.balance ?? null });
  } catch (err) {
    step('the API key works', false, err.message);
  }

  /* 2. Are there numbers to buy — in the asked-for area code, and
        anywhere. Both, because "none in 415" and "none at all" are
        different problems with different fixes. */
  let candidate = null;
  for (const [label, opts] of [
    [`numbers available in area code ${areaCode}`, { country: 'US', type: 'local', areaCode }],
    ['numbers available anywhere in the US', { country: 'US', type: 'local' }],
  ]) {
    try {
      const found = await provider.searchNumbers(opts);
      const list = (found && found.numbers) || [];
      step(label, list.length > 0,
        list.length ? null
          : 'Telnyx returned an empty list. It answers this way — rather than with an error — when an account '
            + 'may not buy numbers, so check the account is verified and funded.',
        { count: list.length, examples: list.slice(0, 3).map(n => n.number) });
      if (!candidate && list.length) candidate = list[0].number;
    } catch (err) {
      step(label, false, err.message);
    }
  }

  /* 3. THE STEP THAT WAS ACTUALLY FAILING.

        Every number we buy is attached to a TeXML application that
        holds our webhook address. If that cannot be created or
        repointed, no number can be bought — and the customer was told
        to try again. */
  let appId = null;
  try {
    /* The method is ensureTexmlApplication on the real provider. Called
       defensively because getting this name wrong is precisely what hid
       the live bug for days. */
    const ensure = provider.ensureTexmlApplication || provider.ensureApplication;
    if (typeof ensure !== 'function') throw new Error('This carrier has no TeXML application step.');
    appId = await ensure.call(provider, voiceUrl);
    step('call handling is set up on Telnyx (TeXML application)', !!appId,
      appId ? null : 'No application id came back.',
      { applicationId: appId, pointingAt: voiceUrl });
  } catch (err) {
    step('call handling is set up on Telnyx (TeXML application)', false, err.message, { pointingAt: voiceUrl });
  }

  /* 4. The purchase itself. Not done unless asked, because it costs
        about a dollar a month and this page is meant to be clicked
        freely. */
  if (!reallyBuy) {
    step('buying a number', true,
      'Not attempted. Add ?buy=1 to this address to buy one for real — it costs about $1 a month '
      + 'and the number is kept, so only do it once.',
      { skipped: true });
  } else if (!candidate || !appId) {
    step('buying a number', false, 'Skipped: an earlier step failed, so there is nothing to buy or nowhere to attach it.');
  } else {
    try {
      const bought = await provider.purchaseNumber(candidate, { voiceUrl, friendlyName: 'Hire Alien provisioning test' });
      step('buying a number', !!(bought && bought.ok), null,
        { number: bought.number, providerNumberId: bought.providerNumberId });
    } catch (err) {
      step('buying a number', false, err.message, { attempted: candidate });
    }
  }

  const failed = steps.filter(s => !s.ok);
  res.json({
    carrier: 'telnyx',
    ready: failed.length === 0,
    voiceUrl,
    steps,
    summary: failed.length === 0
      ? (reallyBuy ? 'Every step worked and a number was bought.' : 'Every step worked. Add ?buy=1 to buy a number for real.')
      : `Failed at: ${failed.map(s => s.step).join('; ')}.`,
    note: 'Each line is what Telnyx itself answered. If "call handling" fails, look in the Telnyx portal under '
        + 'Voice → TeXML Applications: an application called "Hire Alien" pointing at an old address is the usual cause, '
        + 'and deleting it is safe — we recreate it.',
  });
});

/* The carrier self-check, for whichever carrier is configured. */
router.get('/carrier/selfcheck', async (req, res, next) => {
  const which = (process.env.VOICE_PROVIDER || 'telnyx').toLowerCase();
  if (which !== 'telnyx') return next('route');

  const checks = [];
  const add = (name, ok, fix, note) => checks.push({ name, ok, fix: ok ? null : fix, note: note || null });

  const key = process.env.TELNYX_API_KEY;
  const pub = process.env.TELNYX_PUBLIC_KEY;
  const publicUrl = process.env.PUBLIC_BACKEND_URL;

  add('TELNYX_API_KEY is set', !!key, 'Telnyx portal → Account → API Keys → Create. It starts with "KEY".');
  add('TELNYX_API_KEY looks like a real one', !key || /^KEY/i.test(key),
      'Telnyx API keys start with "KEY". Check you copied the API key and not the public key.');
  add('TELNYX_PUBLIC_KEY is set', !!pub,
      'Telnyx portal → Account → Keys → Public Key. Without it every incoming call webhook is refused, '
      + 'because an unverifiable webhook cannot be trusted.');
  add('PUBLIC_BACKEND_URL is an https address', !!publicUrl && /^https:\/\//i.test(publicUrl),
      'This is the address Telnyx calls when a phone rings.');

  let balance = null, apiError = null, numbersAvailable = null;
  if (key) {
    const base = process.env.TELNYX_API_BASE || 'https://api.telnyx.com';
    const headers = { Authorization: `Bearer ${key}`, Accept: 'application/json' };
    try {
      const r = await fetch(`${base}/v2/balance`, { headers, signal: AbortSignal.timeout(10000) });
      if (r.status === 401) apiError = 'Telnyx rejected this key (401).';
      else if (r.ok) { const d = await r.json(); balance = `${d.data?.balance} ${d.data?.currency || ''}`.trim(); }
      else apiError = `Telnyx replied ${r.status}.`;
    } catch (err) { apiError = err.message; }

    try {
      const q = 'filter[country_code]=US&filter[phone_number_type]=local&filter[limit]=1';
      const r = await fetch(`${base}/v2/available_phone_numbers?${q}`, { headers, signal: AbortSignal.timeout(10000) });
      if (r.ok) { const d = await r.json(); numbersAvailable = (d.data || []).length; }
    } catch { /* covered by the credential check */ }
  }

  add('Telnyx accepts this key', !apiError, apiError || 'Could not reach Telnyx.');

  /* Buying a number is not the end of it: Telnyx has to be able to
     reach this server when the phone rings. A number bought against an
     address that does not answer is a number that takes a call and
     plays silence, which looks like a broken AI rather than a broken
     setting. */
  const reach = await netCheck.probe(publicUrl, { fresh: req.query.fresh === '1' });
  add('Telnyx can reach this server when a call comes in', reach.ok, reach.fix, reach.summary);
  const num = balance ? parseFloat(balance) : null;
  add('There is money on the Telnyx account', num === null || num >= 2,
      `Balance is ${balance}. A US number is about $1.00 a month plus about $0.0055 a minute. `
      + 'Add funds: Telnyx portal → Billing. $20 is plenty.',
      balance ? `Balance: ${balance}` : null);

  /* THE $5 THAT IS NOT MONEY.

     A new Telnyx account shows a $5 promotional trial credit. It looks
     like a balance, it reads as a balance, and the balance check above
     passed it — so every check on this page said "ok" while Telnyx
     refused every single number purchase, and the only clue was in a
     server log.

     A balance that has never been topped up looks exactly like the
     trial credit, so this says so plainly rather than asserting it. It
     is a warning, not a failure: an account that genuinely has $5 of
     its own money works fine, and failing it would be wrong. */
  /* Fires on the BALANCE alone, not on whether numbers were offered.

     The first version only warned when the number search came back
     empty — and a trial account was then observed happily returning
     numbers to search and refusing only at the moment of purchase. The
     search is free; the purchase is the gate. So the only reliable
     signal available here is a balance that looks like the starting
     credit, and the honest thing is to flag it as "check this" rather
     than assert it. */
  const looksLikeTrialCredit = num !== null && num > 0 && num <= 5;
  if (looksLikeTrialCredit) {
    add('The Telnyx balance is real money, not the starting trial credit', false,
        `The balance is ${balance}, which is what a brand-new Telnyx account shows before any money is added. `
        + 'The promotional credit a new account starts with (usually $5) CANNOT be spent on phone numbers, '
        + 'however much it looks like a balance — Telnyx lets us search for numbers and then refuses the purchase, '
        + 'so nothing looks wrong until someone tries to connect a phone. In the Telnyx portal: complete the '
        + 'account verification it asks for, then add real funds under Billing ($20 is plenty). '
        + `If this ${balance} is money you added yourself, ignore this line — but add a little more, because a `
        + 'number costs about $1 a month plus call charges.');
  }

  add('US numbers are available to buy', numbersAvailable === null || numbersAvailable > 0,
      'Telnyx returned no available US local numbers. Telnyx answers with an empty list rather than an error '
      + 'when an account may not buy numbers, so this is usually a verification or funding restriction on the '
      + 'account rather than a genuine lack of numbers. Complete the verification Telnyx asks for and add real '
      + 'funds under Billing — a promotional trial credit does not count.',
      numbersAvailable === null ? null : `Telnyx offered ${numbersAvailable} number(s).`);

  const failed = checks.filter(c => !c.ok);
  res.json({
    carrier: 'telnyx',
    ready: failed.length === 0,
    environment: { publicBackendUrl: publicUrl || null, telnyxBalance: balance },
    whatHappensOnConnect: [
      "1. We look up the customer's number to find their carrier and line type.",
      '2. We search Telnyx for a free US local number in their own area code.',
      '3. We buy it and attach it to this server\'s TeXML application.',
      '4. We return a ready-to-dial forwarding code for that carrier.',
    ],
    checks,
    summary: failed.length === 0
      ? 'Telnyx is set up. Numbers can be bought and calls will reach this server.'
      : `${failed.length} thing(s) need fixing before phone calls will work.`,
  });
});

/* Kept so the old address still works, and so a deployment that switched
   back to Twilio still has its own check. */
router.get(['/twilio/selfcheck', '/carrier/selfcheck'], async (req, res) => {
  const checks = [];
  const add = (name, ok, fix, note) => checks.push({ name, ok, fix: ok ? null : fix, note: note || null });

  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  const publicUrl = process.env.PUBLIC_BACKEND_URL;

  add('TWILIO_ACCOUNT_SID is set', !!sid,
      'Twilio Console home page, under Account Info. Starts with "AC".');
  add('TWILIO_ACCOUNT_SID looks like a real one', !sid || /^AC[0-9a-f]{32}$/i.test(sid),
      'It should be "AC" followed by 32 characters. Check you copied the Account SID and not something else.');
  add('TWILIO_AUTH_TOKEN is set', !!token,
      'Same page as the Account SID — click "Show" to reveal it.');
  add('PUBLIC_BACKEND_URL is set to an https address', !!publicUrl && /^https:\/\//i.test(publicUrl),
      'This is the address Twilio calls when a phone rings. Without it, numbers get bought but calls go nowhere. Use your real https domain.');
  if (process.env.TWILIO_CONNECT_APP_SID) {
    checks.push({ name: 'TWILIO_CONNECT_APP_SID is set', ok: true, fix: null,
      note: 'Not needed for the normal flow. Harmless, but you can delete it.' });
  }

  /* Ask Twilio directly: are the credentials good, is there money, and
     are there numbers to buy? */
  let balance = null, numbersAvailable = null, apiError = null;
  if (sid && token) {
    const base = process.env.TWILIO_API_BASE || 'https://api.twilio.com';
    const auth = 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64');
    try {
      const r = await fetch(`${base}/2010-04-01/Accounts/${sid}/Balance.json`,
        { headers: { Authorization: auth }, signal: AbortSignal.timeout(10000) });
      if (r.status === 401) apiError = 'Twilio rejected these credentials (401).';
      else if (r.ok) { const d = await r.json(); balance = `${d.balance} ${d.currency || ''}`.trim(); }
      else apiError = `Twilio replied ${r.status}.`;
    } catch (err) { apiError = err.message; }

    try {
      const r = await fetch(`${base}/2010-04-01/Accounts/${sid}/AvailablePhoneNumbers/US/Local.json?VoiceEnabled=true&PageSize=1`,
        { headers: { Authorization: auth }, signal: AbortSignal.timeout(10000) });
      if (r.ok) {
        const d = await r.json();
        numbersAvailable = Array.isArray(d.available_phone_numbers) ? d.available_phone_numbers.length : 0;
      }
    } catch { /* reported by the credential check */ }
  }

  add('Twilio accepts these credentials', !apiError,
      apiError && /401/.test(apiError)
        ? 'Wrong Account SID or Auth Token. Copy them again from the Console home page.'
        : (apiError || 'Could not reach Twilio.'));

  /* A trial balance buys nothing. Below $2 will not cover a number plus
     a few minutes, so it is called out before the test rather than
     after it fails. */
  const numericBalance = balance ? parseFloat(balance) : null;
  add('There is money on the Twilio account', numericBalance === null || numericBalance >= 2,
      `Balance is ${balance}. A US number costs about $1.15 a month plus about $0.0085 a minute. Add funds: Twilio Console → Billing → Add funds. $20 is plenty.`,
      balance ? `Balance: ${balance}` : null);

  add('US numbers are available to buy', numbersAvailable === null || numbersAvailable > 0,
      'Twilio returned no available US local numbers. This is usually a funding or account-verification issue.');

  const failed = checks.filter(c => !c.ok);
  res.json({
    ready: failed.length === 0,
    environment: { publicBackendUrl: publicUrl || null, twilioBalance: balance },
    whatHappensOnConnect: [
      "1. We look up the customer's number to find their carrier and line type.",
      '2. We search Twilio for a free US local number in their own area code.',
      '3. We buy it and point its voice and call-status webhooks at this server.',
      '4. We return a ready-to-dial forwarding code for that carrier.',
    ],
    checks,
    summary: failed.length === 0
      ? 'Twilio is set up. Phone numbers can be bought and calls will reach this server.'
      : `${failed.length} thing(s) need fixing before phone calls will work.`,
  });
});

router.get('/carriers', (req, res) => {
  const carriers = require('../voice/carrier-rules');
  const rows = carriers.healthCheck();
  res.json({
    rules: rows,
    totals: {
      total: rows.length,
      stale: rows.filter(r => r.stale).length,
      verified: rows.filter(r => r.confidence === 'VERIFIED').length,
      documented: rows.filter(r => r.confidence === 'DOCUMENTED').length,
      unverified: rows.filter(r => r.confidence === 'UNVERIFIED' || r.confidence === 'PARTIALLY_VERIFIED').length,
    },
    note: 'VERIFIED means a real call has been placed through that carrier by us. Until a live account exists for a carrier, DOCUMENTED is the honest ceiling.',
  });
});

/* =====================================================================
   PER-BUSINESS VIEW
   ---------------------------------------------------------------------
   The overview returns a flat list of every agent on the platform,
   which is fine for a total and useless for the question an owner
   actually asks: "what is THIS business doing, and are they paying for
   it?" These two routes answer that.
===================================================================== */

/* Every business, newest first, with enough to spot a problem. */
router.get('/businesses', (req, res) => {
  const rows = db.listBusinessesForAdmin();
  res.json({
    businesses: rows,
    totals: {
      businesses: rows.length,
      paying: rows.filter(b => b.seatsPaid > 0).length,
      onTrial: rows.filter(b => b.trialActive).length,
      overCommitted: rows.filter(b => b.agentsLocked > 0).length,
    },
  });
});

/* One business: its agents, each with the REAL licence verdict the app
   is being given right now — not a stored flag that might disagree. */
router.get('/businesses/:businessId', (req, res) => {
  const detail = db.getBusinessForAdmin(req.params.businessId);
  if (!detail) return res.status(404).json({ error: 'No such business.' });
  res.json(detail);
});

/* Change how many AI employees a business may run.

   Needed because there was no way to do this: an owner could suspend an
   agent but not grant a seat, so a business that paid by bank transfer
   could not be switched on at all without editing the database by hand.

   A reason is required. Money decisions with no recorded reason become
   unexplainable a month later. */
router.post('/businesses/:businessId/seats', async (req, res) => {
  const seats = Number(req.body?.seats);
  const reason = String(req.body?.reason || '').trim();

  if (!Number.isInteger(seats) || seats < 0 || seats > 200) {
    return res.status(400).json({ error: 'Seats must be a whole number between 0 and 200.' });
  }
  if (reason.length < 3) {
    return res.status(400).json({ error: 'Give a reason — it is recorded against the account.' });
  }

  const updated = await db.setBusinessSeats(req.params.businessId, seats, reason);
  if (!updated) return res.status(404).json({ error: 'No such business.' });

  /* Report what this actually did to their agents, so the person
     pressing the button sees the consequence rather than assuming. */
  const detail = db.getBusinessForAdmin(req.params.businessId);
  res.json({
    ok: true,
    seats,
    reason,
    agents: (detail?.agents || []).map(a => ({ id: a.id, name: a.name, licensed: a.licensed, reason: a.licenceReason })),
  });
});

/* =====================================================================
   WHO IS USING HOW MUCH AI — for paying OpenAI
   ---------------------------------------------------------------------
   Customers never see an AI cost. The owner must, per business and in
   real time, because OpenAI bills the owner for all of it together.
   Every figure here is our REAL cost — what OpenAI charges — not a
   marked-up price.

   Sorted by spend, biggest first: the business most likely to run past
   its allowance is the one to look at.
===================================================================== */
router.get('/ai-usage', (req, res) => {
  const plansLib = require('../plans');
  const data = db.listBusinessesForAdmin ? db.listBusinessesForAdmin() : [];
  const period = db.currentPeriod();

  const rows = data.map(b => {
    const rec = db.getUserPlan(b.id);
    const p = rec && rec.status === 'active' ? plansLib.getPlan(rec.id) : null;
    const use = db.getPlanUsage(b.id) || { minutesUsed: 0, aiCostMicros: 0, conversations: 0, textReplies: 0 };
    const allowance = p ? p.aiCreditUsd * 1_000_000 : 0;
    return {
      businessId: b.id,
      business: b.company || b.name || b.email,
      email: b.email,
      plan: p ? p.name : (rec ? `(${rec.status})` : '(no plan)'),
      planId: p ? p.id : null,
      aiIncluded: p ? p.aiIncluded : false,
      aiSpent: '$' + (use.aiCostMicros / 1e6).toFixed(4),
      aiSpentMicros: use.aiCostMicros,
      aiAllowance: p && p.aiIncluded ? '$' + p.aiCreditUsd.toFixed(2) : '—',
      aiPercentUsed: allowance ? Math.round((use.aiCostMicros / allowance) * 1000) / 10 : null,
      conversations: use.conversations,
      minutesUsed: use.minutesUsed,
      /* Text replies are metered now, so the owner must be able to see
         them here. Without this, a business could quietly exhaust its
         text allowance and the only sign would be a support email. */
      textReplies: use.textReplies || 0,
      textsIncluded: p ? p.textReplies : null,
      minutesIncluded: p ? p.minutes : 0,
      /* Flagged at 80% so there is time to act before it stops. */
      warning: allowance && use.aiCostMicros >= allowance ? 'OVER LIMIT'
             : allowance && use.aiCostMicros >= allowance * 0.8 ? 'near limit'
             : null,

      /* EVERY AGENT OF THIS BUSINESS, BROKEN OUT.

         A business total tells you a bill is high; it does not tell you
         which AI employee did it. With this you can see that one agent
         took 6,000 of the 7,500 minutes, or that a single agent is
         responsible for most of the OpenAI cost — which is what you act
         on when managing billing. */
      agents: (db.getAgentsForUser(b.id) || []).map(ag => {
        const au = db.getAgentUsage(b.id, ag.id);
        const lic = db.getAgentLicense(ag.id);
        return {
          agentId: ag.id,
          name: ag.name,
          role: ag.role,
          running: !!ag.lastSeenAt && (Date.now() - new Date(ag.lastSeenAt).getTime() < 120000),
          active: !!(lic && lic.licensed),
          status: lic ? lic.status : 'unknown',
          minutesUsed: au.minutesUsed,
          textReplies: au.textReplies || 0,
          conversations: au.conversations,
          aiSpent: '$' + (au.aiCostMicros / 1e6).toFixed(au.aiCostMicros < 1e6 ? 4 : 2),
          aiSpentMicros: au.aiCostMicros,
        };
      }),
    };
  }).sort((a, b) => b.aiSpentMicros - a.aiSpentMicros);

  const total = rows.reduce((n, r) => n + r.aiSpentMicros, 0);
  const revenue = rows.reduce((n, r) => {
    const p = r.planId ? plansLib.getPlan(r.planId) : null;
    return n + (p ? p.priceCents * 10_000 : 0);   // cents -> micros
  }, 0);

  res.json({
    period,
    asOf: new Date().toISOString(),
    totals: {
      /* The number to put money into OpenAI against. */
      /* Four decimals under a dollar. $0.0022 rounded to "$0.00" reads as
         nothing used at all, which is wrong at exactly the moment the
         owner is checking whether it is working. */
      aiSpentThisMonth: '$' + (total / 1e6).toFixed(total < 1e6 ? 4 : 2),
      planRevenueThisMonth: '$' + (revenue / 1e6).toFixed(2),
      businesses: rows.length,
      onAiIncludedPlans: rows.filter(r => r.aiIncluded).length,
      nearOrOverLimit: rows.filter(r => r.warning).length,
    },
    businesses: rows,
  });
});

module.exports = router;
module.exports.requireAdminKey = requireAdminKey;
module.exports.MIN_KEY_LENGTH = MIN_KEY_LENGTH;
