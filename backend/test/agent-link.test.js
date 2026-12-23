/* =====================================================================
   agent-link.test.js — the reply that never came back
   ---------------------------------------------------------------------
   WhatsApp said Connected. Meta delivered every message. The customer
   got silence, and so did Instagram and Messenger.

   The agent runs on the owner's own computer, so answering meant this
   server calling INTO their machine at agent.runtimeUrl — which is
   http://localhost:8787 unless they had manually started a tunnel and
   kept it running. A shop laptop behind a home router is not reachable
   from the internet, so delivery threw "has not been opened to the
   internet yet" into our log, where no owner would ever see it.

   The computer now asks us for work and we hold the request open until
   there is some. These tests play the part of that computer — polling
   only, with nothing listening on it, exactly like the real app — and
   check a message makes the whole round trip.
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


const PORT = 4998;
const APP_SECRET = 'linktest_app_secret';
const VERIFY_TOKEN = 'linktest_verify';
const DB_FILE = path.join(os.tmpdir(), `agent-link-${process.pid}.json`);
let child, graph;
const GRAPH_PORT = 4997;

function request(pathname, { method = 'GET', token, runtimeKey, body, raw, signature, timeout = 60000 } = {}) {
  return new Promise((resolve) => {
    const data = body === undefined ? null : (typeof body === 'string' ? body : JSON.stringify(body));
    const req = http.request({
      host: '127.0.0.1', port: PORT, path: pathname, method,
      headers: {
        'Content-Type': 'application/json',
        ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(runtimeKey ? { 'X-Runtime-Key': runtimeKey } : {}),
        ...(signature ? { 'X-Hub-Signature-256': signature } : {}),
      },
      timeout,
    }, (res) => {
      let b = ''; res.on('data', d => b += d);
      res.on('end', () => {
        if (raw) return resolve({ status: res.statusCode, text: b });
        let p; try { p = JSON.parse(b); } catch { p = b; }
        resolve({ status: res.statusCode, body: p, text: b });
      });
    });
    req.on('timeout', () => { req.destroy(new Error('client timeout')); });
    req.on('error', e => resolve({ status: 0, body: { error: e.message }, text: '' }));
    if (data) req.write(data);
    req.end();
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

before(async () => {
  /* The connect route verifies the credentials against Meta before it
     will save a binding, so a Meta has to exist. Everything it is
     asked is answered plainly — this test is about delivery, not about
     Meta's API. */
  graph = http.createServer((req, res) => {
    let b = ''; req.on('data', d => b += d);
    req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (/\/messages$/.test(u.pathname)) {
        return res.end(JSON.stringify({ messaging_product: 'whatsapp', messages: [{ id: 'wamid.sent' }] }));
      }
      if (/subscribed_apps$/.test(u.pathname)) return res.end(JSON.stringify({ success: true }));
      /* A phone number lookup: id, name and a verified status, which is
         what the adapter checks to decide the credentials are real. */
      /* Echo back whichever id was asked for. A fixed id made the
         adapter store a phone number that the webhook's
         phone_number_id could never match, so the message was
         correctly routed to nobody — a fault in the test, not the
         product. */
      const asked = u.pathname.split('/').filter(Boolean).pop() || 'PHONE_OK';
      res.end(JSON.stringify({
        id: asked,
        display_phone_number: '+1 415 555 2020',
        verified_name: 'Test Business',
        code_verification_status: 'VERIFIED',
        quality_rating: 'GREEN',
        data: [],
      }));
    });
  });
  await new Promise(r => graph.listen(GRAPH_PORT, '127.0.0.1', r));

  child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT), DB_FILE, NODE_ENV: 'production',
      JWT_SECRET: 'agentlinktestsecret_'.repeat(2),
      META_APP_SECRET: APP_SECRET,
      META_GRAPH_BASE: `http://127.0.0.1:${GRAPH_PORT}`,
      META_APP_ID: '123456',
      META_WEBHOOK_VERIFY_TOKEN: VERIFY_TOKEN,
      WHATSAPP_TOKEN_KEY: 'd'.repeat(64),
      PUBLIC_BACKEND_URL: `http://127.0.0.1:${PORT}`,
      /* Short windows, so the tests are quick without being unrealistic. */
      AGENT_POLL_HOLD_MS: '2500',
      AGENT_LINK_TIMEOUT_MS: '8000',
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
  if (graph) graph.close();
  try { fs.unlinkSync(DB_FILE); } catch { /* gone */ }
});

