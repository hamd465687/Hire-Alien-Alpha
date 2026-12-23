/* =====================================================================
   admin-security-door.test.js — the admin panel as an actual door
   ---------------------------------------------------------------------
   Behind this key sits every business on the platform: their accounts,
   their customers' conversations, and — through the backup endpoint —
   every Meta access token in one downloadable file. It is the most
   valuable thing in the product, so it is tested as a door that someone
   is trying to get through rather than as a feature.

   The rules come from OWASP, and each test names the one it enforces:

     Information exposure through query strings in a URL
       sensitive values in a URL leak into server logs, Referer
       headers, browser history and shared systems, and the page states
       that "simply using HTTPS does not resolve this vulnerability"

     Authentication / brute force
       constant-time comparison, lockout, and never telling the caller
       anything about why a key was wrong

     Logging and monitoring
       a record of what was done behind the door, which is the
       difference between knowing what leaked and guessing
===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');

const PORT = 4954;
const ADMIN_KEY = 'securitydoorkey_abcdefghijklmnopqrstuvwxyz0123';
const DB_FILE = path.join(os.tmpdir(), `admin-door-${process.pid}.json`);

let child;

function request(pathname, { method = 'GET', adminHeader, raw, body } = {}) {
  return new Promise((resolve) => {
    let data = null;
    const headers = {};
    if (adminHeader) headers['X-Admin-Key'] = adminHeader;
    if (raw !== undefined) { data = raw; headers['Content-Type'] = 'application/json'; }
    else if (body !== undefined) { data = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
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
  child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT), DB_FILE, NODE_ENV: 'production',
      JWT_SECRET: 'admindoorjwt_'.repeat(4),
      ADMIN_KEY,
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
  for (const f of [DB_FILE, DB_FILE + '.before-restore']) {
    try { fs.unlinkSync(f); } catch { /* gone */ }
  }
});

/* ---------------------------------------------------------------------
   THE KEY MUST NEVER TRAVEL IN A URL
--------------------------------------------------------------------- */

test('THE KEY IS REFUSED IN THE QUERY STRING, even when it is correct', async () => {
  /* OWASP: a sensitive value in a URL is exposed through server logs,
     Referer headers, browser history and shared systems, and HTTPS does
     not change that. The hosting platform logs every request line, so
     accepting this would write the key to every business account into
     a log that support staff can read.

     The correct key is used deliberately: the point is that the
     LOCATION is refused, not that the value was wrong. */
  const r = await request(`/api/admin/overview?key=${encodeURIComponent(ADMIN_KEY)}`);
  assert.strictEqual(r.status, 401,
    'the right key in the wrong place must still be refused — otherwise it ends up in the platform log');
});

test('the Safepay check is behind the same door, not a weaker one of its own', async () => {
  /* It had its own copy of the authorisation: it accepted the key in
     the query string AND compared it with !==, which leaks the key one
     character at a time through response timing. A second, weaker door
     into the same house is worth less than no second door. */
  const viaUrl = await request(`/api/billing/safepay/selfcheck?key=${encodeURIComponent(ADMIN_KEY)}`);
  assert.strictEqual(viaUrl.status, 401, 'the query-string route must be closed here too');

  const viaHeader = await request('/api/billing/safepay/selfcheck', { adminHeader: ADMIN_KEY });
  assert.ok(viaHeader.status === 200, `the header must still work: ${viaHeader.status} ${viaHeader.text.slice(0, 120)}`);
});

test('the key works in the header', async () => {
  const r = await request('/api/admin/overview', { adminHeader: ADMIN_KEY });
  assert.strictEqual(r.status, 200, `the documented way in must work: ${r.text.slice(0, 160)}`);
});

/* ---------------------------------------------------------------------
   WHAT A WRONG KEY LEARNS: NOTHING
--------------------------------------------------------------------- */

test('a wrong key is told nothing about why', async () => {
  /* Any hint — too short, close, wrong character — turns guessing into
     a guided search. */
  const r = await request('/api/admin/overview', { adminHeader: 'wrong-but-the-right-length-aaaaaaaaaaaaaaa' });
  assert.strictEqual(r.status, 401);
  const said = JSON.stringify(r.body).toLowerCase();
  for (const leak of ['short', 'length', 'close', 'character', 'expected', 'correct key']) {
    assert.ok(!said.includes(leak), `the refusal must not mention "${leak}": ${said}`);
  }
});

/* ---------------------------------------------------------------------
   NOTHING BEHIND THE DOOR MAY BE CACHED
--------------------------------------------------------------------- */

