/* =====================================================================
   carrier-trial-account.test.js — the $5 that cannot be spent
   ---------------------------------------------------------------------
   A customer had added no money to Telnyx. The portal showed a $5
   promotional trial credit, which looks exactly like money. Telnyx
   refused every number purchase, and our software answered:

       We could not get a phone number just now.
       Try again in a moment, or contact support.

   Trying again could never have worked. Telnyx had stated its reason
   on every single attempt and we were logging it and throwing it away,
   so the one fact that mattered reached nobody.

   These tests stand a Telnyx in place that refuses the way a trial
   account refuses, and assert that the reason survives all the way out
   to the caller — and that we stop retrying once the refusal is about
   the account rather than the number.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const http = require('http');

const provisioning = require('../voice/provisioning');

/* Counts every call, so "did we hammer it twenty times" is a question
   the test can answer. */
function carrier({ refusal, status = 422, stock = true }) {
  const calls = { search: 0, purchase: 0, app: 0 };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => body += d);
    req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      const p = u.pathname;
      const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

      if (p === '/v2/available_phone_numbers') {
        calls.search++;
        if (!stock) return send(200, { data: [] });
        const ndc = u.searchParams.get('filter[national_destination_code]');
        const base = ndc ? `+1${ndc}555` : '+1628555';
        /* Several candidates, so a retry loop has something to loop
           over and the "stop early" assertion means something. */
        return send(200, {
          data: [0, 1, 2, 3, 4].map(i => ({
            phone_number: `${base}0${100 + i}`,
            features: [{ name: 'voice' }],
            region_information: [],
          })),
        });
      }
      if (p === '/v2/texml_applications' && req.method === 'GET') { calls.app++; return send(200, { data: [] }); }
      if (p === '/v2/texml_applications') { calls.app++; return send(200, { data: { id: 'app_1' } }); }

      if (p === '/v2/number_orders' && req.method === 'POST') {
        calls.purchase++;
        /* Telnyx's shape: a list of errors, each with a detail. */
        return send(status, { errors: [{ detail: refusal, code: '10015' }] });
      }
      if (p === '/v2/balance') return send(200, { data: { balance: '5.00', currency: 'USD' } });
      return send(404, { errors: [{ detail: 'mock: ' + p }] });
    });
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ server, port: server.address().port, calls })));
}

async function provisionAgainst(c, env = {}) {
  const saved = { ...process.env };
  process.env.VOICE_PROVIDER = 'telnyx';
  process.env.TELNYX_API_KEY = 'KEYtrialtest123';
  process.env.TELNYX_API_BASE = `http://127.0.0.1:${c.port}`;
  Object.assign(process.env, env);
  try {
    return await provisioning.provisionNumberFor({
      businessNumber: '+14155551111',
      webhookBase: 'https://example.com',
      log: () => {},
    });
  } finally {
    for (const k of ['VOICE_PROVIDER', 'TELNYX_API_KEY', 'TELNYX_API_BASE']) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    }
  }
}

test('a trial account is told it is a trial account, not told to try again', async () => {
  /* Telnyx's wording for an account that has not been verified and is
     still on promotional credit. */
  const c = await carrier({ refusal: 'Your account is not permitted to purchase phone numbers until it has been verified.' });
  const got = await provisionAgainst(c);
  c.server.close();

  assert.strictEqual(got.ok, false);
  assert.strictEqual(got.code, 'carrier_account_not_verified',
    `a verification refusal must be classified as one, got "${got.code}"`);

  /* The customer's message stays calm and names no provider — they did
     nothing wrong and Telnyx is not their supplier. */
  assert.ok(!/telnyx/i.test(got.error), 'the customer message must not name the carrier');
  assert.ok(!/try again/i.test(got.error),
    'never tell someone to try again when trying again cannot work');

  /* The operator's message carries the carrier's own words, because
     that is what a support search needs, plus what to do. */
  assert.match(got.operatorFix, /not permitted to purchase/i, "the carrier's own wording must survive");
  assert.match(got.operatorFix, /trial/i);
  assert.match(got.operatorFix, /verif/i);
  assert.match(got.operatorFix, /Billing/i, 'say where to add funds');
  assert.match(got.operatorFix, /promotional credit|cannot be spent/i,
    'the $5 that is not spendable money is the whole misunderstanding — say it');
  assert.strictEqual(got.providerError, 'Your account is not permitted to purchase phone numbers until it has been verified.');
});

