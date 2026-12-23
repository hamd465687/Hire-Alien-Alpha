/* =====================================================================
   website-set-up-on-an-older-release.test.js
   ---------------------------------------------------------------------
   THE OWNER'S REPORT: "when a message is sent on the chat bubble on the
   website it says the channel is not switched on for this site, and in
   the channels section I pasted the URL and clicked Add this website
   and it still doesn't show connected — it says Finishing setup."

   TWO SYMPTOMS, ONE CAUSE, AND IT IS THE TWO-STORES PROBLEM AGAIN.

   A website is recorded in two places:
     - the CONNECTION RECORD, which the dashboard card reads; and
     - the BINDING, which the public widget reads to decide whether the
       chat may answer at all.

   A business that set its website up on an older release has the first
   and not the second. The widget therefore refuses every visitor with
   "This chat is not switched on", and the card never advances past
   "Finishing setup" because the thing that advances it is the widget
   successfully getting a session.

   And it could not be repaired. "Add this website" wrote the connection
   record, then called the function that updates the binding — which
   began `if (!binding) return null;` and so did nothing at all. The
   route then answered 200 with the new domain listed, so the owner was
   told it had worked. Every time.

   WHAT THIS FILE PROVES, against the real server over HTTP:
     1. Adding a website CREATES the binding when there isn't one.
     2. A visitor repairs it just by loading the page, so a business
        already in this state recovers without being told to do anything.
     3. The card then says connected.
     4. A stranger's website is still refused — the repair must not be
        a way to switch the chat on for everybody.
     5. A channel the owner deliberately disconnected stays off.

   There was no test for any of this, which is how it shipped. The
   existing website tests all begin from a correctly set-up connection.
===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { spawn } = require('child_process');

/* The fixture business pays us: there is no free trial, so an account
   created seconds ago is covered by nothing until it is. */
const { payInDatabaseFile } = require('./helpers/paying-business');


const PORT = 4881;
const DB_FILE = path.join(os.tmpdir(), `website-older-${process.pid}.json`);
let child;

function api(pathname, { method = 'GET', body, token, origin } = {}) {
  return new Promise((resolve) => {
    let data = null;
    const headers = {};
    if (token) headers.Authorization = 'Bearer ' + token;
    if (origin) headers.Origin = origin;
    if (body !== undefined) {
      data = JSON.stringify(body);
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(data);
    }
    const r = http.request({ host: '127.0.0.1', port: PORT, path: pathname, method, headers }, (res) => {
      let b = ''; res.on('data', d => { b += d; });
      res.on('end', () => { let p; try { p = JSON.parse(b); } catch { p = b; } resolve({ status: res.statusCode, body: p }); });
    });
    r.on('error', e => resolve({ status: 0, body: { error: e.message } }));
    if (data) r.write(data);
    r.end();
  });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

before(async () => {
  child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT), DB_FILE, NODE_ENV: 'production',
      JWT_SECRET: 'websiteoldersecret_'.repeat(2),
      PUBLIC_BACKEND_URL: `http://127.0.0.1:${PORT}`,
      /* The production origin policy, because the widget endpoints are
         called cross-origin and a test without this is testing a
         configuration no deployment uses. */
      ALLOWED_ORIGIN: 'https://www.hirealien.com',
      WEBSITE_RECONFIRM_MS: '250',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', () => {});
  child.stderr.on('data', () => {});
  for (let i = 0; i < 80; i++) {
    const h = await api('/health');
    if (h.status === 200) return;
    await sleep(150);
  }
});

after(() => {
  if (child) child.kill('SIGKILL');
  try { fs.unlinkSync(DB_FILE); } catch { /* gone */ }
});

/* Sets a business up exactly as an OLDER release left it: the
   connection record complete, the binding absent. */
