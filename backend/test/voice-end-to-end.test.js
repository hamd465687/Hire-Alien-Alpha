/* =====================================================================
   voice-end-to-end.test.js — a whole call, start to finish
   ---------------------------------------------------------------------
   "When I call that Telnyx number the AI agent must respond... this
    time I don't want silence or any error in this flow", and "it must
    read the documents uploaded and answer from that... it won't happen
    like it says it cannot access the documents".

   Every earlier voice test checked ONE link in the chain: the shape of
   the TeXML, the shape of an audio frame, how long the webhook took.
   Each passed. None of them put a call through, which is why faults
   kept surviving: the pieces were right and the chain was broken.

   This drives the entire chain, with nothing stubbed between the parts
   that matter:

     a signed call webhook
       -> the TeXML we really return
       -> a WebSocket opened to the media address in it, speaking
          Telnyx's protocol
       -> the real bridge, connected to a mock OpenAI Realtime server
       -> the AI greets, and audio comes BACK down the carrier socket
       -> the caller speaks, and their audio reaches the model
       -> the model asks for a document lookup
       -> that lookup travels over the agent's OUTBOUND link to a REAL
          agent runtime on "the owner's computer", which reads an
          actual menu.txt from disk
       -> the price comes back and is handed to the model

   THE BUG THIS FOUND, which no amount of re-reading would have:
   the document lookup still used the OLD architecture. It fetched
   agent.runtimeUrl — the address of the customer's own computer — and
   returned "The business information is not reachable right now" when
   that was missing or local, which it is for every normal customer. So
   asking a price on the phone produced "I cannot look that up", every
   time, no matter how good the documents were. It is the same fault
   that was fixed for WhatsApp months earlier and left in place here.
===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { WebSocketServer, WebSocket } = require('ws');

const { createRuntimeInstance } = require('../../desktop-app/runtime-core/server-core');
const { createCollector } = require('../../desktop-app/runtime-core/message-collector');

/* THE FIXTURE BUSINESS PAYS US.
   Every test in this file assumed that without saying so: a new
   account used to have a free trial, so a business created seconds ago
   was covered. There is no trial, so the fixture states it. The plan
   is written into the server's own database file — the pattern this
   suite already uses to age accounts and suspend agents. */
const { payInDatabaseFile } = require('./helpers/paying-business');


const PORT = 4921;          // the platform server
const TELNYX = 4920;        // mock Telnyx REST
const REALTIME = 4919;      // mock OpenAI Realtime
const AGENT_PORT = 4918;    // the "owner's computer"
const AI_PORT = 4917;       // the owner's AI endpoint

const DB_FILE = path.join(os.tmpdir(), `voice-e2e-${process.pid}.json`);
const DATA_DIR = path.join(os.tmpdir(), `voice-e2e-data-${process.pid}`);
const KNOWLEDGE = path.join(DATA_DIR, 'knowledge');

/* Telnyx signs with Ed25519. */
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const PUBLIC_KEY_B64 = publicKey.export({ type: 'spki', format: 'der' }).subarray(12).toString('base64');

let child, telnyxMock, realtimeMock, realtimeHttp, aiMock, runtime, collector;
const serverLog = [];
const collectorLog = [];
/* The last part of the server's log, for an assertion message. */
const tailLog = (n = 1400) => serverLog.join('').slice(-n);
const bought = [];

/* Everything the mock OpenAI Realtime server was told, so the test can
   assert on the real traffic rather than on intentions. */
const realtime = {
  sessions: [],       // session.update payloads
  appended: [],       // input_audio_buffer.append payloads
  toolOutputs: [],    // function_call_output items handed back
  responseCreates: 0,
  sockets: [],
};

function resetRealtime() {
  realtime.sessions.length = 0;
  realtime.appended.length = 0;
  realtime.toolOutputs.length = 0;
  realtime.responseCreates = 0;
}

/* ---------------------------------------------------------------------
   MOCK OPENAI REALTIME

   Faithful to the parts the bridge uses: it accepts a session.update,
   and on response.create it streams audio deltas back. It can also be
   told to issue a function call, which is how a document lookup starts.
--------------------------------------------------------------------- */
function startRealtime() {
  /* THE HTTP SERVER REFERENCE IS KEPT ON PURPOSE.

     A WebSocketServer attached to an http server does not own it:
     closing the WebSocketServer leaves that listening socket open, node
     sees a live handle, and the test process never exits. The first run
     of this file passed every assertion and then hung until it was
     killed, which reads like a broken test rather than a leaked
     socket. */
  realtimeHttp = http.createServer();
  const server = realtimeHttp;
  realtimeMock = new WebSocketServer({ server });

  realtimeMock.on('connection', (ws) => {
    realtime.sockets.push(ws);

    const send = (obj) => { try { ws.send(JSON.stringify(obj)); } catch { /* closed */ } };

    /* The real API announces the session first. */
    send({ type: 'session.created', session: { id: 'sess_mock' } });

    ws.on('message', (buf) => {
      let msg;
      try { msg = JSON.parse(String(buf)); } catch { return; }

      if (msg.type === 'session.update') {
        realtime.sessions.push(msg.session || {});
        /* THE REAL API CONFIRMS THE SESSION, SO THIS ONE MUST TOO.
           Without it the bridge only ever reaches its two-second
           fallback, which means this harness exercised a path real
           calls do not take — and could not have caught a fault in
           the path they DO take. A mock that is easier to satisfy
           than the real thing has already cost this project several
           releases. */
        send({ type: 'session.updated', session: msg.session || {} });
        return;
      }
      if (msg.type === 'input_audio_buffer.append') {
        realtime.appended.push(msg.audio);
        return;
      }
      if (msg.type === 'conversation.item.create') {
        const item = msg.item || {};
        if (item.type === 'function_call_output') realtime.toolOutputs.push(item.output);
        return;
      }
      if (msg.type === 'response.create') {
        realtime.responseCreates++;
        /* Speak. Three deltas, because one frame proves nothing about a
           stream and the carrier must receive each of them. */
        for (let i = 0; i < 3; i++) {
          send({
            type: 'response.audio.delta',
            delta: Buffer.from(`greeting-audio-chunk-${realtime.responseCreates}-${i}`).toString('base64'),
          });
        }
        send({
          type: 'response.audio_transcript.done',
          transcript: realtime.responseCreates === 1
            ? 'Good afternoon, Corner Cafe, this is Order Taker. How can I help?'
            : 'A margherita is eleven fifty.',
        });
        send({ type: 'response.done', response: { usage: { input_tokens: 10, output_tokens: 20 } } });
      }
    });
  });

  return new Promise(r => server.listen(REALTIME, '127.0.0.1', r));
}

/* Asks the mock to issue a function call on the live session, the way
   the model does when it needs to look something up. */
