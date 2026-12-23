/* =====================================================================
   message-collector.test.js — the app's half of the round trip
   ---------------------------------------------------------------------
   The server side was already proven: a signed Meta webhook reaches a
   computer that only polls. But the thing doing the polling is the
   desktop app, and the customer still got no reply — because the app
   on their machine was built before any of this existed, and because
   the loop itself had never been run by anything.

   This runs the REAL collector from the desktop app against the REAL
   server, with a stand-in for the local agent. No Electron: the
   collector takes its dependencies as arguments precisely so this test
   can exist.

   What it proves is the thing that was broken for a month: a message
   arriving at the platform comes out of an AI employee's mouth.
===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');

const { createCollector } = require('../../desktop-app/runtime-core/message-collector');

/* THE FIXTURE BUSINESS PAYS US.
   Every test in this file assumed that without saying so: a new
   account used to have a free trial, so a business created seconds ago
   was covered. There is no trial, so the fixture states it. The plan
   is written into the server's own database file — the pattern this
   suite already uses to age accounts and suspend agents. */
const { payInDatabaseFile } = require('./helpers/paying-business');


const PORT = 4994;
const GRAPH_PORT = 4993;
const APP_SECRET = 'collector_app_secret';
const VERIFY_TOKEN = 'collector_verify';
const DB_FILE = path.join(os.tmpdir(), `collector-${process.pid}.json`);

let child, graph, localAgent, localPort;
/* Everything the stand-in agent was asked, so the test can assert on
   what reached it rather than only on what came back. */
const asked = [];
/* What we asked Meta to SEND BACK to the customer. Never asserted
   before, and it is the last link in the chain: everything else can
   work and the customer still gets nothing if this call fails. */
const sentToMeta = [];
let agentReplies = (body) => `You said: ${body.message}`;
let agentStatus = 200;
let metaRefusesSend = false;

function request(pathname, { method = 'GET', token, runtimeKey, body, signature } = {}) {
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
    }, (res) => {
      let b = ''; res.on('data', d => b += d);
      res.on('end', () => { let p; try { p = JSON.parse(b); } catch { p = b; } resolve({ status: res.statusCode, body: p, text: b }); });
    });
    req.on('error', e => resolve({ status: 0, body: { error: e.message } }));
    if (data) req.write(data);
    req.end();
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

