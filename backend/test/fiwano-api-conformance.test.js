/* =====================================================================
   fiwano-api-conformance.test.js
   ---------------------------------------------------------------------
   Three field-name guesses in this integration reached a live, paying
   deployment, one after another:

     1. the subscription reply was read as if available_slots held
        numbers, when it holds objects — a paid Starter plan was
        reported as having no slots;
     2. a `plan` field was invented, where theirs is `tier` — hence a
        message reading "(current plan)";
     3. POST /redirects was sent { redirect_uri }, where their schema
        requires { uri_pattern } — connecting failed outright with
        "uri_pattern: Field required".

   Each was found by the owner, in production, after paying. A guessed
   field name fails nowhere else: their API is the only thing that
   checks it, and a mock written from the same guess agrees with the
   bug. That is exactly what happened — the suite passed while the
   product did not work.

   So this file holds Fiwano's PUBLISHED SCHEMA as data, transcribed
   from their OpenAPI document, and validates every request this
   product makes against it: required fields present, no unknown
   fields, types right, documented limits respected. It fails on a
   field that is missing, misspelled, or invented.

   Updating this file means reading their spec again — which is the
   point. It is not a restatement of the code; it is the contract the
   code has to meet.

   Source: https://fiwano.com/api/v1/openapi.json
===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const crypto = require('crypto');

const PORT = 4899;
const API_KEY = 'mip_live_conformance_key';

/* ---------------------------------------------------------------------
   THEIR SCHEMA, as published. Transcribed, not inferred.
--------------------------------------------------------------------- */
const SCHEMA = {
  'POST /redirects': {
    required: { uri_pattern: 'string' },
    optional: {},
    limits: { uri_pattern: 500 },
    note: 'HTTPS only. Prefer an exact URI. Wildcards allowed in path, query, '
        + 'or as a whole left-most hostname label.',
  },
  'POST /channels/setup-url': {
    required: { channel_type: 'string', redirect_uri: 'string' },
    optional: {},
    limits: { redirect_uri: 500 },
    patterns: { channel_type: /^(whatsapp|instagram|facebook)$/ },
  },
  'POST /channels/exchange-code': {
    required: { code: 'string' },
    optional: {
      webhook_url: 'string', webhook_secret: 'string',
      webhook_events: 'array', echo_statuses: 'boolean',
    },
    limits: { webhook_url: 500, webhook_secret: 64 },
  },
  'PATCH /channels/{id}': {
    required: {},
    optional: {
      webhook_url: 'string', webhook_secret: 'string',
      webhook_events: 'array', echo_statuses: 'boolean', subscription_id: 'string',
    },
    limits: { webhook_url: 500, webhook_secret: 64, subscription_id: 16 },
  },
  'POST /messages/send': {
    required: { channel_id: 'string', recipient: 'string', text: 'string' },
    optional: {},
    limits: { recipient: 100 },
    minLengths: { text: 1 },
  },
};

const violations = [];
const bodiesSeen = {};

/* What Fiwano currently has whitelisted. Mutable, so a test can set up
   "already registered" without restarting the server — closing one and
   relistening on the same port let a keep-alive socket reach the OLD
   server, and the lookup silently read the wrong list. */
let redirectList = [];
let postedRedirects = [];
let reconnectMode = false;   // the Meta account is already one of our channels
let patchFails = false;
const patched = [];

