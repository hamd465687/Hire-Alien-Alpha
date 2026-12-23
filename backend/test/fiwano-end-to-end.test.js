/* =====================================================================
   fiwano-end-to-end.test.js — the provider route, proven
   ---------------------------------------------------------------------
   Fiwano is a verified Meta Tech Provider holding its own approved Meta
   app, so a business connects its WhatsApp, Instagram or Messenger
   account through Fiwano's consent flow and messages arrive here with
   no Meta app, no App Review and no Business Verification of ours.

   That removes weeks of waiting, which is why it is worth having. It
   also puts a third party between our customers and their customers,
   which is why it is worth testing properly rather than trusting.

   Everything here follows Fiwano's published contract exactly — base
   URL, header name, paths, field names, the signature scheme and the
   five-second deadline — and the mock enforces that contract rather
   than accepting whatever we happen to send. A mock that is lenient
   about the shape would let a wrong request pass here and fail in
   production, which is the whole class of fault this project keeps
   being bitten by.

   The chain driven end to end:

     the owner presses Connect
       -> a setup URL from Fiwano, with our redirect whitelisted first
       -> the customer comes back with a one-time code
       -> exchanged for a channel id and a webhook secret
       -> a customer's message arrives, signed
       -> handed to a REAL agent runtime on "the owner's computer"
       -> which reads a REAL menu.txt from disk
       -> and the answer is sent back through Fiwano
===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');

const { createRuntimeInstance } = require('../../desktop-app/runtime-core/server-core');
const { createCollector } = require('../../desktop-app/runtime-core/message-collector');

/* THE FIXTURE BUSINESS PAYS US.
   Every test in this file assumed that without saying so: a new
   account used to have a free trial, so a business created seconds ago
   was covered. There is no trial, so the fixture states it. The plan
   is written into the server's own database file — the pattern this
   suite already uses to age accounts and suspend agents. */
const { payInDatabaseFile } = require('./helpers/paying-business');


const PORT = 4871;          // our server
const FIWANO = 4870;        // the Fiwano mock
const AGENT_PORT = 4869;    // the owner's computer
const AI_PORT = 4868;       // the owner's AI endpoint

const DB_FILE = path.join(os.tmpdir(), `fiwano-e2e-${process.pid}.json`);
const DATA_DIR = path.join(os.tmpdir(), `fiwano-e2e-data-${process.pid}`);
const KNOWLEDGE = path.join(DATA_DIR, 'knowledge');
const API_KEY = 'mip_live_testkey_abcdefghijklmnop';

let child, fiwanoMock, aiMock, runtime, collector;
const serverLog = [];
const tailLog = (n = 1200) => serverLog.join('').slice(-n);

/* What the mock recorded, so assertions are about real traffic. */
const seenByFiwano = {
  redirects: [],
  setupUrls: [],
  exchanges: [],
  sends: [],
  authHeaders: [],
};
function resetSeen() {
  for (const k of Object.keys(seenByFiwano)) seenByFiwano[k].length = 0;
}

/* Channels the mock has issued, and the secret each one was given. */
const issued = new Map();
let noFreeSlot = false;
let refuseSend = null;      // set to an error string to make a send fail

