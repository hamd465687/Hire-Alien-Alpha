/* =====================================================================
   fiwano-only-deployment.test.js
   ---------------------------------------------------------------------
   The deployment this product is actually meant to be run as: ONE
   setting, FIWANO_API_KEY, and nothing else. No Meta app id, no Meta
   app secret, no Meta config id, and no PUBLIC_BACKEND_URL.

   This exists because of a real report from a live deployment:

     "In channels when I click connect WhatsApp, Instagram, Messenger
      it says I need to set a Meta app id and other Meta credentials,
      but they are of no need as we are using Fiwano. I have pasted the
      Fiwano key and why is it not working."

   The owner was right. With Fiwano there is nothing of Meta's to set.
   Three separately-correct behaviours combined into a wrong answer:

     1. PUBLIC_BACKEND_URL was unset, so Fiwano had no address to
        deliver messages to and reported itself unavailable;
     2. the dashboard quietly fell back to the direct Meta route;
     3. that route reported the credential IT was missing — Meta's.

   The server is started here the way that owner's really is, and the
   other tests' servers cannot catch this because they all set
   PUBLIC_BACKEND_URL. The request headers are exactly what Render's
   proxy sends, because that is where the address now comes from.
===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');
const { spawn } = require('child_process');

const PORT = 4883;
const FIWANO = 4882;
const HOST = 'hirealien.onrender.com';
const API_KEY = 'mip_live_owner_pasted_this';
const DB_FILE = path.join(os.tmpdir(), `fiwonly-${process.pid}.json`);

let child, fiwanoMock;
let mockMode = 'ok';   // ok | rejected | trial_no_api | no_sub | no_slots
const seen = [];
const serverLog = [];
const patched = [];

function startFiwano() {
  fiwanoMock = http.createServer((req, res) => {
    let b = '';
    req.on('data', d => b += d);
    req.on('end', () => {
      const send = (c, o) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      const u = new URL(req.url, 'http://x');
      let p = {}; if (b) { try { p = JSON.parse(b); } catch { /* ignore */ } }
      seen.push({ path: u.pathname, method: req.method, body: p });

      if (req.headers['x-api-key'] !== API_KEY) return send(401, { error: 'invalid api key' });

      /* Each way a pasted key really fails. */
      if (mockMode === 'rejected') return send(401, { error: 'Invalid API key' });
      if (mockMode === 'trial_no_api') {
        return send(403, { detail: { code: 'trial_plan', message: 'API access is not included in the trial plan' } });
      }
      if (mockMode === 'no_sub') {
        return send(402, { detail: { code: 'no_subscription', message: 'No active subscription' } });
      }

      if (u.pathname === '/api/v1/subscriptions') {
        /* FIWANO'S REAL SHAPE, from their published OpenAPI spec:
           subscriptions[] with { status, source, tier, ... } plus a
           top-level available_slots of channel -> { total, starter,
           pro }. A mock in any other shape proves nothing — and a mock
           in an INVENTED shape is what hid the bug that reported a
           paid Starter plan as having no slots. */
        const sub = (status, tier) => ({
          id: 'sub_1', status, source: 'paddle', tier,
          starts_at: '2026-10-30T00:00:00Z', expires_at: '2026-11-30T00:00:00Z',
          auto_renew: true, assigned_channels: {},
        });
        const slots = n => ({
          whatsapp: { total: n, starter: n, pro: 0 },
          instagram: { total: n, starter: n, pro: 0 },
          facebook: { total: n, starter: n, pro: 0 },
        });

        if (mockMode === 'no_slots') {
          return send(200, { subscriptions: [sub('active', 'starter')], total: 1, active_total: 1, available_slots: slots(0) });
        }
        return send(200, { subscriptions: [sub('active', 'pro')], total: 1, active_total: 1, available_slots: slots(5) });
      }
      if (u.pathname === '/api/v1/redirects') {
        /* Their real schema: { uri_pattern } in, { id, uri_pattern }
           back. Requiring it here is what makes the assertion below
           meaningful. */
        if (req.method === 'POST') {
          if (!p.uri_pattern) {
            return send(422, [{ type: 'missing', loc: ['body', 'uri_pattern'], msg: 'Field required', input: p }]);
          }
          return send(201, { id: 'rd_1', uri_pattern: p.uri_pattern });
        }
        return send(200, { redirects: [] });
      }
      if (/^\/api\/v1\/channels\/[^/]+$/.test(u.pathname) && req.method === 'PATCH') {
        patched.push({ id: u.pathname.split('/').pop(), body: p });
        return send(200, {
          id: u.pathname.split('/').pop(),
          webhook_url: p.webhook_url || null,
          webhook_secret: p.webhook_secret || null,
          webhook_events: p.webhook_events || null,
        });
      }
      if (u.pathname === '/api/v1/channels/exchange-code' && req.method === 'POST') {
        /* Their documented success shape. A secret passed in is
           returned; a reconnect would return null, which is covered in
           fiwano-api-conformance.test.js. */
        if (!p.code) {
          return send(422, [{ type: 'missing', loc: ['body', 'code'], msg: 'Field required', input: p }]);
        }
        return send(200, {
          channel_id: 'fwc_' + p.code, channel_type: 'whatsapp', name: "Maria's Pizza",
          phone_number_id: 'PN_1', phone_number: '+15550100',
          webhook_url: p.webhook_url || null,
          webhook_secret: p.webhook_secret || null,
          webhook_events: p.webhook_events || null,
          echo_statuses: false,
        });
      }
      if (u.pathname === '/api/v1/channels/setup-url') {
        /* THE WHOLE POINT. Fiwano must be handed an address on the real
           public hostname. A localhost or empty redirect means the
           customer could never come back, and a channel that connects
           and then never delivers is worse than one that refuses. */
        if (!new RegExp(`^https://${HOST}/`).test(String(p.redirect_uri || ''))) {
          return send(400, { error: `redirect_uri is not usable: ${p.redirect_uri}` });
        }
        return send(200, { setup_url: 'https://fiwano.test/consent/ok', session_id: 'sess_ok' });
      }
      return send(404, { error: u.pathname });
    });
  });
  return new Promise(r => fiwanoMock.listen(FIWANO, '127.0.0.1', r));
}

