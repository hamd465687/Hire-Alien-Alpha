/* =====================================================================
   voice-answer-budget.test.js — "sometimes it picks up and is silent"
   ---------------------------------------------------------------------
   THE NUMBER THAT MATTERS, FROM TELNYX'S OWN DOCUMENTATION:

     Telnyx waits 2000ms for a reply to a call webhook. On a timeout it
     retries once, and then gives up. A call it gave up on has already
     been answered — so the caller is connected to nothing and hears
     silence.

   That is the fault the owner reported, and the word "sometimes" is the
   whole clue. The logic was never wrong; the server was sometimes too
   slow. Nothing in the previous tests could catch it, because they ran
   against a database holding a handful of records and answered in a
   millisecond or two.

   WHAT WAS ACTUALLY HAPPENING. Every database read re-parses the entire
   JSON file from disk and every write re-serialises it, synchronously.
   The call handler did five reads and three writes BEFORE answering.
   Measured against a database holding six thousand calls — a few months
   for one busy pizza shop — that was 283ms on a fast idle machine: 165ms
   of reads and 118ms of writes. On a small free-tier instance, several
   times that. And because the operations are synchronous they do not
   overlap, so two callers at once wait end to end, not side by side.

   The handler now answers the carrier FIRST and persists afterwards,
   and registers the call in memory so the audio socket — which arrives
   milliseconds later — can find it without waiting for the disk.

   THESE TESTS MEASURE REAL ELAPSED TIME against a deliberately grown
   database. They are the only tests here that would have failed for a
   reason that is nobody's logic error.
===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');

/* THE FIXTURE BUSINESS PAYS US.
   Every test in this file assumed that without saying so: a new
   account used to have a free trial, so a business created seconds ago
   was covered. There is no trial, so the fixture states it. The plan
   is written into the server's own database file — the pattern this
   suite already uses to age accounts and suspend agents. */
const { payInDatabaseFile } = require('./helpers/paying-business');


const PORT = 4972;
const TELNYX = 4971;
const DB_FILE = path.join(os.tmpdir(), `voice-budget-${process.pid}.json`);

/* Telnyx's real budget, from its webhook documentation. */
const TELNYX_TIMEOUT_MS = 2000;

/* What we hold ourselves to. The margin is not padding: the measurement
   here runs on a fast machine with nothing else happening, while the
   real thing runs on a small shared instance that is also serving the
   dashboard and holding a long-poll open for every connected app. A
   handler that needs most of the carrier's budget on an idle developer
   machine has no margin left in production. */
const OUR_BUDGET_MS = 600;

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const PUBLIC_KEY_B64 = publicKey.export({ type: 'spki', format: 'der' }).subarray(12).toString('base64');

let child, telnyxMock;
const bought = [];

function startTelnyx() {
  telnyxMock = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => body += d);
    req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      const p = u.pathname;
      const send = (c, o) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (!/^Bearer KEY/.test(req.headers.authorization || '')) return send(401, { errors: [{ detail: 'bad key' }] });
      if (p === '/v2/balance') return send(200, { data: { balance: '10.00', currency: 'USD' } });
      if (p === '/v2/available_phone_numbers') {
        const taken = new Set(bought.map(b => b.number));
        const data = [];
        for (let i = 0; data.length < 2 && i < 50; i++) {
          const n = `+1628555${String(100 + i).padStart(4, '0')}`;
          if (!taken.has(n)) {
            data.push({
              phone_number: n,
              features: [{ name: 'voice' }],
              region_information: [{ region_type: 'rate_center', region_name: 'SAN FRANCISCO' }],
            });
          }
        }
        return send(200, { data });
      }
      if (p === '/v2/texml_applications' && req.method === 'GET') return send(200, { data: [] });
      if (p === '/v2/texml_applications') {
        const b = JSON.parse(body || '{}');
        return send(200, { data: { id: 'app_1', friendly_name: b.friendly_name, voice_url: b.voice_url } });
      }
      if (p === '/v2/number_orders' && req.method === 'POST') {
        const b = JSON.parse(body || '{}');
        const n = b.phone_numbers[0].phone_number;
        bought.push({ number: n, connectionId: b.connection_id });
        return send(200, {
          data: { id: 'ord_1', status: 'success', phone_numbers: [{ id: 'pn_1', phone_number: n }], connection_id: b.connection_id },
        });
      }
      if (/^\/v2\/number_orders\//.test(p)) {
        return send(200, { data: { id: 'ord_1', status: 'success', phone_numbers: [{ id: 'pn_1', phone_number: bought[0]?.number }] } });
      }
      if (/^\/v2\/number_lookup\//.test(p)) {
        return send(200, { data: { carrier: { name: 'Verizon Wireless', type: 'mobile' } } });
      }
      return send(404, { errors: [{ detail: 'mock: ' + p }] });
    });
  });
  return new Promise(r => telnyxMock.listen(TELNYX, '127.0.0.1', r));
}