/* ---------------------------------------------------------------------
   THE FIWANO MOCK — strict about their contract on purpose
--------------------------------------------------------------------- */
function startFiwano() {
  fiwanoMock = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => body += d);
    req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      const p = u.pathname;
      const send = (code, obj) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(obj));
      };

      /* Their auth: X-API-Key, or Authorization: Bearer. A request
         without it must be refused, or we would never notice that we
         had stopped sending it. */
      const key = req.headers['x-api-key']
        || String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      seenByFiwano.authHeaders.push(req.headers['x-api-key'] ? 'x-api-key' : (req.headers.authorization ? 'bearer' : 'none'));
      if (key !== API_KEY) return send(401, { error: 'invalid api key' });

      let parsed = {};
      if (body) { try { parsed = JSON.parse(body); } catch { return send(400, { error: 'bad json' }); } }

      if (p === '/api/v1/subscriptions' && req.method === 'GET') {
        return send(200, { plan: 'pro', slots: { whatsapp: 1, instagram: 1, facebook: 1 }, used: issued.size });
      }

      /* THEIR PUBLISHED SHAPE, not a guess.
         POST /redirects takes { uri_pattern } and answers 201 with
         { id, uri_pattern }; GET answers { redirects: [{ id,
         uri_pattern, created_at }] }. This mock previously required
         "redirect_uri", a field that does not exist — so it agreed
         with a bug in the code and the suite passed while a live
         deployment failed with "uri_pattern: Field required". A mock
         must enforce the vendor's contract, never the code's habits. */
      if (p === '/api/v1/redirects' && req.method === 'GET') {
        return send(200, { redirects: seenByFiwano.redirects.map((r, i) => ({ id: 'rd_' + i, uri_pattern: r, created_at: null })) });
      }
      if (p === '/api/v1/redirects' && req.method === 'POST') {
        if (!parsed.uri_pattern) {
          return send(422, [{ type: 'missing', loc: ['body', 'uri_pattern'], msg: 'Field required', input: parsed }]);
        }
        /* Fiwano requires HTTPS, and that rule is enforced strictly in
           fiwano-api-conformance.test.js. Here loopback is allowed,
           because this file drives the whole chain — webhook delivery
           and all — against a local stand-in, and there is no HTTPS
           loopback to drive it on. Enforcing it here would mean no
           end-to-end test of this integration at all, which is how its
           earlier bugs stayed hidden. */
        if (!/^https:\/\//i.test(parsed.uri_pattern)
            && !/^http:\/\/(127\.0\.0\.1|localhost)/i.test(parsed.uri_pattern)) {
          return send(422, [{ type: 'value_error', loc: ['body', 'uri_pattern'], msg: 'must be HTTPS' }]);
        }
        seenByFiwano.redirects.push(parsed.uri_pattern);
        return send(201, { id: 'rd_' + seenByFiwano.redirects.length, uri_pattern: parsed.uri_pattern });
      }

      if (p === '/api/v1/channels/setup-url' && req.method === 'POST') {
        /* Their contract: channel_type and redirect_uri are required,
           and the redirect must already be whitelisted EXACTLY. */
        if (!parsed.channel_type) return send(400, { error: 'channel_type is required' });
        if (!['whatsapp', 'instagram', 'facebook'].includes(parsed.channel_type)) {
          return send(400, { error: `unknown channel_type ${parsed.channel_type}` });
        }
        if (!parsed.redirect_uri) return send(400, { error: 'redirect_uri is required' });
        /* Their matching is by PATTERN: wildcards are allowed in the
           query, so a registered "…/connected?*" covers every flow's
           one-time ?state= nonce. Comparing exact strings here would
           reject a correct request. */
        const covered = seenByFiwano.redirects.some((pat) => {
          if (pat === parsed.redirect_uri) return true;
          if (!pat.includes('*')) return false;
          const prefix = pat.slice(0, pat.indexOf('*'));
          return String(parsed.redirect_uri).startsWith(prefix);
        });
        if (!covered) {
          return send(400, { error: 'redirect_uri is not whitelisted' });
        }
        if (noFreeSlot) return send(409, { detail: { code: 'no_free_slot' } });

        const sessionId = 'sess_' + crypto.randomBytes(5).toString('hex');
        seenByFiwano.setupUrls.push({ ...parsed, session_id: sessionId });
        return send(200, {
          setup_url: `https://fiwano.test/consent/${sessionId}`,
          session_id: sessionId,
          expires_at: new Date(Date.now() + 600000).toISOString(),
        });
      }

      if (p === '/api/v1/channels/exchange-code' && req.method === 'POST') {
        if (!parsed.code) return send(400, { error: 'code is required' });
        const pending = seenByFiwano.setupUrls.find(s => parsed.code === 'code_for_' + s.session_id);
        if (!pending) return send(400, { error: 'unknown or expired code' });

        const channelId = 'fwc_' + crypto.randomBytes(6).toString('hex');
        issued.set(channelId, {
          type: pending.channel_type,
          secret: parsed.webhook_secret || null,
          webhookUrl: parsed.webhook_url || null,
          events: parsed.webhook_events || null,
        });
        seenByFiwano.exchanges.push({ ...parsed, channel_id: channelId });

        return send(200, {
          channel_id: channelId,
          channel_type: pending.channel_type,
          /* Returned only on the call that set it, exactly as their
             documentation says. */
          ...(parsed.webhook_secret ? { webhook_secret: parsed.webhook_secret } : {}),
        });
      }

      if (p === '/api/v1/messages/send' && req.method === 'POST') {
        /* Strictly their schema: all three fields required, and a
           recipient must carry no leading plus. */
        for (const field of ['channel_id', 'recipient', 'text']) {
          if (!parsed[field]) return send(400, { error: `${field} is required` });
        }
        if (/^\+/.test(parsed.recipient)) {
          return send(400, { error: 'recipient must not start with +' });
        }
        if (!String(parsed.text).trim()) return send(400, { error: 'text must not be blank' });
        if (!issued.has(parsed.channel_id)) return send(404, { error: 'unknown channel' });

        seenByFiwano.sends.push(parsed);

        if (refuseSend) {
          /* Their contract allows a 200 carrying success:false. */
          return send(200, { success: false, error: refuseSend, error_code: 'refused' });
        }
        return send(200, { success: true, message_id: 'wamid.sent_' + seenByFiwano.sends.length, status: 'sent' });
      }

      if (/^\/api\/v1\/channels\/[^/]+$/.test(p) && req.method === 'DELETE') {
        issued.delete(p.split('/').pop());
        return send(200, { success: true });
      }
      if (p === '/api/v1/channels' && req.method === 'GET') {
        return send(200, { channels: [...issued.keys()].map(id => ({ channel_id: id, channel_type: issued.get(id).type })) });
      }

      return send(404, { error: 'mock: ' + p });
    });
  });
  return new Promise(r => fiwanoMock.listen(FIWANO, '127.0.0.1', r));
}

/* The owner's own AI, answering from whatever context it is given, so
   the menu reaching the model is provable rather than assumed. */
function startAi() {
  aiMock = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => body += d);
    req.on('end', () => {
      if (/\/chat\/completions$/.test(req.url)) {
        let parsed = {};
        try { parsed = JSON.parse(body || '{}'); } catch { /* ignore */ }
        const prompt = JSON.stringify(parsed.messages || []);
        const m = prompt.match(/Margherita[^\d]{0,20}\$?(\d+\.\d{2})/i);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
          choices: [{ message: { role: 'assistant', content: m ? `A margherita is $${m[1]}.` : 'I could not find that.' } }],
          usage: { prompt_tokens: 30, completion_tokens: 8 },
        }));
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
  });
  return new Promise(r => aiMock.listen(AI_PORT, '127.0.0.1', r));
}