function askModelToLookUp(question) {
  const ws = realtime.sockets[realtime.sockets.length - 1];
  assert.ok(ws, 'the bridge should have connected to the realtime API');
  ws.send(JSON.stringify({
    type: 'response.function_call_arguments.done',
    name: 'get_business_info',
    call_id: 'call_fn_1',
    arguments: JSON.stringify({ question }),
  }));
}

/* ---------------------------------------------------------------------
   MOCK TELNYX REST — just enough to buy a number
--------------------------------------------------------------------- */
function startTelnyx() {
  telnyxMock = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => body += d);
    req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      const p = u.pathname;
      const send = (c, o) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (!/^Bearer KEY/.test(req.headers.authorization || '')) return send(401, { errors: [{ detail: 'bad key' }] });
      if (p === '/v2/balance') return send(200, { data: { balance: '25.00', currency: 'USD' } });
      if (p === '/v2/phone_numbers' && req.method === 'GET') return send(200, { data: [] });
      if (p === '/v2/available_phone_numbers') {
        const taken = new Set(bought.map(b => b.number));
        const data = [];
        for (let i = 0; data.length < 2 && i < 40; i++) {
          const n = `+1628555${String(300 + i).padStart(4, '0')}`;
          if (!taken.has(n)) {
            data.push({
              phone_number: n, features: [{ name: 'voice' }],
              region_information: [{ region_type: 'rate_center', region_name: 'SAN FRANCISCO' }],
            });
          }
        }
        return send(200, { data });
      }
      if (p === '/v2/texml_applications' && req.method === 'GET') return send(200, { data: [] });
      if (p === '/v2/texml_applications') {
        const b = JSON.parse(body || '{}');
        return send(200, { data: { id: 'app_e2e', friendly_name: b.friendly_name, voice_url: b.voice_url } });
      }
      if (p === '/v2/number_orders' && req.method === 'POST') {
        const b = JSON.parse(body || '{}');
        const n = b.phone_numbers[0].phone_number;
        bought.push({ number: n });
        return send(200, { data: { id: 'ord_e2e', status: 'success', phone_numbers: [{ id: 'pn_e2e', phone_number: n }] } });
      }
      if (/^\/v2\/number_orders\//.test(p)) {
        return send(200, { data: { id: 'ord_e2e', status: 'success', phone_numbers: [{ id: 'pn_e2e', phone_number: bought[0]?.number }] } });
      }
      if (/^\/v2\/phone_numbers\//.test(p)) return send(200, { data: { id: 'pn_e2e' } });
      if (/^\/v2\/number_lookup\//.test(p)) return send(200, { data: { carrier: { name: 'Verizon', type: 'mobile' } } });
      return send(404, { errors: [{ detail: 'mock: ' + p }] });
    });
  });
  return new Promise(r => telnyxMock.listen(TELNYX, '127.0.0.1', r));
}

/* ---------------------------------------------------------------------
   THE OWNER'S OWN AI ENDPOINT

   Echoes back the retrieved context, so the test can prove the MENU
   TEXT reached the model rather than trusting that retrieval ran.
--------------------------------------------------------------------- */
function startAi() {
  aiMock = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => body += d);
    req.on('end', () => {
      if (/\/chat\/completions$/.test(req.url)) {
        let parsed = {};
        try { parsed = JSON.parse(body || '{}'); } catch { /* ignore */ }
        const prompt = JSON.stringify(parsed.messages || []);
        /* Answer FROM the context it was given: if the menu reached the
           prompt, the price is in the reply. If retrieval is broken the
           prompt has no menu and this cannot invent the number. */
        /* WHAT WAS ASKED DECIDES WHAT IS ANSWERED.
           --------------------------------------------------------------
           This used to answer "a margherita is $11.50" whatever the
           question was, which was fine while the only question asked was
           about a margherita. Asked "what pizzas do you have?" it still
           said the same thing — so a test of that question could not
           tell a real answer from the stub's one trick.

           It now reads the DOCUMENTS OUT OF THE PROMPT it was given, as
           a real model would, and lists what it finds. If retrieval is
           broken the prompt has no menu and this cannot invent one. */
        const asked = (() => {
          const msgs = parsed.messages || [];
          const last = [...msgs].reverse().find(x => x.role === 'user');
          return String((last && last.content) || '');
        })();

        const items = [...prompt.matchAll(/([A-Z][A-Za-z ]{3,24})\s+\\?\$(\d+\.\d{2})/g)]
          .map(x => ({ name: x[1].trim(), price: x[2] }))
          /* "PIZZA MENU" and similar headings are not items. */
          .filter(x => !/^(PIZZA|MENU|PIZZA MENU)$/i.test(x.name));

        let reply;
        if (/what .*(have|on the menu|kinds|do you do|offer)/i.test(asked)) {
          reply = items.length
            ? `We have ${items.map(i => `${i.name} at $${i.price}`).join(', ')}.`
            : 'I could not find the menu in the documents.';
        } else {
          const m = prompt.match(/Margherita[^\d]{0,20}\$?(\d+\.\d{2})/i);
          reply = m
            ? `A margherita is $${m[1]}.`
            : 'I could not find that in the documents.';
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
          choices: [{ message: { role: 'assistant', content: reply } }],
          usage: { prompt_tokens: 40, completion_tokens: 10 },
        }));
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
  });
  return new Promise(r => aiMock.listen(AI_PORT, '127.0.0.1', r));
}

function request(pathname, { method = 'GET', token, body, form, signed, port = PORT } = {}) {
  return new Promise((resolve) => {
    let data = null;
    const headers = { ...(token ? { Authorization: 'Bearer ' + token } : {}) };
    if (form) {
      data = new URLSearchParams(form).toString();
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
    } else if (body !== undefined) {
      data = JSON.stringify(body);
      headers['Content-Type'] = 'application/json';
    }
    if (data) headers['Content-Length'] = Buffer.byteLength(data);
    if (signed && data) {
      const ts = Math.floor(Date.now() / 1000).toString();
      const payload = Buffer.concat([Buffer.from(`${ts}|`), Buffer.from(data)]);
      headers['telnyx-timestamp'] = ts;
      headers['telnyx-signature-ed25519'] = crypto.sign(null, payload, privateKey).toString('base64');
    }
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method, headers }, (res) => {
      let b = ''; res.on('data', d => b += d);
      res.on('end', () => {
        let p; try { p = JSON.parse(b); } catch { p = b; }
        resolve({ status: res.statusCode, body: p, text: b });
      });
    });
    req.on('error', e => resolve({ status: 0, body: { error: e.message }, text: '' }));
    if (data) req.write(data);
    req.end();
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 8000, step = 100) => {
  for (let waited = 0; waited < ms; waited += step) {
    if (await fn()) return true;
    await sleep(step);
  }
  return false;
};

