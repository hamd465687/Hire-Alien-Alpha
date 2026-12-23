/* =====================================================================
   activity-section.test.js
   ---------------------------------------------------------------------
   "I want the CRM to have a clean, simple and professional activity
    management system. Instead of displaying every message an AI agent
    sends or receives, the system should automatically create one
    structured activity card based on the agent's role and the outcome
    of the interaction... All activities should initially appear under
    Pending and remain there until the business owner or an employee
    takes action and marks them as completed."

   WHAT THIS REPLACES

   The Customers screen showed every conversation with its transcript
   open underneath it. Accurate, and the wrong shape for the person
   using it: nobody wants to read forty messages to work out that two
   pizzas need making.

   So: one card per piece of work, built from the ROLE of the employee
   that took it, with two states and one action. The conversation is
   still kept in the record — it is the agent's memory — and is
   deliberately never drawn on the card.

   The tests below cover the parts that can be got wrong silently: a
   completed activity that still counts as pending, a card that leaks
   the transcript back in, an action only the AI can take, and a list
   that quietly omits a stopped agent's work.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const APP = path.join(__dirname, '..', '..', 'desktop-app');
const hasApp = fs.existsSync(path.join(APP, 'runtime-core', 'crm.js'));
const when = hasApp ? test : (name) => test(name, { skip: 'desktop-app is not in this copy' }, () => {});

const read = (...p) => fs.readFileSync(path.join(APP, ...p), 'utf8');

function freshCrm() {
  const { Crm } = require(path.join(APP, 'runtime-core', 'crm.js'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ha-act-'));
  return new Crm({ agentId: 'ag_1', dataDir: dir, onChange: () => {}, log: () => {} });
}

/* =====================================================================
   1. PENDING UNTIL A PERSON SAYS OTHERWISE
===================================================================== */
when('everything the AI records starts in Pending', () => {
  const crm = freshCrm();

  crm.touch({ channel: 'whatsapp', from: '+15550101', kind: 'order',
    extracted: { items: [{ name: 'Pizza', quantity: 2 }], name: 'Sara' } });
  crm.touch({ channel: 'phone', callId: 'c1', kind: 'complaint',
    extracted: { issue_summary: 'cold food' } });

  const c = crm.counts();
  assert.equal(c.pending, 2, 'new work must land in Pending, waiting for a person');
  assert.equal(c.completed, 0);
  assert.equal(crm.list({ activity: 'pending' }).length, 2);
  assert.equal(crm.list({ activity: 'completed' }).length, 0);
});

when('an activity moves to Completed only when a person marks it', () => {
  const crm = freshCrm();
  /* A real order: an activity has to have an outcome, or it is a
     conversation rather than a thing to do. */
  crm.touch({ channel: 'whatsapp', from: '+1', kind: 'order',
    extracted: { name: 'Sara', items: [{ name: 'Pizza', quantity: 1 }] } });
  const rec = crm.list({})[0];

  /* The AI can take an order. Only the business knows whether the
     pizza was made, so completion is a human act and is attributed. */
  const done = crm.complete(rec.id, 'Owner');

  assert.ok(done.completedAt, 'nothing recorded when it was completed');
  assert.equal(done.completedBy, 'Owner', 'nothing recorded who completed it');
  assert.equal(done.status, 'done',
    'the older per-agent screen would still show this as outstanding');

  const c = crm.counts();
  assert.equal(c.pending, 0, 'a completed activity still counts as pending');
  assert.equal(c.completed, 1);
  assert.equal(c.completedToday, 1, 'completed today should count what was completed today');
});

when('completed work stays readable, and can be reopened', () => {
  const crm = freshCrm();
  crm.touch({ channel: 'whatsapp', from: '+1', kind: 'order',
    extracted: { items: [{ name: 'Pizza', quantity: 1 }] } });
  const rec = crm.list({})[0];

  crm.complete(rec.id, 'Owner');
  const kept = crm.list({ activity: 'completed' })[0];
  assert.ok(kept, 'a completed activity disappeared instead of being kept for reference');
  assert.deepEqual(kept.details.items, [{ name: 'Pizza', quantity: 1 }],
    'the details were lost when it was completed');

  /* Marked done by mistake. */
  crm.reopen(rec.id);
  assert.equal(crm.counts().pending, 1, 'reopening did not put it back in Pending');
  assert.ok(!crm.list({})[0].completedAt, 'it still claims to be completed');
});

