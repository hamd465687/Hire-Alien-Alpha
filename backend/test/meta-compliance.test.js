/* =====================================================================
   meta-compliance.test.js — the callbacks that unlock real customers
   ---------------------------------------------------------------------
   The owner's objection was exactly right: "I cannot enter every
   customer as a tester — the customer messages the business account and
   the AI must reply." Testers are how you test. They are not a product.

   The only route to real customers is App Review, which grants Advanced
   Access. Meta will not review an app that cannot answer these two
   callbacks, and neither of them existed:

     deauthorize       — a customer removed the app
     data deletion     — a person asked to be forgotten

   Both arrive as a POST carrying one `signed_request` field, signed
   with HMAC-SHA256 over the raw payload string using the app secret.

   THE SECURITY HALF IS THE POINT. These endpoints disconnect channels
   and delete conversations, and they are unauthenticated apart from
   that signature. An endpoint that acted on an unsigned or wrongly
   signed request would let anyone who knows a Meta user id wipe a
   business's history. Several of these tests do nothing but try to make
   that happen.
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


const PORT = 4966;
const GRAPH_PORT = 4965;
const APP_SECRET = 'metacompliancesecret123';
const APP_ID = '778899';
const DB_FILE = path.join(os.tmpdir(), `meta-compliance-${process.pid}.json`);

let child, graph;

/* Signs the way Meta signs: base64url(HMAC-SHA256(payloadString)) and a
   dot, then the base64url payload. */
function signedRequest(payload, secret = APP_SECRET) {
  const body = Buffer.from(JSON.stringify({ algorithm: 'HMAC-SHA256', ...payload }))
    .toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return `${sig}.${body}`;
}

function request(pathname, { method = 'GET', token, body, form } = {}) {
  return new Promise((resolve) => {
    let data = null;
    const headers = { ...(token ? { Authorization: 'Bearer ' + token } : {}) };
    if (form) {
      data = new URLSearchParams(form).toString();
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
    } else if (body !== undefined) {
      data = JSON.stringify(body);
      headers['Content-Type'] = 'application/json';
    }
    if (data) headers['Content-Length'] = Buffer.byteLength(data);
    const req = http.request({ host: '127.0.0.1', port: PORT, path: pathname, method, headers }, (res) => {
      let b = ''; res.on('data', d => b += d);
      res.on('end', () => {
        let p; try { p = JSON.parse(b); } catch { p = b; }
        resolve({ status: res.statusCode, body: p, text: b });
      });
    });
    req.on('error', e => resolve({ status: 0, body: { error: e.message }, text: '' }));
    if (data) req.write(data);
    req.end();
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* A Graph API that is just enough to connect a channel by hand and to
   answer /me with a known user id. */
function startGraph() {
  graph = http.createServer((req, res) => {
    let b = ''; req.on('data', d => b += d);
    req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      const send = (c, o) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (/\/me$/.test(u.pathname)) return send(200, { id: 'META_USER_1' });
      if (/subscribed_apps$/.test(u.pathname)) {
        if (req.method === 'GET') return send(200, { data: [{ id: APP_ID, subscribed_fields: ['messages'] }] });
        return send(200, { success: true });
      }
      if (/\/messages$/.test(u.pathname)) return send(200, { messages: [{ id: 'wamid.x' }] });
      const asked = u.pathname.split('/').filter(Boolean).pop();
      return send(200, { id: asked, name: 'Corner Cafe', verified_name: 'Corner Cafe', data: [] });
    });
  });
  return new Promise(r => graph.listen(GRAPH_PORT, '127.0.0.1', r));
}

before(async () => {
  await startGraph();
  child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT), DB_FILE, NODE_ENV: 'production',
      JWT_SECRET: 'metacompliancejwt_'.repeat(3),
      META_APP_ID: APP_ID,
      META_APP_SECRET: APP_SECRET,
      META_GRAPH_BASE: `http://127.0.0.1:${GRAPH_PORT}`,
      PUBLIC_BACKEND_URL: 'https://www.hirealien.com',
      MANAGED_AI_ENABLED: 'true',
      MANAGED_AI_KEY: 'sk-test-compliance',
      KEEP_AWAKE: 'false',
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

/* A business with a connected WhatsApp channel, recorded as having been
   connected by META_USER_1 — which is what the callbacks match on. */
async function businessWithChannel(tag, metaUserId = 'META_USER_1') {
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

  const conn = await request(`/api/channels/whatsapp/connect/${agent.id}`, {
    method: 'POST', token: su.body.token,
    body: {
      secrets: {
        phoneNumberId: `PHONE_${tag}`, wabaId: `WABA_${tag}`,
        accessToken: 'tok_' + tag, verifyToken: 'verify_' + tag, appSecret: APP_SECRET,
      },
    },
  });
  assert.ok([200, 201].includes(conn.status), `could not connect the channel: ${JSON.stringify(conn.body)}`);

  /* The manual connect path has no Meta user to record, so this is
     written directly — the OAuth path records it for real, and that is
     covered separately below. */
  const data = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
  const row = data.agents.find(a => a.id === agent.id);
  row.channels.whatsapp.details = { ...(row.channels.whatsapp.details || {}), metaUserId };
  fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));

  return { token: su.body.token, agentId: agent.id };
}

