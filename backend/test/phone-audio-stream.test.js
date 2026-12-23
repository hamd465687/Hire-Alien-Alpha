/* =====================================================================
   phone-audio-stream.test.js
   ---------------------------------------------------------------------
   "On the call there is still silence when I call that number, and
    then the call ended after a few seconds."

   Different from the earlier failure. Telnyx was now fetching
   instructions successfully and answering the call — so the caller got
   through — and then heard nothing before the line dropped. That shape
   points at one thing: the audio stream never opened.

   The cause, found by reading the two addresses side by side: the TeXML
   address had been fixed to resolve through the host's redirect, but
   the AUDIO SOCKET address was still built straight from
   PUBLIC_BACKEND_URL. On a site that answers on www while the bare
   domain redirects to it, that meant Telnyx was handed

       a working address for the instructions
       a redirecting address for the audio

   and a WebSocket cannot follow a redirect. The stream failed to open,
   <Connect> had nothing to hold the call with, and the line dropped
   after a few seconds of silence. Two addresses built from two
   different sources was the entire bug.

   The fix takes the host from the request that just arrived, because
   that is proof rather than configuration: Telnyx fetched these
   instructions from it a moment ago, so it is reachable and it is not
   a redirect. Deliberately no network probe — Telnyx allows roughly
   two seconds, and a probe would spend that budget producing the very
   silence it was meant to prevent.

   This file signs its calls the way Telnyx really signs them —
   Ed25519 over `timestamp|rawBody` — because an unsigned request is
   refused, and a test that skipped the signature would not be
   exercising the path a real call takes.
===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const crypto = require('crypto');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

/* THE FIXTURE BUSINESS PAYS US.
   Every test in this file assumed that without saying so: a new
   account used to have a free trial, so a business created seconds ago
   was covered. There is no trial, so the fixture states it. The plan
   is written into the server's own database file — the pattern this
   suite already uses to age accounts and suspend agents. */
const { payInDatabaseFile } = require('./helpers/paying-business');


const PORT = 4975;
const EDGE = 4976;                       // the host: redirects everything
const WWW = 'www.hirealien.com';         // the address that answers
const DB_FILE = path.join(os.tmpdir(), `audio-${process.pid}.json`);

/* A Telnyx-shaped key pair. Their public key is the raw 32 bytes,
   base64 — the tail of an SPKI export. */
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const TELNYX_PUBLIC = publicKey.export({ type: 'spki', format: 'der' }).subarray(12).toString('base64');

let child, edge;
const serverLog = [];

/* Exactly how Telnyx signs: Ed25519 over `timestamp|rawBody`. */
function signedCall(pathname, body, { host = WWW, proto = 'https' } = {}) {
  const ts = Math.floor(Date.now() / 1000).toString();
  const sig = crypto.sign(null, Buffer.from(`${ts}|${body}`), privateKey).toString('base64');
  return new Promise((resolve) => {
    const h = {
      Host: host,
      'X-Forwarded-Host': host,
      'X-Forwarded-Proto': proto,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Content-Length': Buffer.byteLength(body),
      'telnyx-signature-ed25519': sig,
      'telnyx-timestamp': ts,
    };
    const rq = http.request({ host: '127.0.0.1', port: PORT, path: pathname, method: 'POST', headers: h }, (res) => {
      let s = ''; res.on('data', d => s += d);
      res.on('end', () => resolve({ status: res.statusCode, text: s }));
    });
    rq.on('error', e => resolve({ status: 0, text: e.message }));
    rq.write(body); rq.end();
  });
}

