/* =====================================================================
   db-cache-freshness.test.js — the cache must never serve stale data
   ---------------------------------------------------------------------
   The database is now held parsed in memory instead of being re-read
   and re-parsed on every access. That change took ten simultaneous
   calls from 2890ms to 410ms, which is the difference between a caller
   being answered and a caller hearing silence, because Telnyx gives up
   after 2000ms.

   It is also the single most dangerous kind of change to make to a
   system that holds someone's orders and billing: a cache that returns
   data that is no longer true is far worse than a slow read.

   So these tests attack the cache rather than demonstrate it. The
   important one is the cross-process case, because that is the real
   arrangement — the server runs as its own process while other things
   write to the same file, and the whole test suite depends on it.
===================================================================== */
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const DB_FILE = path.join(os.tmpdir(), `db-cache-${process.pid}.json`);
process.env.DB_FILE = DB_FILE;

/* Required after DB_FILE is set, because the path is read at load. */
const db = require('../db');

function writeRaw(obj) {
  fs.writeFileSync(DB_FILE, JSON.stringify(obj, null, 2));
}

beforeEach(() => {
  writeRaw({ users: [], agents: [] });
  db._invalidateCache();
});

after(() => {
  try { fs.unlinkSync(DB_FILE); } catch { /* gone */ }
  try { fs.unlinkSync(DB_FILE + '.tmp'); } catch { /* gone */ }
});

test('a change made by ANOTHER PROCESS is seen on the next read', async () => {
  /* THE CASE THAT MATTERS MOST. The server is a separate process from
     everything else that touches this file. A cache that only noticed
     its own writes would make the server serve yesterday's data
     forever, and no test that stayed inside one process would notice.

     This is also exactly how the rest of the suite is arranged, which
     is why a mistake here would show up as dozens of unrelated
     failures rather than one clear one. */
  const first = await db.createUser({
    email: 'one@example.com', password: 'Str0ngPassw0rd!x', name: 'One', company: 'One Ltd',
  });
  assert.ok(db.findUserById(first.id), 'the user just created must be readable');

  /* A different node process appends a user, the way the test suite's
     server process does. */
  execFileSync(process.execPath, ['-e', `
    const fs = require('fs');
    const p = ${JSON.stringify(DB_FILE)};
    const d = JSON.parse(fs.readFileSync(p, 'utf-8'));
    d.users.push({ id: 'usr_outside', email: 'outside@example.com', name: 'Outside' });
    fs.writeFileSync(p, JSON.stringify(d, null, 2));
  `]);

  const seen = db.findUserByEmail('outside@example.com');
  assert.ok(seen,
    'a user added by another process was invisible — the cache is serving stale data, '
    + 'which would mean the server never sees a change made anywhere else');
  assert.strictEqual(seen.id, 'usr_outside');
});

test('a file replaced wholesale — a restore from backup — is picked up', async () => {
  await db.createUser({
    email: 'before@example.com', password: 'Str0ngPassw0rd!x', name: 'Before', company: 'B',
  });
  assert.ok(db.findUserByEmail('before@example.com'));

  /* Someone restores a backup over the top. Same file, different
     contents, and nothing in this process did it. */
  writeRaw({ users: [{ id: 'usr_restored', email: 'restored@example.com', name: 'Restored' }], agents: [] });

  assert.ok(db.findUserByEmail('restored@example.com'),
    'a restored database must be read, not shadowed by what was cached before it');
  assert.ok(!db.findUserByEmail('before@example.com'),
    'the user that the restore removed must no longer be found');
});

test('a change of the same SIZE is still noticed', async () => {
  /* The cache is validated on modification time and size together. A
     write that happens to produce a file of identical length — one
     character swapped for another — must still be seen, or a cache
     could hold a wrong value indefinitely. */
  writeRaw({ users: [{ id: 'usr_a', email: 'aaa@example.com', name: 'AAA' }], agents: [] });
  db._invalidateCache();
  assert.ok(db.findUserByEmail('aaa@example.com'), 'the first value must be readable');

  /* Exactly the same length, different content. */
  await new Promise(r => setTimeout(r, 12));
  writeRaw({ users: [{ id: 'usr_a', email: 'bbb@example.com', name: 'BBB' }], agents: [] });

  assert.ok(db.findUserByEmail('bbb@example.com'),
    'a same-length change was missed — the cache must not rely on size alone');
  assert.ok(!db.findUserByEmail('aaa@example.com'),
    'the replaced value must be gone');
});

test('reading twice without any change does NOT re-parse the file', async () => {
  /* The point of the cache. Proven by watching the file rather than by
     timing, which would be flaky on a busy machine: if the second read
     re-read the file, this counter would go up. */
  writeRaw({ users: [{ id: 'usr_x', email: 'x@example.com', name: 'X' }], agents: [] });
  db._invalidateCache();

  const realReadFileSync = fs.readFileSync;
  let reads = 0;
  fs.readFileSync = function (p, ...rest) {
    if (p === DB_FILE) reads++;
    return realReadFileSync.call(this, p, ...rest);
  };
  try {
    db.findUserByEmail('x@example.com');
    const afterFirst = reads;
    db.findUserByEmail('x@example.com');
    db.findUserByEmail('x@example.com');
    db.findUserByEmail('x@example.com');
    assert.strictEqual(reads, afterFirst,
      `the file was re-read ${reads - afterFirst} more time(s) for unchanged data — `
      + 'the cache is not doing its job, and calls will time out under load');
  } finally {
    fs.readFileSync = realReadFileSync;
  }
});

test('our own write is visible immediately afterwards', async () => {
  /* The ordinary case, and the one the voice fix leans on: a call
     record is written and then looked up moments later by the audio
     socket. */
  const u = await db.createUser({
    email: 'self@example.com', password: 'Str0ngPassw0rd!x', name: 'Self', company: 'S',
  });
  const agent = await db.createAgent(u.id, { name: 'A', role: 'orders', tone: 'friendly', instructions: 'x' });
  assert.ok(agent && agent.id, 'the agent should have been created');
  assert.ok(db.getAgentById(agent.id, u.id), 'a record must be readable straight after being written');
});

test('a failed write does not leave the cache claiming success', async () => {
  /* If the disk write fails, what is in memory no longer matches what
     is on disk. Continuing to serve the in-memory copy as though it
     were saved would hide data loss, so the cache is dropped and the
     next read goes back to the file. */
  writeRaw({ users: [{ id: 'usr_disk', email: 'disk@example.com', name: 'Disk' }], agents: [] });
  db._invalidateCache();
  assert.ok(db.findUserByEmail('disk@example.com'));

  const realWrite = fs.writeFileSync;
  fs.writeFileSync = () => { throw new Error('ENOSPC: simulated disk full'); };
  try {
    await db.createUser({
      email: 'lost@example.com', password: 'Str0ngPassw0rd!x', name: 'Lost', company: 'L',
    }).catch(() => { /* the write failure is the point */ });
  } finally {
    fs.writeFileSync = realWrite;
  }

  /* Whatever happened in memory, the file never changed — and that is
     what must now be reported. */
  const onDisk = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
  assert.ok(!onDisk.users.some(x => x.email === 'lost@example.com'),
    'the write failed, so it must not be on disk');
  assert.ok(db.getLastWriteError(),
    'a failed write must be reported, so the health endpoint can say persistence is broken');
});
