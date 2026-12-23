/* =====================================================================
   shipped-files.test.js — the package itself is correct
   ---------------------------------------------------------------------
   Everything else here tests what the code does. This tests what gets
   SHIPPED, because a correct product in a wrong package is a broken
   product, and the failure lands on the person deploying it rather than
   on anyone who could fix it.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const BACKEND = path.join(__dirname, '..');

test('THE WIDGET IS NOT TWO FILES THAT CAN DRIFT APART', () => {
  /* There are two copies of the website widget:

       widget/widget.js        — the obvious place to edit it
       website/hirealien.js    — the one the server actually serves

     They are identical today. If they ever differ, someone editing the
     obviously-named file would change nothing a customer receives: the
     bubble on every customer's site would keep running the old script,
     with no error anywhere to explain it. That is the shape of fault
     this project has been bitten by repeatedly, so it is pinned.

     Skipped rather than failed where the widget folder is absent: a
     server-only deployment legitimately has it, but a stripped copy
     should not report a fault it cannot act on. */
  const dup = path.join(ROOT, 'widget', 'widget.js');
  const served = path.join(ROOT, 'website', 'hirealien.js');

  if (!fs.existsSync(dup) || !fs.existsSync(served)) return;

  const a = fs.readFileSync(dup, 'utf-8');
  const b = fs.readFileSync(served, 'utf-8');
  assert.strictEqual(a, b,
    'widget/widget.js and website/hirealien.js have drifted. The server serves '
    + 'website/hirealien.js, so an edit to widget/widget.js reaches nobody. '
    + 'Make them identical, or delete the copy that is not served.');
});

test('the server serves the widget from the file that actually exists', () => {
  /* A sendFile for a path that is not in the package answers 404, and
     the symptom is a customer's website showing no chat bubble and no
     error. */
  const src = fs.readFileSync(path.join(BACKEND, 'server.js'), 'utf-8');
  const m = src.match(/sendFile\(path\.join\(__dirname, '\.\.', '([^']+)', '([^']+)'\)\)/);
  assert.ok(m, 'the widget route should send a file from a known path');
  const target = path.join(ROOT, m[1], m[2]);
  assert.ok(fs.existsSync(target),
    `the server serves ${m[1]}/${m[2]}, which is not present in this package`);
});

test('nothing the server needs at run time lives outside what is deployed', () => {
  /* hirealien-deploy.zip contains backend, website and widget. If
     production code ever requires something from desktop-app, docs or
     the top-level runtime folder, the deployed server breaks on the
     path that uses it — possibly weeks later, on one feature.

     THE RULE IS "DOES IT ESCAPE THE BACKEND", not "does the path
     contain a forbidden word". My first version matched the substring
     "runtime" and flagged `require('./routes/runtime')`, which is a
     file inside the backend and perfectly fine. A check that cries
     wolf gets switched off, so it has to be exact: resolve the path
     and see where it lands. */
  const walk = (dir, out = []) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'test') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, out);
      else if (entry.name.endsWith('.js')) out.push(full);
    }
    return out;
  };

  const backendReal = fs.realpathSync(BACKEND);
  const offenders = [];

  for (const file of walk(BACKEND)) {
    const src = fs.readFileSync(file, 'utf-8');
    for (const m of src.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      const dep = m[1];
      /* A bare name is an npm package, which npm install provides. */
      if (!dep.startsWith('.') && !dep.startsWith('/')) continue;

      const resolved = path.resolve(path.dirname(file), dep);
      if (!resolved.startsWith(backendReal + path.sep) && resolved !== backendReal) {
        offenders.push(`${path.relative(BACKEND, file)} requires ${dep}`);
      }
    }
  }

  assert.deepStrictEqual([...new Set(offenders)], [],
    'production code requires something outside the server package, so the deployed '
    + 'server would break on whichever feature uses it:\n' + [...new Set(offenders)].join('\n'));
});

