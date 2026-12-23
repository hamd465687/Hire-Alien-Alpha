/* =====================================================================
   the-pay-button-cannot-fail-silently.test.js
   ---------------------------------------------------------------------
   THE REPORT, TWICE: "click on pay on any plan, nothing happens."

   The first round found a real fault — the payment link pointed at a
   page with no Paddle.js on it — fixed it, and the button still did
   nothing. That second report is the important one, because it says
   the problem was never only the one bug: it is that this system had
   several ways to fail without telling anybody, and fixing one of them
   just moved the silence somewhere else.

   So this file is not about Paddle. It is about SILENCE. Each test
   takes one path from pressing Pay to nothing happening, and nails it
   shut.

     1. The deployment mid-switch. The manual tells the operator to
        keep the Safepay keys while Paddle is reviewed. /billing/provider
        preferred Safepay; billing/provider.js preferred Paddle. Same
        question, two answers, opposite results — the page was sent to
        the company that had just refused the account while the plan
        routes happily built Paddle checkouts next door. No error
        anywhere: both halves were behaving exactly as written.

     2. The webhook secret standing in front of the till. "Configured"
        meant the API key AND the webhook secret. An operator who has
        set up payments but not yet the notification destination — the
        normal order, since there is nothing to receive until something
        is sold — had Paddle counted as absent entirely.

     3. "Please try again in a moment", said about a setting that will
        never fix itself. Paddle names its refusals exactly
        (transaction_default_checkout_url_not_set). The server read
        that name, wrote it to a log nobody was reading, and told the
        one person who could fix it to go away and wait.

     4. A transaction with no payment link. checkout.url is documented
        as nullable. Null meant the Pay button did all its work and had
        nowhere to send anyone.

     5. The toast. Three seconds of grey text in a corner is how the
        no-provider case announced itself, and it is indistinguishable
        from a dead button.

   WHAT THE EARLIER TESTS GOT WRONG, AND WHY THEY ALL PASSED

   Round one asserted the checkout URL matched /_ptxn=txn_/ — a
   well-formed link to a page that could not take a payment. That was
   recorded then. This round's lesson is narrower and worse: every test
   in the suite ran against a server configured correctly by the test
   itself. Not one of them asked what happens when the operator's
   setup is HALF done, which is the only state a real deployment is
   ever in while it is being set up. These tests misconfigure on
   purpose.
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

const API_KEY = 'pdl_sdbx_apikey_' + 'k'.repeat(20);
const DB_FILE = path.join(os.tmpdir(), `pay-silence-${process.pid}.json`);
const SITE = path.join(__dirname, '..', '..', 'website');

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

/* The stub Paddle can be told to behave badly, because every fault in
   this file is a fault that only appears when something is wrong. */
let paddleMode = 'normal';   // normal | no_default_link | no_checkout_url | bad_key
/* Everything that reached the stub, so a test can prove something was
   NOT sent as well as that it was. */
const sentToPaddle = [];

