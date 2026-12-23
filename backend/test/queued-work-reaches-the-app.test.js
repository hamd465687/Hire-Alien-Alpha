/* =====================================================================
   queued-work-reaches-the-app.test.js
   ---------------------------------------------------------------------
   "On call, order is taken but it was not logged onto the app because
    the app isn't connected — make sure this is corrected this time."

   An order taken on the telephone is handled by this server, because
   the call arrives here. The ORDER then has to reach the owner's own
   computer, because that is where their records live and where they
   will look for it. If the computer is not collecting at that moment
   the order is put in a queue and handed over the next time the app
   comes back for work.

   That is the right design. Two things were wrong with it.

   ONE — THE FIRST PULL AFTER A GAP THREW THE QUEUE AWAY.

   The route flushed the queue and then registered the app as polling,
   in that order:

       agentLink.flushPending(db, agentId)       // not awaited
       const work = await agentLink.waitForWork(agentId)

   flushPending stops at the first item if the agent is not online, and
   "online" is a flag that waitForWork sets on the line BELOW it. So on
   the first pull after any gap — the app restarting, the laptop lid
   closing, this server redeploying, a proxy cutting the held request —
   the flush ran before the app counted as present, found it absent,
   and delivered nothing.

   The gap is exactly when there IS something in the queue. The one
   moment the flush exists for is the one moment it did nothing.

   TWO — AN APP THAT CANNOT HOLD A LONG REQUEST OPEN NEVER COLLECTED
   AT ALL.

   The app collects by parking a request here for twenty-five seconds.
   Plenty of office networks, and some home routers, cut an idle
   connection well before that. Such an app heartbeats perfectly every
   twenty seconds — so we know it is there, and the owner can see it
   running — and its collection never completes, so a queued order
   waits for ever.

   The heartbeat now carries the answer: it says how much work is
   waiting. An app that is told there is work collects it straight
   away rather than waiting for a held request that never survives.
   ===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const os = require('os');
const fs = require('fs');
const net = require('net');
const { spawn } = require('child_process');

/* THE FIXTURE BUSINESS PAYS US.
   Every test in this file assumed that without saying so: a new
   account used to have a free trial, so a business created seconds ago
   was covered. There is no trial, so the fixture states it. The plan
   is written into the server's own database file — the pattern this
   suite already uses to age accounts and suspend agents. */
const { payInDatabaseFile } = require('./helpers/paying-business');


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
let BASE = '';
let child = null;
const DB_FILE = path.join(os.tmpdir(), `queued-work-${process.pid}.json`);