before(async () => {
  fs.mkdirSync(KNOWLEDGE, { recursive: true });
  /* A REAL document on disk, which a REAL agent runtime will index and
     retrieve from. Nothing about the menu is hardcoded anywhere else. */
  fs.writeFileSync(path.join(KNOWLEDGE, 'menu.txt'),
    'PIZZA MENU\n\nMargherita $11.50\nPepperoni $13.00\nQuattro Formaggi $15.00\n\n'
    + 'Delivery within 5 miles. Open 11am to 11pm daily.\n');

  await startTelnyx();
  await startRealtime();
  await startAi();

  child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT), DB_FILE, NODE_ENV: 'production',
      JWT_SECRET: 'voicee2ejwt_' + 'z'.repeat(40),
      CHANNEL_SECRET_KEY: 'voicee2evault_' + 'q'.repeat(40),
      VOICE_PROVIDER: 'telnyx',
      TELNYX_API_BASE: `http://127.0.0.1:${TELNYX}`,
      TELNYX_API_KEY: 'KEYvoicee2e',
      TELNYX_PUBLIC_KEY: PUBLIC_KEY_B64,
      PUBLIC_BACKEND_URL: `http://127.0.0.1:${PORT}`,
      MANAGED_AI_ENABLED: 'true',
      MANAGED_AI_KEY: 'sk-voice-e2e',
      /* The bridge talks to the mock instead of OpenAI. */
      OPENAI_REALTIME_URL: `ws://127.0.0.1:${REALTIME}/v1/realtime`,
      KEEP_AWAKE: 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  /* KEPT, NOT DISCARDED. When a call goes quiet the reason is almost
     always in the server's own log — "could not reach the speech
     model", a bad address, a missing key — and a test that throws that
     away makes the one useful clue unavailable. */
  child.stdout.on('data', d => serverLog.push(String(d)));
  child.stderr.on('data', d => serverLog.push(String(d)));

  for (let i = 0; i < 100; i++) {
    const r = await request('/health');
    if (r.status === 200) break;
    await sleep(250);
  }
});

after(async () => {
  try { if (collector) collector.stop(); } catch { /* not started */ }
  try { if (runtime && runtime.stop) await runtime.stop(); } catch { /* already down */ }
  if (child) child.kill('SIGKILL');
  if (telnyxMock) telnyxMock.close();
  if (aiMock) aiMock.close();
  if (realtimeMock) {
    for (const s of realtime.sockets) { try { s.terminate(); } catch { /* already gone */ } }
    realtimeMock.close();
  }
  if (realtimeHttp) { try { realtimeHttp.close(); } catch { /* already closed */ } }
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch { /* gone */ }
  try { fs.unlinkSync(DB_FILE); } catch { /* gone */ }
});

/* The whole setup a real owner goes through, once. */
let shop = null;
async function cafe() {
  if (shop) return shop;

  const su = await request('/api/auth/signup', {
    method: 'POST',
    body: { name: 'Owner', company: 'Corner Cafe', email: `e2e_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x' },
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

  /* THE OWNER'S COMPUTER: a real agent runtime with the real menu. */
  runtime = createRuntimeInstance({
    name: 'Order Taker', role: 'orders', tone: 'friendly',
    instructions: 'Take pizza orders.',
    port: AGENT_PORT,
    knowledge_folder: KNOWLEDGE,
    data_dir: DATA_DIR,
    privacy_key: 'e2e-privacy-key',
    agent_id: shop.agentId,
    runtime_key: shop.runtimeKey,
    ai_endpoint: {
      provider: 'openai-compatible',
      base_url: `http://127.0.0.1:${AI_PORT}/v1`,
      api_key: 'sk-owner', model: 'gpt-4o-mini',
    },
  }, () => {});
  await runtime.start();

  /* And the outbound link, which is how the server reaches it. */
  collector = createCollector(shop.agentId, {
    getAgent: () => ({
      config: {
        platform_api_base: `http://127.0.0.1:${PORT}/api`,
        runtime_key: shop.runtimeKey,
        port: AGENT_PORT,
      },
      running: true, revoked: false,
    }),
    /* Kept rather than silenced: when a call does not reach the CRM the
       reason is in here. */
    log: (m, level) => collectorLog.push(`[${level || 'info'}] ${m}`),
  }).start();

  /* The index is built on start and embedded asynchronously. */
  await sleep(2500);
  return shop;
}

async function provisionNumber(c) {
  const conn = await request(`/api/phone/connect/${c.agentId}`, {
    method: 'POST', token: c.token, body: { method: 'provisioned', country: 'US' },
  });
  assert.strictEqual(conn.status, 200, `could not get a number: ${JSON.stringify(conn.body)}`);
  return conn.body.aiNumber;
}

/* Rings the number and returns the TeXML. */
async function placeCall(aiNumber, callSid) {
  return request('/api/phone/incoming', {
    method: 'POST', signed: true,
    form: { To: aiNumber, From: '+923001112233', CallSid: callSid },
  });
}

/* Connects to the media address the way Telnyx does, and collects every
   frame the server sends back. */
function openCarrierSocket(texml) {
  const m = String(texml).match(/url="(ws[^"]+)"/);
  assert.ok(m, `the answer must carry a stream address: ${String(texml).slice(0, 300)}`);
  const url = m[1];

  const received = [];
  const ws = new WebSocket(url);
  ws.on('message', (buf) => {
    try { received.push(JSON.parse(String(buf))); } catch { received.push({ raw: String(buf) }); }
  });

  const ready = new Promise((resolve, reject) => {
    ws.on('open', resolve);
    ws.on('error', reject);
    setTimeout(() => reject(new Error('the carrier socket was never accepted')), 6000);
  });

  const streamId = 'stream_' + crypto.randomBytes(4).toString('hex');
  return {
    ws, received, ready, streamId, url,
    /* The handshake Telnyx performs. */
    async begin() {
      await ready;
      ws.send(JSON.stringify({ event: 'connected', version: '1.0.0' }));
      ws.send(JSON.stringify({
        event: 'start',
        sequence_number: '1',
        stream_id: streamId,
        start: {
          stream_id: streamId,
          call_control_id: 'cc_e2e',
          media_format: { encoding: 'PCMU', sample_rate: 8000, channels: 1 },
        },
      }));
    },
    /* The caller speaking. */
    speak(text, n = 1) {
      for (let i = 0; i < n; i++) {
        ws.send(JSON.stringify({
          event: 'media',
          sequence_number: String(10 + i),
          stream_id: streamId,
          media: {
            track: 'inbound', chunk: String(i), timestamp: String(i * 20),
            payload: Buffer.from(`${text}-${i}`).toString('base64'),
          },
        }));
      }
    },
    audioBack() { return this.received.filter(f => f && f.event === 'media'); },
    close() { try { ws.close(); } catch { /* already closed */ } },
  };
}

/* =====================================================================
   THE CALL
===================================================================== */

