/* =====================================================================
   the-paddle-checkout-actually-opens.test.js
   ---------------------------------------------------------------------
   "On the billing page, click Pay on any plan and nothing happens. No
    page opens, no Paddle page."

   Nothing happened because nothing could. Two faults, and the first
   one is mine from the round that shipped Paddle.

   FAULT 1 — PADDLE HAS NO HOSTED CHECKOUT PAGE.

   This is the thing I got wrong. Paddle Billing does not host a
   payment page you can redirect somebody to. The checkout.url that
   comes back from POST /transactions is YOUR OWN default payment link
   with ?_ptxn=txn_... appended, and the payment form only appears
   because Paddle.js, loaded on YOUR page, sees that parameter and
   opens an overlay.

   I passed `billing.html?paid=1` as that page. So Paddle handed back
   a link to the billing page, the browser went there, billing.html
   does not load Paddle.js — and the customer stared at the same page
   they started on. Exactly "nothing happens".

   Worse, the ?paid=1 on it made the page immediately try to confirm a
   payment that had not been made.

   AND MY TEST WAS KINDER THAN REALITY.

   The acceptance test for this asserted the URL matched /_ptxn=txn_/.
   It did. It was a perfectly well-formed link to a page that could
   not take a payment. A test that checks the shape of a URL and never
   asks whether the page at the other end can do anything is the kind
   that passes while the product is dead, which is this project's
   oldest lesson and I repeated it.

   FAULT 2 — THE POLICY WOULD HAVE BLOCKED IT ANYWAY.

   Even with a correct page, the Content-Security-Policy allows
   scripts from 'self' only. Paddle.js is served from cdn.paddle.com
   and its overlay is an iframe from buy.paddle.com, so both would
   have been blocked with nothing on screen to say so — the same shape
   as the script-src-attr fault that once silently stopped the wizard's
   Create button.
   ===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const os = require('os');
const fs = require('fs');
const net = require('net');
const { spawn } = require('child_process');

const SITE = path.join(__dirname, '..', '..', 'website');
const DB_FILE = path.join(os.tmpdir(), `paddle-opens-${process.pid}.json`);

let chromium = null;
try { ({ chromium } = require('playwright')); } catch { /* skipped below */ }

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
let child = null;

function get(pathname, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: PORT, path: pathname, method: 'GET',
      headers: { Host: 'www.example.com', 'X-Forwarded-Proto': 'https', ...headers },
    }, (res) => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: data }));
    });
    req.on('error', reject);
    req.end();
  });
}

before(async () => {
  PORT = await freePort();
  child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT),
      DB_FILE,
      NODE_ENV: 'production',
      JWT_SECRET: 'paddle-opens-secret-0123456789abcdef',
      ENCRYPTION_KEY: '0123456789abcdef'.repeat(4),
      ADMIN_KEY: 'paddle-opens-admin-key-long-enough',
      CHANNEL_SECRET_KEY: 'ccvault_' + 'v'.repeat(40),
      PUBLIC_BACKEND_URL: `https://www.example.com`,
      PADDLE_API_KEY: 'pdl_sdbx_apikey_test',
      PADDLE_WEBHOOK_SECRET: 'pdl_ntfset_test',
      PADDLE_CLIENT_TOKEN: 'test_clienttoken_abc',
      PADDLE_ENVIRONMENT: 'sandbox',
      PADDLE_PRICE_STANDARD: 'pri_standard_0002',
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 80; i += 1) {
    await sleep(250);
    if (child.exitCode !== null) throw new Error('the server under test exited while starting');
    try { if ((await get('/health')).status === 200) return; } catch { /* not yet */ }
  }
  throw new Error('the server under test did not start');
});

after(() => {
  if (child) child.kill('SIGKILL');
  try { fs.unlinkSync(DB_FILE); } catch { /* gone */ }
});