function validate(key, body) {
  const spec = SCHEMA[key];
  if (!spec) return;                       // an endpoint with no request body
  bodiesSeen[key] = body;

  for (const [field, type] of Object.entries(spec.required)) {
    if (!(field in body)) {
      violations.push(`${key}: missing required field "${field}" — Fiwano answers `
        + `"${field}: Field required" and the connection fails`);
      continue;
    }
    const actual = Array.isArray(body[field]) ? 'array' : typeof body[field];
    if (actual !== type) violations.push(`${key}: "${field}" should be ${type}, got ${actual}`);
  }

  for (const field of Object.keys(body)) {
    if (!(field in spec.required) && !(field in (spec.optional || {}))) {
      violations.push(`${key}: sent "${field}", which is not in their schema — `
        + 'if this replaces a required field, the call fails');
    }
  }

  for (const [field, max] of Object.entries(spec.limits || {})) {
    if (typeof body[field] === 'string' && body[field].length > max) {
      violations.push(`${key}: "${field}" is ${body[field].length} characters, over their limit of ${max}`);
    }
  }
  for (const [field, min] of Object.entries(spec.minLengths || {})) {
    if (typeof body[field] === 'string' && body[field].length < min) {
      violations.push(`${key}: "${field}" is shorter than their minimum of ${min}`);
    }
  }
  for (const [field, rx] of Object.entries(spec.patterns || {})) {
    if (typeof body[field] === 'string' && !rx.test(body[field])) {
      violations.push(`${key}: "${field}" is "${body[field]}", which does not match ${rx}`);
    }
  }
}

/* A Fiwano that answers in their documented shapes and validates every
   request against the schema above. */
let server;
function start() {
  server = http.createServer((req, res) => {
    let b = '';
    req.on('data', d => b += d);
    req.on('end', () => {
      const send = (c, o) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      const u = new URL(req.url, 'http://x');
      const route = u.pathname.replace(/^\/api\/v1/, '');
      let body = {}; if (b) { try { body = JSON.parse(b); } catch { /* ignore */ } }

      if (req.headers['x-api-key'] !== API_KEY) return send(401, { error: 'invalid api key' });

      validate(`${req.method} ${route}`, body);

      if (route === '/redirects' && req.method === 'GET') {
        return send(200, { redirects: redirectList });
      }
      if (route === '/redirects' && req.method === 'POST') {
        /* Their real behaviour, which is how bug 3 surfaced: a missing
           uri_pattern is a 422 naming the field. */
        if (!body.uri_pattern) {
          return send(422, [{ type: 'missing', loc: ['body', 'uri_pattern'], msg: 'Field required', input: body }]);
        }
        postedRedirects.push(body.uri_pattern);
        return send(201, { id: 'rd_' + postedRedirects.length, uri_pattern: body.uri_pattern });
      }
      if (route === '/channels/setup-url' && req.method === 'POST') {
        return send(200, {
          setup_url: 'https://fiwano.test/consent/abc',
          session_id: 'sess_abc',
          expires_at: new Date(Date.now() + 600000).toISOString(),
        });
      }
      if (route === '/channels/exchange-code' && req.method === 'POST') {
        if (reconnectMode) {
          /* Their documented reconnect: the existing channel id, and
             webhook_secret null because they keep the old secret. */
          return send(200, {
            channel_id: 'fwc_1', channel_type: 'whatsapp', name: "Maria's Pizza",
            webhook_url: null, webhook_secret: null, webhook_events: null, echo_statuses: false,
          });
        }
        return send(200, {
          channel_id: 'fwc_1', channel_type: 'whatsapp', name: "Maria's Pizza",
          phone_number_id: 'PN_1', phone_number: '+15550100',
          webhook_url: body.webhook_url || null,
          webhook_secret: body.webhook_secret || null,
          webhook_events: body.webhook_events || null,
          echo_statuses: false,
        });
      }
      if (route === '/messages/send' && req.method === 'POST') {
        return send(200, { success: true, message_id: 'wamid.1', status: 'sent' });
      }
      if (route === '/subscriptions') {
        return send(200, {
          subscriptions: [{
            id: 'sub_1', status: 'active', source: 'paddle', tier: 'starter',
            starts_at: '2026-10-30T00:00:00Z', expires_at: '2026-11-30T00:00:00Z',
            auto_renew: true, assigned_channels: {},
          }],
          total: 1, active_total: 1,
          available_slots: {
            whatsapp: { total: 1, starter: 1, pro: 0 },
            instagram: { total: 1, starter: 1, pro: 0 },
            facebook: { total: 1, starter: 1, pro: 0 },
          },
        });
      }
      if (/^\/channels\/[^/]+$/.test(route) && req.method === 'PATCH') {
        validate('PATCH /channels/{id}', body);
        patched.push({ id: route.split('/').pop(), body });
        if (patchFails) return send(422, [{ type: 'value_error', loc: ['body', 'webhook_secret'], msg: 'refused' }]);
        return send(200, {
          id: route.split('/').pop(),
          webhook_url: body.webhook_url || null,
          webhook_secret: body.webhook_secret || null,
          webhook_events: body.webhook_events || null,
        });
      }
      if (/^\/channels\/[^/]+$/.test(route) && req.method === 'DELETE') return send(200, {});
      if (route === '/channels' && req.method === 'GET') {
        /* THEIR DOCUMENTED ChannelOut, which uses `id` — NOT
           `channel_id`. The previous version of this mock returned an
           empty list, so the shape was never exercised and a real
           field-name mismatch went unnoticed: every healthy channel
           read as missing, which would send an owner reconnecting and
           spending a paid slot to fix nothing. */
        return send(200, {
          channels: [{
            id: 'fwc_1', channel_type: 'whatsapp', name: "Maria's Pizza",
            is_active: true, health: { status: 'ok', reason: null, since: null },
            phone_number_id: 'PN_1', phone_number: '+15550100',
            webhook_url: 'https://hirealien.com/api/channels/fiwano/webhook',
            has_webhook_secret: true, webhook_events: ['message.received'],
            subscription: { id: 'sub_1', status: 'active', tier: 'starter' },
          }],
          total: 1,
        });
      }

      return send(404, { error: route });
    });
  });
  return new Promise(r => server.listen(PORT, '127.0.0.1', r));
}

