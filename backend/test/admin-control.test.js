/* =====================================================================
   admin-control.test.js — the admin panel, against a running server
   ---------------------------------------------------------------------
   The rest of the suite tests modules. This one starts the real server
   and calls exactly the paths website/admin-panel.html calls, with the
   methods it uses, because "the admin panel has no errors" is a claim
   about those requests and nothing else. A unit test of the handler
   cannot catch a page asking for a route that was renamed.

   It also proves the one thing the panel exists for: switching an
   agent off has to STOP it on the customer's computer, not just change
   a label here. That is enforced by the signed licence, so the licence
   is what gets asserted.
===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

/* THE FIXTURE BUSINESS PAYS US.
   Every test in this file assumed that without saying so: a new
   account used to have a free trial, so a business created seconds ago
   was covered. There is no trial, so the fixture states it. The plan
   is written into the server's own database file — the pattern this
   suite already uses to age accounts and suspend agents. */
const { payInDatabaseFile } = require('./helpers/paying-business');


const PORT = 4961;
const MOCK = 4962;
const ADMIN_KEY = 'test_admin_key_' + 'k'.repeat(32);
const DB_FILE = path.join(require('os').tmpdir(), `admin-control-${process.pid}.json`);

let child, mock, site, publicUrl;

/* A stand-in carrier, so provisioning a number is a real round trip
   rather than a stub inside the process under test. */
function startMock() {
  mock = http.createServer((req, res) => {
    let b = ''; req.on('data', d => b += d);
    req.on('end', () => {
      const send = (c, o) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (!/^Bearer KEY/.test(req.headers.authorization || '')) return send(401, { errors: [{ detail: 'bad key' }] });
      const u = new URL(req.url, 'http://x'), p = u.pathname;
      if (p === '/v2/balance') return send(200, { data: { balance: '25.00', currency: 'USD' } });
      if (p === '/v2/available_phone_numbers') {
        return send(200, { data: [{ phone_number: '+16285550100', features: [{ name: 'voice' }], region_information: [] }] });
      }
      if (p === '/v2/texml_applications' && req.method === 'GET') return send(200, { data: [] });
      if (p === '/v2/texml_applications') return send(200, { data: { id: 'app_1' } });
      if (p === '/v2/number_orders' && req.method === 'POST') {
        return send(200, { data: { id: 'ord_1', status: 'success', phone_numbers: [{ id: 'pn_1', phone_number: '+16285550100' }] } });
      }
      if (p.startsWith('/v2/number_orders/')) {
        return send(200, { data: { id: 'ord_1', status: 'success', phone_numbers: [{ id: 'pn_1', phone_number: '+16285550100' }] } });
      }
      if (p === '/v2/phone_numbers') return send(200, { data: [] });
      if (p.startsWith('/v2/number_lookup/')) return send(200, { data: { carrier: { name: 'Verizon Wireless', type: 'mobile' } } });
      return send(404, { errors: [{ detail: p }] });
    });
  });
  return new Promise(r => mock.listen(MOCK, '127.0.0.1', r));
}

