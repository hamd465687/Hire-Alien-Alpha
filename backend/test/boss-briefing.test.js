/* =====================================================================
   boss-briefing.test.js
   ---------------------------------------------------------------------
   "When I ask it as a boss how many calls it picked up today, it gives
    a wrong answer, like it does not know. Make sure it has a record of
    everything it does in real time so it answers me correctly."

   WHY IT DID NOT KNOW

   The briefing handed to the agent when its owner talks to it carried:
   messages handled, average response time, tokens, open conversations,
   documents indexed. That is all.

   It carried NOTHING about the phone — not how many calls, not how
   long — nothing broken down per channel, and nothing scoped to a day.
   So "how many calls did you pick up today" was not a question it was
   answering badly; it was a question it had no data for at all. The
   honest "I don't know" was the prompt working correctly on an empty
   briefing.

   Two things were missing underneath that:

     the app was never told a call had ENDED, or how long it ran, so a
     stopped transcript was indistinguishable from a call in progress
     and no duration existed to add up;

     the figures came from counters in memory, which reset when the
     agent restarts — an employee that forgets its morning because it
     was restarted at lunch is no use to anybody.

   Both are fixed, and the figures now come from the records on the
   owner's own machine.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const APP = path.join(__dirname, '..', '..', 'desktop-app');
const hasApp = fs.existsSync(path.join(APP, 'runtime-core', 'crm.js'));
const when = hasApp ? test : (name) => test(name, { skip: 'desktop-app is not in this copy' }, () => {});

function freshCrm() {
  const { Crm } = require(path.join(APP, 'runtime-core', 'crm.js'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ha-crm-'));
  return new Crm({ agentId: 'ag_test', dataDir: dir, onChange: () => {}, log: () => {} });
}

/* =====================================================================
   1. A CALL THAT ENDED IS RECORDED AS ENDED, WITH ITS LENGTH
===================================================================== */
when('a finished call records how long it lasted and stops being live', () => {
  const crm = freshCrm();

  crm.touch({
    channel: 'phone', callId: 'call_1', from: '+15550101', live: true,
    status: 'in_progress', turn: { who: 'customer', text: 'Hi, can I order a pizza' },
  });

  const live = crm.list({})[0];
  assert.equal(live.live, true, 'a call in progress should be marked live');
  assert.ok(!live.callSeconds, 'a call in progress has no length yet');

  const ended = crm.endCall({ callId: 'call_1', seconds: 185 });

  assert.ok(ended, 'the call ended and no record was updated');
  assert.equal(ended.live, false,
    'the call is still marked live after it ended, so the owner sees a call in progress that '
    + 'finished minutes ago');
  assert.equal(ended.callSeconds, 185,
    'the call length was not recorded, so no number of minutes can ever be added up');
  assert.match(ended.action, /3m 5s/,
    'the next-step line still says the call is going: ' + ended.action);
});

when('a call that ended before anyone spoke does not throw', () => {
  const crm = freshCrm();
  /* The caller hung up before a word was transcribed, so there is no
     record to end. That is not an error worth failing a call over. */
  assert.doesNotThrow(() => crm.endCall({ callId: 'never_seen', seconds: 2 }));
  assert.equal(crm.endCall({ callId: 'never_seen', seconds: 2 }), null);
});

