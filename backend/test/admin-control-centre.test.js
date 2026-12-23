/* =====================================================================
   admin-control-centre.test.js
   ---------------------------------------------------------------------
   "THE ADMIN PANEL ... MUST BE A PROFESSIONAL CONTROL CENTER HUB OF
    THIS BUSINESS: ADMIN CAN ACCESS AND SEE THE LISTED BUSINESS, THEIR
    AGENTS, THEIR BILLING, THEIR AI USAGE COST IN REAL TIME AND VOICE
    MINS USAGE IN REAL TIME. ALSO ADMIN CAN FREEZE AND UNFREEZE ANY
    AGENT AT ANY TIME IN REAL."

   THE THING THAT WAS ACTUALLY BROKEN

   Freezing an agent wrote a flag and asked the desktop app to stop
   itself the next time it polled. The function that answers "is this
   agent allowed to run" — isAgentApproved — was written, exported, and
   then called from nowhere at all. So between pressing Freeze and the
   app noticing, a frozen agent kept answering customers; and an app
   that never polled kept answering indefinitely. The button existed in
   the API, appeared on no screen, and enforced nothing.

   A freeze now holds at the server, on every way in — a channel
   message, a phone call, the website widget — so it takes effect on
   the next customer whatever the app is doing. That is what these
   tests are for: not that the flag was written, but that the agent
   stops.

   The rest covers the figures the panel reads. Two of those were wrong
   when first wired up, both by reading a field name that did not
   exist, and both silent: a call that succeeded and showed blanks. So
   the response keys are asserted by name here.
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


const PORT = 4997;
const ADMIN_KEY = 'admin-key-at-least-24-characters-long';
const DB_FILE = path.join(os.tmpdir(), `admincc-${process.pid}.json`);

/* THIS PROCESS MUST READ THE SAME DATABASE AS THE SERVER.
   One test calls forwardToAgent directly, which loads db in THIS
   process. Without this it opened a different, empty database, found no
   agent, skipped the frozen check and reported "agent offline" — a
   harness artefact that reads exactly like the product failing to
   enforce a freeze. Set before anything requires db. */
process.env.DB_FILE = DB_FILE;
process.env.CHANNEL_SECRET_KEY = 'ccvault_' + 'v'.repeat(40);

let child;
const serverLog = [];

