/* =====================================================================
   app-figures-and-boss-memory.test.js
   ---------------------------------------------------------------------
   The desktop-app half of this round. Split into its own file ON
   PURPOSE: the test runner skips any file that reaches into the app
   folder, because a server-only package has no app to drive. With the
   server checks in the same file, those were being skipped on every
   deployment too — and the bell, the graph and the trial fix are
   exactly the things a deployment needs to verify.

   What is here needs the app and only the app:

     "in the stats section the stats are wrong, they are not updated in
      real time, like tokens in and tokens out"

     "the daily report it plays is wrong"

     "when asked how many calls it says first 'I don't know' then tells
      'I handled N calls'... it should have a record of previous
      conversations with the boss"
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const os = require('os');
const fs = require('fs');

const APP = path.join(__dirname, '..', '..', 'desktop-app');
const hasApp = fs.existsSync(path.join(APP, 'runtime-core', 'stats-store.js'));
const whenApp = hasApp ? test : (name) => test(name, { skip: 'desktop-app is not in this copy' }, () => {});


whenApp('TOKENS IN AND OUT SURVIVE CLOSING THE APP', () => {
  /* The report was "the stats are wrong, not updated in real time".
     They were not stale — they were discarded. Every figure lived in a
     plain object created when the runtime started, so closing the
     window set them all back to zero. */
  const { StatsStore } = require(path.join(APP, 'runtime-core', 'stats-store.js'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ha-stats-'));

  let store = new StatsStore({ dataDir: dir, agentId: 'a1', log: () => {} });
  for (let i = 0; i < 5; i++) {
    store.recordMessage({ responseMs: 500, inputTokens: 120, outputTokens: 45, captured: i % 2 === 0 });
  }
  store.recordCall({ seconds: 95 });
  store.flush();

  /* Reopening the app is a fresh object reading the same folder. */
  store = new StatsStore({ dataDir: dir, agentId: 'a1', log: () => {} });
  const l = store.lifetime();

  assert.strictEqual(l.messages, 5, 'messages were lost when the app restarted');
  assert.strictEqual(l.inputTokens, 600, 'tokens in were lost when the app restarted');
  assert.strictEqual(l.outputTokens, 225, 'tokens out were lost when the app restarted');
  assert.strictEqual(l.avgResponseMs, 500, 'the average reply time was lost');
  assert.strictEqual(l.calls, 1, 'and the call was lost');

  fs.rmSync(dir, { recursive: true, force: true });
});