test('an account-level refusal stops after one attempt instead of trying every number', async () => {
  const c = await carrier({ refusal: 'Account is not verified and may not purchase numbers.' });
  const got = await provisionAgainst(c);
  const purchases = c.calls.purchase;
  c.server.close();

  assert.strictEqual(got.ok, false);
  /* Five candidates were offered. Hammering all five — twice, once per
     area-code attempt — is ten identical refusals and ten more seconds
     of a customer watching a spinner. */
  assert.strictEqual(purchases, 1,
    `an account-level refusal must stop immediately, but ${purchases} purchases were attempted`);
});

test('a number taken a moment ago IS retried, because the next one may work', async () => {
  /* The opposite case, and the reason the early exit has to be
     selective rather than "give up on any error". */
  const c = await carrier({ refusal: 'That phone number is no longer available.', status: 409 });
  const got = await provisionAgainst(c);
  const purchases = c.calls.purchase;
  c.server.close();

  assert.strictEqual(got.ok, false);
  assert.ok(purchases > 1,
    'a number-specific refusal must move on to the next candidate, not abandon the setup');
  assert.strictEqual(got.code, 'none_available',
    'genuine unavailability is the one case where "try again" is honest');
});

test('no funds is distinguished from not verified', async () => {
  const c = await carrier({ refusal: 'Insufficient balance to complete this purchase.' });
  const got = await provisionAgainst(c);
  c.server.close();

  assert.strictEqual(got.code, 'carrier_no_funds');
  assert.match(got.operatorFix, /Billing/i);
  /* Even here the trial credit is worth mentioning, because someone
     looking at "$5.00" and being told to add funds will reasonably ask
     why the five dollars do not count. */
  assert.match(got.operatorFix, /trial credit is not spendable|promotional/i);
});

test('documents required is its own answer, not "try again"', async () => {
  const c = await carrier({ refusal: 'Address documentation is required for this regulatory region.' });
  const got = await provisionAgainst(c);
  c.server.close();

  assert.strictEqual(got.code, 'carrier_documents_required');
  assert.match(got.operatorFix, /document/i);
});

test('an empty search still explains itself rather than blaming stock', async () => {
  /* Telnyx returns an empty list rather than an error when an account
     is not allowed to buy, so "no numbers available" is usually not
     about stock at all. Saying so is the difference between waiting for
     inventory that was never the problem and going to fix the account. */
  const c = await carrier({ refusal: 'unused', stock: false });
  const got = await provisionAgainst(c);
  c.server.close();

  assert.strictEqual(got.ok, false);
  assert.ok(got.operatorFix, 'an empty result must still carry a diagnosis');
  assert.match(got.operatorFix, /funding or verification|no available/i);
});

test('a missing carrier key is still reported as a missing key', async () => {
  /* The new classification must not swallow the plainest case. */
  const saved = process.env.TELNYX_API_KEY;
  delete process.env.TELNYX_API_KEY;
  process.env.VOICE_PROVIDER = 'telnyx';
  try {
    const got = await provisioning.provisionNumberFor({
      businessNumber: '+14155551111', webhookBase: 'https://example.com', log: () => {},
    });
    assert.strictEqual(got.ok, false);
    assert.strictEqual(got.code, 'not_configured');
    assert.match(got.error, /TELNYX_API_KEY/);
  } finally {
    if (saved === undefined) delete process.env.TELNYX_API_KEY; else process.env.TELNYX_API_KEY = saved;
  }
});
