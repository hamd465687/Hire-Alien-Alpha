/* =====================================================================
   preflight.js — is the code actually all here?
   ---------------------------------------------------------------------
   WHY THIS EXISTS

   A deploy failed with:

       Error: Cannot find module './roles'

   and a caret pointing at a line of someone else's code. That message
   is true and useless. It does not say which folder, why it is absent,
   or what to do — and the cause was not a bug at all: GitHub's web
   uploader had silently skipped a nested folder during a 178-file
   drag-and-drop. The code was perfect. The upload was incomplete.

   That failure mode is invisible from the error, so it gets diagnosed
   as "the app is broken" rather than "three files did not upload".

   This runs before anything else and says, in plain words, exactly
   which files are missing and what almost certainly happened. It costs
   a few milliseconds at boot and turns an afternoon of confusion into a
   sentence.
===================================================================== */

const fs = require('fs');
const path = require('path');

/* The files without which the server cannot start. Each is something a
   require() would explode on. Directories list the file that proves the
   directory arrived intact, because an empty folder is the exact shape
   a failed upload leaves behind. */
const REQUIRED = [
  'backend/server.js',
  'backend/db.js',
  'backend/plan.js',
  'backend/safepay.js',
  'backend/contract.js',
  'backend/middleware.js',
  'backend/license-signing.js',
  'backend/whatsapp-onboarding.js',

  'backend/ai/pricing.js',
  /* Which model the AI employees think with. Five other files ask it,
     including the billing quote and the admin readiness check, so an
     incomplete upload that lost this one would take the server down at
     boot rather than anywhere informative. */
  'backend/ai/models.js',
  'backend/ai/provider.js',
  'backend/billing/credit-ledger.js',
  'backend/billing/quote.js',
  'backend/voice/connection.js',
  'backend/voice/carrier-rules.js',
  'backend/voice/provisioning.js',
  'backend/voice/realtime-bridge.js',
  'backend/voice/tools.js',
  /* Both are required while a call is being set up, so losing either to
     an incomplete upload kills the call with a module-not-found error
     rather than anything an owner could act on — which is the whole
     reason this list exists.

     hearing.js      what the transcriber should expect to hear
     voice-choice.js male or female, and which voice each means */
  'backend/voice/hearing.js',
  'backend/voice/voice-choice.js',

  'backend/channels/registry.js',
  'backend/channels/router.js',
  'backend/channels/connections.js',
  'backend/channels/dispatcher.js',
  'backend/channels/voice-provider.js',
  'backend/channels/website-session.js',
  'backend/channels/channel-adapter.js',

  /* The five channels. A missing adapter does not crash the server — it
     quietly removes a channel a customer is paying for, which is worse
     than a crash because nobody notices. */
  'backend/channels/adapters/whatsapp.js',
  'backend/channels/adapters/instagram.js',
  'backend/channels/adapters/messenger.js',
  'backend/channels/adapters/website.js',
  'backend/channels/adapters/voice.js',

  'backend/routes/agents.js',
  'backend/routes/auth.js',
  'backend/routes/billing.js',
  'backend/routes/channels.js',
  'backend/routes/connections.js',
  'backend/routes/managed-ai.js',
  'backend/routes/phone.js',
  'backend/routes/runtime.js',
  'backend/routes/admin.js',
  'backend/routes/oauth.js',
  'backend/routes/voice.js',

  /* The page a customer lands on, and the widget their site loads. */
  'website/index.html',
  'website/pricing.html',
  'website/signup.html',
  'website/dashboard.html',
  'website/hirealien.js',
  'website/css/style.css',
];

/* Folders that must exist AND contain something. An empty directory is
   what a partial upload leaves behind, and it is invisible in a file
   listing until something requires it. */
const REQUIRED_DIRS = [
  ['backend/channels/adapters', 'the message channels'],
  ['backend/routes', 'the API'],
  ['website/js', 'the website scripts'],
];

function check(rootDir) {
  const missingFiles = [];
  const emptyDirs = [];

  for (const rel of REQUIRED) {
    if (!fs.existsSync(path.join(rootDir, rel))) missingFiles.push(rel);
  }

  for (const [rel, what] of REQUIRED_DIRS) {
    const full = path.join(rootDir, rel);
    if (!fs.existsSync(full)) {
      missingFiles.push(rel + '/  (the whole folder)');
    } else {
      try {
        if (fs.readdirSync(full).filter(f => !f.startsWith('.')).length === 0) {
          emptyDirs.push([rel, what]);
        }
      } catch { /* unreadable counts as present; the require will say so */ }
    }
  }

  return {
    ok: missingFiles.length === 0 && emptyDirs.length === 0,
    missingFiles,
    emptyDirs,
    placeholders: unsetPlaceholders(rootDir),
  };
}

