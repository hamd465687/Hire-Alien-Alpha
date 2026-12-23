/* A business owner must be able to fix their own details and change
   their own password. Both are new; both touch the account, so both are
   tested for the ways they can go wrong rather than only the happy path. */
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const PORT = 4137;
const BASE = `http://localhost:${PORT}/api`;
const TEST_DB = path.join(__dirname, '..', 'data', 'db.settings-test.json');
let proc;

async function apiJson(p, { method = 'GET', body, token } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
let n = 0;
const uniqueEmail = () => `settings${Date.now()}-${++n}@example.com`;

test.before(async () => {
  if (fs.existsSync(TEST_DB)) fs.unlinkSync(TEST_DB);
  proc = spawn('node', [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), DB_FILE: TEST_DB,
      JWT_SECRET: 'a-long-random-test-secret-for-the-settings-suite',
      NODE_ENV: 'test', FREE_TRIAL_DAYS: '30' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 60; i++) {
    try { await fetch(`http://localhost:${PORT}/health`); return; } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('Test server did not start in time');
});
test.after(() => {
  if (proc) proc.kill();
  if (fs.existsSync(TEST_DB)) { try { fs.unlinkSync(TEST_DB); } catch { /* fine */ } }
});

async function newAccount() {
  const email = uniqueEmail();
  const r = await apiJson('/auth/signup', { method: 'POST',
    body: { name: 'Maria Lopez', company: 'Pizza Cafe', email, password: 'a-secure-password' } });
  return { token: r.body.token, email };
}

test('an owner can correct their name and business name', async () => {
  const { token } = await newAccount();
  const r = await apiJson('/auth/me', { method: 'PATCH', token,
    body: { name: 'Maria L. Lopez', company: "Maria's Pizza Cafe" } });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.user.name, 'Maria L. Lopez');
  assert.strictEqual(r.body.user.company, "Maria's Pizza Cafe");
  const me = await apiJson('/auth/me', { token });
  assert.strictEqual(me.body.user.company, "Maria's Pizza Cafe", 'the change must persist');
});

test('an empty name is refused rather than silently blanking the account', async () => {
  const { token } = await newAccount();
  const r = await apiJson('/auth/me', { method: 'PATCH', token, body: { name: '   ' } });
  assert.strictEqual(r.status, 400);
});

test('changing the password requires the current one', async () => {
  const { token } = await newAccount();
  const wrong = await apiJson('/auth/change-password', { method: 'POST', token,
    body: { currentPassword: 'not-the-password', newPassword: 'a-brand-new-password' } });
  assert.strictEqual(wrong.status, 401, 'a wrong current password must be refused');
});

test('a changed password works and the old one stops working', async () => {
  const { token, email } = await newAccount();
  const r = await apiJson('/auth/change-password', { method: 'POST', token,
    body: { currentPassword: 'a-secure-password', newPassword: 'a-brand-new-password' } });
  assert.strictEqual(r.status, 200);

  const oldTry = await apiJson('/auth/login', { method: 'POST',
    body: { email, password: 'a-secure-password' } });
  assert.notStrictEqual(oldTry.status, 200, 'the old password must stop working');

  const newTry = await apiJson('/auth/login', { method: 'POST',
    body: { email, password: 'a-brand-new-password' } });
  assert.strictEqual(newTry.status, 200, 'the new password must work');
});

test('a short password is refused', async () => {
  const { token } = await newAccount();
  const r = await apiJson('/auth/change-password', { method: 'POST', token,
    body: { currentPassword: 'a-secure-password', newPassword: 'short' } });
  assert.strictEqual(r.status, 400);
});

test('reusing the same password is refused', async () => {
  const { token } = await newAccount();
  const r = await apiJson('/auth/change-password', { method: 'POST', token,
    body: { currentPassword: 'a-secure-password', newPassword: 'a-secure-password' } });
  assert.strictEqual(r.status, 400);
});

test('another signed-in account cannot change these', async () => {
  const a = await newAccount();
  const b = await newAccount();
  await apiJson('/auth/me', { method: 'PATCH', token: b.token, body: { company: 'Not Marias' } });
  const meA = await apiJson('/auth/me', { token: a.token });
  assert.strictEqual(meA.body.user.company, 'Pizza Cafe', "one account's edit must not touch another");
});