function api(pathname, { method = 'GET', token, body } = {}) {
  return new Promise((resolve) => {
    let data = null;
    const h = {
      Host: WWW, 'X-Forwarded-Host': WWW, 'X-Forwarded-Proto': 'https',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    };
    if (body !== undefined) { data = JSON.stringify(body); h['Content-Type'] = 'application/json'; h['Content-Length'] = Buffer.byteLength(data); }
    const rq = http.request({ host: '127.0.0.1', port: PORT, path: pathname, method, headers: h }, (res) => {
      let s = ''; res.on('data', d => s += d);
      res.on('end', () => { let j; try { j = JSON.parse(s); } catch { j = s; } resolve({ status: res.statusCode, body: j, text: s }); });
    });
    rq.on('error', e => resolve({ status: 0, body: {}, text: '' }));
    if (data) rq.write(data); rq.end();
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

before(async () => {
  edge = http.createServer((rq, rs) => {
    rs.writeHead(307, { Location: `http://127.0.0.1:${PORT}${rq.url}` });
    rs.end();
  });
  await new Promise(r => edge.listen(EDGE, '127.0.0.1', r));

  child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT), DB_FILE, NODE_ENV: 'production',
      JWT_SECRET: 'audiojwt_' + 'j'.repeat(40),
      CHANNEL_SECRET_KEY: 'audiovault_' + 'v'.repeat(40),

      /* THE OWNER'S SETTING: the address that redirects. The audio
         socket must NOT come from this. */
      PUBLIC_BACKEND_URL: `http://127.0.0.1:${EDGE}`,

      VOICE_PROVIDER: 'telnyx',
      TELNYX_API_KEY: 'KEYtest123',
      TELNYX_PUBLIC_KEY: TELNYX_PUBLIC,
      PLATFORM_VOICE_NUMBER: '+15550100',
      MANAGED_AI_ENABLED: 'true', MANAGED_AI_KEY: 'sk-x',
      KEEP_AWAKE: 'false', FORCE_HTTPS: 'false',
      META_APP_ID: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', d => serverLog.push(String(d)));
  child.stderr.on('data', d => serverLog.push(String(d)));
  for (let i = 0; i < 120; i++) {
    const h = await api('/health');
    if (h.status === 200) break;
    await sleep(250);
  }
});

after(() => {
  if (child) child.kill('SIGKILL');
  try { edge && edge.close(); } catch { /* closed */ }
  try { require('fs').unlinkSync(DB_FILE); } catch { /* gone */ }
});

let shop = null;
async function cafe() {
  if (shop) return shop;
  const su = await api('/api/auth/signup', {
    method: 'POST',
    body: { name: 'Maria', company: "Maria's Pizza", email: `au_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x' },
  });
  payInDatabaseFile(DB_FILE, su.body.user.id);
  assert.strictEqual(su.status, 201, JSON.stringify(su.body));
  const ag = await api('/api/agents', {
    method: 'POST', token: su.body.token,
    body: { name: 'Receptionist', role: 'receptionist', tone: 'friendly', instructions: 'Answer calls.' },
  });
  const agent = ag.body.agent || ag.body;
  await api('/api/managed-ai/enable', { method: 'POST', token: su.body.token, body: {} });
  await api(`/api/phone/connect/${agent.id}`, {
    method: 'POST', token: su.body.token, body: { method: 'provisioned', country: 'US' },
  });
  shop = { token: su.body.token, agentId: agent.id };
  return shop;
}

/* =====================================================================
   THE CALL
===================================================================== */

test('A SIGNED CALL IS ACCEPTED AND ANSWERED WITH A STREAM', async () => {
  await cafe();
  const r = await signedCall('/api/phone/incoming',
    'CallSid=call_1&From=%2B923001234567&To=%2B15550100&CallStatus=ringing');

  assert.strictEqual(r.status, 200,
    `a correctly signed call must be accepted: ${r.status} ${r.text.slice(0, 200)}`);
  assert.match(r.text, /<Stream /,
    `the call must be connected to the AI, not answered with a message: ${r.text.slice(0, 300)}`);
});

test('THE AUDIO SOCKET POINTS AT THE ADDRESS THAT ANSWERS, NOT THE ONE THAT REDIRECTS', async () => {
  /* The whole bug. PUBLIC_BACKEND_URL is the redirecting address; the
     socket must be on the host the request actually arrived on. */
  await cafe();
  const r = await signedCall('/api/phone/incoming',
    'CallSid=call_2&From=%2B923001234567&To=%2B15550100&CallStatus=ringing');

  const m = r.text.match(/<Stream url="([^"]+)"/);
  assert.ok(m, `there must be a Stream element: ${r.text.slice(0, 300)}`);
  const url = m[1];

  assert.ok(!url.includes(`:${EDGE}`),
    `the audio socket is pointed at the redirecting address (${url}). A WebSocket cannot follow `
    + 'a redirect, so the stream never opens, <Connect> has nothing to hold, and the caller '
    + 'hears silence before the call drops.');
  /* The call id in the document is this server's OWN id, not the
     carrier's CallSid — deliberately, so a carrier id never becomes a
     key in our own addresses. What matters here is the host and the
     path shape. */
  assert.match(url, new RegExp(`^wss://${WWW.replace(/\./g, '\\.')}/api/phone/media/[\\w-]+$`),
    `it must be on the host the request arrived on, which is proof that address works: ${url}`);
});

test('the socket scheme follows the call\'s own protocol', async () => {
  /* wss for a real deployment — Twilio refuses anything else — and ws
     for a plain-http local run, so the audio path can be tried
     locally at all. */
  await cafe();

  const https = await signedCall('/api/phone/incoming',
    'CallSid=call_3&From=%2B923001234567&To=%2B15550100', { proto: 'https' });
  assert.match(https.text, /url="wss:\/\//, 'an https call must get wss');

  const plain = await signedCall('/api/phone/incoming',
    'CallSid=call_4&From=%2B923001234567&To=%2B15550100', { proto: 'http' });
  assert.match(plain.text, /url="ws:\/\//, 'a plain-http call must get ws, or local testing is impossible');
});

test('the instruction is the one that HOLDS the call', async () => {
  /* Verified against Telnyx's Connect verb reference: Connect starts
     the nested service synchronously and holds the call for as long as
     the stream lives. <Start> forks a copy and returns immediately —
     that was an earlier version of this bug, and it produced silence
     too. A <Pause> alongside Connect would be a sign of the wrong verb. */
  await cafe();
  const r = await signedCall('/api/phone/incoming',
    'CallSid=call_5&From=%2B923001234567&To=%2B15550100');

  assert.match(r.text, /<Connect>\s*<Stream /,
    'Stream must be nested inside Connect — bare it is rejected, and inside Start it only '
    + 'observes the call rather than being one side of it');
  assert.ok(!/<Start>/.test(r.text), 'Start forks the audio and returns; it cannot carry a conversation');
  assert.ok(!/<Pause/.test(r.text),
    'Connect holds the call by itself; a Pause here means the wrong verb was used');
});

test('two-way audio is asked for by name, in the format the model is told', async () => {
  /* Telnyx defaults bidirectionalMode to mp3, which cannot carry live
     speech back into a call — leaving it unset is its own silence. And
     the codec is named rather than negotiated, so the audio the model
     receives matches the format it was told to expect. */
  await cafe();
  const r = await signedCall('/api/phone/incoming',
    'CallSid=call_6&From=%2B923001234567&To=%2B15550100');

  assert.match(r.text, /bidirectionalMode="rtp"/, 'mp3 cannot carry live speech back');
  assert.match(r.text, /bidirectionalCodec="PCMU"/);
  assert.match(r.text, /bidirectionalSamplingRate="8000"/);
  assert.match(r.text, /codec="PCMU"/, 'named, so the model is not fed a format it was not told about');
  /* inbound_track is the documented "caller only" value and it
     delivered silence on a real inbound call, with nothing filtering
     it. So the stream asks for the tracks proven to carry the caller,
     and the echo is removed by not listening while the AI speaks. */
  assert.match(r.text, /track="both_tracks"/,
    'inbound_track delivered no caller audio at all on a real inbound TeXML call, twice - so the stream asks for the tracks proven to carry the caller, and the echo is removed by not listening while we speak');
});

test('AN UNSIGNED CALL IS STILL REFUSED', async () => {
  /* The address is public. Without this anybody could place calls on a
     business's account and speak in its name. */
  const r = await new Promise((resolve) => {
    const body = 'CallSid=forged&From=%2B1&To=%2B15550100';
    const rq = http.request({
      host: '127.0.0.1', port: PORT, path: '/api/phone/incoming', method: 'POST',
      headers: {
        Host: WWW, 'X-Forwarded-Host': WWW, 'X-Forwarded-Proto': 'https',
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(body),
      },
    }, (res) => { let s = ''; res.on('data', d => s += d); res.on('end', () => resolve({ status: res.statusCode, text: s })); });
    rq.on('error', () => resolve({ status: 0, text: '' }));
    rq.write(body); rq.end();
  });
  assert.ok(r.status >= 400, `an unsigned call must be refused, got ${r.status}`);
  assert.ok(!/<Stream/.test(r.text), 'and must not be connected to the AI');
});

test('a call answered inside Telnyx\'s two-second budget', async () => {
  /* Telnyx waits about two seconds for instructions. Anything slower
     is the same silence by another route — and nothing in the answer
     path may reach out over the network, which is why the socket
     address is read from headers rather than probed. */
  await cafe();
  const started = process.hrtime.bigint();
  const r = await signedCall('/api/phone/incoming',
    'CallSid=call_7&From=%2B923001234567&To=%2B15550100');
  const ms = Number(process.hrtime.bigint() - started) / 1e6;

  assert.strictEqual(r.status, 200);
  assert.ok(ms < 1500,
    `answering took ${ms.toFixed(0)}ms. Past about 2000ms Telnyx gives up and the caller hears nothing.`);
});

test('the media socket accepts the call id the TeXML advertised', async () => {
  /* The address in the document has to be one this server will
     actually upgrade. A mismatch here is silence that looks like a
     carrier problem. */
  await cafe();
  const r = await signedCall('/api/phone/incoming',
    'CallSid=call_8&From=%2B923001234567&To=%2B15550100');
  const m = r.text.match(/<Stream url="([^"]+)"/);
  assert.ok(m);

  const socketPath = m[1].replace(/^wss?:\/\/[^/]+/, '');
  assert.match(socketPath, /^\/api\/phone\/media\/[\w-]+$/,
    `the socket path must name a live call: ${socketPath}`);

  /* Attempt the upgrade the way Telnyx would. A 101 means accepted; a
     404 would mean the document pointed at nothing. */
  const res = await new Promise((resolve) => {
    const rq = http.request({
      host: '127.0.0.1', port: PORT, path: socketPath, method: 'GET',
      headers: {
        Host: WWW, Connection: 'Upgrade', Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'),
      },
    });
    rq.on('upgrade', (r2) => resolve({ upgraded: true, status: r2.statusCode }));
    rq.on('response', r2 => resolve({ upgraded: false, status: r2.statusCode }));
    rq.on('error', e => resolve({ upgraded: false, error: e.message }));
    rq.end();
  });

  assert.ok(res.upgraded,
    `the media socket refused the call id from its own TeXML: ${JSON.stringify(res)}. `
    + 'The caller would hear silence while the carrier failed to open the stream.');
});