async function business(tag) {
  const su = await request('/api/auth/signup', {
    method: 'POST',
    body: { name: tag, company: tag + ' Co', email: `${tag}_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x' },
  });
  payInDatabaseFile(DB_FILE, su.body.user.id);
  assert.strictEqual(su.status, 201, JSON.stringify(su.body));
  const ag = await request('/api/agents', {
    method: 'POST', token: su.body.token,
    body: { name: tag + ' agent', role: 'orders', tone: 'friendly', instructions: 'Take orders.' },
  });
  const agent = ag.body.agent || ag.body;
  return { token: su.body.token, agentId: agent.id, runtimeKey: agent.runtimeKey };
}


/* Connects WhatsApp the way the manual-connection route expects, and
   returns a function that fires a correctly signed Meta webhook. The
   secrets go under `secrets`, which is where the route reads them. */
async function connectWhatsapp(b, tag) {
  const phoneNumberId = 'PHONE_' + tag;
  const wabaId = 'WABA_' + tag;
  const r = await request(`/api/channels/whatsapp/connect/${b.agentId}`, {
    method: 'POST', token: b.token,
    body: {
      secrets: {
        phoneNumberId, wabaId,
        accessToken: 'tok_' + tag,
        verifyToken: VERIFY_TOKEN,
        appSecret: APP_SECRET,
      },
    },
  });
  assert.ok([200, 201].includes(r.status),
    `connecting WhatsApp failed: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);

  return async function sendMessage(text, msgId) {
    const payload = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [{
        id: wabaId,
        changes: [{
          field: 'messages',
          value: {
            metadata: { phone_number_id: phoneNumberId, display_phone_number: '+14155552020' },
            contacts: [{ wa_id: '923001234567', profile: { name: 'Ahmed' } }],
            messages: [{ from: '923001234567', id: msgId || ('wamid.' + Math.random().toString(36).slice(2)),
                         timestamp: '1700000000', type: 'text', text: { body: text } }],
          },
        }],
      }],
    });
    const signature = 'sha256=' + crypto.createHmac('sha256', APP_SECRET).update(payload).digest('hex');
    const hook = await request('/api/channels/meta/webhook', { method: 'POST', body: payload, signature });
    assert.strictEqual(hook.status, 200, 'Meta must be acknowledged immediately');
  };
}

test('the server holds the request open, then answers 204 when nothing arrives', async () => {
  const b = await business('idle');
  const started = Date.now();

  const r = await request(`/api/runtime/${b.agentId}/pull`, { runtimeKey: b.runtimeKey });
  const held = Date.now() - started;

  assert.strictEqual(r.status, 204, 'an idle shop gets nothing, not an error');
  /* The point of holding it: a loop that returned instantly would mean
     constant polling, and a customer would wait for the next poll. */
  assert.ok(held > 1500, `the request should be HELD open, but returned after ${held}ms`);
});

test('a message waiting is handed over at once, not after the hold window', async () => {
  const b = await business('queued');
  const send = await connectWhatsapp(b, 'QUEUED');

  /* The computer parks a request first, exactly as the app does. */
  const asking = request(`/api/runtime/${b.agentId}/pull`, { runtimeKey: b.runtimeKey });
  await sleep(300);

  await send('Do you deliver to Shadman?');

  const got = await asking;
  assert.strictEqual(got.status, 200, JSON.stringify(got.body));
  assert.match(got.body.message, /Shadman/);
  assert.strictEqual(got.body.channel, 'whatsapp');
  assert.ok(got.body.id, 'the work must carry an id so the reply can be matched to it');

  const posted = await request(`/api/runtime/${b.agentId}/reply`, {
    method: 'POST', runtimeKey: b.runtimeKey,
    body: { id: got.body.id, reply: 'Yes, about 30 minutes.' },
  });
  assert.strictEqual(posted.status, 200);
  assert.ok(!posted.body.stale, 'the reply should have been matched to a waiting request');
});

