/* =====================================================================
   dashboard-and-stats.test.js — the figures, the bell, and the graph
   ---------------------------------------------------------------------
   Five things the owner reported, each with the same shape of cause:
   something was being counted in memory, or not counted at all.

     "the layout of the AI usage card, voice minutes etc is not
      professional"          → and underneath it, /plans/mine returned
                               HTTP 500 for every business inside its
                               free trial, so the cards never loaded at
                               all for a new customer.

     "there is no notifications alarm-type icon"   → nothing existed.

     "there is no AI activity graph shown anywhere" → nothing existed.

     "in the app the stats are wrong, they are not updated in real
      time, like tokens in and tokens out"  → they were held in a plain
                               object created at startup and thrown
                               away on every restart.

     "the daily report it plays is wrong"  → built from an in-memory
                               list that emptied on restart, and which
                               never contained phone calls at all.

     "when asked how many calls it says first 'I don't know' then tells
      'I handled N calls'... it should have a record of previous
      conversations"          → every question was sent with no history
                               whatsoever.
===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { spawn } = require('child_process');

/* THE FIXTURE BUSINESS PAYS US.
   Every test in this file assumed that without saying so: a new
   account used to have a free trial, so a business created seconds ago
   was covered. There is no trial, so the fixture states it. The plan
   is written into the server's own database file — the pattern this
   suite already uses to age accounts and suspend agents. */
const { payInDatabaseFile } = require('./helpers/paying-business');


const PORT = 4889;
const DB_FILE = path.join(os.tmpdir(), `dash-stats-${process.pid}.json`);

/* =====================================================================
   THIS TEST PROCESS MUST NEVER WRITE A DATABASE INTO THE PROJECT
   ---------------------------------------------------------------------
   Two tests below require ../db IN THIS PROCESS to exercise the store
   directly. With no DB_FILE set, that module defaults to
   backend/data/db.json — a real database file, left in the working
   tree, which the packaging guard then correctly refuses to ship.

   The first version of this file did exactly that: it restored
   process.env.DB_FILE to its own previous value, which in this process
   is UNDEFINED, so every later require fell back to the project path.
   Pointed at a temporary file for the whole file instead. */
const OWN_DB = path.join(os.tmpdir(), `dash-stats-own-${process.pid}.json`);
process.env.DB_FILE = OWN_DB;
const ADMIN_KEY = 'k'.repeat(40);

let child, token, userId, agentId, runtimeKey;
const sleep = ms => new Promise(r => setTimeout(r, ms));

function api(pathname, { method = 'GET', body, headers = {}, auth = true } = {}) {
  return new Promise((resolve) => {
    let data = null;
    const h = { ...headers, ...(auth && token ? { Authorization: 'Bearer ' + token } : {}) };
    if (body !== undefined) {
      data = JSON.stringify(body);
      h['Content-Type'] = 'application/json';
      h['Content-Length'] = Buffer.byteLength(data);
    }
    const r = http.request({ host: '127.0.0.1', port: PORT, path: pathname, method, headers: h }, (res) => {
      let b = ''; res.on('data', d => b += d);
      res.on('end', () => { let p; try { p = JSON.parse(b); } catch { p = b; } resolve({ status: res.statusCode, body: p }); });
    });
    r.on('error', e => resolve({ status: 0, body: { error: e.message } }));
    if (data) r.write(data);
    r.end();
  });
}

