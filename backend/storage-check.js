/* =====================================================================
   storage-check.js — "my number is lost every time I deploy"
   ---------------------------------------------------------------------
   THE REPORT THAT LED HERE: "every time I deploy the modified zip, the
   assigned Telnyx number is lost, so I need to buy a number again and
   again, which wastes money."

   The number was the visible symptom. The cause is larger and much
   worse: the database is a single JSON file, and if it is written
   inside the application folder then on most hosts that folder is
   REBUILT FROM SCRATCH on every deploy. The file goes with it.

   Which means, on every deploy:

     - every business account is deleted
     - every AI employee, with its instructions, is deleted
     - every connected channel, with its Meta tokens, is deleted
     - every conversation and CRM record is deleted
     - every record of a purchased phone number is deleted
       (the number itself survives, still billed, now orphaned)
     - every payment and plan is deleted

   A product that does that cannot take a paying customer. One deploy
   and they are gone — not logged out, GONE — and no apology recovers
   their order history.

   This is also why the repository ships a render.yaml that attaches a
   persistent disk and points DB_FILE at it. But a service created by
   hand in the dashboard, or moved to a plan that does not support
   disks, silently loses that arrangement. Silently is the problem. So
   the server checks at startup and says so, unmissably, every time.
===================================================================== */

const fs = require('fs');
const path = require('path');

/* Hosts that rebuild the filesystem on deploy, identified by the
   environment variables they set for themselves. */
function hostingPlatform(env = process.env) {
  if (env.RENDER || env.RENDER_SERVICE_ID) return 'Render';
  if (env.DYNO) return 'Heroku';
  if (env.RAILWAY_ENVIRONMENT) return 'Railway';
  if (env.FLY_APP_NAME) return 'Fly.io';
  if (env.VERCEL) return 'Vercel';
  return null;
}

/* Is this path inside the application's own folder — the part that gets
   replaced on deploy — rather than on a mounted volume that survives? */
function isInsideAppFolder(dbPath, appRoot = path.join(__dirname)) {
  const resolved = path.resolve(dbPath);
  const root = path.resolve(appRoot);
  return resolved === root || resolved.startsWith(root + path.sep);
}

/* The paths hosts mount a persistent disk at. A database on one of
   these survives a deploy. */
const DURABLE_HINTS = ['/var/data', '/data', '/mnt', '/persistent', '/storage'];

function looksDurable(dbPath) {
  const resolved = path.resolve(dbPath);
  return DURABLE_HINTS.some(h => resolved === h || resolved.startsWith(h + path.sep));
}

/**
 * Works out whether this deployment will lose its data, and explains it
 * in the words the person reading the log needs.
 */
function assess({ env = process.env, appRoot = path.join(__dirname) } = {}) {
  const dbPath = env.DB_FILE || path.join(appRoot, 'data', 'db.json');
  const platform = hostingPlatform(env);
  const durable = looksDurable(dbPath);
  const inApp = isInsideAppFolder(dbPath, appRoot);

  /* Running on a developer's own machine: the folder is not rebuilt, so
     there is nothing to warn about. */
  if (!platform) {
    return { ok: true, local: true, dbPath, platform: null, durable, message: null };
  }

  if (durable) {
    return {
      ok: true, local: false, dbPath, platform, durable: true,
      message: `[storage] Database on ${dbPath} — this survives a deploy.`,
    };
  }

  /* Hosted, and the database is somewhere that gets replaced. */
  const lines = [
    '',
    '='.repeat(72),
    `  DATA LOSS WARNING — every deploy will DELETE every account.`,
    '='.repeat(72),
    '',
    `  The database is at:  ${dbPath}`,
    `  Running on:          ${platform}`,
    '',
    inApp
      ? '  That path is inside the application folder, which this host rebuilds'
      : '  That path is not on a disk that survives a deploy,',
    inApp
      ? '  from scratch on every deploy. The file is deleted with it.'
      : '  so it is deleted when the service is redeployed or restarted.',
    '',
    '  On the next deploy you will lose:',
    '    - every business account and password',
    '    - every AI employee and its instructions',
    '    - every connected WhatsApp, Instagram and Messenger token',
    '    - every conversation, order and CRM record',
    '    - every payment and plan',
    '    - the record of every phone number you have bought',
    '',
    '  The phone numbers themselves are NOT deleted. They stay on your',
    '  Telnyx account and keep being billed every month, attached to',
    '  nothing. That is why a number seems to be "lost" on each deploy',
    '  and why buying another one each time quietly adds up.',
    '',
    '  (This server now reuses a number your Telnyx account already owns',
    '   before buying a new one, so the money leak is stopped. The data',
    '   loss is not — only a durable database fixes that.)',
    '',
    '  TO FIX IT:',
    platform === 'Render'
      ? '    Render: the free plan has no persistent disk. Move the service to'
      : '    Attach a persistent volume to this service, then set DB_FILE to a',
    platform === 'Render'
      ? '    Starter, add a 1GB disk mounted at /var/data, and set'
      : '    path on that volume.',
    platform === 'Render'
      ? '    DB_FILE=/var/data/db.json. A paid instance also never sleeps,'
      : null,
    platform === 'Render'
      ? '    which separately fixes calls not being answered after an idle'
      : null,
    platform === 'Render'
      ? '    period. See COMPLETE-MANUAL.md, "Making your data survive".'
      : null,
    '',
    '  UNTIL THEN: download a backup from the admin panel before every',
    '  deploy, and restore it afterwards. See the manual.',
    '',
    '='.repeat(72),
    '',
  ].filter(l => l !== null);

  return {
    ok: false,
    local: false,
    dbPath,
    platform,
    durable: false,
    insideAppFolder: inApp,
    message: lines.join('\n'),
  };
}

/* Printed at startup. Deliberately not silenceable: a warning nobody
   sees is how this went unnoticed in the first place. */
function report({ env = process.env, appRoot = path.join(__dirname), log = console } = {}) {
  const verdict = assess({ env, appRoot });
  if (verdict.message) {
    if (verdict.ok) log.log(verdict.message);
    else log.error(verdict.message);
  }
  return verdict;
}

/* Surfaced on /health and in the admin panel, so the risk is visible
   somewhere other than a log nobody scrolls back through. */
function healthSummary({ env = process.env, appRoot = path.join(__dirname) } = {}) {
  const v = assess({ env, appRoot });
  let sizeBytes = null;
  try { sizeBytes = fs.statSync(v.dbPath).size; } catch { /* not created yet */ }
  return {
    durable: v.ok,
    local: !!v.local,
    platform: v.platform,
    path: v.dbPath,
    sizeBytes,
    warning: v.ok ? null
      : 'The database is on storage that is erased when this service is redeployed. '
        + 'Every account will be lost on the next deploy.',
  };
}

module.exports = { assess, report, healthSummary, hostingPlatform, isInsideAppFolder, looksDurable };
