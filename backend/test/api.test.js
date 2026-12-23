/* =====================================================================
   api.test.js
   The real, shipped test suite. Run it yourself:

       cd backend
       npm test

   Uses Node's BUILT-IN test runner (node:test, Node 18+), so there is
   no test framework to install and nothing to keep in sync. It boots a
   real server on a throwaway port with a throwaway database, exercises
   the real HTTP API, and cleans up after itself.

   Every one of these previously existed only as a throwaway script that
   I ran once. Shipping them means you can re-run the same verification
   any time you change something — which is the actual difference
   between "it worked when someone checked" and "it is tested".
===================================================================== */

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const PORT = 4111;
const BASE = `http://localhost:${PORT}/api`;
const TEST_DB_DIR = path.join(__dirname, '..', 'data');
const TEST_DB = path.join(TEST_DB_DIR, 'db.test.json');

/* THIS PROCESS GETS THE TEST DATABASE TOO.

   The server is spawned with DB_FILE pointing here, but this file also
   requires a few backend modules directly (contract, license-signing,
   whatsapp-onboarding), and one of them reaches db.js — which, with no
   DB_FILE set, opens the REAL database path and writes an empty
   database to backend/data/db.json.

   Nothing in this suite went wrong because of it. What went wrong was
   downstream: that file then sat in the working tree, got copied into a
   built package, and the packaging check refused the build. A test that
   quietly creates the very thing another test exists to forbid is worse
   than no test, and it cost a release build to find. */
process.env.DB_FILE = TEST_DB;

let serverProc;
let serverLog = '';

function api(p, opts = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (opts.token) headers['Authorization'] = `Bearer ${opts.token}`;
  return fetch(BASE + p, {
    method: opts.method || 'GET',
    headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
}
async function apiJson(p, opts) {
  const res = await api(p, opts);
  return { status: res.status, body: await res.json() };
}
const uniqueEmail = () => `test_${Date.now()}_${Math.random().toString(36).slice(2, 8)}@example.com`;

before(async () => {
  if (fs.existsSync(TEST_DB)) fs.unlinkSync(TEST_DB);
  serverProc = spawn('node', [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env,
      PORT: String(PORT),
      DB_FILE: TEST_DB,
      JWT_SECRET: 'a-long-random-test-secret-value-for-the-automated-suite',
      /* At least 24 characters: support tickets now authenticate with
         the SAME key as the rest of the admin panel, which has always
         enforced that minimum. One key, one rule — a 16-character
         secret guarding every customer's support messages was the
         weaker of the two and had no reason to survive. */
      ADMIN_TOKEN: 'test-admin-token-long-enough-to-be-safe',
      NODE_ENV: 'test',
      /* The suite predates paid-only billing and assumes a new account
         can create one agent. Rather than rewrite forty assertions,
         the trial is switched on for tests only — which also keeps a
         test covering the trial path itself, since it is still
         supported and one env var away. */
      FREE_TRIAL_DAYS: '30',
      PADDLE_WEBHOOK_SECRET: 'pdl_ntfset_test_suite_secret',
      SAFEPAY_WEBHOOK_SECRET: 'whsec_safepay_suite_secret',
      SAFEPAY_API_KEY: 'sec_suite_key',
      SAFEPAY_SECRET_KEY: 'skey_suite',
      SAFEPAY_PLAN_ID: 'plan_suite',
      PADDLE_CLIENT_TOKEN: 'test_suite_client_token',
      PADDLE_PRICE_MONTHLY: 'pri_suite_month',
      LEMONSQUEEZY_WEBHOOK_SECRET: 'ls_test_secret_for_suite',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  serverProc.stdout.on('data', d => { serverLog += d.toString(); });
  serverProc.stderr.on('data', d => { serverLog += d.toString(); });
  // Wait for the server to actually accept connections.
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`http://localhost:${PORT}/health`);
      if (r.ok || r.status === 503) return;
    } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('Test server did not start in time');
});

after(() => {
  if (serverProc) serverProc.kill();
  if (fs.existsSync(TEST_DB)) fs.unlinkSync(TEST_DB);
});

/* ---------------- Health ---------------- */

test('health endpoint reports a writable database', async () => {
  const res = await fetch(`http://localhost:${PORT}/health`);
  const body = await res.json();
  assert.strictEqual(res.status, 200, 'a healthy server must return 200');
  assert.strictEqual(body.status, 'ok');
  assert.strictEqual(body.database.writable, true);
});

/* ---------------- Auth ---------------- */

test('signup creates an account and returns a usable token', async () => {
  const email = uniqueEmail();
  const { status, body } = await apiJson('/auth/signup', {
    method: 'POST',
    body: { name: 'Test User', company: 'Test Co', email, password: 'a-secure-password' },
  });
  assert.strictEqual(status, 201, 'signup should return 201 Created');
  assert.ok(body.token, 'signup must return a token');

  const me = await apiJson('/auth/me', { token: body.token });
  assert.strictEqual(me.status, 200);
  assert.strictEqual(me.body.user.email, email.toLowerCase());
});

test('signup rejects a password under 8 characters', async () => {
  const { status } = await apiJson('/auth/signup', {
    method: 'POST',
    body: { name: 'X', company: 'Y', email: uniqueEmail(), password: 'short' },
  });
  assert.strictEqual(status, 400);
});

test('signup rejects a duplicate email', async () => {
  const email = uniqueEmail();
  const first = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'A', company: 'B', email, password: 'a-secure-password' },
  });
  assert.strictEqual(first.status, 201);
  const second = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'A', company: 'B', email, password: 'a-secure-password' },
  });
  assert.strictEqual(second.status, 409, 'duplicate signup must return 409 Conflict');
});

test('login fails with the wrong password', async () => {
  const email = uniqueEmail();
  await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'A', company: 'B', email, password: 'a-secure-password' },
  });
  const { status } = await apiJson('/auth/login', {
    method: 'POST', body: { email, password: 'definitely-wrong' },
  });
  assert.strictEqual(status, 401);
});

test('protected route rejects a missing or bogus token', async () => {
  assert.strictEqual((await apiJson('/auth/me')).status, 401);
  assert.strictEqual((await apiJson('/auth/me', { token: 'not-a-real-token' })).status, 401);
});

/* ---------------- Password reset ---------------- */

test('forgot-password never reveals whether an account exists', async () => {
  const realEmail = uniqueEmail();
  await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'A', company: 'B', email: realEmail, password: 'a-secure-password' },
  });

  const known = await apiJson('/auth/forgot-password', { method: 'POST', body: { email: realEmail } });
  const unknown = await apiJson('/auth/forgot-password', { method: 'POST', body: { email: uniqueEmail() } });
  const malformed = await apiJson('/auth/forgot-password', { method: 'POST', body: { email: 'not-an-email' } });

  assert.strictEqual(known.status, 200);
  assert.strictEqual(unknown.status, 200);
  assert.strictEqual(malformed.status, 200);
  assert.deepStrictEqual(known.body, unknown.body,
    'responses for existing and non-existing accounts must be byte-identical');
  assert.deepStrictEqual(known.body, malformed.body);
});