before(async () => {
  /* A Meta, so a channel can be connected and a webhook signed. */
  graph = http.createServer((req, res) => {
    let b = ''; req.on('data', d => b += d);
    req.on('end', () => {
      const u = new URL(req.url, 'http://x');

      /* THE STATUS IS DECIDED BEFORE ANYTHING IS WRITTEN.
         This mock used to writeHead(200) here and then writeHead(400)
         again for a refusal. The second call throws inside this
         handler, so the response was never ended: the adapter's fetch
         hung, handleInbound never returned, and the test saw total
         silence — which looked exactly like the product bug it was
         meant to catch. A mock that cannot fail cleanly cannot test a
         failure. */
      const reply = (status, payload) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(payload));
      };

      if (/\/messages$/.test(u.pathname)) {
        let parsed = {}; try { parsed = JSON.parse(b || '{}'); } catch { /* recorded as-is below */ }
        sentToMeta.push({ path: u.pathname, body: parsed });
        if (metaRefusesSend) {
          return reply(400, { error: { message: 'This message is outside the 24 hour window.' } });
        }
        return reply(200, { messaging_product: 'whatsapp', messages: [{ id: 'wamid.sent' }] });
      }
      /* Enough of the real Graph API for the "why no reply?" check to
         run end to end through the server. These are the three calls it
         makes: the token's validity and scopes, the app's webhook
         subscriptions, and the account's own subscription. */
      if (/\/debug_token$/.test(u.pathname)) {
        return reply(200, {
          data: {
            app_id: 'APP_TEST', is_valid: true, expires_at: 0,
            scopes: ['whatsapp_business_messaging', 'pages_messaging', 'instagram_manage_messages'],
          },
        });
      }
      if (/\/subscriptions$/.test(u.pathname)) {
        return reply(200, {
          data: [{
            object: 'whatsapp_business_account',
            callback_url: 'https://www.hirealien.com/api/channels/meta/webhook',
            fields: [{ name: 'messages' }], active: true,
          }],
        });
      }
      if (/subscribed_apps$/.test(u.pathname)) {
        /* A GET lists who is subscribed; the POST during connection just
           acknowledges. */
        if (req.method === 'GET') return reply(200, { data: [{ id: 'APP_TEST', subscribed_fields: ['messages'] }] });
        return reply(200, { success: true });
      }
      const askedId = u.pathname.split('/').filter(Boolean).pop() || 'PHONE_OK';
      reply(200, {
        id: askedId, display_phone_number: '+1 415 555 2020', verified_name: 'Corner Cafe',
        code_verification_status: 'VERIFIED', quality_rating: 'GREEN', data: [],
      });
    });
  });
  await new Promise(r => graph.listen(GRAPH_PORT, '127.0.0.1', r));

  /* The agent on the business's own computer. The real one is an
     express app in runtime-core; this stands in for it so the test is
     about delivery rather than about the model. */
  localAgent = http.createServer((req, res) => {
    let b = ''; req.on('data', d => b += d);
    req.on('end', () => {
      if (req.url !== '/chat') { res.writeHead(404); return res.end(); }
      const body = JSON.parse(b || '{}');
      asked.push(body);
      if (agentStatus !== 200) { res.writeHead(agentStatus); return res.end('nope'); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ reply: agentReplies(body), extracted_data: null }));
    });
  });
  localPort = await new Promise(r => localAgent.listen(0, '127.0.0.1', () => r(localAgent.address().port)));

  child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT), DB_FILE, NODE_ENV: 'production',
      JWT_SECRET: 'collectortestsecret_'.repeat(2),
      META_APP_SECRET: APP_SECRET,
      META_APP_ID: '123456',
      META_GRAPH_BASE: `http://127.0.0.1:${GRAPH_PORT}`,
      META_WEBHOOK_VERIFY_TOKEN: VERIFY_TOKEN,
      WHATSAPP_TOKEN_KEY: 'e'.repeat(64),
      PUBLIC_BACKEND_URL: `http://127.0.0.1:${PORT}`,
      AGENT_POLL_HOLD_MS: '2000',
      AGENT_LINK_TIMEOUT_MS: '10000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', d => process.stdout.write('[srv] '+d));
  child.stderr.on('data', d => process.stdout.write('[srv!] '+d));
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
  if (localAgent) localAgent.close();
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

/* The collector, configured exactly as main.js configures it. */
function collectorFor(b, { running = true, revoked = false } = {}) {
  return createCollector(b.agentId, {
    getAgent: () => ({
      config: {
        platform_api_base: `http://127.0.0.1:${PORT}/api`,
        runtime_key: b.runtimeKey,
        port: localPort,
      },
      running, revoked,
    }),
    log: () => {},
  });
}

async function connectWhatsapp(b, tag) {
  const phoneNumberId = 'PHONE_' + tag;
  const wabaId = 'WABA_' + tag;
  const r = await request(`/api/channels/whatsapp/connect/${b.agentId}`, {
    method: 'POST', token: b.token,
    body: { secrets: { phoneNumberId, wabaId, accessToken: 'tok', verifyToken: VERIFY_TOKEN, appSecret: APP_SECRET } },
  });
  assert.ok([200, 201].includes(r.status), `connect failed: ${JSON.stringify(r.body).slice(0, 300)}`);

  return async function send(text) {
    const payload = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [{
        id: wabaId,
        changes: [{
          field: 'messages',
          value: {
            metadata: { phone_number_id: phoneNumberId, display_phone_number: '+14155552020' },
            contacts: [{ wa_id: '923001234567', profile: { name: 'Ahmed' } }],
            messages: [{ from: '923001234567', id: 'wamid.' + crypto.randomBytes(6).toString('hex'),
                         timestamp: '1700000000', type: 'text', text: { body: text } }],
          },
        }],
      }],
    });
    const signature = 'sha256=' + crypto.createHmac('sha256', APP_SECRET).update(payload).digest('hex');
    const hook = await request('/api/channels/meta/webhook', { method: 'POST', body: payload, signature });
    assert.strictEqual(hook.status, 200);
  };
}

