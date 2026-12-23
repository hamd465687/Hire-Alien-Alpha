/* =====================================================================
   website-chat-without-a-parked-request.test.js
   ---------------------------------------------------------------------
   "For the website connection it shows connected on connection history
    in channels section, but when I message that chatbot on the other
    website it says we are not available right now, try again shortly."

   Both of those are this server talking, and they contradict each
   other. That is my fault, and it is worth saying plainly.

   THE BANNER WAS TAUGHT A SECOND SIGNAL AND THE DELIVERY WAS NOT

   An AI employee is "up" if either of two things is true: a request is
   parked here waiting for work, or a heartbeat arrived recently saying
   it is running. The banner was taught to read both, because an app
   whose network will not hold a request open for twenty-five seconds
   is still running and the old banner called it dead.

   Delivery was left reading only the first. So on exactly that
   network, the owner now sees a green "connected" — and every visitor
   who types a message is told nobody is available.

   That pairing is worse than the fault it replaced. Before, at least
   the two agreed.

   WHAT HAS TO BE TRUE INSTEAD

   A customer's question is work like any other. If the app is up, the
   question goes in the queue and waits to be collected, exactly as an
   order taken on a call does. The only difference is that somebody is
   watching a typing indicator while it happens, so it waits with a
   deadline and gives up politely rather than hanging for ever.

   This file drives an app that CANNOT hold a request open — it
   heartbeats and then collects with short requests — which is the
   network the owner is actually on.
   ===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const os = require('os');
const fs = require('fs');
const net = require('net');
const { spawn } = require('child_process');

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

let PORT = 0;
let AI_PORT = 0;
let BASE = '';
let child = null;
let aiMock = null;
const DB_FILE = path.join(os.tmpdir(), `nopark-${process.pid}.json`);

function request(pathname, { method = 'GET', token, runtimeKey, body, headers = {}, timeout = 45000 } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const h = {
      'Content-Type': 'application/json',
      Host: 'www.example.com',
      'X-Forwarded-Host': 'www.example.com',
      'X-Forwarded-Proto': 'https',
      ...headers,
    };
    if (token) h.Authorization = `Bearer ${token}`;
    if (runtimeKey) h['x-runtime-key'] = runtimeKey;
    if (payload) h['Content-Length'] = Buffer.byteLength(payload);

    const req = http.request({ host: '127.0.0.1', port: PORT, path: pathname, method, headers: h }, (res) => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(data); } catch { /* not json */ }
        resolve({ status: res.statusCode, body: parsed, text: data });
      });
    });
    req.setTimeout(timeout, () => req.destroy(new Error('request timed out')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/* The platform's own model, for anything that does not reach the
   owner's computer. It is never the thing under test here. */
function startAi() {
  aiMock = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'platform answer' } }],
        usage: { prompt_tokens: 10, completion_tokens: 4 },
      }));
    });
  });
  return new Promise(r => aiMock.listen(AI_PORT, '127.0.0.1', r));
}

before(async () => {
  PORT = await freePort();
  AI_PORT = await freePort();
  BASE = `http://127.0.0.1:${PORT}`;
  await startAi();

  child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT),
      DB_FILE,
      NODE_ENV: 'production',
      JWT_SECRET: 'nopark-secret-0123456789abcdefgh',
      ENCRYPTION_KEY: '0123456789abcdef'.repeat(4),
      ADMIN_KEY: 'nopark-admin-key-long-enough-for-this',
      CHANNEL_SECRET_KEY: 'ccvault_' + 'v'.repeat(40),
      PUBLIC_BACKEND_URL: BASE,
      MANAGED_AI_ENABLED: 'true',
      MANAGED_AI_BASE_URL: `http://127.0.0.1:${AI_PORT}/v1`,
      MANAGED_AI_KEY: 'sk-platform',
      AGENT_POLL_HOLD_MS: '1500',
    },
    stdio: 'ignore',
  });

  for (let i = 0; i < 80; i += 1) {
    await sleep(250);
    if (child.exitCode !== null) throw new Error('the server under test exited while starting');
    try { if ((await request('/health')).status === 200) return; } catch { /* not yet */ }
  }
  throw new Error('the server under test did not start');
});

after(() => {
  if (child) child.kill('SIGKILL');
  if (aiMock) aiMock.close();
  try { fs.unlinkSync(DB_FILE); } catch { /* gone */ }
});

