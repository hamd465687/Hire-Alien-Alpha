/* =====================================================================
   backup-restore.test.js — not losing everything on the next deploy
   ---------------------------------------------------------------------
   The proper fix for a database that does not survive a deploy is a
   durable disk, which needs a paid plan. Until that happens there has
   to be a way to not lose every account, so the whole database can be
   downloaded before a deploy and put back after.

   It is a stopgap. The tests that matter most here are the ones about
   REFUSING a bad restore, because a restore overwrites everything: a
   restore that accepts a truncated or wrong-shaped file turns a
   recoverable situation into a permanent one.
===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');

const PORT = 4958;
const ADMIN_KEY = 'backuprestoreadminkey_abcdefghijklmnop';
const DB_FILE = path.join(os.tmpdir(), `backup-restore-${process.pid}.json`);

let child;

function request(pathname, { method = 'GET', token, body, admin, raw } = {}) {
  return new Promise((resolve) => {
    let data = null;
    const headers = {
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(admin ? { 'x-admin-key': ADMIN_KEY } : {}),
    };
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
      JWT_SECRET: 'backuprestorejwt_'.repeat(3),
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
  for (const f of [DB_FILE, DB_FILE + '.before-restore', DB_FILE + '.restoring']) {
    try { fs.unlinkSync(f); } catch { /* gone */ }
  }
});

