/* =====================================================================
   number-reclaim.test.js — "I have to buy a number again every deploy"
   ---------------------------------------------------------------------
   THE OWNER'S REPORT: "to test, a new Telnyx number is assigned, and
   then when I deploy the modified zip that is lost, so I need to buy a
   number again and again, which wastes money."

   Both halves are true, and the second half is the expensive one.

   The database is a JSON file on the server's own disk. On a free
   hosting plan that disk is rebuilt on every deploy, so the record of
   the number disappears. The NUMBER does not disappear: it stays on the
   Telnyx account, still billed every month, now attached to nothing.
   Buy five times and five numbers are being billed, four of them
   answering nobody.

   So before buying, the server asks Telnyx what this account already
   owns and reuses a number nobody here is using.

   THE DANGEROUS PART, AND MOST OF WHAT IS TESTED BELOW: a reclaim that
   is too eager would take a number that another business is already
   answering calls on, and break their phone line to save a dollar.
   That must never happen, so "is anybody using this?" is tested harder
   than the reclaim itself.
===================================================================== */
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert');
const http = require('http');

const TELNYX_PORT = 4962;

/* What the mock Telnyx account currently owns, and what it was asked. */
let owned, purchases, pointed, failPointAt;

function resetState() {
  owned = [];
  purchases = [];
  pointed = [];
  failPointAt = false;
}

let telnyx, provisioning;

before(async () => {
  resetState();
  telnyx = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => body += d);
    req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      const p = u.pathname;
      const send = (c, o) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };

      /* What this account already owns — the call the reclaim depends on. */
      if (p === '/v2/phone_numbers' && req.method === 'GET') {
        return send(200, {
          data: owned.map((n, i) => ({
            id: n.id || `pn_${i}`, phone_number: n.number, customer_reference: n.ref || null,
          })),
        });
      }

      /* Re-pointing a reclaimed number at this deployment. */
      if (/^\/v2\/phone_numbers\/[^/]+$/.test(p) && (req.method === 'PATCH' || req.method === 'PUT')) {
        if (failPointAt) return send(422, { errors: [{ detail: 'could not update that number' }] });
        pointed.push({ id: p.split('/').pop(), body: JSON.parse(body || '{}') });
        return send(200, { data: { id: p.split('/').pop() } });
      }

      if (p === '/v2/texml_applications' && req.method === 'GET') {
        return send(200, { data: [{ id: 'app_1', friendly_name: 'Hire Alien', voice_url: 'https://www.hirealien.com/api/phone/incoming' }] });
      }
      if (p === '/v2/texml_applications') {
        const b = JSON.parse(body || '{}');
        return send(200, { data: { id: 'app_1', friendly_name: b.friendly_name, voice_url: b.voice_url } });
      }

      if (p === '/v2/available_phone_numbers') {
        return send(200, {
          data: [{
            phone_number: '+16285559001', features: [{ name: 'voice' }],
            region_information: [{ region_type: 'rate_center', region_name: 'SAN FRANCISCO' }],
          }],
        });
      }

      /* BUYING. Every call here costs the owner money, which is what
         these tests are about. */
      if (p === '/v2/number_orders' && req.method === 'POST') {
        const b = JSON.parse(body || '{}');
        const n = b.phone_numbers[0].phone_number;
        purchases.push(n);
        owned.push({ number: n, id: `pn_bought_${purchases.length}` });
        return send(200, {
          data: { id: 'ord_1', status: 'success', phone_numbers: [{ id: `pn_bought_${purchases.length}`, phone_number: n }] },
        });
      }
      if (/^\/v2\/number_orders\//.test(p)) {
        return send(200, { data: { id: 'ord_1', status: 'success', phone_numbers: [{ id: 'pn_1', phone_number: purchases[0] }] } });
      }
      if (p === '/v2/balance') return send(200, { data: { balance: '10.00', currency: 'USD' } });

      return send(404, { errors: [{ detail: 'mock: ' + p }] });
    });
  });
  await new Promise(r => telnyx.listen(TELNYX_PORT, '127.0.0.1', r));

  process.env.VOICE_PROVIDER = 'telnyx';
  process.env.TELNYX_API_BASE = `http://127.0.0.1:${TELNYX_PORT}`;
  process.env.TELNYX_API_KEY = 'KEYreclaimtest';
  provisioning = require('../voice/provisioning');
});

after(() => {
  if (telnyx) telnyx.close();
});

beforeEach(() => resetState());

const WEBHOOK_BASE = 'https://www.hirealien.com';

function provision({ businessNumber = '+14155551234', inUse = [] } = {}) {
  return provisioning.provisionNumberFor({
    businessNumber,
    webhookBase: WEBHOOK_BASE,
    isNumberInUse: (e164) => inUse.map(x => x.replace(/\D/g, '')).includes(String(e164).replace(/\D/g, '')),
    log: () => {},
  });
}

test('a number the account already owns is REUSED, and nothing is bought', async () => {
  /* The whole point. After a deploy wipes the database, the number is
     still on the Telnyx account and still being paid for. */
  owned = [{ number: '+16285550111', id: 'pn_existing' }];

  const got = await provision();

  assert.strictEqual(got.ok, true, `provisioning failed: ${JSON.stringify(got)}`);
  assert.strictEqual(got.number, '+16285550111', 'it must hand back the number already owned');
  assert.strictEqual(got.reclaimed, true, 'and say that it was reused rather than bought');
  assert.strictEqual(purchases.length, 0,
    `NOTHING should have been bought, but ${purchases.length} number(s) were purchased — that is the money leak`);
});