test('the number is bought and the call is answered with a two-way stream', async () => {
  const c = await cafe();
  const aiNumber = await provisionNumber(c);
  assert.match(aiNumber, /^\+1/, 'a real number should be assigned and shown');

  const call = await placeCall(aiNumber, 'e2e_call_answer');
  assert.strictEqual(call.status, 200, `the call was refused: ${call.text.slice(0, 200)}`);
  assert.match(call.text, /<Connect>\s*<Stream\b/, 'the AI must be connected to the call');
  assert.match(call.text, /bidirectionalMode="rtp"/, 'and the stream must be able to carry speech back');
  assert.ok(!/<Say/.test(call.text),
    `the caller must reach the AI, not a recorded message: ${call.text.slice(0, 300)}`);
});

test('THE AI SPEAKS FIRST — audio comes back with the caller saying nothing', async () => {
  /* THE "SILENCE" TEST, and the single most important one in this file.
     A caller must hear a greeting without having to speak first. This
     requires the bridge to connect to the model, ask it for a response
     unprompted, and forward the audio back down the carrier socket. If
     any link in that chain is broken the caller hears nothing — which
     is what was reported, repeatedly. */
  const c = await cafe();
  const aiNumber = await provisionNumber(c);
  resetRealtime();

  const call = await placeCall(aiNumber, 'e2e_call_greeting');
  const carrier = openCarrierSocket(call.text);
  await carrier.begin();

  /* The bridge must open a session with the model. */
  assert.ok(await until(() => realtime.sessions.length > 0),
    'the bridge never opened a session with the speech model — the caller would hear silence.\n'
    + 'Server log:\n' + tailLog());

  /* And ask it to speak, before the caller says anything. */
  assert.ok(await until(() => realtime.responseCreates > 0),
    'the AI was never asked to say anything, so the caller would be greeted by silence');

  /* THE AUDIO MUST ACTUALLY ARRIVE AT THE CARRIER. */
  const got = await until(() => carrier.audioBack().length >= 3);
  assert.ok(got,
    `no audio reached the carrier. The call would answer and go quiet. `
    + `Frames received: ${JSON.stringify(carrier.received).slice(0, 400)}`);

  carrier.close();
});

test('the audio frames are exactly the shape Telnyx accepts', async () => {
  /* Telnyx publishes this schema with additionalProperties:false, so a
     frame carrying Twilio's streamSid is discarded — every frame of the
     AI's speech dropped, and silence from a completely different
     cause. This asserts the frames on the wire, not the code. */
  const c = await cafe();
  const aiNumber = await provisionNumber(c);
  resetRealtime();

  const call = await placeCall(aiNumber, 'e2e_call_shape');
  const carrier = openCarrierSocket(call.text);
  await carrier.begin();
  await until(() => carrier.audioBack().length >= 1);

  const frame = carrier.audioBack()[0];
  assert.ok(frame, 'there must be an audio frame to inspect');
  assert.deepStrictEqual(Object.keys(frame).sort(), ['event', 'media'],
    `a Telnyx audio frame carries only "event" and "media", got ${JSON.stringify(Object.keys(frame))}`);
  assert.strictEqual(frame.event, 'media');
  assert.deepStrictEqual(Object.keys(frame.media), ['payload'],
    `media carries only "payload", got ${JSON.stringify(Object.keys(frame.media))}`);
  assert.ok(!('streamSid' in frame), 'streamSid is Twilio\'s and makes a Telnyx frame invalid');
  assert.match(String(frame.media.payload), /^[A-Za-z0-9+/=]+$/, 'the payload must be base64');

  carrier.close();
});

test('the caller\'s voice reaches the model', async () => {
  /* The other direction. If this is broken the AI talks and never
     listens, which sounds like being ignored. */
  const c = await cafe();
  const aiNumber = await provisionNumber(c);
  resetRealtime();

  const call = await placeCall(aiNumber, 'e2e_call_inbound');
  const carrier = openCarrierSocket(call.text);
  await carrier.begin();
  await until(() => realtime.sessions.length > 0);

  /* Speak AFTER the AI has finished greeting, which is what a caller
     actually does. While the AI is mid-sentence the line is held as
     ours — that is the half-duplex guard that stops it hearing its own
     voice, and the cost of it is asserted in its own test below. */
  await until(() => carrier.audioBack().length >= 1);
  await new Promise(r => setTimeout(r, 700));

  carrier.speak('caller-audio', 4);

  assert.ok(await until(() => realtime.appended.length >= 4),
    `the caller's audio never reached the model — the AI would not hear them. `
    + `Appended: ${realtime.appended.length}`);

  carrier.close();
});

test('talking over the AI is the one thing half duplex costs, and it recovers', async () => {
  /* STATED PLAINLY BECAUSE IT IS A REAL LOSS.

     While the AI is speaking, nothing reaches the model. That is what
     stops it hearing its own voice — the fault that made it talk over
     itself, chop its sentences in half and transcribe its own words as
     the customer's.

     The cost is that a caller who talks ON TOP of the AI is not heard
     for those words. What must never happen is that the line stays
     deaf afterwards: the moment the AI stops, the caller gets through.
     That is the property this asserts, because losing it would be the
     dead line again by another route. */
  const c = await cafe();
  const aiNumber = await provisionNumber(c);
  resetRealtime();

  const call = await placeCall(aiNumber, 'e2e_call_overlap');
  const carrier = openCarrierSocket(call.text);
  await carrier.begin();
  await until(() => carrier.audioBack().length >= 1);

  /* Straight over the top of the greeting. */
  carrier.speak('over-the-top', 3);
  await new Promise(r => setTimeout(r, 200));
  const during = realtime.appended.length;

  /* Now the AI has finished, and the caller is still talking. */
  await new Promise(r => setTimeout(r, 700));
  carrier.speak('after-the-greeting', 3);

  assert.ok(await until(() => realtime.appended.length > during),
    'the caller spoke after the AI had finished and was still not heard. The guard that '
    + 'keeps the AI from hearing itself has become a permanent block, which is the silent '
    + 'line again by another route.');

  carrier.close();
});

/* =====================================================================
   THE DOCUMENTS — "it says it cannot access the documents"
===================================================================== */

