/* =====================================================================
   started-employee-reads-as-connected.test.js
   ---------------------------------------------------------------------
   "IN THE APP I STARTED THE EMPLOYEE BUT IT IS NOT CONNECTED TO
    WEBSITE LIKE ON WEBSITE IT SAYS YOUR AI EMPLOYEE IS NOT CONNECTED
    MAKE IT CORRECT"

   The owner presses Start. The app says the employee is running. The
   website says, in red, "Your AI employee is not connected — nobody is
   being answered."

   One of the two is lying, and the owner cannot tell which. The honest
   worry is the worse one: that customers are being ignored. So they
   press Start again, remove the employee, add it back, re-download the
   settings file — all of it useless, because the employee was running
   the whole time.

   THE TWO STORES, AGAIN

   Whether the employee is up is written down twice:

     - a HEARTBEAT, posted by the app every twenty seconds, which lands
       in the database as lastHeartbeatAt plus a running flag; and
     - a LIVE LINK, the long-held request the app parks on the platform
       to collect work, which exists only in the memory of the server
       process holding it.

   The admin panel reads the first. The page the customer actually
   looks at reads only the second. So anything that drops the held
   request without stopping the app — the server restarting, a deploy,
   a proxy that will not hold a request open that long, a second web
   instance answering the browser while the first holds the poll — puts
   the two stores into disagreement, and the owner is shown the
   frightening half.

   This file drives the real platform with a stand-in for the app that
   does exactly what the real one does, and then reads what the website
   is told.
   ===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const os = require('os');
const fs = require('fs');
const net = require('net');
const { spawn } = require('child_process');

/* A port chosen fresh. A number written down collides with the rest of
   the suite and with a second copy of it, and the failures that causes
   look like product faults. */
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

let PORT = 0;
let BASE = '';
let child = null;
const DB_FILE = path.join(os.tmpdir(), `started-connected-${process.pid}.json`);

const ADMIN_KEY = 'started-connected-admin-key-long-enough';

function request(pathname, { method = 'GET', token, runtimeKey, adminKey, body, timeout = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const headers = {
      'Content-Type': 'application/json',
      Host: 'www.example.com',
      'X-Forwarded-Host': 'www.example.com',
      'X-Forwarded-Proto': 'https',
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (runtimeKey) headers['x-runtime-key'] = runtimeKey;
    if (adminKey) headers['X-Admin-Key'] = adminKey;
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
    req.setTimeout(timeout, () => { req.destroy(new Error('request timed out')); });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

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
      JWT_SECRET: 'started-connected-secret-0123456789',
      ENCRYPTION_KEY: '0123456789abcdef'.repeat(4),
      ADMIN_KEY,
      CHANNEL_SECRET_KEY: 'ccvault_' + 'v'.repeat(40),
      PUBLIC_BACKEND_URL: BASE,
    },
    stdio: 'ignore',
  });

  for (let i = 0; i < 80; i += 1) {
    await sleep(250);
    if (child.exitCode !== null) throw new Error('the server under test exited while starting');
    try {
      const r = await request('/health');
      if (r.status === 200) return;
    } catch { /* not yet */ }
  }
  throw new Error('the server under test did not start');
});

after(() => {
  if (child) child.kill('SIGKILL');
  try { fs.unlinkSync(DB_FILE); } catch { /* gone */ }
});

/** A business with one AI employee, exactly as signing up leaves it. */
async function business(tag) {
  const su = await request('/api/auth/signup', {
    method: 'POST',
    body: {
      name: tag, company: `${tag} Co`,
      email: `${tag}_${Date.now()}@example.com`,
      password: 'Str0ngPassw0rd!x',
    },
  });
  assert.strictEqual(su.status, 201, JSON.stringify(su.body));
  const ag = await request('/api/agents', {
    method: 'POST', token: su.body.token,
    body: { name: `${tag} agent`, role: 'orders', tone: 'friendly', instructions: 'Take orders.' },
  });
  const agent = ag.body.agent || ag.body;
  return { token: su.body.token, agentId: agent.id, runtimeKey: agent.runtimeKey };
}

