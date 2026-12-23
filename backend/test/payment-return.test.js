/* =====================================================================
   payment-return.test.js — "paying signs me out and asks me to log in"
   ---------------------------------------------------------------------
   THE OWNER'S REPORT: "when billing is done successfully the
   transaction, it signs out and asks you to log in again."

   Nothing signed them out. The session lives in the browser, and the
   browser keeps it PER ORIGIN — https://hirealien.com,
   https://www.hirealien.com and https://something.onrender.com are
   three different origins holding three separate, private stores.

   The return address we handed the payment provider was built from
   PUBLIC_SITE_URL, a value typed into a hosting dashboard weeks
   earlier. When it names a different origin than the one the customer
   is actually using, the customer is returned to a page that has never
   held their session. The dashboard finds none, does the only correct
   thing it can, and sends them to log in. From the outside that is
   indistinguishable from being signed out BY the payment — and it
   arrives at the worst possible moment, seconds after a card is
   charged.

   There was a worse version of the same fault: with neither variable
   set the address came out EMPTY, and the provider was handed the
   relative "/dashboard.html?welcome=1", which a provider resolves
   against its own domain. The customer is returned to Safepay.

   So a return address is now built from the REQUEST — the browser
   starting the payment is by definition the origin holding the session.

   WHAT IS ASSERTED HERE is the thing the customer experiences: the
   address they will be sent back to is on the origin they are on, even
   when the configured value says somewhere else entirely.
===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');

const PORT = 4903;
const SAFEPAY = 4902;
const DB_FILE = path.join(os.tmpdir(), `payreturn-${process.pid}.json`);

/* Deliberately NOT the address the customer will be using. This is the
   whole point: a configured value that names another origin must not
   decide where a paying customer is returned to. */
const CONFIGURED_ELSEWHERE = 'https://www-elsewhere.example.com';

let child, safepayMock;

function startSafepay() {
  safepayMock = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => body += d);
    req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

      /* The same endpoints the real Safepay serves, copied from the
         billing acceptance mock so this file cannot pass against a
         shape the real one does not use. */
      if (u.pathname === '/client/passport/v1/token') {
        return send(200, { data: { token: 'tbt_' + crypto.randomBytes(8).toString('hex') } });
      }
      if (u.pathname === '/order/payments/v3/') {
        return send(200, { data: { tracker: { token: 'track_' + crypto.randomBytes(8).toString('hex') } } });
      }
      if (u.pathname === '/user/customers/v1/') {
        return send(200, { data: { token: 'cust_' + crypto.randomBytes(6).toString('hex') } });
      }
      return send(404, { error: 'mock: ' + u.pathname });
    });
  });
  return new Promise(r => safepayMock.listen(SAFEPAY, '127.0.0.1', r));
}