let fiwano;
before(async () => {
  await start();
  process.env.FIWANO_API_KEY = API_KEY;
  process.env.FIWANO_API_BASE = `http://127.0.0.1:${PORT}/api/v1`;
  fiwano = require('../channels/fiwano');
});
after(() => { if (server) server.close(); });

/* =====================================================================
   EVERY CALL THIS PRODUCT MAKES, CHECKED AGAINST THEIR SCHEMA
===================================================================== */

test('registering our return address uses uri_pattern, as their schema requires', async () => {
  /* The bug the owner hit: this sent redirect_uri, and Fiwano replied
     "uri_pattern: Field required". */
  violations.length = 0;
  const r = await fiwano.ensureRedirect('https://hirealien.com/api/channels/fiwano/connected');
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(violations, [], violations.join('\n  '));

  const sent = bodiesSeen['POST /redirects'];
  assert.ok(sent, 'a redirect should have been registered');
  assert.strictEqual(sent.uri_pattern, 'https://hirealien.com/api/channels/fiwano/connected',
    'the address must be sent as uri_pattern');
  assert.ok(!('redirect_uri' in sent),
    'redirect_uri is not a field of this endpoint — sending it is what failed');
});

test('an existing redirect is recognised by uri_pattern, not re-added', async () => {
  /* The list used to be read as r.redirect_uri, which is always
     undefined, so every single connect re-registered the same address. */
  const uri = 'https://hirealien.com/api/channels/fiwano/connected';
  redirectList = [{ id: 'rd_1', uri_pattern: uri, created_at: null }];
  postedRedirects = [];
  try {
    const r = await fiwano.ensureRedirect(uri);
    assert.strictEqual(r.added, false,
      'an address already whitelisted must not be registered again');
    assert.deepStrictEqual(postedRedirects, [],
      'nothing should have been posted');
  } finally {
    redirectList = [];
  }
});

test('a wildcard pattern already covering us is honoured', async () => {
  /* Their spec allows wildcards in the path, the query, or as a whole
     left-most hostname label, so an operator may have registered one
     by hand rather than an exact address. */
  const uri = 'https://hirealien.com/api/channels/fiwano/connected';
  for (const pattern of ['https://hirealien.com/*', 'https://*.hirealien.com/*']) {
    redirectList = [{ id: 'rd_w', uri_pattern: pattern }];
    postedRedirects = [];
    try {
      const r = await fiwano.ensureRedirect(uri);
      if (pattern === 'https://hirealien.com/*') {
        assert.strictEqual(r.added, false, `${pattern} covers ${uri}`);
        assert.deepStrictEqual(postedRedirects, []);
      }
      /* A hostname-label wildcard does NOT cover the bare apex domain,
         so registering the exact address there is correct. */
    } finally {
      redirectList = [];
    }
  }
});