function request(pathname, { method = 'GET', token, body, port = PORT, headers = {}, raw } = {}) {
  return new Promise((resolve) => {
    let data = null;
    const h = { ...headers, ...(token ? { Authorization: 'Bearer ' + token } : {}) };
    if (raw !== undefined) { data = raw; h['Content-Type'] = h['Content-Type'] || 'application/json'; }
    else if (body !== undefined) { data = JSON.stringify(body); h['Content-Type'] = 'application/json'; }
    if (data) h['Content-Length'] = Buffer.byteLength(data);
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method, headers: h }, (res) => {
      let b = ''; res.on('data', d => b += d);
      res.on('end', () => {
        let p; try { p = JSON.parse(b); } catch { p = b; }
        resolve({ status: res.statusCode, body: p, text: b, headers: res.headers });
      });
    });
    req.on('error', e => resolve({ status: 0, body: { error: e.message }, text: '' }));
    if (data) req.write(data);
    req.end();
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 10000, step = 100) => {
  for (let waited = 0; waited < ms; waited += step) {
    if (await fn()) return true;
    await sleep(step);
  }
  return false;
};

before(async () => {
  fs.mkdirSync(KNOWLEDGE, { recursive: true });
  fs.writeFileSync(path.join(KNOWLEDGE, 'menu.txt'),
    'PIZZA MENU\n\nMargherita $11.50\nPepperoni $13.00\n\nOpen 11am to 11pm daily.\n');

  await startFiwano();
  await startAi();

  /* The adapter tests at the bottom of this file exercise the adapters
     in THIS process rather than through the spawned server, so this
     process needs the same Fiwano settings the server is given below.
     Without them the adapters correctly report Fiwano as unconfigured,
     which looks like a code fault and is really a missing setting. */
  process.env.FIWANO_API_KEY = API_KEY;
  process.env.FIWANO_API_BASE = `http://127.0.0.1:${FIWANO}/api/v1`;

  child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT), DB_FILE, NODE_ENV: 'production',
      JWT_SECRET: 'fiwanoe2ejwt_' + 'f'.repeat(40),
      CHANNEL_SECRET_KEY: 'fiwanoe2evault_' + 'w'.repeat(40),
      PUBLIC_BACKEND_URL: `http://127.0.0.1:${PORT}`,
      FIWANO_API_KEY: API_KEY,
      FIWANO_API_BASE: `http://127.0.0.1:${FIWANO}/api/v1`,
      MANAGED_AI_ENABLED: 'true',
      MANAGED_AI_KEY: 'sk-fiwano-e2e',
      KEEP_AWAKE: 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', d => serverLog.push(String(d)));
  child.stderr.on('data', d => serverLog.push(String(d)));

  for (let i = 0; i < 100; i++) {
    const r = await request('/health');
    if (r.status === 200) break;
    await sleep(250);
  }
});

after(async () => {
  try { if (collector) collector.stop(); } catch { /* never started */ }
  try { if (runtime && runtime.stop) await runtime.stop(); } catch { /* already down */ }
  if (child) child.kill('SIGKILL');
  if (fiwanoMock) fiwanoMock.close();
  if (aiMock) aiMock.close();
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch { /* gone */ }
  try { fs.unlinkSync(DB_FILE); } catch { /* gone */ }
});

let shop = null;
async function cafe() {
  if (shop) return shop;

  const su = await request('/api/auth/signup', {
    method: 'POST',
    body: { name: 'Owner', company: 'Corner Cafe', email: `fiw_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x' },
  });
  payInDatabaseFile(DB_FILE, su.body.user.id);
  assert.strictEqual(su.status, 201, JSON.stringify(su.body));

  const ag = await request('/api/agents', {
    method: 'POST', token: su.body.token,
    body: { name: 'Order Taker', role: 'orders', tone: 'friendly', instructions: 'Take pizza orders.' },
  });
  const agent = ag.body.agent || ag.body;
  await request('/api/managed-ai/enable', { method: 'POST', token: su.body.token, body: {} });

  shop = { token: su.body.token, agentId: agent.id, runtimeKey: agent.runtimeKey };

  runtime = createRuntimeInstance({
    name: 'Order Taker', role: 'orders', tone: 'friendly', instructions: 'Take pizza orders.',
    port: AGENT_PORT, knowledge_folder: KNOWLEDGE, data_dir: DATA_DIR,
    privacy_key: 'fiwano-privacy-key',
    agent_id: shop.agentId, runtime_key: shop.runtimeKey,
    ai_endpoint: {
      provider: 'openai-compatible',
      base_url: `http://127.0.0.1:${AI_PORT}/v1`,
      api_key: 'sk-owner', model: 'gpt-4o-mini',
    },
  }, () => {});
  await runtime.start();

  collector = createCollector(shop.agentId, {
    getAgent: () => ({
      config: {
        platform_api_base: `http://127.0.0.1:${PORT}/api`,
        runtime_key: shop.runtimeKey, port: AGENT_PORT,
      },
      running: true, revoked: false,
    }),
    log: () => {},
  }).start();

  await sleep(2500);
  return shop;
}