function request(pathname, { method = 'GET', token, admin, body, headers = {} } = {}) {
  return new Promise((resolve) => {
    let data = null;
    const h = {
      Host: 'www.example.com', 'X-Forwarded-Host': 'www.example.com', 'X-Forwarded-Proto': 'https',
      ...headers,
      ...(admin ? { 'X-Admin-Key': ADMIN_KEY } : {}),
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    };
    if (body !== undefined) { data = JSON.stringify(body); h['Content-Type'] = 'application/json'; h['Content-Length'] = Buffer.byteLength(data); }
    const rq = http.request({ host: '127.0.0.1', port: PORT, path: pathname, method, headers: h }, (res) => {
      let s = ''; res.on('data', d => s += d);
      res.on('end', () => { let j; try { j = JSON.parse(s); } catch { j = s; } resolve({ status: res.statusCode, body: j, text: s }); });
    });
    rq.on('error', e => resolve({ status: 0, body: { error: e.message }, text: '' }));
    if (data) rq.write(data); rq.end();
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

before(async () => {
  child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT), DB_FILE, NODE_ENV: 'production',
      JWT_SECRET: 'ccjwt_' + 'j'.repeat(40),
      CHANNEL_SECRET_KEY: 'ccvault_' + 'v'.repeat(40),
      ADMIN_KEY,
      MANAGED_AI_ENABLED: 'true', MANAGED_AI_KEY: 'sk-x',
      KEEP_AWAKE: 'false', FORCE_HTTPS: 'false',
      PUBLIC_BACKEND_URL: '', META_APP_ID: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', d => serverLog.push(String(d)));
  child.stderr.on('data', d => serverLog.push(String(d)));
  for (let i = 0; i < 120; i++) {
    const h = await request('/health');
    if (h.status === 200) break;
    await sleep(250);
  }
});
after(() => {
  if (child) child.kill('SIGKILL');
  try { fs.unlinkSync(DB_FILE); } catch { /* gone */ }
});

/* Two businesses, each with an AI employee and a website channel. */
let shops = null;
async function businesses() {
  if (shops) return shops;
  shops = [];
  for (const company of ["Maria's Pizza", 'Khan Motors']) {
    const su = await request('/api/auth/signup', {
      method: 'POST',
      body: { name: 'Owner', company, email: `cc_${Math.random().toString(36).slice(2)}@example.com`, password: 'Str0ngPassw0rd!x' },
    });
    payInDatabaseFile(DB_FILE, su.body.user.id);
    assert.strictEqual(su.status, 201, JSON.stringify(su.body));
    const ag = await request('/api/agents', {
      method: 'POST', token: su.body.token,
      body: { name: `${company} agent`, role: 'orders', tone: 'friendly', instructions: 'Take orders.' },
    });
    const agent = ag.body.agent || ag.body;
    await request('/api/managed-ai/enable', { method: 'POST', token: su.body.token, body: {} });
    await request(`/api/channels/website/connect/${agent.id}`, {
      method: 'POST', token: su.body.token, body: { secrets: { domain: 'shop.example' } },
    });
    shops.push({ company, token: su.body.token, agentId: agent.id });
  }
  return shops;
}

/* =====================================================================
   THE DOOR
===================================================================== */
test('the control centre is unreachable without the admin key', async () => {
  for (const p of ['/api/admin/businesses', '/api/admin/ai-usage', '/api/admin/overview']) {
    const r = await request(p);
    assert.ok(r.status === 401 || r.status === 403,
      `${p} answered ${r.status} with no key — this panel can freeze a business`);
  }
});

test('and a wrong key is refused', async () => {
  const r = await request('/api/admin/businesses', { headers: { 'X-Admin-Key': 'not-the-key-but-long-enough-xxxx' } });
  assert.ok(r.status === 401 || r.status === 403, `answered ${r.status}`);
});

/* =====================================================================
   WHAT THE PANEL READS — by the exact key names it reads them under
===================================================================== */
test('EVERY BUSINESS IS LISTED', async () => {
  await businesses();
  const r = await request('/api/admin/businesses', { admin: true });
  assert.strictEqual(r.status, 200);
  assert.ok(Array.isArray(r.body.businesses), 'the panel reads `businesses`');
  assert.ok(r.body.businesses.length >= 2, `both businesses must appear: ${r.body.businesses.length}`);
  for (const b of r.body.businesses) {
    assert.ok(b.id, 'each row needs an id to open it with');
  }
});

test('AI COST AND VOICE MINUTES ARE REPORTED PER BUSINESS', async () => {
  /* The panel first read this under `rows`. The endpoint answers under
     `businesses`. The call succeeded and every figure showed blank —
     a silent wrong-field mistake, so the key is asserted by name. */
  await businesses();
  const r = await request('/api/admin/ai-usage', { admin: true });
  assert.strictEqual(r.status, 200);

  const rows = r.body.businesses;
  assert.ok(Array.isArray(rows), 'the figures are under `businesses`, not `rows`');
  assert.ok(rows.length >= 2, `every business must be costed: ${rows.length}`);

  const row = rows[0];
  for (const field of ['businessId', 'business', 'plan', 'aiSpent', 'minutesUsed', 'conversations']) {
    assert.ok(field in row,
      `the panel shows ${field}; the endpoint must return it. Got: ${Object.keys(row).join(', ')}`);
  }
  assert.ok(typeof row.minutesUsed === 'number', 'voice minutes must be a number to total up');
  assert.match(String(row.aiSpent), /^\$/, 'AI spend is shown as money');

  /* Broken out per agent too, because a business total says the bill is
     high without saying which employee did it. */
  assert.ok(Array.isArray(row.agents), 'each business must break down by agent');
});

test('one business opens to its own AI employees, with the real verdict', async () => {
  const [shop] = await businesses();
  const list = await request('/api/admin/businesses', { admin: true });
  const mine = list.body.businesses.find(b => (b.company || b.name || '').includes('Maria'))
    || list.body.businesses[0];

  const r = await request(`/api/admin/businesses/${encodeURIComponent(mine.id)}`, { admin: true });
  assert.strictEqual(r.status, 200);
  assert.ok(Array.isArray(r.body.agents) && r.body.agents.length >= 1, 'its agents must be listed');

  const a = r.body.agents[0];
  /* These are the field names the panel reads. It first read
     `approval`, which does not exist on this view — so every agent
     looked un-frozen however often it had been frozen. */
  for (const field of ['id', 'name', 'role', 'suspendedByAdmin', 'licensed', 'running']) {
    assert.ok(field in a,
      `the panel shows ${field}; got: ${Object.keys(a).join(', ')}`);
  }
  assert.ok(r.body.billing, 'and its billing must be there, since the panel shows the plan');
  void shop;
});

/* =====================================================================
   FREEZING — the part that was decoration
===================================================================== */
test('FREEZING AN AGENT STOPS IT ANSWERING THE WEBSITE, IMMEDIATELY', async () => {
  const [shop] = await businesses();
  const browser = { Origin: 'https://shop.example' };

  const s = await request(`/api/channels/website/session/${shop.agentId}`, {
    method: 'POST', body: {}, headers: browser,
  });
  assert.strictEqual(s.status, 200, `a visitor must be able to start: ${s.text}`);
  const session = s.body.session;

  /* Before: the agent is not running in this test, so a message gets a
     "cannot reach your AI" answer — NOT a refusal. What matters is that
     it is not 403. */
  const before = await request(`/api/channels/website/message/${shop.agentId}`, {
    method: 'POST', headers: browser, body: { session, message: 'hello' },
  });
  assert.notStrictEqual(before.status, 403, 'nothing should be refusing this yet');

  const frozen = await request(`/api/admin/agents/${shop.agentId}/suspend`, {
    method: 'POST', admin: true, body: { reason: 'non-payment' },
  });
  assert.strictEqual(frozen.status, 200, JSON.stringify(frozen.body));
  assert.strictEqual(frozen.body.approval, 'suspended');

  /* After: refused on the very next message, with no app involved. */
  const after = await request(`/api/channels/website/message/${shop.agentId}`, {
    method: 'POST', headers: browser, body: { session, message: 'hello again' },
  });
  assert.strictEqual(after.status, 403,
    `a frozen agent must stop answering at once, got ${after.status}: ${after.text}`);
  assert.strictEqual(after.body.code, 'agent_suspended');

  /* And unfreezing lets it answer again. */
  const back = await request(`/api/admin/agents/${shop.agentId}/approve`, {
    method: 'POST', admin: true, body: {},
  });
  assert.strictEqual(back.status, 200);
  const again = await request(`/api/channels/website/message/${shop.agentId}`, {
    method: 'POST', headers: browser, body: { session, message: 'and now?' },
  });
  assert.notStrictEqual(again.status, 403, 'unfreezing must actually restore it');
});

test('a frozen agent is refused on the shared channel path too', async () => {
  /* forwardToAgent is where WhatsApp, Instagram, Messenger and Fiwano
     messages all arrive, so one check there covers every message
     channel — including any added later. */
  const [shop] = await businesses();
  await request(`/api/admin/agents/${shop.agentId}/suspend`, {
    method: 'POST', admin: true, body: { reason: 'test' },
  });
  try {
    const channels = require('../routes/channels');
    const db = require('../db');
    const binding = (db.getChannelBindings(shop.agentId, null) || {});
    void binding;

    await assert.rejects(
      () => channels.forwardToAgent(shop.agentId, { tenantId: 'x' }, { text: 'hello', channel: 'whatsapp' }),
      (e) => {
        assert.strictEqual(e.code, 'agent_suspended',
          `a frozen agent must not be handed a message: ${e.message}`);
        return true;
      });
  } finally {
    await request(`/api/admin/agents/${shop.agentId}/approve`, { method: 'POST', admin: true, body: {} });
  }
});

test('freezing is recorded against the agent, with its reason', async () => {
  /* A frozen business will ask why, and an unexplained freeze is
     unanswerable a week later. */
  const [shop] = await businesses();
  await request(`/api/admin/agents/${shop.agentId}/suspend`, {
    method: 'POST', admin: true, body: { reason: 'chargeback on the October invoice' },
  });
  try {
    const ev = await request(`/api/agents/${shop.agentId}/integration-events`, { token: shop.token });
    assert.match(JSON.stringify(ev.body), /chargeback on the October invoice/,
      'the reason must be on the record');
  } finally {
    await request(`/api/admin/agents/${shop.agentId}/approve`, { method: 'POST', admin: true, body: {} });
  }
});

test('an unknown action is refused rather than guessed at', async () => {
  const [shop] = await businesses();
  const r = await request(`/api/admin/agents/${shop.agentId}/delete`, {
    method: 'POST', admin: true, body: {},
  });
  assert.strictEqual(r.status, 400, 'only approve and suspend exist');
});

/* =====================================================================
   THE SCREEN ITSELF
===================================================================== */
test('the panel renders the control centre and reads the right keys', () => {
  const page = fs.readFileSync(
    path.join(__dirname, '..', '..', 'website', 'admin-panel.html'), 'utf-8');

  assert.match(page, /control-centre/, 'the section must exist');
  assert.match(page, /\/businesses/, 'it must list businesses');
  assert.match(page, /\/ai-usage/, 'and read their spend');
  assert.match(page, /data-freeze=/, 'and offer a freeze control');

  /* The two wrong-field mistakes, guarded. */
  assert.match(page, /u\.businesses \|\| u\.rows/,
    'the spend figures are under `businesses`; reading only `rows` showed blanks');
  assert.match(page, /suspendedByAdmin/,
    'the frozen state is `suspendedByAdmin`; reading `approval` showed every agent as running');

  assert.match(page, /minutesUsed/, 'voice minutes must be shown — asked for by name');
  assert.match(page, /setTimeout\(loadControlCentre/,
    'the figures must refresh on their own, since they were asked for in real time');
});

test('documents are the one thing the admin cannot reach', () => {
  /* The owner's own line: "everything is connected to admin panel
     EXCEPT for the documents". The documents live on the business's own
     computer and never reach this server, so there is nothing here to
     expose — but it must stay that way deliberately. */
  const admin = fs.readFileSync(path.join(__dirname, '..', 'routes', 'admin.js'), 'utf-8');
  assert.ok(!/knowledge_folder|readFileSync\([^)]*knowledge/i.test(admin),
    'the admin routes must never read a business\'s documents');
  assert.ok(!/\btranscript\b/.test(admin),
    'nor conversation content — none of it is on this server, and the panel must not invent a way');
});