whenApp('A PHONE CALL COUNTS AS WORK, which it never did before', () => {
  /* The Stats screen and the daily report were both built from the
     message path only. Calls arrive on a different route, so a day of
     twenty phone orders reported zero activity. */
  const { StatsStore } = require(path.join(APP, 'runtime-core', 'stats-store.js'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ha-stats2-'));
  const store = new StatsStore({ dataDir: dir, agentId: 'a2', log: () => {} });

  store.recordCall({ seconds: 120 });
  store.recordCall({ seconds: 60 });

  const day = store.day();
  assert.strictEqual(day.calls, 2, 'calls must be counted in the day');
  assert.strictEqual(day.callSeconds, 180, 'and their length, so "how long on the phone" works');

  const recent = store.recent(7);
  assert.strictEqual(recent.length, 7, 'seven days asked for, seven days back');
  assert.strictEqual(recent[recent.length - 1].calls, 2, 'today carries them');
  assert.strictEqual(recent[0].calls, 0, 'and an untouched day is a zero');

  fs.rmSync(dir, { recursive: true, force: true });
});

/* =====================================================================
   5. THE BOSS CONVERSATION
===================================================================== */
whenApp('THE EMPLOYEE REMEMBERS WHAT ITS EMPLOYER ALREADY ASKED', () => {
  /* Every question used to be sent on its own, with no record of
     anything either of them had said. So "and how many yesterday?" was
     unanswerable, and a correction had to be repeated every time. It
     was a new employee on its first day, every time. */
  const { BossLog } = require(path.join(APP, 'runtime-core', 'boss-log.js'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ha-boss-'));

  let log = new BossLog({ dataDir: dir, agentId: 'a1', log: () => {} });
  log.record('how many calls today?', 'Eleven, nine of them orders.');
  log.record('and yesterday?', 'Fourteen.');

  /* Reopening the app must not lose it. */
  log = new BossLog({ dataDir: dir, agentId: 'a1', log: () => {} });
  const section = log.asPromptSection().join('\n');

  assert.match(section, /EARLIER CONVERSATIONS/i, 'the history must reach the prompt');
  assert.match(section, /how many calls today\?/, 'with what was actually asked');
  assert.match(section, /Eleven, nine of them orders\./, 'and what was actually answered');
  assert.match(section, /spoken with them 2 times/,
    'and how long they have been working together, which is what makes it a relationship '
    + 'rather than a series of strangers');

  assert.strictEqual(log.stats().totalEver, 2);

  /* It must stay bounded: a prompt that grows forever crowds out the
     figures it is supposed to be reporting. */
  for (let i = 0; i < 80; i++) log.record('q' + i, 'a' + i);
  assert.ok(log.recent(100).length <= 40,
    `the history grew to ${log.recent(100).length} exchanges — it must be bounded`);
  assert.strictEqual(log.stats().totalEver, 82, 'while still counting everything that happened');

  fs.rmSync(dir, { recursive: true, force: true });
});

whenApp('IT IS FORBIDDEN FROM HEDGING AND THEN ANSWERING', () => {
  /* The exact reported behaviour: "it says first I don't know then
     tells I handled N calls". A model told both to be careful and to be
     helpful hedges, looks, then answers — out loud, in front of its
     employer. The figures are already in the prompt, so there is
     nothing to be unsure about. */
  const src = fs.readFileSync(path.join(APP, 'runtime-core', 'server-core.js'), 'utf-8');
  const from = src.indexOf('function buildManagerPrompt(');
  assert.ok(from > -1, 'the manager prompt must exist');
  const fn = src.slice(from, src.indexOf('\n  }\n', from));

  assert.match(fn, /FIRST sentence/,
    'nothing requires the answer to come first');
  assert.match(fn, /I don\\'t know/,
    'the hedge must be ruled out by name — "be confident" does not work on a model');
  assert.match(fn, /Never correct yourself in the same reply/,
    'the self-correction in a single answer is the other half of what the owner saw');
  assert.match(fn, /bossLog\.asPromptSection\(\)/,
    'the earlier conversation must be put in front of the model, or there is no memory at all');
});

/* =====================================================================
   "I DO NOT HAVE PERMISSION TO MAINTAIN RECORDS"
   ---------------------------------------------------------------------
   THE OWNER'S REPORT, in their words: "when asked how many calls the
   agent has answered today, it responds that it does not have
   permission to maintain records."

   The figures were never missing. Driving the real runtime and
   capturing the prompt it sends shows the answer sitting in it in plain
   words. The employee was refusing to read something it had.

   The cause was a contradiction in the prompt, and the ORDER of it. A
   grant of permission existed but came near the end, and three lines
   above it stood "if you are asked something you cannot know, say you
   do not know — a wrong answer to your employer is worse than an
   admission". Given two instructions pulling opposite ways a model
   takes the cautious one, because refusing cannot be wrong.

   So: the grant comes first, the honesty rule is scoped so it cannot be
   read as covering the figures, and the forbidden refusals are named by
   SHAPE rather than by one sentence — "never say you lack access" did
   not stop "I do not have permission to maintain records", because that
   is a claim about permission and record-keeping rather than access.
===================================================================== */
whenApp('the permission to read its own records comes BEFORE the honesty rule', () => {
  const core = fs.readFileSync(path.join(APP, 'runtime-core', 'server-core.js'), 'utf8');
  const prompt = core.slice(core.indexOf('function buildManagerPrompt'));
  const body = prompt.slice(0, prompt.indexOf('\n  }\n'));

  const grant = body.indexOf('YOU KEEP RECORDS');
  const honesty = body.indexOf('then say you do not know');

  assert.ok(grant > -1, 'the prompt no longer grants permission to read its own records at all');
  assert.ok(honesty > -1, 'the honesty rule should still exist — it is right, just scoped');
  assert.ok(grant < honesty,
    'The honesty rule comes BEFORE the permission grant again. That ordering is the fault: a '
    + 'model handed "say you do not know" and then a grant takes the cautious one, because '
    + 'refusing is the answer that cannot be wrong. The grant is the frame everything after '
    + 'it is read inside, so it has to come first.');
});

whenApp('the refusals are forbidden by shape, not by one sentence', () => {
  const core = fs.readFileSync(path.join(APP, 'runtime-core', 'server-core.js'), 'utf8');
  const prompt = core.slice(core.indexOf('function buildManagerPrompt'));
  const body = prompt.slice(0, prompt.indexOf('\n  }\n'));

  /* Each of these is a phrasing the employee has actually used or could
     reach for. A rule naming only one of them leaves the others open,
     which is how "never say you lack access" produced "I do not have
     permission to maintain records". */
  for (const shape of [/permission to keep, maintain or access/i, /cannot track, log or remember/i,
    /no access to your call history/i, /unable to check how many/i, /just an AI/i]) {
    assert.match(body, shape,
      `the prompt does not forbid this shape of refusal: ${shape}`);
  }

  assert.match(body, /zero, say zero/i,
    'A quiet day must have an answer too. Without this, "no calls yet" reads to the model as '
    + 'nothing to report, and it goes back to hedging.');
});

whenApp('the honesty rule is scoped so it cannot swallow the figures', () => {
  const core = fs.readFileSync(path.join(APP, 'runtime-core', 'server-core.js'), 'utf8');
  const prompt = core.slice(core.indexOf('function buildManagerPrompt'));
  const body = prompt.slice(0, prompt.indexOf('\n  }\n'));

  assert.match(body, /genuinely NOT in this briefing/,
    'the rule must say it applies only to things actually absent');
  assert.match(body, /never applies to your\\n.*own figures|It never applies to your/,
    'and must say explicitly that it does not cover its own figures, or the model will '
    + 'apply it to them again');
});
