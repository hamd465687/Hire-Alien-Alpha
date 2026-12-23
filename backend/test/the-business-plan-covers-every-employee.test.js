/* =====================================================================
   the-business-plan-covers-every-employee.test.js
   ---------------------------------------------------------------------
   THIS FILE REPLACES each-employee-has-its-own-plan.test.js, AND MOST
   OF ITS ASSERTIONS ARE NOW THE OPPOSITE OF WHAT THEY WERE.

   That is not a guard being weakened to make a build go green, so the
   history is written down here rather than deleted with the code.

   The old requirement, from the owner: "each AI employee needs to have
   its separate plan", because a busy employee was eating a quiet one's
   minutes and one plan was running any number of agents.

   The new requirement, from the same owner, after living with it: a
   business buys one plan and decides for itself how many AI employees
   to create. They share the allowance — six minutes by one and seven
   by another are thirteen off the plan. Usage and stats add up across
   the business.

   So "a busy employee spends a quiet one's allowance" is no longer the
   fault; it is the design. What has to be true instead is that the
   pooling is HONEST: the total is counted once, every employee sees
   the same remaining figure, and making more employees does not
   conjure more allowance.

   WHAT SURVIVED THE CHANGE UNALTERED, and is still guarded below:

     - a business that was already running must not stop running;
     - an employee of a business with nothing to pay with must not be
       able to rent a phone number, which bills us every month;
     - all three routes into a channel must ask the same question.
   ===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const os = require('os');
const fs = require('fs');

const DB_FILE = path.join(os.tmpdir(), `business-plan-${process.pid}.json`);
process.env.DB_FILE = DB_FILE;
process.env.CHANNEL_SECRET_KEY = 'ccvault_' + 'v'.repeat(40);

/* NO FREE TRIAL IN THIS FILE.

   Every test here is about what a PLAN covers. A live free trial would
   cover the uncovered cases too and quietly turn the last test — the
   one that keeps us from renting phone numbers for people who pay
   nothing — into a test that passes without checking anything.

   Read once, when db.js loads, so it has to be set before the require
   below. */
process.env.FREE_TRIAL_DAYS = '0';

const db = require('../db');
const plans = require('../plans');

let owner = null;
let busy = null;
let quiet = null;

