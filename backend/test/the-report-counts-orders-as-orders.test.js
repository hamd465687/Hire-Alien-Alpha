/* =====================================================================
   the-report-counts-orders-as-orders.test.js
   ---------------------------------------------------------------------
   THE OWNER'S REPORT: "in the overview section the report it plays is
   a bit wrong — like 'agent handled 6 conversations and 6 orders'. My
   agent had handled 6 conversations but not 6 orders."

   Both numbers came from the same place. `captured` counted any
   conversation in which the model returned a field of ANY kind — a
   name, a phone number, a flag — so on a day of ordinary enquiries it
   equalled the conversation count exactly. The report then put the
   role's noun on it and said "orders".

   Two numbers that are always equal are one number wearing two hats,
   and the second hat was a lie about the business's day. An owner who
   hears "6 orders" goes looking for six orders.

   An order is a job that FINISHED: the order confirmed, the
   appointment booked, the complaint registered. The app already knew
   when that happened — it is the moment it raises an urgent
   notification — and the figure simply never reached the report.
   ===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const os = require('os');
const fs = require('fs');

const { buildFleetReport } = require('../../desktop-app/fleet-report');
const { StatsStore } = require('../../desktop-app/runtime-core/stats-store');

/* A day of six conversations in which details were picked up every
   time and nothing was ever confirmed. The reported case, exactly. */
const SIX_ENQUIRIES = {
  agentName: 'Zara', role: 'orders', running: true,
  conversations: 6, captured: 6, completed: 0, flaggedForHuman: 0,
};

test('SIX CONVERSATIONS WITH NO ORDERS ARE NOT REPORTED AS SIX ORDERS', () => {
  const report = buildFleetReport([SIX_ENQUIRIES]);

  assert.doesNotMatch(report.script, /6 orders/,
    `The report says six orders about a day with none in it: "${report.script}"`);
  assert.doesNotMatch(report.script, /captured 6/,
    'and it must not say "captured 6" either — that is the same claim in other words');

  assert.match(report.script, /6 conversations/,
    'the conversation count is right and must still be said');
  assert.strictEqual(report.totals.completed, 0, 'and nothing was completed');
});

test('AND A REAL ORDER IS STILL CALLED AN ORDER', () => {
  const report = buildFleetReport([{ ...SIX_ENQUIRIES, captured: 5, completed: 2 }]);

  assert.match(report.script, /completed 2 orders/,
    `two confirmed orders must be reported as two orders: "${report.script}"`);
  assert.strictEqual(report.totals.completed, 2);
});

test('AND ONE ORDER IS NOT "1 ORDERS"', () => {
  const report = buildFleetReport([{ ...SIX_ENQUIRIES, completed: 1 }]);
  assert.match(report.script, /completed 1 order\b/,
    `read aloud, "1 orders" is how a report stops sounding like a person: "${report.script}"`);
});

test('AND THE ROLE DECIDES THE WORD — A CLINIC BOOKS, IT DOES NOT SELL', () => {
  const report = buildFleetReport([{
    agentName: 'Noor', role: 'appointment', running: true,
    conversations: 4, captured: 4, completed: 3, flaggedForHuman: 0,
  }]);
  assert.match(report.script, /3 appointments|3 bookings/i,
    `a receptionist completes bookings, not orders: "${report.script}"`);
  assert.doesNotMatch(report.script, /orders/i, 'and never the wrong noun');
});

/* =====================================================================
   THE FIGURE ITSELF, NOT JUST THE SENTENCE
   ---------------------------------------------------------------------
   The wording above is only honest if something counts finished jobs.
   This writes a real day through the real store and reads it back.
===================================================================== */
test('A FINISHED JOB IS COUNTED, AND A CAPTURED DETAIL IS NOT COUNTED AS ONE', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'report-figures-'));
  try {
    const store = new StatsStore({ dataDir: dir, agentId: 'agent_under_test' });

    /* Five enquiries where the model picked something up, and one
       where the customer actually confirmed. */
    for (let i = 0; i < 5; i += 1) {
      store.recordMessage({ responseMs: 400, captured: true, completed: false });
    }
    store.recordMessage({ responseMs: 400, captured: true, completed: true });

    const day = store.day();
    assert.strictEqual(day.messages, 6, 'six conversations happened');
    assert.strictEqual(day.captured, 6, 'details were picked up in all six');
    assert.strictEqual(day.completed, 1,
      'but only one job finished. If this equals six, the report will say six orders again — '
      + 'the two figures must be able to differ, or they are one figure with two names.');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* =====================================================================
   AND THE FIGURE REACHES THE REPORT FROM BOTH SOURCES
   ---------------------------------------------------------------------
   A running employee hands over its own summary; a stopped one is read
   from disk. Both paths feed the same report, and a figure present in
   one and missing from the other is how a report comes to depend on
   whether the app happened to be running.
===================================================================== */
test('THE FINISHED-JOB COUNT SURVIVES BOTH WAYS OF BUILDING A SUMMARY', () => {
  const liveSrc = fs.readFileSync(
    path.join(__dirname, '..', '..', 'desktop-app', 'runtime-core', 'server-core.js'), 'utf8');
  assert.match(liveSrc, /completed: dayFigures\.completed/,
    'a running employee must report its finished jobs');
  assert.match(liveSrc, /completed: !!\(extractedData && extractedData\.task_complete\)/,
    'and must count them from the flag that means the job finished, not from "a field came back"');

  const diskSrc = fs.readFileSync(
    path.join(__dirname, '..', '..', 'desktop-app', 'fleet-report.js'), 'utf8');
  assert.match(diskSrc, /completed: \(day && day\.completed\) \|\| 0/,
    'and an employee that is stopped must report the same figure, read from disk — otherwise '
    + 'the report changes its story depending on whether the app is running');
});
