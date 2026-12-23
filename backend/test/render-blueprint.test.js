/* =====================================================================
   render-blueprint.test.js
   ---------------------------------------------------------------------
   "It is not deploying on render — A Blueprint file was found, but
    there was an issue. Additional services & databases will exceed
    limit of 25."

   WHAT THAT ERROR IS, AND WHY IT IS TESTED HERE

   It is Render refusing on ACCOUNT limits, not a fault in the file:
   the Hobby plan allows 25 services per workspace, and the workspace
   was already holding 25. render.yaml asks for one more.

   Nothing in this repository can fix someone's account. What this file
   CAN do is guarantee that the product is never the reason the limit
   is reached — that this blueprint asks for exactly one service and no
   databases, today and after every future edit. One service is the
   difference between "delete one abandoned attempt and carry on" and
   "you need a bigger plan".

   It also pins two things that have each cost a release before:

     rootDir: backend   — without it Render looks for package.json at
                          the top of the repo and fails the build with
                          "enoent Could not read package.json"

     no committed secrets — a key pasted into this file would be
                          published to GitHub with the repo. Every
                          secret must be `sync: false`, which means
                          "typed in the dashboard, never in git".
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const FILE = path.join(ROOT, 'render.yaml');

/* The deploy zip carries render.yaml at its top level; a server-only
   copy might not. Skip rather than fail, the way the app tests do. */
const present = fs.existsSync(FILE);
const when = present ? test : (name) => test(name, { skip: 'render.yaml is not in this copy' }, () => {});

const raw = present ? fs.readFileSync(FILE, 'utf8') : '';

/* Lines with the comments taken off, so a worked example inside a
   comment is never mistaken for configuration. */