test('a non-HTTPS return address is refused by us, with our own words', async () => {
  /* Their spec is HTTPS-only. Letting it through produces a validation
     error about a field name, which tells the owner nothing. */
  await assert.rejects(
    () => fiwano.ensureRedirect('http://hirealien.com/api/channels/fiwano/connected'),
    (e) => {
      assert.strictEqual(e.code, 'fiwano_redirect_not_https');
      assert.match(e.message, /HTTPS/);
      return true;
    });
});

test('asking for a setup URL matches their schema exactly', async () => {
  violations.length = 0;
  const out = await fiwano.setupUrl({
    channelId: 'messenger',
    redirectUri: 'https://hirealien.com/api/channels/fiwano/connected',
  });
  assert.ok(out.setupUrl && out.sessionId, JSON.stringify(out));
  assert.deepStrictEqual(violations, [], violations.join('\n  '));

  const sent = bodiesSeen['POST /channels/setup-url'];
  assert.strictEqual(sent.channel_type, 'facebook',
    'our "messenger" must be sent as their "facebook", which their pattern requires');
  assert.strictEqual(sent.redirect_uri, 'https://hirealien.com/api/channels/fiwano/connected');
});

test('exchanging the code matches their schema exactly', async () => {
  violations.length = 0;
  const secret = crypto.randomBytes(24).toString('hex');
  const out = await fiwano.exchangeCode({
    code: 'code_abc',
    webhookUrl: 'https://hirealien.com/api/channels/fiwano/webhook',
    webhookSecret: secret,
    events: ['message.received'],
  });
  assert.strictEqual(out.channelId, 'fwc_1');
  assert.deepStrictEqual(violations, [], violations.join('\n  '));

  const sent = bodiesSeen['POST /channels/exchange-code'];
  assert.strictEqual(sent.code, 'code_abc');
  assert.ok(sent.webhook_secret.length <= 64,
    `their limit is 64 characters; we sent ${sent.webhook_secret.length}`);
});

test('sending a reply matches their schema exactly', async () => {
  violations.length = 0;
  const out = await fiwano.sendText({
    channelId: 'fwc_1', recipient: '+923001234567', text: 'A Margherita is $11.50.',
  });
  assert.strictEqual(out.ok, true);
  assert.deepStrictEqual(violations, [], violations.join('\n  '));

  const sent = bodiesSeen['POST /messages/send'];
  assert.strictEqual(sent.recipient, '923001234567', 'the leading plus must be stripped');
  assert.ok(sent.text.length >= 1, 'their minimum is one character');
});

test('an empty answer is refused here rather than by their validator', async () => {
  /* text has a minimum length of 1. An empty reply would come back as
     a validation error that reads like a broken connection. */
  await assert.rejects(
    () => fiwano.sendText({ channelId: 'fwc_1', recipient: '923001234567', text: '   ' }),
    (e) => { assert.strictEqual(e.code, 'fiwano_empty_text'); return true; });
});

test('a recipient longer than their limit is refused here', async () => {
  await assert.rejects(
    () => fiwano.sendText({ channelId: 'fwc_1', recipient: 'x'.repeat(101), text: 'hello' }),
    (e) => { assert.strictEqual(e.code, 'fiwano_recipient_too_long'); return true; });
});

test('the subscription reply is read with their field names', async () => {
  const raw = await fiwano.subscription();
  const s = fiwano.summariseSubscription(raw);
  assert.strictEqual(s.understood, true);
  assert.strictEqual(s.tier, 'starter', 'their field is tier; `plan` does not exist');
  assert.ok(s.totalFree > 0, 'a paid plan must read as having slots');
});