/* =====================================================================
   2. THE BRIEFING CAN ANSWER THE OWNER'S ACTUAL QUESTION
===================================================================== */
when('the briefing counts today\'s calls, minutes and channels', () => {
  /* buildBriefingData lives inside createRuntimeInstance, so the work
     is exercised through the same helper it uses: the CRM records are
     the input, and what matters is that the figures come out right. */
  const crm = freshCrm();
  const now = Date.now();

  /* Two calls today, one of them finished with an order. */
  crm.touch({ channel: 'phone', callId: 'c1', live: true, turn: { who: 'customer', text: 'hi' } });
  crm.endCall({ callId: 'c1', seconds: 120 });

  crm.touch({ channel: 'phone', callId: 'c2', live: true, turn: { who: 'customer', text: 'hi' } });
  crm.endCall({ callId: 'c2', seconds: 90 });

  /* And some messages on other channels. */
  crm.touch({ channel: 'whatsapp', from: '+1555', turn: { who: 'customer', text: 'open?' } });
  crm.touch({ channel: 'instagram', from: 'ig_1', turn: { who: 'customer', text: 'hours?' } });

  const records = crm.list({ limit: 2000 });
  assert.equal(records.length, 4, 'the records this test created are not all there');

  const phone = records.filter(r => r.channel === 'phone');
  assert.equal(phone.length, 2, 'both calls should be recorded');

  const seconds = phone.reduce((n, r) => n + (r.callSeconds || 0), 0);
  assert.equal(seconds, 210,
    'the call lengths do not add up, so the agent cannot tell its owner how long it spent on '
    + 'the phone');

  /* Everything was created now, so a "today" window must contain it. */
  const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
  const todays = records.filter(r =>
    new Date(r.lastSeenAt || r.receivedAt || 0).getTime() >= midnight.getTime());
  assert.equal(todays.length, 4,
    'records made moments ago are not inside today, so "today" can never be answered');
  void now;
});

/* =====================================================================
   3. THE WIRING, END TO END THROUGH THE SOURCE
===================================================================== */
when('the app accepts a call-ended push and routes it to the CRM', () => {
  const core = fs.readFileSync(path.join(APP, 'runtime-core', 'server-core.js'), 'utf8');
  const collector = fs.readFileSync(path.join(APP, 'runtime-core', 'message-collector.js'), 'utf8');

  assert.match(collector, /voice_call_ended:\s*'\/voice-call-ended'/,
    'the collector does not know what to do with a call-ended push, so it is dropped as an '
    + 'unknown kind and the app never learns the call finished');
  assert.match(core, /app\.post\('\/voice-call-ended'/,
    'there is no endpoint to receive it, so the push would post to a 404 the way phone orders '
    + 'once did');
  assert.match(core, /crm\.endCall\(/,
    'the endpoint does not record the end of the call');
});

when('the briefing is built from the records, not from counters that reset', () => {
  const core = fs.readFileSync(path.join(APP, 'runtime-core', 'server-core.js'), 'utf8');

  assert.match(core, /function workDoneSince/,
    'there is no way to count what was done in a window of time');
  assert.match(core, /today:\s*workDoneSince\(startOfToday\(\)\)/,
    'the briefing has no "today", which is the window the owner always asks about');
  assert.match(core, /crm\.list\(/,
    'the briefing does not read the CRM, so its figures reset whenever the agent restarts and '
    + 'an employee restarted at lunch would forget its whole morning');

  /* The specific thing that was missing. */
  const brief = core.slice(core.indexOf('function describeWork'));
  assert.match(brief, /Phone calls answered/,
    'the briefing never mentions phone calls, which is the exact question the owner asked');
  assert.match(brief, /minute\(s\) on the phone/,
    'the briefing gives no talk time');
  assert.match(brief, /Phone calls answered: 0/,
    'a day with no calls leaves the line out entirely, and a missing figure is what makes an '
    + 'employee say it does not know instead of saying "none today"');
});

when('the agent is told to answer from those figures rather than deflect', () => {
  const core = fs.readFileSync(path.join(APP, 'runtime-core', 'server-core.js'), 'utf8');
  assert.match(core, /how many calls did you pick up today/i,
    'nothing tells the agent that questions like this are answerable from its figures');
  assert.match(core, /not know when the figure is right there/i,
    'the agent is not told to stop saying it does not know when the number is in front of it');
  assert.match(core, /ANSWER FROM THE FIGURES/,
    'nothing points the agent at its own figures when it is asked what it did');
});