before(async () => {
  child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT), DB_FILE, NODE_ENV: 'production',
      JWT_SECRET: 'dashstatssecret_'.repeat(3),
      PUBLIC_BACKEND_URL: `http://127.0.0.1:${PORT}`,
      ADMIN_KEY,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.resume(); child.stderr.resume();
  for (let i = 0; i < 80; i++) {
    const h = await api('/health', { auth: false });
    if (h.status === 200) break;
    await sleep(250);
  }

  const su = await api('/api/auth/signup', {
    method: 'POST', auth: false,
    body: { name: 'Joe', company: 'Joe Pizza', email: `joe_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x' },
  });
  payInDatabaseFile(DB_FILE, su.body.user.id);
  token = su.body.token;
  userId = su.body.user.id;
  const ag = await api('/api/agents', { method: 'POST', body: { name: 'Helper', role: 'support' } });
  agentId = (ag.body.agent || {}).id;
  runtimeKey = (ag.body.agent || {}).runtimeKey;
});

after(() => {
  if (child) child.kill('SIGKILL');
  try { fs.unlinkSync(DB_FILE); } catch { /* gone */ }
  try { fs.unlinkSync(OWN_DB); } catch { /* gone */ }
});

/* =====================================================================
   1. THE USAGE CARDS COULD NOT LOAD FOR A NEW CUSTOMER
===================================================================== */
test('A BUSINESS WITH NO PLAN CAN STILL LOAD ITS USAGE CARDS', async () => {
  /* THE BUG THIS GUARDS HAS OUTLIVED THE TRIAL IT WAS FOUND IN.

     The route read rec.since, rec.renewedAt and planExpiresAt(rec)
     without guarding any of them, so an account with no plan RECORD
     got HTTP 500 from the one route the dashboard draws its usage
     cards from — and saw "Could not load right now" where the figures
     should be. Every other test here created a plan first, which is
     why it was never caught.

     The trial was how an account used to reach that state while still
     being active. There is no trial now, and the state is simpler and
     more common than ever: a business that has not yet chosen a plan,
     which is every business on its first visit. The dashboard they see
     before they pay is the one that decides whether they do.

     So the test is now about an unpaid account rather than a trial
     one, and asserts the same thing: 200, not 500. */
  const fresh = await api('/api/auth/signup', {
    method: 'POST', auth: false,
    body: {
      name: 'Unpaid', company: 'Unpaid Co',
      email: `unpaid_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x',
    },
  });
  assert.strictEqual(fresh.status, 201, JSON.stringify(fresh.body).slice(0, 200));

  /* This file's api() uses one shared token, so the new account's is
     passed explicitly rather than swapping the module-level one. */
  const r = await api('/api/plans/mine', {
    auth: false, headers: { Authorization: 'Bearer ' + fresh.body.token },
  });

  assert.strictEqual(r.status, 200,
    `an account with no plan got HTTP ${r.status} from the route the dashboard draws its `
    + `cards from: ${JSON.stringify(r.body).slice(0, 200)}`);
  assert.strictEqual(r.body.active, false,
    'and it must say plainly that nothing is active, rather than failing to answer');
});

/* =====================================================================
   2. THE BELL
===================================================================== */
test('the bell exists, starts empty, and says so', async () => {
  const r = await api('/api/dashboard/notifications');
  assert.strictEqual(r.status, 200, 'there must be somewhere to read notifications from');
  assert.ok(Array.isArray(r.body.notifications), 'a list, even when empty');
  assert.strictEqual(r.body.unread, 0, 'a new account has nothing unread');
});

test('the platform operator can send a business a message', async () => {
  const sent = await api('/api/admin/notify', {
    method: 'POST', auth: false,
    headers: { 'X-Admin-Key': ADMIN_KEY },
    body: { title: 'Planned maintenance', body: 'We will be upgrading on Sunday morning.', userId },
  });
  assert.strictEqual(sent.status, 200, `sending failed: ${JSON.stringify(sent.body)}`);
  assert.strictEqual(sent.body.sentTo, 1);

  const r = await api('/api/dashboard/notifications');
  assert.strictEqual(r.body.unread, 1, 'it must arrive unread, or the bell has nothing to show');
  const row = r.body.notifications[0];
  assert.strictEqual(row.title, 'Planned maintenance');
  assert.strictEqual(row.from, 'admin', 'the business should see that it came from us');
});

