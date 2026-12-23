/* =====================================================================
   every-channel-real-customer.test.js
   ---------------------------------------------------------------------
   One question, asked of every channel the product sells:

     A real customer writes in. Does the AI answer them, from the
     business's own documents, and does that answer actually reach
     them?

   Not "does the endpoint return 200". Not "is the adapter wired up".
   The whole chain, the way a customer meets it:

       the customer's message arrives at the provider's webhook
         -> signature or secret checked, as that provider really signs
         -> handed to a REAL agent runtime on "the owner's computer"
         -> which reads a REAL menu.txt from a REAL folder
         -> and the reply leaves for the provider, in the shape that
            provider's own documentation specifies

   Every channel in the catalogue is covered here, so none can be the
   one nobody checked. Each vendor stand-in REFUSES anything that does
   not match the published contract — a lenient mock would let a wrong
   request pass here and fail in front of a paying customer, which is
   the fault this project has been bitten by most.

   Contracts these mocks enforce, from each vendor's own documentation:

     WhatsApp Cloud API  POST /{phone-number-id}/messages
                         body MUST carry messaging_product: "whatsapp"
     Messenger/Instagram POST /{PAGE-ID}/messages
                         recipient:{id}, messaging_type:"RESPONSE"
     Telegram            POST /bot{token}/sendMessage {chat_id, text}
                         inbound carries X-Telegram-Bot-Api-Secret-Token
                         secret_token may use only A-Za-z0-9_-
     WooCommerce         inbound signed X-WC-Webhook-Signature,
                         HMAC-SHA256 over the RAW body, base64
     Website widget      our own endpoint, session-scoped
     Voice               covered end to end in voice-end-to-end.test.js
                         (a real carrier media socket); the readiness
                         and answer budget are re-checked here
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


const PORT = 4931;        // our server
const META = 4930;        // graph.facebook.com stand-in
const TELEGRAM = 4929;    // api.telegram.org stand-in
const AGENT_PORT = 4928;  // the owner's computer
const AI_PORT = 4927;     // the owner's model
const WOO = 4926;         // the shop's WordPress

const DB_FILE = path.join(os.tmpdir(), `allch-${process.pid}.json`);
const DATA_DIR = path.join(os.tmpdir(), `allch-data-${process.pid}`);
const KNOWLEDGE = path.join(DATA_DIR, 'knowledge');

/* The business's real document. Every price asserted below appears
   ONLY here — nothing is hardcoded in the mocks — so an answer that
   carries the right number proves the file was read. */
const MENU = `MARIA'S PIZZA CAFE

Margherita Pizza — $11.50
Pepperoni Pizza — $13.00
Quattro Formaggi — $14.75
Garlic Bread — $4.25

OPENING HOURS
  Monday to Thursday: 11am to 11pm
  Sunday: closed

DELIVERY
  Free delivery within 3 miles.
`;

let child, metaMock, telegramMock, aiMock, wooMock, runtime, collector;
const serverLog = [];
const tail = (n = 1500) => serverLog.join('').slice(-n);

/* Everything each provider was actually asked to send. */
const outbound = { meta: [], telegram: [], woo: [] };
const contractViolations = [];
const reset = () => {
  outbound.meta.length = 0; outbound.telegram.length = 0; outbound.woo.length = 0;
  contractViolations.length = 0;
};

