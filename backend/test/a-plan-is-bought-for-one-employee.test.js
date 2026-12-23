/* =====================================================================
   a-plan-is-bought-for-one-employee.test.js
   ---------------------------------------------------------------------
   THE REQUIREMENT IN THIS FILE WAS REVERSED, DELIBERATELY.

   It was written when a plan belonged to one AI employee, and it
   guarded that: a payment made for the front desk must not quietly
   switch on the second employee too.

   The product no longer works that way, at the owner's direction. A
   business buys ONE plan and runs as many AI employees as it likes,
   all of them sharing the one allowance. So the thing this file used
   to call the loophole — one payment, every employee covered — is now
   the feature, and the assertions say so.

   The file name is left alone on purpose: people buy from the page
   they are standing on, which is one employee's card, and where the
   money came from is still recorded. What changed is what it decides.

   What has NOT changed, and is still guarded here: a payment cannot
   touch another account, and a business that pays before it has made
   any employee must still end up on a plan.
   ===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const os = require('os');
const fs = require('fs');

const DB_FILE = path.join(os.tmpdir(), `bought-for-one-${process.pid}.json`);
process.env.DB_FILE = DB_FILE;
process.env.CHANNEL_SECRET_KEY = 'ccvault_' + 'v'.repeat(40);

const db = require('../db');
const plans = require('../plans');
const grant = require('../billing/grant-plan');

let owner = null;
let paidFor = null;
let sibling = null;
let plan = null;

before(async () => {
  plan = Object.values(plans.PLANS).filter(p => p.minutes > 0)
    .sort((a, b) => a.minutes - b.minutes)[0];
  owner = await db.createUser({
    name: 'Ayesha', company: 'Ayesha Salon',
    email: `ayesha_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x',
  });
  paidFor = await db.createAgent(owner.id, {
    name: 'Front desk', role: 'receptionist', tone: 'friendly', instructions: 'Book people in.',
  });
  sibling = await db.createAgent(owner.id, {
    name: 'Second one', role: 'support', tone: 'friendly', instructions: 'Help.',
  });
});

after(() => { try { fs.unlinkSync(DB_FILE); } catch { /* gone */ } });

/* =====================================================================
   1. THE PAYMENT BECOMES THE BUSINESS'S PLAN
===================================================================== */
test('A PLAN PAID FOR BECOMES THE BUSINESS\'S PLAN', async () => {
  const out = await grant.grantPaidPlan({
    userId: owner.id, planId: plan.id, orderId: 'plan_test_1', agentId: paidFor.id,
  });

  assert.ok(out, 'the grant should have happened');

  const accountPlan = db.getUserPlan(owner.id);
  assert.ok(accountPlan && accountPlan.id === plan.id,
    'the business paid, so the business must be on the plan');

  /* Where the purchase was made from is kept — useful months later,
     when somebody asks what this subscription was for — and decides
     nothing. */
  assert.strictEqual(accountPlan.boughtFromAgentId, paidFor.id,
    'and which employee it was bought from should be recorded');

  const a = db.agentAllowance(paidFor.id);
  assert.strictEqual(a.active, true, 'and that employee is switched on');
  assert.strictEqual(a.shared, true, 'by a plan it shares with the rest');
});

/* =====================================================================
   2. AND IT COVERS THE SIBLINGS, BECAUSE THAT IS THE PRODUCT
   ---------------------------------------------------------------------
   The exact assertion that used to be inverted here. One payment,
   every employee covered — which this file once called the loophole
   and the owner now calls the product.

   It is not a way of getting more for the same money: the employees
   divide one allowance between them rather than each bringing their
   own. Three employees on a plan with 300 minutes have 300 minutes,
   not 900. That is what the next file measures.
===================================================================== */
test('AND IT COVERS EVERY OTHER EMPLOYEE OF THE SAME BUSINESS', () => {
  const a = db.agentAllowance(sibling.id);
  assert.strictEqual(a.active, true,
    'a business that has bought a plan must have all of its AI employees answering');
  assert.strictEqual(a.plan.id, plan.id, 'on the plan the business bought');

  const paid = db.agentAllowance(paidFor.id);
  assert.strictEqual(a.minutesLeft, paid.minutesLeft,
    'and they must see the SAME remaining allowance, because there is only one');
});