async function shopWithAWebsite(tag) {
  const su = await request('/api/auth/signup', {
    method: 'POST',
    body: {
      name: tag, company: `${tag} Co`,
      email: `${tag}_${Date.now()}@example.com`,
      password: 'Str0ngPassw0rd!x',
    },
  });
  payInDatabaseFile(DB_FILE, su.body.user.id);
  assert.strictEqual(su.status, 201, su.text.slice(0, 200));
  const ag = await request('/api/agents', {
    method: 'POST', token: su.body.token,
    body: { name: `${tag} agent`, role: 'orders', tone: 'friendly', instructions: 'Answer from the menu.' },
  });
  const agent = ag.body.agent || ag.body;
  const b = { token: su.body.token, agentId: agent.id, runtimeKey: agent.runtimeKey };

  const conn = await request(`/api/channels/website/connect/${b.agentId}`, {
    method: 'POST', token: b.token,
    body: { secrets: { domain: 'the-other-site.example' } },
  });
  assert.ok([200, 201].includes(conn.status), `connecting the website failed: ${conn.text.slice(0, 200)}`);

  const s = await request(`/api/channels/website/session/${b.agentId}`, {
    method: 'POST', body: {}, headers: { Origin: 'https://the-other-site.example' },
  });
  assert.strictEqual(s.status, 200, `no session: ${s.text.slice(0, 200)}`);
  b.session = s.body.session;
  return b;
}

/* An app on a network that will not hold a request open: it
   heartbeats, and it collects with short requests. Exactly what the
   shipped app now does when its long polls keep failing. */
async function anAppThatCannotHoldALineOpen(b, { answerWith = 'A Margherita is $11.50.' } = {}) {
  await request(`/api/runtime/${b.agentId}/heartbeat`, {
    method: 'POST', runtimeKey: b.runtimeKey, body: { running: true },
  });

  let stopped = false;
  const done = (async () => {
    while (!stopped) {
      const got = await request(`/api/runtime/${b.agentId}/pull?nowait=1`, { runtimeKey: b.runtimeKey })
        .catch(() => null);
      if (got && got.status === 200 && got.body && got.body.id) {
        await request(`/api/runtime/${b.agentId}/reply`, {
          method: 'POST', runtimeKey: b.runtimeKey,
          body: { id: got.body.id, reply: answerWith },
        }).catch(() => {});
      }
      await sleep(120);
    }
  })();

  return { stop: async () => { stopped = true; await done; } };
}

/* =====================================================================
   1. THE REPORTED FAULT
===================================================================== */
test('A VISITOR IS ANSWERED EVEN WHEN NO REQUEST IS PARKED AT THAT MOMENT', async () => {
  const b = await shopWithAWebsite('nopark');
  const app = await anAppThatCannotHoldALineOpen(b);

  try {
    const m = await request(`/api/channels/website/message/${b.agentId}`, {
      method: 'POST', headers: { Origin: 'https://the-other-site.example' },
      body: { session: b.session, message: 'how much is a margherita?' },
    });

    assert.notStrictEqual(m.status, 503,
      'A visitor to the business\'s website was told "We are not available right now" while '
      + 'the owner\'s own channels page showed the employee as connected. Both sentences come '
      + 'from this server. The banner reads two signals — a parked request OR a recent '
      + 'heartbeat — and delivery read only the first, so on a network that will not hold a '
      + 'request open the owner sees green and every single visitor is turned away. That '
      + 'pairing is worse than the fault it replaced, because at least the two used to agree.');

    assert.strictEqual(m.status, 200, `the visitor got ${m.status}: ${m.text.slice(0, 200)}`);
    const reply = String(m.body.reply || m.body.text || m.body.answer || '');
    assert.match(reply, /11\.50/,
      `the visitor should get the employee's own answer, and got: "${reply}"`);
  } finally {
    await app.stop();
  }
});

/* =====================================================================
   2. AND AN EMPLOYEE THAT IS GENUINELY NOT THERE STILL SAYS SO
   ---------------------------------------------------------------------
   The fix must not become "always accept and hope". A visitor waiting
   thirty seconds for a reply that is never coming is worse served than
   one told plainly that nobody is there.
===================================================================== */
test('AND A VISITOR IS NOT LEFT WAITING WHEN THE EMPLOYEE REALLY IS NOT RUNNING', async () => {
  const b = await shopWithAWebsite('reallyoff');
  /* No heartbeat, no polling: this employee was never started. */

  const started = Date.now();
  const m = await request(`/api/channels/website/message/${b.agentId}`, {
    method: 'POST', headers: { Origin: 'https://the-other-site.example' },
    body: { session: b.session, message: 'are you open?' },
  });
  const took = Date.now() - started;

  assert.strictEqual(m.status, 503,
    'an employee that was never started should still tell the visitor plainly, rather than '
    + 'accepting the message and hoping');
  assert.ok(took < 5000,
    `the visitor waited ${took}ms to be told nobody is there. Nothing is coming, and it was `
    + 'known immediately, so the wait is pure cost.');
});