function bindingOf(agentId, channel = 'whatsapp') {
  const data = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
  const agent = data.agents.find(a => a.id === agentId);
  return agent && agent.channels ? agent.channels[channel] : null;
}

/* =====================================================================
   DEAUTHORIZE
===================================================================== */

test('a customer removing the app marks their channel as needing reconnection', async () => {
  /* Without this, the token is dead and every screen still says
     Connected — the same confusing silence as before, except this time
     the customer really did revoke us. */
  const b = await businessWithChannel('deauth1');
  assert.ok(bindingOf(b.agentId), 'the channel should start connected');

  const r = await request('/api/meta/deauthorize', {
    method: 'POST', form: { signed_request: signedRequest({ user_id: 'META_USER_1' }) },
  });
  assert.strictEqual(r.status, 200, 'Meta must always get a prompt 200');

  let binding = null;
  for (let i = 0; i < 40; i++) {
    binding = bindingOf(b.agentId);
    if (binding && binding.details && binding.details.needsReconnect) break;
    await sleep(100);
  }
  assert.ok(binding, 'the channel must NOT be deleted — the business may have months of history on it');
  assert.strictEqual(binding.details.needsReconnect, true,
    'the channel must be marked as needing reconnection, not left claiming to be connected');
  assert.strictEqual(binding.lastHealth.ok, false, 'and it must no longer report itself healthy');
});

test('the business can see WHY it stopped working', async () => {
  const b = await businessWithChannel('deauth2');
  await request('/api/meta/deauthorize', {
    method: 'POST', form: { signed_request: signedRequest({ user_id: 'META_USER_1' }) },
  });

  let events = null;
  for (let i = 0; i < 40; i++) {
    events = await request(`/api/agents/${b.agentId}/integration-events`, { token: b.token });
    if (/revoked/.test(JSON.stringify(events.body || {}))) break;
    await sleep(100);
  }
  const text = JSON.stringify(events.body);
  assert.match(text, /revoked/, 'the revocation must be recorded');
  assert.match(text, /removed the app/i,
    `and explained in plain words, not as a code: ${text.slice(0, 300)}`);
});

test('A FORGED deauthorize cannot disconnect anybody', async () => {
  /* The whole security of this endpoint. Signed with the wrong secret,
     which is what an attacker who knows a Meta user id would have. */
  const b = await businessWithChannel('deauth3');

  const r = await request('/api/meta/deauthorize', {
    method: 'POST',
    form: { signed_request: signedRequest({ user_id: 'META_USER_1' }, 'the-wrong-secret') },
  });
  assert.strictEqual(r.status, 200, 'Meta always gets a 200, so the reply must not reveal the outcome');

  await sleep(500);
  const binding = bindingOf(b.agentId);
  assert.ok(binding && !(binding.details && binding.details.needsReconnect),
    'a wrongly signed callback must change NOTHING — otherwise anyone could disconnect any business');
});

