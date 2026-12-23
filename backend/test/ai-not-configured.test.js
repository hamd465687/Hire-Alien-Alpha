/* =====================================================================
   ai-not-configured.test.js — one missing setting, four complaints
   ---------------------------------------------------------------------
   An owner reported, in the same message:

     - the AI does not read the documents I uploaded
     - it does not answer when I ask as a boss
     - Instagram, WhatsApp, Messenger and the website never reply
     - the phone answers and I hear a robot, not an employee

   Four unrelated-looking faults. All of them are what a deployment
   looks like when the PLATFORM has no OpenAI key — MANAGED_AI_ENABLED
   and MANAGED_AI_KEY — while every screen says the AI is on, because
   the BUSINESS's setting is on.

   Nothing distinguished "this customer is entitled to the AI" from
   "this deployment can actually provide it". The heartbeat told the app
   managedAi:true, the app switched its AI on, and then every call to
   the platform came back 503 in four different places.

   These tests run a server with NO platform AI key and require that it
   is honest about it in every one of those places.
===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');

/* THE FIXTURE BUSINESS PAYS US.
   Every test in this file assumed that without saying so: a new
   account used to have a free trial, so a business created seconds ago
   was covered. There is no trial, so the fixture states it. The plan
   is written into the server's own database file — the pattern this
   suite already uses to age accounts and suspend agents. */
const { payInDatabaseFile } = require('./helpers/paying-business');


const PORT = 4979;
const ADMIN_KEY = 'ai_not_configured_key_' + 'z'.repeat(26);
const DB_FILE = path.join(os.tmpdir(), `ai-off-${process.pid}.json`);

/* A real Ed25519 pair, so the phone webhook can be signed properly. */
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const TELNYX_PUBLIC = publicKey.export({ type: 'spki', format: 'der' }).subarray(12).toString('base64');

let child, telnyxMock;
const bought = [];

function startTelnyx() {
  telnyxMock = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => body += d);
    req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      const p = u.pathname;
      const send = (c, o) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (p === '/v2/balance') return send(200, { data: { balance: '10.00', currency: 'USD' } });
      if (p === '/v2/available_phone_numbers') {
        const taken = new Set(bought);
        const out = [];
        for (let i = 0; out.length < 2 && i < 50; i++) {
          const n = `+1628555${String(1000 + i)}`;
          if (!taken.has(n)) out.push({ phone_number: n, features: [{ name: 'voice' }], region_information: [] });
        }
        return send(200, { data: out });
      }
      if (p === '/v2/texml_applications' && req.method === 'GET') return send(200, { data: [] });
      if (p === '/v2/texml_applications') return send(200, { data: { id: 'app_1', friendly_name: 'Hire Alien', voice_url: 'x' } });
      if (p === '/v2/number_orders' && req.method === 'POST') {
        const b = JSON.parse(body || '{}');
        const n = b.phone_numbers[0].phone_number;
        bought.push(n);
        return send(200, { data: { id: 'ord_1', status: 'success', phone_numbers: [{ id: 'pn_1', phone_number: n }] } });
      }
      if (/^\/v2\/number_orders\//.test(p)) return send(200, { data: { id: 'ord_1', status: 'success', phone_numbers: [{ id: 'pn_1', phone_number: bought[0] }] } });
      if (p === '/v2/phone_numbers') return send(200, { data: [{ id: 'pn_live', phone_number: u.searchParams.get('filter[phone_number]') }] });
      if (/^\/v2\/number_lookup\//.test(p)) return send(200, { data: { carrier: { name: 'Verizon Wireless', type: 'mobile' } } });
      return send(404, { errors: [{ detail: p }] });
    });
  });
  return new Promise(r => telnyxMock.listen(0, '127.0.0.1', () => r(telnyxMock.address().port)));
}