/* =====================================================================
   3. AND A PAYMENT CANNOT NAME SOMEBODY ELSE'S EMPLOYEE
===================================================================== */
test('AND A PAYMENT CANNOT PUT A PLAN ON ANOTHER ACCOUNT\'S EMPLOYEE', async () => {
  const stranger = await db.createUser({
    name: 'Stranger', company: 'Stranger Co',
    email: `stranger_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x',
  });
  const theirs = await db.createAgent(stranger.id, {
    name: 'Not yours', role: 'support', tone: 'friendly', instructions: 'Help.',
  });

  await grant.grantPaidPlan({
    userId: owner.id, planId: plan.id, orderId: 'plan_test_3', agentId: theirs.id,
  });

  assert.strictEqual(db.getUserPlan(stranger.id), null,
    'One account\'s payment put a plan on another account. Naming an id in an order is not the '
    + 'same as owning it.');
  /* The stranger has paid nothing, and there is no free trial to carry
     them, so they are simply not covered.

     This assertion has now been written three ways, which is worth
     recording. First: "switched off entirely" — wrong then, because a
     new account had a trial. Then: "on their own trial" — right then,
     wrong now. Now: switched off, for the original reason, arrived at
     from the opposite direction.

     The invariant underneath never moved: one account's payment must
     not reach another account. Only the surroundings changed. */
  const strangerAllowance = db.agentAllowance(theirs.id);
  assert.strictEqual(strangerAllowance.active, false,
    'the stranger has paid nothing and there is no trial, so nothing covers them');
  assert.strictEqual(strangerAllowance.plan, null,
    'and above all not the plan another account paid for');
});

/* =====================================================================
   4. AND A PLAN WITH NO EMPLOYEE NAMED STILL WORKS
   ---------------------------------------------------------------------
   An older billing page, or a business paying before it has created
   anything. It must not be a dead end.
===================================================================== */
test('AND A PAYMENT THAT NAMES NO EMPLOYEE STILL SWITCHES THE BUSINESS ON', async () => {
  const fresh = await db.createUser({
    name: 'Nobody yet', company: 'Nobody Yet Co',
    email: `nobody_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x',
  });
  await grant.grantPaidPlan({ userId: fresh.id, planId: plan.id, orderId: 'plan_test_4' });

  const rec = db.getUserPlan(fresh.id);
  assert.ok(rec && rec.id === plan.id,
    'a business that pays before creating an AI employee must still end up on a plan');

  const first = await db.createAgent(fresh.id, {
    name: 'First', role: 'support', tone: 'friendly', instructions: 'Help.',
  });
  assert.strictEqual(db.agentAllowance(first.id).active, true,
    'and the employee it then creates must be carried by it');
});

/* =====================================================================
   5. AND BOTH ROUTES INTO THE MONEY AGREE
   ---------------------------------------------------------------------
   A webhook and a customer landing back on the billing page are two
   routes to one outcome. Each used to grant the plan with its own copy
   of the steps, and the copies are what drift. Whichever copy forgets
   the employee, somebody has paid and not received.
===================================================================== */
test('AND NEITHER PAYMENT ROUTE GRANTS A PLAN ITS OWN WAY', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', 'routes', f), 'utf8');

  for (const f of ['plans.js', 'billing.js']) {
    const src = read(f);
    const planGrant = f === 'plans.js'
      ? src.slice(src.indexOf("router.post('/confirm'"))
      : src.slice(src.indexOf('isPlanCheckout'), src.indexOf('isStartCheckout'));

    assert.ok(/grantPaidPlan\(/.test(planGrant),
      `routes/${f} still grants a paid plan with its own copy of the steps, so the two routes `
      + 'can disagree about which employee was paid for.');
    assert.ok(!/db\.setUserPlan\(/.test(planGrant),
      `routes/${f} still writes the plan straight onto the account, which covers every `
      + 'employee the business has.');
  }
});