/** What the website is told, which is the only thing the owner sees. */
async function whatTheWebsiteSays(b) {
  const r = await request(`/api/agents/${b.agentId}/connections`, { token: b.token });
  assert.strictEqual(r.status, 200, `the page could not load the connections: ${r.text.slice(0, 200)}`);
  return r.body.aiEmployee || {};
}

/* The app's heartbeat, as main.js sends it: every twenty seconds, with
   whether the employee is running. */
async function heartbeat(b, running = true) {
  const r = await request(`/api/runtime/${b.agentId}/heartbeat`, {
    method: 'POST', runtimeKey: b.runtimeKey, body: { running },
  });
  assert.strictEqual(r.status, 200, `the heartbeat was refused: ${r.text.slice(0, 200)}`);
  return r.body;
}

/* =====================================================================
   1. THE HEARTBEAT ALONE IS ENOUGH TO STOP THE RED BANNER
   ---------------------------------------------------------------------
   This is the reported fault. The app is started and heartbeating; the
   held request is not up, which is the normal state for a few seconds
   after any deploy and the permanent state behind a proxy that will
   not hold one. Nothing about that means the employee is not running,
   and the page must not say it is.
===================================================================== */
test('AN EMPLOYEE THAT IS HEARTBEATING AS STARTED IS NOT CALLED "NOT CONNECTED"', async () => {
  const b = await business('beat');

  /* Before Start: there is genuinely nothing there, and saying so is
     correct. This is asserted first so the test cannot pass by always
     reporting "connected". */
  const before = await whatTheWebsiteSays(b);
  assert.strictEqual(before.online, false,
    'an employee that has never been started must not be reported as connected');

  /* The owner presses Start. The app heartbeats. */
  await heartbeat(b, true);

  const after = await whatTheWebsiteSays(b);
  assert.strictEqual(after.online, true,
    'The owner pressed Start, the app is telling the platform every twenty seconds that the '
    + 'employee is running, and the website still shows "Your AI employee is not connected — '
    + 'nobody is being answered." Whether the employee is up is written down twice: a '
    + 'heartbeat in the database, and a held request in one server process\'s memory. The '
    + 'admin panel reads the first; this page read only the second. Anything that drops the '
    + 'held request without stopping the app puts the two into disagreement, and the owner is '
    + 'shown the frightening half.');
});

/* =====================================================================
   2. AND STOPPING IT REALLY DOES SHOW AS STOPPED
   ---------------------------------------------------------------------
   The fix must not be "always say connected". That would be worse than
   the fault: the one thing this banner exists to say is that customers
   are being missed, and a banner that can never say it is furniture.
===================================================================== */
test('AND AN EMPLOYEE THE APP REPORTS AS STOPPED IS STILL SHOWN AS NOT CONNECTED', async () => {
  const b = await business('stopped');

  await heartbeat(b, true);
  assert.strictEqual((await whatTheWebsiteSays(b)).online, true, 'started should read as connected');

  /* The owner presses Stop. The app keeps heartbeating — it is still
     open — but says the employee is not running. */
  await heartbeat(b, false);

  const now = await whatTheWebsiteSays(b);
  assert.strictEqual(now.online, false,
    'The app says this employee is NOT running, and the page still called it connected. A '
    + 'banner that cannot say "nobody is being answered" is furniture.');
  assert.ok(/not connected/i.test(now.reason || ''),
    `the page should say plainly what is wrong; it said "${now.reason}"`);
  assert.ok(/press Start/i.test(now.fix || ''),
    `the page should say what to do about it; it said "${now.fix}"`);
});