/* =====================================================================
   1. THERE IS A PAGE THAT CAN ACTUALLY OPEN A CHECKOUT
===================================================================== */
test('THERE IS A CHECKOUT PAGE, AND IT LOADS PADDLE.JS', () => {
  const file = path.join(SITE, 'checkout.html');
  assert.ok(fs.existsSync(file),
    'There is no checkout page. Paddle hosts no payment page of its own: the link it returns '
    + 'points at a page on OUR domain, and the payment form only appears because Paddle.js on '
    + 'that page sees the ?_ptxn= parameter. With no such page the customer is sent somewhere '
    + 'that cannot take a payment, which is exactly what "nothing happens" looks like.');

  const page = fs.readFileSync(file, 'utf8');
  assert.match(page, /cdn\.paddle\.com\/paddle\/v2\/paddle\.js/,
    'the checkout page must load Paddle.js, or there is nothing to open the form');
  assert.match(page, /_ptxn/,
    'it must read the transaction id Paddle puts in the URL');
  assert.match(page, /Checkout\.open|Paddle\.Checkout/,
    'and it must actually open the checkout with it');
  assert.match(page, /Environment\.set/,
    'and it must switch to the sandbox environment when that is what is configured, or a '
    + 'sandbox transaction id is handed to the live checkout and refused');
});

/* =====================================================================
   2. AND THE CUSTOMER IS SENT TO IT, NOT BACK TO THE BILLING PAGE
   ---------------------------------------------------------------------
   The fault itself. The page we name as the payment link is the page
   the customer lands on.
===================================================================== */
test('THE PAYMENT LINK WE GIVE PADDLE IS THE CHECKOUT PAGE', () => {
  const routes = fs.readFileSync(path.join(__dirname, '..', 'routes', 'plans.js'), 'utf8');
  /* The whole call, not a fixed number of characters from the start of
     it: a comment added above the argument pushed it out of the window
     and the check stopped looking at the line it exists for. */
  const at = routes.indexOf('createPlanCheckout({');
  const call = routes.slice(at, routes.indexOf('});', at));

  assert.ok(!/redirectUrl:\s*base \+ '\/billing\.html/.test(call),
    'The page handed to Paddle as the payment link is billing.html, which does not load '
    + 'Paddle.js. Paddle appends ?_ptxn= to it and the customer is sent back to the page they '
    + 'were already on, where nothing opens. This is the reported fault.');

  assert.match(call, /checkout\.html/,
    'it must be the checkout page, which is the one that can open a payment form');
});

/* =====================================================================
   3. AND THE POLICY LETS PADDLE LOAD
   ---------------------------------------------------------------------
   Served, not read off a config object: what matters is the header the
   browser actually gets.
===================================================================== */
test('THE CONTENT-SECURITY-POLICY ALLOWS PADDLE.JS AND ITS OVERLAY', async () => {
  const res = await get('/checkout.html');
  assert.strictEqual(res.status, 200, 'the checkout page must be served');

  const csp = res.headers['content-security-policy'] || '';
  assert.ok(csp, 'there should still be a policy — this must not be fixed by removing it');

  const directive = (name) => {
    const m = csp.match(new RegExp(name + "([^;]*)"));
    return m ? m[1] : '';
  };

  assert.match(directive('script-src'), /cdn\.paddle\.com/,
    'Paddle.js is served from cdn.paddle.com and the policy allows scripts from \'self\' only, '
    + 'so the browser blocks it before it runs. Nothing appears on screen to say so — the same '
    + 'shape as the script-src-attr fault that once stopped the wizard\'s Create button.');

  const frame = directive('frame-src') || directive('default-src');
  assert.match(frame, /buy\.paddle\.com/,
    'the payment form is an iframe from buy.paddle.com (sandbox-buy.paddle.com in sandbox). '
    + 'frame-src falls back to default-src \'self\', which blocks it.');
  assert.match(frame, /sandbox-buy\.paddle\.com/,
    'and the sandbox host too, which is what is being tested with right now');

  assert.match(directive('connect-src'), /paddle\.com/,
    'Paddle.js calls its own API from the page; connect-src \'self\' blocks that');
  assert.match(directive('style-src'), /paddle\.com/,
    'Paddle.js injects its overlay stylesheet from its CDN; without this the form opens at '
    + 'the default iframe size and looks broken');
});

