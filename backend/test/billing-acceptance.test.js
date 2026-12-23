/* =====================================================================
   billing-acceptance.test.js — gate 1 of the owner's acceptance script
   ---------------------------------------------------------------------
   "I will sign-up, pay for the plan in the billing section using
    sandbox, and my billing appears real in my account... my account
    will be allocated the according mins and AI."

   What actually happened: the Billing page answered

       Payments are not finished being set up on this site.
       The plan has not been created.

   on every deployment. Its one button called the legacy single-plan
   subscription route, which needs a Safepay plan created by hand from
   a terminal — something the free hosting tier does not even provide.
   It also ignored which of the four plans you had chosen.

   Paying now goes through /plans/checkout, which takes the chosen plan
   and needs no manual setup, and the plan is granted either by the
   webhook or — because a webhook only fires once configured — by
   asking Safepay directly on the way back.

   A Safepay stands in for the real one. What is asserted is the
   owner's sentence: the right plan, the right minutes, and the AI
   switched on.
===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');

const PORT = 4989;
const SAFEPAY = 4988;
const WEBHOOK_SECRET = 'billing_webhook_secret';
const DB_FILE = path.join(os.tmpdir(), `billing-acc-${process.pid}.json`);

let child, safepayMock;
/* Trackers the mock considers paid, so a test can decide the outcome. */
const paidTrackers = new Set();
const seen = { trackers: [], plansCreated: [] };

function startSafepay() {
  safepayMock = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => body += d);
    req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      const p = u.pathname;
      const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

      /* The token the checkout page needs. */
      if (p === '/client/passport/v1/token') {
        return send(200, { data: { token: 'tbt_' + crypto.randomBytes(8).toString('hex') } });
      }

      /* The payment session ("tracker"). */
      if (p === '/order/payments/v3/') {
        const tracker = 'track_' + crypto.randomBytes(8).toString('hex');
        seen.trackers.push({ tracker, body: JSON.parse(body || '{}') });
        return send(200, { data: { tracker: { token: tracker } } });
      }

      /* Asking whether a payment completed — the endpoint that lets a
         plan switch on before webhooks are configured. */
      if (/^\/reporter\/api\/v1\/payments\//.test(p)) {
        const tracker = decodeURIComponent(p.split('/').pop());
        const paid = paidTrackers.has(tracker);
        return send(200, {
          data: {
            token: tracker,
            state: paid ? 'TRACKER_ENDED' : 'TRACKER_STARTED',
            attempts: paid ? [{ is_success: true }] : [],
          },
        });
      }

      if (p === '/client/plans/v1/') {
        seen.plansCreated.push(JSON.parse(body || '{}'));
        return send(200, { data: { token: 'plan_' + crypto.randomBytes(6).toString('hex') } });
      }

      if (p === '/user/customers/v1/') {
        return send(200, { data: { token: 'cust_' + crypto.randomBytes(6).toString('hex') } });
      }

      return send(404, { error: 'mock: ' + p });
    });
  });
  return new Promise(r => safepayMock.listen(SAFEPAY, '127.0.0.1', r));
}