test('THE AI CAN LOOK UP THE MENU ON A LIVE CALL, over the outbound link', async () => {
  /* THE BUG THIS TEST FOUND.

     The lookup used to fetch agent.runtimeUrl — the address of the
     business's own computer — and return

         "The business information is not reachable right now."

     whenever that address was missing or local, which it is for every
     normal customer, because their app connects OUTBOUND to us. So
     every price question on the phone was answered with "I cannot look
     that up", regardless of the documents. It is the same fault that
     was found and fixed for WhatsApp, left in place on the voice path.

     Here the lookup has to travel the whole way: server -> the agent's
     open link -> a real runtime on "the owner's computer" -> its index
     of a real menu.txt -> back. Nothing about the price is hardcoded
     outside that file. */
  const c = await cafe();
  const aiNumber = await provisionNumber(c);
  resetRealtime();

  const call = await placeCall(aiNumber, 'e2e_call_lookup');
  const carrier = openCarrierSocket(call.text);
  await carrier.begin();
  await until(() => realtime.sessions.length > 0);

  /* The tool must be offered to the model in the first place. */
  const session = realtime.sessions[0] || {};
  const toolNames = (session.tools || []).map(t => t.name || (t.function && t.function.name));
  assert.ok(toolNames.includes('get_business_info'),
    `the model must be given the lookup tool, got: ${JSON.stringify(toolNames)}`);

  /* The caller asks a price, and the model calls the tool. */
  carrier.speak('how-much-is-a-margherita', 2);
  await sleep(200);
  askModelToLookUp('How much is a margherita?');

  /* The answer must come back to the model, and it must contain the
     price FROM THE DOCUMENT. */
  const answered = await until(() => realtime.toolOutputs.length > 0, 15000);
  assert.ok(answered,
    'the lookup never came back to the model, so the AI had nothing to tell the caller');

  const out = JSON.stringify(realtime.toolOutputs);
  assert.ok(!/not reachable|cannot be reached|could not look/i.test(out),
    `THE AI WAS TOLD IT CANNOT REACH THE DOCUMENTS. This is the reported fault. Got: ${out}`);
  assert.match(out, /11\.50/,
    `the price from menu.txt must reach the model. Got: ${out}`);

  /* And having been given the answer, the model is asked to speak it. */
  assert.ok(await until(() => realtime.responseCreates >= 2, 8000),
    'after a lookup the AI must be prompted to say the answer out loud');

  carrier.close();
});

/* =====================================================================
   "WHAT PIZZA DO YOU HAVE?" — THE QUESTION THE OWNER ACTUALLY ASKED
   ---------------------------------------------------------------------
   THE OWNER'S REPORT: "the AI agent does not read the documents — when
   on a call I asked what pizza do you have, it does not answer
   properly."

   The test above proves a PRICE reaches the model from the real
   menu.txt. A price is the easy case: the agent plainly cannot know it,
   and the instructions always said to look prices up.

   "What do you have?" is the hard case, and the one that failed. The
   model knows what pizzas are, so it can answer that question warmly
   and plausibly without ever looking at anything — and nothing it was
   told felt like a rule against doing so.

   So this drives the same end-to-end path with that question, and
   requires the business's OWN items to come back: three names that
   exist only in a file on the owner's computer.
===================================================================== */
test('ASKED WHAT IS ON THE MENU, THE DOCUMENTS ANSWER — not the model', async () => {
  const c = await cafe();
  const aiNumber = await provisionNumber(c);
  resetRealtime();

  const call = await placeCall(aiNumber, 'e2e_call_menu');
  const carrier = openCarrierSocket(call.text);
  await carrier.begin();
  await until(() => realtime.sessions.length > 0);

  /* THE INSTRUCTION THE MODEL IS WORKING FROM must require the lookup
     for this kind of question, by name. Checked here because this is
     the real session the model was given, not a brief built in
     isolation. */
  const session = realtime.sessions[0] || {};
  const instructions = String(session.instructions
    || (session.session && session.session.instructions) || '');
  assert.match(instructions, /LOOK IT UP BEFORE YOU ANSWER/,
    'the model was not told to look things up before answering');
  assert.match(instructions, /what is on the menu/i,
    'the model was never told that "what is on the menu?" is a question it must look up — '
    + 'and it will answer that one from its own head, because it knows what pizzas are');

  carrier.speak('what-pizza-do-you-have', 2);
  await sleep(200);
  askModelToLookUp('What pizzas do you have?');

  const answered = await until(() => realtime.toolOutputs.length > 0, 15000);
  assert.ok(answered, 'the lookup never came back, so the agent had nothing to read out');

  const out = JSON.stringify(realtime.toolOutputs);
  assert.ok(!/not reachable|cannot be reached|could not look/i.test(out),
    `the agent was told it cannot reach the documents: ${out}`);

  /* The business's own items, which exist only in its own file. A
     general answer about pizza cannot contain these. */
  for (const item of ['Margherita', 'Pepperoni', 'Quattro Formaggi']) {
    assert.match(out, new RegExp(item, 'i'),
      `"${item}" is on this business's menu and did not reach the model, so whatever it `
      + `says next about the menu is its own invention. Got: ${out}`);
  }

  assert.ok(await until(() => realtime.responseCreates >= 2, 8000),
    'after the lookup the agent must be prompted to say the answer out loud');

  carrier.close();
});

