/* =====================================================================
   meta-callback-verification.test.js
   ---------------------------------------------------------------------
   The customer finished Meta's login and permission screens and got:

       Your account was authorised, but Meta would not let us receive
       its messages.
       (#2200) callback verification failed with the following errors:
       HTTP status code = 404, HTTP message = Not Found

   The cause was ours and was purely about order. Meta does not accept a
   callback URL on trust: the moment we POST to /subscribed_apps it
   fetches that URL with a hub.challenge and waits for the echo, inside
   that same request. Our webhook answers 404 when no channel binding
   exists for the agent — and the binding was written AFTER the
   subscription.

   A mock that only returns success for /subscribed_apps cannot catch
   this. So the Meta stood up here does what Meta does: it calls our
   webhook back and refuses the subscription unless the challenge comes
   back correctly. That callback is the test.
===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');

/* THE FIXTURE BUSINESS PAYS US.
   Every test in this file assumed that without saying so: a new
   account used to have a free trial, so a business created seconds ago
   was covered. There is no trial, so the fixture states it. The plan
   is written into the server's own database file — the pattern this
   suite already uses to age accounts and suspend agents. */
const { payInDatabaseFile } = require('./helpers/paying-business');


const PORT = 4981;
const GRAPH = 4982;
const APP_ID = '1234567890123456';
const APP_SECRET = 'appsecret_vvvvvvvvvvvvvvvvvvvv';
const VERIFY_TOKEN = 'platform_verify_token_123';
const DB_FILE = path.join(os.tmpdir(), `meta-callback-${process.pid}.json`);

let child, graph;
/* What the fake Meta saw, so a test can assert on Meta's side of the
   conversation rather than only on ours. */
const seen = { verifications: [], subscriptions: [], paths: [] };

function startGraph() {
  graph = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => body += d);
    req.on('end', async () => {
      const u = new URL(req.url, 'http://x');
      const p = u.pathname;
      seen.paths.push(req.method + ' ' + p);
      const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

      /* Meta's real paths are version-prefixed (/v22.0/...), and some
         of our calls omit the version. Matching on the suffix covers
         both, which an exact-match mock silently did not: the token
         request fell through to the catch-all and the flow died before
         it ever reached the subscription this test exists to exercise. */
      if (/\/oauth\/access_token$/.test(p)) {
        return send(200, { access_token: 'USER_TOKEN', token_type: 'bearer' });
      }
      /* WhatsApp resolution asks for the business -> WABA -> phone
         number chain on /me, not /me/accounts. A mock that answers only
         the Pages endpoint leaves WhatsApp failing before the
         subscription, which is the step under test. */
      if (/\/me$/.test(p)) {
        return send(200, {
          id: 'USER_1',
          businesses: {
            data: [{
              id: 'BIZ_1',
              owned_whatsapp_business_accounts: {
                data: [{
                  id: 'WABA_1', name: "Maria's Pizza Cafe",
                  /* META'S FREE TEST NUMBER COMES FIRST, exactly as it
                   does on a real new app. An owner reported their
                   connected WhatsApp showing a "test number" despite
                   having added their own business number — because the
                   code took the first entry. */
                phone_numbers: { data: [
                  { id: 'PHONE_TEST', display_phone_number: '+1 555 012 3456', verified_name: 'Test Number',
                    code_verification_status: 'NOT_VERIFIED', platform_type: 'NOT_APPLICABLE' },
                  { id: 'PHONE_1', display_phone_number: '+1 415 555 2020', verified_name: "Maria's Pizza Cafe",
                    code_verification_status: 'VERIFIED', quality_rating: 'GREEN', platform_type: 'CLOUD_API' },
                ] },
                }],
              },
            }],
          },
        });
      }
      if (/\/me\/businesses$/.test(p)) {
        return send(200, { data: [{ id: 'BIZ_1', name: "Maria's Pizza Cafe" }] });
      }
      if (/\/me\/accounts$/.test(p)) {
        return send(200, {
          data: [{
            id: 'PAGE_1', name: 'Maria\'s Pizza Cafe', access_token: 'PAGE_TOKEN',
            instagram_business_account: { id: 'IG_1', username: 'mariaspizza', name: 'Maria\'s Pizza' },
          }],
        });
      }

      /* THE PART THAT MATTERS: Meta verifies the callback before it
         accepts the subscription. */
      if (/\/subscribed_apps$/.test(p)) {
        let parsed = {};
        try { parsed = JSON.parse(body || '{}'); } catch { /* form-encoded is fine too */ }
        seen.subscriptions.push({ path: p, body: parsed });

        const callback = parsed.override_callback_uri;
        if (callback) {
          const challenge = 'challenge_' + Math.random().toString(36).slice(2, 10);
          const vu = new URL(callback);
          vu.searchParams.set('hub.mode', 'subscribe');
          vu.searchParams.set('hub.challenge', challenge);
          vu.searchParams.set('hub.verify_token', parsed.verify_token || '');

          let status = 0, text = '';
          try {
            const r = await fetch(vu.toString(), { signal: AbortSignal.timeout(8000) });
            status = r.status;
            text = (await r.text()).trim();
          } catch (err) {
            status = 0; text = err.message;
          }
          seen.verifications.push({ url: vu.toString(), status, text, challenge });

          if (status !== 200 || text !== challenge) {
            /* Meta's real error, including the status it actually got —
               which is how the 404 reached the customer. */
            return send(400, {
              error: {
                message: `(#2200) callback verification failed with the following errors: `
                       + `HTTP status code = ${status}, HTTP message = ${status === 404 ? 'Not Found' : 'Unexpected'}`,
                type: 'OAuthException', code: 2200,
              },
            });
          }
        }
        return send(200, { success: true });
      }

      return send(200, { data: [] });
    });
  });
  return new Promise(r => graph.listen(GRAPH, '127.0.0.1', r));
}