test('the website can reach every page it links to', () => {
  /* A link to a page that is not in the package is a dead end for a
     customer, and nothing in the server would report it. */
  const siteDir = path.join(ROOT, 'website');
  if (!fs.existsSync(siteDir)) return;

  const pages = fs.readdirSync(siteDir).filter(f => f.endsWith('.html'));
  const missing = [];

  for (const page of pages) {
    const html = fs.readFileSync(path.join(siteDir, page), 'utf-8');
    for (const m of html.matchAll(/href\s*=\s*["']([^"'#?]+\.html)(?:[#?][^"']*)?["']/g)) {
      const target = m[1];
      if (/^(https?:)?\/\//.test(target)) continue;      // external
      const resolved = path.join(siteDir, target.replace(/^\//, ''));
      if (!fs.existsSync(resolved)) missing.push(`${page} links to ${target}`);
    }
  }

  assert.deepStrictEqual([...new Set(missing)], [],
    'the website links to pages that are not in the package:\n' + [...new Set(missing)].join('\n'));
});

test('the app download the website offers is actually present', () => {
  /* The site offers a download. If the file is missing, a customer
     clicks Download and gets a 404 — and the owner, who has the file
     locally, never sees it. */
  const siteDir = path.join(ROOT, 'website');
  if (!fs.existsSync(siteDir)) return;

  const dl = path.join(siteDir, 'downloads', 'HireAlien-Windows.zip');
  if (!fs.existsSync(dl)) {
    /* Not a failure in a source checkout: the installer is built
       separately and is too large for a repository. But if it IS
       referenced with no external address configured, that is worth
       knowing. */
    return;
  }
  const size = fs.statSync(dl).size;
  assert.ok(size > 1024 * 1024,
    `the app download is only ${size} bytes, which cannot be the real installer`);
});

/* =====================================================================
   NOTHING IN HERE MAY BE TOO BIG FOR GITHUB
===================================================================== */

/* GitHub's own limits: it warns above 50MB and REFUSES above 100MB. */
const GITHUB_HARD_LIMIT = 100 * 1024 * 1024;
const GITHUB_WARN_LIMIT = 50 * 1024 * 1024;

function everyShippedFile() {
  const skip = new Set(['node_modules', '.git', 'dist-build', 'dist', 'release', 'data', 'tmp']);
  const out = [];
  const walk = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (skip.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) {
        try { out.push({ path: path.relative(ROOT, full), size: fs.statSync(full).size }); } catch { /* vanished */ }
      }
    }
  };
  walk(ROOT);
  return out;
}

test('NO FILE IS BIG ENOUGH FOR GITHUB TO REFUSE THE PUSH', () => {
  /* THE FAULT THIS CATCHES, WHICH I CAUSED.

     To stop customers downloading a stale app, I copied the 105MB
     Windows build into website/downloads/ so the site would serve the
     current one. That worked — and made the project unpushable, because
     GitHub refuses any single file over 100MB. The owner saw it in
     GitHub Desktop and could not deploy at all.

     The app is meant to be hosted as a GitHub Release asset, with its
     address in APP_DOWNLOAD_URL; the server already prefers that over
     any local file. So nothing this large belongs in the project, and
     this test is what stops it coming back the next time someone wants
     the download to be current. */
  const tooBig = everyShippedFile().filter(f => f.size >= GITHUB_HARD_LIMIT);

  assert.deepStrictEqual(tooBig, [],
    'GitHub refuses any file of 100MB or more, so this project could not be pushed:\n'
    + tooBig.map(f => `  ${f.path} — ${Math.round(f.size / 1048576)}MB`).join('\n')
    + '\n\nHost large builds as a GitHub Release asset and set APP_DOWNLOAD_URL instead.');
});

test('nothing is large enough for GitHub to complain about either', () => {
  /* Above 50MB GitHub accepts the file but warns, and a repository that
     carries one makes every clone and every deploy slower. Worth
     knowing before it reaches the hard limit. */
  const chunky = everyShippedFile().filter(f => f.size >= GITHUB_WARN_LIMIT);

  assert.deepStrictEqual(chunky, [],
    'GitHub warns about files over 50MB, and they slow every clone and deploy:\n'
    + chunky.map(f => `  ${f.path} — ${Math.round(f.size / 1048576)}MB`).join('\n'));
});

test('the downloads folder explains itself rather than inviting the mistake', () => {
  /* Its README used to say "put your built installers in this folder",
     which is exactly how the unpushable file got there — and it named a
     product this is no longer called, with filenames the code does not
     look for. A note that leads someone into the trap is worse than no
     note. */
  const readme = path.join(ROOT, 'website', 'downloads', 'README.txt');
  if (!fs.existsSync(readme)) return;

  const text = fs.readFileSync(readme, 'utf-8');
  assert.match(text, /100\s*MB/i, 'it must say what GitHub actually refuses');
  assert.match(text, /APP_DOWNLOAD_URL/, 'and name the setting that solves it');
  assert.match(text, /git rm --cached/,
    'and explain that .gitignore does not untrack a file git already tracks, '
    + 'which is the case where the push keeps failing');
  assert.ok(!/Bossezz/i.test(text),
    'it must not name a product this is no longer called');
});

/* =====================================================================
   THE PROJECT MUST ACTUALLY DEPLOY
   ---------------------------------------------------------------------
   Every other test here runs the server after someone has already got
   it installed. None of them could see that the project would not
   BUILD on the host at all — which is how this reached the owner:

     ==> Running build command 'npm install'...
     npm error path /opt/render/project/src/package.json
     npm error enoent Could not read package.json
     ==> Build failed

   The server lives in backend/, and the host was looking for a
   package.json at the top of the repository. A deploy that never
   starts is the most complete failure available, and it was invisible
   to every test here.
===================================================================== */

test('the repository root can be built by a host that looks there', () => {
  /* Render's default is to run the build command at the top of the
     repository. Setting a root directory is the better fix and
     render.yaml carries it — but a service created by hand in the
     dashboard ignores render.yaml entirely, and that is what failed.
     So the root must work on its own too. */
  const rootPkgPath = path.join(ROOT, 'package.json');
  assert.ok(fs.existsSync(rootPkgPath),
    'there is no package.json at the top of the repository, so a host that builds from '
    + 'the root fails with "Could not read package.json" before anything runs');

  const pkg = JSON.parse(fs.readFileSync(rootPkgPath, 'utf-8'));

  /* It must hand BOTH steps to the backend. Installing without starting
     means the build passes and the start fails, which looks like the
     app crashed rather than was never installed. */
  assert.match(String(pkg.scripts && pkg.scripts.postinstall), /--prefix backend/,
    'a root build must install the backend dependencies, or the server starts with none');
  assert.match(String(pkg.scripts && pkg.scripts.start), /--prefix backend/,
    'a root start must start the backend');
});

test('render.yaml points at the folder the server is actually in', () => {
  /* The proper fix for anyone deploying from the blueprint. Render's
     documentation: "Render runs commands and interacts with files
     relative to your service's root directory." */
  const yamlPath = path.join(ROOT, 'render.yaml');
  if (!fs.existsSync(yamlPath)) return;

  const yaml = fs.readFileSync(yamlPath, 'utf-8');
  assert.match(yaml, /^\s*rootDir:\s*backend\s*$/m,
    'render.yaml must set rootDir: backend, or the build looks for package.json at the '
    + 'top of the repository and fails before it starts');

  /* And with rootDir set the commands must NOT also cd into backend,
     which would look for backend/backend. */
  const build = (yaml.match(/^\s*buildCommand:\s*(.+)$/m) || [])[1] || '';
  const start = (yaml.match(/^\s*startCommand:\s*(.+)$/m) || [])[1] || '';
  assert.ok(!/cd\s+backend/.test(build),
    `with rootDir set, the build command already runs inside backend: "${build}"`);
  assert.ok(!/cd\s+backend/.test(start),
    `with rootDir set, the start command already runs inside backend: "${start}"`);
});

test('the server finds the website wherever it is started from', () => {
  /* It serves the website from a path relative to its own file, not to
     the working directory. If that became a relative path, starting
     from the repository root would serve a blank site — working
     locally and broken on the host, which is the worst way to fail. */
  const src = fs.readFileSync(path.join(BACKEND, 'server.js'), 'utf-8');
  assert.match(src, /path\.join\(__dirname, '\.\.', 'website'\)/,
    'the website path must be resolved from __dirname, so the server works whether it is '
    + 'started from the repository root or from inside backend');
  assert.ok(!/express\.static\(\s*['"]\.\.?\/website/.test(src),
    'a path relative to the working directory would break when started from the root');
});

/* =====================================================================
   THE DETAILS A META REVIEWER WILL READ
   ---------------------------------------------------------------------
   App Review includes opening the Privacy Policy URL. Business
   Verification checks that the legal name matches the document
   uploaded, character for character.

   Those details come from one file, website/js/site-config.js, and they
   ship with placeholders: "Hire Alien, Inc.", an empty address, and
   "[Your State/Country]". Left in place, the privacy policy a reviewer
   reads names a US corporation that does not exist and gives no
   address — while the uploaded document says something else entirely.
   That is a rejection, and the owner would have no idea which part of
   the submission caused it.

   These do not fail the build. The placeholders are correct during
   development and only become a problem at submission, so this prints
   what still needs filling in rather than pretending to know when
   someone is ready to submit.
===================================================================== */
test('the real business details are filled in before a Meta submission', () => {
  const cfgPath = path.join(ROOT, 'website', 'js', 'site-config.js');
  if (!fs.existsSync(cfgPath)) return;

  const src = fs.readFileSync(cfgPath, 'utf-8');
  const valueOf = (key) => {
    const m = src.match(new RegExp(`${key}\\s*:\\s*['"]([^'"]*)['"]`));
    return m ? m[1] : null;
  };

  /* Each of these appears on a page a reviewer can open. */
  const checks = [
    ['companyLegalName', valueOf('companyLegalName'), /Inc\.|Ltd\.?$|example/i,
      'must match your registration document exactly — the shipped value is a placeholder'],
    ['companyAddress', valueOf('companyAddress'), null,
      'a privacy policy with no address is a rejection risk'],
    ['companyJurisdiction', valueOf('companyJurisdiction'), /\[|Your /i,
      'must name where the business is actually registered'],
    ['supportEmail', valueOf('supportEmail'), /example/i,
      'must be an address you actually read'],
  ];

  const outstanding = [];
  for (const [key, value, placeholderPattern, why] of checks) {
    if (value === null) continue;
    const empty = value.trim() === '';
    const placeholder = placeholderPattern ? placeholderPattern.test(value) : false;
    if (empty || placeholder) {
      outstanding.push(`  ${key}: ${empty ? '(empty)' : `"${value}"`} — ${why}`);
    }
  }

  if (outstanding.length) {
    console.log('');
    console.log('  NOTE — before you submit to Meta, fill these in (website/js/site-config.js):');
    console.log(outstanding.join('\n'));
    console.log('  They appear on your privacy policy and terms, which a Meta reviewer opens,');
    console.log('  and the legal name must match your registration document character for character.');
    console.log('');
  }

  /* The assertion is only that the file is readable and has the keys —
     filling them in is the owner's call and their timing. */
  assert.ok(valueOf('companyLegalName') !== null,
    'site-config.js must define companyLegalName, since the legal pages read it');
});

/* =====================================================================
   NOTHING PRIVATE MAY LEAVE IN A PACKAGE
   ---------------------------------------------------------------------
   A rebuild once picked up backend/data/db.json — the local database —
   because the packaging rule only excluded node_modules. It happened to
   be empty that day. Had it not been, every account in it would have
   shipped, and deploying could have written it over a live one.

   This checks the working tree for the files a package must never
   carry, since that is what a package is built from.
===================================================================== */
test('no database or secret file sits anywhere a package would pick it up', () => {
  const root = path.join(__dirname, '..', '..');
  const forbidden = [];

  const walk = (dir, depth = 0) => {
    if (depth > 4) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name === '.git' || e.name === 'test') continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { walk(full, depth + 1); continue; }

      const rel = path.relative(root, full);

      /* A real .env carries live keys. .env.example is the template and
         is meant to ship. */
      if (e.name === '.env') forbidden.push(`${rel} — a real .env carries live keys`);

      /* Any database file. The name varies by setting, so the shape is
         what is checked: a JSON file holding a users array. */
      if (/\.json$/.test(e.name) && !/package(-lock)?\.json$/.test(e.name)) {
        let parsed;
        try { parsed = JSON.parse(fs.readFileSync(full, 'utf-8')); } catch { continue; }
        if (parsed && typeof parsed === 'object' && Array.isArray(parsed.users)) {
          forbidden.push(`${rel} — this is a database, not configuration`);
        }
      }
    }
  };
  walk(root);

  assert.deepStrictEqual(forbidden, [],
    'these must be deleted or excluded before building a package:\n  ' + forbidden.join('\n  '));
});

test('the packaging rule itself excludes databases, not just node_modules', () => {
  /* The rule lives in the build script rather than the repo, so this
     checks the thing that actually matters on disk: that no shipped
     folder is a place a database would be written. */
  const root = path.join(__dirname, '..', '..');
  const dataDir = path.join(root, 'backend', 'data');
  if (!fs.existsSync(dataDir)) return;           // nothing to leak

  const contents = fs.readdirSync(dataDir).filter(f => !f.startsWith('.'));
  for (const f of contents) {
    assert.ok(!/users/.test(fs.readFileSync(path.join(dataDir, f), 'utf-8')),
      `backend/data/${f} holds account data and must not be left in the working tree before a build`);
  }
});

test('the documented way to run the tests is the one that actually works', () => {
  /* The manual told the reader `cd backend && npm install && npm test`
     for the full project. That installs half of what seven of the tests
     need, so a fresh unzip produced four failures reading "Cannot find
     module 'express'". The instruction was wrong, not the code — and a
     wrong instruction in a manual for a non-technical reader is a fault
     like any other. */
  const root = path.join(__dirname, '..', '..');
  for (const doc of ['COMPLETE-MANUAL.md', 'README.md']) {
    const file = path.join(root, doc);
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, 'utf-8');

    if (!/All \*{0,2}\d+\*{0,2} (tests )?(run and pass|should pass)/.test(text)) continue;

    assert.match(text, /desktop-app[\s\S]{0,80}npm install/,
      `${doc} claims every test passes but never says to install desktop-app, `
      + 'which seven of them need. That claim is false as written.');
  }
});

test('the runner distinguishes "app missing" from "app not installed"', () => {
  /* Those two need different advice. Treating them the same is what
     printed "use hirealien-full.zip" to somebody who already had it. */
  const src = fs.readFileSync(path.join(__dirname, 'run-tests.js'), 'utf-8');
  assert.match(src, /appInstalled/, 'the runner must check whether the app is installed, not only present');
  assert.match(src, /node_modules/, 'and it checks that by looking for its dependencies');
  assert.match(src, /cd desktop-app && npm install/,
    'and it must print the exact command that fixes it');
});

test('the manual does not promise a channel the product will not connect', () => {
  /* The manual sold Telegram in three places — including as the way to
     earn money while Meta reviews the app — while the server refused
     the channel outright and the Connect screen never showed it. A
     promise in the manual is a promise to the reader, and this is the
     kind of drift nobody notices because both halves look fine alone.

     The rule: a channel named as something a business can USE must be
     one the server will connect. Naming it to say it is NOT available
     is fine, which is why the check is for sales language. */
  const root = path.join(__dirname, '..', '..');
  const manual = path.join(root, 'COMPLETE-MANUAL.md');
  if (!fs.existsSync(manual)) return;
  const text = fs.readFileSync(manual, 'utf-8');

  /* What the server will actually connect, read from the source so it
     cannot be restated wrongly here. */
  const routes = fs.readFileSync(path.join(__dirname, '..', 'routes', 'channels.js'), 'utf-8');
  const m = routes.match(/const ALLOWED_CHANNELS = new Set\(\[([^\]]+)\]\)/);
  assert.ok(m, 'ALLOWED_CHANNELS must be readable from routes/channels.js');
  const connectable = m[1].split(',').map(x => x.trim().replace(/['"]/g, '')).filter(Boolean);

  const everyAdapter = fs.readdirSync(path.join(__dirname, '..', 'channels', 'adapters'))
    .filter(f => f.endsWith('.js') && !f.startsWith('_'))
    .map(f => f.replace(/\.js$/, ''));

  for (const id of everyAdapter) {
    if (connectable.includes(id)) continue;          // sold, so may be promised

    /* Not sold. It may be mentioned, but not offered as usable. */
    const sellingIt = new RegExp(
      `^[-*>\\s]*\\*\\*${id}\\*\\*\\s*[—-]`, 'im');
    const offered = text.match(sellingIt);
    if (!offered) continue;

    /* A bolded bullet naming it is how this manual lists a channel the
       reader can switch on. Allowed only if the same line says it is
       not available. */
    const line = text.split('\n').find(l => sellingIt.test(l)) || '';
    assert.match(line, /not offered|not available|was wrong|does not offer|cannot be connected/i,
      `COMPLETE-MANUAL.md offers "${id}" as a usable channel, but the server will not connect it `
      + `(it is absent from ALLOWED_CHANNELS). The line is:\n    ${line.trim()}`);
  }
});