when('completing the same activity twice is not an error and does not double-count', () => {
  const crm = freshCrm();
  crm.touch({ channel: 'website', from: 'web_1', kind: 'order',
    extracted: { items: [{ name: 'Pizza', quantity: 1 }] } });
  const rec = crm.list({})[0];

  crm.complete(rec.id, 'Owner');
  const again = crm.complete(rec.id, 'Someone else');

  assert.ok(again, 'completing twice threw instead of being ignored');
  assert.equal(again.completedBy, 'Owner',
    'a second press overwrote who actually dealt with it');
  assert.equal(crm.counts().completed, 1, 'it was counted as completed twice');
});

/* =====================================================================
   1b. AN ACTIVITY IS AN OUTCOME, NOT A CONVERSATION
===================================================================== */
when('a call where nothing was ordered is not an order waiting to be fulfilled', () => {
  const crm = freshCrm();

  /* A real order. */
  crm.touch({ channel: 'phone', callId: 'c1', kind: 'order',
    extracted: { items: [{ name: 'Pizza', quantity: 2 }], name: 'Sara' } });

  /* And the call the owner actually reported: the AI greeted them,
     heard nothing, and the call ended. Nothing was ordered. Putting
     this in Pending asks the owner to fulfil an order that does not
     exist, and buries the real one next to it. */
  crm.touch({ channel: 'phone', callId: 'c2', kind: 'order', from: '+15550111',
    turn: { who: 'agent', text: 'Thank you for calling, how can I help you today?' } });

  const c = crm.counts();
  assert.equal(c.pending, 1,
    'a call that produced no order is still being shown as work waiting to be done');
  assert.equal(c.noOutcome, 1, 'it is not counted as having produced nothing either');

  const cards = crm.list({ activity: 'pending' });
  assert.equal(cards.length, 1, 'the empty call still has a card');
  assert.equal(cards[0].callId, 'c1', 'the wrong one survived');
});

when('knowing who called is not by itself an outcome', () => {
  const crm = freshCrm();
  /* The AI got their name and number and nothing else. That is how to
     reach somebody, not a thing to do. */
  crm.touch({ channel: 'whatsapp', from: '+15550101', kind: 'order',
    extracted: { name: 'Dan', phone: '+15550101' } });

  assert.equal(crm.counts().pending, 0,
    'a conversation where only the caller\'s name was captured is being shown as work');
  assert.equal(crm.counts().noOutcome, 1);
});

when('anything the business could act on counts as an outcome', () => {
  const { hasOutcome } = require(path.join(APP, 'runtime-core', 'crm.js'));

  assert.equal(hasOutcome({ details: { items: [{ name: 'Pizza', quantity: 1 }] } }), true,
    'an order is an outcome');
  assert.equal(hasOutcome({ details: { issue_summary: 'cold food' } }), true,
    'a complaint is an outcome');
  assert.equal(hasOutcome({ details: {}, reference: 'ORD-AB123' }), true,
    'a reference the customer is holding is an outcome — they may quote it');
  assert.equal(hasOutcome({ details: {}, notes: [{ text: 'call them back' }] }), true,
    'something somebody wrote down is an outcome');
  assert.equal(hasOutcome({ details: {}, status: 'needs_attention' }), true,
    'the AI asking for a person IS the action');

  assert.equal(hasOutcome({ details: { name: 'Dan', phone: '+1' } }), false,
    'a name and a number alone are not a thing to do');
  assert.equal(hasOutcome({ details: {} }), false, 'nothing captured is not an outcome');
  assert.equal(hasOutcome({ details: { answered: false } }), false,
    'the AI answering "no" to a question is not work for the business');
  assert.equal(hasOutcome({}), false);
});

when('a conversation with no outcome is counted and explained, never hidden', () => {
  const main = read('main.js');
  const rend = read('renderer', 'renderer.js');
  const html = read('renderer', 'index.html');

  /* Hiding these would hide the failure they indicate: a run of calls
     that came to nothing is how an owner finds out the AI is not
     getting anywhere with the calls it takes. */
  assert.match(main, /noOutcome/,
    'the count of conversations that produced nothing never reaches the app');
  assert.match(html, /id="act-nooutcome"/,
    'there is nowhere to say how many conversations came to nothing');
  assert.match(rend, /produced nothing to action/,
    'the activity section silently drops conversations that produced nothing, so a day of '
    + 'failed calls looks identical to a quiet day');

  /* The visibility rule itself, not just the words: an earlier
     version of this test passed with the line permanently hidden,
     because the sentence was still sitting there in the source. */
  assert.match(rend, /noneEl\.hidden = none === 0 \|\| state !== 'pending';/,
    'the line is hidden regardless of how many conversations came to nothing, so the count '
    + 'is computed and never shown');
});