function request(pathname, { method = 'GET', token, runtimeKey, adminKey, body, form, signed } = {}) {
  return new Promise((resolve) => {
    let data = null;
    const headers = {};
    if (form) { data = new URLSearchParams(form).toString(); headers['Content-Type'] = 'application/x-www-form-urlencoded'; }
    else if (body !== undefined) { data = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
    if (data) headers['Content-Length'] = Buffer.byteLength(data);
    if (token) headers.Authorization = 'Bearer ' + token;
    if (runtimeKey) headers['X-Runtime-Key'] = runtimeKey;
    if (adminKey) headers['X-Admin-Key'] = adminKey;
    if (signed && data) {
      const ts = Math.floor(Date.now() / 1000).toString();
      headers['telnyx-timestamp'] = ts;
      headers['telnyx-signature-ed25519'] =
        crypto.sign(null, Buffer.concat([Buffer.from(`${ts}|`), Buffer.from(data)]), privateKey).toString('base64');
    }
    const req = http.request({ host: '127.0.0.1', port: PORT, path: pathname, method, headers }, (res) => {
      let b = ''; res.on('data', d => b += d);
      res.on('end', () => { let p; try { p = JSON.parse(b); } catch { p = b; } resolve({ status: res.statusCode, body: p, text: b }); });
    });
    req.on('error', e => resolve({ status: 0, body: { error: e.message }, text: '' }));
    if (data) req.write(data);
    req.end();
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

before(async () => {
  const telnyxPort = await startTelnyx();
  child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT), DB_FILE, NODE_ENV: 'production',
      JWT_SECRET: 'ainotconfiguredsecret_'.repeat(2),
      ADMIN_KEY,
      /* THE WHOLE POINT: no platform AI. Deliberately unset. */
      MANAGED_AI_ENABLED: '',
      MANAGED_AI_KEY: '',
      VOICE_PROVIDER: 'telnyx',
      TELNYX_API_BASE: `http://127.0.0.1:${telnyxPort}`,
      TELNYX_API_KEY: 'KEYaioff123',
      TELNYX_PUBLIC_KEY: TELNYX_PUBLIC,
      PUBLIC_BACKEND_URL: 'https://www.hirealien.com',
      FREE_TRIAL_DAYS: '15',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.resume(); child.stderr.resume();
  for (let i = 0; i < 80; i++) {
    const r = await request('/health');
    if (r.status === 200) return;
    await sleep(250);
  }
  throw new Error('the server under test did not start');
});

after(() => {
  if (child) child.kill('SIGKILL');
  if (telnyxMock) telnyxMock.close();
  try { fs.unlinkSync(DB_FILE); } catch {}
});

async function business(tag) {
  const su = await request('/api/auth/signup', {
    method: 'POST',
    body: { name: tag, company: tag + ' Pizza', email: `${tag}_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x' },
  });
  payInDatabaseFile(DB_FILE, su.body.user.id);
  assert.strictEqual(su.status, 201, JSON.stringify(su.body));
  const ag = await request('/api/agents', {
    method: 'POST', token: su.body.token,
    body: { name: 'Order Taker', role: 'orders', tone: 'friendly', instructions: 'Take orders.' },
  });
  const agent = ag.body.agent || ag.body;
  return { token: su.body.token, agentId: agent.id, runtimeKey: agent.runtimeKey };
}

test('the app is NOT told the AI is on when the platform cannot serve it', async () => {
  /* THE ROOT OF ALL FOUR COMPLAINTS.

     The business is on its trial, so it is entitled to the AI. The
     platform has no key. Saying managedAi:true here makes the app
     switch its AI on and then fail at every single use. */
  const b = await business('trial');

  const hb = await request(`/api/runtime/${b.agentId}/heartbeat`, {
    method: 'POST', runtimeKey: b.runtimeKey, body: { running: true },
  });
  assert.strictEqual(hb.status, 200);
  assert.strictEqual(hb.body.managedAi, false,
    'claiming the AI is on when the platform has no key is what produced four unrelated-looking failures');

  /* And it must say WHY, so the app can show something true rather
     than inventing an explanation. */
  assert.ok(hb.body.aiUnavailableReason,
    'the app needs a reason it can show the owner');
  assert.match(hb.body.aiUnavailableReason, /not switched on for this platform|contact support/i);
});

test('the AI self-check names the two settings and says what breaks', async () => {
  const r = await request('/api/admin/ai/selfcheck', { adminKey: ADMIN_KEY });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body).slice(0, 200));
  assert.strictEqual(r.body.ready, false);

  const names = (r.body.checks || []).map(c => c.name).join(' | ');
  assert.match(names, /MANAGED_AI_ENABLED/, 'the enable flag must be named');
  assert.match(names, /MANAGED_AI_KEY/, 'the key must be named');

  for (const c of r.body.checks || []) {
    if (!c.ok) assert.ok(c.fix, `the failing check "${c.name}" offers nothing to do about it`);
  }

  /* The list that connects the symptoms to the cause — the thing that
     was missing from every screen. */
  assert.ok(Array.isArray(r.body.whatBreaksWithoutThis) && r.body.whatBreaksWithoutThis.length >= 4,
    'the check should say which complaints this one setting causes');
  const breaks = r.body.whatBreaksWithoutThis.join(' ');
  assert.match(breaks, /document/i);
  assert.match(breaks, /WhatsApp|Messenger|Instagram/i);
  assert.match(breaks, /call/i);
});

test('a phone call says a sentence instead of connecting to silence', async () => {
  /* The caller used to hear the call answer, the stream open, and then
     nothing — indistinguishable from a broken phone. */
  const b = await business('caller');
  await request('/api/managed-ai/enable', { method: 'POST', token: b.token, body: {} });

  const conn = await request(`/api/phone/connect/${b.agentId}`, {
    method: 'POST', token: b.token, body: { method: 'provisioned', country: 'US' },
  });
  assert.strictEqual(conn.status, 200, JSON.stringify(conn.body).slice(0, 200));

  const call = await request('/api/phone/incoming', {
    method: 'POST', signed: true,
    form: { To: conn.body.aiNumber, From: '+923001112233', CallSid: 'call_no_ai_1' },
  });

  assert.strictEqual(call.status, 200, 'the carrier must always get valid TeXML');
  assert.match(call.text, /<Say>/, 'the caller must hear words');
  assert.ok(!/<Stream/i.test(call.text),
    'no audio stream should be offered when there is no AI to put on the other end — '
    + 'that is what left callers listening to silence');
});

test('the managed-AI endpoints refuse honestly rather than half-working', async () => {
  const b = await business('refused');
  await request('/api/managed-ai/enable', { method: 'POST', token: b.token, body: {} });

  /* Conversations. */
  const complete = await request(`/api/managed-ai/complete/${b.agentId}`, {
    method: 'POST', runtimeKey: b.runtimeKey,
    body: { systemPrompt: 'You are a pizza shop.', userMessage: 'How much is a margherita?' },
  });
  assert.strictEqual(complete.status, 503, JSON.stringify(complete.body).slice(0, 200));
  assert.match(JSON.stringify(complete.body), /not switched on/i);

  /* Documents. */
  const embed = await request(`/api/managed-ai/embeddings/${b.agentId}`, {
    method: 'POST', runtimeKey: b.runtimeKey, body: { input: ['Margherita — $11.50'] },
  });
  assert.strictEqual(embed.status, 503,
    'reading documents must fail clearly, not silently fall back to keyword matching alone');
});

test('a business on the own-key plan is not warned about our AI', async () => {
  /* The platform having no key must not alarm the customers who bring
     their own — that is the entire Basic plan.

     Note what this test had to get right: a business on the FREE TRIAL
     is genuinely entitled to our AI, so warning it is correct and the
     first version of this test was simply wrong about that. The real
     own-key case is the Basic plan, so the business is put on it. */
  const b = await business('byo');

  /* The plan lives ON THE USER RECORD as `user.plan` — the first
     attempt wrote an invented top-level table, so the business stayed
     on the trial and the test failed for the wrong reason. */
  const raw = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
  const agent = raw.agents.find(a => a.id === b.agentId);
  const owner = raw.users.find(u => u.id === agent.ownerId);
  owner.plan = {
    id: 'basic',
    status: 'active',
    since: new Date().toISOString(),
    renewedAt: new Date().toISOString(),
    reference: 'test',
  };
  owner.paidSeats = 1;
  fs.writeFileSync(DB_FILE, JSON.stringify(raw));

  const hb = await request(`/api/runtime/${b.agentId}/heartbeat`, {
    method: 'POST', runtimeKey: b.runtimeKey, body: { running: true },
  });
  assert.strictEqual(hb.status, 200);
  assert.strictEqual(hb.body.managedAi, false, 'they were never using ours');
  assert.strictEqual(hb.body.aiUnavailableReason, null,
    'an own-key customer must not be told the platform AI is missing — it is irrelevant to them');
});

test('the self-check is behind the admin key', async () => {
  const r = await request('/api/admin/ai/selfcheck');
  assert.strictEqual(r.status, 401, 'it reports which keys are configured, so it must be protected');
});