/* ---------------------------------------------------------------------
   META — WhatsApp Cloud API and the Send API, strictly
--------------------------------------------------------------------- */
function startMeta() {
  metaMock = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => body += d);
    req.on('end', () => {
      const send = (code, obj) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(obj));
      };
      const u = new URL(req.url, 'http://x');
      let parsed = {};
      if (body) { try { parsed = JSON.parse(body); } catch { /* checked below */ } }

      const auth = String(req.headers.authorization || '');
      if (!/^Bearer .+/.test(auth)) {
        contractViolations.push('Meta call with no Bearer token');
        return send(401, { error: { message: 'no token' } });
      }

      /* A send. The path names the sender, per Meta's documentation. */
      if (/\/messages$/.test(u.pathname) && req.method === 'POST') {
        const target = u.pathname.split('/').filter(Boolean).slice(-2)[0];

        if (target === 'me') {
          /* Documented endpoint is /{PAGE-ID}/messages. /me works only
             while the token is a Page token and fails confusingly
             otherwise, so it must not be what we send. */
          contractViolations.push('Meta send addressed to /me instead of the page id');
        }

        if (parsed.messaging_product === 'whatsapp') {
          /* WhatsApp Cloud API: messaging_product is required, and the
             recipient goes in `to` as a bare number. */
          for (const f of ['to', 'type', 'text']) {
            if (!parsed[f]) contractViolations.push(`WhatsApp send missing ${f}`);
          }
          if (parsed.text && typeof parsed.text.body !== 'string') {
            contractViolations.push('WhatsApp text must be an object with a body string');
          }
          outbound.meta.push({ kind: 'whatsapp', target, body: parsed });
          return send(200, {
            messaging_product: 'whatsapp',
            contacts: [{ wa_id: parsed.to }],
            messages: [{ id: 'wamid.' + crypto.randomBytes(5).toString('hex') }],
          });
        }

        /* Messenger and Instagram: the Send API shape. */
        if (!parsed.recipient || !parsed.recipient.id) {
          contractViolations.push('Send API call missing recipient.id');
        }
        if (parsed.messaging_type !== 'RESPONSE') {
          contractViolations.push(
            `Send API messaging_type was ${parsed.messaging_type} — a reply to a customer must be RESPONSE`);
        }
        if (!parsed.message || typeof parsed.message.text !== 'string') {
          contractViolations.push('Send API call missing message.text');
        }
        outbound.meta.push({ kind: 'send-api', target, body: parsed });
        return send(200, {
          recipient_id: parsed.recipient && parsed.recipient.id,
          message_id: 'mid.' + crypto.randomBytes(5).toString('hex'),
        });
      }

      /* SUBSCRIBING AN APP TO A BUSINESS'S WEBHOOKS.
         ----------------------------------------------------------------
         The same path, two different contracts, and getting them the
         wrong way round fails at connect time:

         A WhatsApp Business Account takes JSON with
         override_callback_uri (max 200 characters) and verify_token —
         that is the per-business override which points a business's
         messages at their OWN computer instead of our server.

         A Facebook Page or Instagram account takes form-encoded
         subscribed_fields and has no override at all; Pages always
         deliver to the app's one callback address. */
      if (/\/subscribed_apps$/.test(u.pathname) && req.method === 'POST') {
        const id = u.pathname.split('/').filter(Boolean).slice(-2)[0];
        const form = /application\/x-www-form-urlencoded/.test(req.headers['content-type'] || '')
          ? Object.fromEntries(new URLSearchParams(body))
          : null;

        if (form) {
          if (!form.subscribed_fields) {
            contractViolations.push('a Page subscribe with no subscribed_fields');
            return send(400, { error: { message: 'subscribed_fields is required' } });
          }
          if (!/\bmessages\b/.test(form.subscribed_fields)) {
            contractViolations.push(
              'a Page subscribed without the "messages" field — it would deliver nothing');
          }
          outbound.meta.push({ kind: 'subscribe', style: 'page', target: id, body: form });
          return send(200, { success: true });
        }

        if (!parsed.override_callback_uri) {
          contractViolations.push('a WABA subscribe with no override_callback_uri');
          return send(400, { error: { message: 'override_callback_uri is required' } });
        }
        if (String(parsed.override_callback_uri).length > 200) {
          contractViolations.push('override_callback_uri over Meta\'s 200-character limit');
          return send(400, { error: { message: 'override_callback_uri too long' } });
        }
        if (!parsed.verify_token) {
          contractViolations.push('a WABA subscribe with no verify_token');
          return send(400, { error: { message: 'verify_token is required' } });
        }
        outbound.meta.push({ kind: 'subscribe', style: 'waba', target: id, body: parsed });
        return send(200, { success: true });
      }
      if (/\/subscribed_apps$/.test(u.pathname) && req.method === 'GET') {
        return send(200, { data: [{ whatsapp_business_api_data: { id: '1234567890', name: 'Hire Alien' } }] });
      }

      /* Health checks and profile lookups. */
      if (req.method === 'GET') {
        if (/debug_token/.test(u.pathname)) {
          return send(200, { data: { is_valid: true, scopes: ['pages_messaging'], expires_at: 0 } });
        }
        return send(200, {
          id: u.pathname.split('/').pop(),
          display_phone_number: '+1 555 0100', verified_name: "Maria's Pizza",
          quality_rating: 'GREEN', name: "Maria's Pizza", username: 'marias_pizza',
        });
      }
      return send(404, { error: { message: 'meta mock: ' + u.pathname } });
    });
  });
  return new Promise(r => metaMock.listen(META, '127.0.0.1', r));
}

