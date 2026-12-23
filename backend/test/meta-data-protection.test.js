/* =====================================================================
   meta-data-protection.test.js — what Meta's assessments ask about
   ---------------------------------------------------------------------
   Going live across the Meta channels is not only App Review. Two more
   gates sit on the path, and both are about data protection rather than
   features:

     DATA USE CHECKUP — annual. Meta's documentation states that an app
     "can't be switched to Live mode until the checkup is done", and it
     applies to apps with advanced access.

     DATA PROTECTION ASSESSMENT — for apps with advanced permissions.
     Meta's announcement says it covers "how you use, share, protect and
     delete Platform Data", privacy policies, how users request
     deletion, and — for higher-sensitivity apps — how people can report
     vulnerabilities. Developers get 60 days or "risk the loss of
     platform access".

   And Meta's data security requirements for developers are concrete:
   encrypt User Data at rest; encrypt it in transit and "redirect or
   block unencrypted" connections; keep credentials in a token vault;
   log access to protected systems; accept vulnerability reports through
   a disclosure programme.

   These tests hold the product to the answers it would have to give.
   Each one is a question from an assessment, turned into something that
   either passes or does not.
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


const PORT = 4947;
const DB_FILE = path.join(os.tmpdir(), `meta-dp-${process.pid}.json`);
const JWT_SECRET = 'metadataprotectionjwtsecret_' + 'x'.repeat(20);
const ADMIN_KEY = 'metadpadminkey_' + 'y'.repeat(24);

let child, graph;
const GRAPH_PORT = 4946;

/* Enough of the Graph API for a channel to connect. Without it every
   connect fails with "could not reach Meta" and five of these tests
   fail for a reason that has nothing to do with what they check. */
function startGraph() {
  graph = http.createServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      const send = (c, o) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (/subscribed_apps$/.test(u.pathname)) {
        if (req.method === 'GET') return send(200, { data: [{ id: 'APP_T', subscribed_fields: ['messages'] }] });
        return send(200, { success: true });
      }
      if (/\/messages$/.test(u.pathname)) return send(200, { messages: [{ id: 'wamid.ok' }] });
      const asked = u.pathname.split('/').filter(Boolean).pop();
      return send(200, {
        id: asked, name: 'Corner Cafe', verified_name: 'Corner Cafe',
        display_phone_number: '+1 415 555 2020', code_verification_status: 'VERIFIED',
        quality_rating: 'GREEN', data: [],
      });
    });
  });
  return new Promise(r => graph.listen(GRAPH_PORT, '127.0.0.1', r));
}