async function businessFromAnOlderRelease(domain = 'joepizza.example') {
  const su = await api('/api/auth/signup', {
    method: 'POST',
    body: {
      name: 'Joe', company: 'Joe Pizza',
      email: `older_${Date.now()}_${Math.random().toString(36).slice(2, 7)}@example.com`,
      password: 'Str0ngPassw0rd!x',
    },
  });
  payInDatabaseFile(DB_FILE, su.body.user.id);
  const token = su.body.token;

  const ag = await api('/api/agents', { method: 'POST', token, body: { name: 'Helper', role: 'support' } });
  const agentId = ag.body.agent.id;

  const started = await api(`/api/agents/${agentId}/connections`, {
    method: 'POST', token, body: { channel: 'website' },
  });
  const connectionId = started.body.connectionId;
  await api(`/api/agents/${agentId}/connections/${connectionId}/configure`, {
    method: 'POST', token, body: { domain },
  });

  /* The one difference: the binding the current release writes at setup
     time did not exist on the older one. */
  const raw = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
  const agent = raw.agents.find(a => a.id === agentId);
  delete agent.channels.website;
  fs.writeFileSync(DB_FILE, JSON.stringify(raw, null, 2));
  await sleep(300);

  return { token, agentId, connectionId, domain };
}

test('a visitor is refused before the fix — the state the owner is in', async () => {
  const b = await businessFromAnOlderRelease();
  /* Proving the starting state is real, so the tests below are not
     quietly passing against an already-healthy account. */
  const raw = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
  const agent = raw.agents.find(a => a.id === b.agentId);
  assert.ok(!agent.channels || !agent.channels.website,
    'this test needs the binding to be genuinely absent');
});

test('"Add this website" CREATES the binding when there is none', async () => {
  const b = await businessFromAnOlderRelease();

  const added = await api(`/api/agents/${b.agentId}/connections/${b.connectionId}/domains`, {
    method: 'POST', token: b.token, body: { domain: b.domain },
  });
  assert.strictEqual(added.status, 200, `adding the website failed: ${JSON.stringify(added.body)}`);
  await sleep(300);

  /* =====================================================================
     CHECKED IN THE DATABASE, NOT THROUGH THE WIDGET
     ---------------------------------------------------------------------
     Asking the widget for a session here would prove nothing about this
     route: the session endpoint ALSO repairs a missing binding, so it
     would answer 200 whether or not "Add this website" had done its job.
     Two fixes covering for each other look exactly like one fix
     working — found by mutation, when removing this route's half broke
     no test at all.

     So this reads the binding itself, immediately after the add and
     before any visitor has been anywhere near it.
  ===================================================================== */
  const raw = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
  const agent = raw.agents.find(a => a.id === b.agentId);
  const binding = agent.channels && agent.channels.website;
  assert.ok(binding,
    'The owner pasted their website, pressed Add this website and was told it worked — and no '
    + 'binding was created, so the chat goes on refusing every visitor. That is the owner\'s '
    + 'report exactly.');
  assert.ok((binding.domains || []).includes(b.domain),
    `the binding was created without the website that was just added: ${JSON.stringify(binding.domains)}`);
  assert.ok(!binding.disconnected, 'the new binding must not be created switched off');

  /* And then, of course, a visitor gets in. */
  const session = await api(`/api/channels/website/session/${b.agentId}`, {
    method: 'POST', body: {}, origin: `https://${b.domain}`,
  });
  assert.strictEqual(session.status, 200,
    `the chat still refuses visitors: ${session.status} ${JSON.stringify(session.body)}`);
});

test('and a visitor repairs it just by loading the page', async () => {
  /* The case that matters most: a business already in this state should
     not have to be told to go and re-add their own website. */
  const b = await businessFromAnOlderRelease('mariacafe.example');

  const session = await api(`/api/channels/website/session/${b.agentId}`, {
    method: 'POST', body: {}, origin: `https://${b.domain}`,
  });
  assert.strictEqual(session.status, 200,
    `the bubble was refused with ${session.status}: ${JSON.stringify(session.body)}`);
  assert.ok(session.body.session, 'a session must come back');

  /* And the first message must be accepted too — a chat that opens and
     then says it is switched off reads worse than one that never
     opened. 503 is the right answer here: the business's own computer
     is not attached in this test. */
  const sent = await api(`/api/channels/website/message/${b.agentId}`, {
    method: 'POST', origin: `https://${b.domain}`,
    body: { session: session.body.session, message: 'are you open?' },
  });
  assert.ok(![401, 403].includes(sent.status),
    `the visitor's first message was refused with ${sent.status}: ${JSON.stringify(sent.body)}`);

  await sleep(400);
  const conns = await api(`/api/agents/${b.agentId}/connections`, { token: b.token });
  const website = (conns.body.connections || []).find(c => c.channel === 'website');
  assert.strictEqual(website.status, 'connected',
    `the card still says "${website.status}" — the owner is still looking at "Finishing setup" `
    + 'on a chat that is now answering');
});

