/* =====================================================================
   paddle-is-the-billing.test.js
   ---------------------------------------------------------------------
   Safepay refused the account, so Paddle becomes the merchant of
   record. The requirement is narrow and worth stating exactly:

       "Billing is happening for Safepay right now; it must be the same
        for Paddle. Just replace the APIs and webhooks."

   So nothing above the payment provider changes. A plan still belongs
   to one AI employee. A payment made for a named employee still lands
   on that employee and nowhere else. The webhook is still the
   authority and the return journey is still the safety net. Only the
   company charging the card is different.

   What that leaves to get right, and what this file holds the line on:

     1. The checkout has to carry WHICH employee it is for, out to
        Paddle and back again. Paddle's custom_data is the only thing
        that survives the round trip, and if the employee id is not in
        it the money lands on the account — which is the fault that
        took two rounds to remove.

     2. Every plan needs a Paddle price. A plan with no price mapped
        must fail loudly at checkout, not silently sell the wrong one.

     3. The webhook must grant a PLAN TO AN EMPLOYEE. The Paddle
        webhook that already existed in this codebase predates
        per-employee billing: it added and removed account SEATS, which
        is the pooled model that no longer exists.

     4. A forged signature buys nothing, and a replayed one buys once.
   ===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const crypto = require('crypto');
const path = require('path');
const os = require('os');
const fs = require('fs');
const net = require('net');
const { spawn } = require('child_process');

const WEBHOOK_SECRET = 'pdl_ntfset_' + 'w'.repeat(30);
const API_KEY = 'pdl_live_apikey_' + 'k'.repeat(20);
const DB_FILE = path.join(os.tmpdir(), `paddle-billing-${process.pid}.json`);

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

let PORT = 0;
let PADDLE_PORT = 0;
let child = null;
let paddleApi = null;

/* Every call the server made to Paddle, so a test can say what was
   actually sent rather than only what came back. */
const sent = [];
/* The transactions our stub "Paddle" has created, by id. */
const transactions = new Map();

function startStubPaddle() {
  paddleApi = http.createServer((req, res) => {
    let raw = '';
    req.on('data', d => { raw += d; });
    req.on('end', () => {
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch { /* ignore */ }
      sent.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });

      const json = (code, data) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data }));
      };

      if (req.method === 'POST' && req.url === '/transactions') {
        const id = 'txn_' + crypto.randomBytes(8).toString('hex');
        const txn = {
          id,
          status: 'ready',
          custom_data: body.custom_data || null,
          items: body.items || [],
          currency_code: body.currency_code || 'USD',
          checkout: { url: `${(body.checkout && body.checkout.url) || 'https://pay.example'}?_ptxn=${id}` },
        };
        transactions.set(id, txn);
        return json(201, txn);
      }

      const got = req.method === 'GET' && req.url.match(/^\/transactions\/(txn_[a-z0-9]+)/);
      if (got) {
        const txn = transactions.get(got[1]);
        if (!txn) { res.writeHead(404); return res.end('{}'); }
        return json(200, txn);
      }

      res.writeHead(404);
      res.end('{}');
    });
  });
  return new Promise(r => paddleApi.listen(PADDLE_PORT, '127.0.0.1', r));
}