test('the lookup tells the agent to CARRY ON when the owner\'s computer is off', async () => {
  /* THIS TEST USED TO REQUIRE THE FAULT.
     ------------------------------------------------------------------
     It asserted that a failed lookup told the agent to "offer to take a
     message", because that seemed like the kind thing to do with an
     honest failure. The owner then heard what it produces on a real
     call: the agent saying it could not reach the business because the
     system was not connected, and asking for their details so somebody
     could call them back to confirm an order it was perfectly capable
     of taking itself.

     "Offer to take a message" is the wrong remedy for ONE lookup
     failing. The order can still be taken, written down, given a
     reference and delivered to the business — the platform holds it
     until their computer collects it. So what is required here is the
     opposite: say so about that one detail, and carry on with the job.

     What stays is the part that was always right: it must not invent a
     price it could not look up.

     Tested with a business whose app has NEVER been opened, rather than
     by stopping the running one. Stopping the collector does not make
     the server consider the link closed straight away — it holds the
     entry until its poll window lapses — so the first version of this
     test asked for a lookup while the link was still live, got the
     right answer, and failed. The premise was wrong, not the product.
     A business that never connected is the real version of this
     situation anyway: the owner downloaded the app and has not run it. */
  const su = await request('/api/auth/signup', {
    method: 'POST',
    body: { name: 'Never', company: 'Never Opened Cafe', email: `never_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x' },
  });
  payInDatabaseFile(DB_FILE, su.body.user.id);
  assert.strictEqual(su.status, 201, JSON.stringify(su.body));
  const ag = await request('/api/agents', {
    method: 'POST', token: su.body.token,
    body: { name: 'Order Taker', role: 'orders', tone: 'friendly', instructions: 'Take orders.' },
  });
  const agent = ag.body.agent || ag.body;
  await request('/api/managed-ai/enable', { method: 'POST', token: su.body.token, body: {} });

  const conn = await request(`/api/phone/connect/${agent.id}`, {
    method: 'POST', token: su.body.token, body: { method: 'provisioned', country: 'US' },
  });
  assert.strictEqual(conn.status, 200, `could not get a number: ${JSON.stringify(conn.body)}`);

  resetRealtime();
  const call = await placeCall(conn.body.aiNumber, 'e2e_call_offline');
  assert.strictEqual(call.status, 200, `the call should still be answered: ${call.text.slice(0, 200)}`);

  const carrier = openCarrierSocket(call.text);
  await carrier.begin();
  assert.ok(await until(() => realtime.sessions.length > 0),
    'the call must still be answered and the AI still speak, even with the app closed.\n'
    + 'Server log:\n' + tailLog());

  askModelToLookUp('How much is a margherita?');

  assert.ok(await until(() => realtime.toolOutputs.length > 0, 15000),
    'even a failed lookup must come back, or the AI waits in silence');

  const out = JSON.stringify(realtime.toolOutputs);

  assert.match(out, /CARRY ON WITH THE JOB/,
    `the agent is not told to finish the order, so it improvises its way out — and what it `
    + `improvises is an apology and a call back: ${out}`);
  assert.ok(!/offer to take a message/i.test(out),
    'the agent is still told to take a message because one lookup failed');
  assert.ok(!/their computer is not connected/i.test(out),
    'the agent is still told to explain our plumbing to the caller');

  assert.match(out, /[Nn]ever invent a price|not guess|do not guess/,
    'carrying on must not mean guessing: the one thing it could not look up is still the '
    + 'one thing it must not make up');
  assert.ok(!/11\.50/.test(out),
    'it must not somehow produce a price from a computer that is not connected');

  carrier.close();
});

/* =====================================================================
   THE REST OF A REAL CALL
===================================================================== */

test('the caller interrupting stops the AI talking over them', async () => {
  /* Without this the AI keeps playing its queued sentence while the
     caller is speaking, and they talk over each other for the rest of
     the call. Telnyx's flush is {"event":"clear"} exactly. */
  const c = await cafe();
  const aiNumber = await provisionNumber(c);
  resetRealtime();

  const call = await placeCall(aiNumber, 'e2e_call_bargein');
  const carrier = openCarrierSocket(call.text);
  await carrier.begin();
  await until(() => carrier.audioBack().length >= 1);

  /* The model reports the caller starting to speak. */
  const ws = realtime.sockets[realtime.sockets.length - 1];
  ws.send(JSON.stringify({ type: 'input_audio_buffer.speech_started' }));

  const cleared = await until(() => carrier.received.some(f => f && f.event === 'clear'));
  assert.ok(cleared,
    `the AI must stop speaking when the caller interrupts. Frames: ${JSON.stringify(carrier.received).slice(0, 300)}`);

  const clearFrame = carrier.received.find(f => f && f.event === 'clear');
  assert.deepStrictEqual(Object.keys(clearFrame), ['event'],
    'the flush frame carries only "event", or Telnyx rejects it');

  carrier.close();
});

test('the call is recorded, with its transcript', async () => {
  const c = await cafe();
  const aiNumber = await provisionNumber(c);
  resetRealtime();

  const call = await placeCall(aiNumber, 'e2e_call_record');
  const carrier = openCarrierSocket(call.text);
  await carrier.begin();
  await until(() => carrier.audioBack().length >= 1);
  await sleep(600);
  carrier.close();
  await sleep(800);

  const calls = await request(`/api/phone/calls/${c.agentId}`, { token: c.token });
  assert.strictEqual(calls.status, 200);
  const row = (calls.body.calls || []).find(x => x.from === '+923001112233');
  assert.ok(row, 'the call must appear in the business\'s own call list');
});

test('a call to an unknown number is answered politely and connects no AI', async () => {
  const call = await placeCall('+16285559999', 'e2e_call_unknown');
  assert.strictEqual(call.status, 200, 'the carrier must always get valid TeXML');
  assert.match(call.text, /<Say/i, 'the caller should hear something rather than silence');
  assert.ok(!/<Stream/i.test(call.text), 'no AI should be attached to a number we do not know');
});

test('an unsigned call webhook is refused', async () => {
  const c = await cafe();
  const aiNumber = await provisionNumber(c);
  const call = await request('/api/phone/incoming', {
    method: 'POST',
    form: { To: aiNumber, From: '+923001112233', CallSid: 'e2e_forged' },
  });
  assert.ok([401, 403].includes(call.status),
    `an unsigned webhook must be refused, got ${call.status}`);
});

test('a media socket for a call that does not exist is refused', async () => {
  /* The audio address is public, so an unknown call id is somebody
     guessing rather than the carrier. */
  const refused = await new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/api/phone/media/call_does_not_exist`);
    ws.on('open', () => { ws.close(); resolve(false); });
    ws.on('error', () => resolve(true));
    ws.on('close', () => resolve(true));
    setTimeout(() => resolve(false), 4000);
  });
  assert.ok(refused, 'an unknown call id must not be given an audio socket');
});

test('A CUSTOMER ON A PLAN CAN TAKE CALLS WITH NO PREPAID CREDIT', async () => {
  /* THE REGRESSION GUARD FOR THE BUG THAT MADE EVERY REAL CALL SILENT.

     There are two separate pots of AI money: the allowance included in
     a plan, and prepaid credit in the ledger that a pay-as-you-go
     customer buys. The audio socket used to check ONLY the ledger — so
     every customer on a plan, having never bought prepaid credit, was
     refused with "Not enough AI credit left". The call was answered,
     the socket closed, and the caller heard silence.

     It affected every paying customer, and no earlier test could see it
     because the phone tests stopped at the /incoming webhook, which
     does not check credit.

     This asserts the two halves that matter: the business genuinely has
     NO prepaid credit, and the call works anyway. */
  const c = await cafe();

  /* Proven from the database rather than assumed: there must be no
     prepaid credit, or this test would pass for the wrong reason. */
  const data = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
  const txns = ((data.ai && data.ai.transactions) || [])
    .filter(t => t.business_id && t.business_id.startsWith('usr_'));
  assert.strictEqual(txns.filter(t => Number(t.amount_micros) > 0).length, 0,
    'this business must have bought no prepaid credit for the test to mean anything');

  const aiNumber = await provisionNumber(c);
  resetRealtime();

  const call = await placeCall(aiNumber, 'e2e_call_plan_credit');
  const carrier = openCarrierSocket(call.text);
  await carrier.begin();

  /* If the credit check refuses, the socket is closed here and no
     session is ever opened — which is exactly what silence looks like. */
  assert.ok(await until(() => realtime.sessions.length > 0),
    'a customer on a plan was refused a call despite their plan including AI. '
    + 'This is the bug that made every real call go silent.\n'
    + 'Server log:\n' + tailLog());

  assert.ok(await until(() => carrier.audioBack().length >= 1),
    'and the AI must actually be heard');

  carrier.close();
});