function startStubPaddle() {
  paddleApi = http.createServer((req, res) => {
    let raw = '';
    req.on('data', d => { raw += d; });
    req.on('end', () => {
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch { /* ignore */ }
      sentToPaddle.push({ method: req.method, url: req.url, body });

      const fail = (code, errCode, detail) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { type: 'request_error', code: errCode, detail } }));
      };
      const json = (code, data) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data }));
      };

      if (paddleMode === 'bad_key') {
        return fail(403, 'forbidden', 'The API key is not permitted to do this.');
      }

      /* PADDLE REFUSES A NULL, AND SO DOES THIS STUB.

         This is the line that matters most in the file. The previous
         stub accepted anything that was valid JSON, so a request body
         carrying agent_id: null sailed through every test and was
         refused by the real Paddle with "Invalid request." — a
         sentence that names no field. A stub kinder than the thing it
         stands in for does not test an integration, it launders it.

         Paddle's rule: an optional field with no value is left out,
         not set to null. */
      const hasNull = (v) => {
        if (Array.isArray(v)) return v.some(hasNull);
        if (v && typeof v === 'object') return Object.values(v).some(x => x === null || hasNull(x));
        return false;
      };
      if (req.method === 'POST' && hasNull(body)) {
        return fail(400, 'bad_request', 'Invalid request.');
      }

      if (req.method === 'GET' && req.url.startsWith('/prices')) {
        return json(200, [{ id: 'pri_standard_0002' }]);
      }

      if (req.method === 'POST' && req.url === '/transactions') {
        if (paddleMode === 'no_default_link') {
          return fail(400, 'transaction_default_checkout_url_not_set',
            'Cannot create a transaction or open a checkout as no default payment link has '
            + 'been set for this account. Set in the Paddle dashboard, then try again.');
        }
        const id = 'txn_' + crypto.randomBytes(8).toString('hex');
        const txn = {
          id,
          status: 'ready',
          custom_data: body.custom_data || null,
          items: body.items || [],
          /* The documented nullable case. Paddle returns the
             transaction and simply does not say where to pay. */
          checkout: paddleMode === 'no_checkout_url'
            ? { url: null }
            : { url: `${(body.checkout && body.checkout.url) || 'https://pay.example'}?_ptxn=${id}` },
        };
        return json(201, txn);
      }

      res.writeHead(404);
      res.end('{}');
    });
  });
  return new Promise(r => paddleApi.listen(PADDLE_PORT, '127.0.0.1', r));
}