function request(pathname, { method = 'GET', token, body, headers = {}, raw } = {}) {
  return new Promise((resolve, reject) => {
    const payload = raw !== undefined ? raw : (body === undefined ? null : JSON.stringify(body));
    const h = {
      'Content-Type': 'application/json',
      Host: 'www.example.com',
      'X-Forwarded-Host': 'www.example.com',
      'X-Forwarded-Proto': 'https',
      ...headers,
    };
    if (token) h.Authorization = `Bearer ${token}`;
    if (payload) h['Content-Length'] = Buffer.byteLength(payload);
    const req = http.request({ host: '127.0.0.1', port: PORT, path: pathname, method, headers: h }, (res) => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(data); } catch { /* not json */ }
        resolve({ status: res.statusCode, body: parsed, text: data });
      });
    });
    req.setTimeout(20000, () => req.destroy(new Error('timed out')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/* A webhook exactly as Paddle sends one: the signature is HMAC-SHA256
   over "<ts>:<raw body>", and the raw body is what gets hashed. */
function paddleWebhook(event, { secret = WEBHOOK_SECRET, ts = Math.floor(Date.now() / 1000) } = {}) {
  const raw = JSON.stringify(event);
  const h1 = crypto.createHmac('sha256', secret).update(`${ts}:${raw}`).digest('hex');
  return request('/api/billing/paddle/webhook', {
    method: 'POST',
    raw,
    headers: { 'Paddle-Signature': `ts=${ts};h1=${h1}` },
  });
}

before(async () => {
  PORT = await freePort();
  PADDLE_PORT = await freePort();
  await startStubPaddle();

  child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT),
      DB_FILE,
      NODE_ENV: 'production',
      JWT_SECRET: 'paddle-billing-secret-0123456789abcdef',
      ENCRYPTION_KEY: '0123456789abcdef'.repeat(4),
      ADMIN_KEY: 'paddle-billing-admin-key-long-enough',
      CHANNEL_SECRET_KEY: 'ccvault_' + 'v'.repeat(40),
      PUBLIC_BACKEND_URL: `http://127.0.0.1:${PORT}`,

      /* Paddle, configured the way the manual will tell them to. */
      PADDLE_API_KEY: API_KEY,
      PADDLE_WEBHOOK_SECRET: WEBHOOK_SECRET,
      PADDLE_CLIENT_TOKEN: 'live_clienttoken_abc123',
      PADDLE_ENVIRONMENT: 'production',
      PADDLE_API_BASE: `http://127.0.0.1:${PADDLE_PORT}`,
      PADDLE_PRICE_BASIC: 'pri_basic_0001',
      PADDLE_PRICE_STANDARD: 'pri_standard_0002',
      PADDLE_PRICE_PRO: 'pri_pro_0003',
      PADDLE_PRICE_MAX: 'pri_max_0004',

      /* Safepay deliberately absent: this is the replacement, and the
         tests must prove Paddle works on its own. */
      SAFEPAY_API_KEY: '',
      SAFEPAY_SECRET_KEY: '',
      SAFEPAY_WEBHOOK_SECRET: '',
    },
    stdio: 'ignore',
  });

  for (let i = 0; i < 80; i += 1) {
    await sleep(250);
    if (child.exitCode !== null) throw new Error('the server under test exited while starting');
    try { if ((await request('/health')).status === 200) return; } catch { /* not yet */ }
  }
  throw new Error('the server under test did not start');
});

after(() => {
  if (child) child.kill('SIGKILL');
  if (paddleApi) paddleApi.close();
  try { fs.unlinkSync(DB_FILE); } catch { /* gone */ }
});

async function aBusinessWithTwoEmployees(tag) {
  const su = await request('/api/auth/signup', {
    method: 'POST',
    body: {
      name: tag, company: `${tag} Co`,
      email: `${tag}_${Date.now()}@example.com`,
      password: 'Str0ngPassw0rd!x',
    },
  });
  assert.strictEqual(su.status, 201, su.text.slice(0, 200));
  const token = su.body.token;

  const mk = async (name, role) => {
    const r = await request('/api/agents', {
      method: 'POST', token,
      body: { name, role, tone: 'friendly', instructions: 'Help people.' },
    });
    assert.ok([200, 201].includes(r.status), r.text.slice(0, 200));
    return (r.body.agent || r.body).id;
  };

  return { token, first: await mk(`${tag} first`, 'orders'), second: await mk(`${tag} second`, 'support') };
}

/* =====================================================================
   1. THE CHECKOUT IS A PADDLE TRANSACTION, AND IT CARRIES THE EMPLOYEE
===================================================================== */
test('BUYING A PLAN OPENS A PADDLE CHECKOUT THAT KNOWS WHICH EMPLOYEE IT IS FOR', async () => {
  const b = await aBusinessWithTwoEmployees('carry');
  sent.length = 0;

  const r = await request('/api/plans/checkout', {
    method: 'POST', token: b.token,
    body: { plan: 'standard', agentId: b.second },
  });

  assert.strictEqual(r.status, 200,
    `the checkout must open through Paddle: ${r.text.slice(0, 300)}`);
  assert.match(String(r.body.checkoutUrl || ''), /_ptxn=txn_/,
    `the customer must be sent to a Paddle checkout URL, got "${r.body.checkoutUrl}"`);

  const create = sent.find(s => s.method === 'POST' && s.url === '/transactions');
  assert.ok(create, 'no transaction was created with Paddle at all');
  assert.strictEqual(create.auth, `Bearer ${API_KEY}`,
    'the API key must authenticate the call, and must never be the client token');

  assert.deepStrictEqual(create.body.items, [{ price_id: 'pri_standard_0002', quantity: 1 }],
    'the Paddle price for the chosen plan must be what is bought');

  const custom = create.body.custom_data || {};
  assert.strictEqual(custom.agent_id, b.second,
    'The employee this plan is being bought FOR is not in custom_data, which is the only '
    + 'thing that survives the trip to Paddle and back. Without it the webhook has no idea '
    + 'who was paid for, and the plan lands on the account — the pooled pot this product '
    + 'spent two rounds removing.');
  assert.ok(custom.user_id, 'and the account must be in there too');
  assert.strictEqual(custom.plan_id, 'standard', 'and which plan was bought');
});

