/* =====================================================================
   voice-minutes.test.js
   ---------------------------------------------------------------------
   "The voice minutes are not being tracked."

   THE BUG

   Minutes were counted in exactly one place: the carrier's "call
   completed" webhook. That webhook only arrives if a Status Callback
   URL is configured on the carrier's TeXML Application — and for a
   number attached by hand, which is how this product is tested and how
   plenty of businesses will run it, it is not configured at all.

   So calls were answered, the carrier billed them, and this product
   counted ZERO. A business on a 500-minute plan could talk all month
   and see nothing move on their dashboard. Nothing errored, because
   nothing ran.

   The call itself knows how long it lasted the moment it ends, with no
   webhook involved. That is now the source of truth.

   AND THE RISK THAT CREATES: two sources counting the same call means
   a business billed twice for it. So both go through one once-only
   write, keyed on the call's own record, with the flag and the count
   in the SAME read-modify-write — no window where one landed and the
   other did not.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

/* A database of its own, so counting here cannot disturb another test
   and so the figures asserted are only the ones this file created. */
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ha-minutes-'));
process.env.DB_FILE = path.join(DIR, 'db.json');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-minutes';

const db = require('../db');

const { payInProcess } = require('./helpers/paying-business');

/* A business that pays us, which is what every test in this file
   assumed without saying so. It used to be true by accident: a new
   account had a free trial, so a fixture created seconds ago was
   covered. There is no trial now, so the fixture says what it always
   meant. */
async function business(name) {
  const user = await db.createUser({
    email: `${name}@example.com`,
    password: 'password-for-the-test',
    name,
  });
  await payInProcess(db, user.id);
  const agent = await db.createAgent(user.id, {
    name: `${name} agent`,
    role: 'orders',
  });
  return { user, agent };
}

async function aCall(agentId, businessId, { callId, providerCallId, seconds }) {
  await db.saveCallRecord({
    call_id: callId,
    provider_call_id: providerCallId || null,
    agent_id: agentId,
    business_id: businessId,
    status: 'COMPLETED',
    duration_seconds: seconds,
    start_time: new Date().toISOString(),
  });
}

const minutesOf = (userId) =>
  (db.getPlanUsage(userId) || { minutesUsed: 0 }).minutesUsed;

/* =====================================================================
   1. A CALL IS COUNTED WITHOUT ANY WEBHOOK
===================================================================== */
test('a finished call counts its minutes with nothing configured on the carrier', async () => {
  const { user, agent } = await business('counts');
  await aCall(agent.id, user.id, { callId: 'call_a', seconds: 95 });

  assert.equal(minutesOf(user.id), 0, 'the test started with minutes already on the clock');

  const r = await db.recordCallMinutesOnce({
    callId: 'call_a', userId: user.id, seconds: 95, agentId: agent.id,
  });

  assert.equal(r.counted, true, 'the call was not counted at all');
  /* 95 seconds is two minutes. Every carrier bills whole minutes
     rounded up, and counting 1 here would disagree with their invoice. */
  assert.equal(r.minutes, 2, '95 seconds must count as 2 minutes, the way a carrier bills');
  assert.equal(minutesOf(user.id), 2, "the business's monthly total did not move");
});

test('the minutes land against the agent as well as the business', async () => {
  const { user, agent } = await business('peragent');
  await aCall(agent.id, user.id, { callId: 'call_b', seconds: 60 });
  await db.recordCallMinutesOnce({
    callId: 'call_b', userId: user.id, seconds: 60, agentId: agent.id,
  });

  const per = db.getAgentUsage(user.id, agent.id);
  assert.equal(per.minutesUsed, 1,
    'the admin panel breaks usage down per agent, and this agent shows none of its own minutes');
});

/* =====================================================================
   2. NEVER TWICE — A BUSINESS MUST NOT BE BILLED DOUBLE
===================================================================== */
test('the same call is never counted twice, whichever path arrives second', async () => {
  const { user, agent } = await business('once');
  await aCall(agent.id, user.id, {
    callId: 'call_c', providerCallId: 'telnyx_c', seconds: 120,
  });

  /* The bridge counts it when the call ends. */
  const first = await db.recordCallMinutesOnce({
    callId: 'call_c', userId: user.id, seconds: 120, agentId: agent.id,
  });
  assert.equal(first.counted, true);
  assert.equal(minutesOf(user.id), 2);

  /* Then the carrier's webhook arrives for the same call, finding it
     by the provider's id rather than ours. */
  const second = await db.recordCallMinutesOnce({
    providerCallId: 'telnyx_c', userId: user.id, seconds: 120, agentId: agent.id,
  });

  assert.equal(second.counted, false,
    'the carrier webhook counted a call the bridge had already counted — the business is '
    + 'billed twice for one call');
  assert.equal(second.reason, 'already_counted');
  assert.equal(minutesOf(user.id), 2, 'the total moved on the second attempt');
});