test('an unsigned deauthorize changes nothing', async () => {
  const b = await businessWithChannel('deauth4');
  await request('/api/meta/deauthorize', { method: 'POST', form: { user_id: 'META_USER_1' } });
  await sleep(400);
  const binding = bindingOf(b.agentId);
  assert.ok(binding && !(binding.details && binding.details.needsReconnect),
    'no signature at all must be refused');
});

test('one customer revoking does not touch another customer\'s channel', async () => {
  /* Multi-tenant isolation at the moment it matters most. */
  const mine = await businessWithChannel('deauth5', 'META_USER_1');
  const other = await businessWithChannel('deauth6', 'META_USER_OTHER');

  await request('/api/meta/deauthorize', {
    method: 'POST', form: { signed_request: signedRequest({ user_id: 'META_USER_1' }) },
  });

  for (let i = 0; i < 40; i++) {
    const b = bindingOf(mine.agentId);
    if (b && b.details && b.details.needsReconnect) break;
    await sleep(100);
  }
  const theirs = bindingOf(other.agentId);
  assert.ok(theirs && !(theirs.details && theirs.details.needsReconnect),
    'a different business\'s channel must be untouched');
});

/* =====================================================================
   DATA DELETION
===================================================================== */

test('a data deletion request answers with a status url and confirmation code', async () => {
  /* Meta requires exactly this shape, and shows both to the person who
     asked. A reply of the wrong shape fails App Review. */
  await businessWithChannel('del1');

  const r = await request('/api/meta/data-deletion', {
    method: 'POST', form: { signed_request: signedRequest({ user_id: 'META_USER_1' }) },
  });

  assert.strictEqual(r.status, 200);
  assert.ok(r.body && typeof r.body.url === 'string', `Meta requires a "url" field: ${r.text}`);
  assert.ok(r.body.confirmation_code, `Meta requires a "confirmation_code" field: ${r.text}`);
  assert.match(r.body.url, /^https:\/\//, 'the status url must be absolute and secure');
  assert.match(r.body.url, /data-deletion/, 'it must point at the deletion status page');
  assert.match(r.body.url, new RegExp(r.body.confirmation_code),
    'the code must be in the url, so the person does not have to copy it by hand');
});

test('the data is actually deleted, not just acknowledged', async () => {
  /* A callback that returns the right shape and deletes nothing is
     worse than none: it is a false promise about someone's data. */
  const b = await businessWithChannel('del2');
  assert.ok(bindingOf(b.agentId), 'the channel should start connected');

  const r = await request('/api/meta/data-deletion', {
    method: 'POST', form: { signed_request: signedRequest({ user_id: 'META_USER_1' }) },
  });

  let gone = false;
  for (let i = 0; i < 40; i++) {
    if (!bindingOf(b.agentId)) { gone = true; break; }
    await sleep(100);
  }
  assert.ok(gone, 'the connection that belonged to that person must be removed');

  /* And the request is recorded so the status page can answer. */
  const status = await request(`/api/meta/data-deletion/status/${r.body.confirmation_code}`);
  assert.strictEqual(status.status, 200);
  assert.strictEqual(status.body.found, true, 'the confirmation code must be findable');
  assert.strictEqual(status.body.status, 'completed');
});

test('the same person asking twice gets the same code', async () => {
  /* So a person who lost the first code is not left with two codes and
     no way to tell which is theirs. */
  await businessWithChannel('del3');
  const a = await request('/api/meta/data-deletion', {
    method: 'POST', form: { signed_request: signedRequest({ user_id: 'META_USER_REPEAT' }) },
  });
  const b = await request('/api/meta/data-deletion', {
    method: 'POST', form: { signed_request: signedRequest({ user_id: 'META_USER_REPEAT' }) },
  });
  assert.strictEqual(a.body.confirmation_code, b.body.confirmation_code);
});

test('A FORGED deletion request deletes nothing', async () => {
  /* The most destructive thing either endpoint can do. */
  const b = await businessWithChannel('del4');

  const r = await request('/api/meta/data-deletion', {
    method: 'POST',
    form: { signed_request: signedRequest({ user_id: 'META_USER_1' }, 'not-the-app-secret') },
  });
  assert.strictEqual(r.status, 400, 'a bad signature must be refused outright');

  await sleep(500);
  assert.ok(bindingOf(b.agentId),
    'a wrongly signed deletion request must not remove anything — this would be data loss on demand');
});

test('a malformed signed_request is refused rather than crashing', async () => {
  for (const bad of ['', 'nodot', '.', 'a.b', 'not-base64!!.also-not']) {
    const r = await request('/api/meta/data-deletion', {
      method: 'POST', form: { signed_request: bad },
    });
    assert.ok(r.status === 400, `"${bad}" should be refused with 400, got ${r.status}`);
  }
});

test('an unknown confirmation code says so plainly', async () => {
  const r = await request('/api/meta/data-deletion/status/del_doesnotexist');
  assert.strictEqual(r.status, 404);
  assert.strictEqual(r.body.found, false);
  assert.match(JSON.stringify(r.body), /No deletion request/i);
});

test('the deletion record does not keep the plain Meta user id', async () => {
  /* Retaining the identifier of someone who asked to be forgotten would
     defeat the request. Enough is kept to recognise a repeat, and no
     more. */
  await businessWithChannel('del5');
  await request('/api/meta/data-deletion', {
    method: 'POST', form: { signed_request: signedRequest({ user_id: 'META_USER_SECRET_ID' }) },
  });
  await sleep(600);

  const raw = fs.readFileSync(DB_FILE, 'utf-8');
  const requests = JSON.parse(raw).deletionRequests || [];
  assert.ok(requests.length, 'the request should be recorded');
  assert.ok(!raw.includes('META_USER_SECRET_ID'),
    'the plain Meta user id of a deleted person must not remain in the database');
});

/* =====================================================================
   THE SCOPES — why this worked for the owner and fails for a customer
===================================================================== */

test('the Meta login asks for business_management on every channel', async () => {
  /* Meta documents business_management as a DEPENDENCY of
     pages_messaging, pages_show_list and instagram_manage_messages.

     It was requested for WhatsApp and missing from Messenger and
     Instagram, and that gap is invisible in testing: when the person
     connecting is an admin of the app — which the owner always was —
     Meta does not enforce the dependency. A customer connecting their
     own Page is not an admin of the app, so it is enforced for them.
     Works for you, fails for your first paying customer. */
  const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'connections.js'), 'utf-8');
  const block = src.slice(src.indexOf('const SCOPES = {'), src.indexOf('};', src.indexOf('const SCOPES = {')));

  for (const channel of ['whatsapp', 'instagram', 'messenger']) {
    const line = block.split('\n').find(l => l.trim().startsWith(channel + ':'));
    assert.ok(line, `${channel} must have scopes defined`);
  }
  /* The dependency has to be present for all three. */
  const perChannel = {
    whatsapp: ['whatsapp_business_messaging', 'business_management'],
    instagram: ['instagram_manage_messages', 'business_management'],
    messenger: ['pages_messaging', 'business_management'],
  };
  for (const [channel, needed] of Object.entries(perChannel)) {
    const idx = block.indexOf(channel + ':');
    const chunk = block.slice(idx, block.indexOf('\n', block.indexOf("'", block.indexOf('+', idx) + 1) + 1) + 200);
    for (const scope of needed) {
      assert.ok(block.slice(idx, idx + 260).includes(scope) || chunk.includes(scope),
        `${channel} must request ${scope} — Meta treats it as a dependency and enforces it for `
        + 'people who are not admins of your app, which is every real customer');
    }
  }
});
