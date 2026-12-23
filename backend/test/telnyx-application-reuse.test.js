/* =====================================================================
   telnyx-application-reuse.test.js — the stale URL that blocked buying
   ---------------------------------------------------------------------
   A business owner with an ACTIVE Telnyx account and $10 of real money
   on it could not buy a phone number. The message was:

       We could not get a phone number just now.
       Try again in a moment, or contact support.

   Trying again could never work. Every number we buy is attached to a
   TeXML application that holds our webhook address, and one called
   "Hire Alien" already existed — pointing at the OLD address, because
   PUBLIC_BACKEND_URL had been changed from hirealien.com to
   www.hirealien.com to fix a certificate error.

   The old code looked for an application whose voice_url matched
   exactly, did not find one, and tried to create a second application
   with the same name. Telnyx refuses a duplicate name. That refusal is
   not an account-level problem, so every candidate number was retried
   and the whole attempt collapsed into the generic "try again".

   These tests stand a Telnyx in place with exactly that stale
   application present, and require that a number gets bought anyway.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const http = require('http');

const { createProvider } = require('../channels/voice-provider');

/**
 * A Telnyx that behaves like the real one in the ways that matter:
 * application names are unique, and a duplicate is refused.
 */
function telnyx({ existingApps = [], refuseDuplicateName = true, refusePatch = false } = {}) {
  const state = {
    apps: existingApps.map((a, i) => ({ id: a.id || 'app_' + (i + 1), ...a })),
    orders: [],
    calls: [],
    nextId: existingApps.length + 1,
  };

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => body += d);
    req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      const p = u.pathname;
      state.calls.push(`${req.method} ${p}`);
      const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const parsed = (() => { try { return JSON.parse(body || '{}'); } catch { return {}; } })();

      if (p === '/v2/balance') return send(200, { data: { balance: '10.00', currency: 'USD' } });

      if (p === '/v2/available_phone_numbers') {
        return send(200, { data: [{ phone_number: '+16285550100', features: [{ name: 'voice' }], region_information: [] }] });
      }

      if (p === '/v2/texml_applications' && req.method === 'GET') {
        return send(200, { data: state.apps });
      }

      if (p === '/v2/texml_applications' && req.method === 'POST') {
        /* THE REAL CONSTRAINT: the name must be unique. */
        if (refuseDuplicateName && state.apps.some(a => a.friendly_name === parsed.friendly_name)) {
          return send(422, { errors: [{ detail: 'friendly_name has already been taken', code: '10007' }] });
        }
        const app = { id: 'app_' + (++state.nextId), ...parsed };
        state.apps.push(app);
        return send(200, { data: app });
      }

      const patch = p.match(/^\/v2\/texml_applications\/([\w-]+)$/);
      if (patch && req.method === 'PATCH') {
        if (refusePatch) return send(403, { errors: [{ detail: 'Insufficient permissions to update this connection' }] });
        const app = state.apps.find(a => a.id === patch[1]);
        if (!app) return send(404, { errors: [{ detail: 'not found' }] });
        Object.assign(app, parsed);
        return send(200, { data: app });
      }

      if (p === '/v2/number_orders' && req.method === 'POST') {
        /* A number must be attached to an application, or it rings
           nowhere. Refusing without one is what Telnyx effectively
           does, and asserting it here stops us "succeeding" with an
           unroutable number. */
        if (!parsed.connection_id) {
          return send(422, { errors: [{ detail: 'connection_id is required' }] });
        }
        state.orders.push(parsed);
        return send(200, {
          data: {
            id: 'ord_' + state.orders.length, status: 'success',
            phone_numbers: [{ id: 'pn_1', phone_number: parsed.phone_numbers[0].phone_number }],
            connection_id: parsed.connection_id,
          },
        });
      }

      if (p === '/v2/phone_numbers' && req.method === 'GET') {
        return send(200, { data: [{ id: 'pn_live_1', phone_number: u.searchParams.get('filter[phone_number]') || '+16285550100' }] });
      }

      return send(404, { errors: [{ detail: 'mock: ' + p }] });
    });
  });

  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ server, port: server.address().port, state })));
}

function providerFor(t) {
  const saved = process.env.TELNYX_API_BASE;
  process.env.TELNYX_API_BASE = `http://127.0.0.1:${t.port}`;
  const p = createProvider('telnyx', { apiKey: 'KEYtest123' });
  p.__restore = () => { if (saved === undefined) delete process.env.TELNYX_API_BASE; else process.env.TELNYX_API_BASE = saved; };
  return p;
}

const NEW_URL = 'https://www.hirealien.com/api/phone/incoming';
const OLD_URL = 'https://hirealien.com/api/phone/incoming';

test('an application left pointing at the old address is repointed, not duplicated', async () => {
  /* Precisely the live situation: the address moved from the apex to
     www to fix the certificate error, and the application was left
     behind. */
  const t = await telnyx({
    existingApps: [{ id: 'app_stale', friendly_name: 'Hire Alien', voice_url: OLD_URL }],
  });
  const provider = providerFor(t);

  const appId = await provider.ensureTexmlApplication(NEW_URL);

  assert.strictEqual(appId, 'app_stale', 'the existing application should be reused, not replaced');
  assert.strictEqual(t.state.apps.length, 1, 'no second application should be created');
  assert.strictEqual(t.state.apps[0].voice_url, NEW_URL,
    'the application must now point at the address we actually answer on');

  provider.__restore();
  t.server.close();
});