before(async () => {
  owner = await db.createUser({
    name: 'Maria', company: "Maria's Pizza",
    email: `maria_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x',
  });

  busy = await db.createAgent(owner.id, {
    name: 'Phone taker', role: 'orders', tone: 'friendly', instructions: 'Take orders.',
  });
  quiet = await db.createAgent(owner.id, {
    name: 'Receptionist', role: 'receptionist', tone: 'friendly', instructions: 'Greet people.',
  });
});

after(() => {
  try { fs.unlinkSync(DB_FILE); } catch { /* gone */ }
});

/* The cheapest plan with real caps, so "used it all up" is a small
   number rather than a long loop. */
function aPlanWithMinutes() {
  const list = Object.values(plans.PLANS || {});
  const withMinutes = list.filter(p => p && p.minutes > 0).sort((a, b) => a.minutes - b.minutes);
  assert.ok(withMinutes.length, 'there are no plans with minutes to test against');
  return withMinutes[0];
}

/* The cheapest plan that includes the Hire Alien AI, for the tests
   about AI credit. The cheapest plan of all includes no AI at all, so
   using it there made the test pass by skipping. */
function aPlanWithAi() {
  const withAi = Object.values(plans.PLANS || {})
    .filter(p => p && p.aiIncluded && p.aiCreditUsd > 0)
    .sort((a, b) => a.aiCreditUsd - b.aiCreditUsd);
  assert.ok(withAi.length, 'there are no AI-included plans to test against');
  return withAi[0];
}

/* =====================================================================
   1. AN ALLOWANCE BELONGS TO AN EMPLOYEE
===================================================================== */
test('ONE PLAN ON THE BUSINESS GIVES EVERY EMPLOYEE AN ALLOWANCE', async () => {
  const plan = aPlanWithMinutes();
  await db.setUserPlan(owner.id, plan.id);

  for (const [name, agent] of [['Phone taker', busy], ['Receptionist', quiet]]) {
    const a = db.agentAllowance(agent.id);
    assert.strictEqual(a.active, true, `${name} should be covered by the business's plan`);
    assert.strictEqual(a.plan.id, plan.id, `${name} should be on the plan the business bought`);
    assert.strictEqual(a.minutesLeft, plan.minutes,
      'nothing has been used yet, so the whole allowance is left');
  }
});

/* =====================================================================
   2. THE ALLOWANCE IS ONE POT, AND IT EMPTIES ONCE
   ---------------------------------------------------------------------
   This test used to require the opposite: that the receptionist keep
   its own full allowance while the phone taker ran out. Under a shared
   plan that would mean the business had two allowances, which is the
   same as paying for one plan and getting two.

   So the pot empties for everybody — and must be REPORTED honestly to
   everybody, which is the part that matters. An owner who sees
   "0 minutes left" on one employee and "300 left" on another cannot
   plan anything.
===================================================================== */
test('A BUSY EMPLOYEE SPENDS THE SHARED ALLOWANCE, AND EVERY EMPLOYEE SEES IT', async () => {
  const plan = aPlanWithMinutes();

  /* The phone taker uses every minute the business has. */
  await db.recordCallMinutes(owner.id, (plan.minutes + 5) * 60, busy.id);

  const busyNow = db.agentAllowance(busy.id);
  const quietNow = db.agentAllowance(quiet.id);

  assert.strictEqual(busyNow.minutesLeft, 0, 'the plan is spent');
  assert.strictEqual(quietNow.minutesLeft, 0,
    `The receptionist reports ${quietNow.minutesLeft} minutes left while the business has none. `
    + 'There is one allowance; an employee showing its own untouched copy of it is a second '
    + 'allowance the business never bought.');

  assert.strictEqual(quietNow.minutesUsed, busyNow.minutesUsed,
    'both must report the same total used, because it is the same month and the same plan');

  /* And the breakdown still says who actually spent it, which is the
     one thing the per-employee model was genuinely good for. */
  assert.ok(busyNow.share.minutesUsed > 0, 'the phone taker spent the minutes');
  assert.strictEqual(quietNow.share.minutesUsed, 0,
    'and the receptionist, which answered nobody, must still show nothing against its own name');
});

/* =====================================================================
   3. AND A NEWLY MADE EMPLOYEE JOINS THE SAME POT
   ---------------------------------------------------------------------
   The inversion of the old test 3. An employee made later is covered —
   that is the point of the change — but it arrives into the month the
   business is already having, not a fresh one.
===================================================================== */
test('AND AN EMPLOYEE MADE LATER IS COVERED, WITH NO ALLOWANCE OF ITS OWN', async () => {
  const third = await db.createAgent(owner.id, {
    name: 'Complaints', role: 'complaint', tone: 'formal', instructions: 'Listen.',
  });

  const a = db.agentAllowance(third.id);
  assert.strictEqual(a.active, true,
    'the business has a plan, so the employee it just made answers customers');
  assert.strictEqual(a.minutesLeft, 0,
    'but the month is already spent. A new employee that arrived with a full allowance would '
    + 'let a business mint minutes by pressing "create".');
});

/* =====================================================================
   4. AND AN EXISTING BUSINESS IS NOT BROKEN BY THE CHANGE
   ---------------------------------------------------------------------
   Businesses already running have a plan on the account and employees
   with no plan of their own. They must not all stop answering the
   moment this ships. The account's plan carries them until each is
   given one.
===================================================================== */
test('AND AN EMPLOYEE CREATED BEFORE THIS EXISTED KEEPS WORKING ON THE ACCOUNT PLAN', async () => {
  const plan = aPlanWithMinutes();
  const legacyOwner = await db.createUser({
    name: 'Older', company: 'Older Co',
    email: `older_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x',
  });
  const legacyAgent = await db.createAgent(legacyOwner.id, {
    name: 'Old hand', role: 'support', tone: 'friendly', instructions: 'Help.',
  });

  /* The account has a plan; the employee predates per-employee plans
     and carries none. */
  await db.setUserPlan(legacyOwner.id, plan.id);

  const a = db.agentAllowance(legacyAgent.id);
  assert.strictEqual(a.active, true,
    'A business that was running happily before this change stopped working the moment it '
    + 'shipped, because its employees carry no plan of their own. An upgrade that switches off '
    + 'a paying customer is not an upgrade.');
  assert.strictEqual(a.plan.id, plan.id, 'it should be covered by the plan on the account');
  assert.strictEqual(a.shared, true,
    'and it should say the allowance is shared, which is what the billing page tells the owner '
    + 'so that "300 minutes" is never mistaken for 300 each');
});

/* =====================================================================
   5. A PLAN BOUGHT UNDER THE OLD RULE STILL WORKS
   ---------------------------------------------------------------------
   THE MIGRATION, and the reason it is not optional: the per-employee
   model SHIPPED. There are live subscriptions recorded against
   employees right now. Read literally, "the business has no plan"
   would switch every one of those customers off on the day this
   deploys.

   So a plan found on an employee is honoured as the business's plan.
   This test is what stops that compatibility being quietly dropped
   later by someone tidying up.
===================================================================== */
test('A PLAN RECORDED AGAINST AN EMPLOYEE STILL COVERS THE BUSINESS', async () => {
  const plan = aPlanWithMinutes();
  const biz = await db.createUser({
    name: 'Seats', company: 'Seats Co',
    email: `seats_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x',
  });

  const first = await db.createAgent(biz.id, {
    name: 'Oldest', role: 'support', tone: 'friendly', instructions: 'Help.',
  });
  const second = await db.createAgent(biz.id, {
    name: 'Newest', role: 'orders', tone: 'friendly', instructions: 'Take orders.',
  });

  /* A plan is bought for the NEWER employee, and for that one only. */
  await db.setAgentPlan(second.id, plan.id);

  const lic = db.getAgentLicense(second.id);
  assert.strictEqual(lic.licensed, true,
    'A customer paid for this AI employee under the previous rule and it is switched off. '
    + `Reason given: "${lic.reason}"`);

  /* And the sibling is covered by it too, which is the new rule
     applied to an old purchase: they paid for a plan, and the plan is
     the business's. */
  const siblingLic = db.getAgentLicense(first.id);
  assert.strictEqual(siblingLic.licensed, true,
    'and the rest of that business runs on it, because the plan belongs to the business now');
});

/* =====================================================================
   6. AI CREDIT IS SHARED, AND RUNNING OUT SAYS SO
   ---------------------------------------------------------------------
   The inversion that needs the most care. Under the old rule, one
   employee exhausting the AI credit must not have stopped another;
   under a shared plan it necessarily does, because there was only ever
   one allowance.

   The risk is that this reads to the owner as a bug — an employee that
   answered nobody has gone quiet. So the requirement is not only that
   it stops, but that the message says WHY: the limit is the
   business's and is shared. A correct refusal with a confusing reason
   is how the last four rounds of this project were spent.
===================================================================== */
test('AI CREDIT IS SHARED, AND THE MESSAGE SAYS SO WHEN IT RUNS OUT', async () => {
  const plan = aPlanWithAi();
  const biz = await db.createUser({
    name: 'Credit', company: 'Credit Co',
    email: `credit_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x',
  });
  const spender = await db.createAgent(biz.id, {
    name: 'Spender', role: 'support', tone: 'friendly', instructions: 'Help.',
  });
  const untouched = await db.createAgent(biz.id, {
    name: 'Untouched', role: 'orders', tone: 'friendly', instructions: 'Take orders.',
  });
  await db.setAgentPlan(spender.id, plan.id);
  await db.setAgentPlan(untouched.id, plan.id);

  const a = db.agentAllowance(spender.id);
  assert.ok(a.plan && a.plan.aiIncluded && a.aiCreditMicros > 0,
    'this test needs an employee with AI credit to spend, or it proves nothing');

  /* The spender burns every micro of its own AI credit. */
  await db.recordAiCost(biz.id, a.aiCreditMicros + 1000, spender.id);

  const quietLic = db.getAgentLicense(untouched.id);
  assert.strictEqual(quietLic.status, 'ai_limit_reached',
    'the AI allowance is the business\'s, so when it is gone it is gone for every employee');
  assert.match(String(quietLic.reason || ''), /shared/i,
    'and the reason must say the limit is shared by all the AI employees. Without that word an '
    + 'owner sees an employee that answered nobody go quiet and reads it as a fault: '
    + `"${quietLic.reason}"`);
  assert.match(String(quietLic.reason || ''), /next month|upgrade/i,
    'and it must say what ends it — waiting for the month, or upgrading');
});

/* =====================================================================
   7. MANY EMPLOYEES, ONE ALLOWANCE
   ---------------------------------------------------------------------
   The old test capped how many employees a plan could carry. The cap
   is gone deliberately — the owner wants the business to decide — so
   what has to be proved instead is that the generosity costs nothing:
   four employees on one plan have one plan's minutes between them, not
   four plans' worth.

   This is the same protection as before, measured where it actually
   matters.
===================================================================== */
test('FOUR EMPLOYEES ON ONE PLAN HAVE ONE PLAN\'S ALLOWANCE BETWEEN THEM', async () => {
  const plan = aPlanWithMinutes();
  const biz = await db.createUser({
    name: 'Many', company: 'Many Co',
    email: `many_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x',
  });
  await db.setUserPlan(biz.id, plan.id);          // one plan, one seat

  const made = [];
  for (const name of ['One', 'Two', 'Three', 'Four']) {
    made.push(await db.createAgent(biz.id, {
      name, role: 'support', tone: 'friendly', instructions: 'Help.',
    }));
  }

  const covered = made.filter(a => db.agentAllowance(a.id).active);
  assert.strictEqual(covered.length, made.length,
    'every employee of a business with a plan must answer — that is what the business bought');

  /* The whole point: making four of them did not make four allowances.
     Spend the plan through one, and all four are out of minutes. */
  await db.recordCallMinutes(biz.id, (plan.minutes + 1) * 60, made[0].id);

  const left = made.map(a => db.agentAllowance(a.id).minutesLeft);
  assert.deepStrictEqual(left, [0, 0, 0, 0],
    `Four employees report ${left.join(', ')} minutes left after one plan's worth was spent. `
    + 'If creating an employee created an allowance, a business could buy the cheapest plan '
    + 'once and mint minutes by pressing "create" — the old loophole wearing new clothes.');
});

/* =====================================================================
   8. A BUSINESS WITH NOTHING TO PAY WITH CANNOT RENT A PHONE NUMBER
   ---------------------------------------------------------------------
   THE ONE GUARD THAT MUST NOT SOFTEN. A phone number is rented by the
   month, from us, in real money, whether or not the business ever
   pays us anything.

   Under the old rule the question was "has this employee got a plan?".
   Under the new one it is "has this business got a plan?" — and the
   answer has to be no for an account whose trial has ended and which
   never paid. Employees being unlimited makes this MORE important, not
   less: ten employees on an unpaid account would be ten numbers.
===================================================================== */
test('A BUSINESS WITH NO PLAN AND NO TRIAL CANNOT RENT A PHONE NUMBER', async () => {
  const guard = require('../plan-guard');
  const plan = aPlanWithMinutes();

  /* A PAYING BUSINESS: every employee it makes may have a line. */
  const paying = await db.createUser({
    name: 'Guard', company: 'Guard Co',
    email: `guard_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x',
  });
  await db.setUserPlan(paying.id, plan.id);
  const made = [];
  for (const name of ['First', 'Second', 'Third']) {
    made.push(await db.createAgent(paying.id, {
      name, role: 'support', tone: 'friendly', instructions: 'Help.',
    }));
  }
  for (const a of made) {
    assert.strictEqual(guard.checkChannel(paying.id, 'phone', a.id), null,
      `${a.name} belongs to a business on a plan, so it may have a phone line — the business `
      + 'decides how many AI employees it runs');
  }

  /* A BUSINESS WITH NOTHING: trial over, nothing bought. */
  const broke = await db.createUser({
    name: 'Lapsed', company: 'Lapsed Co',
    email: `lapsed_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x',
  });
  const theirs = await db.createAgent(broke.id, {
    name: 'Nobody paid', role: 'support', tone: 'friendly', instructions: 'Help.',
  });
  /* They had a plan once and it lapsed, which is the common shape of
     "paying nothing today". There is no trial in this file to carry
     them (see the top). */
  await db.setUserPlan(broke.id, plan.id);
  await db.lapseUserPlan(broke.id, 'test:lapsed');

  assert.strictEqual(db.agentAllowance(theirs.id).active, false,
    'this account must really be uncovered, or the refusal below proves nothing');

  const refused = guard.checkChannel(broke.id, 'phone', theirs.id);
  assert.ok(refused && refused.status >= 400,
    'A business with no plan and no trial can rent a phone number — a real monthly bill on our '
    + `side for somebody who is paying nothing. Guard said: ${JSON.stringify(refused)}`);
});

/* =====================================================================
   9. AND ALL THREE WAYS INTO A CHANNEL ASK THE SAME QUESTION
   ---------------------------------------------------------------------
   There are three routes that connect a channel, and they share one
   guard precisely so a customer cannot reach the phone by picking
   whichever route was left unguarded. When the guard learned to ask
   about an AI employee rather than the account, all three had to start
   naming the employee — a guard asked the wrong question is not a
   guard, however many routes call it.
===================================================================== */
test('EVERY ROUTE THAT CONNECTS A CHANNEL ASKS ABOUT THE EMPLOYEE, NOT THE ACCOUNT', () => {
  const fs = require('fs');
  const routes = ['connections.js', 'phone.js', 'channels.js'];
  const missing = [];

  for (const f of routes) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'routes', f), 'utf8');
    const calls = src.match(/checkChannel\([^)]*\)/g) || [];
    if (!calls.length) { missing.push(`${f} — no channel check at all`); continue; }
    for (const c of calls) {
      /* Three arguments: the account, the channel, and the employee. */
      if (c.split(',').length < 3) missing.push(`${f} — ${c}`);
    }
  }

  assert.deepStrictEqual(missing, [],
    'These routes still ask whether the ACCOUNT may connect this channel. A plan belongs to '
    + 'an AI employee, so an employee nobody has paid for can connect a channel — and rent a '
    + 'phone number, which bills us every month — by going through whichever route was left '
    + 'asking the old question:\n    ' + missing.join('\n    '));
});