/* =====================================================================
   2. A PLAN WITH NO PADDLE PRICE FAILS LOUDLY
   ---------------------------------------------------------------------
   The quiet version of this bug sells somebody the wrong plan.
===================================================================== */
test('A PLAN WITH NO PADDLE PRICE CONFIGURED REFUSES INSTEAD OF GUESSING', async () => {
  const b = await aBusinessWithTwoEmployees('noprice');

  /* 'max' has a price in this test's environment; prove the mapping is
     real by asking for a plan whose price was deliberately left out. */
  const r = await request('/api/plans/checkout', {
    method: 'POST', token: b.token,
    body: { plan: 'enterprise_not_a_plan', agentId: b.first },
  });
  assert.ok(r.status >= 400, 'an unknown plan must be refused');

  const all = await request('/api/plans');
  const ids = [...((all.body && all.body.included) || []), ...((all.body && all.body.own) || [])]
    .map(p => p.id);
  assert.ok(ids.length, 'there should be plans to sell');
  for (const id of ids) {
    const one = await request('/api/plans/checkout', {
      method: 'POST', token: b.token, body: { plan: id, agentId: b.first },
    });
    assert.strictEqual(one.status, 200,
      `Plan "${id}" is on the pricing page and has no Paddle price behind it, so a customer `
      + `clicking it gets an error at the till: ${one.text.slice(0, 200)}`);
  }
});

/* And the part the test above cannot see: in this environment every
   plan HAS a price, so a silent fallback to "whichever price" would
   still have passed it. Asked of the module directly, where the
   absence is visible. */
test('AND AN UNMAPPED PLAN HAS NO PRICE AT ALL RATHER THAN A FALLBACK', async () => {
  const paddle = require('../paddle');

  assert.strictEqual(paddle.priceIdFor('a_plan_nobody_configured'), null,
    'An unmapped plan resolved to a price id anyway. A fallback here sells somebody the '
    + 'wrong plan at the wrong money, and nothing on either side says so.');

  await assert.rejects(
    () => paddle.createPlanCheckout({
      user: { id: 'usr_x' }, planId: 'a_plan_nobody_configured', agentId: 'agt_x',
    }),
    (err) => {
      assert.match(err.message, /PADDLE_PRICE_A_PLAN_NOBODY_CONFIGURED/,
        `the refusal must name the variable an operator has to set: "${err.message}"`);
      return true;
    },
    'a plan with no Paddle price must refuse at the till rather than guess');
});

/* =====================================================================
   3. THE WEBHOOK GRANTS A PLAN TO THE EMPLOYEE IT WAS BOUGHT FOR
   ---------------------------------------------------------------------
   The Paddle webhook that already existed added an account SEAT. That
   is the pooled model from before plans belonged to employees.
===================================================================== */
/* A PAYMENT PUTS THE BUSINESS ON THE PLAN.

   This asserted that the plan landed on the employee named in
   custom_data and on no other. That was right while each employee had
   its own plan; the product now sells one plan per business, shared by
   every employee it creates, so the assertion is inverted here on
   purpose. The employee is still named in custom_data and still
   recorded — it says where the purchase was made from — and it no
   longer decides who is covered. */