test('a WhatsApp message is answered by the agent on the business\'s own computer', async () => {
  /* THE WHOLE POINT. Nothing listens on the "computer": the collector
     dials out, collects, asks the local agent, and posts the answer
     back. This is what produced silence for a month. */
  const b = await business('cafe');
  const send = await connectWhatsapp(b, 'CAFE');
  asked.length = 0;

  const collector = collectorFor(b).start();
  await sleep(400);                      // let it park a request

  await send('Do you have zinger burgers?');

  /* Wait for the agent to have been asked. */
  for (let i = 0; i < 60 && !asked.length; i++) await sleep(100);
  collector.stop();

  assert.strictEqual(asked.length, 1,
    'the message never reached the agent on the business\'s computer');
  assert.match(asked[0].message, /zinger/i);
  assert.strictEqual(asked[0].channel, 'whatsapp');

  /* The CRM record has to name a person, not an internal id. */
  assert.strictEqual(asked[0].customer_name, 'Ahmed',
    'the customer\'s name from WhatsApp must travel through to the CRM');
  assert.match(String(asked[0].from), /923001234567/,
    'the customer\'s handle must travel through, so the record has a contact');

  assert.ok(collector.stats.answered >= 1, 'the collector should have reported an answer');
  assert.strictEqual(collector.stats.failed, 0);
});

test('several messages in a row are all answered', async () => {
  /* One at a time was never the problem; a queue that stalls after the
     first is. The collector deliberately does not wait for a reply
     before asking for more work. */
  const b = await business('busy');
  const send = await connectWhatsapp(b, 'BUSY');
  asked.length = 0;

  const collector = collectorFor(b).start();
  await sleep(400);

  await send('One coffee');
  await send('Make it two');
  await send('And a muffin');

  for (let i = 0; i < 80 && asked.length < 3; i++) await sleep(100);
  collector.stop();

  assert.strictEqual(asked.length, 3,
    `only ${asked.length} of 3 messages reached the agent`);
  assert.strictEqual(collector.stats.failed, 0);
});

test('an agent that is stopped is not asked, and the miss is recorded for the owner', async () => {
  /* A message handed to a stopped agent would be answered by nobody
     and reported as delivered. It must not be asked.

     It is NOT queued for later either, and that is deliberate: a shop
     that replies to a WhatsApp order six hours after it was sent does
     more damage than one that replies not at all. What matters is that
     the owner is TOLD a customer was missed, so they can answer
     themselves — silence in both directions is the one unacceptable
     outcome. */
  const b = await business('stopped');
  const send = await connectWhatsapp(b, 'STOPPED');
  asked.length = 0;

  const idle = collectorFor(b, { running: false }).start();
  await sleep(600);
  await send('Anyone there?');
  await sleep(1000);
  idle.stop();

  assert.strictEqual(asked.length, 0, 'a stopped agent must not be asked anything');

  /* The miss has to be visible to the business, not only in our log. */
  const events = await request(`/api/agents/${b.agentId}/integration-events`, { token: b.token });
  assert.strictEqual(events.status, 200, JSON.stringify(events.body).slice(0, 200));
  const text = JSON.stringify(events.body);
  assert.match(text, /not running|nobody answered|missed/i,
    `the missed message must be recorded where the owner can see it: ${text.slice(0, 400)}`);
});

test('an agent that errors reports the failure instead of leaving the customer hanging', async () => {
  const b = await business('broken');
  const send = await connectWhatsapp(b, 'BROKEN');
  asked.length = 0;
  agentStatus = 500;

  const collector = collectorFor(b).start();
  await sleep(400);
  await send('Hello?');

  for (let i = 0; i < 60 && !collector.stats.failed; i++) await sleep(100);
  collector.stop();
  agentStatus = 200;

  assert.ok(collector.stats.failed >= 1, 'a failing agent must be recorded as a failure');
  /* The failure is reported UP, so the waiting customer is answered
     with an error rather than waiting out the full timeout. */
  assert.ok(asked.length >= 1, 'the agent was asked, and it failed — that is the case under test');
});