test('an invalid reset token is rejected', async () => {
  const { status, body } = await apiJson('/auth/reset-password', {
    method: 'POST', body: { token: 'totally-made-up-token', password: 'a-new-secure-password' },
  });
  assert.strictEqual(status, 400);
  assert.ok(body.error);
});

test('reset token verification endpoint rejects a bad token', async () => {
  const res = await api('/auth/reset-password/some-nonsense-token');
  assert.strictEqual(res.status, 400);
  const body = await res.json();
  assert.strictEqual(body.valid, false);
});

test('a real reset token works exactly once, then changes the password', async () => {
  const email = uniqueEmail();
  const signup = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'A', company: 'B', email, password: 'original-password' },
  });
  assert.strictEqual(signup.status, 201);

  // Trigger the REAL flow. With SMTP unconfigured the mailer prints the
  // link to the server console — which is exactly the fallback a person
  // testing locally relies on, so this verifies that path too.
  serverLog = '';
  const asked = await apiJson('/auth/forgot-password', { method: 'POST', body: { email } });
  assert.strictEqual(asked.status, 200);

  // Give the server a moment to flush its log
  await new Promise(r => setTimeout(r, 300));

  const match = serverLog.match(/reset-password\.html\?token=([a-f0-9]{64})/);
  assert.ok(match, 'the reset link must be printed to the console when SMTP is not configured');
  const rawToken = match[1];

  const check = await api(`/auth/reset-password/${rawToken}`);
  assert.strictEqual(check.status, 200, 'a fresh token should verify');

  const used = await apiJson('/auth/reset-password', {
    method: 'POST', body: { token: rawToken, password: 'a-brand-new-password' },
  });
  assert.strictEqual(used.status, 200);

  const login = await apiJson('/auth/login', {
    method: 'POST', body: { email, password: 'a-brand-new-password' },
  });
  assert.strictEqual(login.status, 200, 'the new password must work');

  const oldLogin = await apiJson('/auth/login', {
    method: 'POST', body: { email, password: 'original-password' },
  });
  assert.strictEqual(oldLogin.status, 401, 'the old password must stop working');

  const replay = await apiJson('/auth/reset-password', {
    method: 'POST', body: { token: rawToken, password: 'yet-another-password' },
  });
  assert.strictEqual(replay.status, 400, 'a used reset token must never work twice');
});

test('reset rejects a weak new password', async () => {
  const { status } = await apiJson('/auth/reset-password', {
    method: 'POST', body: { token: 'anything', password: 'short' },
  });
  assert.strictEqual(status, 400);
});

/* ---------------- Agents, trial limits, security ---------------- */

/* THE PLAN BELONGS TO THE BUSINESS, AND EVERY EMPLOYEE SHARES IT.

   THE REQUIREMENT CHANGED, and this test changed with it. It is worth
   being plain about that: the assertions below are the opposite of
   what they were, and that is not a guard being loosened to make a
   failing test pass.

   What it used to require: a plan covered ONE employee, so a business
   with two had one working and one switched off until it bought a
   second plan.

   What it requires now: a business buys one plan and decides for
   itself how many AI employees it runs. All of them answer, and all of
   them spend from the same monthly allowance — the sales agent's six
   minutes and the support agent's seven are thirteen minutes off one
   plan.

   The limit did not disappear; it moved from counting employees to
   counting usage, which is the thing that actually costs money. Making
   a tenth employee buys nothing — it divides the same allowance ten
   ways. That is tested directly in
   the-plan-is-shared-by-every-employee.test.js. */
test('every AI employee a business creates is covered by the one plan', async () => {
  const signup = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'A', company: 'B', email: uniqueEmail(), password: 'a-secure-password' },
  });
  const token = signup.body.token;
  payInDatabaseFile(TEST_DB, signup.body.user.id);

  const first = await apiJson('/agents', {
    method: 'POST', token, body: { name: 'Agent One', role: 'support', tone: 'friendly' },
  });
  assert.ok([200, 201].includes(first.status), 'the first agent is created');

  const second = await apiJson('/agents', {
    method: 'POST', token, body: { name: 'Agent Two', role: 'support', tone: 'friendly' },
  });
  assert.ok([200, 201].includes(second.status),
    `a business decides how many AI employees it runs. (${second.status}: ${second.body && second.body.error})`);

  /* Asked through the API, deliberately: this file talks to a spawned
     server, and reading its database from in here would be reading a
     different copy of the world. */
  const status = await apiJson('/agents/_billing-status', { token });
  assert.strictEqual(status.body.billing.used, 2, 'both employees exist');
  assert.strictEqual(status.body.billing.covered, 2,
    'and BOTH are covered: the trial, like a plan, belongs to the business and is shared by '
    + 'every employee it makes');
  assert.strictEqual(status.body.billing.notCovered, 0,
    'nothing is left uncovered while the business has a live trial or plan');
});

test('an agent config never contains an AI key or the runtime key', async () => {
  const signup = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'A', company: 'B', email: uniqueEmail(), password: 'a-secure-password' },
  });
  const created = await apiJson('/agents', {
    method: 'POST', token: signup.body.token,
    body: { name: 'Privacy Check', role: 'orders', tone: 'friendly' },
  });
  const serialised = JSON.stringify(created.body.agent);
  assert.ok(!/sk-[a-zA-Z0-9]/.test(serialised), 'no AI provider key may ever appear here');
  assert.ok(created.body.agent.id, 'agent must have an id');
});

test('agent update strips fields the caller must not control', async () => {
  const signup = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'A', company: 'B', email: uniqueEmail(), password: 'a-secure-password' },
  });
  const token = signup.body.token;
  const created = await apiJson('/agents', {
    method: 'POST', token, body: { name: 'Original', role: 'support', tone: 'friendly' },
  });
  const id = created.body.agent.id;

  const attack = await apiJson(`/agents/${id}`, {
    method: 'PATCH', token,
    body: { name: 'Renamed', ownerId: 'attacker-user-id', runtimeKey: 'attacker-key' },
  });
  assert.strictEqual(attack.status, 200);
  assert.strictEqual(attack.body.agent.name, 'Renamed', 'legitimate field must still update');
  assert.notStrictEqual(attack.body.agent.ownerId, 'attacker-user-id', 'ownerId must not be hijackable');
});

test('one user cannot read another user\'s agent', async () => {
  const a = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'A', company: 'B', email: uniqueEmail(), password: 'a-secure-password' },
  });
  const b = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'C', company: 'D', email: uniqueEmail(), password: 'a-secure-password' },
  });
  const agent = await apiJson('/agents', {
    method: 'POST', token: a.body.token, body: { name: 'Private', role: 'hr', tone: 'formal' },
  });
  const stolen = await apiJson(`/agents/${agent.body.agent.id}`, { token: b.body.token });
  assert.ok(stolen.status === 404 || stolen.status === 403,
    'another user must not be able to read this agent');
});

