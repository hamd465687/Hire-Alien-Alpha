/* =====================================================================
   the-daily-report-tells-the-truth.test.js
   ---------------------------------------------------------------------
   "In the overview section, in the daily report card, when clicked on
    play report make sure the report that is spoken is correct. Right
    now it speaks 'your agent hasn't answered any conversation' but the
    agent took calls."

   The spoken report is built from one per-employee summary each. Where
   an employee had no running instance at that moment, main.js did not
   go and look — it substituted a made-up summary:

       { conversations: 0, captured: 0, flaggedForHuman: 0, ... }

   Zero is not "we do not know". It is a claim, and the report reads it
   out as one: "it has not handled any conversations in the last twenty
   four hours." An employee that took calls all morning and was stopped
   before the report was played is described as having done nothing.

   The real figures are not lost. They are written to a file in the
   business's own data folder as the work happens, precisely so that
   closing the app cannot erase the day — a fault this project has
   already fixed once, in getDailySummary itself. The fleet report
   simply never learned to read it.

   Making something up is worse than admitting ignorance, and worst of
   all when the made-up thing is zero, because zero sounds like an
   answer.
   ===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { StatsStore } = require('../../desktop-app/runtime-core/stats-store');
const { buildFleetReport, summaryFromDisk } =
  require('../../desktop-app/fleet-report');

/* A business's data folder, with a day's real work already written to
   it the way the running employee writes it. */
function aDayOfWork({ messages = 0, calls = 0, callSeconds = 0, captured = 0 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'report-'));
  const store = new StatsStore({ dataDir: dir, agentId: 'agt_1' });
  for (let i = 0; i < messages; i += 1) store.recordMessage({ captured: i < captured });
  for (let i = 0; i < calls; i += 1) store.recordCall({ seconds: Math.round(callSeconds / Math.max(calls, 1)) });
  store.flush();
  return dir;
}

/* =====================================================================
   1. THE REPORTED FAULT
===================================================================== */
test('AN EMPLOYEE THAT IS NOT RUNNING RIGHT NOW STILL REPORTS THE WORK IT DID TODAY', () => {
  const dir = aDayOfWork({ calls: 3, callSeconds: 540, messages: 2, captured: 1 });
  try {
    assert.strictEqual(typeof summaryFromDisk, 'function',
      'There is no way to read an employee\'s own day without a running instance, so the '
      + 'report has nothing to fall back on and goes on substituting zeros.');

    const summary = summaryFromDisk({
      dataDir: dir, agentId: 'agt_1', agentName: 'Kevin', role: 'orders', running: false,
    });

    assert.strictEqual(summary.calls, 3,
      `the employee took three calls today and its summary says ${summary.calls}`);
    assert.strictEqual(summary.conversations, 5,
      'conversations must count the calls as well as the messages — a day of phone orders is '
      + `not an empty day; it says ${summary.conversations}`);
    assert.strictEqual(summary.captured, 1, 'what was captured is part of the day too');
    assert.strictEqual(summary.running, false,
      'the summary must still say the employee is stopped — that is true and worth saying');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* =====================================================================
   2. AND THE SPOKEN REPORT SAYS SO
===================================================================== */
test('AND THE SPOKEN REPORT DOES NOT CLAIM A BUSY DAY WAS AN EMPTY ONE', () => {
  const dir = aDayOfWork({ calls: 3, callSeconds: 540 });
  try {
    const summary = summaryFromDisk({
      dataDir: dir, agentId: 'agt_1', agentName: 'Kevin', role: 'orders', running: false,
    });
    const report = buildFleetReport([summary]);

    assert.ok(!/has not handled any conversations|have not handled any conversations/i.test(report.script),
      'The report says the employee handled nothing, on a day it took three calls. That '
      + `sentence is the whole complaint: "${report.script}"`);

    assert.match(report.script, /\b3\b|\bthree\b/i,
      `the three calls should appear in what is spoken: "${report.script}"`);
    assert.strictEqual(report.totals.conversations, 3,
      'the figure on the card must match the one being read aloud');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* =====================================================================
   3. AND A GENUINELY EMPTY DAY IS STILL REPORTED AS EMPTY
   ---------------------------------------------------------------------
   The fix must not become "always claim some work happened". An owner
   whose employee really did nothing needs to hear that, because it is
   usually the first sign something is wrong.
===================================================================== */
test('AND A DAY WITH NOTHING IN IT IS STILL REPORTED AS A DAY WITH NOTHING IN IT', () => {
  const dir = aDayOfWork({});
  try {
    const summary = summaryFromDisk({
      dataDir: dir, agentId: 'agt_1', agentName: 'Kevin', role: 'orders', running: true,
    });
    const report = buildFleetReport([summary]);
    assert.strictEqual(report.totals.conversations, 0);
    assert.match(report.script, /not handled any conversations/i,
      `a genuinely quiet day must still be reported honestly: "${report.script}"`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* =====================================================================
   4. AND A FOLDER WITH NO FIGURES IN IT DOES NOT INVENT ANY
===================================================================== */
test('AND AN EMPLOYEE WITH NO FIGURES ON DISK REPORTS ZERO WITHOUT ERROR', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'report-empty-'));
  try {
    const summary = summaryFromDisk({
      dataDir: dir, agentId: 'never_ran', agentName: 'New', role: 'support', running: false,
    });
    assert.strictEqual(summary.conversations, 0);
    assert.strictEqual(summary.agentName, 'New');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* =====================================================================
   5. AND THE APP ACTUALLY USES IT
   ---------------------------------------------------------------------
   Everything above is a function that could sit in the tree doing
   nothing. main.js cannot be loaded without Electron, so what can be
   checked is that the invented summary of zeros is gone from the one
   place that built it.
===================================================================== */
test('AND THE APP NO LONGER INVENTS A SUMMARY OF ZEROS', () => {
  const main = fs.readFileSync(
    path.join(__dirname, '..', '..', 'desktop-app', 'main.js'), 'utf8');

  const handler = main.slice(main.indexOf("ipcMain.handle('get-fleet-report'"));
  const body = handler.slice(0, handler.indexOf('});') + 3);

  assert.ok(/summaryFromDisk\(/.test(body),
    'The fleet report still does not read an employee\'s own figures from disk, so a stopped '
    + 'employee goes on being described as having done nothing.');

  assert.ok(!/conversations: 0, captured: 0, flaggedForHuman: 0/.test(body),
    'The invented summary of zeros is still there. Zero is not "we do not know" — the report '
    + 'reads it out as a claim, and it was a false one.');
});
