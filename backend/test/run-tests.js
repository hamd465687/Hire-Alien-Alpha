#!/usr/bin/env node
/* =====================================================================
   run-tests.js — `npm test`, in a way that cannot mislead
   ---------------------------------------------------------------------
   WHY THIS EXISTS.

   Seven of these test files drive the REAL desktop app code — the agent
   runtime that reads the business's documents, and the collector that
   holds the link open. They have to: a phone call that answers from
   menu.txt is only proven by a real runtime reading a real file, not by
   a stand-in.

   But the desktop app is not part of a SERVER deployment. hirealien-
   deploy.zip deliberately leaves it out, because the server does not
   run it — it ships separately as the Windows app. So running the tests
   on a deployed server produced seven failures reading

       Cannot find module '../../desktop-app/runtime-core/server-core'

   which looks exactly like a broken product, at the worst possible
   moment: just after deploying, when the owner is checking their work.
   Nothing was wrong. The tests simply were not applicable there.

   A failure that means "not applicable here" is worse than no result at
   all, because it costs trust and sends someone hunting for a fault
   that does not exist. So this runner checks whether the app source is
   present, and if it is not, says so plainly and runs the rest.

   It changes nothing about what is tested. From the full project every
   file runs, exactly as before.
===================================================================== */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const TEST_DIR = __dirname;
const APP_DIR = path.join(TEST_DIR, '..', '..', 'desktop-app', 'runtime-core');

const appPresent = fs.existsSync(APP_DIR);

/* PRESENT IS NOT THE SAME AS INSTALLED.
   -------------------------------------------------------------------
   The desktop app has dependencies of its own — express among them —
   and they live in desktop-app/node_modules, not the server's. So from
   a fresh unzip of the FULL project, `cd backend && npm install &&
   npm test` installed only half of what the tests need, and four files
   failed with

       Cannot find module 'express'

   which reads like the product is broken rather than like one command
   is missing. The runner's own note used to print exactly that
   incomplete instruction.

   So the app counts as usable only once its dependencies are there. */
const APP_ROOT = path.join(TEST_DIR, '..', '..', 'desktop-app');
const appInstalled = appPresent && (
  fs.existsSync(path.join(APP_ROOT, 'node_modules', 'express'))
  || !fs.existsSync(path.join(APP_ROOT, 'package.json'))   // nothing to install
);
const appUsable = appPresent && appInstalled;

const all = fs.readdirSync(TEST_DIR)
  .filter(f => f.endsWith('.test.js'))
  .sort();

/* Which files reach into the desktop app. Read from the files
   themselves rather than kept as a list here, so adding a test that
   needs the app cannot forget to update this.

   THE RULE IS "IN A QUOTED PATH", and getting it right took two tries.

   First version: the string "desktop-app" anywhere in the file. That
   wrongly skipped shipped-files.test.js, which only mentions the folder
   in a COMMENT — and those checks are the ones that matter most on a
   deployment, so they were the ones silently not running there.

   Second version: only `require(...)` of a desktop-app path. That
   missed two files which reach the app through
   `path.join(__dirname, '..', '..', 'desktop-app', ...)` and read it
   with readFileSync rather than requiring it — so they ran on a
   server-only copy and failed.

   A quoted string containing the folder name covers both ways of
   reaching it, and excludes prose, which cannot be quoted without
   being a path. */
const needsApp = new Set(
  all.filter((f) => {
    const src = fs.readFileSync(path.join(TEST_DIR, f), 'utf-8');
    return /['"][^'"\n]*desktop-app[^'"\n]*['"]/.test(src);
  })
);

const toRun = appUsable ? all : all.filter(f => !needsApp.has(f));

if (!appUsable) {
  const skipped = all.filter(f => needsApp.has(f));
  console.log('');
  console.log('='.repeat(70));
  console.log(appPresent
    ? '  NOTE: the desktop app needs installing before these tests can run.'
    : '  NOTE: this is a server-only copy, so some tests do not apply.');
  console.log('='.repeat(70));
  console.log('');
  console.log('  These tests drive the real desktop app — the agent runtime that');
  console.log('  reads your documents, and the collector that keeps the link open:');
  console.log('');
  for (const f of skipped) console.log(`    - ${f}`);
  console.log('');

  if (appPresent) {
    /* The app's source is here but its dependencies are not. One
       command fixes it, and naming that command is the whole point of
       this branch — without it the failure was "Cannot find module
       'express'", which sends someone looking for a fault in the code. */
    console.log('  The app is here, but it has dependencies of its own that are not');
    console.log('  installed yet. NOTHING IS WRONG. Run this once, from the folder');
    console.log('  that contains both backend and desktop-app:');
    console.log('');
    console.log('    cd desktop-app && npm install && cd ../backend && npm test');
    console.log('');
  } else {
    console.log('  The desktop app is not part of a server deployment, so its source');
    console.log('  is not here. NOTHING IS WRONG. To run these as well, use');
    console.log('  hirealien-full.zip, which contains the whole project:');
    console.log('');
    console.log('    cd desktop-app && npm install');
    console.log('    cd ../backend && npm install && npm test');
    console.log('');
  }

  console.log(`  Running the remaining ${toRun.length} test file(s).`);
  console.log('='.repeat(70));
  console.log('');
}

const child = spawn(process.execPath, ['--test', ...toRun], {
  cwd: TEST_DIR,
  stdio: 'inherit',
});

child.on('exit', (code, signal) => {
  if (!appUsable && code === 0) {
    console.log('');
    console.log(`All applicable tests passed. ${needsApp.size} file(s) were skipped — see the`);
    console.log(appPresent
      ? 'note above for the one command that includes them.'
      : 'note above: the desktop app is not part of a server deployment.');
  }
  process.exit(signal ? 1 : (code || 0));
});