/* =====================================================================
   SETTINGS NOBODY ELSE CAN FILL IN
   ---------------------------------------------------------------------
   A handful of values can only come from the person deploying: the
   registered business name, the address it trades from. They sit in
   website/js/site-config.js as bracketed placeholders.

   They are warned about here rather than asserted in a test, because a
   test that fails until somebody edits a config file is a test that is
   red on every machine forever, and a suite with a permanent red in it
   teaches everyone to stop reading it.

   This warns and carries on. The app runs perfectly well with them
   unset — it is a merchant of record's review that does not, and that
   is a thing you find out days later in a form letter. So it is said
   loudly, at every boot, until it is dealt with.
===================================================================== */
const MUST_BE_SET = [
  ['companyLegalName', 'your registered business name — or your own legal name if you are '
    + 'applying to Paddle as a sole trader. It appears in the Terms, which is the page a '
    + 'merchant of record reads before approving your account.'],
  ['companyJurisdiction', 'where the business is legally registered. It appears in the Terms.'],
];

function unsetPlaceholders(rootDir) {
  const file = path.join(rootDir, 'website', 'js', 'site-config.js');
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }

  const out = [];
  for (const [key, why] of MUST_BE_SET) {
    const m = text.match(new RegExp(key + ":\\s*'([^']*)'"));
    if (!m) continue;
    const value = m[1].trim();
    if (!value || value.startsWith('[')) out.push([key, value, why]);
  }
  return out;
}

/**
 * Runs the check and, if anything is missing, explains it and stops.
 *
 * Stops deliberately. Starting with half the code present means the
 * first customer to touch the missing part gets the failure instead of
 * the person deploying, and by then it is a support ticket rather than
 * a scroll of the build log.
 */
function runOrExit(rootDir) {
  const r = check(rootDir);

  /* Said whether or not anything is missing, and never fatal: the app
     works, the paperwork does not. */
  if (r.placeholders && r.placeholders.length) {
    const line = '  ' + '-'.repeat(66);
    console.warn('');
    console.warn(line);
    console.warn('   STILL TO FILL IN — website/js/site-config.js');
    console.warn(line);
    for (const [key, value, why] of r.placeholders) {
      console.warn('');
      console.warn(`     ${key} is still ${value ? value : '(empty)'}`);
      console.warn(`       ${why}`);
    }
    console.warn('');
    console.warn('   The app runs fine without these. A payment provider\'s review does not.');
    console.warn(line);
    console.warn('');
  }

  if (r.ok) return true;

  const line = '  ' + '-'.repeat(66);
  console.error('');
  console.error(line);
  console.error('   SOME FILES ARE MISSING — the app cannot start');
  console.error(line);
  console.error('');

  if (r.missingFiles.length) {
    console.error(`   These ${r.missingFiles.length} file(s) are not here:`);
    console.error('');
    for (const f of r.missingFiles.slice(0, 25)) console.error('     ' + f);
    if (r.missingFiles.length > 25) console.error(`     ...and ${r.missingFiles.length - 25} more`);
    console.error('');
  }

  if (r.emptyDirs.length) {
    console.error('   These folders arrived EMPTY:');
    console.error('');
    for (const [d, what] of r.emptyDirs) console.error(`     ${d}/   (${what})`);
    console.error('');
  }

  console.error('   WHAT THIS ALMOST CERTAINLY IS');
  console.error('');
  console.error("   Not a bug. GitHub's drag-and-drop uploader silently skips");
  console.error('   nested folders when you upload many files at once, and this');
  console.error('   project has over 170. The files above never reached your');
  console.error('   repository, so Render had nothing to deploy.');
  console.error('');
  console.error('   HOW TO FIX IT');
  console.error('');
  console.error('   Open your repository on GitHub and look for the folders above.');
  console.error('   If they are missing or empty, upload those folders on their');
  console.error('   own — one at a time, not all at once.');
  console.error('');
  console.error('   Better: use git instead of the web uploader. It never skips.');
  console.error('');
  console.error('     git init');
  console.error('     git add .');
  console.error('     git commit -m "Hire Alien"');
  console.error('     git remote add origin YOUR-REPO-URL');
  console.error('     git push -u origin main');
  console.error('');
  console.error(line);
  console.error('');
  return false;
}

module.exports = { check, runOrExit, REQUIRED, REQUIRED_DIRS };