const code = raw
  .split('\n')
  .map(l => (l.trimStart().startsWith('#') ? '' : l.replace(/\s+#.*$/, '')))
  .join('\n');

when('the blueprint asks for exactly one service', () => {
  /* Each top-level list item under `services:` is one service, and
     each one costs a slot out of the workspace's 25. */
  const services = [...code.matchAll(/^\s{2}-\s+type:\s*(\S+)/gm)].map(m => m[1]);

  assert.equal(services.length, 1,
    'this blueprint now creates ' + services.length + ' services (' + services.join(', ') + '). '
    + 'Render\'s Hobby plan allows 25 per workspace, and every extra one brings a customer '
    + 'closer to "Additional services & databases will exceed limit of 25" — an error that '
    + 'blocks the whole deploy and that they cannot fix from this repository.');

  assert.equal(services[0], 'web', 'the one service must be the web server');
});

when('the blueprint creates no databases', () => {
  /* A `databases:` block counts against the same limit, and this
     product does not use one — the database is a JSON file on the
     disk declared below. */
  assert.ok(!/^databases:/m.test(code),
    'render.yaml now declares databases. This product keeps its data in a JSON file on a '
    + 'persistent disk, so a database here is both unused and another slot spent.');
});

when('the data disk is declared, or a deploy wipes every account', () => {
  assert.match(code, /disk:/, 'no persistent disk is declared');
  assert.match(code, /mountPath:\s*\/var\/data/,
    'the disk is not mounted at /var/data');
  assert.match(code, /DB_FILE[\s\S]{0,80}\/var\/data\/db\.json/,
    'DB_FILE does not point at the persistent disk, so the database would live in the app '
    + 'folder and every single customer account would disappear on the next deploy');
});

when('the server is found in backend/, not at the top of the repo', () => {
  /* Without this Render runs npm install at the repository root,
     where there is a delegating package.json but no server. */
  assert.match(code, /rootDir:\s*backend/,
    'rootDir: backend is gone, so Render would build in the wrong folder');

  /* Setting BOTH rootDir and a `cd backend` in the commands makes
     Render look for backend/backend. */
  assert.ok(!/buildCommand:.*cd\s+backend/.test(code),
    'the build command also changes into backend/, which with rootDir makes Render look for '
    + 'backend/backend and fail');
  assert.ok(!/startCommand:.*cd\s+backend/.test(code),
    'the start command also changes into backend/, which with rootDir looks for backend/backend');
});

when('no secret is committed to the repository in this file', () => {
  /* render.yaml is in git and goes to GitHub with the repo. A key
     pasted here is a published key. */
  const SECRETS = [
    'JWT_SECRET', 'ADMIN_KEY',
    'SAFEPAY_API_KEY', 'SAFEPAY_SECRET_KEY', 'SAFEPAY_WEBHOOK_SECRET',
    'META_APP_SECRET', 'MANAGED_AI_KEY',
    'TELNYX_API_KEY', 'TELNYX_PUBLIC_KEY', 'FIWANO_API_KEY',
  ];

  for (const key of SECRETS) {
    const entry = new RegExp('key:\\s*' + key + '\\s*\\n\\s*(\\w+):\\s*(.*)');
    const m = code.match(entry);
    if (!m) continue;          // not declared here at all, which is fine

    const [, field, value] = m;
    const ok = field === 'sync' ? value.trim() === 'false'
      : field === 'generateValue' ? value.trim() === 'true'
        : false;

    assert.ok(ok,
      `${key} is set in render.yaml as "${field}: ${value.trim()}". This file is committed to `
      + 'git and published with the repository, so that value would be public. It must be '
      + '`sync: false` (typed in the dashboard) or `generateValue: true` (made by Render).');
  }

  /* And nothing that looks like a real key, under any name. */
  const SHAPES = [
    [/sk-[A-Za-z0-9_-]{20,}/, 'an OpenAI key'],
    [/EAA[A-Za-z0-9]{20,}/, 'a Meta access token'],
    [/KEY[A-Za-z0-9_-]{30,}/, 'a Telnyx API key'],
  ];
  for (const [shape, what] of SHAPES) {
    assert.ok(!shape.test(raw), `render.yaml appears to contain ${what}, which would be published `
      + 'to GitHub with this repository');
  }
});

when('the file tells the reader what the 25-service error actually is', () => {
  /* The error names a limit and offers no cause, and the instinct it
     produces — run the Blueprint again — is exactly what created the
     problem. Saying so where the reader already is costs nothing. */
  assert.match(raw, /exceed limit of 25/,
    'render.yaml does not mention the error a reader hits with it in front of them');
  assert.match(raw, /CREATES services|does not update/i,
    'render.yaml does not explain that a Blueprint creates rather than updates, which is what '
    + 'makes the retry pile up abandoned services');
});

/* =====================================================================
   THE BLUEPRINT MUST NOT PIN THE AI MODEL
   ---------------------------------------------------------------------
   A value in this file WINS over the application's own default. So a
   single line here — `MANAGED_AI_MODEL: gpt-4o-mini` — silently
   cancelled the move to a better thinking model on every deployment
   created from this blueprint. The code asked for the good model,
   Render answered with the old cheap one, and nothing anywhere said so:
   the owner would read the manual's explanation of the upgrade and
   simply not have it.

   That is worth a test rather than a comment, because the whole failure
   is invisible. Nothing errors, nothing logs, and the only symptom is
   the AI being a bit worse than the documentation claims.

   An owner can still choose a model in the Render dashboard. What this
   forbids is the blueprint choosing one FOR them.
===================================================================== */
when('the blueprint does not pin the AI model over the code default', () => {
  const aiModels = require('../ai/models');

  /* Any form of assignment to this key. `sync: false` would be fine —
     that means "the owner types it" — but a literal value is not. */
  const pinned = /- key:\s*MANAGED_AI_MODEL\s*\n\s*value:\s*(\S+)/.exec(raw);
  assert.strictEqual(pinned, null, pinned
    ? `render.yaml pins MANAGED_AI_MODEL to "${pinned[1]}", which overrides the application's `
      + `own default ("${aiModels.brainModel()}"). Every blueprint deployment would quietly run `
      + 'the pinned model while the manual described the other one. Remove the value and let '
      + 'backend/ai/models.js decide.'
    : '');

  /* And the reason is recorded where the next person to edit this file
     will see it, so it is not helpfully "tidied up" back in. */
  assert.match(raw, /MANAGED_AI_MODEL IS DELIBERATELY NOT PINNED/,
    'render.yaml does not say why the model is absent, so the next edit is likely to add it back');
});

/* =====================================================================
   AND IT MUST GO ON SETTING ALLOWED_ORIGIN
   ---------------------------------------------------------------------
   This is what stops any other website calling the API with one of your
   customers' logins. It is also the variable whose presence exposed the
   website-widget fault this release fixes — so there is a temptation,
   on meeting that fault, to "fix" it by removing this. That would turn
   a chat-widget bug into an account-security one.

   The widget's two public endpoints are exempt by design, in
   server.js, and a test in website-widget-on-a-real-site.test.js proves
   the exemption is narrow: it tries to call the dashboard API from a
   customer's website and fails if it gets through.
===================================================================== */
when('the blueprint still locks the dashboard API to our own origin', () => {
  assert.match(raw, /- key:\s*ALLOWED_ORIGIN/,
    'ALLOWED_ORIGIN is no longer set by the blueprint, so a fresh deployment would accept API '
    + 'calls from any website. The website chat widget does NOT need this loosened — it is '
    + 'exempted for two specific endpoints in server.js.');
});
