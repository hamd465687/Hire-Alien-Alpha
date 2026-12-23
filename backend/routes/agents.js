const express = require('express');
const db = require('../db');
const plan = require('../plan');
const contract = require('../contract');
const waOnboard = require('../whatsapp-onboarding');
const twilioConnect = require('../twilio-connect');
const autoNumber = require('../voice/auto-number');
/* Male or female, and which realtime voice each means. One place,
   because the form, the agent record, the dashboard and the call bridge
   all need the same answer. */
const voiceChoice = require('../voice/voice-choice');
const archiver = require('archiver');
const fs = require('fs');
const path = require('path');
const { requireAuth } = require('../middleware');

const router = express.Router();

/* The address the customer's computer will call us on.

   This used to be PUBLIC_BACKEND_URL + '/api', and when that variable
   was not set it produced the RELATIVE path "/api". A relative path is
   meaningless on someone else's machine: every heartbeat failed
   silently, so licence checks never ran, the AI-included switch never
   arrived, and an AI employee deleted from the account stayed in the
   app forever because it was never told.

   Falling back to the request's own host is correct and verifiable —
   the customer reached us on it a moment ago. */
/* =====================================================================
   THE ADDRESS WE HAND THE APP MUST BE ONE WE ANSWER ON
   ---------------------------------------------------------------------
   This put PUBLIC_BACKEND_URL into every settings file without ever
   checking it, and a business spent four rounds unable to connect
   because of it. Their dashboard was at www.hirealien.com; the setting
   said hirealien.com; that hostname answered nothing. Every app they
   installed called an address that does not exist, the call failed,
   and (until the release that added link-health) it failed in silence.

   The owner can confirm it in one click: the app's "let Hire Alien AI
   handle it" link opens the same hostname in a browser and the browser
   says the site cannot be reached. No app involved.

   So the setting is no longer trusted blindly. The request being
   answered right now is PROOF of an address that works — the owner's
   own browser is on it. When the two disagree, the configured one is
   tried, once, and only used if it actually answers. Otherwise the
   address we know works is the one that goes in the file, and the
   mismatch is logged for whoever runs the deployment.

   A setting nobody verifies is a setting that is eventually wrong.
   ===================================================================== */
function hostOf(url) {
  try { return new URL(url).host.toLowerCase(); } catch { return null; }
}

/* Does this address actually answer as us? One short request. */
async function answersAsUs(base) {
  try {
    const res = await fetch(`${base}/health`, {
      signal: AbortSignal.timeout(3500),
      headers: { 'User-Agent': 'HireAlien-self-check' },
    });
    return res.ok;
  } catch {
    return false;
  }
}

const addressChecked = new Map();   // base -> { ok, at }
const ADDRESS_RECHECK_MS = 10 * 60 * 1000;