function request(pathname, { method = 'GET', token, body, form, signed } = {}) {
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
    const req = http.request({ host: '127.0.0.1', port: PORT, path: pathname, method, headers }, (res) => {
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

/* =====================================================================
   GROWING THE DATABASE TO A REALISTIC SIZE

   The point of this file. The server re-reads this file on every
   database access, so writing records into it is enough to reproduce
   the condition of a business that has been using the product.

   Six thousand calls with transcripts and three thousand chat
   conversations is a few months for one busy shop, and well inside the
   twenty thousand calls the code keeps.
===================================================================== */
function growDatabase({ calls = 6000, conversations = 3000 } = {}) {
  const data = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
  if (!data.voice) data.voice = { connections: [], calls: [] };
  if (!data.voice.calls) data.voice.calls = [];
  if (!data.conversations) data.conversations = [];

  const biz = (data.users && data.users[0] && data.users[0].id) || 'biz_pad';
  for (let i = 0; i < calls; i++) {
    data.voice.calls.push({
      call_id: `call_pad_${i}`, business_id: biz, agent_id: 'agt_pad',
      provider_call_id: `pad_v3_${i}`,
      caller_number: `+1555${String(1000000 + i).slice(-7)}`, called_number: '+16285550100',
      status: 'completed', start_time: new Date(Date.now() - i * 60000).toISOString(),
      end_time: new Date(Date.now() - i * 60000 + 73000).toISOString(), duration_seconds: 73,
      transcript: [
        { role: 'user', text: 'Hello, I would like to order a large pepperoni pizza for delivery please.' },
        { role: 'assistant', text: 'Certainly. One large pepperoni. Could I take the delivery address?' },
        { role: 'user', text: 'Twelve Jinnah Road, and please make it extra cheese.' },
        { role: 'assistant', text: 'Large pepperoni with extra cheese to twelve Jinnah Road. That is sixteen fifty.' },
      ],
    });
  }
  for (let i = 0; i < conversations; i++) {
    data.conversations.push({
      id: `cv_pad_${i}`, agentId: 'agt_pad', channel: 'whatsapp',
      contact: `+92300${String(1000000 + (i % 500)).slice(-7)}`,
      startedAt: new Date(Date.now() - i * 30000).toISOString(),
      messages: [
        { role: 'user', text: 'how much is a margherita' },
        { role: 'assistant', text: 'A margherita is $11.50. Would you like to order one?' },
      ],
    });
  }
  fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));
  return fs.statSync(DB_FILE).size;
}

before(async () => {
  await startTelnyx();
  child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT), DB_FILE, NODE_ENV: 'production',
      JWT_SECRET: 'voicebudgetsecret_'.repeat(3),
      VOICE_PROVIDER: 'telnyx',
      TELNYX_API_BASE: `http://127.0.0.1:${TELNYX}`,
      TELNYX_API_KEY: 'KEYvoicebudget123',
      TELNYX_PUBLIC_KEY: PUBLIC_KEY_B64,
      PUBLIC_BACKEND_URL: 'https://www.hirealien.com',
      MANAGED_AI_ENABLED: 'true',
      MANAGED_AI_KEY: 'sk-test-voice-budget',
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
  if (telnyxMock) telnyxMock.close();
  try { fs.unlinkSync(DB_FILE); } catch { /* gone */ }
});