test('NO CALL IN THIS WHOLE RUN DEPARTED FROM THEIR SCHEMA', () => {
  /* The catch-all. Every request above was validated as it arrived. */
  assert.deepStrictEqual(violations, [],
    'requests were made that Fiwano would refuse:\n  ' + violations.join('\n  '));
});

test('the schema in this file covers every endpoint the code calls', () => {
  /* A new call added without a schema entry would be unchecked, which
     is how all three of these bugs got through. */
  const src = require('fs').readFileSync(
    require('path').join(__dirname, '..', 'channels', 'fiwano.js'), 'utf-8');

  /* Every call('/path', { method: 'POST' ... }) in the client. */
  const posts = [...src.matchAll(/call\(\s*[`'"]([^`'"]+)[`'"][\s\S]{0,80}?method:\s*'POST'/g)]
    .map(m => m[1].replace(/\$\{[^}]+\}/g, '{id}'));

  for (const path of new Set(posts)) {
    const key = `POST ${path}`;
    assert.ok(SCHEMA[key],
      `the code POSTs to ${path} but this file has no schema for it, so its body is unchecked. `
      + 'Read their OpenAPI document and add it.');
  }
});

/* =====================================================================
   THE RETURN JOURNEY — the step that wasted a customer's approval
   ---------------------------------------------------------------------
   Reported from a live deployment, on all three channels:

     "for instagram and messenger after authorizing and connecting the
      accounts ... it shows this: Could not connect. This connection
      link has expired or was already used. Press Connect again."

   The customer had approved on Meta. The approval was then thrown
   away, every time, because the return was matched by a `session_id`
   query parameter. Their documentation is explicit that session_id is
   NOT returned — they send `code`, `status` and `channel_type`, and
   they PRESERVE a `state` value placed on the redirect address. The
   lookup key therefore never arrived, and every return looked like an
   expired link.

   Their documented failure values are covered too, because shown as
   one flat error they are indistinguishable, and each needs a
   different action from the business.
===================================================================== */

test('the return address carries our own state nonce', async () => {
  /* Their docs promise to preserve it, and it is the only key that
     comes back. Without it the approval is unmatchable. */
  violations.length = 0;
  redirectList = []; postedRedirects = [];

  const out = await fiwano.setupUrl({
    channelId: 'instagram',
    redirectUri: 'https://hirealien.com/api/channels/fiwano/connected?state=abc123',
    redirectPattern: 'https://hirealien.com/api/channels/fiwano/connected?*',
  });
  assert.ok(out.setupUrl);

  const sent = bodiesSeen['POST /channels/setup-url'];
  assert.match(sent.redirect_uri, /\?state=abc123$/,
    'the state nonce must be on the address Fiwano returns the customer to');
  assert.deepStrictEqual(violations, [], violations.join('\n  '));
});

test('one wildcard pattern is whitelisted, not a new entry per connection', async () => {
  /* The return address now carries a one-time nonce. Registering it
     exactly would add an entry to Fiwano's redirect list on every
     single connection — unbounded, and certain to hit a limit. */
  redirectList = []; postedRedirects = [];
  await fiwano.setupUrl({
    channelId: 'whatsapp',
    redirectUri: 'https://hirealien.com/api/channels/fiwano/connected?state=nonce1',
    redirectPattern: 'https://hirealien.com/api/channels/fiwano/connected?*',
  });
  assert.deepStrictEqual(postedRedirects, ['https://hirealien.com/api/channels/fiwano/connected?*'],
    'the PATTERN is registered, not the one-time address');

  /* A second connection, a different nonce, and nothing new registered. */
  redirectList = [{ id: 'rd_1', uri_pattern: 'https://hirealien.com/api/channels/fiwano/connected?*' }];
  postedRedirects = [];
  await fiwano.setupUrl({
    channelId: 'whatsapp',
    redirectUri: 'https://hirealien.com/api/channels/fiwano/connected?state=nonce2',
    redirectPattern: 'https://hirealien.com/api/channels/fiwano/connected?*',
  });
  assert.deepStrictEqual(postedRedirects, [],
    'the existing pattern covers every later connection');
});

test('a refused pattern falls back to the exact address rather than failing', async () => {
  /* A wildcard they will not accept must not stop a business
     connecting. */
  redirectList = []; postedRedirects = [];
  const prevList = redirectList;
  assert.ok(Array.isArray(prevList));

  /* Make the pattern refusable by sending one with no scheme — our own
     HTTPS guard rejects it, which is the same shape of failure. */
  const out = await fiwano.setupUrl({
    channelId: 'whatsapp',
    redirectUri: 'https://hirealien.com/api/channels/fiwano/connected?state=n3',
    redirectPattern: 'ftp://hirealien.com/nope*',
  });
  assert.ok(out.setupUrl, 'the connection must still proceed');
  assert.deepStrictEqual(postedRedirects, ['https://hirealien.com/api/channels/fiwano/connected?state=n3'],
    'the exact address is registered when the pattern is refused');
});

test('RECONNECTING AN ACCOUNT FORCES OUR WEBHOOK SECRET INTO EFFECT', async () => {
  /* Their docs: an already-connected Meta account returns the existing
     channel_id with webhook_secret null, and they keep signing with
     the OLD secret. Storing the new one would make every webhook from
     that channel unverifiable — the customer writes in and nobody
     answers, silently. An owner setting up hits this on any
     reconnection. */
  violations.length = 0;
  reconnectMode = true;
  patched.length = 0;
  try {
    const secret = crypto.randomBytes(24).toString('hex');
    const out = await fiwano.exchangeCode({
      code: 'code_again',
      webhookUrl: 'https://hirealien.com/api/channels/fiwano/webhook',
      webhookSecret: secret,
      events: ['message.received'],
    });

    assert.strictEqual(out.reconnected, true, 'this must be recognised as a reconnection');
    assert.strictEqual(out.webhookSecret, secret,
      'our secret must be the one in force, or no message can be proved genuine');
    assert.strictEqual(patched.length, 1,
      'the secret must be set with PATCH, which is their documented way');
    assert.strictEqual(patched[0].body.webhook_secret, secret);
    assert.ok(patched[0].body.webhook_secret.length <= 64, 'their limit is 64');
    assert.deepStrictEqual(violations, [], violations.join('\n  '));
  } finally {
    reconnectMode = false;
  }
});

test('if the secret cannot be reset, that is said plainly rather than hidden', async () => {
  /* Carrying on would mean a channel that receives messages nobody can
     verify — which looks exactly like the AI ignoring customers. */
  reconnectMode = true;
  patchFails = true;
  try {
    await assert.rejects(
      () => fiwano.exchangeCode({
        code: 'code_again',
        webhookUrl: 'https://hirealien.com/api/channels/fiwano/webhook',
        webhookSecret: crypto.randomBytes(24).toString('hex'),
        events: ['message.received'],
      }),
      (e) => {
        assert.strictEqual(e.code, 'fiwano_secret_not_reset');
        assert.match(e.message, /already connected in Fiwano/i);
        assert.match(e.message, /Disconnect the channel inside Fiwano/i,
          'and it must say what to do about it');
        return true;
      });
  } finally {
    reconnectMode = false; patchFails = false;
  }
});

test('A LISTED CHANNEL IS RECOGNISED — their field is `id`, not `channel_id`', async () => {
  /* Found by driving a readiness check against a channel that WAS
     connected: it reported "Fiwano no longer has this channel". Their
     exchange-code response uses channel_id, but ChannelOut from
     GET /channels uses plain id. Reading only one name matched
     nothing, so a working channel looked revoked. */
  const listed = await fiwano.listChannels();
  assert.strictEqual(listed.length, 1, 'the mock returns one channel');
  assert.strictEqual(listed[0].channelId, 'fwc_1',
    'their `id` must be read — otherwise every healthy channel reads as missing');
  assert.strictEqual(listed[0].channel, 'whatsapp', 'and the type mapped to our name');
  assert.strictEqual(listed[0].name, "Maria's Pizza");
});

test('a channel adapter reports a listed Fiwano channel as healthy', async () => {
  /* The consequence of the bug above, at the level the owner sees: the
     dashboard would have shown a working channel as disconnected. */
  const registry = require('../channels/registry');
  registry.loadAll();
  const a = new (registry.get('whatsapp'))({
    config: {}, secrets: { fiwanoChannelId: 'fwc_1' }, log: () => {},
  });
  const r = await a.authenticate();
  assert.strictEqual(r.ok, true, `a listed channel must read as healthy: ${r.error}`);
  assert.strictEqual(r.details.connectedVia, 'fiwano');
});

test('CANONICAL ADDRESS: a host that redirects is resolved, not handed over', async () => {
  /* The failure that lost every message on a live deployment: Fiwano
     was given the bare domain, the host answers 307 to the www one,
     and Fiwano does not follow redirects. Eight attempts, then
     dropped. */
  const { canonicalBase, _clearCanonicalCache } = require('../public-url');

  const redirecting = http.createServer((rq, rs) => {
    rs.writeHead(307, { Location: 'https://www.hirealien.com' + rq.url });
    rs.end();
  });
  await new Promise(r => redirecting.listen(4903, '127.0.0.1', r));

  const before = process.env.PUBLIC_BACKEND_URL;
  try {
    process.env.PUBLIC_BACKEND_URL = 'http://127.0.0.1:4903';
    _clearCanonicalCache();
    const c = await canonicalBase({ headers: {}, get: () => null });

    assert.strictEqual(c.redirected, true, 'the redirect must be noticed');
    assert.strictEqual(c.base, 'https://www.hirealien.com',
      'and the address actually used must be the one that does not redirect');
    assert.strictEqual(c.status, 307);
    assert.strictEqual(c.from, 'http://127.0.0.1:4903');
  } finally {
    if (before === undefined) delete process.env.PUBLIC_BACKEND_URL;
    else process.env.PUBLIC_BACKEND_URL = before;
    _clearCanonicalCache();
    await new Promise(r => redirecting.close(r));
  }
});

test('CANONICAL ADDRESS: an address that answers directly is left alone', async () => {
  const { canonicalBase, _clearCanonicalCache } = require('../public-url');
  const fine = http.createServer((rq, rs) => { rs.writeHead(200); rs.end('ok'); });
  await new Promise(r => fine.listen(4904, '127.0.0.1', r));
  const before = process.env.PUBLIC_BACKEND_URL;
  try {
    process.env.PUBLIC_BACKEND_URL = 'http://127.0.0.1:4904';
    _clearCanonicalCache();
    const c = await canonicalBase({ headers: {}, get: () => null });
    assert.strictEqual(c.redirected, false);
    assert.strictEqual(c.base, 'http://127.0.0.1:4904');
  } finally {
    if (before === undefined) delete process.env.PUBLIC_BACKEND_URL;
    else process.env.PUBLIC_BACKEND_URL = before;
    _clearCanonicalCache();
    await new Promise(r => fine.close(r));
  }
});

test('CANONICAL ADDRESS: an unreachable probe does not reject the address', async () => {
  /* A host may refuse a request from its own container. Refusing to
     connect a channel over a failed probe would be a new way to break
     a working deployment. */
  const { canonicalBase, _clearCanonicalCache } = require('../public-url');
  const before = process.env.PUBLIC_BACKEND_URL;
  try {
    process.env.PUBLIC_BACKEND_URL = 'http://127.0.0.1:4905';   // nothing listening
    _clearCanonicalCache();
    const c = await canonicalBase({ headers: {}, get: () => null }, { timeoutMs: 800 });
    assert.strictEqual(c.base, 'http://127.0.0.1:4905', 'the derived address is kept');
    assert.strictEqual(c.checked, false, 'and the caller is told the check did not complete');
  } finally {
    if (before === undefined) delete process.env.PUBLIC_BACKEND_URL;
    else process.env.PUBLIC_BACKEND_URL = before;
    _clearCanonicalCache();
  }
});