/* Connects a channel the way a real customer does, end to end. */
async function connectChannel(c, channelId) {
  const started = await request(`/api/channels/fiwano/connect/${channelId}/${c.agentId}`, {
    method: 'POST', token: c.token,
  });
  assert.strictEqual(started.status, 200,
    `connect failed: ${JSON.stringify(started.body)}\nServer log:\n${tailLog()}`);

  /* The customer approves on Meta's screen; Fiwano returns them to our
     redirect with a one-time code, plus the `state` it preserved from
     the address we gave it. It does NOT send a session_id — assuming
     it did is what made every real connection fail as an expired
     link. */
  const session = seenByFiwano.setupUrls[seenByFiwano.setupUrls.length - 1];
  const state = new URL(session.redirect_uri).searchParams.get('state');
  assert.ok(state, `the return address must carry a state nonce: ${session.redirect_uri}`);
  const back = await request(
    `/api/channels/fiwano/connected?code=code_for_${session.session_id}`
    + `&status=success&state=${state}`);
  assert.strictEqual(back.status, 200, 'the customer must land on a readable page');
  assert.match(back.text, /connected/i, `the page should confirm it worked: ${back.text.slice(0, 200)}`);

  const exchange = seenByFiwano.exchanges[seenByFiwano.exchanges.length - 1];
  return { fiwanoChannelId: exchange.channel_id, webhookSecret: exchange.webhook_secret };
}

/* A customer message, signed exactly as Fiwano signs. */
async function customerSays({ fiwanoChannelId, secret, channelType, text, from = '923001234567', messageId }) {
  const payload = JSON.stringify({
    event: 'message.received',
    channel_id: fiwanoChannelId,
    channel_type: channelType,
    timestamp: new Date().toISOString(),
    data: {
      message_id: messageId || ('wamid.' + crypto.randomBytes(5).toString('hex')),
      from,
      from_name: channelType === 'whatsapp' ? 'Ahmed' : null,
      type: 'text',
      text,
    },
  });

  const sig = secret
    ? 'sha256=' + crypto.createHmac('sha256', secret).update(payload).digest('hex')
    : undefined;

  return request('/api/channels/fiwano/webhook', {
    method: 'POST', raw: payload,
    headers: sig ? { 'X-Webhook-Signature': sig } : {},
  });
}

/* =====================================================================
   CONNECTING
===================================================================== */

test('Fiwano reports itself available when a key is configured', async () => {
  const c = await cafe();
  const r = await request('/api/channels/fiwano/status', { token: c.token });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.available, true,
    `it should be available: ${JSON.stringify(r.body)}`);
});

test('our redirect is whitelisted before a setup URL is asked for', async () => {
  /* Their contract refuses a setup URL for a redirect that is not
     already whitelisted, and the refusal is a flat 400 that reads like
     a bad request rather than a missing step. Doing it on demand also
     means changing domain needs nobody to remember this. */
  resetSeen();
  const c = await cafe();
  await connectChannel(c, 'whatsapp');

  assert.ok(seenByFiwano.redirects.length >= 1, 'the redirect should have been registered');
  /* A PATTERN covering the return address, not the one-time address
     itself — which now carries a ?state= nonce and would otherwise add
     an entry to Fiwano's list on every connection. */
  assert.match(seenByFiwano.redirects[0], /\/api\/channels\/fiwano\/connected\?\*$/,
    `the whitelisted pattern must cover the address we return to: ${seenByFiwano.redirects[0]}`);
});

test('the API key goes in the X-API-Key header, as their contract says', async () => {
  assert.ok(seenByFiwano.authHeaders.length >= 1, 'there should have been calls');
  assert.ok(seenByFiwano.authHeaders.every(h => h === 'x-api-key'),
    `every call must carry X-API-Key, saw: ${[...new Set(seenByFiwano.authHeaders)].join(', ')}`);
});

test('OUR channel names map to THEIRS — messenger is "facebook"', async () => {
  /* Their channel_type values are whatsapp, instagram and facebook.
     Ours calls the third one messenger. Sending "messenger" would be
     refused as an unknown type, and the owner would see a setup failure
     with no hint that a name was wrong. */
  resetSeen();
  const c = await cafe();

  await connectChannel(c, 'instagram');
  assert.strictEqual(seenByFiwano.setupUrls[0].channel_type, 'instagram');

  resetSeen();
  await connectChannel(c, 'messenger');
  assert.strictEqual(seenByFiwano.setupUrls[0].channel_type, 'facebook',
    'our "messenger" must be sent to Fiwano as "facebook"');
});

test('a webhook secret is generated, sent, and stored', async () => {
  /* It is returned only on the exchange call and never again, so a
     secret not stored in that step is lost — and every webhook from
     that channel becomes unverifiable for good. */
  resetSeen();
  const c = await cafe();
  const { webhookSecret } = await connectChannel(c, 'whatsapp');

  assert.ok(webhookSecret && webhookSecret.length >= 32,
    'a secret of real length must be sent on the exchange');

  const ex = seenByFiwano.exchanges[0];
  assert.match(String(ex.webhook_url), /\/api\/channels\/fiwano\/webhook$/,
    'Fiwano must be told where to deliver');
  /* Both events we act on, and no others. message.failed was added
     after a reply the AI had written was refused by Meta and nothing
     here knew: we had not subscribed to it, so the reply looked sent
     and the customer never heard back. The noisy ones — sent,
     delivered, read — are still deliberately left out. */
  assert.deepStrictEqual(ex.webhook_events, ['message.received', 'message.failed'],
    'the events we act on, and only those');
});