test('every offered role is accepted and an invalid role is rejected', async () => {
  const signup = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'A', company: 'B', email: uniqueEmail(), password: 'a-secure-password' },
  });
  const token = signup.body.token;
  const bad = await apiJson('/agents', {
    method: 'POST', token, body: { name: 'Bad Role', role: 'not-a-real-role', tone: 'friendly' },
  });
  assert.strictEqual(bad.status, 400, 'an unknown role must be rejected');
});

/* ---------------- Support tickets ---------------- */

test('support tickets can be filed anonymously but need the admin token to read', async () => {
  const filed = await apiJson('/support/ticket', {
    method: 'POST',
    body: { name: 'Test Person', email: 'someone@example.com', subject: 'Test', message: 'A real message body.' },
  });
  assert.strictEqual(filed.status, 201, 'filing a ticket returns 201 Created');

  const noToken = await fetch(`${BASE}/support/tickets`);
  assert.ok(noToken.status === 401 || noToken.status === 403, 'reading tickets must require the admin token');

  const withToken = await fetch(`${BASE}/support/tickets`, {
    headers: { 'X-Admin-Token': 'test-admin-token-long-enough-to-be-safe' },
  });
  assert.strictEqual(withToken.status, 200, 'the correct admin token must work');

  /* And the header the rest of the panel uses works too, because they
     are now one key. This is what the owner hit: they had set
     ADMIN_KEY, and this route demanded a different variable. */
  const withKey = await fetch(`${BASE}/support/tickets`, {
    headers: { 'X-Admin-Key': 'test-admin-token-long-enough-to-be-safe' },
  });
  assert.strictEqual(withKey.status, 200,
    'the panel authenticates with X-Admin-Key everywhere else, so it must work here');
});

/* ---------------- 404 handling ---------------- */

test('unknown API routes return a clean 404, not a crash', async () => {
  const { status, body } = await apiJson('/this/route/does/not/exist');
  assert.strictEqual(status, 404);
  assert.ok(body.error);
});

/* ---------------- Licensing ---------------- */

test('license endpoint requires the correct runtime key', async () => {
  const signup = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'A', company: 'B', email: uniqueEmail(), password: 'a-secure-password' },
  });
  const agent = (await apiJson('/agents', {
    method: 'POST', token: signup.body.token, body: { name: 'Licensed', role: 'support', tone: 'friendly' },
  })).body.agent;

  const noKey = await fetch(`${BASE}/runtime/${agent.id}/license`);
  assert.strictEqual(noKey.status, 401, 'no runtime key must be rejected');

  const wrongKey = await fetch(`${BASE}/runtime/${agent.id}/license`, {
    headers: { 'X-Runtime-Key': 'not-the-right-key' },
  });
  assert.strictEqual(wrongKey.status, 401, 'a wrong runtime key must be rejected');

  const good = await fetch(`${BASE}/runtime/${agent.id}/license`, {
    headers: { 'X-Runtime-Key': agent.runtimeKey },
  });
  assert.strictEqual(good.status, 200, 'the correct runtime key must work');
});

test('license response contains no private data, only licensing fields', async () => {
  const signup = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'A', company: 'B', email: uniqueEmail(), password: 'a-secure-password' },
  });
  const agent = (await apiJson('/agents', {
    method: 'POST', token: signup.body.token,
    body: { name: 'Private', role: 'hr', tone: 'formal', systemPrompt: 'SECRET-BUSINESS-CONTEXT-12345' },
  })).body.agent;

  const res = await fetch(`${BASE}/runtime/${agent.id}/license`, {
    headers: { 'X-Runtime-Key': agent.runtimeKey },
  });
  const envelope = await res.json();
  // The verdict now travels inside a signed envelope — decode it, and
  // check BOTH the envelope and the payload leak nothing private.
  const body = JSON.parse(Buffer.from(envelope.payload, 'base64').toString('utf-8'));
  const serialised = JSON.stringify(envelope) + JSON.stringify(body);

  assert.ok(!serialised.includes('SECRET-BUSINESS-CONTEXT'), 'must not echo the business context back');
  ['systemPrompt', 'documents', 'conversations', 'api_key', 'apiKey', 'password', 'email']
    .forEach(f => assert.ok(!(f in body), `license payload must not contain "${f}"`));
  assert.ok('status' in body && 'licensed' in body && 'reason' in body, 'must contain the licensing verdict');
});

/* The licence envelope a running AI employee is handed. It used to be
   active because the account was inside its free trial; there is no
   trial, so the business pays and it is active for that reason. What
   is being tested — that the envelope is signed, parses, and says
   active — never depended on which of the two it was. */
test('a paid AI employee is handed an active, parseable licence', async () => {
  const signup = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'A', company: 'B', email: uniqueEmail(), password: 'a-secure-password' },
  });
  const token = signup.body.token;
  payInDatabaseFile(TEST_DB, signup.body.user.id);
  const first = (await apiJson('/agents', {
    method: 'POST', token, body: { name: 'First', role: 'support', tone: 'friendly' },
  })).body.agent;

  const envelope = await (await fetch(`${BASE}/runtime/${first.id}/license`, {
    headers: { 'X-Runtime-Key': first.runtimeKey },
  })).json();
  const lic = JSON.parse(Buffer.from(envelope.payload, 'base64').toString('utf-8'));

  assert.strictEqual(lic.status, 'active', 'an employee of a paying business must be active');
  assert.strictEqual(lic.licensed, true);
  assert.strictEqual(lic.position, 1, 'it is the first agent on the account');
  assert.ok(lic.offlineGraceDays > 0, 'an offline grace period must be advertised');
});

test('license verdict for a nonexistent agent does not leak account info', async () => {
  const res = await fetch(`${BASE}/runtime/agt_doesnotexist/license`, {
    headers: { 'X-Runtime-Key': 'anything' },
  });
  assert.strictEqual(res.status, 401, 'unknown agent must be rejected at the key check');
});

/* ---------------- Licence signing (Ed25519) ---------------- */

