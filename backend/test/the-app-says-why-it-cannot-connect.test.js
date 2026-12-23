/* =====================================================================
   the-app-says-why-it-cannot-connect.test.js
   ---------------------------------------------------------------------
   "Told you the app problem and it still does not connect with the
    website ... check what's the bug, what's missing."

   Three releases were spent on the delivery machinery — how work is
   queued, how it is collected, which signal the banner reads. Each
   round the machinery got better and the owner's problem did not
   change, because the problem was never in the machinery.

   It was this, in the app, around the heartbeat that runs every
   twenty seconds:

       } catch {
         // Offline or the backend is down — try again next time round.
       }

   A wrong address in the settings file, no network, a sleeping
   server, a revoked key, a certificate problem — every one of them
   landed in that empty block. The app went on looking perfectly
   healthy. The ONLY symptom anywhere in the whole product was a
   sentence on the website saying the employee was not connected,
   which is the screen the owner can do least about.

   An error that is caught and thrown away is worse than one never
   caught: the program carries on and the person is left guessing.
   Three rounds of guessing is what it cost, and no amount of further
   cleverness in the delivery machinery would have ended it.

   So this file is about the app being able to SAY what is wrong.
   ===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const { createLinkHealth, describe: describeOutcome, REPEAT_AFTER_MS } =
  require('../../desktop-app/runtime-core/link-health');

/* =====================================================================
   1. EVERY WAY THIS CAN FAIL PRODUCES SOMETHING A PERSON CAN ACT ON
===================================================================== */
test('EVERY WAY THE LINK CAN FAIL IS EXPLAINED IN WORDS THE OWNER CAN ACT ON', () => {
  const cases = [
    {
      what: 'the settings file has no Hire Alien address at all',
      raw: { hasAddress: false },
      mustMention: [/settings file/i, /again/i],
    },
    {
      what: 'this computer cannot reach the address',
      raw: { ok: false, url: 'https://www.hirealien.com/api', error: 'getaddrinfo ENOTFOUND www.hirealien.com' },
      /* The raw reason is repeated rather than paraphrased:
         "ENOTFOUND" tells somebody the address is wrong, and no
         friendly rewording carries that. */
      mustMention: [/hirealien\.com/, /ENOTFOUND/],
    },
    {
      what: 'the key was refused',
      raw: { ok: false, status: 401, url: 'https://www.hirealien.com/api' },
      mustMention: [/key/i, /settings file/i],
    },
    {
      what: 'the server answered with an error',
      raw: { ok: false, status: 502, url: 'https://www.hirealien.com/api' },
      mustMention: [/502/],
    },
  ];

  const silent = [];
  for (const c of cases) {
    const health = createLinkHealth();
    const said = health.record(c.raw);
    if (!said || !said.message) { silent.push(c.what); continue; }
    for (const pattern of c.mustMention) {
      assert.match(said.message, pattern,
        `when ${c.what}, the owner is told: "${said.message}" — which does not mention ${pattern}`);
    }
    assert.strictEqual(said.level, 'error',
      `when ${c.what}, this should be reported as an error rather than chat`);
    /* And it must say what the consequence is, because "could not
       reach" on its own does not tell somebody their customers are
       being turned away. */
    assert.match(said.message, /not connected|nobody is available|never connect/i,
      `when ${c.what}, nothing tells the owner what it means for their customers: "${said.message}"`);
  }

  assert.deepStrictEqual(silent, [],
    'These failures produce no message at all, which is the fault this file exists to end: '
    + silent.join('; '));
});

/* =====================================================================
   2. AND IT IS NOT SAID EVERY TWENTY SECONDS
   ---------------------------------------------------------------------
   The heartbeat runs three times a minute. A message every time is
   noise, and noise is exactly how a real message gets missed — which
   is the same failure as saying nothing, arrived at from the other
   direction.
===================================================================== */
test('AND THE SAME BAD NEWS IS NOT REPEATED EVERY TWENTY SECONDS', () => {
  let clock = 1_000_000;
  const health = createLinkHealth({ now: () => clock });
  const failing = { ok: false, url: 'https://www.hirealien.com/api', error: 'socket hang up' };

  assert.ok(health.record(failing), 'the first failure must be announced');

  let repeats = 0;
  for (let i = 0; i < 15; i += 1) {           // five minutes of heartbeats
    clock += 20_000;
    if (health.record(failing)) repeats += 1;
  }
  assert.ok(repeats <= 1,
    `the same failure was announced ${repeats} more times inside five minutes. A log that `
    + 'repeats itself three times a minute is a log nobody reads.');

  /* But it must not go quiet for ever either: somebody who opens the
     app an hour later needs to see that it is still broken. */
  clock += REPEAT_AFTER_MS + 1000;
  assert.ok(health.record(failing),
    'after five minutes the problem should be mentioned again, or an owner who looks later '
    + 'sees a clean log and a broken employee');
});

/* =====================================================================
   3. AND A DIFFERENT PROBLEM IS NOT MISTAKEN FOR THE SAME ONE
===================================================================== */
test('AND A DIFFERENT PROBLEM IS ANNOUNCED EVEN IF ONE WAS JUST ANNOUNCED', () => {
  let clock = 1_000_000;
  const health = createLinkHealth({ now: () => clock });

  assert.ok(health.record({ ok: false, url: 'https://a.example/api', error: 'socket hang up' }));
  clock += 20_000;
  const second = health.record({ ok: false, url: 'https://a.example/api', status: 401 });
  assert.ok(second,
    'the key being refused is different news from the network being down, and the owner has to '
    + 'be told, because the two need completely different actions');
  assert.match(second.message, /key/i);
});