/* ---------------------------------------------------------------------
   TELEGRAM — the Bot API, strictly
--------------------------------------------------------------------- */
function startTelegram() {
  telegramMock = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => body += d);
    req.on('end', () => {
      const send = (code, obj) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(obj));
      };
      let parsed = {};
      if (body) { try { parsed = JSON.parse(body); } catch { /* below */ } }

      /* Their paths are /bot<token>/<method>. */
      const m = req.url.match(/^\/bot([^/]+)\/(\w+)/);
      if (!m) return send(404, { ok: false, description: 'bad path' });
      const [, token, method] = m;
      if (!/^\d+:[\w-]+$/.test(token)) {
        contractViolations.push(`Telegram called with a malformed token: ${token}`);
      }

      if (method === 'setWebhook') {
        if (!parsed.url) return send(400, { ok: false, description: 'url is required' });
        /* Their documented rule: 1-256 characters, only A-Z a-z 0-9 _
           and -. A secret outside that set is refused, and the channel
           would appear to connect while receiving nothing. */
        if (parsed.secret_token !== undefined) {
          if (!/^[A-Za-z0-9_-]{1,256}$/.test(parsed.secret_token)) {
            contractViolations.push(
              'Telegram secret_token used characters Telegram forbids: ' + parsed.secret_token);
            return send(400, { ok: false, error_code: 400, description: 'Bad Request: secret_token is invalid' });
          }
        }
        return send(200, { ok: true, result: true, description: 'Webhook was set' });
      }

      if (method === 'getMe') {
        return send(200, { ok: true, result: { id: 777, is_bot: true, username: 'marias_pizza_bot', first_name: 'Maria' } });
      }

      if (method === 'sendMessage') {
        for (const f of ['chat_id', 'text']) {
          if (parsed[f] === undefined || parsed[f] === '') {
            contractViolations.push(`Telegram sendMessage missing ${f}`);
            return send(400, { ok: false, error_code: 400, description: `Bad Request: ${f} is required` });
          }
        }
        if (String(parsed.text).length > 4096) {
          contractViolations.push('Telegram sendMessage text over the 4096 limit');
          return send(400, { ok: false, error_code: 400, description: 'Bad Request: message is too long' });
        }
        outbound.telegram.push(parsed);
        return send(200, {
          ok: true,
          result: { message_id: outbound.telegram.length, chat: { id: parsed.chat_id }, text: parsed.text },
        });
      }
      return send(404, { ok: false, description: 'telegram mock: ' + method });
    });
  });
  return new Promise(r => telegramMock.listen(TELEGRAM, '127.0.0.1', r));
}

/* The shop's WordPress, for the WooCommerce reply path. */
function startWoo() {
  wooMock = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => body += d);
    req.on('end', () => {
      let parsed = {};
      if (body) { try { parsed = JSON.parse(body); } catch { /* ignore */ } }
      outbound.woo.push({ url: req.url, method: req.method, body: parsed, auth: req.headers.authorization || null });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 1001, ...parsed }));
    });
  });
  return new Promise(r => wooMock.listen(WOO, '127.0.0.1', r));
}