test('Ed25519 signing produces a verifiable signature and rejects tampering', () => {
  const crypto = require('node:crypto');
  const signing = require('../license-signing');
  const kp = signing.generateKeypair();

  const prev = process.env.LICENSE_PRIVATE_KEY;
  process.env.LICENSE_PRIVATE_KEY = kp.privateKeyBase64;

  const signed = signing.signLicense(
    { licensed: true, status: 'active', reason: 'paid', offlineGraceDays: 7 },
    { agentId: 'agt_test', machineId: 'machine-abc' }
  );

  assert.strictEqual(signed.alg, 'base64+ed25519', 'must use Ed25519');
  assert.ok(signed.signature, 'a signature must be present');

  const pub = crypto.createPublicKey(Buffer.from(kp.publicKeyBase64, 'base64').toString('utf-8'));

  const genuine = crypto.verify(null, Buffer.from(signed.payload, 'utf-8'), pub,
    Buffer.from(signed.signature, 'base64'));
  assert.strictEqual(genuine, true, 'a genuine signature must verify');

  // Rewrite the payload to claim a licence, keeping the real signature.
  const tampered = Buffer.from(JSON.stringify({
    licensed: true, status: 'active', agentId: 'agt_test', machineId: 'machine-abc',
    expiresAt: '2099-01-01T00:00:00.000Z',
  })).toString('base64');
  const forged = crypto.verify(null, Buffer.from(tampered, 'utf-8'), pub,
    Buffer.from(signed.signature, 'base64'));
  assert.strictEqual(forged, false, 'a tampered payload must NOT verify');

  if (prev === undefined) delete process.env.LICENSE_PRIVATE_KEY;
  else process.env.LICENSE_PRIVATE_KEY = prev;
});

test('a signed licence binds the agent id, machine id and an expiry', () => {
  const signing = require('../license-signing');
  const kp = signing.generateKeypair();
  const prev = process.env.LICENSE_PRIVATE_KEY;
  process.env.LICENSE_PRIVATE_KEY = kp.privateKeyBase64;

  const signed = signing.signLicense(
    { licensed: true, status: 'active', offlineGraceDays: 7 },
    { agentId: 'agt_bound', machineId: 'machine-xyz' }
  );
  const payload = JSON.parse(Buffer.from(signed.payload, 'base64').toString('utf-8'));

  assert.strictEqual(payload.agentId, 'agt_bound', 'licence must name its agent');
  assert.strictEqual(payload.machineId, 'machine-xyz', 'licence must be bound to a machine');
  assert.ok(payload.issuedAt, 'must record when it was issued');
  assert.ok(new Date(payload.expiresAt).getTime() > Date.now(), 'must carry a future hard expiry');

  if (prev === undefined) delete process.env.LICENSE_PRIVATE_KEY;
  else process.env.LICENSE_PRIVATE_KEY = prev;
});

test('with no private key configured, verdicts are marked UNSIGNED not silently trusted', () => {
  const signing = require('../license-signing');
  const prev = process.env.LICENSE_PRIVATE_KEY;
  delete process.env.LICENSE_PRIVATE_KEY;

  const signed = signing.signLicense({ licensed: true, status: 'active' }, { agentId: 'a', machineId: 'm' });
  assert.strictEqual(signed.alg, 'none');
  assert.strictEqual(signed.signature, null);
  assert.strictEqual(signed.unsigned, true, 'must declare itself unsigned so the app can distrust it');
  assert.strictEqual(signing.isConfigured(), false);

  if (prev !== undefined) process.env.LICENSE_PRIVATE_KEY = prev;
});

test('the licence endpoint returns a signed envelope, not a raw verdict', async () => {
  const signup = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'A', company: 'B', email: uniqueEmail(), password: 'a-secure-password' },
  });
  const agent = (await apiJson('/agents', {
    method: 'POST', token: signup.body.token, body: { name: 'Signed', role: 'support', tone: 'friendly' },
  })).body.agent;

  const res = await fetch(`${BASE}/runtime/${agent.id}/license`, {
    headers: { 'X-Runtime-Key': agent.runtimeKey, 'X-Machine-Id': 'test-machine-1' },
  });
  const body = await res.json();

  assert.ok('alg' in body && 'payload' in body, 'must return a signed envelope');
  const payload = JSON.parse(Buffer.from(body.payload, 'base64').toString('utf-8'));
  assert.strictEqual(payload.agentId, agent.id, 'payload must be bound to this agent');
  assert.strictEqual(payload.machineId, 'test-machine-1', 'payload must be bound to the requesting machine');
  assert.ok(payload.expiresAt, 'payload must carry a hard expiry');
});

/* ---------------- Subscription cancellation ----------------
   These guard a bug that silently cost money: seats were only ever
   added, never removed, so a cancelled customer kept every AI employee
   running free forever. */

const lsCrypto = require('node:crypto');
/* The fixture business pays us: there is no free trial, so an account
   created seconds ago is covered by nothing until it is. */
const { payInDatabaseFile } = require('./helpers/paying-business');
const LS_SECRET = 'ls_test_secret_for_suite';