test('a revoked agent stops collecting', async () => {
  const b = await business('revoked');
  const send = await connectWhatsapp(b, 'REVOKED');
  asked.length = 0;

  const collector = collectorFor(b, { revoked: true }).start();
  await sleep(600);
  await send('Still open?');
  await sleep(800);
  collector.stop();

  assert.strictEqual(asked.length, 0, 'a revoked agent must not answer customers');
});

test('a wrong runtime key never reaches the agent', async () => {
  const b = await business('badkey');
  const send = await connectWhatsapp(b, 'BADKEY');
  asked.length = 0;

  const collector = createCollector(b.agentId, {
    getAgent: () => ({
      config: {
        platform_api_base: `http://127.0.0.1:${PORT}/api`,
        runtime_key: 'rk_wrong_key_entirely',
        port: localPort,
      },
      running: true, revoked: false,
    }),
    log: () => {},
  }).start();

  await sleep(500);
  await send('Hello');
  await sleep(900);
  collector.stop();

  assert.strictEqual(asked.length, 0,
    'a bad key must collect nothing — otherwise anyone could read another business\'s messages');
});

test('the collector survives the server being unreachable and recovers', async () => {
  /* On a free hosting tier the server sleeps. A loop that gave up, or
     that spun at full speed, would both be wrong: one stops answering
     forever, the other hammers a waking server. */
  const b = await business('flaky');

  const collector = createCollector(b.agentId, {
    getAgent: () => ({
      config: {
        /* A port with nothing on it: every request fails at once. */
        platform_api_base: 'http://127.0.0.1:1/api',
        runtime_key: b.runtimeKey,
        port: localPort,
      },
      running: true, revoked: false,
    }),
    log: () => {},
  }).start();

  await sleep(1200);
  const stats = collector.stats;
  collector.stop();

  assert.strictEqual(stats.collected, 0);
  /* It must have backed off rather than spun: a tight loop in one
     second would be hundreds of attempts, and the backoff doubles. */
  assert.ok(stats.backoffMs > 0,
    'repeated failures must back off, not retry at full speed');
  assert.ok(stats.running, 'the collector must still be alive and willing to recover');
});

test('the reply is actually SENT BACK to the customer through Meta', async () => {
  /* THE LAST LINK, AND THE ONE NOTHING EVER CHECKED.

     Every previous test stopped at "the agent answered". The customer's
     experience depends on one more call — the reply going out through
     Meta's send API — and if that fails, the webhook arrived, the agent
     answered, the reply was posted back, and the person messaging the
     business still sees nothing. Which is exactly the report: "no reply
     comes back".
  */
  const b = await business('outbound');
  const send = await connectWhatsapp(b, 'OUTBOUND');
  asked.length = 0;
  sentToMeta.length = 0;

  agentReplies = () => 'A margherita is $11.50. Would you like one?';

  const collector = collectorFor(b).start();
  await sleep(400);
  await send('how much is a margherita');

  /* Wait for the whole chain, not just the agent being asked. */
  for (let i = 0; i < 80 && !sentToMeta.length; i++) await sleep(100);
  collector.stop();
  agentReplies = (body) => `You said: ${body.message}`;

  assert.strictEqual(asked.length, 1, 'the agent should have been asked once');
  assert.ok(sentToMeta.length >= 1,
    'the agent answered but NOTHING was sent back to the customer — this is "no reply comes back"');

  const out = sentToMeta[0].body;
  const text = JSON.stringify(out);
  assert.match(text, /margherita/i, `the reply text must be what the agent said: ${text}`);
  assert.match(text, /11\.50/, 'the price from the menu must reach the customer');

  /* Addressed to the person who messaged, not to anyone else. */
  assert.match(text, /923001234567/,
    `the reply must be addressed to the customer who wrote in: ${text}`);
});