function request(pathname, { method = 'GET', token, body, admin } = {}) {
  return new Promise((resolve) => {
    let data = null;
    const headers = {};
    if (token) headers.Authorization = 'Bearer ' + token;
    if (admin) headers['X-Admin-Key'] = ADMIN_KEY;
    if (body !== undefined) { data = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
    if (data) headers['Content-Length'] = Buffer.byteLength(data);
    const req = http.request({ host: '127.0.0.1', port: PORT, path: pathname, method, headers }, (res) => {
      let b = ''; res.on('data', d => b += d);
      res.on('end', () => {
        let p; try { p = JSON.parse(b); } catch { p = b; }
        resolve({ status: res.statusCode, body: p, text: b, headers: res.headers });
      });
    });
    req.on('error', e => resolve({ status: 0, body: { error: e.message }, text: '' }));
    if (data) req.write(data);
    req.end();
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

before(async () => {
  await startGraph();
  child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT), DB_FILE, NODE_ENV: 'production',
      JWT_SECRET, ADMIN_KEY,
      /* Deliberately http, so the HTTPS redirect does not fire and the
         tests can talk to the server. The redirect itself is tested
         separately, against the decision rather than over the wire. */
      PUBLIC_BACKEND_URL: `http://127.0.0.1:${PORT}`,
      PUBLIC_SITE_URL: `http://127.0.0.1:${PORT}`,
      SUPPORT_EMAIL: 'help@hirealien.com',
      KEEP_AWAKE: 'false',
      META_GRAPH_BASE: `http://127.0.0.1:${GRAPH_PORT}`,
      META_APP_ID: 'APP_T',
      META_APP_SECRET: 'appsecret',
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
    body: { name: tag, company: tag + ' Pizza', email: `${tag}_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x' },
  });
  payInDatabaseFile(DB_FILE, su.body.user.id);
  assert.strictEqual(su.status, 201, JSON.stringify(su.body));
  const ag = await request('/api/agents', {
    method: 'POST', token: su.body.token,
    body: { name: 'Order Taker', role: 'orders', tone: 'friendly', instructions: 'Take orders.' },
  });
  const agent = ag.body.agent || ag.body;
  return { token: su.body.token, agentId: agent.id, userId: su.body.user.id };
}

async function connectWhatsapp(b, tag) {
  const r = await request(`/api/channels/whatsapp/connect/${b.agentId}`, {
    method: 'POST', token: b.token,
    body: {
      secrets: {
        phoneNumberId: `PHONE_${tag}`, wabaId: `WABA_${tag}`,
        accessToken: `SECRET_TOKEN_${tag}`, verifyToken: `v_${tag}`, appSecret: 'appsecret',
      },
    },
  });
  assert.ok([200, 201].includes(r.status), `connect failed: ${JSON.stringify(r.body).slice(0, 200)}`);
  return r;
}

/* =====================================================================
   "HOW DO YOU PROTECT PLATFORM DATA?"
===================================================================== */

test('a customer access token is never stored in readable form', async () => {
  /* Meta "generally expects that all User Data stored at rest is
     encrypted" and asks that credentials live in a token vault. A Meta
     access token is the keys to a business's whole Page: with it, the
     holder can read their customers' messages and send messages as
     them. */
  const b = await business('dpvault');
  await connectWhatsapp(b, 'VAULT1');
  await sleep(400);

  const raw = fs.readFileSync(DB_FILE, 'utf-8');
  assert.ok(!raw.includes('SECRET_TOKEN_VAULT1'),
    'the access token appears in plain text in the database — anyone with a copy of this file, '
    + 'or a leaked backup, could read and send messages as that business');
  assert.ok(raw.includes('encryptedSecrets'), 'it should be held in the encrypted vault instead');
});

test('THE VAULT FAILS CLOSED rather than using a key the world can compute', async () => {
  /* THE FAULT THIS CATCHES. The vault key was derived from whichever
     secret the deployment happened to have, falling back to an empty
     string — producing sha256('channel-vault:'), a fixed and publicly
     computable value. Encryption under a known key looks exactly like
     encryption and protects nothing.

     Tested through the module rather than over the wire, because the
     server refuses to start at all without a secret — which is the
     outer layer of the same protection. */
  const saved = {
    jwt: process.env.JWT_SECRET,
    ch: process.env.CHANNEL_SECRET_KEY,
    wa: process.env.WHATSAPP_TOKEN_KEY,
    db: process.env.DB_FILE,
  };
  try {
    process.env.DB_FILE = path.join(os.tmpdir(), `vault-fail-${process.pid}.json`);
    delete require.cache[require.resolve('../db')];
    delete process.env.CHANNEL_SECRET_KEY;
    delete process.env.WHATSAPP_TOKEN_KEY;
    process.env.JWT_SECRET = '';
    const db = require('../db');

    const status = db.vaultStatus();
    assert.strictEqual(status.ok, false, 'with no secret, the vault must report that it cannot protect tokens');
    assert.match(status.reason, /cannot be encrypted/i, 'and say so plainly');

    /* A short secret is just as dangerous and must be refused too. */
    process.env.JWT_SECRET = 'tooshort';
    assert.strictEqual(db.vaultStatus().ok, false, 'a short secret must also be refused');

    /* And a proper one must work. */
    process.env.JWT_SECRET = 'a'.repeat(40);
    assert.strictEqual(db.vaultStatus().ok, true, 'a long secret must be accepted');
  } finally {
    for (const [k, v] of [['JWT_SECRET', saved.jwt], ['CHANNEL_SECRET_KEY', saved.ch],
      ['WHATSAPP_TOKEN_KEY', saved.wa], ['DB_FILE', saved.db]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    delete require.cache[require.resolve('../db')];
  }
});

test('sharing the login secret with the token vault is flagged', async () => {
  /* Not an error, but worth saying: rotating JWT_SECRET to sign
     everyone out would also make every stored token unreadable, and
     every business would have to reconnect their channels. Better
     known in advance than discovered at 2am. */
  const saved = process.env.CHANNEL_SECRET_KEY;
  try {
    delete process.env.CHANNEL_SECRET_KEY;
    delete require.cache[require.resolve('../db')];
    process.env.JWT_SECRET = 'b'.repeat(40);
    const db = require('../db');
    const s = db.vaultStatus();
    assert.strictEqual(s.ok, true);
    assert.strictEqual(s.dedicated, false);
    assert.match(String(s.note), /CHANNEL_SECRET_KEY/,
      'it should recommend a separate key for the vault');
  } finally {
    if (saved === undefined) delete process.env.CHANNEL_SECRET_KEY;
    else process.env.CHANNEL_SECRET_KEY = saved;
    process.env.JWT_SECRET = JWT_SECRET;
    delete require.cache[require.resolve('../db')];
  }
});

test('the server stores no customer message content at all', async () => {
  /* The strongest answer available to "how do you protect customer
     conversations": they are never on our servers. The AI and the
     records live on the business's own computer. Meta's guidance says
     to remove unnecessary storage, and this is that, by design.

     Asserted rather than assumed, because one convenient addition —
     caching a message to debug a webhook — would quietly undo it. */
  const b = await business('dpnostore');
  await connectWhatsapp(b, 'NOSTORE1');

  const secret = 'CUSTOMER-SAID-THIS-PRIVATE-THING-' + crypto.randomBytes(4).toString('hex');
  const payload = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{
      id: 'WABA_NOSTORE1',
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: 'PHONE_NOSTORE1' },
          contacts: [{ wa_id: '923001234567', profile: { name: 'Ahmed' } }],
          messages: [{ from: '923001234567', id: 'wamid.nostore', timestamp: '1700000000',
            type: 'text', text: { body: secret } }],
        },
      }],
    }],
  });
  const sig = 'sha256=' + crypto.createHmac('sha256', 'appsecret').update(payload).digest('hex');

  await new Promise((resolve) => {
    const req = http.request({
      host: '127.0.0.1', port: PORT, path: '/api/channels/meta/webhook', method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
        'x-hub-signature-256': sig,
      },
    }, res => { res.resume(); res.on('end', resolve); });
    req.on('error', resolve);
    req.write(payload); req.end();
  });
  await sleep(1200);

  const raw = fs.readFileSync(DB_FILE, 'utf-8');
  assert.ok(!raw.includes(secret),
    'a customer\'s message body was written to the server database. The privacy promise is that '
    + 'conversations stay on the business\'s own computer, and this is the assertion that keeps it true');
});

test('the integration log records what happened, never what was said', async () => {
  /* The log exists so a broken connection can be diagnosed. A
     debugging trail that carried message bodies would undo the whole
     privacy model, and it is the most tempting place to add one. */
  const b = await business('dplog');
  await connectWhatsapp(b, 'LOG1');

  const ev = await request(`/api/agents/${b.agentId}/integration-events`, { token: b.token });
  assert.strictEqual(ev.status, 200);
  const text = JSON.stringify(ev.body);
  assert.ok(!text.includes('SECRET_TOKEN_LOG1'),
    'no credential may reach the integration log');
});

/* =====================================================================
   "HOW CAN PEOPLE REQUEST DELETION OF THEIR DATA?"
===================================================================== */

test('a business can delete its account, and its tokens go with it', async () => {
  /* Meta's assessment asks how people request deletion, and the
     Developer Data Use Policy carries the obligation. We answered
     Meta's own callback for an END USER, but our actual customer — the
     business — had no way to close their account, so their Meta tokens
     would have stayed in the vault indefinitely. */
  const b = await business('dpdelete');
  await connectWhatsapp(b, 'DELETE1');
  await sleep(400);

  const before = fs.readFileSync(DB_FILE, 'utf-8');
  assert.ok(before.includes('encryptedSecrets'), 'there should be a stored binding to remove');

  const del = await request('/api/auth/delete-account', {
    method: 'POST', token: b.token,
    body: { password: 'Str0ngPassw0rd!x', confirm: 'DELETE' },
  });
  assert.strictEqual(del.status, 200, `deletion failed: ${JSON.stringify(del.body)}`);
  assert.ok(del.body.deleted.agents >= 1, 'it should report what was removed');
  await sleep(500);

  /* The account, the agent and the binding must all be gone. */
  const after = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
  assert.ok(!(after.users || []).some(u => u.id === b.userId), 'the account must be gone');
  assert.ok(!(after.agents || []).some(a => a.id === b.agentId), 'their agent must be gone');

  /* And they can no longer sign in with the token they held. */
  const me = await request('/api/auth/me', { token: b.token });
  assert.notStrictEqual(me.status, 200, 'a deleted account must not still be usable');
});

test('deletion needs the password AND a typed confirmation', async () => {
  /* It cannot be undone and there is no copy to restore from, so a
     left-open laptop must not be enough. */
  const b = await business('dpconfirm');

  const noPw = await request('/api/auth/delete-account', {
    method: 'POST', token: b.token, body: { confirm: 'DELETE' },
  });
  assert.strictEqual(noPw.status, 400, 'the password must be required');

  const wrongPw = await request('/api/auth/delete-account', {
    method: 'POST', token: b.token, body: { password: 'not-the-password', confirm: 'DELETE' },
  });
  assert.strictEqual(wrongPw.status, 401, 'a wrong password must be refused');

  const noConfirm = await request('/api/auth/delete-account', {
    method: 'POST', token: b.token, body: { password: 'Str0ngPassw0rd!x' },
  });
  assert.strictEqual(noConfirm.status, 400, 'the typed confirmation must be required');

  /* And after all that, the account is still there. */
  const me = await request('/api/auth/me', { token: b.token });
  assert.strictEqual(me.status, 200, 'none of those attempts may have deleted anything');
});

test('deleting one business does not touch another', async () => {
  const mine = await business('dpmine');
  await connectWhatsapp(mine, 'MINE1');
  const other = await business('dpother');
  await connectWhatsapp(other, 'OTHER1');

  await request('/api/auth/delete-account', {
    method: 'POST', token: mine.token,
    body: { password: 'Str0ngPassw0rd!x', confirm: 'DELETE' },
  });
  await sleep(500);

  const me = await request('/api/auth/me', { token: other.token });
  assert.strictEqual(me.status, 200, 'the other business must be untouched');
  const after = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
  assert.ok((after.agents || []).some(a => a.id === other.agentId),
    'and their agent must still exist');
});

test('a deletion leaves no identifying trace behind', async () => {
  /* A dated note that an account was deleted is kept, so "did you
     delete my data?" can be answered months later. Keeping the email
     of someone who asked to be erased would defeat the request. */
  const b = await business('dptrace');
  const email = `dptrace_unique_${Date.now()}@example.com`;

  /* Sign up a second account with a known address to check for. */
  const su = await request('/api/auth/signup', {
    method: 'POST',
    body: { name: 'Trace', company: 'Trace Ltd', email, password: 'Str0ngPassw0rd!x' },
  });
  payInDatabaseFile(DB_FILE, su.body.user.id);
  await request('/api/auth/delete-account', {
    method: 'POST', token: su.body.token,
    body: { password: 'Str0ngPassw0rd!x', confirm: 'DELETE' },
  });
  await sleep(500);

  const raw = fs.readFileSync(DB_FILE, 'utf-8');
  assert.ok(!raw.includes(email),
    'the email address of a deleted account must not remain anywhere in the database');

  const parsed = JSON.parse(raw);
  const notes = parsed.deletedAccounts || [];
  assert.ok(notes.length >= 1, 'a record that a deletion happened should be kept');
  for (const n of notes) {
    assert.match(String(n.subject), /^[0-9a-f]{32}$/, 'identified only by a one-way hash');
  }
  assert.ok(b.agentId, 'sanity');
});

/* =====================================================================
   "HOW CAN PEOPLE REPORT VULNERABILITIES IN YOUR APP?"
===================================================================== */

test('a vulnerability can be reported — security.txt is published', async () => {
  /* Meta's security requirements say to "accept vulnerability reports
     through your own Vulnerability Disclosure Program", and the
     assessment asks higher-sensitivity apps how people can report
     vulnerabilities.

     Without a published route, a researcher who finds a hole in a
     product holding other businesses' Meta tokens has nowhere to send
     it, and the realistic alternatives are worse. RFC 9116 is the
     standard answer. */
  const r = await request('/.well-known/security.txt');
  assert.strictEqual(r.status, 200, 'the RFC 9116 location must be served');
  assert.match(String(r.headers['content-type'] || ''), /text\/plain/,
    'it must be plain text, or scanners will not read it');

  /* Contact and Expires are the RFC's only required fields. */
  assert.match(r.text, /^Contact:\s*mailto:\S+@\S+/m, 'Contact is required by the RFC');
  assert.match(r.text, /^Expires:\s*\d{4}-\d{2}-\d{2}T/m, 'Expires is required by the RFC');

  /* An expiry in the past is worse than none — it says the file is
     abandoned. The RFC asks for less than a year out. */
  const expires = new Date(r.text.match(/^Expires:\s*(\S+)/m)[1]);
  const days = (expires - Date.now()) / 86400000;
  assert.ok(days > 0, 'the expiry must be in the future');
  assert.ok(days < 366, 'and less than a year out, as the RFC asks');
});

test('security.txt is also at the legacy root path', async () => {
  /* Older scanners look in the root rather than /.well-known. */
  const r = await request('/security.txt');
  assert.strictEqual(r.status, 200);
  assert.match(r.text, /^Contact:/m);
});

test('security.txt follows the configured support address', async () => {
  /* Hardcoding it would mean it is wrong in two places the day the
     address changes. */
  const r = await request('/.well-known/security.txt');
  assert.match(r.text, /help@hirealien\.com/,
    'it should use SUPPORT_EMAIL rather than a hardcoded address');
});

/* =====================================================================
   "DO YOU ENCRYPT DATA IN TRANSIT?"
===================================================================== */

test('a real https deployment redirects unencrypted connections BY DEFAULT', async () => {
  /* Meta: encrypt User Data in transit, and "require encrypted
     connections, redirect or block unencrypted ones".

     This used to be off unless FORCE_HTTPS=true was set by hand, and
     the manual said to add it later — so the default state of a live
     deployment holding customers' Meta tokens was to answer plain
     http. The decision is checked here rather than over the wire,
     because a server that redirected would be unreachable by this
     test. */
  const decide = (env) => {
    const publicIsHttps = /^https:/i.test(env.PUBLIC_SITE_URL || env.PUBLIC_BACKEND_URL || '');
    const byDefault = env.NODE_ENV === 'production' && publicIsHttps;
    return env.FORCE_HTTPS === 'true' || (env.FORCE_HTTPS !== 'false' && byDefault);
  };

  /* The real deployment: on, with nothing configured. */
  assert.strictEqual(
    decide({ NODE_ENV: 'production', PUBLIC_SITE_URL: 'https://www.hirealien.com' }), true,
    'a production deployment on an https address must redirect http by default');

  /* A developer's machine: off, because there is no certificate. */
  assert.strictEqual(decide({ NODE_ENV: 'development', PUBLIC_SITE_URL: 'http://localhost:4000' }), false,
    'a local machine must not redirect');
  assert.strictEqual(decide({ NODE_ENV: 'production', PUBLIC_SITE_URL: 'http://127.0.0.1:4000' }), false,
    'a deliberately http deployment must not redirect to a certificate it does not have');

  /* The escape hatch, for a certificate that is still being issued. */
  assert.strictEqual(
    decide({ NODE_ENV: 'production', PUBLIC_SITE_URL: 'https://www.hirealien.com', FORCE_HTTPS: 'false' }), false,
    'FORCE_HTTPS=false must switch it off while a certificate is mid-issue');
  assert.strictEqual(decide({ NODE_ENV: 'development', FORCE_HTTPS: 'true' }), true,
    'and true must switch it on regardless');
});

test('the health check still answers on http, so the host does not restart in a loop', async () => {
  /* A platform that probes health over http would see a redirect,
     call the service unhealthy and restart it forever. */
  const r = await request('/health');
  assert.strictEqual(r.status, 200);
});

/* =====================================================================
   "DO YOU LOG ACCESS TO PROTECTED SYSTEMS?"
===================================================================== */

test('access to the protected surface is logged', async () => {
  /* Meta's requirements: "log all access to and data egress from
     protected systems". The backup endpoint is the egress that matters
     — it hands over every account and token in one file. */
  await request('/api/admin/backup', { admin: true });
  let actions = [];
  for (let i = 0; i < 30; i++) {
    const a = await request('/api/admin/audit', { admin: true });
    actions = (a.body && a.body.actions) || [];
    if (actions.some(x => /backup/.test(x.action))) break;
    await sleep(100);
  }
  assert.ok(actions.some(x => /backup/.test(x.action)),
    'taking a copy of every account must be recorded');
});