function request(pathname, { method = 'GET', token, adminKey, runtimeKey, body } = {}) {
  return new Promise((resolve) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({
      host: '127.0.0.1', port: PORT, path: pathname, method,
      headers: {
        'Content-Type': 'application/json',
        ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(adminKey ? { 'X-Admin-Key': adminKey } : {}),
        ...(runtimeKey ? { 'X-Runtime-Key': runtimeKey } : {}),
      },
    }, (res) => {
      let b = ''; res.on('data', d => b += d);
      res.on('end', () => {
        let parsed; try { parsed = JSON.parse(b); } catch { parsed = b.slice(0, 400); }
        resolve({ status: res.statusCode, body: parsed });
      });
    });
    r.on('error', e => resolve({ status: 0, body: { error: e.message } }));
    if (data) r.write(data);
    r.end();
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* The licence comes back signed: a base64 payload plus a signature, so
   the desktop app can verify it was issued by us and was issued for
   that machine. The verdict is inside the payload, not on the envelope
   — reading `body.licensed` off the envelope gets undefined, which
   would read as "not licensed" and make this test pass for the wrong
   reason. */
async function licence(agentId, runtimeKey) {
  const r = await request(`/api/runtime/${agentId}/license`, { runtimeKey });
  assert.strictEqual(r.status, 200, `licence request answered ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
  assert.ok(r.body.payload, 'a licence must carry a signed payload');
  const verdict = JSON.parse(Buffer.from(r.body.payload, 'base64').toString('utf-8'));
  return { envelope: r.body, verdict };
}

before(async () => {
  await startMock();
  site = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"ok":true}'); });
  const sp = await new Promise(r => site.listen(0, '127.0.0.1', () => r(site.address().port)));
  publicUrl = `http://127.0.0.1:${sp}`;

  child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT), DB_FILE, NODE_ENV: 'production',
      JWT_SECRET: 'admincontroltestsecret_'.repeat(2),
      ADMIN_KEY,
      VOICE_PROVIDER: 'telnyx',
      TELNYX_API_BASE: `http://127.0.0.1:${MOCK}`,
      TELNYX_API_KEY: 'KEYtest0123456789',
      TELNYX_PUBLIC_KEY: 'A'.repeat(43) + '=',
      PUBLIC_BACKEND_URL: publicUrl,
      META_APP_ID: '1234567890', META_APP_SECRET: 'secret',
      META_CONFIG_ID: '9876543210', META_WEBHOOK_VERIFY_TOKEN: 'verify',
      WHATSAPP_TOKEN_KEY: 'b'.repeat(64),
      SAFEPAY_API_KEY: 'sec_test_abc', SAFEPAY_SECRET: 'shh', SAFEPAY_ENVIRONMENT: 'sandbox',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.resume();
  child.stderr.resume();

  for (let i = 0; i < 80; i++) {
    const r = await request('/health');
    if (r.status === 200) return;
    await sleep(250);
  }
  throw new Error('the server under test did not start');
});

after(() => {
  if (child) child.kill('SIGKILL');
  if (mock) mock.close();
  if (site) site.close();
  try { fs.unlinkSync(DB_FILE); } catch { /* already gone */ }
});

/* One business with one agent, reused by the tests below. */
async function business(tag, company) {
  const su = await request('/api/auth/signup', {
    method: 'POST',
    body: { name: tag, company, email: `${tag}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}@example.com`, password: 'Str0ngPassw0rd!x' },
  });
  payInDatabaseFile(DB_FILE, su.body.user.id);
  assert.strictEqual(su.status, 201, JSON.stringify(su.body));
  const token = su.body.token;
  const ag = await request('/api/agents', {
    method: 'POST', token,
    body: { name: tag + ' agent', role: 'orders', tone: 'friendly', instructions: 'Take orders.' },
  });
  assert.strictEqual(ag.status, 201, JSON.stringify(ag.body));
  const agent = ag.body.agent || ag.body;
  return { token, userId: su.body.user.id, agentId: agent.id, runtimeKey: agent.runtimeKey };
}

test('every path the admin page requests answers 200', async () => {
  for (const p of [
    '/api/admin/overview',
    '/api/admin/ai/overview',
    '/api/admin/ai-usage',
    '/api/admin/carrier/selfcheck',
    '/api/admin/meta/selfcheck',
  ]) {
    const r = await request(p, { adminKey: ADMIN_KEY });
    assert.strictEqual(r.status, 200, `${p} answered ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
  }
  /* The payments check lives under billing, not admin, but the same
     page calls it with the same key — IN A HEADER.

     This test used to pass the key in the query string, because that is
     what the endpoint accepted. It was asserting the vulnerability:
     OWASP lists sensitive values in a URL as information exposure,
     noting that HTTPS does not help, because the URL itself is written
     into the hosting platform's request log, browser history and
     Referer headers. The query-string route is now closed and this
     check goes through the same hardened gate as the rest of the
     panel — see admin-security-door.test.js. */
  const sp = await request('/api/billing/safepay/selfcheck', { adminKey: ADMIN_KEY });
  assert.strictEqual(sp.status, 200, JSON.stringify(sp.body).slice(0, 200));
});

test('the overview lists every business and says who is paying', async () => {
  const a = await business('maria', "Maria's Pizza Cafe");
  const b = await business('pizza', 'Pizza House');

  const r = await request('/api/admin/overview', { adminKey: ADMIN_KEY });
  assert.strictEqual(r.status, 200);

  const ids = (r.body.agents || []).map(x => x.id);
  assert.ok(ids.includes(a.agentId), "Maria's agent is missing from the panel");
  assert.ok(ids.includes(b.agentId), "Pizza House's agent is missing from the panel");

  /* The panel is the billing view: a row without its owner cannot
     answer "has this business paid for this agent?", which is the
     question it exists to answer. */
  for (const row of r.body.agents) {
    assert.ok('owner' in row, `agent ${row.id} has no owner on its row`);
    assert.ok('approval' in row, `agent ${row.id} has no on/off state on its row`);
  }
  assert.ok(r.body.totals && typeof r.body.totals.accounts === 'number');
});

test('switching an agent off locks it on the customer\'s computer', async () => {
  const a = await business('cafe', 'Corner Cafe');

  /* Licensed to begin with, or the rest proves nothing. */
  const before = await licence(a.agentId, a.runtimeKey);
  assert.strictEqual(before.verdict.licensed, true,
    `a new agent on trial should be licensed, got: ${before.verdict.reason}`);

  const off = await request(`/api/admin/agents/${a.agentId}/suspend`, {
    method: 'POST', adminKey: ADMIN_KEY, body: { reason: 'this month was not paid' },
  });
  assert.strictEqual(off.status, 200, JSON.stringify(off.body));
  assert.strictEqual(off.body.approval, 'suspended');

  /* THE POINT OF THE WHOLE FEATURE.

     An admin switch that changes a label here and leaves the agent
     answering customers on the business's phone is worse than no
     switch at all, because the operator believes it stopped. */
  const after = await licence(a.agentId, a.runtimeKey);
  assert.strictEqual(after.verdict.licensed, false, 'a suspended agent must not be licensed');
  assert.strictEqual(after.verdict.status, 'suspended');
  assert.match(after.verdict.reason || '', /not paid/i,
    'the customer must be told the reason the admin gave');

  /* And back on again, because a switch that only goes one way is a
     support ticket every time someone pays. */
  const on = await request(`/api/admin/agents/${a.agentId}/approve`, {
    method: 'POST', adminKey: ADMIN_KEY, body: { reason: '' },
  });
  assert.strictEqual(on.status, 200);
  const relicensed = await licence(a.agentId, a.runtimeKey);
  assert.strictEqual(relicensed.verdict.licensed, true, 'switching back on must restore the licence');
});

test('suspending the whole account stops its agents too', async () => {
  const a = await business('wifi', 'City WiFi');
  const r = await request(`/api/admin/accounts/${a.userId}/suspend`, {
    method: 'POST', adminKey: ADMIN_KEY, body: { reason: 'chargeback' },
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));

  const lic = await licence(a.agentId, a.runtimeKey);
  assert.strictEqual(lic.verdict.licensed, false, 'an agent under a suspended account must not run');
  assert.match(lic.verdict.reason || '', /chargeback/i);
});

test('an unknown action is refused rather than guessed at', async () => {
  const a = await business('guess', 'Guess Co');
  const r = await request(`/api/admin/agents/${a.agentId}/delete-everything`, {
    method: 'POST', adminKey: ADMIN_KEY, body: {},
  });
  assert.strictEqual(r.status, 400);
});

test('none of the admin panel works without the key', async () => {
  /* Deliberately few attempts: five wrong keys from one address earns a
     fifteen-minute lockout, which is correct, and spending it here
     would hide later failures behind a 429. */
  const noKey = await request('/api/admin/overview');
  assert.strictEqual(noKey.status, 401);

  const write = await request('/api/admin/agents/agt_whatever/suspend', { method: 'POST', body: { reason: 'x' } });
  assert.strictEqual(write.status, 401, 'the on/off switch must not be reachable without the key');

  /* A customer's own login is not an admin credential. This is the
     difference between a private panel and a public one. */
  const a = await business('nosey', 'Nosey Ltd');
  const asCustomer = await request('/api/admin/overview', { token: a.token });
  assert.strictEqual(asCustomer.status, 401, 'a logged-in customer must not reach the admin panel');
});

test('the self-checks name the setting to change rather than failing silently', async () => {
  const meta = await request('/api/admin/meta/selfcheck', { adminKey: ADMIN_KEY });
  assert.strictEqual(meta.status, 200);
  assert.ok(Array.isArray(meta.body.checks) && meta.body.checks.length >= 6);
  for (const c of meta.body.checks) {
    if (!c.ok) assert.ok(c.fix, `the failing check "${c.name}" offers nothing to do about it`);
  }

  /* The check added after a customer hit
     ERR_SSL_VERSION_OR_CIPHER_MISMATCH on Meta's return: the address we
     hand Meta is actually opened, not merely read from a variable. */
  assert.ok(meta.body.reachability, 'the Meta check must report whether the return address answers');
  assert.strictEqual(meta.body.reachability.ok, true, meta.body.reachability.detail);

  const carrier = await request('/api/admin/carrier/selfcheck', { adminKey: ADMIN_KEY });
  assert.strictEqual(carrier.status, 200);
  assert.strictEqual(carrier.body.carrier, 'telnyx');
  const names = carrier.body.checks.map(c => c.name).join(' | ');
  assert.match(names, /reach this server/i, 'the carrier check must confirm calls can reach us');
});

test('a business can buy a number, and clicking twice does not buy two', async () => {
  const a = await business('twice', 'Twice Pizza');

  const first = await request(`/api/phone/connect/${a.agentId}`, {
    method: 'POST', token: a.token, body: { method: 'forwarding', phoneNumber: '+14155551111' },
  });
  assert.strictEqual(first.status, 200, JSON.stringify(first.body).slice(0, 300));
  assert.ok(first.body.aiNumber, 'no number was provisioned');
  assert.strictEqual(first.body.carrierKnown, true, 'the carrier must be identified so the dial code is right');
  assert.match(first.body.instructions.dialCode || '', /^\*72/, 'Verizon wireless forwards with *72');

  const second = await request(`/api/phone/connect/${a.agentId}`, {
    method: 'POST', token: a.token, body: { method: 'forwarding', phoneNumber: '+14155551111' },
  });
  assert.strictEqual(second.status, 200);
  assert.strictEqual(second.body.reused, true, 'a second click must reuse the connection, not buy another number');
  assert.strictEqual(second.body.aiNumber, first.body.aiNumber);

  /* Phone is available because the carrier is configured — not because
     a shared PLATFORM_VOICE_NUMBER happens to be set. */
  const status = await request(`/api/phone/status/${a.agentId}`, { token: a.token });
  assert.strictEqual(status.body.available, true);
});

test('one business cannot touch another business\'s agent', async () => {
  const a = await business('iso-a', 'Isolation A');
  const b = await business('iso-b', 'Isolation B');

  const read = await request(`/api/agents/${a.agentId}`, { token: b.token });
  assert.ok([403, 404].includes(read.status), `B read A's agent (${read.status})`);

  const connect = await request(`/api/phone/connect/${a.agentId}`, {
    method: 'POST', token: b.token, body: { method: 'forwarding', phoneNumber: '+14155559999' },
  });
  assert.ok([403, 404].includes(connect.status), `B connected a phone to A's agent (${connect.status})`);
});