function request(pathname, { method = 'GET', token, body, raw = false } = {}) {
  return new Promise((resolve) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({
      host: '127.0.0.1', port: PORT, path: pathname, method,
      headers: {
        'Content-Type': 'application/json',
        ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
    }, (res) => {
      let b = ''; res.on('data', d => b += d);
      res.on('end', () => {
        if (raw) return resolve({ status: res.statusCode, text: b });
        let parsed; try { parsed = JSON.parse(b); } catch { parsed = b; }
        resolve({ status: res.statusCode, body: parsed, text: b });
      });
    });
    r.on('error', e => resolve({ status: 0, body: { error: e.message }, text: '' }));
    if (data) r.write(data);
    r.end();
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
      JWT_SECRET: 'metacallbacktestsecret_'.repeat(2),
      META_GRAPH_BASE: `http://127.0.0.1:${GRAPH}`,
      META_APP_ID: APP_ID,
      META_APP_SECRET: APP_SECRET,
      META_CONFIG_ID: '999',
      META_WEBHOOK_VERIFY_TOKEN: VERIFY_TOKEN,
      WHATSAPP_TOKEN_KEY: 'c'.repeat(64),
      /* Our own server is the public address, so Meta's callback
         reaches the application under test. */
      PUBLIC_BACKEND_URL: `http://127.0.0.1:${PORT}`,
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
  assert.strictEqual(ag.status, 201, JSON.stringify(ag.body));
  const agent = ag.body.agent || ag.body;
  return { token: su.body.token, userId: su.body.user.id, agentId: agent.id };
}

/* Walks the OAuth return the way the browser does: our own authorisation
   URL carries the signed state, so we take it from there rather than
   inventing one. */
async function connect(channel, b) {
  const start = await request(`/api/agents/${b.agentId}/connections`, {
    method: 'POST', token: b.token, body: { channel },
  });
  assert.strictEqual(start.status, 200, `starting ${channel} failed: ${JSON.stringify(start.body).slice(0, 300)}`);
  const state = new URL(start.body.authorizationUrl).searchParams.get('state');
  assert.ok(state, 'no state in the authorisation URL');

  return request(`/api/oauth/meta/${channel}/callback?code=FAKE_CODE&state=${encodeURIComponent(state)}`, { raw: true });
}

test('connecting WhatsApp survives Meta calling our webhook back', async () => {
  const b = await business('whatsapp');
  seen.verifications.length = 0;
  seen.subscriptions.length = 0;

  const res = await connect('whatsapp', b);
  assert.strictEqual(res.status, 200, 'the callback page should render');

  /* Meta really did call back. Without this the test would pass against
     a mock that rubber-stamps the subscription, which is exactly how
     this bug survived until a customer found it. */
  assert.strictEqual(seen.verifications.length, 1,
    'Meta should have verified our callback URL exactly once');
  const v = seen.verifications[0];
  assert.strictEqual(v.status, 200,
    `our webhook answered ${v.status} to Meta's verification (404 here is the original bug)`);
  assert.strictEqual(v.text, v.challenge,
    'our webhook must echo hub.challenge as plain text and nothing else');

  /* And the page the customer sees says connected, not the #2200
     message about permissions. */
  assert.ok(!/2200|could not let us receive|permission/i.test(res.text),
    `the customer was shown a failure: ${res.text.slice(0, 400)}`);

  const status = await request(`/api/channels/status/${b.agentId}`, { token: b.token });
  assert.strictEqual(status.status, 200);
  /* The status endpoint returns an ARRAY of channels, one per entry in
     the catalogue, so the channel is found by id rather than keyed. */
  const wa = (status.body.channels || []).find(c => c.id === 'whatsapp');
  assert.ok(wa, 'WhatsApp should appear in the channel status');
  assert.strictEqual(wa.connected, true,
    `WhatsApp should read as connected: ${JSON.stringify(wa).slice(0, 300)}`);
  assert.strictEqual(wa.status, 'connected');
});

test('Messenger and Instagram connect too, using the app-level callback', async () => {
  for (const channel of ['messenger', 'instagram']) {
    const b = await business(channel);
    const res = await connect(channel, b);
    assert.strictEqual(res.status, 200);
    assert.ok(!/2200|could not let us receive/i.test(res.text),
      `${channel} failed: ${res.text.slice(0, 300)}`);

    const status = await request(`/api/channels/status/${b.agentId}`, { token: b.token });
    const row = (status.body.channels || []).find(c => c.id === channel);
    assert.ok(row, `${channel} missing from the status response`);
    assert.strictEqual(row.connected, true,
      `${channel} should read as connected: ${JSON.stringify(row).slice(0, 200)}`);
  }
});

test('the binding exists before the subscription is attempted', async () => {
  /* The ordering stated directly, so a future refactor that moves the
     binding back below the subscription fails here with a message that
     explains itself, rather than only in the callback test above. */
  const b = await business('ordering');
  seen.subscriptions.length = 0;
  seen.verifications.length = 0;

  await connect('whatsapp', b);

  assert.strictEqual(seen.verifications.length, 1);
  assert.strictEqual(seen.verifications[0].status, 200,
    'Meta verified the callback and our webhook must already be able to answer — '
    + 'a 404 means the channel binding is still being written after the subscription call');
});

test('a verification with the right token is answered even with no binding yet', async () => {
  /* Meta re-verifies a callback whenever it is re-saved in the
     dashboard, and there may legitimately be no binding then. */
  const challenge = 'abc123';
  const r = await request(`/api/channels/whatsapp/webhook/agt_does_not_exist`
    + `?hub.mode=subscribe&hub.challenge=${challenge}&hub.verify_token=${encodeURIComponent(VERIFY_TOKEN)}`, { raw: true });

  assert.strictEqual(r.status, 200, 'a correct verify token must be accepted');
  assert.strictEqual(r.text.trim(), challenge, 'the challenge must be echoed as plain text');
});

test('a verification with the wrong token is refused as 403, not 404', async () => {
  const r = await request(`/api/channels/whatsapp/webhook/agt_does_not_exist`
    + `?hub.mode=subscribe&hub.challenge=abc&hub.verify_token=wrong_token`, { raw: true });

  /* 404 was the original misleading answer: it describes a route that
     is not there, when the route is right there and the caller simply
     did not prove it was Meta. */
  assert.strictEqual(r.status, 403,
    'a wrong token is an authentication failure, not a missing address');
});

test('a plain GET with no verification parameters is still a 404', async () => {
  /* Echoing to anything that asks would make this an open redirect of
     sorts; only a real verification attempt gets an answer. */
  const r = await request('/api/channels/whatsapp/webhook/agt_does_not_exist', { raw: true });
  assert.strictEqual(r.status, 404);
});

test('Meta\'s free test number is never the one we connect', async () => {
  /* The WABA in the mock offers the test number first and the owner's
     real, verified number second. Connecting the test number looks
     like success and behaves like nothing: no customer can message it,
     so every later question is "why is there no reply". */
  const b = await business('testnumber');
  const res = await connect('whatsapp', b);
  assert.strictEqual(res.status, 200);

  const status = await request(`/api/channels/status/${b.agentId}`, { token: b.token });
  const wa = (status.body.channels || []).find(c => c.id === 'whatsapp');
  assert.ok(wa, 'WhatsApp should be present');
  assert.strictEqual(wa.connected, true);

  /* The connections endpoint is the one that carries the account and
     identifier the owner reads on the Channels page — the status row
     deliberately exposes only a short allow-list of detail keys. */
  const conns = await request(`/api/agents/${b.agentId}/connections`, { token: b.token });
  assert.strictEqual(conns.status, 200, JSON.stringify(conns.body).slice(0, 200));
  const row = (conns.body.connections || []).find(c => c.channel === 'whatsapp');
  assert.ok(row, 'WhatsApp should appear in the connections list');

  const shown = JSON.stringify(row);
  assert.ok(!/Test Number/i.test(shown),
    `the test number must not be what gets connected: ${shown}`);
  assert.ok(!/555 ?012 ?3456/.test(shown),
    `the test number's digits must not be what the owner sees: ${shown}`);
  assert.ok(/415 ?555 ?2020/.test(shown) || /Maria/.test(shown),
    `the owner's own verified number should be the connected one: ${shown}`);
});