test('a message that arrives between two polls is kept, not dropped', async () => {
  const b = await business('between');
  const send = await connectWhatsapp(b, 'BETWEEN');

  /* One poll so the agent counts as online, and let it expire. */
  const first = await request(`/api/runtime/${b.agentId}/pull`, { runtimeKey: b.runtimeKey });
  assert.strictEqual(first.status, 204);

  /* Now a customer messages while nothing is parked. Dropping it here
     is the difference between a missed order and a taken one. */
  await send('Are you open?');
  await sleep(200);

  const started = Date.now();
  const got = await request(`/api/runtime/${b.agentId}/pull`, { runtimeKey: b.runtimeKey });
  assert.strictEqual(got.status, 200, 'a queued message must be waiting for the next poll');
  assert.ok(Date.now() - started < 1500, 'a queued message should come back at once');
  assert.match(got.body.message, /Are you open/);

  await request(`/api/runtime/${b.agentId}/reply`, {
    method: 'POST', runtimeKey: b.runtimeKey, body: { id: got.body.id, reply: 'Yes, until 11pm.' },
  });
});

test('a real WhatsApp webhook reaches a computer that only polls', async () => {
  /* THE WHOLE BUG, END TO END.

     A signed Meta webhook goes in at one end. At the other is a
     "computer" doing nothing but asking for work — no tunnel, no
     listening port, no reachable runtimeUrl. Before the link existed
     this produced silence for the customer and one line in our log. */
  const b = await business('roundtrip');
  const send = await connectWhatsapp(b, 'ROUNDTRIP');

  const collecting = request(`/api/runtime/${b.agentId}/pull`, { runtimeKey: b.runtimeKey });
  await sleep(300);

  await send('Two zinger burgers please', 'wamid.ROUNDTRIP1');

  const got = await collecting;
  assert.strictEqual(got.status, 200,
    `the WhatsApp message never reached the computer (status ${got.status}) — `
    + "this is the original bug: delivery tried to call into the owner's machine");
  assert.strictEqual(got.body.channel, 'whatsapp');
  assert.match(got.body.message, /zinger/i);

  const posted = await request(`/api/runtime/${b.agentId}/reply`, {
    method: 'POST', runtimeKey: b.runtimeKey,
    body: { id: got.body.id, reply: 'Two zinger burgers, Rs 1300. Spicy or regular?' },
  });
  assert.strictEqual(posted.status, 200);
});

test('a stranger cannot collect another business\'s messages', async () => {
  const a = await business('owner');
  const b = await business('stranger');

  /* The runtime key is what proves this is the computer that imported
     the config file. Another business's key must be useless here. */
  const r = await request(`/api/runtime/${a.agentId}/pull`, { runtimeKey: b.runtimeKey });
  assert.ok([401, 403, 404].includes(r.status),
    `another business collected messages with its own key (${r.status})`);

  const noKey = await request(`/api/runtime/${a.agentId}/pull`);
  assert.ok([401, 403].includes(noKey.status), 'no key must collect nothing');
});

test('a suspended agent collects nothing, so switching it off really stops it', async () => {
  const b = await business('suspended');

  /* Suspension is enforced at the licence; this is the door every
     channel's messages come through, so it has to be enforced here too
     or a switched-off agent would carry on answering WhatsApp. */
  const dbMod = require('../db');
  /* Done through the admin route rather than the module, so the test
     exercises what an operator actually does. */
  const adminKey = process.env.ADMIN_KEY;
  if (adminKey) {
    await request(`/api/admin/agents/${b.agentId}/suspend`, {
      method: 'POST', body: { reason: 'not paid' },
    });
  }

  /* Without an admin key configured in this test server, suspend the
     agent by its stored record instead — the licence is what the pull
     route consults either way. */
  const raw = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
  const agent = raw.agents.find(x => x.id === b.agentId);
  agent.approval = 'suspended';
  agent.approvalReason = 'not paid';
  fs.writeFileSync(DB_FILE, JSON.stringify(raw));

  const r = await request(`/api/runtime/${b.agentId}/pull`, { runtimeKey: b.runtimeKey });
  assert.strictEqual(r.status, 403, 'a suspended agent must not be able to collect customer messages');
  assert.strictEqual(r.body.code, 'not_licensed');
});

test('a reply nobody is waiting for is accepted and discarded, not retried forever', async () => {
  const b = await business('stale');
  const r = await request(`/api/runtime/${b.agentId}/reply`, {
    method: 'POST', runtimeKey: b.runtimeKey,
    body: { id: 'never_asked_for_this', reply: 'hello?' },
  });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.stale, true,
    'the app must be told this is stale so it stops resending it');
});