/* =====================================================================
   3. AND THE WAIT IS BOUNDED WHEN THE APP GOES QUIET MID-QUESTION
   ---------------------------------------------------------------------
   The app is up — it heartbeat a moment ago — and then the laptop lid
   closes. The question can no longer be collected. A visitor must not
   be left with a typing indicator for ever.
===================================================================== */
test('AND A QUESTION THAT CANNOT BE COLLECTED GIVES UP POLITELY RATHER THAN HANGING', async () => {
  const b = await shopWithAWebsite('wentquiet');

  /* Up, by heartbeat — and then nothing ever collects. */
  await request(`/api/runtime/${b.agentId}/heartbeat`, {
    method: 'POST', runtimeKey: b.runtimeKey, body: { running: true },
  });

  const started = Date.now();
  const m = await request(`/api/channels/website/message/${b.agentId}`, {
    method: 'POST', headers: { Origin: 'https://the-other-site.example' },
    body: { session: b.session, message: 'hello?' },
    timeout: 60000,
  });
  const took = Date.now() - started;

  /* WHAT MATTERS IS THE WAIT ENDING AND THE ANSWER BEING TRUE, not
     which status code carries it.

     This asserted 503 or 504 literally, and that spelling became wrong
     the day the visitor stopped being shown "Something went wrong.
     Please try again." A message that cannot be answered is still
     KEPT — it is in the owner's CRM — so the honest reply is a normal
     bubble saying so, which is a 200. The guarantee this test exists
     for is that the visitor is not left watching a typing indicator
     and is not lied to; both are checked here, and the status code is
     no longer part of the promise. */
  const words = String((m.body && (m.body.reply || m.body.error)) || '');
  assert.ok(words.length > 15,
    `a question nobody collected must end in a sentence, and ended in ${m.status} with "${words}"`);
  assert.ok(!/something went wrong/i.test(words),
    `and that sentence must not be an apology that invites a pointless retry: "${words}"`);
  assert.ok(took < 35000,
    `the visitor was left waiting ${took}ms. A person watching a typing indicator will not, `
    + 'and a request held that long ties up the server as well.');
});

/* =====================================================================
   4. THE CASE THAT ACTUALLY REPRODUCED IT
   ---------------------------------------------------------------------
   The first test in this file passed before the fix as well as after,
   which made it worthless as a reproduction: its stand-in app polls
   every tenth of a second, so a request is always parked and the
   narrow gate was never reached.

   The owner's app is not like that. On a network that will not hold a
   request open, each attempt fails and the app backs off — up to a
   minute between tries. For most of any given minute there is no
   request parked at all, and that is when a visitor types.

   So here the app has NEVER polled when the visitor speaks. It
   heartbeats, the question arrives, and only then does the app come
   and collect it.
===================================================================== */
test('A VISITOR WHO TYPES BEFORE THE APP HAS EVER POLLED IS STILL ANSWERED', async () => {
  const b = await shopWithAWebsite('gap');

  /* Up, and nothing has ever been parked for it. */
  await request(`/api/runtime/${b.agentId}/heartbeat`, {
    method: 'POST', runtimeKey: b.runtimeKey, body: { running: true },
  });

  /* The visitor types. Deliberately not awaited: the question has to
     be able to wait in the queue while the app comes to get it, which
     is the whole behaviour under test. */
  const asking = request(`/api/channels/website/message/${b.agentId}`, {
    method: 'POST', headers: { Origin: 'https://the-other-site.example' },
    body: { session: b.session, message: 'how much is a margherita?' },
    timeout: 40000,
  });

  /* The app wakes a second later and collects, the way it does when a
     heartbeat has just told it there is work waiting. */
  await sleep(1000);
  let collected = null;
  for (let i = 0; i < 40 && !collected; i += 1) {
    const got = await request(`/api/runtime/${b.agentId}/pull?nowait=1`, { runtimeKey: b.runtimeKey });
    if (got.status === 200 && got.body && got.body.id) collected = got.body;
    else await sleep(150);
  }

  assert.ok(collected,
    'The question never reached the queue at all, so the app had nothing to collect. The '
    + 'visitor was refused the moment they typed, because the gate asked whether a request '
    + 'was parked at that instant rather than whether the employee was up.');
  assert.strictEqual(collected.type, 'chat', `the app was handed a "${collected.type}"`);
  assert.match(String(collected.message), /margherita/i, 'the app was handed the wrong question');

  await request(`/api/runtime/${b.agentId}/reply`, {
    method: 'POST', runtimeKey: b.runtimeKey,
    body: { id: collected.id, reply: 'A Margherita is $11.50.' },
  });

  const m = await asking;
  assert.strictEqual(m.status, 200,
    `the visitor got ${m.status} after their question was answered: ${m.text.slice(0, 200)}`);
  assert.match(String(m.body.reply || ''), /11\.50/,
    'the answer the app gave did not reach the visitor');
});