/* =====================================================================
   2. ONE CARD PER PIECE OF WORK, NOT PER MESSAGE
===================================================================== */
when('many messages from one customer stay a single activity', () => {
  const crm = freshCrm();

  /* Four messages, one conversation. If this made four cards the list
     would be the message log it was built to replace. The order is
     captured on the last one, as it would be on a real conversation. */
  for (const text of ['hi', 'can I order', 'two pizzas', 'yes thats right']) {
    crm.touch({ channel: 'whatsapp', from: '+15550101', turn: { who: 'customer', text } });
  }
  crm.touch({ channel: 'whatsapp', from: '+15550101',
    extracted: { items: [{ name: 'Pizza', quantity: 2 }] } });

  assert.equal(crm.list({}).length, 1,
    'each message became its own card, which is exactly the clutter this replaces');
  assert.equal(crm.counts().pending, 1);
});

when('two different calls from the same number are two activities', () => {
  const crm = freshCrm();
  crm.touch({ channel: 'phone', callId: 'call_1', from: '+15550101' });
  crm.touch({ channel: 'phone', callId: 'call_2', from: '+15550101' });
  assert.equal(crm.list({}).length, 2,
    'somebody who rings twice has two pieces of work, not one');
});

/* =====================================================================
   3. THE CARD SHOWS THE JOB, NEVER THE CONVERSATION
===================================================================== */
when('the activity card never draws the transcript', () => {
  const rend = read('renderer', 'renderer.js');
  const section = rend.slice(rend.indexOf('function activitySection'));

  /* The record still HOLDS the transcript — it is the agent's memory
     and the per-agent screen may show it. The activity card must not. */
  assert.ok(!/\.transcript/.test(section.slice(0, section.indexOf('window.__activity'))),
    'the activity card reads the transcript, so the message log this screen was built to '
    + 'replace comes straight back onto it');
});

when('the card is built from the role\'s own declared fields', () => {
  const rend = read('renderer', 'renderer.js');
  const section = rend.slice(rend.indexOf('function activitySection'));

  assert.match(section, /shape\.fields/,
    'the card invents its own field list instead of using the role declaration, so it can '
    + 'show a field the AI was never asked to capture');
  assert.match(section, /roleLabel/,
    'the card does not say what kind of work it is');
});

when('housekeeping fields are kept off the card', () => {
  const rend = read('renderer', 'renderer.js');
  const section = rend.slice(rend.indexOf('function activitySection'));
  for (const noise of ['task_complete', 'needs_human', 'order_complete']) {
    assert.ok(section.includes(`'${noise}'`),
      `${noise} is not excluded, so a card headed "Order confirmed" also carries a row `
      + 'repeating that the order is confirmed');
  }
});

when('the headline is not repeated as the first row beneath it', () => {
  const rend = read('renderer', 'renderer.js');
  const section = rend.slice(rend.indexOf('function activitySection'));
  assert.match(section, /detailRows\(rec, headline\.key\)/,
    'the field used as the headline is listed again directly underneath it, which says the '
    + 'same thing twice in four centimetres');
});