async function signup(tag) {
  const r = await request('/api/auth/signup', {
    method: 'POST',
    body: { name: tag, company: tag + ' Ltd', email: `${tag}_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x' },
  });
  assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  return { token: r.body.token, email: r.body.user ? r.body.user.email : null };
}

test('the backup contains the real accounts and downloads as a file', async () => {
  await signup('bk1');

  const r = await request('/api/admin/backup', { admin: true });
  assert.strictEqual(r.status, 200, `the backup should download: ${JSON.stringify(r.body).slice(0, 200)}`);
  assert.match(String(r.headers['content-disposition'] || ''), /attachment; filename=/,
    'it must arrive as a file to save, not as text on screen');
  assert.match(String(r.headers['content-disposition'] || ''), /hirealien-backup-/,
    'and be named so several backups can be told apart');

  const parsed = typeof r.body === 'object' ? r.body : JSON.parse(r.text);
  assert.ok(Array.isArray(parsed.users) && parsed.users.length >= 1,
    'the accounts must actually be in the backup');
});

test('the backup is a faithful copy of the data, not a re-interpretation', async () => {
  /* A backup that is this server's re-serialisation of the data could
     quietly drop a field it does not know about, and a backup missing
     a field is only discovered on the day it is restored.

     THIS WAS A BYTE-FOR-BYTE COMPARISON, and the admin audit trail
     broke it for a legitimate reason: taking a backup is itself an
     admin action, so an entry is appended to the database AFTER the
     response has been sent. The file on disk therefore has one more
     audit entry than the download — which is correct on both sides.

     So the comparison is now over everything EXCEPT that log. The
     intent is unchanged: whatever the server holds must come back
     verbatim, field for field. */
  await signup('bk2');
  const r = await request('/api/admin/backup', { admin: true });

  const downloaded = JSON.parse(r.text);
  const onDisk = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
  delete downloaded.adminActions;
  delete onDisk.adminActions;

  assert.deepStrictEqual(downloaded, onDisk,
    'the download must contain everything the server holds, unaltered');

  /* And it must be the real thing rather than a summary: the accounts
     themselves have to be in it. */
  assert.ok(Array.isArray(downloaded.users) && downloaded.users.length >= 1,
    'the accounts must actually be present');
});

test('a restore brings back accounts that were lost', async () => {
  /* The scenario: deploy wiped the database, and the owner has
     yesterday's backup. */
  const before = await signup('bk3');
  const backup = await request('/api/admin/backup', { admin: true });
  const snapshot = backup.text;

  /* THE DEPLOY HAPPENS: EVERYTHING IS GONE.

     Simulated by writing the file from OUTSIDE the server process, and
     that is why this test was intermittently failing — roughly one run
     in two. The server holds the database parsed in memory and writes
     the whole file; if any write was still queued when the wipe landed
     — an audit entry, a usage counter — it would be flushed afterwards
     and put the accounts straight back. The test then found the account
     still working and failed on the line below.

     Worth being clear about what that does and does not mean. It is NOT
     the restore being unreliable: a real restore goes through the admin
     endpoint, which writes through the server and invalidates its cache
     in the same step. And a real deploy does not edit this file — it
     destroys the filesystem and starts a new process, so there is
     nothing queued to clobber anything.

     What it does mean is that writing this file from outside a running
     server is unsafe, which is worth knowing and is why the restore is
     an endpoint rather than a documented "just replace the file".

     So the wipe is repeated until it actually takes effect, rather than
     assumed to have worked after a fixed delay. */
  let wiped = false;
  for (let attempt = 0; attempt < 25 && !wiped; attempt++) {
    fs.writeFileSync(DB_FILE, JSON.stringify({ users: [], agents: [] }, null, 2));
    await sleep(120);
    const check = await request('/api/auth/me', { token: before.token });
    wiped = check.status !== 200;
  }

  /* The old account cannot log in any more, because it no longer
     exists. Proven rather than assumed. */
  assert.ok(wiped, 'the database should have been wiped for this test to mean anything');

  const restored = await request('/api/admin/restore', { method: 'POST', admin: true, raw: snapshot });
  assert.strictEqual(restored.status, 200, `the restore should succeed: ${JSON.stringify(restored.body)}`);
  assert.ok(restored.body.restored.users >= 1, 'it should report what came back');

  /* And the account works again — the read cache must not be serving
     the wiped version. */
  const again = await request('/api/auth/me', { token: before.token });
  assert.strictEqual(again.status, 200,
    'the restored account must work immediately, with no stale cached copy in the way');
});

test('a restore keeps the database it replaced', async () => {
  /* If the file being restored turns out to be wrong, the live data
     must not already be gone. */
  await signup('bk4');
  const backup = await request('/api/admin/backup', { admin: true });

  await request('/api/admin/restore', { method: 'POST', admin: true, raw: backup.text });
  assert.ok(fs.existsSync(DB_FILE + '.before-restore'),
    'the replaced database must be kept, in case the restore was a mistake');
});

test('A TRUNCATED BACKUP IS REFUSED, and nothing is changed', async () => {
  /* The most dangerous input here. A half-downloaded file that was
     accepted would destroy the live data and restore nothing. */
  const user = await signup('bk5');
  const good = await request('/api/admin/backup', { admin: true });
  const truncated = good.text.slice(0, Math.floor(good.text.length / 2));

  const r = await request('/api/admin/restore', { method: 'POST', admin: true, raw: truncated });
  assert.ok(r.status >= 400, `a truncated file must be refused, got ${r.status}`);

  /* And the live account still works. */
  const me = await request('/api/auth/me', { token: user.token });
  assert.strictEqual(me.status, 200, 'the refused restore must have changed nothing');
});

test('a file that is not a backup at all is refused', async () => {
  const user = await signup('bk6');

  for (const bad of ['{}', '[]', '{"hello":"world"}', '{"users":"not an array"}', 'null']) {
    const r = await request('/api/admin/restore', { method: 'POST', admin: true, raw: bad });
    assert.ok(r.status >= 400, `"${bad}" must be refused, got ${r.status}`);
    assert.match(JSON.stringify(r.body), /backup|accounts|could not be read/i, 'and say why in plain words, not "something went wrong on our end"');
  }

  const me = await request('/api/auth/me', { token: user.token });
  assert.strictEqual(me.status, 200, 'none of those may have touched the live data');
});

test('backup and restore both require the admin key', async () => {
  /* A backup is every account and every Meta token in one file. An
     unauthenticated download of it would be the worst possible leak,
     and an unauthenticated restore would let anyone replace everything. */
  const b = await request('/api/admin/backup');
  assert.ok([401, 403].includes(b.status), `an unauthenticated backup must be refused, got ${b.status}`);

  const r = await request('/api/admin/restore', { method: 'POST', raw: '{"users":[],"agents":[]}' });
  assert.ok([401, 403].includes(r.status), `an unauthenticated restore must be refused, got ${r.status}`);
});

test('the admin panel can see whether the data is safe', async () => {
  const r = await request('/api/admin/storage', { admin: true });
  assert.strictEqual(r.status, 200);
  assert.ok('durable' in r.body, 'it must report whether the database survives a deploy');
  assert.ok('path' in r.body, 'and where it is, so the owner can check it themselves');
});

test('A REAL-SIZED BACKUP IS ACCEPTED, not refused as too large', async () => {
  /* THE BUG THIS CATCHES WAS INVISIBLE BECAUSE TEST DATABASES ARE TINY.

     The global body limit on this server is 200kb — deliberately small,
     as protection against someone posting huge bodies. A real backup is
     megabytes: the measured example of a few months of one busy shop
     was 7MB. So every genuine restore would have been refused as too
     large, while every test passed, because the database under test is
     a few kilobytes.

     This restores a backup padded to several megabytes, which is the
     size the owner will actually be handling. */
  const user = await signup('bksize');
  const backup = await request('/api/admin/backup', { admin: true });
  const parsed = JSON.parse(backup.text);

  /* Padded with realistic content — call transcripts, which is what
     makes a real database big. */
  if (!parsed.voice) parsed.voice = { connections: [], calls: [] };
  if (!parsed.voice.calls) parsed.voice.calls = [];
  for (let i = 0; i < 4000; i++) {
    parsed.voice.calls.push({
      call_id: `call_size_${i}`, business_id: 'biz', agent_id: 'agt',
      status: 'completed', start_time: new Date().toISOString(), duration_seconds: 71,
      transcript: [
        { role: 'user', text: 'I would like a large pepperoni pizza delivered to twelve Jinnah Road please.' },
        { role: 'assistant', text: 'Certainly, one large pepperoni to twelve Jinnah Road. That is sixteen fifty.' },
      ],
    });
  }

  const payload = JSON.stringify(parsed, null, 2);
  const megabytes = Buffer.byteLength(payload) / 1048576;
  assert.ok(megabytes > 2,
    `this test is meaningless unless the payload is realistically large, got ${megabytes.toFixed(1)}MB`);

  const r = await request('/api/admin/restore', { method: 'POST', admin: true, raw: payload });
  assert.strictEqual(r.status, 200,
    `a ${megabytes.toFixed(1)}MB backup must be accepted — this is the normal size of a real one. `
    + `Got ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
  assert.ok(r.body.restored.calls >= 4000, 'and all of it must be restored');

  /* The account still works afterwards. */
  const me = await request('/api/auth/me', { token: user.token });
  assert.strictEqual(me.status, 200);
});