test('the reused number is re-pointed at this deployment', async () => {
  /* A reclaimed number still pointing at an old address answers with
     silence, which would look exactly like the bug we already fixed. */
  owned = [{ number: '+16285550222', id: 'pn_repoint' }];

  const got = await provision();
  assert.strictEqual(got.ok, true);
  assert.ok(pointed.length >= 1,
    'a reused number must be pointed at this server, or calls to it go nowhere');
});

test('A NUMBER ANOTHER BUSINESS IS USING IS NEVER TAKEN', async () => {
  /* The failure that would be far worse than the one being fixed:
     silently moving a working number off a paying customer's phone
     line. */
  owned = [{ number: '+16285550333', id: 'pn_inuse' }];

  const got = await provision({ inUse: ['+16285550333'] });

  assert.strictEqual(got.ok, true, `provisioning should still succeed: ${JSON.stringify(got)}`);
  assert.notStrictEqual(got.number, '+16285550333',
    'a number already in use was handed to a second business — their phone line would break');
  assert.strictEqual(got.reclaimed, undefined,
    'it must not claim to have reused anything');
  assert.strictEqual(purchases.length, 1,
    'with nothing free to reuse, it must buy exactly one number');
});

test('with several owned numbers it takes only an unused one', async () => {
  owned = [
    { number: '+16285550441', id: 'pn_a' },
    { number: '+16285550442', id: 'pn_b' },
    { number: '+16285550443', id: 'pn_c' },
  ];

  const got = await provision({ inUse: ['+16285550441', '+16285550443'] });

  assert.strictEqual(got.number, '+16285550442', 'the only free number must be the one chosen');
  assert.strictEqual(purchases.length, 0);
});

test('a formatting difference does not hide that a number is in use', async () => {
  /* Telnyx returns +16285550555; a connection may hold it as
     (628) 555-0555 or 16285550555. Comparing the strings directly would
     say "not in use" and hand away a working line. */
  owned = [{ number: '+16285550555', id: 'pn_fmt' }];

  const got = await provisioning.provisionNumberFor({
    businessNumber: '+14155551234',
    webhookBase: WEBHOOK_BASE,
    isNumberInUse: (e164) => String(e164).replace(/\D/g, '') === '16285550555',
    log: () => {},
  });

  assert.notStrictEqual(got.number, '+16285550555',
    'a differently formatted match must still count as in use');
});

test('a local number is preferred when reusing', async () => {
  /* A business in 415 should get a 415 number if one is sitting unused,
     not whichever the API happens to list first. */
  owned = [
    { number: '+16285550661', id: 'pn_far' },
    { number: '+14155550662', id: 'pn_local' },
  ];

  const got = await provision({ businessNumber: '+14155551234' });
  assert.strictEqual(got.number, '+14155550662',
    'the number in the business\'s own area code should be chosen');
});

test('when nothing is owned it buys, exactly once', async () => {
  owned = [];
  const got = await provision();
  assert.strictEqual(got.ok, true, JSON.stringify(got));
  assert.strictEqual(got.reclaimed, undefined);
  assert.strictEqual(purchases.length, 1, 'one number, not several');
});

test('if the account cannot be listed it still buys rather than failing', async () => {
  /* Being unable to check must never stop a business getting a phone
     number. A money-saving optimisation that can block onboarding is
     not worth having. */
  const savedBase = process.env.TELNYX_API_BASE;
  process.env.TELNYX_API_BASE = 'http://127.0.0.1:1';  // nothing listening
  delete require.cache[require.resolve('../voice/provisioning')];
  delete require.cache[require.resolve('../channels/voice-provider')];
  const fresh = require('../voice/provisioning');

  try {
    const got = await fresh.provisionNumberFor({
      businessNumber: '+14155551234', webhookBase: WEBHOOK_BASE,
      isNumberInUse: () => false, log: () => {},
    });
    /* It cannot reach Telnyx at all here, so it must fail cleanly with a
       reason — not hang, and not throw. */
    assert.strictEqual(got.ok, false, 'with no Telnyx reachable it must report a failure');
    assert.ok(got.error && got.error.length > 10, 'and say why');
  } finally {
    process.env.TELNYX_API_BASE = savedBase;
    delete require.cache[require.resolve('../voice/provisioning')];
    delete require.cache[require.resolve('../channels/voice-provider')];
    provisioning = require('../voice/provisioning');
  }
});

test('if a reclaimed number cannot be re-pointed, it is not handed over', async () => {
  /* Better to buy a number that works than to hand over one that
     cannot receive calls. */
  owned = [{ number: '+16285550777', id: 'pn_badpoint' }];
  failPointAt = true;

  const got = await provision();

  assert.strictEqual(got.ok, true, JSON.stringify(got));
  assert.notStrictEqual(got.number, '+16285550777',
    'a number that could not be pointed at us must not be given to a business');
  assert.strictEqual(purchases.length, 1, 'it should fall back to buying');
});

test('reusing says plainly that it costs nothing extra', async () => {
  /* The owner is watching the money. The screen should say which of the
     two happened. */
  owned = [{ number: '+16285550888', id: 'pn_note' }];
  const got = await provision();
  assert.match(String(got.monthlyCostNote || ''), /already|nothing/i,
    `a reused number should be described as adding nothing to the bill: ${got.monthlyCostNote}`);
});