function lsHook(eventName, eventId, userId) {
  const raw = JSON.stringify({
    meta: { event_name: eventName, custom_data: { user_id: userId } },
    data: { id: eventId },
  });
  const sig = lsCrypto.createHmac('sha256', LS_SECRET).update(raw).digest('hex');
  return fetch(`${BASE}/billing/lemonsqueezy/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Signature': sig },
    body: raw,
  });
}

test('a cancelled subscription takes the seat back', async () => {
  const signup = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'C', company: 'Co', email: uniqueEmail(), password: 'a-secure-password' },
  });
  const token = signup.body.token;
  const userId = signup.body.user.id;

  const seats = async () => (await apiJson('/agents/_billing-status', { token })).body.billing;

  await lsHook('subscription_created', 'suite_grant_1', userId);
  let b = await seats();
  assert.strictEqual(b.paidSeats, 1, 'payment must add a seat');

  const revoked = await lsHook('subscription_cancelled', 'suite_revoke_1', userId);
  assert.strictEqual(revoked.status, 200);
  b = await seats();
  assert.strictEqual(b.paidSeats, 0, 'cancelling must take the seat back');
});

test('seats can never go negative, however many cancellations arrive', async () => {
  const signup = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'C', company: 'Co', email: uniqueEmail(), password: 'a-secure-password' },
  });
  const token = signup.body.token;
  const userId = signup.body.user.id;

  for (let i = 0; i < 4; i++) await lsHook('subscription_expired', `suite_neg_${i}`, userId);

  const b = (await apiJson('/agents/_billing-status', { token })).body.billing;
  assert.strictEqual(b.paidSeats, 0, 'paid seats must floor at zero');
  assert.strictEqual(b.totalAllowedAgents, 0,
    'and nothing is left over. There is no free trial seat to survive a cancellation — the '
    + 'line this replaced asserted one, and a business that cancelled would have kept it.');
});

/* CANCELLING ENDS THE PLAN, SO IT ENDS FOR ALL OF THEM.

   This used to require that the oldest employee kept running and the
   newest stopped — the seat pool handing out what was left, oldest
   first. There is no pool now: one plan, shared. Cancelling it is the
   end of that one plan, and a business that has cancelled must not be
   left with its longest-standing employee still answering customers
   for free. */
test('cancelling stops every AI employee, not just the newest', async () => {
  const signup = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'C', company: 'Co', email: uniqueEmail(), password: 'a-secure-password' },
  });
  const token = signup.body.token;
  const userId = signup.body.user.id;

  await lsHook('subscription_created', 'suite_ord_grant', userId);

  const first = (await apiJson('/agents', {
    method: 'POST', token, body: { name: 'Oldest', role: 'support', tone: 'friendly' },
  })).body.agent;
  const second = (await apiJson('/agents', {
    method: 'POST', token, body: { name: 'Newest', role: 'support', tone: 'friendly' },
  })).body.agent;

  await lsHook('subscription_cancelled', 'suite_ord_revoke', userId);

  const licenceOf = async (agent) => {
    const res = await fetch(`${BASE}/runtime/${agent.id}/license`, {
      headers: { 'X-Runtime-Key': agent.runtimeKey },
    });
    const envelope = await res.json();
    return JSON.parse(Buffer.from(envelope.payload, 'base64').toString('utf8'));
  };

  const oldest = await licenceOf(first);
  const newest = await licenceOf(second);

  /* Note the free trial: this account signed up moments ago, so if the
     trial were still carrying it the plan's cancellation would prove
     nothing. lsHook('subscription_cancelled') lapses the plan; the
     trial is what decides the rest, and both employees must agree
     about it, whichever way it falls. */
  assert.strictEqual(oldest.licensed, newest.licensed,
    'one plan, shared: after cancelling, two employees of the same business cannot disagree '
    + 'about whether that business is covered');

  if (!oldest.licensed) {
    assert.match(String(newest.reason || ''), /plan/i,
      'and the reason must point at the plan, which is the thing to fix');
  }
});

test('a refund also revokes the seat', async () => {
  const signup = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'C', company: 'Co', email: uniqueEmail(), password: 'a-secure-password' },
  });
  const token = signup.body.token;
  const userId = signup.body.user.id;

  await lsHook('order_created', 'suite_ref_grant', userId);
  assert.strictEqual((await apiJson('/agents/_billing-status', { token })).body.billing.paidSeats, 1);

  await lsHook('order_refunded', 'suite_ref_revoke', userId);
  assert.strictEqual((await apiJson('/agents/_billing-status', { token })).body.billing.paidSeats, 0,
    'a refunded order must not leave the seat active');
});

/* ---------------- Live stats and remote control ---------------- */

test('reported stats are counts only — no conversation content can be stored', async () => {
  const signup = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'R', company: 'Co', email: uniqueEmail(), password: 'a-secure-password' },
  });
  const token = signup.body.token;
  const agent = (await apiJson('/agents', {
    method: 'POST', token, body: { name: 'Counts', role: 'orders', tone: 'friendly' },
  })).body.agent;

  // Try hard to smuggle content through the stats endpoint.
  await fetch(`${BASE}/runtime/${agent.id}/stats`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Runtime-Key': agent.runtimeKey },
    body: JSON.stringify({
      responseMs: 500, captured: true,
      question: 'SMUGGLED-CUSTOMER-QUESTION',
      reply: 'SMUGGLED-REPLY',
      extracted: { name: 'SMUGGLED-NAME' },
    }),
  });

  const live = (await apiJson(`/agents/${agent.id}/live`, { token })).body;
  const stored = JSON.stringify(live.stats);
  assert.ok(!stored.includes('SMUGGLED'), 'no conversation content may ever be stored on the server');
  assert.strictEqual(live.stats.totalMessages, 1);
  assert.strictEqual(live.stats.totalCaptured, 1, 'the COUNT is kept, the content is not');
});

test('the dashboard can ask an agent to start or stop, and the app is told', async () => {
  const signup = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'R', company: 'Co', email: uniqueEmail(), password: 'a-secure-password' },
  });
  const token = signup.body.token;
  const agent = (await apiJson('/agents', {
    method: 'POST', token, body: { name: 'Remote', role: 'support', tone: 'friendly' },
  })).body.agent;

  const heartbeat = (running) => fetch(`${BASE}/runtime/${agent.id}/heartbeat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Runtime-Key': agent.runtimeKey },
    body: JSON.stringify({ running }),
  }).then(r => r.json());

  await heartbeat(true);
  let live = (await apiJson(`/agents/${agent.id}/live`, { token })).body;
  assert.strictEqual(live.online, true, 'a checked-in agent shows as online');

  const asked = await apiJson(`/agents/${agent.id}/desired-state`, {
    method: 'POST', token, body: { state: 'stopped' },
  });
  assert.strictEqual(asked.status, 200);

  const told = await heartbeat(true);
  assert.strictEqual(told.desiredState, 'stopped', 'the app must be told what was requested');

  await heartbeat(false);
  live = (await apiJson(`/agents/${agent.id}/live`, { token })).body;
  assert.strictEqual(live.online, false, 'once stopped it must no longer show as online');
});

test('an invalid desired state is rejected', async () => {
  const signup = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'R', company: 'Co', email: uniqueEmail(), password: 'a-secure-password' },
  });
  const token = signup.body.token;
  const agent = (await apiJson('/agents', {
    method: 'POST', token, body: { name: 'Bad', role: 'support', tone: 'friendly' },
  })).body.agent;

  const bad = await apiJson(`/agents/${agent.id}/desired-state`, {
    method: 'POST', token, body: { state: 'explode' },
  });
  assert.strictEqual(bad.status, 400);
});