test('one business cannot read another\'s notifications', async () => {
  /* The bell is read with the owner's own session, like their agents.
     This is the test that keeps it that way. */
  const other = await api('/api/auth/signup', {
    method: 'POST', auth: false,
    body: { name: 'Ann', company: 'Ann Cafe', email: `ann_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x' },
  });
  payInDatabaseFile(DB_FILE, other.body.user.id);
  const theirToken = other.body.token;

  const r = await api('/api/dashboard/notifications', {
    auth: false, headers: { Authorization: 'Bearer ' + theirToken },
  });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.notifications.length, 0,
    'a second business can see the first one\'s notifications');
});

test('reading them clears the badge, and a repeat warning does not pile up', async () => {
  const read = await api('/api/dashboard/notifications/read', { method: 'POST', body: {} });
  assert.strictEqual(read.status, 200);
  assert.strictEqual(read.body.unread, 0, 'the badge must clear once they are read');

  /* `key` makes a notification idempotent. Without it, a dashboard
     polling every ten seconds would produce a column of identical
     bells — which is a bell nobody looks at.

     Exercised against the store directly, on its own database file: the
     server under test runs in another process, so writing through a
     second copy of the module would be writing somewhere else. */
  const own = path.join(os.tmpdir(), `ntf-idem-${process.pid}.json`);
  process.env.DB_FILE = own;
  delete require.cache[require.resolve('../db')];
  const store = require('../db');
  try {
    const u = await store.createUser({ name: 'K', company: 'K', email: `k_${Date.now()}@x.com`, passwordHash: 'h' });
    await store.addNotification(u.id, { key: 'minutes_90', title: '90% of your call minutes are used' });
    await store.addNotification(u.id, { key: 'minutes_90', title: '92% of your call minutes are used' });

    const rows = store.listNotifications(u.id);
    const matching = rows.filter(x => x.key === 'minutes_90');
    assert.strictEqual(matching.length, 1,
      `the same warning was stored ${matching.length} times — a bell that repeats itself is a `
      + 'bell nobody reads');
    assert.match(matching[0].title, /92%/, 'and the surviving one must carry the latest figure');
  } finally {
    /* Back to this file's own temporary database — never unset, which
       would send the next require into the project folder. */
    process.env.DB_FILE = OWN_DB;
    delete require.cache[require.resolve('../db')];
    try { fs.unlinkSync(own); } catch { /* gone */ }
  }
});

/* =====================================================================
   3. THE ACTIVITY GRAPH
===================================================================== */
test('THE ACTIVITY GRAPH IS REAL, DAY BY DAY, WITH ZEROS WHERE NOTHING HAPPENED', async () => {
  for (let i = 0; i < 6; i++) {
    await api(`/api/runtime/${agentId}/stats`, {
      method: 'POST', auth: false,
      headers: { 'X-Runtime-Key': runtimeKey },
      body: { responseMs: 300 + i * 20, captured: i % 2 === 0 },
    });
  }

  const r = await api('/api/dashboard/activity?days=14');
  assert.strictEqual(r.status, 200, JSON.stringify(r.body).slice(0, 200));
  assert.strictEqual(r.body.rows.length, 14,
    'every day in the window needs a row — a gap in a graph reads as missing data, and zero is '
    + 'a fact');

  const today = r.body.rows[r.body.rows.length - 1];
  assert.strictEqual(today.messages, 6, `today should show the 6 messages just handled, got ${today.messages}`);
  assert.ok(today.avgResponseMs > 0, 'and the reply time for the day');

  const earlier = r.body.rows[0];
  assert.strictEqual(earlier.messages, 0, 'a day with no work is a zero, not a missing row');
  assert.strictEqual(earlier.avgResponseMs, null,
    'and has no average, rather than a misleading zero');

  assert.strictEqual(r.body.summary.messages, 6);
  assert.ok(r.body.hasAgents, 'the page needs to tell "no employees" apart from "no work"');
});

test('the graph compares against the period before, because the point is improving', () => {
  /* "its goal is to improve every second, every response, every
     functionality" — a number on its own says how busy you were; next
     to last week's it says whether you are getting better. */
  const activity = require('../activity');
  const rows = activity.dailyActivity({
    days: 4,
    agents: [{
      stats: {
        daily: Object.fromEntries(activity.recentDayKeys(4).map((k, i) => [k, {
          messages: [10, 10, 20, 20][i],
          responseMs: [10 * 1000, 10 * 1000, 20 * 500, 20 * 500][i],
        }])),
      },
    }],
  });
  const sum = activity.summarise(rows);

  assert.strictEqual(sum.messages, 60);
  assert.strictEqual(sum.trend.messages, 100, 'twenty a day after ten a day is +100%');
  /* Reply time halved, which is an IMPROVEMENT, so the figure must be
     positive — up always means better everywhere this is shown. */
  assert.strictEqual(sum.trend.speed, 50,
    'a reply time that halved must read as +50% better, not -50%');
});

test('a brand-new business gets an empty graph rather than an error', async () => {
  const other = await api('/api/auth/signup', {
    method: 'POST', auth: false,
    body: { name: 'Sam', company: 'Sam Ltd', email: `sam_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x' },
  });
  payInDatabaseFile(DB_FILE, other.body.user.id);
  const r = await api('/api/dashboard/activity', {
    auth: false, headers: { Authorization: 'Bearer ' + other.body.token },
  });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.hasAgents, false, 'it must be able to say "create one first"');
  assert.strictEqual(r.body.summary.messages, 0);
});

/* =====================================================================
   6. THE ADMIN PANEL'S TWO NAMES FOR ONE KEY
===================================================================== */
test('SUPPORT TICKETS OPEN WITH THE KEY THE PANEL ALREADY USES', async () => {
  /* THE OWNER'S REPORT: "in the admin panel of the website, when I click
     on support tickets it says set admin token in the backend .env."

     They had set a key. There were two names for it: every other part
     of the panel authenticates with ADMIN_KEY, and this one route
     demanded a separate ADMIN_TOKEN — so an owner who had set the panel
     up correctly, and was logged into it, hit a dead end telling them
     to configure something they had never heard of. */
  await api('/api/support/ticket', {
    method: 'POST', auth: false,
    body: { name: 'A Customer', email: 'customer@example.com', subject: 'Help', message: 'My bubble is missing.' },
  });

  const r = await api('/api/support/tickets', {
    auth: false, headers: { 'X-Admin-Key': ADMIN_KEY },
  });
  assert.strictEqual(r.status, 200,
    `the panel's own key was refused by the tickets route: ${JSON.stringify(r.body)}`);
  assert.ok(Array.isArray(r.body.tickets), 'and it must return the tickets');
  assert.ok(r.body.tickets.length >= 1, 'including the one just filed');
});