test('A PHONE CALL REACHES THE BUSINESS\'S OWN CRM, over the open link', async () => {
  /* THE THIRD BUG THIS FILE FOUND.

     Phone calls never reached the business's CRM. The server delivered
     each line of a call by fetching the agent's OWN address — the
     inbound arrangement that cannot work through a home router, and the
     same fault that was fixed for WhatsApp long ago. A comment in the
     code claimed the app "pulls anything it missed on its next
     heartbeat"; nothing pulls call records at all. So a customer could
     order a pizza by phone and the owner would find no record of the
     conversation.

     A line of a call now travels the same outbound link every message
     uses. This drives a real call and then reads the CRM on the
     "owner's computer" to prove the conversation is there. */
  const c = await cafe();
  const aiNumber = await provisionNumber(c);
  resetRealtime();

  const call = await placeCall(aiNumber, 'e2e_call_crm');
  const carrier = openCarrierSocket(call.text);
  await carrier.begin();

  /* Wait for the AI to speak, which is the turn that gets filed. */
  assert.ok(await until(() => carrier.audioBack().length >= 1),
    'the AI must speak for there to be a transcript.\nServer log:\n' + tailLog());

  /* The transcript line is pushed as the call runs. */
  const landed = await until(async () => {
    const r = await request('/crm', { port: AGENT_PORT });
    const records = (r.body && r.body.records) || [];
    return records.some(x => x.channel === 'phone');
  }, 15000);

  assert.ok(landed,
    'the phone call never appeared in the CRM on the owner\'s own computer. '
    + 'This is the gap that made phone orders invisible to the business.\n'
    + 'Collector log: ' + JSON.stringify(collectorLog.slice(-8)) + '\n'
    + 'Server log:\n' + tailLog(900));

  const r = await request('/crm', { port: AGENT_PORT });
  const row = ((r.body && r.body.records) || []).find(x => x.channel === 'phone');
  assert.ok(row.callId, 'the record must carry the call id, so it matches the call list. '
    + 'Record: ' + JSON.stringify(row).slice(0, 500));
  assert.ok((row.transcript || []).length >= 1,
    'and it must contain what was actually said, not just that a call happened');

  carrier.close();
});

/* =====================================================================
   THE MINUTES, END TO END
   ---------------------------------------------------------------------
   "The voice minutes are not being tracked."

   They were counted in exactly one place: the carrier's "call
   completed" webhook, which needs a Status Callback URL configured on
   the carrier side and usually has none. So real calls were answered,
   the carrier billed them, and this product counted zero.

   This test does not read the source or trust a mock. It rings a real
   number on a real server, holds a real audio socket open, hangs up,
   and then asks the SAME endpoint the owner's dashboard asks. Nothing
   here sends a status callback, because the point is that none is
   needed.
===================================================================== */
test('a real call moves the minutes on the owner\'s dashboard, with no carrier webhook', async () => {
  const c = await cafe();
  const aiNumber = await provisionNumber(c);
  resetRealtime();

  /* Read from the database the dashboard is drawn from, rather than
     the dashboard endpoint: that endpoint hides minutes entirely for a
     business with no active plan, so asserting through it would pass
     for the wrong reason on a business that has one and prove nothing
     on a business that does not. */
  const minutesFor = () => {
    const data = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
    const owner = (data.users || []).find(u => (u.agents || []).some?.(a => a.id === c.agentId))
      || (data.users || []).find(u => u.id === (data.agents || []).find(a => a.id === c.agentId)?.ownerId);
    return ((owner && owner.usage && owner.usage.minutesUsed) || 0);
  };
  const minutesBefore = minutesFor();

  const call = await placeCall(aiNumber, 'e2e_call_minutes');
  const carrier = openCarrierSocket(call.text);
  await carrier.begin();

  /* Let the call actually run, so it has a duration to count. */
  await until(() => carrier.audioBack().length >= 1);
  await new Promise(r => setTimeout(r, 1200));

  /* The caller hangs up. This is what ends the call and is the moment
     the minutes must be counted — no webhook is sent anywhere. */
  carrier.close();

  /* Wait for THIS call specifically, not for the total to move: other
     tests in this file place calls too, and one of those landing would
     satisfy a bare "minutes went up" and let this test read its own
     call's record before that call had finished being counted. */
  const theCallRecord = () => {
    const data = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
    return ((data.voice && data.voice.calls) || [])
      .find(x => x.provider_call_id === 'e2e_call_minutes' || x.call_id === 'e2e_call_minutes');
  };
  const counted = await until(() => {
    const rec = theCallRecord();
    return !!(rec && rec.minutes_counted) && minutesFor() > minutesBefore;
  }, 20000);

  assert.ok(counted,
    'a real call was answered and ended, and the minutes on the owner\'s dashboard did not '
    + 'move. This is the fault exactly: counting depended on a carrier webhook that is '
    + 'normally not configured, so every call was free and invisible.\n'
    + 'Server log:\n' + tailLog(900));

  /* And it must be attributed to the AI employee that took it, because
     an owner with two of them needs to know which one is using the
     plan. A single total is not something you can act on. */
  const data = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
  const owner = (data.users || []).find(u => u.usage && u.usage.minutesUsed > 0);
  assert.ok(owner, 'no business ended up with any minutes at all');
  const perAgent = (owner.usage.agents || {})[c.agentId];
  assert.ok(perAgent && perAgent.minutesUsed >= 1,
    'the call counted against the business but not against the AI employee that took it, so '
    + 'the per-agent breakdown on the dashboard and the admin panel reads zero: '
    + JSON.stringify(owner.usage.agents));

  /* The call's own record must say it was counted, which is what stops
     a carrier webhook arriving later and billing the same call twice. */
  const theCall = theCallRecord();
  assert.ok(theCall && theCall.minutes_counted,
    'the call is not marked as counted, so a status callback arriving later would count it '
    + 'a second time and bill the business twice');
  assert.ok(theCall.duration_seconds >= 1,
    'the call was counted but its recorded length is zero: ' + JSON.stringify(theCall).slice(0, 300));
});