test('admin responses are marked never to be stored', async () => {
  /* These responses hold every business's details, and the backup holds
     every Meta token. Without an explicit instruction a browser, CDN or
     proxy may keep a copy — and on a shared computer the next person
     reaches it with the back button, having never had the key. */
  const r = await request('/api/admin/overview', { adminHeader: ADMIN_KEY });
  const cc = String(r.headers['cache-control'] || '');
  assert.match(cc, /no-store/, `admin data must not be stored anywhere: got "${cc}"`);
  assert.match(cc, /private/, 'and must never be held by a shared cache');
  assert.match(String(r.headers['x-robots-tag'] || ''), /noindex/,
    'an admin surface must not be indexed if a URL ever escapes');
});

test('the backup download is marked never to be stored', async () => {
  /* The single most sensitive response in the product. */
  const r = await request('/api/admin/backup', { adminHeader: ADMIN_KEY });
  assert.strictEqual(r.status, 200);
  assert.match(String(r.headers['cache-control'] || ''), /no-store/,
    'a file containing every account and token must not be cached');
});

/* ---------------------------------------------------------------------
   THE AUDIT TRAIL
--------------------------------------------------------------------- */

test('taking a backup is recorded', async () => {
  /* If the key leaks, this is the difference between knowing what was
     taken and when, and having no idea. */
  await request('/api/admin/backup', { adminHeader: ADMIN_KEY });

  let audit = null;
  for (let i = 0; i < 30; i++) {
    audit = await request('/api/admin/audit', { adminHeader: ADMIN_KEY });
    if (/backup/.test(JSON.stringify(audit.body || {}))) break;
    await sleep(100);
  }
  assert.strictEqual(audit.status, 200);
  const actions = (audit.body && audit.body.actions) || [];
  const row = actions.find(a => /backup/.test(a.action));
  assert.ok(row, `the backup must leave a record: ${JSON.stringify(actions).slice(0, 300)}`);
  assert.ok(row.at, 'with a timestamp');
  assert.strictEqual(row.ok, true, 'and whether it succeeded');
});

test('a restore is recorded', async () => {
  const backup = await request('/api/admin/backup', { adminHeader: ADMIN_KEY });
  await request('/api/admin/restore', { method: 'POST', adminHeader: ADMIN_KEY, raw: backup.text });

  let actions = [];
  for (let i = 0; i < 30; i++) {
    const audit = await request('/api/admin/audit', { adminHeader: ADMIN_KEY });
    actions = (audit.body && audit.body.actions) || [];
    if (actions.some(a => /restore/.test(a.action))) break;
    await sleep(100);
  }
  assert.ok(actions.some(a => /restore/.test(a.action)),
    'replacing every account on the platform must leave a record');
});

test('THE AUDIT TRAIL DOES NOT STORE RAW NETWORK ADDRESSES', async () => {
  /* A network address is personal data. The only question this log has
     to answer is whether two entries came from the same place, and a
     truncated hash answers it without keeping an identifier for every
     visit. */
  await request('/api/admin/backup', { adminHeader: ADMIN_KEY });
  await sleep(400);

  const raw = fs.readFileSync(DB_FILE, 'utf-8');
  const actions = JSON.parse(raw).adminActions || [];
  assert.ok(actions.length, 'there should be entries by now');

  for (const a of actions) {
    assert.ok(!('ip' in a), 'no raw address field may be stored');
    if (a.origin) {
      assert.match(a.origin, /^[0-9a-f]{12}$/, `origin must be a short hash, got "${a.origin}"`);
    }
  }
  /* And the loopback address the tests come from must not appear
     anywhere in the stored entries. */
  assert.ok(!JSON.stringify(actions).includes('127.0.0.1'),
    'the raw address must not be recoverable from the log');
});

test('the audit trail itself needs the key', async () => {
  const r = await request('/api/admin/audit');
  assert.ok([401, 403].includes(r.status),
    'a log of admin activity is itself sensitive and must be behind the door');
});

test('reading the overview is not logged, but changing something is', async () => {
  /* A log that records every page view buries the entries that matter.
     Only what changes something, or removes data, is kept. */
  const before = await request('/api/admin/audit', { adminHeader: ADMIN_KEY });
  const countBefore = ((before.body && before.body.actions) || []).length;

  for (let i = 0; i < 3; i++) await request('/api/admin/overview', { adminHeader: ADMIN_KEY });
  await sleep(400);

  const after = await request('/api/admin/audit', { adminHeader: ADMIN_KEY });
  const countAfter = ((after.body && after.body.actions) || []).length;
  assert.strictEqual(countAfter, countBefore,
    'plain reads of the dashboard should not fill the log and bury the real entries');
});

