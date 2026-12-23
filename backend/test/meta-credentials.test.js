/* =====================================================================
   meta-credentials.test.js — catching a mismatched app secret
   ---------------------------------------------------------------------
   A customer went all the way through Meta's login and permission
   screens and then got:

       Meta could not connect
       Error validating client secret

   Nothing could have warned them. Every setting was present, so every
   check passed; META_APP_SECRET simply came from a different Meta app
   than META_APP_ID, and only Meta can know that.

   Meta will answer the question directly — an app access token needs
   the two values and no user — so the check now asks, and these tests
   stand a mock in Meta's place to prove both answers are handled: the
   refusal that names the cause, and the acceptance that names the app.
===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');

const PORT = 4971;
const GRAPH = 4972;
const ADMIN_KEY = 'meta_cred_test_key_' + 'm'.repeat(28);

/* The pair the mock considers genuine. Anything else is refused the way
   Meta refuses it, with Meta's own wording. */
const GOOD_ID = '1234567890123456';
const GOOD_SECRET = 'realsecret_aaaaaaaaaaaaaaaaaaaaaa';

let graph, site, children = [];

function startGraph() {
  graph = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

    if (u.pathname === '/oauth/access_token') {
      const id = u.searchParams.get('client_id');
      const secret = u.searchParams.get('client_secret');

      if (id !== GOOD_ID) {
        return send(400, { error: { message: 'Error validating application. Cannot get application info due to a system error.', type: 'OAuthException', code: 101 } });
      }
      if (secret !== GOOD_SECRET) {
        /* Meta's real wording for this case, verbatim — people search
           for it, so the check must not paraphrase it away. */
        return send(400, { error: { message: 'Error validating client secret.', type: 'OAuthException', code: 1 } });
      }
      return send(200, { access_token: `${GOOD_ID}|appsecrettoken`, token_type: 'bearer' });
    }

    if (u.pathname === `/${GOOD_ID}`) {
      return send(200, { id: GOOD_ID, name: 'Hire Alien Production' });
    }
    return send(404, { error: { message: 'Unknown path ' + u.pathname } });
  });
  return new Promise(r => graph.listen(GRAPH, '127.0.0.1', r));
}