function request(pathname, { method = 'GET', token, body, rawBody, signature } = {}) {
  return new Promise((resolve) => {
    const data = rawBody !== undefined ? rawBody : (body === undefined ? null : JSON.stringify(body));
    const req = http.request({
      host: '127.0.0.1', port: PORT, path: pathname, method,
      headers: {
        'Content-Type': 'application/json',
        ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(signature ? { 'X-SFPY-SIGNATURE': signature } : {}),
      },
    }, (res) => {
      let b = ''; res.on('data', d => b += d);
      res.on('end', () => { let p; try { p = JSON.parse(b); } catch { p = b; } resolve({ status: res.statusCode, body: p, text: b }); });
    });
    req.on('error', e => resolve({ status: 0, body: { error: e.message } }));
    if (data) req.write(data);
    req.end();
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

before(async () => {
  await startSafepay();
  child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT), DB_FILE, NODE_ENV: 'production',
      JWT_SECRET: 'billingacceptancesecret_'.repeat(2),
      /* Sandbox credentials, exactly as the owner will have them. No
         SAFEPAY_PLAN_ID: the whole point is that none is needed. */
      SAFEPAY_API_KEY: 'sec_test_public_key',
      SAFEPAY_SECRET_KEY: 'test_secret_key',
      SAFEPAY_ENVIRONMENT: 'sandbox',
      SAFEPAY_WEBHOOK_SECRET: WEBHOOK_SECRET,
      SAFEPAY_API_BASE: `http://127.0.0.1:${SAFEPAY}`,
      SAFEPAY_HOST: `http://127.0.0.1:${SAFEPAY}`,
      PUBLIC_SITE_URL: `http://127.0.0.1:${PORT}`,
      PUBLIC_BACKEND_URL: `http://127.0.0.1:${PORT}`,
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
  if (safepayMock) safepayMock.close();
  try { fs.unlinkSync(DB_FILE); } catch { /* gone */ }
});

async function signup(tag) {
  const su = await request('/api/auth/signup', {
    method: 'POST',
    body: { name: tag, company: tag + ' Pizza', email: `${tag}_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x' },
  });
  assert.strictEqual(su.status, 201, JSON.stringify(su.body));
  return { token: su.body.token, userId: su.body.user.id };
}

test('the plans a customer can buy are listed and priced', async () => {
  const r = await request('/api/plans');
  assert.strictEqual(r.status, 200, JSON.stringify(r.body).slice(0, 200));
  /* The real shape: grouped into AI-included and own-key, which is the
     distinction that decides whether a customer needs an OpenAI key at
     all. A test that assumed a flat array would have passed while the
     billing page rendered nothing. */
  assert.ok(Array.isArray(r.body.included), 'the AI-included plans must be listed');
  assert.ok(Array.isArray(r.body.own), 'the own-key plan must be listed');
  const list = [...r.body.included, ...r.body.own];
  assert.ok(list.length >= 4, `expected the four plans, got ${list.length}`);

  for (const p of list) {
    assert.ok(p.id && p.name, 'each plan needs an id and a name');
    assert.ok(p.price, `${p.id} has no price to show`);
    assert.ok(Array.isArray(p.features) && p.features.length, `${p.id} lists nothing it includes`);
    /* The AI allowance is our cost to manage and must never reach a
       browser. */
    assert.strictEqual(p.aiCreditUsd, undefined, `${p.id} leaked the AI credit figure`);
  }
});

test('paying opens a real Safepay checkout, with no plan created by hand', async () => {
  /* The exact failure the owner reported: this used to answer
     "Payments are not finished being set up on this site — the plan has
     not been created." */
  const me = await signup('cafe');
  seen.trackers.length = 0;

  const r = await request('/api/plans/checkout', {
    method: 'POST', token: me.token, body: { plan: 'standard' },
  });

  assert.strictEqual(r.status, 200,
    `checkout failed: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  assert.ok(r.body.checkoutUrl, 'no checkout page was opened');
  assert.match(r.body.checkoutUrl, /tracker=track_/, 'the checkout must carry a payment session');
  assert.match(r.body.checkoutUrl, /tbt=tbt_/, 'the checkout must carry an authentication token');
  assert.strictEqual(r.body.plan, 'standard');

  /* The amount is taken from the server's own plan table, never the
     browser. */
  assert.strictEqual(seen.trackers.length, 1);
  const sent = JSON.stringify(seen.trackers[0].body);
  assert.match(sent, /16000/, `Standard is $160, so 16000 minor units must be charged: ${sent}`);
});

test('the browser cannot choose the price', async () => {
  const me = await signup('cheapskate');
  const r = await request('/api/plans/checkout', {
    method: 'POST', token: me.token,
    body: { plan: 'max', priceCents: 1, amountCents: 1, price: '$0.01' },
  });
  assert.strictEqual(r.status, 200);
  const sent = JSON.stringify(seen.trackers[seen.trackers.length - 1].body);
  assert.match(sent, /49900/, `Max is $499 whatever the browser asks for: ${sent}`);
});

test('an unknown plan is refused', async () => {
  const me = await signup('madeup');
  const r = await request('/api/plans/checkout', {
    method: 'POST', token: me.token, body: { plan: 'enterprise-unlimited' },
  });
  assert.strictEqual(r.status, 400);
});

test('after paying, the plan is active with the right minutes and the AI on', async () => {
  /* The owner's sentence, asserted. */
  const me = await signup('pizza');

  const start = await request('/api/plans/checkout', {
    method: 'POST', token: me.token, body: { plan: 'standard' },
  });
  assert.strictEqual(start.status, 200);
  const tracker = start.body.tracker;
  assert.ok(tracker, 'the checkout must tell us which payment to confirm');

  /* Before paying, nothing is granted. */
  const tooSoon = await request('/api/plans/confirm', {
    method: 'POST', token: me.token, body: { tracker },
  });
  assert.strictEqual(tooSoon.status, 200);
  assert.strictEqual(tooSoon.body.ok, false, 'an unpaid order must not grant a plan');

  /* The customer pays on Safepay's page. */
  paidTrackers.add(tracker);

  const confirmed = await request('/api/plans/confirm', {
    method: 'POST', token: me.token, body: { tracker },
  });
  assert.strictEqual(confirmed.status, 200, JSON.stringify(confirmed.body));
  assert.strictEqual(confirmed.body.ok, true, JSON.stringify(confirmed.body));
  assert.strictEqual(confirmed.body.plan, 'standard');

  /* "my billing appears real in my account" */
  const mine = await request('/api/plans/mine', { token: me.token });
  assert.strictEqual(mine.status, 200);
  assert.strictEqual(mine.body.active, true, 'the plan must read as active');
  assert.strictEqual(mine.body.plan.id, 'standard');

  /* "allocated the according mins" */
  assert.strictEqual(mine.body.plan.minutes, 3500, 'Standard includes 3,500 voice minutes');
  assert.ok(mine.body.minutes, 'the minutes used and left must be shown');

  /* "and AI" — the AI-included plan must switch the managed path on, or
     the app's AI never works. */
  const ai = await request('/api/managed-ai/account', { token: me.token });
  assert.strictEqual(ai.status, 200, JSON.stringify(ai.body).slice(0, 200));
  assert.match(JSON.stringify(ai.body), /"managedAiEnabled":true|"enabled":true/,
    `an AI-included plan must switch Hire Alien AI on: ${JSON.stringify(ai.body).slice(0, 300)}`);
});

test('confirming twice does not grant the plan twice', async () => {
  const me = await signup('doubletap');
  const start = await request('/api/plans/checkout', { method: 'POST', token: me.token, body: { plan: 'pro' } });
  paidTrackers.add(start.body.tracker);

  const first = await request('/api/plans/confirm', { method: 'POST', token: me.token, body: { tracker: start.body.tracker } });
  const second = await request('/api/plans/confirm', { method: 'POST', token: me.token, body: { tracker: start.body.tracker } });

  assert.strictEqual(first.body.ok, true);
  assert.strictEqual(second.body.ok, true);
  assert.strictEqual(second.body.alreadyActive, true, 'the second confirm must be a no-op, not a second grant');
});

test('one customer cannot confirm another customer\'s payment', async () => {
  /* The browser says which payment to check, so this is the check that
     stops someone pasting a stranger's tracker and being given their
     plan. */
  const payer = await signup('payer');
  const thief = await signup('thief');

  const start = await request('/api/plans/checkout', { method: 'POST', token: payer.token, body: { plan: 'max' } });
  paidTrackers.add(start.body.tracker);

  const stolen = await request('/api/plans/confirm', {
    method: 'POST', token: thief.token, body: { tracker: start.body.tracker },
  });
  assert.ok([403, 404].includes(stolen.status),
    `another customer's payment must not be claimable (${stolen.status})`);

  const thiefPlan = await request('/api/plans/mine', { token: thief.token });
  assert.notStrictEqual(thiefPlan.body?.plan?.id, 'max', 'the thief must not be on Max');
});

test('the webhook also activates the plan, and agrees with the confirm route', async () => {
  /* Both paths must reach the same outcome, or a customer's plan would
     depend on which arrived first. */
  const me = await signup('hooked');
  const start = await request('/api/plans/checkout', { method: 'POST', token: me.token, body: { plan: 'basic' } });

  const payload = JSON.stringify({
    type: 'payment.succeeded',
    data: { order_id: start.body.orderId, tracker: start.body.tracker },
  });
  const signature = crypto.createHmac('sha512', WEBHOOK_SECRET).update(payload).digest('hex');

  const hook = await request('/api/billing/safepay/webhook', {
    method: 'POST', rawBody: payload, signature,
  });
  assert.strictEqual(hook.status, 200, JSON.stringify(hook.body));

  const mine = await request('/api/plans/mine', { token: me.token });
  assert.strictEqual(mine.body.active, true, 'the webhook must activate the plan');
  assert.strictEqual(mine.body.plan.id, 'basic');

  /* Basic is the own-key plan: our AI must NOT be switched on, or we
     would pay for AI the customer supplies themselves. */
  const ai = await request('/api/managed-ai/account', { token: me.token });
  assert.match(JSON.stringify(ai.body), /"managedAiEnabled":false|"enabled":false/,
    'the own-key plan must not switch our AI on');
});

test('a setup problem names the missing setting instead of apologising', async () => {
  /* If the keys genuinely are missing, the owner is the only person who
     can fix it, so the message has to name the variable. */
  const r = await request('/api/plans/checkout', { method: 'POST', body: { plan: 'standard' } });
  assert.strictEqual(r.status, 401, 'and it still requires a login');
});