async function cafe(tag) {
  const su = await request('/api/auth/signup', {
    method: 'POST',
    body: { name: tag, company: tag + ' Pizza', email: `${tag}_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x' },
  });
  payInDatabaseFile(DB_FILE, su.body.user.id);
  assert.strictEqual(su.status, 201, JSON.stringify(su.body));
  const ag = await request('/api/agents', {
    method: 'POST', token: su.body.token,
    body: { name: 'Order Taker', role: 'orders', tone: 'friendly', instructions: 'Take pizza orders.' },
  });
  const agent = ag.body.agent || ag.body;
  await request('/api/managed-ai/enable', { method: 'POST', token: su.body.token, body: {} });
  return { token: su.body.token, agentId: agent.id, runtimeKey: agent.runtimeKey };
}

async function connectNumber(c) {
  const conn = await request(`/api/phone/connect/${c.agentId}`, {
    method: 'POST', token: c.token, body: { method: 'provisioned', country: 'US' },
  });
  assert.strictEqual(conn.status, 200, `could not get a number: ${JSON.stringify(conn.body)}`);
  return conn.body.aiNumber;
}

/* The call id the AI's audio socket will be asked for, read out of the
   TeXML we just sent the carrier. */
function callIdFrom(texml) {
  const m = String(texml).match(/\/api\/phone\/media\/([\w-]+)/);
  return m ? m[1] : null;
}

test('the FIRST call on a grown database is answered well inside Telnyx\'s 2 seconds', async () => {
  /* The first call is the slow one: it is the call that marks the
     connection verified, so it used to do three database writes rather
     than one, each re-serialising everything. */
  const c = await cafe('budget1');
  const aiNumber = await connectNumber(c);

  const bytes = growDatabase();
  assert.ok(bytes > 3 * 1024 * 1024,
    `the database should be realistically large for this to mean anything, got ${(bytes / 1048576).toFixed(1)}MB`);

  const started = process.hrtime.bigint();
  const call = await request('/api/phone/incoming', {
    method: 'POST', signed: true,
    form: { To: aiNumber, From: '+923001112233', CallSid: 'budget_call_first' },
  });
  const ms = Number(process.hrtime.bigint() - started) / 1e6;

  assert.strictEqual(call.status, 200, `the call was refused: ${call.status} ${call.text.slice(0, 200)}`);
  assert.match(call.text, /<Connect>\s*<Stream/,
    `the answer must still connect the AI to the call: ${call.text.slice(0, 300)}`);

  assert.ok(ms < OUR_BUDGET_MS,
    `answering took ${ms.toFixed(0)}ms on a ${(bytes / 1048576).toFixed(1)}MB database. `
    + `Telnyx gives up after ${TELNYX_TIMEOUT_MS}ms and the caller then hears silence. `
    + `We hold ourselves to ${OUR_BUDGET_MS}ms here because this machine is idle and fast, `
    + `while the real one is small and busy.`);

  console.log(`    first call answered in ${ms.toFixed(0)}ms on a ${(bytes / 1048576).toFixed(1)}MB database`);
});

test('the call record is still saved — answering early must not lose the billing record', async () => {
  /* Answering before persisting is only safe if the persisting still
     happens. The transcript and the minutes billed depend on it. */
  const c = await cafe('budget2');
  const aiNumber = await connectNumber(c);

  const call = await request('/api/phone/incoming', {
    method: 'POST', signed: true,
    form: { To: aiNumber, From: '+923004445566', CallSid: 'budget_call_saved' },
  });
  assert.strictEqual(call.status, 200);

  /* It is written just after the answer, so this waits for it rather
     than assuming a delay. */
  let found = null;
  for (let i = 0; i < 40 && !found; i++) {
    const calls = await request(`/api/phone/calls/${c.agentId}`, { token: c.token });
    found = ((calls.body && calls.body.calls) || []).find(x => x.from === '+923004445566');
    if (!found) await sleep(100);
  }
  assert.ok(found, 'the call was answered but never recorded — the business would not be billed and would see no transcript');

  /* And the connection is still marked verified by that first call. */
  const status = await request(`/api/phone/status/${c.agentId}`, { token: c.token });
  const row = (status.body.connections || [])[0];
  assert.ok(row && row.verified === true,
    'the first real call must still be what proves the connection works');
});

test('the audio socket is accepted IMMEDIATELY after the answer, before the disk write lands', async () => {
  /* THE RACE THAT ANSWERING EARLY COULD HAVE CREATED, AND THE REASON
     live-calls.js EXISTS.

     The carrier opens the audio WebSocket within milliseconds of
     reading our answer. The server decides whether to accept it by
     looking the call up — and if it looked only in the database, the
     record would not be there yet, the socket would be rejected, and
     the caller would hear silence. Exactly the fault being fixed,
     arriving from the opposite direction.

     So this connects with no delay at all and requires the upgrade to
     succeed. */
  const c = await cafe('budget3');
  const aiNumber = await connectNumber(c);

  const call = await request('/api/phone/incoming', {
    method: 'POST', signed: true,
    form: { To: aiNumber, From: '+923007778899', CallSid: 'budget_call_race' },
  });
  assert.strictEqual(call.status, 200);

  const callId = callIdFrom(call.text);
  assert.ok(callId, `the answer must tell the carrier where to send audio: ${call.text.slice(0, 300)}`);

  /* No sleep. A raw upgrade request, so this tests the server's own
     decision rather than a WebSocket library's retrying. */
  const outcome = await new Promise((resolve) => {
    const req = http.request({
      host: '127.0.0.1', port: PORT, path: `/api/phone/media/${callId}`, method: 'GET',
      headers: {
        Connection: 'Upgrade', Upgrade: 'websocket',
        'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'),
        'Sec-WebSocket-Version': '13',
      },
    });
    const done = (v) => { try { req.destroy(); } catch { /* already gone */ } resolve(v); };
    req.on('upgrade', (res, socket) => { socket.destroy(); done({ upgraded: true, status: res.statusCode }); });
    req.on('response', res => done({ upgraded: false, status: res.statusCode }));
    req.on('error', e => done({ upgraded: false, error: e.message }));
    req.setTimeout(5000, () => done({ upgraded: false, error: 'timed out' }));
    req.end();
  });

  assert.ok(outcome.upgraded,
    `the carrier's audio connection was refused straight after we answered the call `
    + `(${JSON.stringify(outcome)}). The caller would hear the line answer and then nothing — `
    + `this is why an in-progress call is held in memory and not looked up on disk.`);
});

test('ten calls at once are all answered inside the budget', async () => {
  /* The database operations are synchronous, so simultaneous calls do
     not overlap — they queue behind each other. A handler that is fine
     alone can still miss the budget when a second caller arrives, and a
     busy shop at lunchtime is exactly when it matters. */
  const c = await cafe('budget4');
  const aiNumber = await connectNumber(c);
  growDatabase({ calls: 2000, conversations: 1000 });

  const started = process.hrtime.bigint();
  const calls = await Promise.all(Array.from({ length: 10 }, (_, i) => request('/api/phone/incoming', {
    method: 'POST', signed: true,
    form: { To: aiNumber, From: `+92300111${String(2000 + i)}`, CallSid: `budget_call_many_${i}` },
  })));
  const totalMs = Number(process.hrtime.bigint() - started) / 1e6;

  for (const [i, r] of calls.entries()) {
    assert.strictEqual(r.status, 200, `call ${i} was refused: ${r.status}`);
    assert.match(r.text, /<Connect>\s*<Stream/, `call ${i} was not connected to the AI`);
  }

  /* Every one of them had to be answered within the carrier's window,
     and they were served one after another. */
  assert.ok(totalMs < TELNYX_TIMEOUT_MS,
    `ten simultaneous calls took ${totalMs.toFixed(0)}ms in total, so the last ones were past `
    + `Telnyx's ${TELNYX_TIMEOUT_MS}ms window and those callers heard silence.`);

  console.log(`    ten simultaneous calls answered in ${totalMs.toFixed(0)}ms total`);
});

test('each call gets its own id, so two callers are never put on one stream', async () => {
  const c = await cafe('budget5');
  const aiNumber = await connectNumber(c);

  const a = await request('/api/phone/incoming', {
    method: 'POST', signed: true,
    form: { To: aiNumber, From: '+923001111111', CallSid: 'budget_two_a' },
  });
  const b = await request('/api/phone/incoming', {
    method: 'POST', signed: true,
    form: { To: aiNumber, From: '+923002222222', CallSid: 'budget_two_b' },
  });

  const ida = callIdFrom(a.text); const idb = callIdFrom(b.text);
  assert.ok(ida && idb, 'both calls must be given a stream');
  assert.notStrictEqual(ida, idb,
    'two callers were handed the same audio stream — they would hear each other');
});

test('a redelivered webhook reuses the same call, not a second one', async () => {
  /* Telnyx retries after a timeout, so the same call can arrive twice.
     Two records would bill the business twice for one conversation. */
  const c = await cafe('budget6');
  const aiNumber = await connectNumber(c);

  const first = await request('/api/phone/incoming', {
    method: 'POST', signed: true,
    form: { To: aiNumber, From: '+923009990000', CallSid: 'budget_retry_same' },
  });
  assert.strictEqual(first.status, 200);

  /* Let the record land, so the retry takes the database path. */
  await sleep(600);

  const again = await request('/api/phone/incoming', {
    method: 'POST', signed: true,
    form: { To: aiNumber, From: '+923009990000', CallSid: 'budget_retry_same' },
  });
  assert.strictEqual(again.status, 200);
  assert.strictEqual(callIdFrom(again.text), callIdFrom(first.text),
    'a retried webhook must continue the same call, or the business is billed twice for one');
});