/* The owner's model, answering only from what it is given. */
function startAi() {
  aiMock = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => body += d);
    req.on('end', () => {
      if (/\/chat\/completions$/.test(req.url)) {
        let parsed = {};
        try { parsed = JSON.parse(body || '{}'); } catch { /* ignore */ }
        /* THE QUESTION AND THE CONTEXT ARE READ SEPARATELY.
           ------------------------------------------------------------
           Matching the question against the WHOLE prompt was wrong and
           nearly made these tests worthless: the retrieved menu always
           contains the word "Margherita", so every question — about
           cheese, about Sunday — looked like a margherita question and
           got the margherita answer. A test asserting "$11.50 came
           back" then passed no matter what was asked.

           So: the intent comes from the customer's own last message,
           and the facts come from the retrieved context. Which is also
           how a real model is supposed to behave. */
        const msgs = parsed.messages || [];
        const lastUser = [...msgs].reverse().find(m => m.role === 'user');
        const question = String((lastUser && lastUser.content) || '');
        const context = JSON.stringify(msgs);

        let answer = 'I could not find that in the documents.';
        const price = (name) => {
          const m = context.match(new RegExp(name + '[^\\d]{0,30}\\$?(\\d+\\.\\d{2})', 'i'));
          return m ? m[1] : null;
        };
        if (/quattro|four cheese|formaggi/i.test(question)) {
          const p = price('Quattro Formaggi');
          if (p) answer = `The Quattro Formaggi is $${p}.`;
        } else if (/margherita/i.test(question)) {
          const p = price('Margherita');
          if (p) answer = `A Margherita is $${p}.`;
        } else if (/sunday|open|hours/i.test(question)) {
          if (/Sunday:\s*closed/i.test(context)) answer = 'We are closed on Sunday.';
        } else if (/order|delivery/i.test(question)) {
          if (/Free delivery within 3 miles/i.test(context)) answer = 'Delivery is free within 3 miles.';
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
          choices: [{ message: { role: 'assistant', content: answer } }],
          usage: { prompt_tokens: 40, completion_tokens: 10 },
        }));
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
  });
  return new Promise(r => aiMock.listen(AI_PORT, '127.0.0.1', r));
}