/* =====================================================================
   5. THE APP'S HALF: A NETWORK THAT CUTS THE LINE
   ---------------------------------------------------------------------
   The server half above queues the question. It is only worth anything
   if the app comes and collects it promptly, and on the network this
   fault lives on the app's attempts to hold a line open all fail. Each
   failure doubled its backoff, so within a couple of minutes it asked
   for work once a MINUTE — and a visitor who waits that long has gone.

   This drives the real collector with a connection that behaves the
   way that network behaves: a held request is cut, a short one is
   answered. The collector has to notice and change its approach.
===================================================================== */
const { createCollector } = require('../../desktop-app/runtime-core/message-collector');

/* THE FIXTURE BUSINESS PAYS US.
   Every test in this file assumed that without saying so: a new
   account used to have a free trial, so a business created seconds ago
   was covered. There is no trial, so the fixture states it. The plan
   is written into the server's own database file — the pattern this
   suite already uses to age accounts and suspend agents. */
const { payInDatabaseFile } = require('./helpers/paying-business');


test('AN APP WHOSE LINE KEEPS BEING CUT SWITCHES TO SHORT REQUESTS AND STILL COLLECTS', async () => {
  const attempts = [];
  let delivered = false;

  /* A network that refuses to hold a request open, and is perfectly
     happy with a short one. */
  let stopNow = () => {};
  async function fakeFetch(url) {
    attempts.push(String(url));
    /* A loop with an instant sleep spins as fast as the machine will
       let it. The first version of this test handed it one and ran the
       process out of memory in a few seconds — the collector was
       working perfectly and the harness was the thing that failed. */
    if (attempts.length > 200) { stopNow(); throw new Error('enough'); }
    if (!/nowait=1/.test(String(url))) {
      const err = new Error('socket hang up');
      err.code = 'ECONNRESET';
      throw err;
    }
    if (delivered) return { ok: true, status: 204, json: async () => ({}) };
    delivered = true;
    return {
      ok: true, status: 200,
      json: async () => ({ type: 'push', id: 'w1', kind: 'crm', payload: { summary: 'an order' } }),
    };
  }

  const logs = [];
  const collector = createCollector('agt_cut', {
    getAgent: () => ({
      config: { platform_api_base: 'https://platform.example/api', runtime_key: 'rk', port: 1 },
      running: true, revoked: false,
    }),
    log: (m, level) => logs.push(`${level || 'info'}: ${m}`),
    fetch: fakeFetch,
    /* Real, but one millisecond: enough to yield to the event loop so
       the loop cannot starve everything else, fast enough that the
       test is not actually waiting out a backoff. */
    sleep: () => new Promise(r => setTimeout(r, 1)),
  });

  collector.start();
  stopNow = () => collector.stop();
  /* Let it try, fail, and change its mind. */
  for (let i = 0; i < 200 && !delivered; i += 1) await sleep(10);
  collector.stop();
  await sleep(30);

  const held = attempts.filter(u => !/nowait=1/.test(u)).length;
  const short = attempts.filter(u => /nowait=1/.test(u)).length;

  assert.ok(short > 0,
    'The app never stopped trying to hold a line open. On this network every one of those is '
    + `cut and the backoff doubles each time, so within a couple of minutes it asks for work `
    + `once a minute and a visitor waiting twenty seconds is told nobody is available. It made `
    + `${held} held attempts and ${short} short ones.`);

  assert.ok(held <= 6,
    `the app made ${held} doomed attempts to hold a line open before changing approach, which `
    + 'is too many to wait through');

  assert.ok(delivered, 'the work was never collected at all');

  assert.ok(logs.some(l => /every couple of seconds|not hold a listening connection/i.test(l)),
    `the owner is never told why their app changed behaviour: ${JSON.stringify(logs).slice(0, 300)}`);
});