/* =====================================================================
   4. AND RECOVERY IS ANNOUNCED, ONCE
===================================================================== */
test('AND COMING BACK IS ANNOUNCED ONCE, NOT EVERY TWENTY SECONDS', () => {
  let clock = 1_000_000;
  const health = createLinkHealth({ now: () => clock });

  health.record({ ok: false, url: 'https://www.hirealien.com/api', error: 'offline' });
  clock += 20_000;

  const back = health.record({ ok: true, url: 'https://www.hirealien.com/api' });
  assert.ok(back, 'coming back must be announced — it is the thing the owner is waiting for');
  assert.match(back.message, /Connected/i);
  assert.strictEqual(back.level, 'info');

  let chatter = 0;
  for (let i = 0; i < 30; i += 1) {
    clock += 20_000;
    if (health.record({ ok: true, url: 'https://www.hirealien.com/api' })) chatter += 1;
  }
  assert.strictEqual(chatter, 0,
    `a healthy app announced itself ${chatter} more times. An app that says it is fine three `
    + 'times a minute teaches people to stop reading the log, and then the one line that '
    + 'mattered goes past unread.');
});

/* =====================================================================
   5. AND THE SCREEN CAN SHOW IT, NOT ONLY THE LOG
   ---------------------------------------------------------------------
   A log line scrolls away. The owner's question — "is my employee
   connected?" — deserves an answer that is still on the screen when
   they look.
===================================================================== */
test('AND THERE IS A CURRENT STATE FOR THE SCREEN, NOT JUST A LINE IN THE LOG', () => {
  const health = createLinkHealth();

  const before = health.state();
  assert.strictEqual(before.connected, false);
  assert.strictEqual(before.known, false,
    'before anything has happened the app must not claim to know it is disconnected');

  health.record({ ok: true, url: 'https://www.hirealien.com/api' });
  const good = health.state();
  assert.strictEqual(good.connected, true);
  assert.match(good.summary, /Connected/i);
  assert.ok(good.at, 'the state should say when it was last true');
  assert.strictEqual(good.url, 'https://www.hirealien.com/api',
    'the screen must name the address, so an owner whose site has moved can see it is the old one');

  health.record({ ok: false, url: 'https://www.hirealien.com/api', error: 'socket hang up' });
  const bad = health.state();
  assert.strictEqual(bad.connected, false);
  assert.match(bad.summary, /socket hang up/);
});

/* =====================================================================
   6. AND THE APP ACTUALLY USES IT
   ---------------------------------------------------------------------
   Everything above is a module that could sit in the tree doing
   nothing. main.js cannot be loaded without Electron — which is why
   this logic lives here at all — so what can be checked is that the
   heartbeat no longer throws its failures away, and that it hands
   them to this.
===================================================================== */
test('AND THE APP\'S HEARTBEAT NO LONGER THROWS ITS FAILURES AWAY', () => {
  const main = fs.readFileSync(
    path.join(__dirname, '..', '..', 'desktop-app', 'main.js'), 'utf8');

  assert.ok(/require\(['"]\.\/runtime-core\/link-health['"]\)/.test(main),
    'main.js does not use link-health at all, so none of the above reaches the owner');

  assert.ok(/linkHealth|recordLinkOutcome/.test(main),
    'main.js never records what happened when it talked to the platform');

  /* THE CATCH ITSELF, not merely the file.

     The first version of this checked that recordLinkOutcome appeared
     somewhere in main.js. Deleting the call inside the heartbeat's
     catch — the exact line that ends three releases of silence — left
     the other calls behind and the check passed happily. A test that
     is satisfied by a word appearing anywhere in a two-thousand-line
     file is not testing a place. */
  /* The function's own body, and its LAST catch — the one that wraps
     the whole conversation with the platform. It has inner catches of
     its own (reading a JSON body that may not be JSON), and matching
     the first one found those instead, which made this pass while the
     block that mattered was empty. */
  const from = main.indexOf('async function heartbeatSweep');
  const sweep = main.slice(from, main.indexOf('\n}', from) + 2);
  const theCatch = sweep.slice(sweep.lastIndexOf('} catch'));
  assert.ok(/recordLinkOutcome\(/.test(theCatch),
    'The heartbeat still catches its failures without recording them. That one block is why '
    + 'an owner spent three releases unable to find out why their AI employee would not '
    + 'connect: a wrong address, no network, a sleeping server and a refused key all landed '
    + 'in it and the app went on looking healthy.');
  assert.ok(/err/.test(theCatch),
    'the catch does not even take the error, so whatever went wrong cannot be reported');

  /* The exact block that cost three releases. */
  assert.ok(!/\}\s*catch\s*\{\s*\n\s*\/\/ Offline or the backend is down — try again next time round\.\s*\n\s*\}/.test(main),
    'The heartbeat still ends in a catch block that discards the error with a comment saying it '
    + 'will try again later. That block is why an owner spent three releases unable to find out '
    + 'why their employee would not connect.');
});