/* =====================================================================
   4. THE SECTION ITSELF
===================================================================== */
when('there is a separate Activity section, not a tab inside one agent', () => {
  const html = read('renderer', 'index.html');

  assert.match(html, /id="side-activity"/,
    'there is no Activity entry in the sidebar, so the CRM is still buried inside one agent');
  assert.match(html, /id="page-activity"/, 'there is no Activity page');
  assert.match(html, /data-activity="pending"/, 'there is no Pending list');
  assert.match(html, /data-activity="completed"/, 'there is no Completed list');

  const css = read('renderer', 'style.css');
  assert.match(css, /\.act-card\s*\{/, 'the activity cards have no styling');
  assert.match(css, /prefers-reduced-motion/,
    'the section animates regardless of the viewer\'s motion preference');
});

when('the section gathers every AI employee, not just one', () => {
  const main = read('main.js');
  const preload = read('preload.js');

  assert.match(main, /ipcMain\.handle\('crm-activity'/,
    'there is no way to read activity across all employees, so a business with two of them '
    + 'has to check two screens');
  assert.match(preload, /crmActivity/, 'the bridge does not expose it');

  /* An agent that is stopped must be REPORTED, not silently skipped:
     a list quietly missing a day's orders is worse than an empty one. */
  const handler = main.slice(main.indexOf("ipcMain.handle('crm-activity'"));
  /* Targeted at the mechanism, not at the word: the stopped branch
     itself must record the agent. An earlier version of this test only
     checked that "offline" appeared somewhere in the handler, which
     stayed true when the stopped branch stopped recording anything. */
  assert.match(handler.slice(0, 2500),
    /isRunning\(\)\)\)\s*\{\s*\n\s*offline\.push\(/,
    'a stopped agent is skipped without being recorded, so its work vanishes from the list '
    + 'with no explanation');
  assert.match(handler.slice(0, 2500), /offline\s*\}/,
    'the offline list is never returned to the app, so nothing can be said about it');
  assert.match(handler.slice(0, 2500), /agentName/,
    'records are not tagged with the employee that took them, so one list cannot say who '
    + 'did what');
});

when('marking done goes through the app, and is attributed', () => {
  const core = read('runtime-core', 'server-core.js');
  const main = read('main.js');

  assert.match(core, /app\.post\('\/crm\/:id\/complete'/, 'there is no endpoint to complete one');
  assert.match(core, /app\.post\('\/crm\/:id\/reopen'/, 'there is no way to undo a mistake');
  assert.match(main, /ipcMain\.handle\('crm-complete'/, 'the app cannot complete one');
  assert.match(core, /crm\.complete\(req\.params\.id, \(req\.body && req\.body\.by\)/,
    'completion is not attributed to anyone, and "who marked this done" is the first '
    + 'question asked when an order turns out not to have been made');
});

/* =====================================================================
   5. IT UPDATES WITHOUT BEING ASKED
===================================================================== */
when('new work updates the dashboard and the sidebar badge on its own', () => {
  const html = read('renderer', 'index.html');
  const rend = read('renderer', 'renderer.js');

  assert.match(html, /id="ov-pending"/,
    'the overview does not show how much work is waiting, which is the figure a business '
    + 'opens the app for');
  assert.match(html, /id="ov-completed-today"/, 'the overview does not show what was cleared today');
  assert.match(html, /id="side-activity-badge"/,
    'nothing shows work arriving while the owner is on another screen');

  assert.match(rend, /crmActivity\('pending'\)/,
    'the overview figures are not read from the activity records');

  const section = rend.slice(rend.indexOf('function activitySection'));
  assert.match(section, /setInterval\(/, 'the activity list never refreshes itself');
  assert.match(section, /onTaskComplete/,
    'a finished job does not refresh the list behind its notification');
});

when('the list only redraws when something changed', () => {
  const rend = read('renderer', 'renderer.js');
  const section = rend.slice(rend.indexOf('function activitySection'));
  /* It refreshes every few seconds. Redrawing regardless would make
     the list flicker and jump under the reader's cursor. */
  assert.match(section, /lastSignature/,
    'the list is rebuilt on every poll, so it flickers and loses the reader\'s place every '
    + 'few seconds');
});

/* =====================================================================
   6. THE NAVIGATION FAULT FOUND WHILE BUILDING THIS
===================================================================== */
when('startup does not throw the user off a page they chose themselves', () => {
  const rend = read('renderer', 'renderer.js');

  /* Startup picks a page AFTER reading the agent list, so a person who
     clicked Activity while the app was still starting was bounced back
     to the default under their own cursor. Found by driving the real
     page in a browser rather than by reading the code. */
  /* The guard itself, not merely a mention of the variable: deleting
     the early return left the name in place elsewhere and an earlier
     version of this test passed with the bug restored. */
  assert.match(rend, /if \(isDefault && userChosePage\) return;/,
    'startup still overrides whatever page the person navigated to while it was loading');
  assert.match(rend, /if \(!isDefault\) userChosePage = true;/,
    'navigating is not recorded, so the guard above can never trigger');
  assert.match(rend, /showPage\('page-overview', \{ isDefault: true \}\)/,
    'the startup page choice is not marked as a default, so it wins over the person');
  assert.match(rend, /showPage\('page-empty', \{ isDefault: true \}\)/,
    'the empty-state page choice is not marked as a default');
});