test('a number can be bought even though a stale application existed', async () => {
  /* The end-to-end version of the bug: with $10 and an active account,
     this used to fail with "try again in a moment". */
  const t = await telnyx({
    existingApps: [{ id: 'app_stale', friendly_name: 'Hire Alien', voice_url: OLD_URL }],
  });
  const provider = providerFor(t);

  const bought = await provider.purchaseNumber('+16285550100', {
    voiceUrl: NEW_URL, friendlyName: 'Hire Alien +14155551111',
  });

  assert.strictEqual(bought.ok, true, 'the purchase must succeed');
  assert.strictEqual(bought.number, '+16285550100');
  assert.strictEqual(t.state.orders.length, 1, 'exactly one order');
  assert.strictEqual(t.state.orders[0].connection_id, 'app_stale',
    'the number must be attached to the application, or calls reach nobody');

  provider.__restore();
  t.server.close();
});

test('the whole provisioning flow succeeds with a stale application present', async () => {
  const provisioning = require('../voice/provisioning');
  const t = await telnyx({
    existingApps: [{ id: 'app_stale', friendly_name: 'Hire Alien', voice_url: OLD_URL }],
  });

  const saved = { base: process.env.TELNYX_API_BASE, key: process.env.TELNYX_API_KEY, vp: process.env.VOICE_PROVIDER };
  process.env.TELNYX_API_BASE = `http://127.0.0.1:${t.port}`;
  process.env.TELNYX_API_KEY = 'KEYtest123';
  process.env.VOICE_PROVIDER = 'telnyx';

  try {
    const got = await provisioning.provisionNumberFor({
      businessNumber: '+14155551111',
      webhookBase: 'https://www.hirealien.com',
      log: () => {},
    });

    assert.strictEqual(got.ok, true,
      `provisioning should succeed, but failed with: ${got.error} / ${got.operatorFix || ''}`);
    assert.ok(got.number, 'a number must come back');
  } finally {
    for (const [k, v] of [['TELNYX_API_BASE', saved.base], ['TELNYX_API_KEY', saved.key], ['VOICE_PROVIDER', saved.vp]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    t.server.close();
  }
});

test('nothing is created when the application is already correct', async () => {
  const t = await telnyx({
    existingApps: [{ id: 'app_ok', friendly_name: 'Hire Alien', voice_url: NEW_URL }],
  });
  const provider = providerFor(t);

  const appId = await provider.ensureTexmlApplication(NEW_URL);
  assert.strictEqual(appId, 'app_ok');
  assert.ok(!t.state.calls.some(c => c.startsWith('POST /v2/texml_applications')),
    'an application that is already right must not be rewritten');

  provider.__restore();
  t.server.close();
});

test('with no application at all, one is created', async () => {
  const t = await telnyx({ existingApps: [] });
  const provider = providerFor(t);

  const appId = await provider.ensureTexmlApplication(NEW_URL);
  assert.ok(appId, 'an application must be created on a fresh account');
  assert.strictEqual(t.state.apps.length, 1);
  assert.strictEqual(t.state.apps[0].voice_url, NEW_URL);
  assert.strictEqual(t.state.apps[0].status_callback, 'https://www.hirealien.com/api/phone/status',
    'call progress events must come back to us too');

  provider.__restore();
  t.server.close();
});

test('if the stale application cannot be repointed, the reason says what to do', async () => {
  /* An API key without permission to update connections. The owner
     needs to know which object to delete — "try again in a moment"
     would be a lie. */
  const t = await telnyx({
    existingApps: [{ id: 'app_stale', friendly_name: 'Hire Alien', voice_url: OLD_URL }],
    refusePatch: true,
  });
  const provider = providerFor(t);

  await assert.rejects(
    () => provider.ensureTexmlApplication(NEW_URL),
    (err) => {
      assert.match(err.message, /Hire Alien/, 'name the application');
      assert.match(err.message, /TeXML Applications/i, 'say where to find it');
      assert.match(err.message, /Delete/i, 'say what to do about it');
      return true;
    });

  provider.__restore();
  t.server.close();
});

test('a name collision racing in between the list and the create is survived', async () => {
  /* Two deployments starting at once, or a failed listing. Creating
     must not be a dead end. */
  const t = await telnyx({ existingApps: [] });
  const provider = providerFor(t);

  /* Slip the application in after the list has already returned
     empty, which is what a race looks like from here. */
  const realCall = provider.call.bind(provider);
  let listed = false;
  provider.call = async (path, opts) => {
    if (!listed && path.startsWith('/texml_applications?')) {
      listed = true;
      const out = await realCall(path, opts);
      t.state.apps.push({ id: 'app_racer', friendly_name: 'Hire Alien', voice_url: OLD_URL });
      return out;
    }
    return realCall(path, opts);
  };

  const appId = await provider.ensureTexmlApplication(NEW_URL);
  assert.strictEqual(appId, 'app_racer', 'the application that won the race should be adopted');

  provider.__restore();
  t.server.close();
});