test('a redelivered webhook does not count again', async () => {
  const { user, agent } = await business('redelivered');
  await aCall(agent.id, user.id, {
    callId: 'call_d', providerCallId: 'telnyx_d', seconds: 30,
  });

  for (let i = 0; i < 4; i++) {
    await db.recordCallMinutesOnce({
      providerCallId: 'telnyx_d', userId: user.id, seconds: 30, agentId: agent.id,
    });
  }

  assert.equal(minutesOf(user.id), 1,
    'a webhook delivered four times counted four times — carriers retry, so this would '
    + 'quietly multiply every business\'s bill');
});

test('two different calls both count', async () => {
  const { user, agent } = await business('twocalls');
  await aCall(agent.id, user.id, { callId: 'call_e1', seconds: 60 });
  await aCall(agent.id, user.id, { callId: 'call_e2', seconds: 60 });

  await db.recordCallMinutesOnce({ callId: 'call_e1', userId: user.id, seconds: 60, agentId: agent.id });
  await db.recordCallMinutesOnce({ callId: 'call_e2', userId: user.id, seconds: 60, agentId: agent.id });

  assert.equal(minutesOf(user.id), 2,
    'guarding against double counting also stopped a second, genuinely different call from '
    + 'being counted');
});

/* =====================================================================
   3. THE EDGES
===================================================================== */
test('a call that never connected costs no minutes', async () => {
  const { user, agent } = await business('zero');
  await aCall(agent.id, user.id, { callId: 'call_f', seconds: 0 });

  const r = await db.recordCallMinutesOnce({
    callId: 'call_f', userId: user.id, seconds: 0, agentId: agent.id,
  });
  assert.equal(r.minutes, 0,
    'a zero-second call was rounded up to a whole minute, so a business is charged for calls '
    + 'that never happened');
  assert.equal(minutesOf(user.id), 0);
});

test('one second counts as one minute', async () => {
  const { user, agent } = await business('onesecond');
  await aCall(agent.id, user.id, { callId: 'call_g', seconds: 1 });
  await db.recordCallMinutesOnce({ callId: 'call_g', userId: user.id, seconds: 1, agentId: agent.id });
  assert.equal(minutesOf(user.id), 1, 'carriers bill a part minute as a whole one');
});

test('minutes show against the plan, with what is left', async () => {
  const { user, agent } = await business('allowance');
  await aCall(agent.id, user.id, { callId: 'call_h', seconds: 300 });
  await db.recordCallMinutesOnce({ callId: 'call_h', userId: user.id, seconds: 300, agentId: agent.id });

  const a = db.planAllowance(user.id);
  assert.equal(a.minutesUsed, 5, 'the plan view does not show the minutes that were used');
  if (a.active && a.plan && typeof a.plan.minutes === 'number') {
    assert.equal(a.minutesLeft, Math.max(0, a.plan.minutes - 5),
      'minutes left does not agree with minutes used');
  }
});

/* =====================================================================
   4. THE WIRING — THAT THE LIVE CALL ACTUALLY DOES THIS
===================================================================== */
test('the live call path counts minutes when a call ends', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

  /* The whole point: counting must not depend on a webhook that is
     usually not configured. */
  assert.match(src, /recordCallMinutesOnce/,
    'the audio bridge never counts minutes, so a business whose carrier sends no status '
    + 'callback is never charged for any call and their dashboard shows nothing');

  const onEnd = src.slice(src.indexOf('onEnd: async (usage)'));
  assert.ok(onEnd.indexOf('recordCallMinutesOnce') > -1
    && onEnd.indexOf('recordCallMinutesOnce') < 4000,
    'minutes are not counted where the call ends and its duration is known');
});

test('the carrier webhook still counts, through the same once-only write', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'phone.js'), 'utf8');
  assert.match(src, /recordCallMinutesOnce/,
    'the webhook path no longer counts at all, so a call that never reached the bridge is free');
  assert.ok(!/await db\.recordCallMinutes\(/.test(src),
    'the webhook still uses the unguarded counter, which can bill a call twice');
});

test('the app is told a call ended, and how long it lasted', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  /* Without this the business's own machine sees every line spoken but
     never learns the call ended, so the agent cannot answer its owner
     asking how many calls it took today. */
  assert.match(src, /voice_call_ended/,
    'the app is never told a call ended, so it cannot report calls to the business owner');
  const push = src.slice(src.indexOf('voice_call_ended'), src.indexOf('voice_call_ended') + 400);
  assert.match(push, /seconds/, 'the call-ended push carries no duration');
});