function request(pathname, { adminKey, port } = {}) {
  return new Promise((resolve) => {
    const r = http.request({
      host: '127.0.0.1', port, path: pathname, method: 'GET',
      headers: { 'Content-Type': 'application/json', ...(adminKey ? { 'X-Admin-Key': adminKey } : {}) },
    }, (res) => {
      let b = ''; res.on('data', d => b += d);
      res.on('end', () => { let p; try { p = JSON.parse(b); } catch { p = b.slice(0, 400); } resolve({ status: res.statusCode, body: p }); });
    });
    r.on('error', e => resolve({ status: 0, body: { error: e.message } }));
    r.end();
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* A server per scenario, because the thing under test is an
   environment variable and there is no way to change one in a running
   process from outside it. */
async function serverWith(env, port) {
  const DB_FILE = path.join(os.tmpdir(), `meta-cred-${port}-${process.pid}.json`);
  const child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(port), DB_FILE, NODE_ENV: 'production',
      JWT_SECRET: 'metacredtestsecret_'.repeat(2),
      ADMIN_KEY,
      META_GRAPH_BASE: `http://127.0.0.1:${GRAPH}`,
      META_APP_ID: GOOD_ID,
      META_CONFIG_ID: '999',
      META_WEBHOOK_VERIFY_TOKEN: 'verify',
      WHATSAPP_TOKEN_KEY: 'b'.repeat(64),
      PUBLIC_BACKEND_URL: site,
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.resume(); child.stderr.resume();
  children.push({ child, DB_FILE });

  for (let i = 0; i < 80; i++) {
    const r = await request('/health', { port });
    if (r.status === 200) return child;
    await sleep(250);
  }
  throw new Error('server on ' + port + ' did not start');
}

before(async () => {
  await startGraph();
  const s = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"ok":true}'); });
  const sp = await new Promise(r => s.listen(0, '127.0.0.1', () => r(s.address().port)));
  site = `http://127.0.0.1:${sp}`;
  children.push({ close: () => s.close() });
  global.__siteServer = s;
});

after(() => {
  for (const c of children) {
    if (c.child) c.child.kill('SIGKILL');
    if (c.DB_FILE) { try { fs.unlinkSync(c.DB_FILE); } catch { /* gone */ } }
  }
  if (global.__siteServer) global.__siteServer.close();
  if (graph) graph.close();
});

function findCheck(body, pattern) {
  return (body.checks || []).find(c => pattern.test(c.name));
}

test('a secret from the wrong app is caught, and the message says which value to fix', async () => {
  const port = PORT;
  await serverWith({ META_APP_SECRET: 'secret_from_a_different_app_xxxx' }, port);

  const r = await request('/api/admin/meta/selfcheck', { adminKey: ADMIN_KEY, port });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body).slice(0, 200));

  const check = findCheck(r.body, /same Meta app/i);
  assert.ok(check, 'the self-check must ask Meta whether the pair is valid');
  assert.strictEqual(check.ok, false, 'a mismatched secret must not pass');

  /* Meta's own words are kept so the owner can match them to what they
     saw on screen. */
  assert.match(check.fix, /client secret/i);
  /* And the cause is named, which Meta's wording never does. */
  assert.match(check.fix, /META_APP_SECRET/);
  assert.match(check.fix, /META_APP_ID/);
  /* The two ways people get this wrong. */
  assert.match(check.fix, /Client token/i, 'the Client token confusion must be called out');
  assert.match(check.fix, /reset/i, 'resetting the secret invalidates the old one — say so');

  assert.strictEqual(r.body.ready, false, 'the page must not report ready with a bad secret');
});

test('a matching pair passes, and Meta names the app back', async () => {
  const port = PORT + 10;
  await serverWith({ META_APP_SECRET: GOOD_SECRET }, port);

  const r = await request('/api/admin/meta/selfcheck', { adminKey: ADMIN_KEY, port });
  assert.strictEqual(r.status, 200);

  const check = findCheck(r.body, /same Meta app/i);
  assert.ok(check, 'the check must be present whether it passes or fails');
  assert.strictEqual(check.ok, true, `a valid pair must pass: ${check.fix}`);

  /* Naming the app is how someone with two similarly named Meta apps
     notices they configured the wrong one. */
  assert.match(check.note || '', /Hire Alien Production/,
    'a passing check should name the app, so the wrong-app case is visible');
});

test('a wrong app id is reported as the app id, not the secret', async () => {
  const port = PORT + 20;
  await serverWith({ META_APP_ID: '9999999999', META_APP_SECRET: GOOD_SECRET }, port);

  const r = await request('/api/admin/meta/selfcheck', { adminKey: ADMIN_KEY, port });
  const check = findCheck(r.body, /same Meta app/i);
  assert.strictEqual(check.ok, false);
  /* Sending someone to re-copy the secret when the id is wrong wastes
     the one thing they have least of: patience with this screen. */
  assert.ok(!/Client token/i.test(check.fix),
    'a bad app id must not be explained as a secret problem');
  assert.match(check.fix, /rejected these credentials|validating application/i);
});

test('the check is skipped, not failed, when there is nothing to check', async () => {
  const port = PORT + 30;
  await serverWith({ META_APP_SECRET: '' }, port);

  const r = await request('/api/admin/meta/selfcheck', { adminKey: ADMIN_KEY, port });
  const missing = findCheck(r.body, /META_APP_SECRET is set/i);
  assert.strictEqual(missing.ok, false, 'an unset secret is already reported by its own check');

  /* Asking Meta about a blank secret would add a second failure saying
     the same thing in worse words. */
  const pair = findCheck(r.body, /same Meta app/i);
  assert.ok(pair === undefined || pair.ok === true,
    'with no secret to test, the pair check must not pile on a second failure');
});