function request(pathname, { method = 'GET', token, runtimeKey, body, timeout = 45000 } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const headers = {
      'Content-Type': 'application/json',
      Host: 'www.example.com',
      'X-Forwarded-Host': 'www.example.com',
      'X-Forwarded-Proto': 'https',
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (runtimeKey) headers['x-runtime-key'] = runtimeKey;
    if (payload) headers['Content-Length'] = Buffer.byteLength(payload);

    const req = http.request({ host: '127.0.0.1', port: PORT, path: pathname, method, headers }, (res) => {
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

before(async () => {
  PORT = await freePort();
  BASE = `http://127.0.0.1:${PORT}`;
  child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT),
      DB_FILE,
      NODE_ENV: 'production',
      JWT_SECRET: 'queued-work-secret-0123456789abcd',
      ENCRYPTION_KEY: '0123456789abcdef'.repeat(4),
      ADMIN_KEY: 'queued-work-admin-key-long-enough-here',
      CHANNEL_SECRET_KEY: 'ccvault_' + 'v'.repeat(40),
      PUBLIC_BACKEND_URL: BASE,
      /* A short hold, so a test that has to wait out one poll cycle
         waits two seconds rather than twenty-five. */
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
  try { fs.unlinkSync(DB_FILE); } catch { /* gone */ }
});

async function business(tag) {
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
    body: { name: `${tag} agent`, role: 'orders', tone: 'friendly', instructions: 'Take orders.' },
  });
  const agent = ag.body.agent || ag.body;
  return { token: su.body.token, agentId: agent.id, runtimeKey: agent.runtimeKey };
}

/* An order taken on a call, put in the queue exactly as the server
   puts it there when the owner's computer is not collecting at that
   moment. Written straight into the database, which is where
   deliver() writes it, so this is the real queue and not a stand-in
   for one. */
function queueAnOrder(agentId, what = 'one large Margherita, collection at 7') {
  const raw = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  const agent = raw.agents.find(a => a.id === agentId);
  assert.ok(agent, 'the agent should be in the database');
  agent.pendingDeliveries = agent.pendingDeliveries || [];
  agent.pendingDeliveries.push({
    id: 'q_' + Math.random().toString(36).slice(2, 10),
    kind: 'crm',
    payload: { channel: 'phone', from: '+14155550123', summary: what },
    at: new Date().toISOString(),
  });
  fs.writeFileSync(DB_FILE, JSON.stringify(raw, null, 2));
}

function queueLength(agentId) {
  const raw = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  const agent = raw.agents.find(a => a.id === agentId);
  return ((agent || {}).pendingDeliveries || []).length;
}

/* =====================================================================
   1. THE FIRST PULL AFTER A GAP COLLECTS WHAT IS WAITING
   ---------------------------------------------------------------------
   This is the reported fault. The app has been away — it had just been
   started, or this server had just redeployed — an order was taken on
   a call in the meantime, and the app's first request for work came
   back with nothing while the order sat in the queue.
===================================================================== */
test('AN ORDER TAKEN WHILE THE APP WAS AWAY IS HANDED OVER ON ITS VERY FIRST REQUEST', async () => {
  const b = await business('firstpull');

  /* Nothing has ever polled for this agent, which is precisely the
     state after the app starts, after a redeploy, and after any gap
     long enough to matter. */
  queueAnOrder(b.agentId);
  assert.strictEqual(queueLength(b.agentId), 1, 'the order should be waiting in the queue');

  const r = await request(`/api/runtime/${b.agentId}/pull`, { runtimeKey: b.runtimeKey });

  assert.strictEqual(r.status, 200,
    'The app asked for work, an order taken on a call was sitting in the queue for it, and the '
    + `server answered ${r.status} — nothing. The flush that exists to hand over exactly this `
    + 'ran BEFORE the app was registered as present, decided the app was absent, and stopped at '
    + 'the first item. The gap is the only time there is anything in the queue, so the one '
    + 'moment the flush exists for was the one moment it did nothing.');

  assert.strictEqual(r.body.type, 'push',
    `the work handed over should be something to file, and it was "${r.body.type}"`);
  assert.strictEqual(r.body.kind, 'crm', 'the order should arrive as a record to file');
  assert.match(String(r.body.payload && r.body.payload.summary), /Margherita/,
    'the order that arrived is not the order that was taken');
});

/* =====================================================================
   2. AND IT IS NOT FORGOTTEN UNTIL THE APP HAS ACTUALLY TAKEN IT
===================================================================== */
test('AND IT STAYS IN THE QUEUE UNTIL THE APP SAYS IT HAS FILED IT', async () => {
  const b = await business('ack');
  queueAnOrder(b.agentId, 'two Diavola, delivery');

  const r = await request(`/api/runtime/${b.agentId}/pull`, { runtimeKey: b.runtimeKey });
  assert.strictEqual(r.status, 200, 'the queued order was not handed over at all');

  /* Before the app acknowledges, the order must still be on the books:
     a computer that drops off mid-handover has to get it again rather
     than lose it. */
  assert.strictEqual(queueLength(b.agentId), 1,
    'the order was struck off the queue before the app confirmed it had filed it. A computer '
    + 'that drops off at this moment loses the order entirely, and nobody finds out.');

  const ack = await request(`/api/runtime/${b.agentId}/reply`, {
    method: 'POST', runtimeKey: b.runtimeKey,
    body: { id: r.body.id, ok: true },
  });
  assert.ok([200, 204].includes(ack.status), `acknowledging failed: ${ack.text.slice(0, 200)}`);

  await sleep(400);
  assert.strictEqual(queueLength(b.agentId), 0,
    'the app confirmed it filed the order and the queue still holds it, so it will be filed '
    + 'again on the next pull and the owner will see the same order twice');
});

/* =====================================================================
   3. AN APP THAT CANNOT HOLD A LONG REQUEST OPEN IS STILL TOLD
   ---------------------------------------------------------------------
   The app collects by parking a request for twenty-five seconds. Plenty
   of office networks cut an idle connection well before that, and such
   an app heartbeats perfectly — so the owner sees it running, and we
   know it is there — while its collection never completes.

   The heartbeat is the one thing that definitely gets through. So it
   now carries the count of what is waiting, and an app that is told
   there is work goes and gets it rather than waiting on a request its
   network will not allow.
===================================================================== */
test('THE HEARTBEAT TELLS AN APP THAT WORK IS WAITING FOR IT', async () => {
  const b = await business('beat');

  const quiet = await request(`/api/runtime/${b.agentId}/heartbeat`, {
    method: 'POST', runtimeKey: b.runtimeKey, body: { running: true },
  });
  assert.strictEqual(quiet.status, 200, 'the heartbeat was refused');
  assert.strictEqual(quiet.body.pendingWork, 0,
    'the heartbeat should say how much work is waiting, and with nothing waiting it should say '
    + `zero rather than ${JSON.stringify(quiet.body.pendingWork)}`);

  queueAnOrder(b.agentId, 'one Quattro Formaggi');

  const busy = await request(`/api/runtime/${b.agentId}/heartbeat`, {
    method: 'POST', runtimeKey: b.runtimeKey, body: { running: true },
  });
  assert.strictEqual(busy.body.pendingWork, 1,
    'An order is waiting in the queue and the heartbeat did not say so. The heartbeat is the '
    + 'one request that definitely gets through on a network that will not hold a long one '
    + 'open, so it is the only chance such an app has of learning there is work for it. It '
    + `said: ${JSON.stringify(busy.body.pendingWork)}`);
});

/* =====================================================================
   4. AND THE OWNER IS TOLD WHICH OF THE TWO THINGS IS WRONG
   ---------------------------------------------------------------------
   "Your AI employee is not connected" covers two completely different
   situations with one sentence, and they need different actions:

     - the app is not running at all          -> press Start
     - the app is running and reaching us,
       but its collection never completes     -> the network is cutting
                                                 it, and no amount of
                                                 pressing Start helps

   An owner given the first message for the second problem restarts a
   working employee over and over, which is exactly what happened.
===================================================================== */
test('THE WEBSITE SAYS WHICH OF THE TWO PROBLEMS IT IS, BECAUSE THEY NEED DIFFERENT ACTIONS', async () => {
  const b = await business('diag');

  /* The app is running and reaching us — the heartbeat lands — but it
     has never completed a collection. */
  await request(`/api/runtime/${b.agentId}/heartbeat`, {
    method: 'POST', runtimeKey: b.runtimeKey, body: { running: true },
  });

  const page = await request(`/api/agents/${b.agentId}/connections`, { token: b.token });
  assert.strictEqual(page.status, 200, 'the channels page will not load');
  const ai = page.body.aiEmployee || {};

  assert.strictEqual(ai.online, true,
    'an app that is heartbeating as started is up, whatever its collection is doing');

  assert.ok(ai.collecting === false,
    'the page does not report whether the app has ever actually collected work. An employee '
    + 'that is running but can never be handed anything looks identical to a healthy one, and '
    + 'the orders quietly pile up in a queue nobody can see.');

  assert.ok(/collect|receiv|network|firewall/i.test(ai.collectingNote || ''),
    'there is no explanation of what to do about an app that is reaching us but never '
    + `collecting; it said: "${ai.collectingNote || ''}"`);

  /* And once it has collected, that note goes away. A warning that
     never clears is furniture. */
  await request(`/api/runtime/${b.agentId}/pull`, { runtimeKey: b.runtimeKey });
  const after = await request(`/api/agents/${b.agentId}/connections`, { token: b.token });
  const ai2 = after.body.aiEmployee || {};
  assert.strictEqual(ai2.collecting, true,
    'the app has now completed a collection and the page still says it never has');
});

/* =====================================================================
   5. AND AN APP THAT CANNOT HOLD A LINE OPEN CAN STILL COLLECT
   ---------------------------------------------------------------------
   The whole point of telling the app there is work is that it can then
   go and get it. Asking with ?nowait=1 returns whatever is ready
   straight away, so a network that refuses to hold a request open for
   twenty-five seconds is no longer a network where orders vanish.
===================================================================== */
test('WORK CAN BE COLLECTED WITHOUT HOLDING A REQUEST OPEN AT ALL', async () => {
  const b = await business('nowait');
  queueAnOrder(b.agentId, 'one Diavola, no olives');

  const started = Date.now();
  const r = await request(`/api/runtime/${b.agentId}/pull?nowait=1`, { runtimeKey: b.runtimeKey });
  const took = Date.now() - started;

  assert.strictEqual(r.status, 200,
    'a no-wait collection did not hand over the order that was waiting for it');
  assert.match(String(r.body.payload && r.body.payload.summary), /Diavola/,
    'the wrong record came back');
  assert.ok(took < 1200,
    `a no-wait collection took ${took}ms. It must return immediately — the entire reason it `
    + 'exists is that this app\'s network will not hold a request open.');

  /* And with nothing waiting it says so immediately rather than
     parking, or it would be the long poll under another name. */
  const ack = await request(`/api/runtime/${b.agentId}/reply`, {
    method: 'POST', runtimeKey: b.runtimeKey, body: { id: r.body.id, ok: true },
  });
  assert.ok([200, 204].includes(ack.status), 'acknowledging the record failed');

  const t2 = Date.now();
  const empty = await request(`/api/runtime/${b.agentId}/pull?nowait=1`, { runtimeKey: b.runtimeKey });
  assert.strictEqual(empty.status, 204, 'with nothing waiting it should answer "nothing", at once');
  assert.ok(Date.now() - t2 < 1200,
    'an empty no-wait collection parked anyway, which is the long poll wearing a disguise');
});