test('a reply that Meta refuses is recorded, not silently dropped', async () => {
  /* If Meta rejects the send — an expired token, the 24-hour window —
     the business must be able to find out. Silence with no trace is
     what made this so hard to diagnose. */
  const b = await business('refusedsend');
  const send = await connectWhatsapp(b, 'REFUSEDSEND');
  asked.length = 0;
  sentToMeta.length = 0;
  metaRefusesSend = true;

  const collector = collectorFor(b).start();
  await sleep(400);
  await send('are you open');

  /* Waits for the SEND to have been attempted, not merely for the agent
     to have been asked. Stopping at "asked" killed the collector before
     it could post its answer back, so nothing was ever handed to Meta
     and there was nothing to refuse. */
  for (let i = 0; i < 80 && !sentToMeta.length; i++) await sleep(100);
  collector.stop();
  metaRefusesSend = false;

  /* The refusal is logged after the reply is posted back, so this waits
     for the trace to appear rather than guessing at a delay. */
  let events = null;
  for (let i = 0; i < 40; i++) {
    events = await request(`/api/agents/${b.agentId}/integration-events`, { token: b.token });
    if (/refus|error|could not/i.test(JSON.stringify(events.body || {}))) break;
    await sleep(150);
  }

  assert.strictEqual(events.status, 200);
  assert.ok(sentToMeta.length >= 1, 'the send should have been attempted');
  assert.match(JSON.stringify(events.body), /refus|error|could not/i,
    `a refused reply must leave a trace the business can see: ${JSON.stringify(events.body).slice(0, 500)}`);
});

test('"Why no reply?" runs through the real server and names the access level', async () => {
  /* THE CHECK THAT WOULD HAVE SAVED DAYS.

     The owner messaged the connected account from a second personal
     account and nothing came back, over and over, while every screen
     said Connected — correctly, because the message never arrived.
     Meta did not send it: before App Review, Meta delivers messages
     only from accounts that have a role on the app.

     Nothing in this codebase could detect that, so the product must at
     least SAY it, in the one place the owner looks when a reply does
     not come. This drives that endpoint through the running server. */
  const b = await business('readiness');
  await connectWhatsapp(b, 'READY1');

  const r = await request(`/api/channels/whatsapp/readiness/${b.agentId}`, { token: b.token });
  assert.strictEqual(r.status, 200, `the check should run: ${JSON.stringify(r.body)}`);

  const text = JSON.stringify(r.body);
  assert.match(text, /role on your app|Standard Access/i,
    `the owner must be told that only accounts with a role on the app can reach them: ${text.slice(0, 400)}`);
  assert.match(text, /Tester/i, 'and how to test right now: add that account as a Tester');
  assert.match(text, /Advanced Access/i, 'and what real customers require');

  /* The parts that CAN be verified were, against the Graph API. */
  assert.match(text, /token is valid/i, 'the token check must have actually run');
  assert.match(text, /messages/i, 'the webhook subscription check must have actually run');

  /* And it is recorded, so it sits beside everything else that happened. */
  let events = null;
  for (let i = 0; i < 30; i++) {
    events = await request(`/api/agents/${b.agentId}/integration-events`, { token: b.token });
    if (/readiness_check/.test(JSON.stringify(events.body || {}))) break;
    await sleep(100);
  }
  assert.match(JSON.stringify(events.body), /readiness_check/,
    'the check should be logged, so the owner can see when they last ran it');
});

test('"Why no reply?" is refused for a channel that is not connected', async () => {
  const b = await business('readiness2');
  const r = await request(`/api/channels/instagram/readiness/${b.agentId}`, { token: b.token });
  assert.strictEqual(r.status, 400,
    'checking a channel that was never connected should say so, not produce a confusing report');
});

test('"Why no reply?" cannot be used to inspect somebody else\'s channel', async () => {
  const mine = await business('readiness3');
  await connectWhatsapp(mine, 'READY3');
  const other = await business('readiness4');

  const r = await request(`/api/channels/whatsapp/readiness/${mine.agentId}`, { token: other.token });
  assert.strictEqual(r.status, 404,
    'one business must never be able to read another business\'s channel configuration');
});