/* ---------------------------------------------------------------------
   THE DOOR MUST NOT OPEN WITHOUT A KEY AT ALL
--------------------------------------------------------------------- */

test('every admin route is behind the key, not just the obvious ones', async () => {
  /* A single route mounted outside the gate would make the whole door
     decorative. */
  const routes = [
    ['GET', '/api/admin/overview'],
    ['GET', '/api/admin/backup'],
    ['GET', '/api/admin/storage'],
    ['GET', '/api/admin/audit'],
    ['POST', '/api/admin/restore'],
  ];
  for (const [method, p] of routes) {
    const r = await request(p, { method, raw: method === 'POST' ? '{"users":[],"agents":[]}' : undefined });
    assert.ok([401, 403].includes(r.status),
      `${method} ${p} answered ${r.status} with no key — it must be refused`);
  }
});

test('whether the panel is switched on can be asked without the key', async () => {
  /* The one deliberate exception: the login screen needs to know
     whether to show a key box or an explanation, and that answer
     reveals nothing. */
  const r = await request('/api/admin/status');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(typeof r.body.configured, 'boolean');
  assert.ok(!JSON.stringify(r.body).includes(ADMIN_KEY), 'and it must never echo the key itself');
});

/* ---------------------------------------------------------------------
   THE LOCKOUT — DELIBERATELY LAST IN THIS FILE

   It locks this address out for fifteen minutes, so any test placed
   after it would be answered 429 regardless of its key. That is the
   lockout working, but it would read as nine unrelated failures. The
   first run of this file taught me that the hard way.
--------------------------------------------------------------------- */
test('repeated wrong keys lock the address out', async () => {
  /* Without this, a long key is still only as strong as the number of
     guesses allowed per second. An earlier version reset the counter on
     every miss, so it looked like rate limiting and never triggered. */
  let locked = false;
  for (let i = 0; i < 12; i++) {
    const r = await request('/api/admin/overview', { adminHeader: `guess-number-${i}-aaaaaaaaaaaaaaaaaaaaaaa` });
    if (r.status === 429) { locked = true; break; }
  }
  assert.ok(locked, 'repeated failures must eventually be locked out, not answered forever');

  /* And the lockout says how long, so a locked-out owner is not left
     wondering whether the panel is broken. */
  const after = await request('/api/admin/overview', { adminHeader: 'another-guess-aaaaaaaaaaaaaaaaaaaaaaaaa' });
  assert.strictEqual(after.status, 429);
  assert.match(JSON.stringify(after.body), /minute/i, 'it should say how long the wait is');
});

/* ---------------------------------------------------------------------
   A BAD REQUEST IS ANSWERED AS A BAD REQUEST
--------------------------------------------------------------------- */

test('malformed JSON is a 400, not a 500 blaming the server', async () => {
  /* FOUND BY A SMOKE TEST OF THE REAL SURFACE, not by a unit test —
     because every unit test sends well-formed JSON.

     This used to answer 500 "Something went wrong on our end. Please
     try again." Three things wrong with that: the same body will fail
     identically every time, so trying again is useless advice; it
     blames this server for a request it could not parse; and it records
     a SERVER error for ordinary client noise, so anything watching for
     5xx is drowned in events that mean nothing is wrong. */
  const r = await new Promise((resolve) => {
    const data = '{"email": "x", oops';
    const req = http.request({
      host: '127.0.0.1', port: PORT, path: '/api/auth/login', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
    }, (res) => {
      let b = ''; res.on('data', d => b += d);
      res.on('end', () => { let j; try { j = JSON.parse(b); } catch { j = b; } resolve({ status: res.statusCode, body: j }); });
    });
    req.on('error', e => resolve({ status: 0, body: { error: e.message } }));
    req.write(data); req.end();
  });

  assert.strictEqual(r.status, 400,
    `a body this server cannot parse is the caller's fault, so it must be 400, got ${r.status}`);
  assert.match(JSON.stringify(r.body), /not valid JSON|could not be read/i,
    'and it must say what is actually wrong');
  assert.ok(!/on our end/i.test(JSON.stringify(r.body)),
    'it must not blame the server for a malformed request');

  /* And the server is unharmed. */
  assert.strictEqual((await request('/health')).status, 200, 'the server must still be serving');
});