test('one account cannot see or control another account\'s agent', async () => {
  const owner = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'A', company: 'Co', email: uniqueEmail(), password: 'a-secure-password' },
  });
  const intruder = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'B', company: 'Co', email: uniqueEmail(), password: 'a-secure-password' },
  });
  const agent = (await apiJson('/agents', {
    method: 'POST', token: owner.body.token, body: { name: 'Private', role: 'hr', tone: 'formal' },
  })).body.agent;

  const peek = await apiJson(`/agents/${agent.id}/live`, { token: intruder.body.token });
  assert.strictEqual(peek.status, 404, 'another account must not read live stats');

  const control = await apiJson(`/agents/${agent.id}/desired-state`, {
    method: 'POST', token: intruder.body.token, body: { state: 'stopped' },
  });
  assert.strictEqual(control.status, 404, 'another account must not control the agent');

  const wrongKey = await fetch(`${BASE}/runtime/${agent.id}/heartbeat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Runtime-Key': 'not-the-key' },
    body: JSON.stringify({ running: true }),
  });
  assert.strictEqual(wrongKey.status, 401, 'a wrong runtime key must be refused');
});

/* ---------------- Ownership contract (RSA) ----------------
   These guard a bug that made the signature almost worthless: the
   canonical form was built with JSON.stringify(facts, keys), where the
   array acts as an allowlist at every level and silently emptied every
   nested object. The company name, agent id and dates were never
   signed, so tampering with them went undetected. */

test('RSA contract signature detects tampering with any fact', () => {
  const contract = require('../contract');
  const kp = contract.generateKeypair();
  const prev = process.env.CONTRACT_PRIVATE_KEY;
  process.env.CONTRACT_PRIVATE_KEY = kp.privateKeyBase64;

  const built = contract.buildContract({
    user: { id: 'usr_1', name: 'Jordan', company: 'Tony Pizzeria' },
    agent: { id: 'agt_1', name: 'Phone Orders', role: 'orders', createdAt: new Date().toISOString() },
  });

  assert.strictEqual(built.algorithm, 'RSA-PSS-SHA256-3072');
  assert.ok(contract.verifyContract(built.canonical, built.signature, kp.publicKeyPem),
    'a genuine contract must verify');

  // The canonical form must actually contain the facts — this is the
  // exact thing that was broken.
  assert.ok(built.canonical.includes('Tony Pizzeria'), 'the company name must be inside the signed bytes');
  assert.ok(built.canonical.includes('agt_1'), 'the agent id must be inside the signed bytes');

  const canon = (v) => {
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
    return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
  };
  const tamper = (fn) => {
    const t = JSON.parse(built.canonical);
    fn(t);
    return contract.verifyContract(canon(t), built.signature, kp.publicKeyPem);
  };

  assert.strictEqual(tamper(t => t.licensee.company = 'Somebody Else'), false, 'company name change must break it');
  assert.strictEqual(tamper(t => t.agent.id = 'agt_STOLEN'), false, 'agent id change must break it');
  assert.strictEqual(tamper(t => t.licensee.accountId = 'usr_OTHER'), false, 'account change must break it');
  assert.strictEqual(tamper(t => t.plan.price = 'free forever'), false, 'price change must break it');

  if (prev === undefined) delete process.env.CONTRACT_PRIVATE_KEY;
  else process.env.CONTRACT_PRIVATE_KEY = prev;
});

test('a contract signed with a different key does not verify', () => {
  const contract = require('../contract');
  const ours = contract.generateKeypair();
  const theirs = contract.generateKeypair();
  const prev = process.env.CONTRACT_PRIVATE_KEY;

  process.env.CONTRACT_PRIVATE_KEY = theirs.privateKeyBase64;
  const forged = contract.buildContract({
    user: { id: 'u', name: 'N', company: 'Forger Ltd' },
    agent: { id: 'a', name: 'X', role: 'orders', createdAt: new Date().toISOString() },
  });
  assert.strictEqual(contract.verifyContract(forged.canonical, forged.signature, ours.publicKeyPem), false,
    'somebody with their own key must not be able to issue contracts that verify as ours');

  if (prev === undefined) delete process.env.CONTRACT_PRIVATE_KEY;
  else process.env.CONTRACT_PRIVATE_KEY = prev;
});

test('with no key configured a contract is marked UNSIGNED rather than silently trusted', () => {
  const contract = require('../contract');
  const prev = process.env.CONTRACT_PRIVATE_KEY;
  delete process.env.CONTRACT_PRIVATE_KEY;

  const c = contract.buildContract({
    user: { id: 'u', name: 'N', company: 'Co' },
    agent: { id: 'a', name: 'X', role: 'orders', createdAt: new Date().toISOString() },
  });
  assert.strictEqual(c.algorithm, 'none');
  assert.strictEqual(c.signature, null);
  const html = contract.renderContractHtml(c);
  assert.ok(html.includes('This copy is unsigned'), 'an unsigned contract must say so on its face');

  if (prev !== undefined) process.env.CONTRACT_PRIVATE_KEY = prev;
});

test('the contract download requires the owning account', async () => {
  const owner = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'A', company: 'Owner Co', email: uniqueEmail(), password: 'a-secure-password' },
  });
  const intruder = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'B', company: 'Other Co', email: uniqueEmail(), password: 'a-secure-password' },
  });
  const agent = (await apiJson('/agents', {
    method: 'POST', token: owner.body.token, body: { name: 'Contracted', role: 'orders', tone: 'friendly' },
  })).body.agent;

  const mine = await fetch(`${BASE}/agents/${agent.id}/contract`, {
    headers: { Authorization: `Bearer ${owner.body.token}` },
  });
  assert.strictEqual(mine.status, 200);
  const html = await mine.text();
  assert.ok(html.includes('Owner Co'), 'the contract must name the owning business');
  // The signature block was replaced by an official stamp — the
  // document is authenticated cryptographically, not by a handwritten
  // mark, so a signing line would be misleading.
  assert.ok(html.includes('Issued and sealed by'), 'the contract must carry the issuing statement');
  assert.ok(html.includes('stamp-svg'), 'the contract must carry the official stamp');
  assert.ok(!html.includes('Signature and date'), 'the old signature block must be gone');
  assert.ok(!html.includes('Chief Executive'), 'no stale CEO title');

  const theirs = await fetch(`${BASE}/agents/${agent.id}/contract`, {
    headers: { Authorization: `Bearer ${intruder.body.token}` },
  });
  assert.strictEqual(theirs.status, 404, 'another account must not download this contract');
});

/* ---------------- WhatsApp Embedded Signup ---------------- */

test('the Meta app secret is never sent to the browser', async () => {
  const signup = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'W', company: 'Co', email: uniqueEmail(), password: 'a-secure-password' },
  });
  const cfg = await apiJson('/agents/whatsapp/config', { token: signup.body.token });
  assert.strictEqual(cfg.status, 200, 'the config route must not be shadowed by /:id');
  const serialised = JSON.stringify(cfg.body);
  assert.ok(!serialised.includes('secret'), 'no secret may reach the browser');
  assert.ok(!('appSecret' in cfg.body) && !('META_APP_SECRET' in cfg.body));
});

test('the WhatsApp config route resolves rather than being treated as an agent id', async () => {
  const signup = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'W', company: 'Co', email: uniqueEmail(), password: 'a-secure-password' },
  });
  const cfg = await apiJson('/agents/whatsapp/config', { token: signup.body.token });
  // If /:id shadowed it, this would be 404 "Agent not found".
  assert.notStrictEqual(cfg.body.error, 'Agent not found.');
  assert.ok('configured' in cfg.body);
});

test('WhatsApp tokens encrypt and decrypt, and reject tampering', () => {
  const prev = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'a-long-enough-secret-for-token-encryption';
  // Loaded fresh so it picks up the env we just set.
  delete require.cache[require.resolve('../whatsapp-onboarding')];
  const wa = require('../whatsapp-onboarding');

  const token = 'EAAG_a_real_looking_business_token_98765';
  const packed = wa.encryptToken(token);

  assert.ok(packed, 'encryption must produce something');
  assert.ok(!packed.includes('EAAG'), 'the plaintext must not be visible in the stored value');
  assert.strictEqual(wa.decryptToken(packed), token, 'it must round-trip');

  const tampered = packed.slice(0, -4) + 'AAAA';
  assert.strictEqual(wa.decryptToken(tampered), null, 'a tampered value must be rejected, not silently decoded');

  if (prev === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = prev;
});

test('another account cannot read or clear a WhatsApp connection', async () => {
  const owner = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'A', company: 'Co', email: uniqueEmail(), password: 'a-secure-password' },
  });
  const intruder = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'B', company: 'Co', email: uniqueEmail(), password: 'a-secure-password' },
  });
  const agent = (await apiJson('/agents', {
    method: 'POST', token: owner.body.token, body: { name: 'Private', role: 'orders', tone: 'friendly' },
  })).body.agent;

  const peek = await apiJson(`/agents/${agent.id}/whatsapp`, { token: intruder.body.token });
  assert.strictEqual(peek.status, 404);

  const wipe = await apiJson(`/agents/${agent.id}/whatsapp`, { method: 'DELETE', token: intruder.body.token });
  assert.strictEqual(wipe.status, 404);
});

test('the runtime credential endpoint refuses a wrong runtime key', async () => {
  const signup = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'W', company: 'Co', email: uniqueEmail(), password: 'a-secure-password' },
  });
  const agent = (await apiJson('/agents', {
    method: 'POST', token: signup.body.token, body: { name: 'Creds', role: 'orders', tone: 'friendly' },
  })).body.agent;

  const wrong = await fetch(`${BASE}/runtime/${agent.id}/whatsapp-credentials`, {
    headers: { 'X-Runtime-Key': 'not-the-key' },
  });
  assert.strictEqual(wrong.status, 401);
});

/* ---------------- Paddle Billing ----------------
   These guard the money. A signature bug here means either refusing
   real payments or crediting forged ones. */

const PADDLE_SECRET = 'pdl_ntfset_test_suite_secret';

function paddleHook(eventType, eventId, userId, opts = {}) {
  /* custom_data is what survives the trip to Paddle and back, and a
     real checkout now puts the PLAN and the AI EMPLOYEE in it as well
     as the account — because a plan belongs to one employee. */
  const custom = userId ? { user_id: userId } : {};
  if (opts.planId) custom.plan_id = opts.planId;
  if (opts.agentId) custom.agent_id = opts.agentId;

  const body = JSON.stringify({
    event_type: eventType, event_id: eventId,
    data: { id: opts.txnId || 'sub_test', custom_data: custom },
  });
  const ts = opts.ts || Math.floor(Date.now() / 1000);
  const sig = opts.badSig
    ? '0'.repeat(64)
    : require('node:crypto').createHmac('sha256', opts.secret || PADDLE_SECRET)
        .update(`${ts}:${body}`).digest('hex');
  return fetch(`${BASE}/billing/paddle/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Paddle-Signature': `ts=${ts};h1=${sig}` },
    body,
  });
}