test('the tickets route still refuses a wrong key, and says which setting is missing', async () => {
  const wrong = await api('/api/support/tickets', {
    auth: false, headers: { 'X-Admin-Key': 'x'.repeat(40) },
  });
  assert.strictEqual(wrong.status, 401, 'a wrong key must not read anybody\'s support messages');

  const none = await api('/api/support/tickets', { auth: false });
  assert.strictEqual(none.status, 401, 'and no key at all is not a way in either');
});

test('ANYONE CAN FILE A TICKET, which is the whole point of a support form', async () => {
  const r = await api('/api/support/ticket', {
    method: 'POST', auth: false,
    body: { name: 'Stranger', email: 'stranger@example.com', subject: 'Question', message: 'Do you do refunds?' },
  });
  assert.strictEqual(r.status, 201, 'filing must not require an account');
});

/* =====================================================================
   7. THE CHANNEL VAULT KEY, WHICH THE PANEL ADVISES ADDING
===================================================================== */
test('ADDING A DEDICATED CHANNEL KEY DOES NOT ORPHAN CONNECTED CHANNELS', async () => {
  /* The admin panel advises setting a separate CHANNEL_SECRET_KEY so
     that rotating the login secret does not force every business to
     reconnect. Good advice with a trap in it: the encryption key is
     derived from the first of CHANNEL_SECRET_KEY, WHATSAPP_TOKEN_KEY,
     JWT_SECRET that is set — so following the advice used to change the
     key out from under everything already encrypted, and every stored
     token became unreadable in the same instant. Silently, because an
     unreadable blob returns {} rather than throwing.

     Doing the recommended thing would have broken the product. */
  const own = path.join(os.tmpdir(), `vault-mig-${process.pid}.json`);
  const saved = { ch: process.env.CHANNEL_SECRET_KEY, jwt: process.env.JWT_SECRET };
  process.env.DB_FILE = own;
  process.env.JWT_SECRET = 'j'.repeat(40);
  delete process.env.CHANNEL_SECRET_KEY;
  delete require.cache[require.resolve('../db')];
  let store = require('../db');

  try {
    const u = await store.createUser({ name: 'V', company: 'V', email: `v_${Date.now()}@x.com`, passwordHash: 'h' });
    const a = await store.createAgent(u.id, { name: 'V', role: 'support' });
    await store.saveChannelBinding(a.id, u.id, 'whatsapp', {
      secrets: { accessToken: 'EAAtoken_secret' }, details: {},
    });
    assert.strictEqual(
      store.decryptChannelSecrets(store.getChannelBindingPublic(a.id, 'whatsapp')).accessToken,
      'EAAtoken_secret', 'the token must be readable before the migration');

    /* The owner follows the panel's advice and redeploys. */
    process.env.CHANNEL_SECRET_KEY = 'c'.repeat(40);
    delete require.cache[require.resolve('../db')];
    store = require('../db');

    assert.strictEqual(
      store.decryptChannelSecrets(store.getChannelBindingPublic(a.id, 'whatsapp')).accessToken,
      'EAAtoken_secret',
      'adding CHANNEL_SECRET_KEY made every already-connected channel unreadable — doing the '
      + 'thing the admin panel recommends would have silently broken every customer');
  } finally {
    process.env.DB_FILE = OWN_DB;
    if (saved.ch === undefined) delete process.env.CHANNEL_SECRET_KEY; else process.env.CHANNEL_SECRET_KEY = saved.ch;
    if (saved.jwt === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = saved.jwt;
    delete require.cache[require.resolve('../db')];
    try { fs.unlinkSync(own); } catch { /* gone */ }
  }
});

test('the advice itself says exactly what to do', () => {
  const saved = { ch: process.env.CHANNEL_SECRET_KEY, jwt: process.env.JWT_SECRET };
  process.env.JWT_SECRET = 'j'.repeat(40);
  delete process.env.CHANNEL_SECRET_KEY;
  delete require.cache[require.resolve('../db')];
  const store = require('../db');
  try {
    const v = store.vaultStatus();
    assert.strictEqual(v.ok, true, 'a JWT-only deployment still works');
    assert.strictEqual(v.dedicated, false, 'but it is not using a dedicated key');
    assert.match(v.fix || '', /openssl rand -hex 32/,
      'the advice must carry the command, not just the reason');
    assert.match(v.fix || '', /keep working/i,
      'and must say that existing channels survive, or nobody will dare do it');
  } finally {
    if (saved.ch === undefined) delete process.env.CHANNEL_SECRET_KEY; else process.env.CHANNEL_SECRET_KEY = saved.ch;
    if (saved.jwt === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = saved.jwt;
    delete require.cache[require.resolve('../db')];
  }
});