async function platformApiBase(req) {
  const configured = (process.env.PUBLIC_BACKEND_URL || '').trim().replace(/\/$/, '');
  const proto = (req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
  const host = (req.headers['x-forwarded-host'] || req.get('host') || '').split(',')[0].trim();
  const fromRequest = host ? `${proto}://${host}/api` : null;

  if (!/^https?:\/\//i.test(configured)) {
    if (fromRequest) return fromRequest;
    // Nothing to go on: say so rather than shipping a broken config.
    throw new Error('PUBLIC_BACKEND_URL is not set and the request has no host, so the agent config would be unusable.');
  }

  const configuredApi = configured + '/api';
  if (!fromRequest) return configuredApi;
  if (hostOf(configured) === hostOf(fromRequest)) return configuredApi;

  /* They disagree, so one of them is wrong. Checked rather than
     guessed, and remembered for a few minutes so a business
     downloading several files does not set off several checks. */
  const seen = addressChecked.get(configuredApi);
  let ok;
  if (seen && Date.now() - seen.at < ADDRESS_RECHECK_MS) {
    ok = seen.ok;
  } else {
    ok = await answersAsUs(configuredApi);
    addressChecked.set(configuredApi, { ok, at: Date.now() });
  }
  if (ok) return configuredApi;

  console.error(
    `[config] PUBLIC_BACKEND_URL is set to ${configured}, and that address does not answer. `
    + `This settings file will use ${fromRequest.replace(/\/api$/, '')} instead, which is where `
    + 'this request came from and is therefore known to work. Fix the setting, or every app '
    + 'installed from a file made before now is calling an address that does not exist.');
  return fromRequest;
}
router.use(requireAuth);

const VALID_ROLES = ['support', 'orders', 'receptionist', 'appointment', 'complaint', 'hr', 'custom'];
const VALID_TONES = ['friendly', 'formal', 'concise'];
const VALID_PROVIDERS = ['openai-compatible', 'anthropic'];
const VALID_STATUSES = ['live', 'paused'];

// Fields a client is allowed to set. Deliberately excludes id, ownerId,
// runtimeKey, port, stats, and createdAt — none of those should ever
// be settable from a request body.
function pickEditableFields(body) {
  const out = {};
  if (typeof body.name === 'string') out.name = body.name.trim().slice(0, 120);
  if (typeof body.systemPrompt === 'string') out.systemPrompt = body.systemPrompt.slice(0, 4000);
  if (typeof body.folderPath === 'string') out.folderPath = body.folderPath.trim().slice(0, 500);
  if (typeof body.endpointUrl === 'string') out.endpointUrl = body.endpointUrl.trim().slice(0, 500);
  if (typeof body.endpointKey === 'string') out.endpointKey = body.endpointKey.trim().slice(0, 500);
  if (typeof body.model === 'string') out.model = body.model.trim().slice(0, 200);
  if (typeof body.runtimeUrl === 'string') out.runtimeUrl = body.runtimeUrl.trim().slice(0, 500);
  if (typeof body.twilioConnectSid === 'string') out.twilioConnectSid = body.twilioConnectSid.trim().slice(0, 64);
  if (typeof body.phoneNumber === 'string') out.phoneNumber = body.phoneNumber.trim().slice(0, 24);
  if (VALID_TONES.includes(body.tone)) out.tone = body.tone;

  /* =====================================================================
     MALE OR FEMALE, CHOSEN AT CREATION AND CHANGEABLE AFTERWARDS
     ---------------------------------------------------------------------
     THE OWNER'S REQUEST: a Male/Female choice in the creation wizard,
     saved on the agent, and used on every call it handles.

     Put in pickEditableFields rather than only in the create route, so
     the same line serves both: an owner who picks the wrong one at
     creation can change it on the agent without this needing a second
     code path. Two paths for one value is how this product acquired
     most of its faults.

     Read through voice/voice-choice.js, which accepts "male", "Male
     Voice" or a real voice name and answers with one of exactly two
     values. An unrecognised value is left ALONE rather than defaulted:
     on an update that means a stray field cannot silently change the
     voice a business is already using. */
  const picked = voiceChoice.readChoice(body.voiceGender !== undefined ? body.voiceGender : body.voice);
  if (picked) out.voiceGender = picked;
  if (VALID_PROVIDERS.includes(body.provider)) out.provider = body.provider;
  if (VALID_STATUSES.includes(body.status)) out.status = body.status;
  return out;
}

router.get('/', (req, res) => {
  res.json({ agents: db.getAgentsForUser(req.userId) });
});

router.get('/_billing-status', (req, res) => {
  const user = db.findUserById(req.userId);
  const billing = db.getBillingStatus(user);
  const mine = db.getAgentsForUser(req.userId);
  const used = mine.length;

  /* HOW MANY ARE ACTUALLY WORKING, which is what the owner wants to
     know now that a plan belongs to an AI employee. "Seats" counted a
     pool that no longer decides anything on its own: an employee runs
     because it holds a plan, or because the account's plan or the free
     trial is carrying it. */
  const allowances = mine.map(a => db.agentAllowance(a.id));
  const covered = allowances.filter(a => a.active).length;
  const onOwnPlan = allowances.filter(a => a.active && !a.inherited && !a.trialing).length;

  res.json({ billing: { ...billing, used, covered, onOwnPlan, notCovered: used - covered } });
});

router.post('/', async (req, res) => {
  const name = typeof req.body.name === 'string' ? req.body.name.trim().slice(0, 120) : '';
  const role = req.body.role;
  if (!name || !VALID_ROLES.includes(role)) {
    return res.status(400).json({ error: `name is required and role must be one of: ${VALID_ROLES.join(', ')}.` });
  }

  const user = db.findUserById(req.userId);
  const billing = db.getBillingStatus(user);
  const currentCount = db.getAgentsForUser(req.userId).length;

  /* =====================================================================
     CREATING AN EMPLOYEE AND PAYING FOR ONE ARE NOW TWO DIFFERENT ACTS

     A plan belongs to an AI employee, so a plan is bought FOR a named
     employee — which means the employee has to exist before there is
     anything to buy a plan for. Capping creation at the seats already
     paid for made that impossible: a business wanting a second employee
     was told to add a seat, and had no way to pay for a plan for an
     employee it was not allowed to create. A chicken-and-egg that ends
     in a support email.

     Nothing is given away. An AI employee with no plan of its own, and
     not carried by the account, is refused by getAgentLicense() and does
     not answer anybody — the billing page lists it as "no plan of its
     own, this one is not answering", with a button to give it one.
     Paying is enforced where the work happens, which is the only place
     that can enforce it honestly.

     The cap stands while a business has no plan at all, because
     creating employees is not the thing to be doing when the trial has
     ended and nothing has been bought.
  ===================================================================== */
  /* A ceiling rather than a gate. Creating is now free to do because it
     is free to us: an uncovered employee cannot connect a channel, rent
     a number or answer anybody. This is here only so a script cannot
     create ten thousand of them. */
  const MOST_EMPLOYEES_AN_ACCOUNT_MAY_HOLD = 25;
  if (currentCount >= MOST_EMPLOYEES_AN_ACCOUNT_MAY_HOLD) {
    /* Different wording depending on whether a trial ever existed —
       "your trial has ended" is confusing to someone who never had
       one, and reads as though something was taken away. */
    return res.status(403).json({
      error: `An account can hold ${MOST_EMPLOYEES_AN_ACCOUNT_MAY_HOLD} AI employees. `
        + 'Remove one you are not using, or contact support if you really need more.',
      billing,
    });
  }

  const fields = pickEditableFields(req.body);
  const agent = await db.createAgent(req.userId, { ...fields, name, role });

  /* =====================================================================
     AND IT GETS ITS OWN PHONE NUMBER, NOW, NOT LATER
     ---------------------------------------------------------------------
     A number used to arrive in a separate act: create the employee, open
     the Phone channel, pick a method, press Connect. The middle two mean
     nothing to the person doing them — they said they wanted an AI that
     answers the phone when they created it.

     THE ORDER MATTERS AND IS DELIBERATE. The employee is created and
     SAVED first, and the number is bought afterwards. A carrier with no
     funds, an unverified account or a missing key must never be the
     reason an AI employee does not exist, so every failure in here is
     reported alongside a created employee rather than thrown over it.
     That is why the result is read rather than awaited for its side
     effects, and why the catch is total.

     Nothing is bought for a plan without calls, and nothing is bought
     twice for the same employee — see voice/auto-number.js.
  ===================================================================== */
  let phone = null;
  try {
    phone = await autoNumber.giveAgentItsOwnNumber({
      userId: req.userId,
      agentId: agent.id,
      req,
      country: typeof req.body.country === 'string' ? req.body.country : 'US',
      log: (m, level) => console[level === 'error' ? 'error' : 'log'](`[auto-number] ${m}`),
    });
  } catch (err) {
    /* Belt and braces. giveAgentItsOwnNumber is written not to throw;
       if it ever does, an employee that exists without a phone line is
       a far better outcome than a 500 after the employee was saved —
       which would leave the owner clicking Create again on an account
       that already has one. */
    console.error(`[auto-number] unexpected failure for ${agent.id}: ${err.message}`);
    phone = { ok: false, code: 'unexpected', error: 'The phone number could not be set up just now.' };
  }

  res.status(201).json({ agent, phone });
});

/* Registered BEFORE the /:id routes on purpose. Express matches in
   order, so with /:id first this would be treated as an agent whose id
   is literally "whatsapp" and would always answer "not found". */
router.get('/whatsapp/config', requireAuth, (req, res) => {
  res.json({
    configured: waOnboard.isConfigured(),
    appId: process.env.META_APP_ID || null,
    configId: process.env.META_CONFIG_ID || null,
    graphVersion: require('../channels/meta-graph').graphVersion(),
  });
});

router.get('/twilio/config', requireAuth, (req, res) => {
  res.json({ configured: twilioConnect.isConfigured() });
});

router.get('/:id', (req, res) => {
  const agent = db.getAgentById(req.params.id, req.userId);
  if (!agent) return res.status(404).json({ error: 'Agent not found.' });
  res.json({ agent });
});

router.patch('/:id', async (req, res) => {
  const updates = pickEditableFields(req.body);
  if (Object.keys(updates).length === 0) {
    return res.status(400).json({ error: 'No valid fields to update.' });
  }
  const agent = await db.updateAgent(req.params.id, req.userId, updates);
  if (!agent) return res.status(404).json({ error: 'Agent not found.' });
  res.json({ agent });
});

router.get('/:id/stats', (req, res) => {
  const stats = db.getAgentStats(req.params.id, req.userId);
  if (!stats) return res.status(404).json({ error: 'Agent not found.' });
  res.json({ stats });
});

router.delete('/:id', async (req, res) => {
  /* GIVE THE NUMBER BACK BEFORE THE EMPLOYEE GOES.
     -------------------------------------------------------------------
     Deleting an agent used to leave its phone number owned, pointed at a
     deleted employee, and billing every month. That was already a small
     leak; now that every new employee buys a number automatically, it
     would be the fastest way on the platform to accumulate paid-for
     lines that answer nobody.

     Done BEFORE the delete, because the connection is found through the
     agent — afterwards there is nothing left to look it up by. A carrier
     that refuses the release is logged and does not block the delete:
     somebody removing an employee must always be able to.
  ===================================================================== */
  const agent = db.getAgentById(req.params.id, req.userId);
  if (!agent) return res.status(404).json({ error: 'Agent not found.' });

  let released = [];
  try {
    const r = await autoNumber.releaseAgentNumbers({
      userId: req.userId,
      agentId: req.params.id,
      log: (m, level) => console[level === 'error' ? 'error' : 'log'](`[auto-number] ${m}`),
    });
    released = r.released;
  } catch (err) {
    console.error(`[auto-number] could not release numbers for ${req.params.id}: ${err.message}. `
      + 'They may still be billing.');
  }

  const ok = await db.deleteAgent(req.params.id, req.userId);
  if (!ok) return res.status(404).json({ error: 'Agent not found.' });
  res.json({ deleted: true, released });
});

/* =====================================================================
   WHATSAPP EMBEDDED SIGNUP
   The browser sends us the authorization code Meta handed it. Everything
   secret happens here — the app secret never reaches the browser.
===================================================================== */

router.post('/:id/whatsapp/connect', requireAuth, async (req, res) => {
  const agent = db.getAgentById(req.params.id, req.userId);
  if (!agent) return res.status(404).json({ error: 'Agent not found.' });

  if (!waOnboard.isConfigured()) {
    console.warn('[whatsapp] A customer tried to connect WhatsApp but this server has no Meta credentials. Set META_APP_ID, META_APP_SECRET and META_CONFIG_ID in backend/.env — see COMPLETE-MANUAL.md.');
    return res.status(503).json({
      /* What the CUSTOMER sees. They cannot edit this server's settings,
         so telling them to add environment variables is useless noise
         that makes the product look broken. The operator gets the real
         instruction in the server log instead. */
      error: 'WhatsApp is not available on this account yet. Please contact support and we will switch it on for you.',
      setupRequired: true,
    });
  }

  const { code, wabaId, phoneNumberId } = req.body || {};
  try {
    const result = await waOnboard.completeOnboarding({ code, wabaId, phoneNumberId });
    const encryptedToken = waOnboard.encryptToken(result.token);
    if (!encryptedToken) {
      return res.status(500).json({ error: 'Could not secure the token for storage. Check JWT_SECRET is set.' });
    }
    const verifyToken = require('crypto').randomBytes(16).toString('hex');
    const saved = await db.saveWhatsappConnection(agent.id, req.userId, {
      verifyToken,
      encryptedToken,
      wabaId: result.wabaId,
      phoneNumberId: result.phoneNumberId,
      displayNumber: result.displayNumber,
      name: result.name,
    });
    await db.logIntegrationEvent(agent.id, {
      channel: 'whatsapp', provider: 'meta', type: 'connect', ok: true,
      detail: `Connected ${saved.displayNumber || saved.phoneNumberId}`,
    });

    res.json({
      ok: true,
      // The token itself is deliberately NOT returned to the browser.
      whatsapp: {
        displayNumber: saved.displayNumber,
        verifiedName: saved.verifiedName,
        phoneNumberId: saved.phoneNumberId,
        connectedAt: saved.connectedAt,
      },
      message: 'WhatsApp connected. Your AI employee will start answering once the app picks this up — about 20 seconds.',
    });
  } catch (err) {
    console.error('[whatsapp] Embedded Signup failed:', err.message);
    await db.logIntegrationEvent(agent.id, { channel: 'whatsapp', provider: 'meta', type: 'connect', ok: false, detail: err.message });
    res.status(400).json({ error: err.message });
  }
});

router.get('/:id/whatsapp', requireAuth, (req, res) => {
  const agent = db.getAgentById(req.params.id, req.userId);
  if (!agent) return res.status(404).json({ error: 'Agent not found.' });
  const w = agent.whatsapp;
  res.json({
    connected: !!w,
    displayNumber: w?.displayNumber || null,
    verifiedName: w?.verifiedName || null,
    connectedAt: w?.connectedAt || null,
  });
});

router.delete('/:id/whatsapp', requireAuth, async (req, res) => {
  const agent = db.getAgentById(req.params.id, req.userId);
  if (!agent) return res.status(404).json({ error: 'Agent not found.' });
  await db.clearWhatsappConnection(agent.id, req.userId);
  res.json({ ok: true, message: 'WhatsApp disconnected.' });
});

/* =====================================================================
   TWILIO CONNECT
   For customers who already hold a Twilio account: they approve access
   on Twilio's own screen instead of copying an Auth Token.
===================================================================== */
router.post('/:id/twilio/authorize-url', requireAuth, (req, res) => {
  const agent = db.getAgentById(req.params.id, req.userId);
  if (!agent) return res.status(404).json({ error: 'Agent not found.' });
  if (!twilioConnect.isConfigured()) {
    console.warn('[twilio] A customer tried to connect a phone but TWILIO_CONNECT_APP_SID is not set. See COMPLETE-MANUAL.md, Part C.');
    return res.status(503).json({ error: 'Phone connection is not available on this account yet. Please contact support and we will switch it on for you.', setupRequired: true });
  }
  try {
    res.json({ url: twilioConnect.buildAuthorizeUrl({ agentId: agent.id, userId: req.userId }) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/* Twilio returns the customer here after they approve. */
router.post('/twilio/callback', requireAuth, async (req, res) => {
  const { state, accountSid } = req.body || {};
  const payload = twilioConnect.verifyState(state);
  if (!payload) {
    return res.status(400).json({ error: 'That authorisation link is invalid or has expired. Start again.' });
  }
  if (payload.userId !== req.userId) {
    return res.status(403).json({ error: 'That authorisation belongs to a different account.' });
  }
  const agent = db.getAgentById(payload.agentId, req.userId);
  if (!agent) return res.status(404).json({ error: 'Agent not found.' });
  if (!accountSid || !/^AC[0-9a-fA-F]{32}$/.test(accountSid)) {
    return res.status(400).json({ error: 'Twilio did not return a valid account.' });
  }

  try {
    const info = await twilioConnect.verifyConnectedAccount(accountSid);
    await db.updateAgent(agent.id, req.userId, { twilioConnectSid: accountSid });
    res.json({ ok: true, account: info, agentId: agent.id });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.get('/:id/twilio/numbers', requireAuth, async (req, res) => {
  const agent = db.getAgentById(req.params.id, req.userId);
  if (!agent) return res.status(404).json({ error: 'Agent not found.' });
  /* Two ways to be connected, and both must work here.

       twilioConnectSid  the OAuth "Connect" flow
       channel binding   pasting credentials on the Channels page

     Only the first was checked, so anyone who connected the dialer the
     normal way saw an empty list and had no way to choose a number —
     the feature looked broken to everybody using the documented path. */
  if (agent.twilioConnectSid) {
    try {
      return res.json({ connected: true, numbers: await twilioConnect.listNumbers(agent.twilioConnectSid) });
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  }

  const binding = db.getChannelBindings(req.params.id, req.userId)?.voice;
  if (binding) {
    try {
      const secrets = db.decryptChannelSecrets(binding);
      /* Listing numbers belongs to the PROVIDER, not the channel
         adapter — the adapter carries messages, the provider owns the
         account. Same split as everywhere else. */
      const { createProvider } = require('../channels/voice-provider');
      const provider = createProvider('twilio', {
        accountSid: secrets.accountSid,
        authToken: secrets.authToken,
      });
      /* listOwnedNumbers returns { ok, numbers } — the whole envelope,
         not a bare array. Passing it straight through gave the browser
         an object where it expected a list, so the picker was always
         empty even when the account had numbers. */
      const result = await provider.listOwnedNumbers();
      return res.json({ connected: true, numbers: result?.numbers || [] });
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  }

  res.json({ connected: false, numbers: [] });
});

router.post('/:id/twilio/configure', requireAuth, async (req, res) => {
  const agent = db.getAgentById(req.params.id, req.userId);
  if (!agent) return res.status(404).json({ error: 'Agent not found.' });
  if (!agent.twilioConnectSid) return res.status(400).json({ error: 'No Twilio account is connected to this agent yet.' });

  const { numberSid, voiceUrl, smsUrl } = req.body || {};
  if (!numberSid) return res.status(400).json({ error: 'Choose a number first.' });
  try {
    const result = await twilioConnect.configureNumber(agent.twilioConnectSid, numberSid, { voiceUrl, smsUrl });
    res.json({ ok: true, ...result, message: `${result.number} now sends calls straight to this AI employee.` });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/* =====================================================================
   THE STARTER PACK
   One download containing everything a business needs: the signed
   ownership contract, the settings file for their agent, and the
   installer if one has been built. Streamed as a zip rather than
   assembled on disk, so nothing is left behind between requests.
===================================================================== */
router.get('/:id/starter-pack', requireAuth, async (req, res) => {
  const agent = db.getAgentById(req.params.id, req.userId);
  if (!agent) return res.status(404).json({ error: 'Agent not found.' });
  const user = db.findUserById(req.userId);
  if (!user) return res.status(404).json({ error: 'Account not found.' });

  const slug = String(agent.name || 'agent').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'agent';

  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="hirealien-${slug}.zip"`);

  const zip = archiver('zip', { zlib: { level: 9 } });
  zip.on('error', (err) => {
    console.error('[starter-pack] zip failed:', err.message);
    // Headers are already sent by this point, so the only honest thing
    // is to end the stream — a half-written zip fails loudly in the
    // user's unzip tool rather than looking like a valid empty file.
    res.destroy();
  });
  zip.pipe(res);

  // 1. The signed ownership contract
  const built = contract.buildContract({ user, agent });
  zip.append(contract.renderContractHtml(built), { name: 'ownership-contract.html' });

  // 2. The settings file the app imports
  const config = {
    agent_id: agent.id,
    runtime_key: agent.runtimeKey,
    platform_api_base: await platformApiBase(req),
    name: agent.name,
    role: agent.role,
    tone: agent.tone,
    system_prompt: agent.systemPrompt || '',
    port: agent.port,
    /* On for AI-included plans, so the app starts answering without
       asking a cafe owner for an OpenAI key she does not have. The
       heartbeat keeps it current after that. */
    managed_ai: { enabled: (() => {
      const a = db.agentAllowance(agent.id);
      const s = db.getAiSettings(agent.ownerId) || {};
      return !!((a.active && a.plan.aiIncluded) || s.managedAiEnabled);
    })() },
  };
  zip.append(JSON.stringify(config, null, 2), { name: 'config.json' });

  // 3. The installer, if one has been built and placed for download
  const installers = [
    { file: 'HireAlien-Setup.exe', label: 'Windows' },
    { file: 'HireAlien.dmg', label: 'Mac' },
  ];
  const downloadsDir = path.join(__dirname, '..', '..', 'website', 'downloads');
  let bundled = [];
  installers.forEach(({ file }) => {
    const full = path.join(downloadsDir, file);
    if (fs.existsSync(full)) { zip.file(full, { name: file }); bundled.push(file); }
  });

  // 4. Plain instructions
  zip.append(
`Hire Alien — ${agent.name}

WHAT IS IN HERE
  ownership-contract.html   Your record that this AI employee is yours,
                            carrying a signature that proves it is genuine.
                            Open it in any browser; print to PDF to keep.
  config.json               The settings file. Do not edit it.
${bundled.length ? bundled.map(f => '  ' + f.padEnd(26) + 'The app installer.').join('\n') : '  (no installer bundled — download it from your dashboard)'}

WHAT TO DO
  1. Install the app.
  2. Open it, press "Add an agent" in the sidebar, and pick the file above.
  3. Documents tab — drag in your menu, price list or opening hours.
  4. Connect AI tab — paste your OpenAI or Claude key.
  5. Press Start. You will be asked to set a 4-digit code; you will
     need it every time you start this AI employee.

WINDOWS WILL SHOW A WARNING
  It says "Windows protected your PC" because the installer is not yet
  code-signed. Click "More info", then "Run anyway".

YOUR DATA
  Your documents, your customers' conversations and your AI key stay on
  your computer. They are never sent to Hire Alien.
`, { name: 'READ-ME-FIRST.txt' });

  zip.finalize();
});

/* The settings file the app imports.

   Deliberately contains NO documents and NO AI key — those are entered
   inside the app and never travel. What it carries is the agent's
   identity plus the runtime key, which is what lets the app prove to
   this server which agent it is. */
router.get('/:id/config', requireAuth, async (req, res) => {
  const agent = db.getAgentById(req.params.id, req.userId);
  if (!agent) return res.status(404).json({ error: 'Agent not found.' });

  const config = {
    agent_id: agent.id,
    runtime_key: agent.runtimeKey,
    platform_api_base: await platformApiBase(req),
    name: agent.name,
    role: agent.role,
    tone: agent.tone,
    system_prompt: agent.systemPrompt || '',
    port: agent.port,
    /* On for AI-included plans, so the app starts answering without
       asking a cafe owner for an OpenAI key she does not have. The
       heartbeat keeps it current after that. */
    managed_ai: { enabled: (() => {
      const a = db.agentAllowance(agent.id);
      const s = db.getAiSettings(agent.ownerId) || {};
      return !!((a.active && a.plan.aiIncluded) || s.managedAiEnabled);
    })() },
  };

  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', 'attachment; filename="config.json"');
  res.send(JSON.stringify(config, null, 2));
});

/* The end-of-day reports, for the chart on the analytics page. */
router.get('/:id/daily-reports', requireAuth, (req, res) => {
  const reports = db.getDailyReports(req.params.id, req.userId);
  if (reports === null) return res.status(404).json({ error: 'Agent not found.' });
  res.json({ reports });
});

/* Everything the Channels page needs, in one call. */
router.get('/:id/channels', requireAuth, (req, res) => {
  const states = db.getChannelStates(req.params.id, req.userId);
  if (!states) return res.status(404).json({ error: 'Agent not found.' });
  res.json({ channels: states });
});

/* The integration log for one agent. Counts and outcomes only — never
   message content, never a credential. */
router.get('/:id/integration-events', requireAuth, (req, res) => {
  const events = db.getIntegrationEvents(req.params.id, req.userId, Number(req.query.limit) || 50);
  if (events === null) return res.status(404).json({ error: 'Agent not found.' });
  res.json({ events });
});

/* Sends a real WhatsApp message through the customer's own connection,
   so they can prove the link works rather than hoping. */
router.post('/:id/channels/whatsapp/test', requireAuth, async (req, res) => {
  const agent = db.getAgentById(req.params.id, req.userId);
  if (!agent) return res.status(404).json({ error: 'Agent not found.' });
  if (!agent.whatsapp) {
    return res.status(400).json({ error: 'WhatsApp is not connected to this AI employee yet.' });
  }
  const to = String(req.body?.to || '').replace(/[^\d]/g, '');
  if (to.length < 8) {
    return res.status(400).json({ error: 'Enter the phone number to test with, including the country code.' });
  }

  const token = waOnboard.decryptToken(agent.whatsapp.encryptedToken);
  if (!token) {
    await db.logIntegrationEvent(agent.id, { channel: 'whatsapp', provider: 'meta', type: 'test_message', ok: false, detail: 'Stored token could not be read.' });
    return res.status(500).json({ error: 'Stored WhatsApp credentials could not be read. Reconnect WhatsApp.' });
  }

  const started = Date.now();
  try {
    /* The shared definition, so this send path cannot be left behind on
       a retired Graph version while the rest of the product moves on.
       See channels/meta-graph.js. */
    const { graphApi } = require('../channels/meta-graph');
    const r = await fetch(`${graphApi()}/${agent.whatsapp.phoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp', to, type: 'text',
        text: { body: `This is a test from ${agent.name}. If you can read this, WhatsApp is connected correctly.` },
      }),
      signal: AbortSignal.timeout(20000),
    });
    const data = await r.json().catch(() => ({}));
    const durationMs = Date.now() - started;

    if (!r.ok) {
      const detail = data.error?.message || `Meta replied ${r.status}.`;
      await db.logIntegrationEvent(agent.id, { channel: 'whatsapp', provider: 'meta', type: 'test_message', ok: false, detail, durationMs });
      // Translate Meta's wording into something a shop owner can act on.
      let friendly = detail;
      if (/24 hour|re-?engagement|template/i.test(detail)) {
        friendly = 'WhatsApp only allows free-form messages within 24 hours of the customer writing to you. Message your business number from that phone first, then try again.';
      } else if (/token|oauth|expired/i.test(detail)) {
        friendly = 'The WhatsApp connection needs to be reauthorised. Press Reconnect.';
      }
      return res.status(400).json({ ok: false, error: friendly });
    }

    await db.logIntegrationEvent(agent.id, {
      channel: 'whatsapp', provider: 'meta', type: 'test_message', ok: true,
      providerEventId: data.messages?.[0]?.id, durationMs,
    });
    res.json({ ok: true, message: `Test message sent to +${to}. Check that phone.` });
  } catch (err) {
    await db.logIntegrationEvent(agent.id, { channel: 'whatsapp', provider: 'meta', type: 'test_message', ok: false, detail: err.message });
    res.status(400).json({ ok: false, error: 'Could not reach Meta: ' + err.message });
  }
});

/* Search for a number the customer could buy. */
router.post('/:id/twilio/search-numbers', requireAuth, async (req, res) => {
  const agent = db.getAgentById(req.params.id, req.userId);
  if (!agent) return res.status(404).json({ error: 'Agent not found.' });
  if (!agent.twilioConnectSid) return res.status(400).json({ error: 'Connect your phone provider first.' });
  try {
    const numbers = await twilioConnect.searchAvailableNumbers(agent.twilioConnectSid, req.body || {});
    res.json({ numbers });
  } catch (err) {
    await db.logIntegrationEvent(agent.id, { channel: 'phone', provider: 'twilio', type: 'search_numbers', ok: false, detail: err.message });
    res.status(400).json({ error: err.message });
  }
});

/* Buy one and point it at this agent. Spends real money, so it is a
   separate deliberate action and the confirmation is explicit. */
router.post('/:id/twilio/buy-number', requireAuth, async (req, res) => {
  const agent = db.getAgentById(req.params.id, req.userId);
  if (!agent) return res.status(404).json({ error: 'Agent not found.' });
  if (!agent.twilioConnectSid) return res.status(400).json({ error: 'Connect your phone provider first.' });

  const phoneNumber = String(req.body?.phoneNumber || '').trim();
  if (!/^\+\d{8,15}$/.test(phoneNumber)) {
    return res.status(400).json({ error: 'That does not look like a phone number.' });
  }
  if (agent.phoneNumber) {
    return res.status(400).json({ error: 'This AI employee already has a phone number. Disconnect it first.' });
  }

  const publicBase = (process.env.PUBLIC_BACKEND_URL || '').replace(/\/$/, '');
  const started = Date.now();
  try {
    const bought = await twilioConnect.purchaseNumber(agent.twilioConnectSid, phoneNumber, {
      voiceUrl: publicBase ? `${publicBase}/api/voice/incoming/${agent.id}` : undefined,
      friendlyName: agent.name,
    });
    await db.updateAgent(agent.id, req.userId, { phoneNumber: bought.number });
    await db.logIntegrationEvent(agent.id, {
      channel: 'phone', provider: 'twilio', type: 'buy_number', ok: true,
      detail: `Bought ${bought.number}`, providerEventId: bought.sid, durationMs: Date.now() - started,
    });
    res.json({ ok: true, number: bought.number, message: `${bought.number} is yours and now rings this AI employee.` });
  } catch (err) {
    await db.logIntegrationEvent(agent.id, { channel: 'phone', provider: 'twilio', type: 'buy_number', ok: false, detail: err.message });
    res.status(400).json({ error: err.message });
  }
});

/* Move a channel to a different AI employee. */
router.post('/:id/channels/:channel/assign', requireAuth, async (req, res) => {
  const { channel } = req.params;
  const toAgentId = String(req.body?.toAgentId || '');
  if (!toAgentId) return res.status(400).json({ error: 'Choose which AI employee should take it.' });

  const result = await db.moveChannelToAgent(channel, req.params.id, toAgentId, req.userId);
  if (!result.ok) return res.status(400).json({ error: result.error });

  await db.logIntegrationEvent(toAgentId, {
    channel, provider: '', type: 'assign', ok: true,
    detail: `Moved from ${result.from} to ${result.to}`,
  });
  res.json({
    ok: true,
    message: channel === 'whatsapp'
      ? `WhatsApp moved to ${result.to}. Open the app on that computer and press Start so messages reach it.`
      : `The phone number now rings ${result.to}.`,
  });
});

/* Business hours. */
router.get('/:id/business-hours', requireAuth, (req, res) => {
  const agent = db.getAgentById(req.params.id, req.userId);
  if (!agent) return res.status(404).json({ error: 'Agent not found.' });
  res.json({ businessHours: agent.businessHours || { enabled: false } });
});

router.put('/:id/business-hours', requireAuth, async (req, res) => {
  const saved = await db.setBusinessHours(req.params.id, req.userId, req.body);
  if (!saved) return res.status(404).json({ error: 'Agent not found.' });
  res.json({ ok: true, businessHours: saved });
});

module.exports = router;


/* Lets the owner ask an agent to start or stop from the dashboard —
   including from a phone, away from the computer running it. The
   request is stored; the app acts on it when it next checks in
   (within about 20 seconds). */
router.post('/:id/desired-state', requireAuth, async (req, res) => {
  const { state } = req.body || {};
  if (state !== 'running' && state !== 'stopped') {
    return res.status(400).json({ error: 'State must be "running" or "stopped".' });
  }
  const agent = await db.setDesiredState(req.params.id, req.userId, state);
  if (!agent) return res.status(404).json({ error: 'Agent not found.' });
  res.json({
    ok: true,
    desiredState: agent.desiredState,
    message: state === 'running'
      ? 'Asked it to start. It will pick this up within about 20 seconds, as long as the app is open.'
      : 'Asked it to stop. It will pick this up within about 20 seconds.',
  });
});

/* Live status for the dashboard: is it genuinely online right now? */
router.get('/:id/live', requireAuth, (req, res) => {
  const agent = db.getAgentById(req.params.id, req.userId);
  if (!agent) return res.status(404).json({ error: 'Agent not found.' });
  const last = agent.lastHeartbeatAt ? new Date(agent.lastHeartbeatAt).getTime() : 0;
  // Two missed check-ins means we stop claiming it is online.
  const online = !!agent.runtimeOnline && (Date.now() - last) < 60000;
  res.json({
    online,
    lastHeartbeatAt: agent.lastHeartbeatAt || null,
    desiredState: agent.desiredState || null,
    stats: agent.stats || null,
    lastActiveAt: agent.lastActiveAt || null,
  });
});


/* Downloads the ownership contract for an agent. Rendered fresh each
   time from the current facts and signed with RSA, so a stale copy can
   never disagree with what the account actually says. */
router.get('/:id/contract', requireAuth, (req, res) => {
  const agent = db.getAgentById(req.params.id, req.userId);
  if (!agent) return res.status(404).json({ error: 'Agent not found.' });
  const user = db.findUserById(req.userId);
  if (!user) return res.status(404).json({ error: 'Account not found.' });

  const built = contract.buildContract({ user, agent });
  const html = contract.renderContractHtml(built);
  const safeName = String(agent.name || 'agent').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'agent';

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="hirealien-contract-${safeName}-${built.facts.contractId}.html"`);
  res.send(html);
});