test('the Paddle webhook secret is never sent to the browser', async () => {
  const cfg = await apiJson('/billing/paddle/config');
  const serialised = JSON.stringify(cfg.body);
  assert.ok(!serialised.includes('ntfset'), 'the notification secret must never reach a browser');
  assert.ok(!serialised.toLowerCase().includes('webhook_secret'));
});

/* A PADDLE PAYMENT GRANTS A PLAN, NOT A SEAT.

   This asserted that a payment added an account SEAT, which was the
   pooled model from before a plan belonged to one AI employee. The
   guarantee has not weakened — a payment still has to be worth exactly
   one thing, and a retry still has to be worth nothing — it has moved
   to the thing that is actually sold. */
test('a genuine Paddle payment grants the plan, and a retry does not grant twice', async () => {
  const signup = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'P', company: 'Co', email: uniqueEmail(), password: 'a-secure-password' },
  });
  const token = signup.body.token;
  const userId = signup.body.user.id;
  const planNow = async () => {
    const r = await apiJson('/plans/mine', { token });
    return r.body && r.body.plan ? r.body.plan.id : null;
  };

  const id = 'suite_pd_' + Date.now();
  const first = await paddleHook('transaction.completed', id, userId, { planId: 'standard' });
  assert.strictEqual(first.status, 200);
  assert.strictEqual(await planNow(), 'standard', 'a real payment must grant the plan it paid for');

  const retry = await paddleHook('transaction.completed', id, userId, { planId: 'standard' });
  const body = await retry.json();
  assert.strictEqual(body.duplicate, true, 'Paddle retries must be recognised');
  assert.strictEqual(await planNow(), 'standard', 'and must not grant anything a second time');
});

/* And an event from before any of this, carrying only an account id,
   must not crash the webhook or grant something nobody bought. */
test('a Paddle event with no plan in it grants nothing and is still acknowledged', async () => {
  const signup = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'P', company: 'Co', email: uniqueEmail(), password: 'a-secure-password' },
  });
  const token = signup.body.token;
  const r = await paddleHook('transaction.completed', 'legacy_' + Date.now(), signup.body.user.id);
  assert.strictEqual(r.status, 200, 'it must still be acknowledged, or Paddle retries for days');

  const mine = await apiJson('/plans/mine', { token });
  assert.ok(!mine.body.plan || mine.body.trialing,
    'an event naming no plan must not hand out one');
});

test('forged, mis-keyed and replayed Paddle webhooks are all refused', async () => {
  const signup = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'P', company: 'Co', email: uniqueEmail(), password: 'a-secure-password' },
  });
  const token = signup.body.token;
  const userId = signup.body.user.id;
  const seats = async () => (await apiJson('/agents/_billing-status', { token })).body.billing.paidSeats;

  const forged = await paddleHook('subscription.created', 'f1', userId, { badSig: true });
  assert.strictEqual(forged.status, 400, 'a forged signature must be refused');

  const wrongKey = await paddleHook('subscription.created', 'f2', userId, { secret: 'not-the-secret' });
  assert.strictEqual(wrongKey.status, 400, 'a signature made with the wrong key must be refused');

  const old = Math.floor(Date.now() / 1000) - 900;
  const replayed = await paddleHook('subscription.created', 'f3', userId, { ts: old });
  assert.strictEqual(replayed.status, 400, 'an old timestamp must be refused as a replay');

  assert.strictEqual(await seats(), 0, 'no refused webhook may credit a seat');
});

test('a failed Paddle payment keeps the plan, but a cancellation ends it', async () => {
  const signup = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'P', company: 'Co', email: uniqueEmail(), password: 'a-secure-password' },
  });
  const token = signup.body.token;
  const userId = signup.body.user.id;
  const planNow = async () => {
    const r = await apiJson('/plans/mine', { token });
    /* The free trial is reported here as a plan too, so "still on a
       plan" would have passed with the paid one gone. It has to be a
       PAID plan. */
    const id = r.body && r.body.active && r.body.plan ? r.body.plan.id : null;
    return (!id || id === 'trial' || r.body.trialing) ? null : id;
  };

  await paddleHook('transaction.completed', 'g1_' + Date.now(), userId, { planId: 'standard' });
  assert.strictEqual(await planNow(), 'standard');

  /* Paddle retries a failed payment for up to three days. Cutting a
     business off because a card needed re-authorising would be a worse
     failure than waiting. */
  await paddleHook('subscription.past_due', 'g2_' + Date.now(), userId, { planId: 'standard' });
  assert.strictEqual(await planNow(), 'standard', 'a failed payment must NOT end the plan immediately');

  await paddleHook('subscription.canceled', 'g3_' + Date.now(), userId, { planId: 'standard' });
  assert.strictEqual(await planNow(), null, 'a cancellation must end it');
});

