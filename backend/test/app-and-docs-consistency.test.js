/* =====================================================================
   app-and-docs-consistency.test.js
   ---------------------------------------------------------------------
   Checks that what the documents TELL the owner matches what the
   desktop app actually has.

   These live in their own file deliberately. They read the app's own
   markup to learn its real button names, which means a quoted
   desktop-app path — and the test runner skips any file containing one
   when run from a server-only copy, where the app's source is not
   present. Leaving them in shipped-files.test.js would therefore have
   taken that whole file out of a deployment's test run, including the
   package-size and database-leak checks that matter most there. That
   had happened once before and the runner carries a comment about it;
   this is the same trap, avoided by separation rather than by cleverness.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

test('nothing tells the owner to press a button the app does not have', () => {
  /* The manual, the dashboard banner and the guide all said to press
     "Go Live". There is no such button — it is a name from an older
     version of the app, which used it to open an ngrok tunnel. The app
     now opens what it needs by itself and has one button, Start.

     Sending somebody to hunt for a control that does not exist is
     worse than saying nothing: they conclude the app is broken, or
     that they installed the wrong version. Reported by an owner who
     could not find it while trying to work out why their AI was not
     answering.

     The list of real buttons is read from the app itself, so this
     cannot drift as the app changes. */
  const root = path.join(__dirname, '..', '..');
  const appHtml = path.join(root, 'desktop-app', 'renderer', 'index.html');
  if (!fs.existsSync(appHtml)) return;              // server-only copy

  const app = fs.readFileSync(appHtml, 'utf-8');
  const realButtons = new Set(
    [...app.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)]
      .map(m => m[1].replace(/<[^>]*>/g, '').replace(/&[a-z#0-9]+;/gi, '').trim().toLowerCase())
      .filter(Boolean));

  /* NARROW ON PURPOSE.
     ------------------------------------------------------------------
     A first attempt flagged every "press X" in the manual, and buried
     the real fault under Render's "Edit", Safepay's "API keys" and the
     admin panel's own buttons — none of which are the desktop app. A
     check that cries wolf gets ignored, which is worse than no check.

     So this asks one precise question: does any shipped text tell the
     owner to press something in the DESKTOP APP that the desktop app
     does not have? The known case is "Go Live", a control from an
     older version, and the list is read from the app itself so a
     future rename is caught the same way. */
  const shipped = [
    'COMPLETE-MANUAL.md',
    path.join('website', 'guide.html'),
    path.join('website', 'deploy-agent.html'),
    path.join('backend', 'routes', 'connections.js'),
    path.join('backend', 'routes', 'runtime.js'),
    path.join('backend', 'routes', 'agents.js'),
  ];

  /* Controls this product has ever told people to press IN THE APP.
     Anything here must still exist as a button. */
  const claimedAppControls = ['Go Live', 'Import config.json', 'Start', 'Add an agent'];

  const bogus = [];
  for (const rel of shipped) {
    const file = path.join(root, rel);
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, 'utf-8');

    for (const control of claimedAppControls) {
      const asks = new RegExp(`(?:press|click|choose|hit|tap)\\s+(?:the\\s+)?(?:<strong>|\\*\\*|")?${control}`, 'i');
      if (!asks.test(text)) continue;
      if (realButtons.has(control.toLowerCase())) continue;
      /* Allowed when the same sentence says it is NOT there. */
      bogus.push(`${rel}: tells the owner to press "${control}" in the app, which has no such button`);
    }
  }

  assert.deepStrictEqual(bogus, [],
    'these tell the owner to press something that does not exist:\n  ' + bogus.join('\n  '));
});

test('the privacy policy names the services actually used', () => {
  /* It named ngrok, which the app replaced with localtunnel, and it
     did not name Fiwano at all — while Fiwano may carry every customer
     message on this deployment. A sub-processor list is a legal
     statement, not a comment, and a wrong one is worse than a vague
     one. */
  const root = path.join(__dirname, '..', '..');
  const policy = path.join(root, 'website', 'privacy.html');
  const appPkg = path.join(root, 'desktop-app', 'package.json');
  if (!fs.existsSync(policy)) return;

  const text = fs.readFileSync(policy, 'utf-8');

  if (fs.existsSync(appPkg)) {
    const deps = Object.keys(JSON.parse(fs.readFileSync(appPkg, 'utf-8')).dependencies || {});
    if (deps.includes('localtunnel')) {
      assert.match(text, /localtunnel/i,
        'the app routes traffic through localtunnel, so the policy must say so');
    }
    assert.ok(!deps.includes('ngrok'), 'ngrok was removed from the app');
    assert.ok(!/ngrok/i.test(text),
      'the policy still names ngrok, which the app no longer uses');
  }

  /* Fiwano can carry every customer message, so it must be disclosed
     wherever this product offers that route. */
  const offersFiwano = fs.existsSync(path.join(root, 'backend', 'channels', 'fiwano.js'));
  if (offersFiwano) {
    assert.match(text, /Fiwano/i,
      'this product can route customer messages through Fiwano, so they must be named');
  }
});