function request(pathname, { method = 'GET', token, body, headers = {} } = {}) {
  return new Promise((resolve) => {
    let data = null;
    const h = { ...headers, ...(token ? { Authorization: 'Bearer ' + token } : {}) };
    if (body !== undefined) {
      data = JSON.stringify(body);
      h['Content-Type'] = 'application/json';
      h['Content-Length'] = Buffer.byteLength(data);
    }
    const req = http.request({ host: '127.0.0.1', port: PORT, path: pathname, method, headers: h }, (res) => {
      let b = ''; res.on('data', d => b += d);
      res.on('end', () => {
        let p; try { p = JSON.parse(b); } catch { p = b; }
        resolve({ status: res.statusCode, body: p, text: b });
      });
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
      JWT_SECRET: 'paymentreturnsecret_'.repeat(2),
      SAFEPAY_API_KEY: 'sec_test_public_key',
      SAFEPAY_SECRET_KEY: 'test_secret_key',
      SAFEPAY_ENVIRONMENT: 'sandbox',
      SAFEPAY_API_BASE: `http://127.0.0.1:${SAFEPAY}`,
      SAFEPAY_HOST: `http://127.0.0.1:${SAFEPAY}`,
      /* Both pointing somewhere the customer is not. */
      PUBLIC_SITE_URL: CONFIGURED_ELSEWHERE,
      PUBLIC_BACKEND_URL: CONFIGURED_ELSEWHERE,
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
    body: { name: tag, company: tag + ' Co', email: `${tag}_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x' },
  });
  assert.strictEqual(su.status, 201, JSON.stringify(su.body));
  return su.body.token;
}

/* The return address is carried in the checkout URL Safepay is to open,
   which is exactly what the customer's browser will follow. */
function returnAddressOf(checkoutUrl) {
  const u = new URL(checkoutUrl);
  return u.searchParams.get('redirect_url');
}
function cancelAddressOf(checkoutUrl) {
  const u = new URL(checkoutUrl);
  return u.searchParams.get('cancel_url');
}

test('a paying customer is returned to the origin they are actually on', async () => {
  const token = await signup('samesite');

  const r = await request('/api/plans/checkout', {
    method: 'POST', token, body: { plan: 'standard' },
  });
  assert.strictEqual(r.status, 200, `checkout failed: ${JSON.stringify(r.body).slice(0, 300)}`);
  assert.ok(r.body.checkoutUrl, 'there must be a payment page to send them to');

  const back = returnAddressOf(r.body.checkoutUrl);
  assert.ok(back, 'the payment provider must be told where to send the customer back to');

  const origin = new URL(back).origin;
  assert.strictEqual(origin, `http://127.0.0.1:${PORT}`,
    `the customer would be returned to ${origin}, which is not the origin they are on — their `
    + 'session is kept per origin, so they would arrive logged out and be asked to log in again '
    + 'seconds after paying. That is the fault this test exists for.');

  assert.notStrictEqual(origin, CONFIGURED_ELSEWHERE,
    'a configured address must not override the origin the customer is actually using');
});

test('the cancel address lands them back on their own origin too', async () => {
  /* Somebody who changes their mind must not be dumped on a different
     origin either — they would be logged out for having done nothing. */
  const token = await signup('cancelsite');

  const r = await request('/api/plans/checkout', {
    method: 'POST', token, body: { plan: 'standard' },
  });
  assert.strictEqual(r.status, 200);

  const origin = new URL(cancelAddressOf(r.body.checkoutUrl)).origin;
  assert.strictEqual(origin, `http://127.0.0.1:${PORT}`,
    'cancelling must return them to the origin holding their session');
});

test('a proxy\'s forwarded host is what decides, because that is what the browser used', async () => {
  /* On Render the app never sees the customer's own host directly — it
     sees the proxy's. The original host and scheme arrive in
     x-forwarded-host and x-forwarded-proto, and those are the ones the
     browser's session is keyed to.

     This is the live case: a customer on the custom domain, an app
     listening on an internal address. Reading the socket instead of the
     forwarded host would send every paying customer to the wrong
     origin. */
  const token = await signup('proxied');

  const r = await request('/api/plans/checkout', {
    method: 'POST', token, body: { plan: 'standard' },
    headers: {
      'x-forwarded-host': 'www.hirealien.com',
      'x-forwarded-proto': 'https',
    },
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body).slice(0, 200));

  const back = returnAddressOf(r.body.checkoutUrl);
  assert.strictEqual(new URL(back).origin, 'https://www.hirealien.com',
    `behind a proxy the customer came from www.hirealien.com, but they would be sent to `
    + `${new URL(back).origin}`);
});

test('the return address is absolute, so a provider cannot resolve it against its own domain', async () => {
  /* The worse version of this fault: an empty base produced
     "/dashboard.html?welcome=1", and a relative address in a provider's
     redirect field is resolved against THE PROVIDER'S host. The
     customer is returned to Safepay after paying us. */
  const token = await signup('absolute');

  const r = await request('/api/plans/checkout', {
    method: 'POST', token, body: { plan: 'standard' },
  });
  assert.strictEqual(r.status, 200);

  const back = returnAddressOf(r.body.checkoutUrl);
  assert.match(back, /^https?:\/\//i,
    `the return address "${back}" is relative, so the customer would be returned to the payment `
    + 'provider\'s own domain instead of to us');
});

test('safepay refuses a relative return address rather than building a broken one', async () => {
  /* Checked at the source as well as through the server, because this
     is the kind of default that gets reinstated by somebody tidying up
     a "missing fallback". */
  const saved = { ...process.env };
  process.env.SAFEPAY_API_KEY = 'sec_test_public_key';
  process.env.SAFEPAY_SECRET_KEY = 'test_secret_key';
  process.env.SAFEPAY_ENVIRONMENT = 'sandbox';
  process.env.SAFEPAY_API_BASE = `http://127.0.0.1:${SAFEPAY}`;
  process.env.SAFEPAY_HOST = `http://127.0.0.1:${SAFEPAY}`;
  delete require.cache[require.resolve('../safepay')];
  const safepay = require('../safepay');

  try {
    await assert.rejects(
      () => safepay.createPlanCheckout({
        userId: 'usr_rel', planId: 'standard', amountCents: 25000,
        redirectUrl: '/dashboard.html?welcome=1',
        cancelUrl: '/pricing.html?cancelled=1',
      }),
      /absolute/i,
      'a relative return address must be refused, not passed to the provider'
    );
  } finally {
    process.env = saved;
    delete require.cache[require.resolve('../safepay')];
  }
});

/* =====================================================================
   AND THE LAST LINE OF DEFENCE, IN THE BROWSER
   ---------------------------------------------------------------------
   If a customer ever does arrive without a session, they must be told
   their payment worked and brought back to where they were going — not
   silently dropped on a login form. The "where they were going" part is
   taken from the address bar, which makes it attacker-controllable, so
   the guard on it is tested as the security control it is.
===================================================================== */
function loginDestinationWith(search) {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'website', 'js', 'app.js'), 'utf-8');
  const from = src.indexOf('function loginDestination(');
  assert.ok(from > -1, 'loginDestination must exist, or a paying customer is dumped on a bare login form');
  const fn = src.slice(from, src.indexOf('\n}\n', from) + 3);
  // eslint-disable-next-line no-new-func
  return new Function('search', `const location = { search };\n${fn}\nreturn loginDestination();`)(search);
}

test('after logging in again, a paid customer is taken back where they were going', () => {
  assert.strictEqual(loginDestinationWith('?next=billing.html%3Fpaid%3D1&reason=paid'),
    'billing.html?paid=1',
    'they must land on the page that shows what they bought');
  assert.strictEqual(loginDestinationWith(''), 'dashboard.html',
    'with nothing to go on, the dashboard is the right default');
});

test('the page returned to can never be somewhere off this site', () => {
  /* An open redirect on a login page is a phishing tool: a link that
     logs somebody into the real site and lands them on a copy of it. */
  for (const nasty of [
    'https://evil.example/steal.html',
    '//evil.example/steal.html',
    '/\\evil.example',
    'javascript:alert(1)',
    '../admin-panel.html',
    'http://127.0.0.1:1/x.html',
    'evil.example/login.html',
  ]) {
    const got = loginDestinationWith('?next=' + encodeURIComponent(nasty));
    assert.strictEqual(got, 'dashboard.html',
      `"${nasty}" was accepted as a place to send somebody after logging in, which is an open `
      + 'redirect — it would take a real login and land the customer on somebody else\'s page');
  }
});
