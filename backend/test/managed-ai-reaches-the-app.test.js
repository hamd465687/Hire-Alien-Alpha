/* =====================================================================
   managed-ai-reaches-the-app.test.js
   (was trial-includes-ai.test.js)
   ---------------------------------------------------------------------
   THE FAULT THIS FILE WAS WRITTEN FOR, WHICH HAS OUTLIVED THE TRIAL:

   A business signed up, uploaded a .txt file, opened "Talk to your
   agent" and asked a question straight out of that file. The agent
   said it could not access any documents. The file was visibly sitting
   in the Documents list.

   Two steps upstream: the allowance returned {active:false, plan:null},
   so the heartbeat told the desktop app managedAi:false. No AI
   endpoint means no embeddings, and no embeddings means no document
   retrieval — so the AI employee shipped unable to read.

   It was found during the free trial, and the trial is gone. The
   failure is not: the heartbeat is still the single place the app
   learns whether it has an AI, and getting that wrong still produces
   an employee that cannot read its own documents. What changed is
   which businesses should be told yes — the ones on a plan that
   includes the AI, and no others.
===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const { payInDatabaseFile } = require('./helpers/paying-business');

const PORT = 4991;
const DB_FILE = path.join(os.tmpdir(), `trial-ai-${process.pid}.json`);
let child;

function request(pathname, { method = 'GET', token, runtimeKey, body } = {}) {
  return new Promise((resolve) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({
      host: '127.0.0.1', port: PORT, path: pathname, method,
      headers: {
        'Content-Type': 'application/json',
        ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(runtimeKey ? { 'X-Runtime-Key': runtimeKey } : {}),
      },
    }, (res) => {
      let b = ''; res.on('data', d => b += d);
      res.on('end', () => { let p; try { p = JSON.parse(b); } catch { p = b; } resolve({ status: res.statusCode, body: p }); });
    });
    r.on('error', e => resolve({ status: 0, body: { error: e.message } }));
    if (data) r.write(data);
    r.end();
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

before(async () => {
  child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT), DB_FILE, NODE_ENV: 'production',
      JWT_SECRET: 'trialaitestsecret_'.repeat(2),
      FREE_TRIAL_DAYS: '15',
      /* The heartbeat now answers from BOTH the business's entitlement
         and whether this deployment can actually serve the AI — because
         claiming it was on while the platform had no key is what made
         documents, channels, the boss chat and phone calls all fail at
         once. The "platform has no key" case is covered in
         ai-not-configured.test.js. */
      MANAGED_AI_ENABLED: 'true',
      MANAGED_AI_KEY: 'sk-test-trial-includes-ai',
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
  try { fs.unlinkSync(DB_FILE); } catch { /* gone */ }
});

async function freshBusiness(tag) {
  const su = await request('/api/auth/signup', {
    method: 'POST',
    body: { name: tag, company: tag + ' Co', email: `${tag}_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x' },
  });
  assert.strictEqual(su.status, 201, JSON.stringify(su.body));
  const ag = await request('/api/agents', {
    method: 'POST', token: su.body.token,
    body: { name: tag + ' agent', role: 'orders', tone: 'friendly', instructions: 'Take orders.' },
  });
  assert.strictEqual(ag.status, 201, JSON.stringify(ag.body));
  const agent = ag.body.agent || ag.body;
  return { token: su.body.token, userId: su.body.user.id, agentId: agent.id, runtimeKey: agent.runtimeKey };
}

test('A BUSINESS ON AN AI PLAN IS TOLD THE AI IS INCLUDED', async () => {
  const b = await freshBusiness('paidcafe');
  payInDatabaseFile(DB_FILE, b.userId, 'pro');

  /* The heartbeat is the ONLY way the desktop app learns this. If it
     says false here, the Managed AI switch in the app cannot be turned
     on no matter what the owner clicks — which is exactly what was
     reported. */
  const hb = await request(`/api/runtime/${b.agentId}/heartbeat`, {
    method: 'POST', runtimeKey: b.runtimeKey, body: { running: true },
  });
  assert.strictEqual(hb.status, 200, JSON.stringify(hb.body));
  assert.strictEqual(hb.body.managedAi, true,
    'a business on a plan that includes the AI must be given it — otherwise its AI employee '
    + 'cannot read a document it can see in its own list');
});

/* Two tests stood here and have gone with the thing they described:
   that the trial allowance was real but capped, and that the trial was
   never offered for sale. There is no trial plan to cap or to hide.
   there-is-no-free-trial.test.js is what now guarantees it cannot come
   back. */

test('A BUSINESS WITH NO PLAN IS NOT GIVEN THE AI', async () => {
  const b = await freshBusiness('nopaycafe');
  /* Deliberately not paid. This used to be reached by ageing the
     account past day fifteen; it is now simply the state every account
     starts in. */

  const hb = await request(`/api/runtime/${b.agentId}/heartbeat`, {
    method: 'POST', runtimeKey: b.runtimeKey, body: { running: true },
  });
  assert.strictEqual(hb.status, 200);
  assert.strictEqual(hb.body.managedAi, false,
    'the AI must not be given away to a business that has not bought a plan, or nobody pays');
});

test('A BASIC (OWN-KEY) CUSTOMER IS NEVER GIVEN OUR AI', async () => {
  /* Basic exists precisely because that customer pays OpenAI directly.
     Paying us must not quietly hand them our AI as well. */
  const plans = require('../plans');
  const basic = plans.getPlan('basic');
  assert.strictEqual(basic.aiIncluded, false);
  assert.strictEqual(basic.ownKey, true);
});
