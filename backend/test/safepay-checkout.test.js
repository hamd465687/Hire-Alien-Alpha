/* The Safepay checkout must be built the way Safepay documents it.

   It was not, and the result was a checkout page that loaded and then
   said "there was an error loading your checkout experience — unable to
   make request". Three separate faults:

     1. No payment session was created. We sent amount and currency to
        the checkout page as query parameters; the page does not take an
        amount, it takes a TRACKER created server-side first.
     2. The parameter was "env"; Safepay's own SDK sends "environment".
     3. In production the checkout page is on getsafepay.com, not on
        api.getsafepay.com where the API lives.

   This test drives a mock that behaves like the documented API and fails
   if any of the three comes back. */
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');

function startMock() {
  const seen = { session: null, headers: null, passport: 0 };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url.startsWith('/order/payments/v3')) {
        seen.session = JSON.parse(body || '{}');
        seen.headers = req.headers;
        // Safepay refuses without the merchant secret header.
        if (!req.headers['x-sfpy-merchant-secret']) {
          res.statusCode = 401; return res.end('{"status":{"message":"unauthorized"}}');
        }
        return res.end(JSON.stringify({
          data: { tracker: { token: 'track_4f7d7e2d-ee05-44e3-81b7-6f6f2cca9727', state: 'TRACKER_STARTED' } },
          status: { errors: [], message: 'success' },
        }));
      }
      if (req.url.startsWith('/client/passport/v1/token')) {
        seen.passport += 1;
        return res.end(JSON.stringify({ data: 'xnTyRgITVcHlyeKT2cf59_e836PouieQ6xPpuQiwFXD8M6HoJ283EP_zta2SKkm6B_IFNGEBmg==' }));
      }
      res.statusCode = 404; res.end('{}');
    });
  });
  return new Promise((resolve) => server.listen(0, () => resolve({ server, port: server.address().port, seen })));
}

test('a plan checkout creates a payment session and links to it', async () => {
  const { server, port, seen } = await startMock();
  const env = { ...process.env };
  process.env.SAFEPAY_HOST = `http://127.0.0.1:${port}`;
  process.env.SAFEPAY_API_KEY = 'sec_public_key_for_tests';
  process.env.SAFEPAY_SECRET_KEY = 'secret_key_for_tests';
  process.env.SAFEPAY_ENVIRONMENT = 'sandbox';
  delete require.cache[require.resolve('../safepay')];
  const safepay = require('../safepay');

  try {
    const out = await safepay.createPlanCheckout({
      userId: 'usr_1', planId: 'pro', amountCents: 45000,
      redirectUrl: 'https://example.com/ok', cancelUrl: 'https://example.com/no',
    });

    // 1. a payment session was created, with the right shape
    assert.ok(seen.session, 'no payment session was created — the checkout page would have nothing to load');
    assert.strictEqual(seen.session.amount, 45000, 'the amount belongs in the session, in the lowest denomination');
    assert.strictEqual(seen.session.currency, 'USD');
    assert.strictEqual(seen.session.mode, 'payment');
    assert.strictEqual(seen.session.intent, 'CYBERSOURCE');
    assert.strictEqual(seen.session.merchant_api_key, 'sec_public_key_for_tests',
      'the PUBLIC key goes in the body; the secret goes in the header');
    assert.strictEqual(seen.headers['x-sfpy-merchant-secret'], 'secret_key_for_tests');

    // 2. the URL carries the tracker and Safepay's parameter names
    const url = new URL(out.checkoutUrl);
    assert.ok(url.pathname.endsWith('/embedded/'), 'checkout lives at /embedded/');
    assert.strictEqual(url.searchParams.get('tracker'), 'track_4f7d7e2d-ee05-44e3-81b7-6f6f2cca9727');
    assert.ok(url.searchParams.get('tbt'), 'the authentication token must be on the URL');
    assert.strictEqual(url.searchParams.get('environment'), 'sandbox',
      'Safepay reads "environment", not "env"');
    assert.strictEqual(url.searchParams.get('source'), 'hosted');
    assert.strictEqual(url.searchParams.get('order_id'), out.orderId);

    // 3. an amount on the URL means the old, broken shape
    assert.strictEqual(url.searchParams.get('amount'), null,
      'the checkout page takes a tracker, never a raw amount');
  } finally {
    server.close();
    process.env = env;
    delete require.cache[require.resolve('../safepay')];
  }
});

test('the production checkout page is not on the API host', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'safepay.js'), 'utf8');
  assert.ok(/production: 'https:\/\/getsafepay\.com\/embedded\/'/.test(src),
    'production checkout is getsafepay.com/embedded/, not api.getsafepay.com');
  assert.ok(/sandbox: 'https:\/\/sandbox\.api\.getsafepay\.com\/embedded\/'/.test(src));
});

test('a missing public key is explained, not guessed at', async () => {
  const { server, port } = await startMock();
  const env = { ...process.env };
  process.env.SAFEPAY_HOST = `http://127.0.0.1:${port}`;
  process.env.SAFEPAY_SECRET_KEY = 'secret_key_for_tests';
  delete process.env.SAFEPAY_API_KEY;
  delete require.cache[require.resolve('../safepay')];
  const safepay = require('../safepay');
  try {
    await assert.rejects(
      () => safepay.createPlanCheckout({ userId: 'u', planId: 'pro', amountCents: 45000 }),
      /SAFEPAY_API_KEY/,
      'the error must name the missing variable'
    );
  } finally {
    server.close(); process.env = env;
    delete require.cache[require.resolve('../safepay')];
  }
});