/* Every request carries the headers Render's proxy adds, because that
   is the only way the server can know its own public name. */
/* `raw` and `headers` matter: a webhook must be sent as exact bytes with
   its signature header, and a helper that silently drops them sends an
   empty body — which the server correctly treats as "not a message",
   with no error anywhere. That cost a debugging cycle. */
function request(pathname, { method = 'GET', token, body, raw, headers = {}, host = HOST } = {}) {
  return new Promise((resolve) => {
    let data = null;
    const h = {
      Host: host,
      'X-Forwarded-Host': host,
      'X-Forwarded-Proto': 'https',
      ...headers,
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    };
    if (raw !== undefined) { data = raw; h['Content-Type'] = h['Content-Type'] || 'application/json'; }
    else if (body !== undefined) { data = JSON.stringify(body); }
    if (data) {
      h['Content-Type'] = h['Content-Type'] || 'application/json';
      h['Content-Length'] = Buffer.byteLength(data);
    }
    const rq = http.request({ host: '127.0.0.1', port: PORT, path: pathname, method, headers: h }, (res) => {
      let s = ''; res.on('data', d => s += d);
      res.on('end', () => { let j; try { j = JSON.parse(s); } catch { j = s; } resolve({ status: res.statusCode, body: j, text: s }); });
    });
    rq.on('error', e => resolve({ status: 0, body: { error: e.message }, text: '' }));
    if (data) rq.write(data);
    rq.end();
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 8000, step = 200) => {
  for (let w = 0; w < ms; w += step) { if (await fn()) return true; await sleep(step); }
  return false;
};

before(async () => {
  await startFiwano();
  child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT), DB_FILE, NODE_ENV: 'production',
      JWT_SECRET: 'fiwonlyjwt_' + 'j'.repeat(40),
      CHANNEL_SECRET_KEY: 'fiwonlyvault_' + 'v'.repeat(40),
      FIWANO_API_KEY: API_KEY,
      FIWANO_API_BASE: `http://127.0.0.1:${FIWANO}/api/v1`,
      MANAGED_AI_ENABLED: 'true', MANAGED_AI_KEY: 'sk-x',
      KEEP_AWAKE: 'false', FORCE_HTTPS: 'false',

      /* THE OWNER SET NONE OF THESE. That is the point of this file. */
      PUBLIC_BACKEND_URL: '',
      META_APP_ID: '', META_APP_SECRET: '', META_CONFIG_ID: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', d => serverLog.push(String(d)));
  child.stderr.on('data', d => serverLog.push(String(d)));
  for (let i = 0; i < 120; i++) {
    const h = await request('/health');
    if (h.status === 200) break;
    await sleep(250);
  }
});

after(() => {
  if (child) child.kill('SIGKILL');
  if (fiwanoMock) fiwanoMock.close();
  try { require('fs').unlinkSync(DB_FILE); } catch { /* gone */ }
});

let shop = null;
async function owner() {
  if (shop) return shop;
  const su = await request('/api/auth/signup', {
    method: 'POST',
    body: { name: 'Maria', company: "Maria's Pizza", email: `fo_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x' },
  });
  assert.strictEqual(su.status, 201, JSON.stringify(su.body));
  const ag = await request('/api/agents', {
    method: 'POST', token: su.body.token,
    body: { name: 'Order Taker', role: 'orders', tone: 'friendly', instructions: 'Take orders.' },
  });
  const agent = ag.body.agent || ag.body;
  shop = { token: su.body.token, agentId: agent.id };
  return shop;
}

test('the server works out its own public address with no setting at all', async () => {
  const c = await owner();
  const r = await request('/api/channels/fiwano/status', { token: c.token });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.configured, true, 'the key was pasted, so it is configured');
  assert.strictEqual(r.body.available, true,
    `Fiwano should be usable with only a key: ${JSON.stringify(r.body)}`);
});

test('ALL THREE META CHANNELS CONNECT WITH ONLY A FIWANO KEY', async () => {
  /* The exact thing the owner pressed. Before the fix, each of these
     ended with the dashboard asking for META_APP_ID. */
  const c = await owner();
  for (const channel of ['whatsapp', 'instagram', 'messenger']) {
    const r = await request(`/api/channels/fiwano/connect/${channel}/${c.agentId}`, {
      method: 'POST', token: c.token,
    });
    assert.strictEqual(r.status, 200,
      `${channel} must connect with no Meta credentials: ${r.status} ${JSON.stringify(r.body)}`);
    assert.ok(r.body.setupUrl, `${channel} must hand back Meta's consent screen`);
  }
});

test('and the address handed to Fiwano is the real public one', async () => {
  /* Fiwano's stand-in refuses a redirect that is not on the public
     hostname, so the tests above could not have passed with a
     localhost address. This states it directly as well, because it is
     the thing that was wrong. */
  const setups = seen.filter(s => s.path === '/api/v1/channels/setup-url');
  assert.ok(setups.length >= 3, 'all three channels should have asked for a setup URL');
  for (const s of setups) {
    /* The address is on the public hostname AND carries a one-time
       state nonce, which is the only key Fiwano returns. */
    const u = new URL(s.body.redirect_uri);
    assert.strictEqual(`${u.protocol}//${u.host}${u.pathname}`,
      `https://${HOST}/api/channels/fiwano/connected`,
      'the redirect must be on the public hostname, derived from the request');
    assert.ok(u.searchParams.get('state'),
      'and it must carry the state nonce, or the returning customer cannot be matched');
  }

  const registered = seen.filter(s => s.path === '/api/v1/redirects' && s.method === 'POST');
  assert.ok(registered.length >= 1, 'the redirect must have been whitelisted first');
  assert.strictEqual(registered[0].body.uri_pattern, `https://${HOST}/api/channels/fiwano/connected?*`,
    'a PATTERN is whitelisted, not each one-time address — and their field is uri_pattern, '
    + 'which is what failed in production');
});

test('the webhook address given to Fiwano is public too', async () => {
  /* A localhost webhook address is the failure that looks like the
     channel connected and then no message ever arrives. */
  const { publicBase } = require('../public-url');
  const asRender = {
    headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': HOST },
    get(h) { return this.headers[String(h).toLowerCase()]; },
  };
  assert.strictEqual(publicBase(asRender), `https://${HOST}`);
});

test('nothing in the logs tells this owner to set a Meta credential', async () => {
  /* The symptom as reported. If a Fiwano-only deployment still
     mentions META_APP_ID as something to fix, the advice is wrong. */
  const c = await owner();
  const r = await request(`/api/channels/fiwano/connect/whatsapp/${c.agentId}`, {
    method: 'POST', token: c.token,
  });
  assert.strictEqual(r.status, 200);
  assert.ok(!/META_APP_ID|META_APP_SECRET|META_CONFIG_ID/.test(JSON.stringify(r.body)),
    `a Fiwano connection must never mention Meta credentials: ${JSON.stringify(r.body)}`);
});

test('the direct Meta route is still there, just not needed', async () => {
  /* Fiwano is added alongside, not instead of. A platform that later
     sets Meta credentials must still be able to use them. */
  const routes = require('fs').readFileSync(
    path.join(__dirname, '..', 'routes', 'oauth.js'), 'utf-8');
  assert.match(routes, /META_APP_ID/,
    'the direct Meta route must remain available for a platform that prefers it');
});

/* =====================================================================
   A PASTED KEY THAT DOES NOT WORK — say WHY, never "paste the key"
   ---------------------------------------------------------------------
   Reported from a live deployment, after the first fix:

     "I have used the Fiwano trial and pasted the key, still it is
      saying to paste the key."

   The cause: /status reported available: true WHATEVER Fiwano said,
   pushing the real answer into a side field nobody read. So a key
   Fiwano had refused still looked fine — the dashboard went ahead, the
   connect failed, the page fell back to the direct Meta route, and
   that route's message told the owner to paste a key they had already
   pasted. The advice was not just unhelpful, it was circular.

   A key that does not work is not "available". Each way it can fail
   now has its own words, its own fix, and a fingerprint of the key in
   use so the owner can tell whether the server sees what they pasted.
===================================================================== */

const { keyFingerprint } = require('../channels/fiwano');

test('the key in use can be identified without ever being exposed', () => {
  const before = process.env.FIWANO_API_KEY;
  try {
    process.env.FIWANO_API_KEY = 'mip_trial_abcdefgh9876';
    const f = keyFingerprint();
    assert.strictEqual(f.present, true);
    assert.strictEqual(f.prefix, 'mip_trial_', 'a trial key must be recognised, not treated as wrong');
    assert.strictEqual(f.endsWith, '9876', 'the last four let the owner match it against their dashboard');
    assert.ok(!JSON.stringify(f).includes('abcdefgh'),
      'the middle of the key must never be returned');
  } finally {
    if (before === undefined) delete process.env.FIWANO_API_KEY;
    else process.env.FIWANO_API_KEY = before;
  }
});

test('a key pasted with quotes or spaces still works', () => {
  /* Both are invisible in a hosting dashboard and both fail looking
     like a wrong key. The fingerprint reports them so the owner is
     told what is actually wrong. */
  const before = process.env.FIWANO_API_KEY;
  try {
    process.env.FIWANO_API_KEY = '  "mip_live_wrapped1234"  ';
    const f = keyFingerprint();
    assert.strictEqual(f.prefix, 'mip_live_', 'the quotes must be stripped, not treated as part of the key');
    assert.strictEqual(f.looksWrapped, true, 'and the owner must be told they were there');
    assert.strictEqual(f.hadSurroundingSpace, true);
  } finally {
    if (before === undefined) delete process.env.FIWANO_API_KEY;
    else process.env.FIWANO_API_KEY = before;
  }
});

test('a TRIAL key is never called wrong just for being a trial key', () => {
  /* isConfigured must not police the prefix. A trial key is a real
     key; whether the trial includes API access is Fiwano's answer to
     give, not ours to guess from the prefix. */
  const src = require('fs').readFileSync(
    path.join(__dirname, '..', 'channels', 'fiwano.js'), 'utf-8');
  const fn = src.slice(src.indexOf('function isConfigured'), src.indexOf('function isConfigured') + 200);
  assert.ok(!/mip_live/.test(fn),
    'isConfigured must accept any key — rejecting a trial prefix would refuse a valid key');
});

test('the advice never tells the owner to paste a key they have pasted', () => {
  /* The exact circularity that was reported. Once a key is present,
     no message may ask for one. */
  const routes = require('fs').readFileSync(
    path.join(__dirname, '..', 'routes', 'fiwano.js'), 'utf-8');

  /* Every branch that runs with a key present must not say "add" the key. */
  const afterConfigured = routes.slice(routes.indexOf('keyWorks'));
  assert.ok(!/Add FIWANO_API_KEY/i.test(afterConfigured),
    'a deployment that already has a key must never be told to add one');
});

test('the dashboard never falls back to Meta once a Fiwano key is present', () => {
  /* The mechanism behind the reported message. Any Fiwano failure used
     to fall through to the Meta route, whose own message asked for the
     Fiwano key. */
  const page = require('fs').readFileSync(
    path.join(__dirname, '..', '..', 'website', 'deploy-agent.html'), 'utf-8');

  assert.match(page, /fiwanoConfigured/,
    'the page must remember whether Fiwano is configured');

  const catchBlock = page.slice(page.indexOf('} catch (probe) {'), page.indexOf('if (providerSaid)'));
  assert.match(catchBlock, /if \(fiwanoConfigured\)/,
    'a Fiwano error on a Fiwano platform must be shown, not swallowed');
  assert.ok(!/throw probe/.test(catchBlock) || /fiwanoConfigured/.test(catchBlock),
    'it must not rely on recognising particular error codes — any Fiwano error must be reported');
});

/* --------------------------------------------------------------------
   The classification itself, against the running server
-------------------------------------------------------------------- */

test('A REFUSED KEY IS REPORTED AS UNAVAILABLE, NOT AVAILABLE', async () => {
  /* The bug exactly. available: true on a refused key is what sent the
     dashboard down the Fiwano path, into an error, and out the other
     side telling the owner to paste the key. */
  const c = await owner();
  mockMode = 'rejected';
  try {
    const r = await request('/api/channels/fiwano/status', { token: c.token });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.available, false,
      `a key Fiwano refuses must not be reported as available: ${JSON.stringify(r.body)}`);
    assert.strictEqual(r.body.configured, true, 'the key IS set, so configured stays true');
    assert.strictEqual(r.body.keyWorks, false, 'and it must say the key itself is the problem');
    assert.match(r.body.reason, /refused this key/i);
    assert.ok(r.body.keyInUse && r.body.keyInUse.present,
      'the owner must be able to see which key the server is using');
    assert.ok(!/Add FIWANO_API_KEY/i.test(JSON.stringify(r.body)),
      'it must never ask for a key that is already there');
  } finally { mockMode = 'ok'; }
});

test('a trial without API access is explained as a plan question', async () => {
  const c = await owner();
  mockMode = 'trial_no_api';
  try {
    const r = await request('/api/channels/fiwano/status', { token: c.token });
    assert.strictEqual(r.body.available, false);
    assert.match(r.body.reason, /API access is not included in the trial/i,
      'Fiwano\'s own words must reach the owner');
    assert.match(r.body.fix, /plan includes API access/i,
      'and the fix must name the actual thing to change');
  } finally { mockMode = 'ok'; }
});

test('no active subscription is distinguished from a bad key', async () => {
  /* These need different actions — buy a plan, versus re-copy the key
     — so reporting them the same way wastes the owner\'s time. */
  const c = await owner();
  mockMode = 'no_sub';
  try {
    const r = await request('/api/channels/fiwano/status', { token: c.token });
    assert.strictEqual(r.body.available, false);
    assert.strictEqual(r.body.keyWorks, true,
      'the key was accepted — the subscription is what is missing');
    assert.match(r.body.reason, /accepted the key/i);
  } finally { mockMode = 'ok'; }
});

test('a plan with no free slots is reported before a connection is attempted', async () => {
  /* A trial often includes none. Discovering it at the moment of
     connecting looks like a fault; saying it up front is a plan
     decision the owner can act on. */
  const c = await owner();
  mockMode = 'no_slots';
  try {
    const r = await request('/api/channels/fiwano/status', { token: c.token });
    assert.strictEqual(r.body.available, false,
      'a plan with no slots cannot connect anything, so it is not available');
    assert.match(r.body.reason, /no free channel slots/i);
    assert.match(r.body.fix, /fiwano\.com/i);
  } finally { mockMode = 'ok'; }
});

test('and a working key still reports available, so none of this blocks the good path', async () => {
  const c = await owner();
  const r = await request('/api/channels/fiwano/status', { token: c.token });
  assert.strictEqual(r.body.available, true, JSON.stringify(r.body));
});

/* =====================================================================
   READING FIWANO'S SUBSCRIPTION REPLY — their shape, not a guess
   ---------------------------------------------------------------------
   Reported from a live deployment, after a plan was PAID FOR:

     "I have bought a plan on fiwano starter for 12 dollars, still it
      says your Fiwano plan (current plan) has no free channel slots."

   The plan had slots. The reply was being read as if available_slots
   were a flat map of channel to a number, and summed with

       Object.values(slots).reduce((a, b) => a + (Number(b) || 0), 0)

   Their published schema defines available_slots as
   channel type -> { total, starter, pro }. Each value is an OBJECT, so
   Number({...}) is NaN, the `|| 0` turned every channel into zero, and
   a paid plan was reported as empty. "(current plan)" was the same
   mistake showing: a `plan` field was invented too, where the real
   field is `tier`.

   Two things are proven below. That their documented shape is read
   correctly — and, more importantly, that a reply we do NOT understand
   never blocks a connection again. Fiwano answers 409 no_free_slot
   when a slot is really missing; that answer is theirs to give.
===================================================================== */

const { summariseSubscription } = require('../channels/fiwano');

/* Exactly the shape their OpenAPI spec defines, for a paid Starter. */
const STARTER_REPLY = {
  subscriptions: [{
    id: 'sub_1', status: 'active', source: 'paddle', tier: 'starter',
    starts_at: '2026-10-30T00:00:00Z', expires_at: '2026-11-30T00:00:00Z',
    auto_renew: true, assigned_channels: {},
  }],
  total: 1,
  active_total: 1,
  available_slots: {
    whatsapp: { total: 1, starter: 1, pro: 0 },
    instagram: { total: 1, starter: 1, pro: 0 },
    facebook: { total: 1, starter: 1, pro: 0 },
  },
};

test('A PAID STARTER PLAN IS READ AS HAVING SLOTS', () => {
  const s = summariseSubscription(STARTER_REPLY);
  assert.strictEqual(s.understood, true, 'their documented shape must be understood');
  assert.strictEqual(s.tier, 'starter', 'the real field is tier, not plan');
  assert.strictEqual(s.status, 'active');
  assert.ok(s.totalFree > 0,
    `a paid plan must not read as empty — this is the bug that blocked a paying customer: ${JSON.stringify(s)}`);
  assert.strictEqual(s.freeByChannel.whatsapp, 1);
  assert.strictEqual(s.freeByChannel.messenger, 1,
    'their "facebook" must be reported under our name, "messenger"');
});

test('the per-tier numbers are not double-counted against total', () => {
  /* total is the figure to use; adding starter and pro to it would
     report three times the real capacity and hide a full plan. */
  const s = summariseSubscription(STARTER_REPLY);
  assert.strictEqual(s.freeByChannel.whatsapp, 1,
    'total: 1 with starter: 1 is ONE free slot, not two');
});

test('a genuinely full plan still reads as full', () => {
  const full = JSON.parse(JSON.stringify(STARTER_REPLY));
  full.available_slots = {
    whatsapp: { total: 0, starter: 0, pro: 0 },
    instagram: { total: 0, starter: 0, pro: 0 },
    facebook: { total: 0, starter: 0, pro: 0 },
  };
  const s = summariseSubscription(full);
  assert.strictEqual(s.understood, true);
  assert.strictEqual(s.totalFree, 0, 'fixing the false negative must not create a false positive');
});

test('AN UNREADABLE REPLY NEVER BLOCKS A CONNECTION', () => {
  /* The rule that was missing. If their reply changes shape, the
     product must carry on and let Fiwano decide, not refuse on a guess
     and strand a paying customer. */
  for (const odd of [{}, { plan: 'mystery' }, { subscriptions: [] }, { available_slots: 'lots' }, null, 'nope']) {
    const s = summariseSubscription(odd);
    assert.strictEqual(s.understood, false,
      `${JSON.stringify(odd)} should be reported as not understood`);
    assert.strictEqual(s.totalFree, null,
      'an unreadable reply must yield no slot verdict at all — not zero, which would block');
  }
});

test('the old arithmetic is gone from the source', () => {
  /* The precise line that caused it. Number() over an object value. */
  const src = require('fs').readFileSync(
    path.join(__dirname, '..', 'routes', 'fiwano.js'), 'utf-8');
  assert.ok(!/Number\(b\)\s*\|\|\s*0/.test(src),
    'the reduce that summed objects as numbers must not come back');
  assert.ok(!/sub\.plan\b/.test(src),
    'there is no `plan` field in their schema — using it produced "(current plan)"');
});

test('a plan that is expired is distinguished from one that is full', () => {
  /* Different actions: renew, versus free up a slot. */
  const expired = JSON.parse(JSON.stringify(STARTER_REPLY));
  expired.subscriptions[0].status = 'expired';
  expired.active_total = 0;
  const s = summariseSubscription(expired);
  assert.strictEqual(s.status, 'expired');
});

test('A PAID STARTER PLAN CAN ACTUALLY CONNECT, END TO END', async () => {
  /* The whole point, against the running server. */
  const c = await owner();
  mockMode = 'ok';
  const st = await request('/api/channels/fiwano/status', { token: c.token });
  assert.strictEqual(st.body.available, true,
    `a paid plan must be usable: ${JSON.stringify(st.body)}`);

  const r = await request(`/api/channels/fiwano/connect/whatsapp/${c.agentId}`, {
    method: 'POST', token: c.token,
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.setupUrl, 'and Connect must reach Meta\'s consent screen');
});

/* =====================================================================
   THE CUSTOMER COMES BACK — the way Fiwano really returns them
   ---------------------------------------------------------------------
   Reported on all three channels, after the customer had approved on
   Meta: "Could not connect. This connection link has expired or was
   already used."

   The return was matched by a `session_id` query parameter. Their
   documentation says they do not send one — they send `code`, `status`
   and `channel_type`, and preserve a `state` we put on the return
   address. So the key never arrived and every approval was discarded.
===================================================================== */

test('CONNECT THEN RETURN WITH state — THE CHANNEL IS SAVED', async () => {
  const c = await owner();

  for (const channel of ['whatsapp', 'instagram', 'messenger']) {
    const started = await request(`/api/channels/fiwano/connect/${channel}/${c.agentId}`, {
      method: 'POST', token: c.token,
    });
    assert.strictEqual(started.status, 200, JSON.stringify(started.body));

    /* The state Fiwano was given, read off the address we asked it to
       return to — exactly what it preserves. */
    const setup = seen.filter(x => x.path === '/api/v1/channels/setup-url').pop();
    const state = new URL(setup.body.redirect_uri).searchParams.get('state');
    assert.ok(state, `a state nonce must be on the return address: ${setup.body.redirect_uri}`);

    /* Their documented success return: code, status, channel_type —
       and the state they preserved. NO session_id, deliberately. */
    const back = await request(
      `/api/channels/fiwano/connected?code=code_${channel}&status=success`
      + `&channel_type=${channel === 'messenger' ? 'facebook' : channel}&state=${state}`);

    assert.strictEqual(back.status, 200);
    assert.match(back.text, /Channel connected/i,
      `${channel} must connect when Fiwano returns the customer as it documents: ${back.text.slice(0, 300)}`);
    assert.ok(!/expired or was already used/i.test(back.text),
      `${channel} was rejected as an expired link — the state was not matched`);
  }
});

test('a return with no state at all is explained, not blamed on the link', async () => {
  const r = await request('/api/channels/fiwano/connected?code=orphan&status=success');
  assert.strictEqual(r.status, 200);
  assert.match(r.text, /few minutes|Press Connect again/i,
    'it must say what to do');
});

test("each of Fiwano's documented failures gets its own explanation", async () => {
  /* They send error plus a free-form message, and say to branch on
     error only. Four values, four different actions. */
  const expect = {
    access_denied: /cancelled|not granted/i,
    slot_occupied: /different Meta account|free the slot/i,
    session_expired: /longer than|one go/i,
    setup_failed: /Business or Creator|full admin/i,
  };
  for (const [err, pattern] of Object.entries(expect)) {
    const r = await request(`/api/channels/fiwano/connected?error=${err}&message=Something%20happened`);
    assert.strictEqual(r.status, 200);
    assert.match(r.text, pattern,
      `"${err}" must be explained in its own terms, not as a generic failure`);
  }
});

test("Fiwano's free-form message cannot inject markup into our page", async () => {
  /* It is third-party text rendered in a browser. */
  const r = await request('/api/channels/fiwano/connected?error=setup_failed'
    + '&message=' + encodeURIComponent('<img src=x onerror=alert(1)>'));
  assert.ok(!/<img src=x/i.test(r.text),
    'their message must be escaped before it reaches the page');
  assert.match(r.text, /&lt;img/i, 'and it should still be readable, escaped');
});

/* =====================================================================
   WHAT THE OWNER SEES AFTER CONNECTING
   ---------------------------------------------------------------------
   Reported from a live deployment, after connecting succeeded:

     "For whatsapp, messenger, instagram it shows connected messages
      will now be answered by your ai employee and in fiwano dashboard
      it shows the account there but on this hire alien website it
      doesn't show connected also I started the employee it can answer
      but when I message that whatsapp account from another account ai
      agent doesn't answer me"

   Two separate faults, both in what the owner is TOLD rather than in
   the connection itself:

     1. The deploy page reads the connection records, and the Fiwano
        path writes a channel binding. Two stores. A channel live as a
        binding showed "Not connected" while working — and an owner
        cannot tell that from a failed setup, so they reconnect, which
        on a slot-based plan costs money.

     2. The message really was not answered, because the AI employee
        was not linked to the site. That was recorded faithfully — in
        the activity log, where nobody looks. Every channel can be
        perfectly connected and still answer nobody, so it is now
        reported in the same call the page already makes.
===================================================================== */

test('A CHANNEL CONNECTED THROUGH FIWANO SHOWS AS CONNECTED ON THE DEPLOY PAGE', async () => {
  const c = await owner();

  /* Connect all three the way a customer really does. */
  for (const channel of ['whatsapp', 'instagram', 'messenger']) {
    const started = await request(`/api/channels/fiwano/connect/${channel}/${c.agentId}`, {
      method: 'POST', token: c.token,
    });
    assert.strictEqual(started.status, 200, JSON.stringify(started.body));
    const setup = seen.filter(x => x.path === '/api/v1/channels/setup-url').pop();
    const state = new URL(setup.body.redirect_uri).searchParams.get('state');
    const back = await request(`/api/channels/fiwano/connected?code=c_${channel}&status=success&state=${state}`);
    assert.match(back.text, /Channel connected/i, `${channel} should connect`);
  }

  /* THE ENDPOINT THE DEPLOY PAGE READS. Not the channel-status one —
     reading the wrong endpoint in a test is how this stayed hidden. */
  const page = await request(`/api/agents/${c.agentId}/connections`, { token: c.token });
  assert.strictEqual(page.status, 200);

  for (const channel of ['whatsapp', 'instagram', 'messenger']) {
    const row = (page.body.connections || []).find(r => r.channel === channel);
    assert.ok(row, `${channel} must appear in the list the page renders`);
    assert.strictEqual(row.status, 'connected',
      `${channel} is connected and working, but the page would show "${row.status}". `
      + 'An owner cannot tell that from a failed setup and would reconnect — which costs a slot.');
    assert.strictEqual(row.provider, 'fiwano',
      'and it should say which route carried it');
  }
});

test('the page is told when the AI employee is not reachable', async () => {
  /* The reason a real customer went unanswered. Reported in the same
     call the page already makes, so it can be shown rather than
     hunted for. */
  const c = await owner();
  const page = await request(`/api/agents/${c.agentId}/connections`, { token: c.token });

  assert.ok(page.body.aiEmployee, 'the page must be told the employee\'s state');
  assert.strictEqual(page.body.aiEmployee.online, false,
    'no app is running in this test, so it must report offline');
  assert.match(page.body.aiEmployee.reason, /not connected/i);
  assert.match(page.body.aiEmployee.fix, /press Start/i,
    'and it must name the button the app actually has — Start is the only one');
  assert.ok(!/Go Live/i.test(page.body.aiEmployee.fix),
    'it must not name a control from an older version of the app');
});

test('an unanswered customer is named, not just the offline state', async () => {
  /* "It is offline" and "a customer was ignored at 14:08" land very
     differently on someone deciding whether to trust this. */
  const c = await owner();

  /* A real inbound that cannot be answered, since no app is running. */
  const channel = (await request(`/api/agents/${c.agentId}/connections`, { token: c.token }))
    .body.connections.find(r => r.status === 'connected');
  assert.ok(channel, 'a channel should be connected from the test above');

  /* The secret belonging to THIS channel. Each connection gets its
     own, so taking the most recent exchange would sign a WhatsApp
     message with the Messenger secret — which the server correctly
     refuses, and which looks like a product fault rather than a test
     one. */
  const sub = seen.filter(x => x.path === '/api/v1/channels/exchange-code'
    && x.body && x.body.code === 'c_whatsapp').pop();
  assert.ok(sub, 'the whatsapp exchange should have happened in the test above');
  const secret = sub.body.webhook_secret;
  const payload = JSON.stringify({
    event: 'message.received', channel_id: 'fwc_c_whatsapp', channel_type: 'whatsapp',
    timestamp: new Date().toISOString(),
    data: { message_id: 'wamid.unanswered', from: '923001112233', type: 'text', text: 'are you open?' },
  });
  const sig = 'sha256=' + crypto.createHmac('sha256', secret).update(payload).digest('hex');
  await request('/api/channels/fiwano/webhook', {
    method: 'POST', raw: payload, headers: { 'X-Webhook-Signature': sig },
  });

  const found = await until(async () => {
    const p = await request(`/api/agents/${c.agentId}/connections`, { token: c.token });
    return p.body.aiEmployee && p.body.aiEmployee.lastUnanswered;
  }, 10000);

  if (!found) {
    const ev = await request(`/api/agents/${c.agentId}/integration-events`, { token: c.token });
    const p = await request(`/api/agents/${c.agentId}/connections`, { token: c.token });
    assert.fail('a customer who went unanswered must be surfaced to the owner.\n'
      + 'aiEmployee: ' + JSON.stringify(p.body.aiEmployee) + '\n'
      + 'events: ' + JSON.stringify((ev.body.events || []).slice(0, 4)) + '\n'
      + 'server said: ' + (serverLog.join('').match(/\[fiwano\][^\n]*/g) || []).slice(-4).join(' | '));
  }
});

test('the deploy page renders that state rather than leaving it in the data', () => {
  const page = fs.readFileSync(
    path.join(__dirname, '..', '..', 'website', 'deploy-agent.html'), 'utf-8');
  assert.match(page, /showEmployeeState/, 'the page must render the employee state');
  assert.match(page, /aiEmployee/, 'from the field the server now returns');
  assert.match(page, /ai-bar bad/, 'and show it as a warning when offline');

  const css = fs.readFileSync(
    path.join(__dirname, '..', '..', 'website', 'css', 'style.css'), 'utf-8');
  assert.match(css, /\.ai-bar/, 'the banner needs its styles, or it renders unstyled');
});

/* =====================================================================
   REPAIRING A DELIVERY ADDRESS THAT STOPPED WORKING
   ---------------------------------------------------------------------
   Fiwano's own event log, from a live deployment:

       could not deliver to https://hirealien.com/.../webhook
       HTTP 307 — Dropped after 8 attempts

   Every customer message lost. The site answers on www; the bare
   domain redirects to it, and Fiwano does not follow redirects. The
   bare domain had been handed over because the address is derived from
   whichever host the owner was browsing when they pressed Connect.

   Reconnecting would fix it and cost a paid subscription slot, so the
   stored address is compared against the working one and corrected in
   place through Fiwano's own update call. Opening the page is enough.
===================================================================== */

test('A CHANNEL POINTED AT THE WRONG ADDRESS IS RE-POINTED AUTOMATICALLY', async () => {
  const c = await owner();
  patched.length = 0;

  /* Connect while the site answers on one host... */
  const started = await request(`/api/channels/fiwano/connect/whatsapp/${c.agentId}`, {
    method: 'POST', token: c.token,
  });
  assert.strictEqual(started.status, 200, JSON.stringify(started.body));
  const setup = seen.filter(x => x.path === '/api/v1/channels/setup-url').pop();
  const state = new URL(setup.body.redirect_uri).searchParams.get('state');
  await request(`/api/channels/fiwano/connected?code=c_moved&status=success&state=${state}`);

  const told = seen.filter(x => x.path === '/api/v1/channels/exchange-code').pop();
  assert.match(told.body.webhook_url, new RegExp(`^https://${HOST}/`),
    'Fiwano should first have been told the address in use at the time');

  /* ...then the site moves: the owner adds a domain, or Render gives a
     new hostname. Simply opening the page now notices and corrects it. */
  patched.length = 0;
  const moved = 'www.hirealien.com';
  const status = await request('/api/channels/fiwano/status', { token: c.token, host: moved });
  assert.strictEqual(status.status, 200);

  assert.ok(patched.length >= 1,
    'the delivery address must be corrected with Fiwano rather than left failing');
  assert.strictEqual(patched[0].body.webhook_url, `https://${moved}/api/channels/fiwano/webhook`,
    'and pointed at the address that actually answers');
  assert.ok(patched[0].body.webhook_secret,
    'the secret must be re-sent so ours stays in force');

  assert.ok(status.body.repaired && status.body.repaired.length >= 1,
    'and the owner should be told it was corrected');
});

test('a channel already pointed at the right address is not touched', async () => {
  /* A repair that runs every time would send a needless write to
     Fiwano on every page load. */
  const c = await owner();
  patched.length = 0;
  await request('/api/channels/fiwano/status', { token: c.token, host: 'www.hirealien.com' });
  assert.deepStrictEqual(patched, [],
    'nothing should be changed when the stored address is already correct');
});

test('the repair records what it changed, so it is not silent', async () => {
  const c = await owner();
  const ev = await request(`/api/agents/${c.agentId}/integration-events`, { token: c.token });
  assert.match(JSON.stringify(ev.body), /webhook_repointed|now delivers to/i,
    'a change to where a provider delivers must leave a trace');
});

/* =====================================================================
   WHEN META REFUSES TO DELIVER A REPLY THE AI ALREADY WROTE
   ---------------------------------------------------------------------
   Reported from a live deployment. The whole chain worked: a customer
   messaged from an ordinary phone, the AI answered, the reply was
   sent. Then Fiwano's dashboard showed:

       Meta API: (#131031) Business Account locked:
       Business account has been locked.

   Two separate failures of ours, neither of them the lock itself:

     1. We had only ever asked Fiwano for message.received. A delivery
        that Meta refuses AFTER accepting the send arrives as
        message.failed, which we were not subscribed to — so this was
        invisible here. The reply looked sent and the customer simply
        never heard back.

     2. Where an error did reach the log, it repeated Meta's sentence
        back. "Business account has been locked" tells an owner nothing
        about whether to wait, retry, reconnect or appeal. The answer
        is appeal — and no amount of retrying or reconnecting helps.
===================================================================== */

test('message.failed is among the events we ask Fiwano for', async () => {
  const c = await owner();
  const started = await request(`/api/channels/fiwano/connect/whatsapp/${c.agentId}`, {
    method: 'POST', token: c.token,
  });
  assert.strictEqual(started.status, 200);
  const setup = seen.filter(x => x.path === '/api/v1/channels/setup-url').pop();
  const state = new URL(setup.body.redirect_uri).searchParams.get('state');
  await request(`/api/channels/fiwano/connected?code=c_failev&status=success&state=${state}`);

  const ex = seen.filter(x => x.path === '/api/v1/channels/exchange-code').pop();
  assert.ok(Array.isArray(ex.body.webhook_events), 'events must be requested');
  assert.ok(ex.body.webhook_events.includes('message.received'),
    'inbound messages are the AI\'s work');
  assert.ok(ex.body.webhook_events.includes('message.failed'),
    'and a refused delivery is why that work never arrived — without this it is invisible');

  /* Deliberately not subscribing to the noisy ones. */
  for (const noisy of ['message.read', 'message.delivered', 'message.sent']) {
    assert.ok(!ex.body.webhook_events.includes(noisy),
      `${noisy} needs no action and would bury the failures that do`);
  }
});

test('A LOCKED META ACCOUNT IS EXPLAINED, NOT PARROTED', async () => {
  /* The owner's exact case, in Fiwano's documented payload shape. */
  const c = await owner();
  const ex = seen.filter(x => x.path === '/api/v1/channels/exchange-code'
    && x.body && x.body.code === 'c_failev').pop();
  assert.ok(ex, 'the channel from the test above');
  const secret = ex.body.webhook_secret;

  const payload = JSON.stringify({
    event: 'message.failed',
    channel_id: 'fwc_c_failev',
    channel_type: 'whatsapp',
    timestamp: new Date().toISOString(),
    data: {
      message_id: '030f846d-19aa-470e-b4dc-1323b59fd645',
      recipient: '923355634444',
      status: 'failed',
      error: 'Business Account locked',
      errors: [{ code: 131031, title: 'Business Account locked', message: 'Business account has been locked.' }],
    },
  });
  const sig = 'sha256=' + crypto.createHmac('sha256', secret).update(payload).digest('hex');

  const ack = await request('/api/channels/fiwano/webhook', {
    method: 'POST', raw: payload, headers: { 'X-Webhook-Signature': sig },
  });
  assert.strictEqual(ack.status, 200, 'Fiwano must be acknowledged inside five seconds');

  const found = await until(async () => {
    const ev = await request(`/api/agents/${c.agentId}/integration-events`, { token: c.token });
    return (ev.body.events || []).find(e => e.type === 'reply_rejected_by_meta');
  }, 8000);
  assert.ok(found, 'a refused reply must reach the owner\'s activity log');

  const ev = await request(`/api/agents/${c.agentId}/integration-events`, { token: c.token });
  const entry = (ev.body.events || []).find(e => e.type === 'reply_rejected_by_meta');

  assert.match(entry.detail, /Your AI answered a customer/i,
    'it must say what actually happened from the owner\'s side');
  assert.match(entry.detail, /locked/i, 'and name the cause');
  assert.match(entry.detail, /Why no reply/i,
    'and point at the check that explains it in full, since a log line is capped at 300 characters');
  assert.match(entry.detail, /131031/,
    'the code is kept so it can be searched');
  assert.match(entry.detail, /Retrying or reconnecting will not help/i,
    'and it must stop the owner reconnecting, which costs a paid slot and fixes nothing');
  assert.strictEqual(entry.ok, false);
});

test('the 24-hour window is explained as normal, not as a fault', async () => {
  /* Meta 131047. An owner who reads "undeliverable" assumes something
     is broken; nothing is. */
  const { explainSendFailure } = require('../channels/fiwano');
  const e = explainSendFailure({ error: 'Message undeliverable', errors: [{ code: 131047, title: 'Message undeliverable' }] });
  assert.match(e.what, /too long has passed/i);
  assert.match(e.why, /24 hours/);
  assert.match(e.fix, /Nothing is broken/i);
});

test('the Instagram routing failure names the real cause', async () => {
  /* Meta error 10 on this route means Fiwano is not the Default
     routing app — messages arrive and replies fail, which looks
     exactly like the AI ignoring people. */
  const { explainSendFailure } = require('../channels/fiwano');
  const e = explainSendFailure({ error: 'refused', errors: [{ code: 10, title: 'Permission denied' }] });
  assert.match(e.why, /Default routing app/i);
  assert.match(e.fix, /messaging settings/i);
});

test('an unfamiliar Meta code is passed through, not dressed up', async () => {
  /* Inventing an explanation is how an owner ends up chasing the wrong
     thing. An unknown code says it is unknown. */
  const { explainSendFailure } = require('../channels/fiwano');
  const e = explainSendFailure({ error: 'Something new', errors: [{ code: 987654, title: 'Brand new failure' }] });
  assert.strictEqual(e.code, 987654);
  assert.strictEqual(e.title, 'Brand new failure');
  assert.strictEqual(e.why, null, 'we must not invent a reason');
  assert.match(e.fix, /987654/, 'but the code must be searchable');
});

test('a forged delivery-failure notice is ignored', async () => {
  /* The address is public. Without this, anyone could fill a business's
     log with alarming nonsense. */
  const payload = JSON.stringify({
    event: 'message.failed', channel_id: 'fwc_c_failev', channel_type: 'whatsapp',
    timestamp: new Date().toISOString(),
    data: { message_id: 'forged-1', recipient: '1', status: 'failed', error: 'made up' },
  });
  const ack = await request('/api/channels/fiwano/webhook', {
    method: 'POST', raw: payload, headers: { 'X-Webhook-Signature': 'sha256=deadbeef' },
  });
  assert.strictEqual(ack.status, 200, 'still acknowledged, so nothing is revealed');

  const c = await owner();
  await sleep(1500);
  const ev = await request(`/api/agents/${c.agentId}/integration-events`, { token: c.token });
  assert.ok(!(ev.body.events || []).some(e => /made up/.test(e.detail || '')),
    'an unproven notice must not reach the log');
});
