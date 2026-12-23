/* =====================================================================
   storage-durability.test.js — the deploy that deletes every account
   ---------------------------------------------------------------------
   The owner noticed their phone number disappearing after each deploy.
   The number was the visible symptom of something much worse: the
   database is a JSON file, and if it sits inside the application folder
   then on most hosts that folder is rebuilt from scratch on every
   deploy and the file goes with it.

   So on each deploy, every account, every connected Meta token, every
   conversation, every payment, and the record of every purchased number
   is deleted. A product cannot take a paying customer in that state.

   The repository ships a render.yaml that attaches a persistent disk
   and points DB_FILE at it — but a service created by hand in the
   dashboard, or on a plan with no disks available, quietly loses that
   arrangement. Quietly is the whole problem, so the server now says so
   at startup, every time, and these tests hold it to that.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');

const storage = require('../storage-check');

const APP_ROOT = '/opt/render/project/src/backend';

test('a database inside the app folder on a host is reported as DOOMED', async () => {
  /* The exact situation the owner is in: no DB_FILE set, so the file
     lands in the application folder, which the host replaces. */
  const v = storage.assess({
    env: { RENDER: 'true' },
    appRoot: APP_ROOT,
  });

  assert.strictEqual(v.ok, false, 'this configuration loses all data on deploy and must not be called ok');
  assert.strictEqual(v.durable, false);
  assert.strictEqual(v.insideAppFolder, true);

  /* And the warning has to be comprehensible to the person reading it,
     not a code. */
  assert.match(v.message, /DATA LOSS/i, 'it must be unmissable');
  assert.match(v.message, /every account/i, 'it must say that accounts are lost, not just "data"');
  assert.match(v.message, /Telnyx/i,
    'it must connect this to the symptom the owner actually noticed — the phone number');
  assert.match(v.message, /still being billed|keep being billed/i,
    'and explain that the numbers keep costing money while answering nobody');
  assert.match(v.message, /\/var\/data/,
    'it must name the fix concretely, not say "use persistent storage"');
});

test('a database on a mounted disk is reported as safe', async () => {
  const v = storage.assess({
    env: { RENDER: 'true', DB_FILE: '/var/data/db.json' },
    appRoot: APP_ROOT,
  });
  assert.strictEqual(v.ok, true, 'a mounted disk survives a deploy and must be recognised');
  assert.strictEqual(v.durable, true);
  assert.match(v.message, /survives a deploy/i);
});

test('the other common mount paths are recognised too', async () => {
  for (const p of ['/data/db.json', '/mnt/disk/db.json', '/persistent/db.json', '/storage/db.json']) {
    const v = storage.assess({ env: { RENDER: 'true', DB_FILE: p }, appRoot: APP_ROOT });
    assert.strictEqual(v.ok, true, `${p} should be treated as durable`);
  }
});

test('a developer\'s own machine is not nagged', async () => {
  /* On a laptop the folder is not rebuilt, so there is nothing to warn
     about, and a warning on every local start would train people to
     ignore it — which is exactly how the real one gets missed. */
  const v = storage.assess({ env: {}, appRoot: APP_ROOT });
  assert.strictEqual(v.ok, true);
  assert.strictEqual(v.local, true);
  assert.strictEqual(v.message, null, 'nothing should be printed locally');
});

test('each host is recognised by its own environment', async () => {
  const cases = [
    [{ RENDER: 'true' }, 'Render'],
    [{ RENDER_SERVICE_ID: 'srv-1' }, 'Render'],
    [{ DYNO: 'web.1' }, 'Heroku'],
    [{ RAILWAY_ENVIRONMENT: 'production' }, 'Railway'],
    [{ FLY_APP_NAME: 'app' }, 'Fly.io'],
    [{ VERCEL: '1' }, 'Vercel'],
  ];
  for (const [env, expected] of cases) {
    assert.strictEqual(storage.hostingPlatform(env), expected);
  }
  assert.strictEqual(storage.hostingPlatform({}), null, 'a plain machine is not a host');
});

test('Render gets Render-specific instructions, including that free has no disk', async () => {
  /* Generic advice would leave the owner where they started. The
     message names the plan, the disk, the mount path and the env var. */
  const v = storage.assess({ env: { RENDER: 'true' }, appRoot: APP_ROOT });
  assert.match(v.message, /free plan has no persistent disk/i,
    'it must say why their current plan cannot do this');
  assert.match(v.message, /Starter/,
    'and which plan can');
  assert.match(v.message, /DB_FILE=\/var\/data\/db\.json/,
    'and the exact setting to add');
  assert.match(v.message, /never sleeps/i,
    'and that paying also fixes calls going unanswered after an idle period');
});

test('the warning mentions the backup stopgap', async () => {
  /* Upgrading costs money and may not happen today. There has to be
     something to do in the meantime. */
  const v = storage.assess({ env: { RENDER: 'true' }, appRoot: APP_ROOT });
  assert.match(v.message, /backup/i, 'it must point at the backup route as a stopgap');
});

test('the health summary reports the risk in a form a screen can show', async () => {
  /* A warning only in the startup log is a warning nobody sees again
     after the first minute. */
  const s = storage.healthSummary({ env: { RENDER: 'true' }, appRoot: APP_ROOT });
  assert.strictEqual(s.durable, false);
  assert.strictEqual(s.platform, 'Render');
  assert.ok(s.warning && /lost on the next deploy/i.test(s.warning),
    `the warning must be plain: ${s.warning}`);

  const safe = storage.healthSummary({ env: { RENDER: 'true', DB_FILE: '/var/data/db.json' }, appRoot: APP_ROOT });
  assert.strictEqual(safe.durable, true);
  assert.strictEqual(safe.warning, null, 'no warning when the data is actually safe');
});

test('a path that merely CONTAINS a durable-looking name is not trusted', async () => {
  /* /opt/app/var/data/db.json is inside the app folder despite reading
     like a mount point. Getting this wrong would produce a confident
     all-clear on a deployment that loses everything. */
  const v = storage.assess({
    env: { RENDER: 'true', DB_FILE: path.join(APP_ROOT, 'var', 'data', 'db.json') },
    appRoot: APP_ROOT,
  });
  assert.strictEqual(v.ok, false,
    'a path inside the app folder must not be treated as durable just because it looks like one');
});