function request(pathname, { method = 'GET', token, body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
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
      JWT_SECRET: 'pay-silence-secret-0123456789abcdef',
      ENCRYPTION_KEY: '0123456789abcdef'.repeat(4),
      ADMIN_KEY: 'pay-silence-admin-key-long-enough',
      CHANNEL_SECRET_KEY: 'ccvault_' + 'v'.repeat(40),
      PUBLIC_BACKEND_URL: `http://127.0.0.1:${PORT}`,

      /* THE HALF-FINISHED DEPLOYMENT, ON PURPOSE.

         The API key and the prices are set, because that is what the
         manual's setup steps produce. The webhook secret is NOT, because
         the notification destination is created after there is something
         to notify about. And the old Safepay keys are still here,
         because the manual told the operator to leave them while Paddle
         reviewed the account. This is the exact state the owner's
         deployment was in. */
      PADDLE_API_KEY: API_KEY,
      PADDLE_WEBHOOK_SECRET: '',
      PADDLE_CLIENT_TOKEN: 'test_clienttoken_abc123',
      PADDLE_ENVIRONMENT: 'sandbox',
      PADDLE_API_BASE: `http://127.0.0.1:${PADDLE_PORT}`,
      PADDLE_PRICE_BASIC: 'pri_basic_0001',
      PADDLE_PRICE_STANDARD: 'pri_standard_0002',
      /* The owner's mistake, kept in the deployment under test: the
         product id copied from the top of Paddle's product page. */
      PADDLE_PRICE_PRO: 'pro_01jk8m3qrstuvwxyz0123456b',
      PADDLE_PRICE_MAX: 'pri_max_0004',

      SAFEPAY_API_KEY: 'sec_safepay_old_key_still_here',
      SAFEPAY_SECRET_KEY: 'safepay_old_secret_still_here',
      SAFEPAY_WEBHOOK_SECRET: 'safepay_old_webhook_secret',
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

async function aBusiness(tag) {
  const su = await request('/api/auth/signup', {
    method: 'POST',
    body: {
      name: tag, company: `${tag} Co`,
      email: `${tag}_${Date.now()}@example.com`,
      password: 'Str0ngPassw0rd!x',
    },
  });
  assert.strictEqual(su.status, 201, su.text.slice(0, 200));
  return su.body.token;
}

/* =====================================================================
   1. THE MID-SWITCH DEPLOYMENT PAYS PADDLE, NOT THE COMPANY THAT SAID NO
===================================================================== */
test('WITH BOTH SETS OF KEYS PRESENT, THE SITE USES PADDLE AND SAYS SO', async () => {
  const r = await request('/api/billing/provider');
  assert.strictEqual(r.status, 200, r.text.slice(0, 200));
  assert.strictEqual(r.body.provider, 'paddle',
    'Safepay refused this account. With Paddle configured, no part of the site may still send '
    + `a customer to Safepay — the provider endpoint said "${r.body.provider}".`);
});

/* =====================================================================
   2. THE WEBHOOK SECRET IS NOT A LOCK ON THE TILL
===================================================================== */
test('A PAYMENT OPENS BEFORE THE WEBHOOK DESTINATION EXISTS', async () => {
  paddleMode = 'normal';
  const token = await aBusiness('nowebhook');

  const r = await request('/api/plans/checkout', {
    method: 'POST', token, body: { plan: 'standard' },
  });

  assert.strictEqual(r.status, 200,
    'PADDLE_WEBHOOK_SECRET is unset in this deployment, which is the normal state while '
    + `setting up. Checkout must still open: ${r.text.slice(0, 300)}`);
  assert.match(String(r.body.checkoutUrl || ''), /_ptxn=txn_/, 'and it must be a Paddle payment link');
});

/* =====================================================================
   3. A SETTING THAT IS WRONG IS REPORTED AS A SETTING THAT IS WRONG
===================================================================== */
test('"NO DEFAULT PAYMENT LINK" COMES BACK AS AN INSTRUCTION, NOT AS "TRY AGAIN"', async () => {
  paddleMode = 'no_default_link';
  const token = await aBusiness('nolink');

  const r = await request('/api/plans/checkout', {
    method: 'POST', token, body: { plan: 'standard' },
  });
  paddleMode = 'normal';

  assert.strictEqual(r.status, 400,
    'a permanent configuration fault is not a 502 "try again": ' + r.text.slice(0, 200));
  const hint = String(r.body.hint || '');
  assert.match(hint, /Checkout settings/i,
    `the reply must name where to fix it, got "${hint}"`);
  assert.match(hint, /checkout\.html/,
    'and must give the exact value the default payment link needs');
  assert.doesNotMatch(String(r.body.error || '') + hint, /try again in a moment/i,
    'nothing about this comes right by waiting, so it must not suggest waiting');
});

/* =====================================================================
   4. A TRANSACTION WITH NO PAYMENT LINK STILL REACHES THE PAYMENT PAGE
===================================================================== */
test('WHEN PADDLE SENDS NO PAYMENT LINK, ONE IS COMPOSED RATHER THAN GIVEN UP ON', async () => {
  paddleMode = 'no_checkout_url';
  const token = await aBusiness('nourl');

  const r = await request('/api/plans/checkout', {
    method: 'POST', token, body: { plan: 'max' },
  });
  paddleMode = 'normal';

  assert.strictEqual(r.status, 200, r.text.slice(0, 300));
  const url = String(r.body.checkoutUrl || '');
  assert.match(url, /\/checkout\.html\?_ptxn=txn_/,
    'checkout.url is documented as nullable; the link is the payment page plus ?_ptxn= and the '
    + `transaction id, so it can be composed. Got "${url}"`);
});

/* =====================================================================
   4b. NOTHING IS SENT TO PADDLE SET TO NULL
   ---------------------------------------------------------------------
   The third report. Everything was configured, every check was green,
   and Paddle answered "400: Invalid request." — because a plan bought
   without choosing an employee first sent agent_id: null, and Paddle
   will not take a null for an optional field. It wants the field left
   out altogether. Its refusal names no field, so there was nothing in
   it to go on.
===================================================================== */
test('BUYING A PLAN WITHOUT NAMING AN EMPLOYEE DOES NOT SEND A NULL TO PADDLE', async () => {
  paddleMode = 'normal';
  const token = await aBusiness('nullfree');

  /* No agentId: the ordinary case of pressing Pay on a plan before
     picking which employee it is for. */
  const r = await request('/api/plans/checkout', {
    method: 'POST', token, body: { plan: 'basic' },
  });

  assert.strictEqual(r.status, 200,
    'the stub refuses a null exactly as Paddle does, so this fails if any part of the request '
    + `body is set to null rather than left out: ${r.text.slice(0, 300)}`);
  assert.match(String(r.body.checkoutUrl || ''), /_ptxn=txn_/);
});

/* =====================================================================
   4c. A PRODUCT ID PASTED WHERE A PRICE ID BELONGS
   ---------------------------------------------------------------------
   The fourth report, and the first one that was not my bug in the
   code — but it was my bug in the manual, which put "each price has an
   id beginning pri_" in one line at the end of a step headed "create a
   product". Paddle shows the product id (pro_...) large, at the top of
   the product page, and keeps the price ids in a table below. The
   wrong one is the one on offer.

   Paddle's answer to a pro_ id is a schema dump — "Must validate one
   and only one schema (oneOf); price is required; item_id is required;
   quantity: Must be less than or equal to -1" — which never mentions
   products, and of which only the last clause is even relevant.

   So it is caught by shape before the call, and named.
===================================================================== */
test('A PRODUCT ID WHERE A PRICE ID BELONGS IS NAMED, NOT SENT TO PADDLE', async () => {
  paddleMode = 'normal';
  const token = await aBusiness('proid');

  /* 'pro' is the plan whose price id this deployment deliberately sets
     to a product id, the way the owner's Render did. */
  const r = await request('/api/plans/checkout', {
    method: 'POST', token, body: { plan: 'pro' },
  });

  assert.strictEqual(r.status, 400,
    `a pasted product id is a setting to fix, not a 502: ${r.text.slice(0, 200)}`);
  const hint = String(r.body.hint || '');
  assert.match(hint, /product id/i,
    `the reply must say the word "product", which Paddle's own never does: "${hint}"`);
  assert.match(hint, /pri_/,
    'and must say what the right one looks like');
  assert.match(hint, /PADDLE_PRICE_PRO/,
    'and must name the variable holding the wrong value');

  /* It must never have reached Paddle: a request known to be malformed
     is not worth asking about. */
  assert.ok(!sentToPaddle.some(x => x.url === '/transactions' && JSON.stringify(x.body).includes('pro_')),
    'the product id must not be sent to Paddle at all');
});

/* =====================================================================
   5. THE SELF-TEST ANSWERS THE QUESTION THE OWNER HAD TO ASK TWICE
===================================================================== */
test('THE SELF-TEST NAMES WHAT IS MISSING AND NEVER RETURNS A KEY', async () => {
  paddleMode = 'normal';
  const token = await aBusiness('selftest');

  const anon = await request('/api/billing/paddle/selftest');
  assert.ok(anon.status === 401 || anon.status === 403,
    `the state of this site's payment setup is not public, got ${anon.status}`);

  const r = await request('/api/billing/paddle/selftest', { token });
  assert.strictEqual(r.status, 200, r.text.slice(0, 200));

  /* It must find the one thing that is actually missing here. */
  const webhookCheck = (r.body.checks || []).find(c => /webhook secret/i.test(c.name));
  assert.ok(webhookCheck, 'the webhook secret must be among the things checked');
  assert.strictEqual(webhookCheck.ok, false, 'it is unset in this deployment and must be reported so');

  /* And the things that are present must pass, or the report is noise. */
  const keyCheck = (r.body.checks || []).find(c => /API key/i.test(c.name));
  assert.strictEqual(keyCheck.ok, true, 'the API key is set and must not be reported as missing');

  /* The check that makes the self-test worth pressing: it does what
     Pay does, rather than only inspecting the settings around it. */
  const live = (r.body.checks || []).find(c => /actually open a payment/i.test(c.name));
  assert.ok(live, 'the self-test must try a real payment, not just read settings');
  assert.strictEqual(live.ok, true,
    `a correctly configured site must pass its own payment check: ${live && live.note}`);

  /* And it finds the pasted product id without anyone pressing Pay. */
  const shape = (r.body.checks || []).find(c => /price, not a product/i.test(c.name));
  assert.ok(shape, 'the self-test must check that each price id is a price id');
  assert.strictEqual(shape.ok, false,
    'PADDLE_PRICE_PRO holds a product id in this deployment and must be reported');
  assert.match(String(shape.note || ''), /PADDLE_PRICE_PRO/,
    `and the variable must be named, got "${shape.note}"`);

  assert.strictEqual(r.body.provider, 'paddle');
  assert.match(String(r.body.paymentPage || ''), /\/checkout\.html$/,
    'it must state the exact value Paddle needs as its default payment link');

  /* NOTHING SECRET COMES BACK. The whole report is searched, not just
     the fields we remembered to think about. */
  const whole = JSON.stringify(r.body);
  for (const secret of [API_KEY, 'sec_safepay_old_key_still_here', 'safepay_old_webhook_secret']) {
    assert.ok(!whole.includes(secret),
      'the self-test reports WHETHER a key is set, never what it is');
  }
});

/* =====================================================================
   6. A REAL REFUSAL FROM PADDLE IS REPEATED IN WORDS
===================================================================== */
test('A REJECTED API KEY IS REPORTED AS A REJECTED API KEY', async () => {
  const token = await aBusiness('badkey');
  paddleMode = 'bad_key';

  const r = await request('/api/billing/paddle/selftest', { token });
  paddleMode = 'normal';

  assert.strictEqual(r.status, 200, r.text.slice(0, 200));
  assert.strictEqual(r.body.ready, false, 'a key Paddle refuses is not a ready site');
  const live = (r.body.checks || []).find(c => /accepts this API key/i.test(c.name));
  assert.ok(live && live.ok === false, 'the real call to Paddle must be among the checks and must fail');
  assert.match(String(live.note || ''), /permission|Developer tools|not allowed/i,
    `and must say what to do about it, got "${live && live.note}"`);
});

/* =====================================================================
   7. THE PAGE ITSELF CANNOT FAIL QUIETLY
===================================================================== */
test('THE BILLING PAGE ANNOUNCES A FAILED PAYMENT WHERE IT CANNOT BE MISSED', () => {
  const billing = fs.readFileSync(path.join(SITE, 'billing.html'), 'utf8');

  assert.match(billing, /id="bill-pay-alarm"/,
    'the billing page needs a banner for a failed payment');
  assert.match(billing, /function showPayAlarm/,
    'and something that shows it');
  assert.match(billing, /scrollIntoView/,
    'a message below the fold is a message nobody reads, so it must be scrolled to');

  /* The failure path must use the banner. Checking the catch block
     specifically, because a banner that exists and is never shown is
     the same as no banner. */
  const payFn = billing.slice(billing.indexOf('async function payForPlan'));
  const body = payFn.slice(0, payFn.indexOf('\n}\n'));
  assert.match(body, /showPayAlarm\(/,
    'payForPlan must raise the banner when it fails');

  assert.match(billing, /id="bill-why-btn"/,
    'the owner needs a way to ask what is wrong without reading a log');

  const app = fs.readFileSync(path.join(SITE, 'js', 'app.js'), 'utf8');
  const start = app.slice(app.indexOf('async function startCheckout'));
  const startBody = start.slice(0, start.indexOf('\n}\n'));
  assert.doesNotMatch(startBody, /\btoast\(/,
    'a payment failure must not be announced in a toast that fades after three seconds — '
    + 'that is indistinguishable from the button doing nothing, which is how this was reported');
});