/* =====================================================================
   A WHOLE CALL, FROM "HELLO" TO A CONFIRMED ORDER
   ---------------------------------------------------------------------
   "It should greet, listen to me and then reply correctly, then a
    proper flow of professional conversation, closing, and everything
    must work absolutely fine."

   WHY THIS TEST EXISTS, AND WHY IT DID NOT BEFORE

   Every part of a call has had its own test for some time: the TeXML
   is right, the greeting fires once, audio reaches the model, replies
   reach the caller, the role brief is built, the reference matches,
   minutes are counted, the record reaches the app.

   All of those passed while real calls were broken, over and over,
   because a call is not a set of parts — it is a SEQUENCE, and every
   failure so far lived in the joins: audio arriving before the
   session was applied, the AI hearing its own voice, a greeting
   racing the settings, a reference spoken that was not the one saved.

   So this drives one complete call in order, through the real server,
   over a real WebSocket, and checks the things a business would check:
   it greeted once, it heard me, it answered, it took the order, it
   gave me a reference I can quote, the order reached the shop as one
   piece of work, the minutes were counted, and nothing went wrong
   quietly along the way.
===================================================================== */
test('A WHOLE CALL: greets once, listens, replies, takes the order, closes with a reference', async () => {
  const c = await cafe();
  const aiNumber = await provisionNumber(c);
  resetRealtime();

  /* ---- 1. The call is answered, with a stream that can carry it. --- */
  const call = await placeCall(aiNumber, 'e2e_whole_call');
  assert.strictEqual(call.status, 200, 'the call was not answered');
  assert.match(call.text, /<Connect>/, '<Connect> is what holds the call open');
  assert.match(call.text, /track="both_tracks"/,
    'the stream must ask for the tracks proven to carry the caller - inbound_track delivered '
    + 'no caller audio at all on a real inbound TeXML call, twice, once with no filtering in '
    + 'the way; our own playback is kept out of the model by not listening while we speak');
  assert.match(call.text, /bidirectionalMode="rtp"/, 'the AI must be able to speak back');

  const carrier = openCarrierSocket(call.text);
  await carrier.begin();

  /* ---- 2. The session is configured before anything is spoken. ----- */
  assert.ok(await until(() => realtime.sessions.length > 0),
    'the bridge never configured the model');
  const session = realtime.sessions[0];
  assert.equal(session.type, 'realtime', 'GA requires session.type');
  assert.deepEqual(session.audio.input.format, { type: 'audio/pcmu' },
    'the model must be told the audio is telephone audio, or it hears noise');
  assert.deepEqual(session.audio.output.format, { type: 'audio/pcmu' });
  assert.ok(session.audio.input.turn_detection.create_response,
    'without this the model hears every word and never answers by itself');
  assert.match(String(session.instructions), /order/i,
    'the agent was not told what its job is');

  /* ---- 3. It greets, exactly once, and the caller hears it. -------- */
  assert.ok(await until(() => carrier.audioBack().length >= 1),
    'the AI never spoke first, so the caller hears a silent line');
  const greetingFrames = carrier.audioBack().length;
  assert.equal(realtime.responseCreates, 1,
    `the AI asked to speak ${realtime.responseCreates} times before the caller said anything `
    + '— a caller greeted twice hears it talk over itself');

  for (const frame of carrier.audioBack()) {
    assert.deepEqual(Object.keys(frame).sort(), ['event', 'media'],
      'Telnyx refuses a frame carrying anything else, and refuses it silently: '
      + JSON.stringify(frame));
  }

  /* ---- 4. The caller speaks, and the model receives it. ------------ */
  await new Promise(r => setTimeout(r, 700));   // let the greeting finish
  const beforeSpeaking = realtime.appended.length;
  carrier.speak('id-like-two-pizzas', 5);

  assert.ok(await until(() => realtime.appended.length >= beforeSpeaking + 5),
    'the caller spoke and the model received nothing. This is the fault that has made the '
    + 'line answer and then ignore everything said to it.');

  /* ---- 5. It answers, and the answer reaches the caller. ----------- */
  const beforeReply = carrier.audioBack().length;
  const ws = realtime.sockets[realtime.sockets.length - 1];
  ws.send(JSON.stringify({ type: 'response.created' }));
  for (let i = 0; i < 3; i++) {
    ws.send(JSON.stringify({
      type: 'response.output_audio.delta',
      delta: Buffer.from(`reply-${i}`).toString('base64'),
      item_id: 'item_reply',
    }));
  }
  ws.send(JSON.stringify({
    type: 'response.output_audio_transcript.done',
    transcript: 'Two margheritas. Can I take your name?',
  }));
  ws.send(JSON.stringify({ type: 'response.done', response: { usage: {} } }));

  assert.ok(await until(() => carrier.audioBack().length > beforeReply),
    'the model answered and the caller heard nothing of it');

  /* ---- 6. It takes the order, under the reference it read out. ----- */
  ws.send(JSON.stringify({
    type: 'response.function_call_arguments.done',
    name: 'create_order',
    call_id: 'call_order_1',
    arguments: JSON.stringify({
      items: [{ name: 'Margherita', quantity: 2 }],
      customerName: 'Sara Khan',
      deliveryOrPickup: 'delivery',
      address: '418 W 4th St',
      total: '$23.00',
    }),
  }));

  assert.ok(await until(() => realtime.toolOutputs.length > 0, 10000),
    'the AI tried to record the order and nothing came back, so it would tell the caller it '
    + 'had taken an order that does not exist');

  const recorded = JSON.parse(realtime.toolOutputs[realtime.toolOutputs.length - 1]);
  assert.ok(recorded.reference, 'the order was recorded without a reference to quote');

  /* The reference the agent was TOLD to read out must be the one the
     order is saved under, or the customer quotes a number nobody can
     find. */
  assert.match(String(session.instructions), new RegExp(recorded.reference),
    `the caller is read a different reference from the one the order was saved under `
    + `(${recorded.reference} is not in the agent's instructions)`);

  /* ---- 7. The shop receives it as ONE piece of work. --------------- */
  const landed = await until(async () => {
    const r = await request('/crm?activity=pending', { port: AGENT_PORT });
    const recs = (r.body && r.body.records) || [];
    return recs.some(x => x.reference === recorded.reference);
  }, 15000);

  assert.ok(landed,
    'the order never reached the shop\'s own computer, so the phone took an order nobody '
    + 'will ever see.\nServer log:\n' + tailLog(600));

  const crm = await request('/crm?activity=pending', { port: AGENT_PORT });
  const mine = ((crm.body && crm.body.records) || [])
    .filter(x => x.reference === recorded.reference);
  assert.equal(mine.length, 1,
    'one order produced more than one card, which is the message-log clutter the activity '
    + 'screen exists to replace');
  assert.equal(mine[0].channel, 'phone');

  /* ---- 8. The call ends, and the minutes are counted. -------------- */
  const before = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
  const minutesBefore = (before.users || [])
    .reduce((n, u) => n + ((u.usage && u.usage.minutesUsed) || 0), 0);

  await new Promise(r => setTimeout(r, 1100));
  carrier.close();

  const counted = await until(() => {
    const d = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
    const now = (d.users || []).reduce((n, u) => n + ((u.usage && u.usage.minutesUsed) || 0), 0);
    return now > minutesBefore;
  }, 15000);
  assert.ok(counted,
    'the call ended and no minutes were counted against the plan, so the business is billed '
    + 'for nothing and their dashboard stays at zero');

  /* ---- 9. And nothing went wrong quietly. -------------------------- */
  const log = tailLog(4000);
  assert.ok(!/Cancellation failed/i.test(log),
    'the AI was cancelling replies that had already ended, which fills the business\'s '
    + 'connection log with errors naming nothing they can act on');
  assert.ok(!/caller cannot be heard/i.test(log),
    'the call reported that the caller was never heard:\n' + log.slice(-900));
});