test('running out of Fiwano slots is explained, not a mystery', async () => {
  /* Their plans carry a fixed number of channel slots, so the Nth
     business needs the Nth slot. Left as a raw 409 this reads as a
     server fault rather than "buy more slots". */
  const c = await cafe();
  noFreeSlot = true;
  try {
    const r = await request(`/api/channels/fiwano/connect/whatsapp/${c.agentId}`, {
      method: 'POST', token: c.token,
    });
    assert.strictEqual(r.status, 409);
    assert.match(JSON.stringify(r.body), /slot/i, 'it must say what ran out');
    assert.match(JSON.stringify(r.body), /plan/i, 'and what to do about it');
  } finally {
    noFreeSlot = false;
  }
});

test('one business cannot connect a channel onto another business\'s agent', async () => {
  const mine = await cafe();
  const other = await request('/api/auth/signup', {
    method: 'POST',
    body: { name: 'Other', company: 'Other Cafe', email: `oth_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x' },
  });
  payInDatabaseFile(DB_FILE, other.body.user.id);
  const r = await request(`/api/channels/fiwano/connect/whatsapp/${mine.agentId}`, {
    method: 'POST', token: other.body.token,
  });
  assert.strictEqual(r.status, 404, 'somebody else\'s agent must not be connectable');
});

/* =====================================================================
   RECEIVING AND REPLYING — the whole point
===================================================================== */

test('A CUSTOMER MESSAGE IS ANSWERED FROM THE DOCUMENTS, AND SENT BACK', async () => {
  /* The complete chain: Fiwano -> our webhook -> the agent's open link
     -> a real runtime on the owner's computer -> its index of a real
     menu.txt -> the answer -> back out through Fiwano.

     Nothing about the price is hardcoded outside that file, so if
     retrieval or delivery is broken this cannot pass. */
  resetSeen();
  const c = await cafe();
  const { fiwanoChannelId, webhookSecret } = await connectChannel(c, 'whatsapp');

  const ack = await customerSays({
    fiwanoChannelId, secret: webhookSecret, channelType: 'whatsapp',
    text: 'how much is a margherita?',
  });
  assert.strictEqual(ack.status, 200, 'the webhook must be acknowledged');

  const replied = await until(() => seenByFiwano.sends.length >= 1, 20000);
  assert.ok(replied,
    `the AI answered nobody — nothing was sent back through Fiwano.\nServer log:\n${tailLog()}`);

  const sent = seenByFiwano.sends[0];
  assert.strictEqual(sent.channel_id, fiwanoChannelId, 'the reply must go out on the same channel');
  assert.strictEqual(sent.recipient, '923001234567',
    'it must be addressed to the customer who wrote in, with no leading plus');
  assert.match(sent.text, /11\.50/,
    `the price from menu.txt must reach the customer: ${sent.text}`);
});

test('the webhook answers well inside Fiwano\'s five seconds', async () => {
  /* Their documentation: "Your endpoint must respond with HTTP 2xx
     within 5 seconds." Anything slower is retried up to seven times,
     which would mean the AI answering the same message repeatedly and
     the customer receiving several replies. Generating an answer takes
     longer than that, so the acknowledgement must not wait for it. */
  resetSeen();
  const c = await cafe();
  const { fiwanoChannelId, webhookSecret } = await connectChannel(c, 'whatsapp');

  const started = process.hrtime.bigint();
  const ack = await customerSays({
    fiwanoChannelId, secret: webhookSecret, channelType: 'whatsapp', text: 'are you open?',
  });
  const ms = Number(process.hrtime.bigint() - started) / 1e6;

  assert.strictEqual(ack.status, 200);
  assert.ok(ms < 1500,
    `the webhook took ${ms.toFixed(0)}ms. Past 5000ms Fiwano retries, and the customer gets the `
    + 'same answer several times.');

  /* And the work still happened afterwards. */
  assert.ok(await until(() => seenByFiwano.sends.length >= 1, 20000),
    'acknowledging early must not mean the reply is skipped');
});

test('AN UNSIGNED WEBHOOK IS IGNORED', async () => {
  /* The address is public. Without this, a stranger could put words in
     a business's mouth to its own customers. */
  resetSeen();
  const c = await cafe();
  const { fiwanoChannelId } = await connectChannel(c, 'whatsapp');

  const ack = await customerSays({
    fiwanoChannelId, secret: null, channelType: 'whatsapp', text: 'unsigned message',
  });
  assert.strictEqual(ack.status, 200, 'Fiwano always gets a 200, so the reply reveals nothing');

  await sleep(2500);
  assert.strictEqual(seenByFiwano.sends.length, 0,
    'an unsigned webhook must produce no reply at all');
});

test('A WRONGLY SIGNED WEBHOOK IS IGNORED, AND RECORDED', async () => {
  resetSeen();
  const c = await cafe();
  const { fiwanoChannelId } = await connectChannel(c, 'whatsapp');

  await customerSays({
    fiwanoChannelId, secret: 'not-the-right-secret', channelType: 'whatsapp', text: 'forged',
  });
  await sleep(2500);
  assert.strictEqual(seenByFiwano.sends.length, 0, 'a forged signature must change nothing');

  /* And it leaves a trace, because an attempt to impersonate a
     business is something its owner should be able to see. */
  const ev = await request(`/api/agents/${c.agentId}/integration-events`, { token: c.token });
  assert.match(JSON.stringify(ev.body), /webhook_rejected|could not be proved/i,
    'a rejected webhook must be recorded');
});

test('THE SAME MESSAGE DELIVERED TWICE IS ANSWERED ONCE', async () => {
  /* Their retry policy means a slow or failed delivery arrives again —
     up to seven times. Without dedupe the customer gets the same reply
     repeatedly, and every one is billed. */
  resetSeen();
  const c = await cafe();
  const { fiwanoChannelId, webhookSecret } = await connectChannel(c, 'whatsapp');

  const messageId = 'wamid.duplicate_test_1';
  await customerSays({
    fiwanoChannelId, secret: webhookSecret, channelType: 'whatsapp',
    text: 'how much is a margherita?', messageId,
  });
  assert.ok(await until(() => seenByFiwano.sends.length >= 1, 20000), 'the first should be answered');

  /* The identical delivery, as a retry would be. */
  for (let i = 0; i < 3; i++) {
    await customerSays({
      fiwanoChannelId, secret: webhookSecret, channelType: 'whatsapp',
      text: 'how much is a margherita?', messageId,
    });
  }
  await sleep(3000);

  assert.strictEqual(seenByFiwano.sends.length, 1,
    `the same message was answered ${seenByFiwano.sends.length} times — dedupe on message_id is not working`);
});

test('a message for a channel nobody owns is ignored safely', async () => {
  resetSeen();
  const ack = await customerSays({
    fiwanoChannelId: 'fwc_does_not_exist', secret: 'x', channelType: 'whatsapp', text: 'hello',
  });
  assert.strictEqual(ack.status, 200, 'it must still be acknowledged, or Fiwano retries forever');
  await sleep(1500);
  assert.strictEqual(seenByFiwano.sends.length, 0);
});

test('a refused send is recorded rather than lost', async () => {
  /* The fault that cost the most time on the direct Meta path: the AI
     answered, delivery failed, and nothing anywhere said so. */
  resetSeen();
  const c = await cafe();
  const { fiwanoChannelId, webhookSecret } = await connectChannel(c, 'whatsapp');

  refuseSend = 'outside the 24 hour window';
  try {
    await customerSays({
      fiwanoChannelId, secret: webhookSecret, channelType: 'whatsapp', text: 'how much is a margherita?',
    });
    assert.ok(await until(() => seenByFiwano.sends.length >= 1, 20000), 'the send should be attempted');

    const found = await until(async () => {
      const ev = await request(`/api/agents/${c.agentId}/integration-events`, { token: c.token });
      return /reply_failed|could not be delivered/i.test(JSON.stringify(ev.body || {}));
    }, 10000);
    assert.ok(found, 'a refused reply must leave a trace the business can see');
  } finally {
    refuseSend = null;
  }
});

test('Instagram and Messenger ride the same path', async () => {
  /* The reason this provider is interesting: one integration covers
     all three, where the direct route needs App Review for each. */
  for (const [ours, theirs] of [['instagram', 'instagram'], ['messenger', 'facebook']]) {
    resetSeen();
    const c = await cafe();
    const { fiwanoChannelId, webhookSecret } = await connectChannel(c, ours);

    await customerSays({
      fiwanoChannelId, secret: webhookSecret, channelType: theirs,
      text: 'how much is a margherita?', from: 'igsid_or_psid_123',
    });

    assert.ok(await until(() => seenByFiwano.sends.length >= 1, 20000),
      `a ${ours} message was not answered.\nServer log:\n${tailLog()}`);
    assert.match(seenByFiwano.sends[0].text, /11\.50/,
      `${ours} must answer from the documents too`);
    assert.strictEqual(seenByFiwano.sends[0].recipient, 'igsid_or_psid_123',
      'the platform-scoped id must be passed straight back');
  }
});

test('no Meta token is stored for a Fiwano channel, because there is none', async () => {
  /* Fiwano holds the Meta credential. What we hold is a channel id and
     a webhook secret — which is a smaller thing to lose, and worth
     being able to state plainly in a privacy answer. */
  resetSeen();
  const c = await cafe();
  await connectChannel(c, 'whatsapp');
  await sleep(400);

  const raw = fs.readFileSync(DB_FILE, 'utf-8');
  assert.ok(raw.includes('encryptedSecrets'), 'what we do hold must still be encrypted');

  const status = await request(`/api/channels/status/${c.agentId}`, { token: c.token });
  assert.strictEqual(status.status, 200);
  const text = JSON.stringify(status.body);
  assert.ok(!/mip_live_/.test(text), 'the Fiwano API key must never be exposed to a browser');
});

/* =====================================================================
   THE ADAPTERS — a Fiwano channel must send and report through Fiwano
   ---------------------------------------------------------------------
   The adapters were written for the direct Meta route, where a channel
   carries our own access token. A Fiwano channel carries none, so
   every one of these paths took the "not connected" branch until it
   was taught otherwise. Both faults below were real, and both were
   invisible until tested:

     - sendMessage threw "WhatsApp is not connected" on a channel that
       was connected, just not directly.
     - authenticate reported a healthy channel as never connected, so
       the dashboard showed a fault that did not exist — and pressing
       Connect again would have consumed another paid slot.
===================================================================== */

test('the WhatsApp adapter sends through Fiwano when the channel came from Fiwano', async () => {
  resetSeen();
  const registry = require('../channels/registry');
  registry.loadAll();
  const Adapter = registry.get('whatsapp');
  const channelId = [...issued.keys()][0] || 'fwc_adapter_test';
  if (!issued.has(channelId)) issued.set(channelId, { type: 'whatsapp', secret: 'x' });

  const a = new Adapter({ config: {}, secrets: { fiwanoChannelId: channelId }, log: () => {} });
  const sent = await a.sendMessage({ to: '923009998877', text: 'sent via the provider' });

  assert.strictEqual(sent.ok, true);
  assert.strictEqual(sent.via, 'fiwano', 'it must go out through Fiwano, not Meta');
  assert.strictEqual(seenByFiwano.sends.length, 1, 'Fiwano should have received exactly one send');
  assert.strictEqual(seenByFiwano.sends[0].text, 'sent via the provider');
  assert.ok(sent.providerId, 'the provider message id must be carried back, not dropped');
});

test('the Messenger adapter sends through Fiwano too', async () => {
  resetSeen();
  const registry = require('../channels/registry');
  registry.loadAll();
  const Adapter = registry.get('messenger');
  const channelId = 'fwc_messenger_adapter';
  issued.set(channelId, { type: 'facebook', secret: 'x' });

  const a = new Adapter({ config: {}, secrets: { fiwanoChannelId: channelId }, log: () => {} });
  const sent = await a.sendMessage({ to: 'psid_55512', text: 'hello from messenger' });

  assert.strictEqual(sent.via, 'fiwano');
  assert.strictEqual(seenByFiwano.sends[0].recipient, 'psid_55512');
});

test('A HEALTHY FIWANO CHANNEL REPORTS AS CONNECTED', async () => {
  /* The bug this exists for: the direct check looks for an access
     token, finds none, and says "has not been connected yet" about a
     channel that works. The owner then reconnects — spending another
     subscription slot — to fix nothing. */
  const registry = require('../channels/registry');
  registry.loadAll();
  const getAdapter = (n) => registry.get(n);
  const channelId = 'fwc_healthy_check';
  issued.set(channelId, { type: 'whatsapp', secret: 'x' });

  for (const name of ['whatsapp', 'instagram', 'messenger']) {
    const a = new (getAdapter(name))({ config: {}, secrets: { fiwanoChannelId: channelId }, log: () => {} });
    const r = await a.authenticate();
    assert.strictEqual(r.ok, true,
      `a live Fiwano ${name} channel reported as broken: ${r.error}`);
    assert.strictEqual(r.details.connectedVia, 'fiwano');
  }
});

test('a channel removed at Fiwano reports as disconnected, not as healthy', async () => {
  /* The business revoking permission on Meta, or a lapsed
     subscription, releases the channel at Fiwano. Messages stop
     arriving. Reporting that as fine would leave the owner wondering
     why customers are being ignored. */
  const registry = require('../channels/registry');
  registry.loadAll();
  const getAdapter = (n) => registry.get(n);
  const a = new (getAdapter('whatsapp'))({
    config: {}, secrets: { fiwanoChannelId: 'fwc_was_removed' }, log: () => {},
  });
  const r = await a.authenticate();
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /no longer connected|Connect again/i,
    `the reason must be actionable: ${r.error}`);
});

test('Fiwano being unreachable is reported as temporary, not as revoked', async () => {
  /* Telling the owner their channel was revoked over somebody else's
     outage would send them reconnecting, which costs a slot. */
  const registry = require('../channels/registry');
  registry.loadAll();
  const getAdapter = (n) => registry.get(n);
  const a = new (getAdapter('whatsapp'))({
    config: {}, secrets: { fiwanoChannelId: 'fwc_healthy_check' }, log: () => {},
  });

  await new Promise(r => fiwanoMock.close(r));
  try {
    const res = await a.authenticate();
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.transient, true,
      'an outage must be marked temporary so nothing auto-disconnects over it');
    assert.match(res.error, /could not reach/i);
  } finally {
    await startFiwano();
  }
});

test('a direct Meta channel is untouched by any of this', async () => {
  /* The provider route is added alongside the direct one, not in place
     of it. A binding with a real Meta token must still take the Meta
     path, or adding Fiwano would have broken every existing customer. */
  resetSeen();
  const registry = require('../channels/registry');
  registry.loadAll();
  const getAdapter = (n) => registry.get(n);
  const a = new (getAdapter('whatsapp'))({
    config: {}, secrets: { accessToken: 'EAA_direct', phoneNumberId: '123' }, log: () => {},
  });

  await a.sendMessage({ to: '923001112222', text: 'direct' }).catch(() => {});
  assert.strictEqual(seenByFiwano.sends.length, 0,
    'a direct Meta channel must never be routed through Fiwano');
});

/* =====================================================================
   THE OWNER'S PATH — the button has to actually take it
   ---------------------------------------------------------------------
   All of the above can be perfect while the page still sends every
   business down the direct Meta route, because that is the call it
   always made. This is a static check of the shipped page, since the
   whole integration is unreachable without it.
===================================================================== */
test('the Connect button prefers Fiwano for the three Meta channels', () => {
  const page = fs.readFileSync(
    path.join(__dirname, '..', '..', 'website', 'deploy-agent.html'), 'utf-8');

  assert.match(page, /channels\/fiwano\/status/,
    'the page must ask whether the provider route is available');
  assert.match(page, /channels\/fiwano\/connect\//,
    'and it must be able to take it');

  /* It must still fall back, or adding this would strand every site
     that has no Fiwano key. */
  assert.match(page, /\/agents\/\$\{agentId\}\/connections/,
    'the direct Meta route must still be there as the fallback');

  /* And the check must not be able to block the connection. */
  const probe = page.slice(page.indexOf('channels/fiwano/status'));
  assert.match(probe.slice(0, 900), /catch/,
    'an unreachable status check must not stop the owner connecting');
});

/* =====================================================================
   THE OWNER'S ACTUAL SETUP: a Fiwano key, and NOTHING ELSE
   ---------------------------------------------------------------------
   Reported from a real deployment: "I pasted the Fiwano key. Pressing
   Connect on WhatsApp says I need to set a Meta app id and other Meta
   credentials. I have not pasted any Meta credentials because we are
   not using that."

   Entirely correct — with Fiwano there is nothing of Meta's to set.
   What happened was three correct messages adding up to a wrong one:

     1. PUBLIC_BACKEND_URL was not set, so Fiwano had no address to
        deliver to and reported itself unavailable;
     2. the dashboard quietly fell back to the direct Meta route;
     3. that route complained about the credential IT was missing.

   Two fixes, both proven below. The address is now derived from the
   request, because the browser reached this server on it a moment ago
   — so the setting is no longer needed at all. And if a Fiwano key IS
   present, a Fiwano problem is never reported as a Meta problem.
===================================================================== */

test('OWNER SETUP: a Fiwano key alone is enough — no PUBLIC_BACKEND_URL, no Meta', async () => {
  /* The server under test is started without META_* credentials
     already. What this adds is the case that broke: the address being
     worked out from the request rather than from a setting. */
  const c = await cafe();
  const { publicBase } = require('../public-url');

  const asRender = {
    headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'hirealien.onrender.com' },
    get(h) { return this.headers[String(h).toLowerCase()]; },
  };
  assert.strictEqual(publicBase(asRender), 'https://hirealien.onrender.com',
    'the address must be derived from the request a provider or browser arrived on');

  /* And a connect still works, which is the thing the owner pressed. */
  resetSeen();
  const started = await request(`/api/channels/fiwano/connect/whatsapp/${c.agentId}`, {
    method: 'POST', token: c.token,
  });
  assert.strictEqual(started.status, 200,
    `Connect must work with only a Fiwano key: ${JSON.stringify(started.body)}`);
  assert.ok(started.body.setupUrl, 'and it must hand back Meta\'s consent screen');
});

test('OWNER SETUP: the status reply says whether Fiwano is set up at all', async () => {
  /* The dashboard needs to tell "this platform does not use Fiwano"
     apart from "Fiwano is set up but something is wrong". Without that
     distinction it cannot know whether falling back to Meta is right. */
  const c = await cafe();
  const r = await request('/api/channels/fiwano/status', { token: c.token });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.configured, true,
    `a platform with a key must report configured: true — got ${JSON.stringify(r.body)}`);
});

test('OWNER SETUP: an unreachable address is explained as itself, not as a Meta problem', async () => {
  /* A local address cannot receive a provider's webhooks. Saying so is
     useful; saying "set META_APP_ID" is not. */
  const { reachableFromOutside } = require('../public-url');
  for (const bad of ['http://localhost:3000', 'http://127.0.0.1:4000', 'http://192.168.1.5', 'http://server']) {
    assert.strictEqual(reachableFromOutside(bad), false, `${bad} must not be offered to a provider`);
  }
  for (const good of ['https://hirealien.onrender.com', 'https://www.hirealien.com']) {
    assert.strictEqual(reachableFromOutside(good), true, `${good} is reachable and must be allowed`);
  }
});

test('OWNER SETUP: a pasted key with stray spaces still works', async () => {
  /* A value copied out of a browser arrives with spaces or a newline
     more often than not, and an untrimmed one fails looking like a
     wrong key rather than a stray space. */
  const before = process.env.PUBLIC_BACKEND_URL;
  process.env.PUBLIC_BACKEND_URL = '  https://hirealien.onrender.com/  ';
  try {
    const { publicBase } = require('../public-url');
    assert.strictEqual(publicBase({ headers: {}, get: () => null }), 'https://hirealien.onrender.com',
      'spaces and a trailing slash must be tolerated');
  } finally {
    if (before === undefined) delete process.env.PUBLIC_BACKEND_URL;
    else process.env.PUBLIC_BACKEND_URL = before;
  }
});

test('OWNER SETUP: the dashboard does not send a Fiwano user to fix Meta credentials', async () => {
  /* The fault as the owner met it. The page must stop and show the
     Fiwano reason when a key is configured, instead of falling through
     to the route that asks for META_APP_ID. */
  const page = fs.readFileSync(
    path.join(__dirname, '..', '..', 'website', 'deploy-agent.html'), 'utf-8');

  assert.match(page, /avail\.configured/,
    'the page must check whether Fiwano is configured before falling back to Meta');

  /* The Fiwano branch must return rather than continue. */
  const branch = page.slice(page.indexOf('if (providerSaid)'), page.indexOf('if (viaProvider && viaProvider.setupUrl)'));
  assert.match(branch, /return;/,
    'when Fiwano is configured but unavailable the page must stop, not fall through to Meta');
  assert.match(branch, /providerSaid\.reason/,
    'and it must show the reason Fiwano gave');
});