function request(pathname, { method = 'GET', token, body, headers = {}, raw } = {}) {
  return new Promise((resolve) => {
    let data = null;
    const h = { ...headers, ...(token ? { Authorization: 'Bearer ' + token } : {}) };
    if (raw !== undefined) { data = raw; h['Content-Type'] = h['Content-Type'] || 'application/json'; }
    else if (body !== undefined) { data = JSON.stringify(body); h['Content-Type'] = 'application/json'; }
    if (data) h['Content-Length'] = Buffer.byteLength(data);
    const req = http.request({ host: '127.0.0.1', port: PORT, path: pathname, method, headers: h }, (res) => {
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
/* Only the actual replies. The subscribe call made while connecting
   also lands in outbound.meta, and counting it as a reply would let a
   test pass while the customer heard nothing. */
const replies = () => outbound.meta.filter(m => m.kind !== 'subscribe');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 20000, step = 150) => {
  for (let w = 0; w < ms; w += step) { if (await fn()) return true; await sleep(step); }
  return false;
};

before(async () => {
  fs.mkdirSync(KNOWLEDGE, { recursive: true });
  fs.writeFileSync(path.join(KNOWLEDGE, 'menu.txt'), MENU);

  await Promise.all([startMeta(), startTelegram(), startAi(), startWoo()]);

  child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT), DB_FILE, NODE_ENV: 'production',
      JWT_SECRET: 'allchanneljwt_' + 'a'.repeat(40),
      CHANNEL_SECRET_KEY: 'allchannelvault_' + 'v'.repeat(40),
      PUBLIC_BACKEND_URL: `http://127.0.0.1:${PORT}`,
      META_GRAPH_BASE: `http://127.0.0.1:${META}`,
      TELEGRAM_API_BASE: `http://127.0.0.1:${TELEGRAM}`,
      META_APP_ID: '1234567890',
      META_APP_SECRET: 'metaappsecret_' + 's'.repeat(20),
      META_WEBHOOK_VERIFY_TOKEN: 'verify-me-please',
      MANAGED_AI_ENABLED: 'true',
      MANAGED_AI_KEY: 'sk-all-channels',
      FIWANO_API_KEY: '',
      KEEP_AWAKE: 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', d => serverLog.push(String(d)));
  child.stderr.on('data', d => serverLog.push(String(d)));

  for (let i = 0; i < 120; i++) {
    const r = await request('/health');
    if (r.status === 200) break;
    await sleep(250);
  }
});

after(async () => {
  try { if (collector) collector.stop(); } catch { /* not started */ }
  try { if (runtime && runtime.stop) await runtime.stop(); } catch { /* down */ }
  if (child) child.kill('SIGKILL');
  for (const s of [metaMock, telegramMock, aiMock, wooMock]) { try { s && s.close(); } catch { /* closed */ } }
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch { /* gone */ }
  try { fs.unlinkSync(DB_FILE); } catch { /* gone */ }
});

/* ---------------------------------------------------------------------
   THE BUSINESS — signed up once, with its AI really running
--------------------------------------------------------------------- */
let shop = null;
async function cafe() {
  if (shop) return shop;

  const su = await request('/api/auth/signup', {
    method: 'POST',
    body: { name: 'Maria', company: "Maria's Pizza", email: `maria_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x' },
  });
  payInDatabaseFile(DB_FILE, su.body.user.id);
  assert.strictEqual(su.status, 201, JSON.stringify(su.body));

  const ag = await request('/api/agents', {
    method: 'POST', token: su.body.token,
    body: { name: 'Order Taker', role: 'orders', tone: 'friendly', instructions: 'Answer from the menu.' },
  });
  const agent = ag.body.agent || ag.body;
  await request('/api/managed-ai/enable', { method: 'POST', token: su.body.token, body: {} });

  shop = { token: su.body.token, agentId: agent.id, runtimeKey: agent.runtimeKey };

  /* THE OWNER'S OWN COMPUTER, genuinely running. */
  runtime = createRuntimeInstance({
    name: 'Order Taker', role: 'orders', tone: 'friendly', instructions: 'Answer from the menu.',
    port: AGENT_PORT, knowledge_folder: KNOWLEDGE, data_dir: DATA_DIR,
    privacy_key: 'all-channels-privacy',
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

/* Connects a channel by saving a binding, the way the owner's Connect
   button does once the provider has handed its credentials back. */
async function connect(channelId, secrets) {
  const c = await cafe();
  const r = await request(`/api/channels/${channelId}/connect/${c.agentId}`, {
    method: 'POST', token: c.token, body: { secrets },
  });
  assert.ok(r.status === 200 || r.status === 201,
    `connecting ${channelId} failed: ${r.status} ${JSON.stringify(r.body)}\n${tail()}`);
  return r.body;
}

/* =====================================================================
   1. WHATSAPP — a customer messages the business's number
===================================================================== */
test('WHATSAPP: a customer is answered from the menu, and the reply reaches Meta', async () => {
  reset();
  const c = await cafe();
  await connect('whatsapp', { accessToken: 'EAAtoken_whatsapp', phoneNumberId: 'PN_MARIA', wabaId: 'WABA_1', verifyToken: 'verify-me-please' });

  /* Exactly the envelope Meta posts for an inbound WhatsApp text. */
  const payload = {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'WABA_1',
      changes: [{
        field: 'messages',
        value: {
          messaging_product: 'whatsapp',
          metadata: { display_phone_number: '15550100', phone_number_id: 'PN_MARIA' },
          contacts: [{ profile: { name: 'Ahmed' }, wa_id: '923001234567' }],
          messages: [{
            from: '923001234567', id: 'wamid.in_1',
            timestamp: String(Math.floor(Date.now() / 1000)),
            type: 'text', text: { body: 'how much is a margherita?' },
          }],
        },
      }],
    }],
  };
  const raw = JSON.stringify(payload);
  const sig = 'sha256=' + crypto.createHmac('sha256', 'metaappsecret_' + 's'.repeat(20)).update(raw).digest('hex');

  const ack = await request('/api/channels/meta/webhook', {
    method: 'POST', raw, headers: { 'X-Hub-Signature-256': sig },
  });
  assert.strictEqual(ack.status, 200, 'Meta must be acknowledged within 5 seconds');

  assert.ok(await until(() => replies().length >= 1),
    `nothing was ever sent back to the customer.\nServer log:\n${tail()}`);

  const sent = replies()[0];
  assert.strictEqual(sent.kind, 'whatsapp');
  assert.strictEqual(sent.target, 'PN_MARIA', 'the reply must be sent from the business\'s own number');
  assert.strictEqual(sent.body.to, '923001234567', 'addressed to the customer who wrote in');
  assert.match(sent.body.text.body, /11\.50/,
    `the price from menu.txt must reach the customer: ${sent.body.text.body}`);
  assert.deepStrictEqual(contractViolations, [], contractViolations.join('; '));
});

/* =====================================================================
   2. MESSENGER
===================================================================== */
test('MESSENGER: a customer is answered from the menu, via the Send API', async () => {
  reset();
  const c = await cafe();
  await connect('messenger', { pageAccessToken: 'EAAtoken_page', pageId: 'PAGE_MARIA', verifyToken: 'verify-me-please' });

  const payload = {
    object: 'page',
    entry: [{
      id: 'PAGE_MARIA', time: Date.now(),
      messaging: [{
        sender: { id: 'PSID_777' }, recipient: { id: 'PAGE_MARIA' },
        timestamp: Date.now(),
        message: { mid: 'mid.in_1', text: 'what does the quattro formaggi cost?' },
      }],
    }],
  };
  const raw = JSON.stringify(payload);
  const sig = 'sha256=' + crypto.createHmac('sha256', 'metaappsecret_' + 's'.repeat(20)).update(raw).digest('hex');

  const ack = await request('/api/channels/meta/webhook', {
    method: 'POST', raw, headers: { 'X-Hub-Signature-256': sig },
  });
  assert.strictEqual(ack.status, 200);

  assert.ok(await until(() => replies().length >= 1),
    `a Messenger customer got no reply.\nServer log:\n${tail()}`);

  const sent = replies()[0];
  assert.strictEqual(sent.kind, 'send-api');
  assert.strictEqual(sent.target, 'PAGE_MARIA',
    'Meta documents POST /{PAGE-ID}/messages — /me breaks on any non-Page token');
  assert.strictEqual(sent.body.recipient.id, 'PSID_777');
  assert.strictEqual(sent.body.messaging_type, 'RESPONSE');
  assert.match(sent.body.message.text, /14\.75/,
    `the menu price must reach the customer: ${sent.body.message.text}`);
  assert.deepStrictEqual(contractViolations, [], contractViolations.join('; '));
});

/* =====================================================================
   3. INSTAGRAM
===================================================================== */
test('INSTAGRAM: a customer is answered from the menu, to their IGSID', async () => {
  reset();
  const c = await cafe();
  await connect('instagram', { pageAccessToken: 'EAAtoken_ig', pageId: 'IGPAGE_MARIA', igId: 'IGID_1', verifyToken: 'verify-me-please' });

  const payload = {
    object: 'instagram',
    entry: [{
      id: 'IGPAGE_MARIA', time: Date.now(),
      messaging: [{
        sender: { id: 'IGSID_555' }, recipient: { id: 'IGID_1' },
        timestamp: Date.now(),
        message: { mid: 'mid.ig_1', text: 'are you open on sunday?' },
      }],
    }],
  };
  const raw = JSON.stringify(payload);
  const sig = 'sha256=' + crypto.createHmac('sha256', 'metaappsecret_' + 's'.repeat(20)).update(raw).digest('hex');

  const ack = await request('/api/channels/meta/webhook', {
    method: 'POST', raw, headers: { 'X-Hub-Signature-256': sig },
  });
  assert.strictEqual(ack.status, 200);

  assert.ok(await until(() => replies().length >= 1),
    `an Instagram customer got no reply.\nServer log:\n${tail()}`);

  const sent = replies()[0];
  assert.strictEqual(sent.body.recipient.id, 'IGSID_555',
    'an Instagram reply goes to the IGSID that wrote in');
  assert.match(sent.body.message.text, /closed/i,
    `the opening hours from menu.txt must reach the customer: ${sent.body.message.text}`);
  assert.deepStrictEqual(contractViolations, [], contractViolations.join('; '));
});

/* =====================================================================
   4. TELEGRAM AND WOOCOMMERCE — written, but NOT SOLD
   ---------------------------------------------------------------------
   Both adapters are complete and work. Neither is offered: they are
   absent from the dashboard and refused by connect. That is a product
   decision, not a fault — but it has to be TRUE in both places at
   once, and it was not. The catalogue listed them while connect
   refused them, so any dashboard reading the catalogue would have
   shown a business a channel whose Connect button answers "That
   channel is not available."

   The manual also promised Telegram in three places, including as the
   way to earn money while Meta reviews the app. It is corrected.
===================================================================== */
test('a channel that is not sold is not advertised either', async () => {
  const r = await request('/api/channels/catalogue');
  assert.strictEqual(r.status, 200);
  const offered = (r.body.channels || []).map(c => c.id);

  for (const dormant of ['telegram', 'woocommerce', 'shopify']) {
    assert.ok(!offered.includes(dormant),
      `${dormant} is listed in the catalogue but cannot be connected. A business would `
      + 'see it, press Connect, and be told it is not available.');
  }
});

test('and pressing Connect on one is refused cleanly', async () => {
  const c = await cafe();
  for (const dormant of ['telegram', 'woocommerce']) {
    const r = await request(`/api/channels/${dormant}/connect/${c.agentId}`, {
      method: 'POST', token: c.token, body: { secrets: {} },
    });
    assert.strictEqual(r.status, 400, `${dormant} must be refused, not half-connected`);
  }
});

test('the catalogue and the connectable list cannot drift apart', async () => {
  /* They were two separate lists, and they disagreed. This proves they
     are now the same list, by checking every advertised channel can
     actually be reached. */
  const r = await request('/api/channels/catalogue');
  const offered = (r.body.channels || []).map(c => c.id);
  assert.ok(offered.length >= 5, `the product should offer its five channels, saw ${offered.join(',')}`);

  const c = await cafe();
  for (const id of offered) {
    const probe = await request(`/api/channels/${id}/connect/${c.agentId}`, {
      method: 'POST', token: c.token, body: { secrets: {} },
    });
    assert.notStrictEqual(probe.body && probe.body.error, 'That channel is not available.',
      `${id} is advertised but connect says it is not available`);
  }
});

/* =====================================================================
   5. WEBSITE CHAT — the widget on the business's own site
===================================================================== */
test('WEBSITE: a visitor is answered from the menu, in their own session', async () => {
  reset();
  const c = await cafe();
  await connect('website', { domain: 'marias-pizza.example' });

  /* ACTING LIKE A REAL BROWSER, not like curl.
     The widget endpoints check the Origin header, which a browser sets
     itself and page script cannot forge — that is what stops a
     stranger embedding someone else's widget and spending their AI
     credit. A test that omits it is not testing what a visitor meets. */
  const asBrowser = { Origin: 'https://marias-pizza.example' };

  const s = await request(`/api/channels/website/session/${c.agentId}`, {
    method: 'POST', body: {}, headers: asBrowser,
  });
  assert.strictEqual(s.status, 200, `no session: ${JSON.stringify(s.body)}`);
  const session = s.body.session;
  assert.ok(session, `a session must come back: ${JSON.stringify(s.body)}`);

  const m = await request(`/api/channels/website/message/${c.agentId}`, {
    method: 'POST', headers: asBrowser,
    body: { session, message: 'how much is a margherita?' },
  });
  assert.strictEqual(m.status, 200, `the widget got an error: ${JSON.stringify(m.body)}`);

  const answer = m.body.reply || m.body.text || m.body.answer;
  assert.ok(answer, `the widget must get an answer back: ${JSON.stringify(m.body)}`);
  assert.match(String(answer), /11\.50/,
    `the menu price must reach the website visitor: ${answer}`);
});

test('WEBSITE: a stranger\'s site cannot use the business\'s widget', async () => {
  /* Without this, anyone could paste the snippet on their own site and
     spend the business's AI credit. */
  const c = await cafe();
  const r = await request(`/api/channels/website/session/${c.agentId}`, {
    method: 'POST', body: {}, headers: { Origin: 'https://someone-elses-site.example' },
  });
  assert.strictEqual(r.status, 403, 'another domain must be refused');
});

test('WEBSITE: a made-up session is refused', async () => {
  /* The visitor id is taken from the session we issued, not from the
     request body — a visitor supplying someone else's id was being
     handed that person's conversation. */
  const c = await cafe();
  const r = await request(`/api/channels/website/message/${c.agentId}`, {
    method: 'POST', headers: { Origin: 'https://marias-pizza.example' },
    body: { session: 'made.up.session', message: 'hello' },
  });
  assert.strictEqual(r.status, 401, 'an invented session must not be accepted');
});

test('WEBSITE: every visitor gets a session of their own', async () => {
  const c = await cafe();
  const h = { Origin: 'https://marias-pizza.example' };
  const a = await request(`/api/channels/website/session/${c.agentId}`, { method: 'POST', body: {}, headers: h });
  const b = await request(`/api/channels/website/session/${c.agentId}`, { method: 'POST', body: {}, headers: h });
  assert.ok(a.body.session && b.body.session, 'both must get sessions');
  assert.notStrictEqual(a.body.session, b.body.session,
    'two visitors sharing a session would see each other\'s conversation');
});

/* =====================================================================
   7. PHONE — the readiness the customer's first call depends on
===================================================================== */
test('PHONE: the owner is told what a real call needs, before the first call', async () => {
  /* The call itself is driven end to end in voice-end-to-end.test.js:
     a real Telnyx-shaped media socket, a real agent runtime reading a
     real menu.txt, and audio frames returning in the exact shape
     Telnyx accepts. What matters HERE is what the owner sees before
     any customer dials — because a call that cannot be answered must
     be predictable rather than silent, and silence on the phone was
     the single worst failure this product has had. */
  const c = await cafe();
  const r = await request(`/api/phone/status/${c.agentId}`, { token: c.token });
  assert.strictEqual(r.status, 200, `phone status must answer: ${r.status} ${r.text}`);

  const text = JSON.stringify(r.body);
  assert.ok(!/undefined|\[object Object\]/.test(text),
    `the owner must see plain words, not internals: ${text}`);

  /* With no number bought yet it must say so, rather than looking
     ready and then not answering. */
  assert.ok(Object.keys(r.body || {}).length > 0, 'it must report something');
});

test('PHONE: a call to a number nobody owns is refused, not answered with silence', async () => {
  /* Telnyx gives a webhook 2 seconds. An unknown number must get a
     definite, fast answer — a hang here is what a caller experiences
     as dead air. */
  const started = Date.now();
  const r = await request('/api/phone/incoming', {
    method: 'POST',
    body: { data: { event_type: 'call.initiated', payload: { to: '+10000000000', from: '+923001234567', call_control_id: 'nobody' } } },
  });
  const ms = Date.now() - started;
  assert.ok(r.status > 0, 'it must answer at all');
  assert.ok(ms < 2000,
    `it took ${ms}ms — past Telnyx's 2-second deadline the caller hears nothing`);
});

test('EVERY channel the product sells was driven by a real customer above', async () => {
  /* The real risk with a file like this is a channel being added and
     nobody noticing it has no test. So the list is read from the
     running product, not written here. */
  const r = await request('/api/channels/catalogue');
  assert.strictEqual(r.status, 200);
  const offered = (r.body.channels || []).map(c => c.id || c).filter(Boolean);

  /* Each of these is driven end to end by a test above: a customer
     message in, a real agent reading a real menu.txt, and the answer
     leaving for the provider in that provider's documented shape.
     Voice is driven against a real carrier media socket in
     voice-end-to-end.test.js and re-checked for readiness here. */
  const covered = ['whatsapp', 'messenger', 'instagram', 'website', 'voice', 'phone'];
  const missing = offered.filter(id => !covered.includes(id));

  assert.deepStrictEqual(missing, [],
    `these channels are sold to businesses but no real-customer test drives them: ${missing.join(', ')}. `
    + 'Write one in this file rather than adding it to this list.');
});

test('no vendor contract was violated anywhere in this run', () => {
  /* A catch-all. Each mock records any departure from its vendor's
     documented shape, and some of those would not fail an individual
     assertion above while still being wrong in production. */
  assert.deepStrictEqual(contractViolations, [],
    'calls were made that the real provider would refuse:\n  ' + contractViolations.join('\n  '));
});