test('the repair does NOT open the chat to anyone else\'s website', async () => {
  const b = await businessFromAnOlderRelease('onlythisone.example');

  /* Repair it by a legitimate visit first. */
  const ok = await api(`/api/channels/website/session/${b.agentId}`, {
    method: 'POST', body: {}, origin: `https://${b.domain}`,
  });
  assert.strictEqual(ok.status, 200);

  const stranger = await api(`/api/channels/website/session/${b.agentId}`, {
    method: 'POST', body: {}, origin: 'https://someone-elses-site.example',
  });
  assert.strictEqual(stranger.status, 403,
    'The repair rebuilt the allow-list wrongly and now any website can use this business\'s '
    + 'chat and spend their AI credit.');
});

test('a website the owner DISCONNECTED stays off', async () => {
  /* The repair must read the owner's intent, not override it. */
  const b = await businessFromAnOlderRelease('gonequiet.example');

  const off = await api(`/api/agents/${b.agentId}/connections/${b.connectionId}`, {
    method: 'DELETE', token: b.token,
  });
  assert.ok(off.status === 200 || off.status === 204, `disconnect failed: ${off.status}`);
  await sleep(300);

  const session = await api(`/api/channels/website/session/${b.agentId}`, {
    method: 'POST', body: {}, origin: `https://${b.domain}`,
  });
  assert.strictEqual(session.status, 403,
    'A chat the owner switched off was switched back on by the repair. Disconnecting has to '
    + 'mean something.');
});

test('a connection with no website address is not repaired into an open chat', async () => {
  /* A connection record started and never finished — the owner pressed
     Connect and closed the page. There is no allow-list to rebuild, and
     switching the chat on for every website in the world is not a
     repair. */
  const su = await api('/api/auth/signup', {
    method: 'POST',
    body: {
      name: 'Half', company: 'Half Set Up',
      email: `half_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x',
    },
  });
  payInDatabaseFile(DB_FILE, su.body.user.id);
  const token = su.body.token;
  const ag = await api('/api/agents', { method: 'POST', token, body: { name: 'Helper', role: 'support' } });
  const agentId = ag.body.agent.id;

  /* Created, never configured: no domain anywhere. */
  await api(`/api/agents/${agentId}/connections`, {
    method: 'POST', token, body: { channel: 'website' },
  });
  await sleep(250);

  const session = await api(`/api/channels/website/session/${agentId}`, {
    method: 'POST', body: {}, origin: 'https://anything-at-all.example',
  });
  assert.strictEqual(session.status, 403,
    'A connection with no website address was repaired into a chat that answers ANY site. '
    + 'The repair must rebuild the owner\'s allow-list, never invent one.');
});

test('an agent with no website connection at all is not given one', async () => {
  /* The repair only ever rebuilds what the owner already configured. */
  const su = await api('/api/auth/signup', {
    method: 'POST',
    body: {
      name: 'Nobody', company: 'No Site',
      email: `nosite_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x',
    },
  });
  payInDatabaseFile(DB_FILE, su.body.user.id);
  const ag = await api('/api/agents', {
    method: 'POST', token: su.body.token, body: { name: 'Helper', role: 'support' },
  });

  const session = await api(`/api/channels/website/session/${ag.body.agent.id}`, {
    method: 'POST', body: {}, origin: 'https://anything.example',
  });
  assert.strictEqual(session.status, 403,
    'a business that never set up a website chat was given one');
});