test('A COMPLETED PADDLE TRANSACTION PUTS THE BUSINESS ON THE PLAN', async () => {
  const b = await aBusinessWithTwoEmployees('granted');

  const open = await request('/api/plans/checkout', {
    method: 'POST', token: b.token, body: { plan: 'pro', agentId: b.second },
  });
  assert.strictEqual(open.status, 200, open.text.slice(0, 200));
  const create = sent.filter(s => s.url === '/transactions').pop();
  const custom = create.body.custom_data;

  const ack = await paddleWebhook({
    event_id: 'evt_' + crypto.randomBytes(6).toString('hex'),
    event_type: 'transaction.completed',
    occurred_at: new Date().toISOString(),
    data: { id: open.body.orderId, status: 'completed', custom_data: custom },
  });
  assert.strictEqual(ack.status, 200, `the webhook must be accepted: ${ack.text.slice(0, 200)}`);

  const mine = await request('/api/plans/mine', { token: b.token });
  const agents = (mine.body && mine.body.agents) || [];
  const paid = agents.find(a => a.id === b.second);
  const other = agents.find(a => a.id === b.first);

  assert.ok(paid && paid.plan && paid.plan.id === 'pro',
    'The business paid and is not on the plan. A Paddle payment has to arrive: '
    + `${JSON.stringify(agents.map(a => ({ n: a.name, p: a.plan && a.plan.id })))}`);

  assert.ok(other && other.plan && other.plan.id === 'pro',
    'and every other AI employee of that business must be on it too — one plan covers the '
    + 'business, and the employees share its allowance');

  assert.strictEqual(mine.body.plan && mine.body.plan.id, 'pro',
    'the plan must be reported as the business\'s, which is where it now lives');
});

/* =====================================================================
   4. A REPLAYED WEBHOOK GRANTS ONCE
   ---------------------------------------------------------------------
   Paddle retries. A retry that grants a second time is money the
   business never agreed to spend, or a plan they never bought.
===================================================================== */
test('AND PADDLE RETRYING THE SAME EVENT DOES NOT GRANT IT TWICE', async () => {
  const b = await aBusinessWithTwoEmployees('replay');
  const open = await request('/api/plans/checkout', {
    method: 'POST', token: b.token, body: { plan: 'standard', agentId: b.first },
  });
  const custom = sent.filter(s => s.url === '/transactions').pop().body.custom_data;

  const event = {
    event_id: 'evt_once_' + crypto.randomBytes(5).toString('hex'),
    event_type: 'transaction.completed',
    occurred_at: new Date().toISOString(),
    data: { id: open.body.orderId, status: 'completed', custom_data: custom },
  };

  const first = await paddleWebhook(event);
  const again = await paddleWebhook(event);

  assert.strictEqual(first.status, 200);
  assert.strictEqual(again.status, 200, 'a retry must still be acknowledged, or Paddle keeps retrying');
  assert.ok(again.body && (again.body.duplicate || again.body.alreadyDone),
    `the second delivery must be recognised as the same event: ${again.text.slice(0, 200)}`);
});

/* =====================================================================
   5. A FORGED SIGNATURE BUYS NOTHING
===================================================================== */
test('AND A WEBHOOK SIGNED WITH THE WRONG SECRET IS REFUSED', async () => {
  const b = await aBusinessWithTwoEmployees('forged');
  const open = await request('/api/plans/checkout', {
    method: 'POST', token: b.token, body: { plan: 'max', agentId: b.first },
  });
  const custom = sent.filter(s => s.url === '/transactions').pop().body.custom_data;

  const bad = await paddleWebhook({
    event_id: 'evt_forged',
    event_type: 'transaction.completed',
    occurred_at: new Date().toISOString(),
    data: { id: open.body.orderId, status: 'completed', custom_data: custom },
  }, { secret: 'not-the-webhook-secret' });

  assert.ok(bad.status >= 400,
    'A webhook signed with the wrong secret was accepted. Anyone who learns an employee id '
    + 'could then hand themselves a plan.');

  const mine = await request('/api/plans/mine', { token: b.token });
  const paid = ((mine.body && mine.body.agents) || []).find(a => a.id === b.first);
  assert.ok(!paid || !paid.plan || paid.trialing || paid.inherited,
    'and nothing may have been granted by it');
});

