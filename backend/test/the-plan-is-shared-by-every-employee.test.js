/* =====================================================================
   the-plan-is-shared-by-every-employee.test.js
   ---------------------------------------------------------------------
   THE OWNER'S REQUIREMENT, IN HIS WORDS:

     "a business bought any plan like pro then it's up to that business
      how much employee it creates — each employee doesn't have its own
      plan and each employee collectively use the plan — usage and stats
      are updated accordingly, like agent A uses 6 mins of voice and
      agent B uses 7 mins of voice then accordingly 13 mins are total
      used from the plan"

   So: one plan, one allowance, and every AI employee spends from it.
   Six and seven make thirteen, off one budget.

   WHY THIS FILE EXISTS RATHER THAN A LINE IN AN EXISTING ONE

   Because the previous requirement was the exact opposite, and the
   tests that enforced it were thorough. Inverting a guard is the most
   dangerous edit there is: it looks identical to breaking one. This
   file states the new rule from scratch, in the terms the owner used,
   so that what the product promises is written down somewhere that
   does not depend on remembering why an old assertion was deleted.

   WHAT IT ALSO HAS TO PROVE

   That the shared pool is not a way of getting more for the same
   money. Three employees on a 300-minute plan have 300 minutes
   between them, not 900. The old per-employee model existed to stop
   that, and the new one has to stop it a different way: by counting
   the business's usage once, no matter who spent it.
   ===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const os = require('os');
const fs = require('fs');

const DB_FILE = path.join(os.tmpdir(), `shared-plan-${process.pid}.json`);
process.env.DB_FILE = DB_FILE;
process.env.CHANNEL_SECRET_KEY = 'ccvault_' + 'v'.repeat(40);

const db = require('../db');
const plans = require('../plans');
const grant = require('../billing/grant-plan');

let owner = null;
let agentA = null;
let agentB = null;
let agentC = null;
let plan = null;

before(async () => {
  /* A plan with real minutes in it, so the arithmetic is visible. */
  plan = Object.values(plans.PLANS).filter(p => p.minutes > 0)
    .sort((a, b) => b.minutes - a.minutes)[0];

  owner = await db.createUser({
    name: 'Bilal', company: 'Bilal Motors',
    email: `bilal_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x',
  });
  agentA = await db.createAgent(owner.id, {
    name: 'Sales', role: 'sales', tone: 'friendly', instructions: 'Sell.',
  });
  agentB = await db.createAgent(owner.id, {
    name: 'Support', role: 'support', tone: 'friendly', instructions: 'Help.',
  });
  agentC = await db.createAgent(owner.id, {
    name: 'Bookings', role: 'receptionist', tone: 'friendly', instructions: 'Book.',
  });

  await grant.grantPaidPlan({
    userId: owner.id, planId: plan.id, orderId: 'shared_plan_order', agentId: agentA.id,
  });
});

after(() => { try { fs.unlinkSync(DB_FILE); } catch { /* gone */ } });

/* =====================================================================
   1. ONE PURCHASE, EVERY EMPLOYEE ANSWERING
===================================================================== */
test('ONE PLAN SWITCHES ON EVERY AI EMPLOYEE THE BUSINESS HAS MADE', () => {
  for (const [name, agent] of [['A', agentA], ['B', agentB], ['C', agentC]]) {
    const a = db.agentAllowance(agent.id);
    assert.strictEqual(a.active, true,
      `employee ${name} is switched off. The business bought one plan and decides for itself `
      + 'how many employees to run.');
    assert.strictEqual(a.plan.id, plan.id, `and employee ${name} must be on the plan that was bought`);
  }
});

/* =====================================================================
   2. SIX MINUTES AND SEVEN MINUTES ARE THIRTEEN MINUTES
   ---------------------------------------------------------------------
   The requirement, verbatim, as arithmetic.
===================================================================== */
test('SIX MINUTES BY ONE EMPLOYEE AND SEVEN BY ANOTHER ARE THIRTEEN OFF THE PLAN', async () => {
  const before = db.agentAllowance(agentA.id);
  const startedWith = before.minutesLeft;

  await db.recordCallMinutes(owner.id, 6 * 60, agentA.id);
  await db.recordCallMinutes(owner.id, 7 * 60, agentB.id);

  const a = db.agentAllowance(agentA.id);
  const b = db.agentAllowance(agentB.id);

  assert.strictEqual(a.minutesUsed, 13,
    `the plan must show 13 minutes used, not ${a.minutesUsed}. Six by Sales and seven by `
    + 'Support come out of one allowance.');
  assert.strictEqual(b.minutesUsed, 13,
    'and every employee must report the same total, because there is only one');

  assert.strictEqual(a.minutesLeft, startedWith - 13,
    'thirteen minutes must have come off what is left');
  assert.strictEqual(a.minutesLeft, b.minutesLeft,
    'two employees of one business cannot disagree about how much of the plan is left');
});

/* =====================================================================
   3. AND THE BREAKDOWN STILL SAYS WHO SPENT IT
   ---------------------------------------------------------------------
   Pooling the allowance must not cost the owner the one genuinely
   useful thing the old split gave them: knowing which employee is
   eating the month.
===================================================================== */
test('AND THE OWNER CAN STILL SEE WHICH EMPLOYEE SPENT WHAT', () => {
  const a = db.agentAllowance(agentA.id);
  const b = db.agentAllowance(agentB.id);
  const c = db.agentAllowance(agentC.id);

  assert.ok(a.share, 'each employee should report its own share of the shared pool');
  assert.strictEqual(a.share.minutesUsed, 6, 'Sales used six');
  assert.strictEqual(b.share.minutesUsed, 7, 'Support used seven');
  assert.strictEqual(c.share.minutesUsed, 0, 'Bookings has used none');

  assert.strictEqual(a.share.minutesUsed + b.share.minutesUsed + c.share.minutesUsed,
    a.minutesUsed,
    'the shares must add up to the total, or the breakdown and the bill are telling different '
    + 'stories about the same month');
});

/* =====================================================================
   4. TEXT REPLIES AND AI SPEND POOL THE SAME WAY
   ---------------------------------------------------------------------
   Minutes were the example given; they are not the only allowance, and
   a rule that held for one of three would be worse than no rule.
===================================================================== */
test('REPLIES AND AI SPEND ARE POOLED TOO, NOT JUST MINUTES', async () => {
  const before = db.agentAllowance(agentA.id);

  await db.recordTextReply(owner.id, agentA.id, 4);
  await db.recordTextReply(owner.id, agentB.id, 5);
  await db.recordAiCost(owner.id, 20000, agentA.id);
  await db.recordAiCost(owner.id, 30000, agentC.id);

  const a = db.agentAllowance(agentA.id);
  const c = db.agentAllowance(agentC.id);

  assert.strictEqual(a.textsUsed, before.textsUsed + 9,
    'four replies and five replies are nine replies off one plan');
  assert.strictEqual(c.textsUsed, a.textsUsed,
    'and the employee that sent none sees the same number, because the pot is shared');

  assert.strictEqual(a.aiUsedMicros, before.aiUsedMicros + 50000,
    'AI spend by any employee comes out of the one AI allowance');
  assert.strictEqual(a.aiLeftMicros, c.aiLeftMicros,
    'and what is left of it is one number for the business');
});

/* =====================================================================
   5. MAKING MORE EMPLOYEES DOES NOT BUY MORE ALLOWANCE
   ---------------------------------------------------------------------
   This is the guard the old per-employee model existed to provide, and
   it has to survive the change in a new form. If each new employee
   arrived with a fresh allowance, "unlimited employees" would mean
   unlimited minutes for the price of one plan, and the plan would
   stop meaning anything.
===================================================================== */
test('A FOURTH EMPLOYEE ARRIVES WITH NO ALLOWANCE OF ITS OWN', async () => {
  const established = db.agentAllowance(agentA.id);

  const late = await db.createAgent(owner.id, {
    name: 'Night shift', role: 'support', tone: 'friendly', instructions: 'Help late.',
  });

  const fresh = db.agentAllowance(late.id);
  assert.strictEqual(fresh.active, true, 'the new employee is covered, like the rest');
  assert.strictEqual(fresh.minutesLeft, established.minutesLeft,
    'but it must NOT arrive with a full allowance. A new employee divides the plan already '
    + 'bought — it does not multiply it, or a business could buy one plan and mint minutes by '
    + 'making employees.');
  assert.strictEqual(fresh.minutesUsed, established.minutesUsed,
    'it sees the same month of usage as everybody else');
  assert.strictEqual(fresh.share.minutesUsed, 0,
    'while its own share is nothing, because it has not answered anyone yet');
});

/* =====================================================================
   6. AND WHEN THE PLAN ENDS, IT ENDS FOR ALL OF THEM
===================================================================== */
test('CANCELLING THE PLAN STOPS EVERY EMPLOYEE AT ONCE', async () => {
  await db.lapseUserPlan(owner.id, 'test:cancelled');

  for (const [name, agent] of [['A', agentA], ['B', agentB], ['C', agentC]]) {
    const a = db.agentAllowance(agent.id);
    assert.ok(!a.active || a.trialing,
      `employee ${name} is still running on a cancelled plan. One plan, shared, means one `
      + 'cancellation stops all of them — otherwise a business that stopped paying keeps a '
      + 'full staff answering customers.');
  }
});