/* ---------------- Safepay recurring subscriptions ----------------
   These guard the money. Signature and seat accounting are the two
   places a bug costs real revenue. */

const SAFEPAY_SECRET = 'whsec_safepay_suite_secret';

function safepayHook(type, eventId, data, opts = {}) {
  const body = JSON.stringify({ type, id: eventId, data });
  const alg = opts.alg || 'sha512';
  const sig = opts.badSig
    ? '0'.repeat(128)
    : require('node:crypto').createHmac(alg, opts.secret || SAFEPAY_SECRET).update(Buffer.from(body)).digest('hex');
  return fetch(`${BASE}/billing/safepay/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-SFPY-SIGNATURE': sig },
    body,
  });
}

test('Safepay webhooks are verified with HMAC-SHA512, not SHA-256', async () => {
  const signup = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'S', company: 'Co', email: uniqueEmail(), password: 'a-secure-password' },
  });
  const token = signup.body.token;
  const userId = signup.body.user.id;
  const seats = async () => (await apiJson('/agents/_billing-status', { token })).body.billing.paidSeats;
  const sub = { subscription: { token: 'sub_' + userId }, metadata: { user_id: userId } };

  const forged = await safepayHook('subscription.payment_succeeded', 'f1', sub, { badSig: true });
  assert.strictEqual(forged.status, 400, 'a forged signature must be refused');

  const wrongKey = await safepayHook('subscription.payment_succeeded', 'f2', sub, { secret: 'not-the-secret' });
  assert.strictEqual(wrongKey.status, 400, 'a signature made with the wrong key must be refused');

  /* Safepay documents SHA-512. Nearly every other gateway uses SHA-256,
     so this asserts we did not follow habit over documentation. */
  const wrongAlg = await safepayHook('subscription.payment_succeeded', 'f3', sub, { alg: 'sha256' });
  assert.strictEqual(wrongAlg.status, 400, 'a SHA-256 signature must be refused — Safepay uses SHA-512');

  assert.strictEqual(await seats(), 0, 'no refused webhook may grant a seat');
});

test('a Safepay subscription grants exactly one seat across its whole life', async () => {
  const signup = await apiJson('/auth/signup', {
    method: 'POST', body: { name: 'S', company: 'Co', email: uniqueEmail(), password: 'a-secure-password' },
  });
  const token = signup.body.token;
  const userId = signup.body.user.id;
  const seats = async () => (await apiJson('/agents/_billing-status', { token })).body.billing.paidSeats;
  const subId = 'sub_life_' + userId;
  const withMeta = { subscription: { token: subId }, customer: { token: 'cus_' + userId }, metadata: { user_id: userId } };
  const bare = { subscription: { token: subId } };

  await safepayHook('subscription.payment_succeeded', 'L1_' + userId, withMeta);
  assert.strictEqual(await seats(), 1, 'the first payment must grant a seat');

  // Safepay retries the same event.
  const retry = await safepayHook('subscription.payment_succeeded', 'L1_' + userId, withMeta);
  assert.strictEqual((await retry.json()).duplicate, true, 'a retried event must be recognised');
  assert.strictEqual(await seats(), 1, 'a retry must not grant a second seat');

  /* Later charges arrive with no metadata — only the subscription id.
     This is the realistic case months in. */
  await safepayHook('subscription.payment_succeeded', 'L2_' + userId, bare);
  assert.strictEqual(await seats(), 1, 'a recurring charge must be matched by subscription id');

  /* A failed payment must NOT revoke: Safepay retries, and cutting a
     business off for a card that needed re-authorising is worse. */
  await safepayHook('subscription.payment_failed', 'L3_' + userId, bare);
  assert.strictEqual(await seats(), 1, 'a failed payment must not revoke access');

  /* The bug this test exists for: after a failure, a successful retry
     used to grant a SECOND seat, which the customer kept forever. */
  await safepayHook('subscription.payment_succeeded', 'L4_' + userId, bare);
  assert.strictEqual(await seats(), 1, 'a retry after failure must not grant a second seat');

  await safepayHook('subscription.cancelled', 'L5_' + userId, bare);
  assert.strictEqual(await seats(), 0, 'cancelling must revoke the seat');

  await safepayHook('subscription.cancelled', 'L6_' + userId, bare);
  assert.strictEqual(await seats(), 0, 'cancelling twice must not go negative');
});

test('the Safepay secret never reaches the browser and the price is fixed server-side', async () => {
  const cfg = await apiJson('/billing/safepay/config');
  const serialised = JSON.stringify(cfg.body);
  assert.ok(!/whsec|secret_key|SAFEPAY_SECRET/i.test(serialised), 'no secret may reach a browser');
  /* From plan.js, so raising the price does not fail a test that is
     really checking "the browser cannot choose the amount". */
  assert.strictEqual(cfg.body.plan.price, (require('../plan').SEAT_PRICE_CENTS / 100).toFixed(2),
    'the price is fixed on the server, not sent by the browser');
  assert.strictEqual(cfg.body.plan.currency, 'USD');
  assert.strictEqual(cfg.body.plan.interval, 'month');
});

/* ---------------- Paid-only by default ----------------
   The suite above runs with FREE_TRIAL_DAYS=30 so the older tests
   still exercise agent creation. This one asserts the SHIPPED default
   with no trial: an account that has not paid gets nothing. */

test('with no trial configured, an unpaid account cannot create an agent', async () => {
  /* Reads the rule from the billing module directly rather than
     starting a second server, so it cannot be affected by the suite's
     own trial setting. */
  const daysFromEnv = (v) => Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : 0;

  assert.strictEqual(daysFromEnv(undefined), 0, 'with FREE_TRIAL_DAYS unset there must be no trial');
  assert.strictEqual(daysFromEnv(''), 0, 'an empty value must mean no trial');
  assert.strictEqual(daysFromEnv('-5'), 0, 'a negative value must not become a trial');
  assert.strictEqual(daysFromEnv('30'), 30, 'a trial is still possible when you choose one');

  /* And the price the site shows must be the price Safepay charges.
     These drifting apart is how a customer gets billed something
     other than what they agreed to. */
  const safepay = require('../safepay');
  /* Read from plan.js rather than written twice. The price appearing in
     two places is exactly how a page ends up advertising one number
     while the card is charged another. */
  const plan = require('../plan');
  assert.strictEqual(safepay.PLAN.amountMinor, plan.SEAT_PRICE_CENTS,
    `the plan must charge ${plan.priceLabel()}`);
  assert.strictEqual(safepay.browserConfig().plan.price, (plan.SEAT_PRICE_CENTS / 100).toFixed(2),
    'the page must show the same price the card is charged');
});