/* =====================================================================
   3. AND AN APP THAT HAS GONE AWAY STOPS COUNTING
   ---------------------------------------------------------------------
   A heartbeat is evidence that expires. The computer gets shut, the
   app is closed, the broadband drops — nothing arrives to say so, and
   the last heartbeat just stops. If a stale one kept the banner green
   the owner would never learn that their shop went quiet, which is the
   exact failure this banner was added to catch.
===================================================================== */
test('AND AN APP THAT STOPPED HEARTBEATING IS REPORTED AS GONE, NOT AS STILL RUNNING', async () => {
  const b = await business('stale');
  await heartbeat(b, true);
  assert.strictEqual((await whatTheWebsiteSays(b)).online, true, 'started should read as connected');

  /* Reach into the database and age the heartbeat, because waiting out
     the real window would put minutes into every run of this suite.
     The record is written exactly as the platform writes it. */
  const raw = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  const agent = raw.agents.find(a => a.id === b.agentId);
  assert.ok(agent, 'the agent should be in the database');
  assert.ok(agent.lastHeartbeatAt, 'the heartbeat should have been recorded against the agent');
  agent.lastHeartbeatAt = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  fs.writeFileSync(DB_FILE, JSON.stringify(raw, null, 2));

  const now = await whatTheWebsiteSays(b);
  assert.strictEqual(now.online, false,
    'This app last said anything ten minutes ago. Its computer may be shut, the app may be '
    + 'closed, the broadband may be down — and none of those send a message to say so. A '
    + 'heartbeat is evidence that expires, so a stale one must not keep the banner green: '
    + 'that is the exact failure this banner exists to catch.');
});

/* =====================================================================
   4. AND THE TWO STORES AGREE WITH EACH OTHER
   ---------------------------------------------------------------------
   The admin panel and the owner's own page answer the same question
   from different places. When they disagree, one of them is wrong and
   support cannot tell which. So they are compared directly.
===================================================================== */
test('AND THE ADMIN PANEL AND THE OWNER\'S OWN PAGE AGREE ABOUT THE SAME EMPLOYEE', async () => {
  const b = await business('agree');
  await heartbeat(b, true);

  /* BOTH SCREENS, ACTUALLY ASKED.

     The first version of this test worked the admin figure out for
     itself — a heartbeat inside a minute — and compared the page
     against that. Which meant it was comparing the page against a
     THIRD copy of the rule, written in the test. Putting the admin
     panel's own duplicate back survived it untouched. So the panel is
     asked through its real route, with its real key, like a person
     opening it. */
  const owner = await whatTheWebsiteSays(b);

  const panel = await request('/api/admin/overview', { adminKey: ADMIN_KEY });
  assert.strictEqual(panel.status, 200,
    `the admin panel would not answer: ${panel.status} ${panel.text.slice(0, 200)}`);

  const agents = (panel.body && (panel.body.agents || (panel.body.snapshot || {}).agents)) || [];
  const row = agents.find(a => a.id === b.agentId);
  assert.ok(row, 'the admin panel did not list this employee at all, so nothing can be compared');

  assert.strictEqual(owner.online, row.online,
    `The owner's page says ${owner.online} and the admin panel says ${row.online} about the `
    + 'same employee at the same moment. Both answer "is it up?", and when they disagree '
    + 'nobody — least of all support, reading one of them over the phone — can tell which is '
    + 'right. They now ask one function instead of each keeping their own copy of the rule.');

  /* And the same must hold for a stopped one, or the two could agree
     only in the easy direction. */
  await heartbeat(b, false);
  const ownerAfter = await whatTheWebsiteSays(b);
  const panelAfter = await request('/api/admin/overview', { adminKey: ADMIN_KEY });
  const agentsAfter = (panelAfter.body && (panelAfter.body.agents || (panelAfter.body.snapshot || {}).agents)) || [];
  const rowAfter = agentsAfter.find(a => a.id === b.agentId);
  assert.ok(rowAfter, 'the admin panel stopped listing this employee once it was stopped');
  assert.strictEqual(ownerAfter.online, rowAfter.online,
    `with the employee stopped, the owner's page says ${ownerAfter.online} and the admin panel `
    + `says ${rowAfter.online}`);
  assert.strictEqual(ownerAfter.online, false, 'a stopped employee is not up on either screen');
});