/* =====================================================================
   4. AND THE PAGE REALLY DOES OPEN THE CHECKOUT, IN A BROWSER
   ---------------------------------------------------------------------
   Everything above is text. This is the part that asks whether the
   page works: Paddle.js is replaced by a stub that records what it was
   asked to do, under the site's own real policy.
===================================================================== */
const when = chromium ? test : (name) => test(name, { skip: 'no browser available' }, () => {});

when('THE CHECKOUT PAGE OPENS THE PAYMENT FORM FOR THE TRANSACTION IN THE URL', async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const violations = [];
  page.on('console', m => { if (/Content Security Policy|Refused to/i.test(m.text())) violations.push(m.text()); });

  /* Paddle's real CDN is not reachable from here, so the loader is
     answered with a stub that records the calls. The site's own policy
     header is still the real one, served by the real server. */
  await ctx.route('**/cdn.paddle.com/**', route => route.fulfill({
    status: 200,
    contentType: 'application/javascript',
    body: `window.__paddle = { calls: [] };
           window.Paddle = {
             Environment: { set: (e) => window.__paddle.calls.push(['Environment.set', e]) },
             Initialize: (o) => window.__paddle.calls.push(['Initialize', o && o.token]),
             Checkout: { open: (o) => window.__paddle.calls.push(['Checkout.open', o]) },
           };
           window.dispatchEvent(new Event('paddle-stub-ready'));`,
  }));

  await ctx.route('**/api/billing/paddle/config', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ configured: true, clientToken: 'test_clienttoken_abc', environment: 'sandbox' }),
  }));

  try {
    await page.goto(`http://127.0.0.1:${PORT}/checkout.html?_ptxn=txn_01hv4abcdef`,
      { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1200);

    const calls = await page.evaluate(() => (window.__paddle && window.__paddle.calls) || []);
    const names = calls.map(c => c[0]);

    assert.ok(names.includes('Initialize'),
      `Paddle.js was never initialised, so no checkout can open. Calls seen: ${JSON.stringify(calls)}`);
    assert.ok(names.includes('Environment.set'),
      'the sandbox environment was never set, so a sandbox transaction goes to the live checkout');

    const open = calls.find(c => c[0] === 'Checkout.open');
    assert.ok(open, `the payment form was never opened. Calls seen: ${JSON.stringify(calls)}`);
    assert.strictEqual(open[1] && open[1].transactionId, 'txn_01hv4abcdef',
      'it must open the checkout for the transaction Paddle named in the URL');

    assert.deepStrictEqual(violations, [],
      `the page's own policy blocked something: ${violations.join(' | ')}`);
  } finally {
    await ctx.close();
    await browser.close();
  }
});

/* =====================================================================
   5. AND SOMEBODY ARRIVING WITH NO TRANSACTION IS NOT LEFT STARING
   ---------------------------------------------------------------------
   The page is a real URL on a real site, so people will reach it by
   accident — a bookmark, a back button, a refused payment.
===================================================================== */
when('AND ARRIVING AT THE CHECKOUT PAGE WITH NOTHING TO PAY FOR SAYS SO', async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await ctx.route('**/cdn.paddle.com/**', route => route.fulfill({
    status: 200, contentType: 'application/javascript',
    body: 'window.Paddle = { Environment:{set(){}}, Initialize(){}, Checkout:{ open(){} } };',
  }));
  try {
    await page.goto(`http://127.0.0.1:${PORT}/checkout.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(800);
    const text = await page.evaluate(() => document.body.innerText);
    /* Twenty characters of writing, not twenty letters in a row: the
       first spelling of this demanded one unbroken word and failed on
       a perfectly good sentence. */
    assert.ok(text.trim().length > 20,
      `a page reached with no transaction must say something, not sit blank: "${text.trim()}"`);
    assert.match(text, /billing|plan|payment/i,
      `and point the person back somewhere useful: "${text.slice(0, 160)}"`);
  } finally {
    await ctx.close();
    await browser.close();
  }
});