/* =====================================================================
   6. THE RETURN JOURNEY STILL WORKS
   ---------------------------------------------------------------------
   The webhook is the authority, but a webhook has to be configured in
   the Paddle dashboard before it ever fires. Until then a customer
   could pay, land back on the billing page, and find nothing changed.
===================================================================== */
test('AND A CUSTOMER LANDING BACK FROM PADDLE IS NOT LEFT UNPAID-FOR', async () => {
  const b = await aBusinessWithTwoEmployees('return');
  const open = await request('/api/plans/checkout', {
    method: 'POST', token: b.token, body: { plan: 'standard', agentId: b.second },
  });
  assert.strictEqual(open.status, 200, open.text.slice(0, 200));

  /* Paddle now considers it paid — but no webhook has been delivered. */
  const txn = transactions.get(open.body.orderId);
  assert.ok(txn, 'the stub should hold the transaction that was created');
  txn.status = 'completed';

  const confirmed = await request('/api/plans/confirm', {
    method: 'POST', token: b.token, body: { orderId: open.body.orderId },
  });
  assert.strictEqual(confirmed.status, 200,
    `the return journey must confirm the payment: ${confirmed.text.slice(0, 300)}`);

  const mine = await request('/api/plans/mine', { token: b.token });
  const paid = ((mine.body && mine.body.agents) || []).find(a => a.id === b.second);
  assert.ok(paid && paid.plan && paid.plan.id === 'standard',
    'the employee that was paid for must have its plan after the return journey too');
});

/* =====================================================================
   7. AND AN UNPAID TRANSACTION GRANTS NOTHING ON RETURN
   ---------------------------------------------------------------------
   The return journey is the dangerous one: the browser says which
   payment to look at, so it must be Paddle's answer that decides.
===================================================================== */
test('AND A TRANSACTION PADDLE HAS NOT COMPLETED GRANTS NOTHING', async () => {
  const b = await aBusinessWithTwoEmployees('unpaid');
  const open = await request('/api/plans/checkout', {
    method: 'POST', token: b.token, body: { plan: 'pro', agentId: b.first },
  });

  /* Left as created: Paddle has taken no money. */
  const confirmed = await request('/api/plans/confirm', {
    method: 'POST', token: b.token, body: { orderId: open.body.orderId },
  });
  /* The guarantee is "nothing was granted", not a particular status
     code: the billing page retries on this shape, and asserting the
     code would have frozen a detail the page depends on. */
  assert.ok(confirmed.body && confirmed.body.paid === false,
    'An unpaid Paddle transaction was treated as paid. The browser chooses which payment to '
    + `ask about, so Paddle's own answer has to be the one that decides: ${confirmed.text.slice(0, 200)}`);

  const mine = await request('/api/plans/mine', { token: b.token });
  const a = ((mine.body && mine.body.agents) || []).find(x => x.id === b.first);
  assert.ok(!a || !a.plan || a.trialing || a.inherited, 'and no plan may have been granted');
});

/* =====================================================================
   8. AND A CANCELLED SUBSCRIPTION STOPS THE EMPLOYEE
===================================================================== */
test('AND CANCELLING AT PADDLE TAKES THAT EMPLOYEE OFF ITS PLAN', async () => {
  const b = await aBusinessWithTwoEmployees('cancel');
  const open = await request('/api/plans/checkout', {
    method: 'POST', token: b.token, body: { plan: 'standard', agentId: b.second },
  });
  const custom = sent.filter(s => s.url === '/transactions').pop().body.custom_data;

  await paddleWebhook({
    event_id: 'evt_grant_' + crypto.randomBytes(5).toString('hex'),
    event_type: 'transaction.completed',
    occurred_at: new Date().toISOString(),
    data: { id: open.body.orderId, status: 'completed', custom_data: custom },
  });

  /* A trial has a plan object too, so "has a plan" would have passed
     here without a single thing working. It has to be THE plan that
     was paid for, held in its own right. */
  const before = await request('/api/plans/mine', { token: b.token });
  const paidFor = (before.body.agents || []).find(a => a.id === b.second) || {};
  assert.ok(paidFor.plan && paidFor.plan.id === 'standard' && !paidFor.trialing,
    `it must be on the plan that was bought before we cancel it: ${JSON.stringify(paidFor.plan)}`);

  const off = await paddleWebhook({
    event_id: 'evt_cancel_' + crypto.randomBytes(5).toString('hex'),
    event_type: 'subscription.canceled',
    occurred_at: new Date().toISOString(),
    data: { id: 'sub_123', status: 'canceled', custom_data: custom },
  });
  assert.strictEqual(off.status, 200, off.text.slice(0, 200));

  const after = await request('/api/plans/mine', { token: b.token });
  const a = ((after.body && after.body.agents) || []).find(x => x.id === b.second);
  assert.ok(!a || !a.plan || a.trialing || a.inherited,
    'A business cancelled at Paddle and its AI employee is still on a paid plan. Paddle has '
    + 'stopped collecting the money; the employee has to stop too.');
});
