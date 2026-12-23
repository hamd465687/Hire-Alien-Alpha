/* =====================================================================
   there-is-no-free-trial.test.js
   ---------------------------------------------------------------------
   THE OWNER'S INSTRUCTION: "end the free trial as there is no free
   trial, also remove if written anywhere else in main page or
   anywhere. User has to buy a plan to activate the agent."

   So: a brand-new account is not covered. Its AI employees do not
   answer customers, cannot rent a phone number and get no managed AI,
   until the business chooses a plan.

   WHY THIS FILE IS MOSTLY ABOUT WORDING

   The engine change is three lines and one test would cover it. The
   expensive half of removing a trial is everything that still PROMISES
   one: a meta description, a hero button, an FAQ answer, a line in the
   terms, a clause in the refund policy, the navigation button on every
   page. Each of those is a promise the code now refuses, and a site
   that promises something its software declines is worse than one that
   never offered it — the customer finds out after signing up, which is
   the moment they decide what kind of company this is.

   THE OTHER THING GUARDED HERE: THAT IT CANNOT COME BACK BY ACCIDENT

   The trial used to be FREE_TRIAL_DAYS, read from the environment,
   defaulting to fifteen. Leaving that variable with a default of zero
   would have been the smaller change and the worse one: a trial that
   can be switched on by typing a number into Render is one that will
   be switched on one day, by somebody who does not know that six pages
   have had the word removed from them. The code would start giving
   away something nothing on the site mentions.
   ===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const os = require('os');
const fs = require('fs');

const DB_FILE = path.join(os.tmpdir(), `no-trial-${process.pid}.json`);
process.env.DB_FILE = DB_FILE;
process.env.CHANNEL_SECRET_KEY = 'ccvault_' + 'v'.repeat(40);

/* Set deliberately, and must be ignored. If this still works, the
   trial is one Render setting away from returning. */
process.env.FREE_TRIAL_DAYS = '30';

const db = require('../db');
const plans = require('../plans');
const guard = require('../plan-guard');

const SITE = path.join(__dirname, '..', '..', 'website');
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');

let fresh = null;
let theirAgent = null;

before(async () => {
  fresh = await db.createUser({
    name: 'Brand New', company: 'Brand New Co',
    email: `brandnew_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x',
  });
  theirAgent = await db.createAgent(fresh.id, {
    name: 'Front desk', role: 'receptionist', tone: 'friendly', instructions: 'Answer.',
  });
});

after(() => { try { fs.unlinkSync(DB_FILE); } catch { /* gone */ } });

/* =====================================================================
   1. A NEW ACCOUNT IS NOT COVERED
===================================================================== */
test('AN AI EMPLOYEE MADE TODAY DOES NOT ANSWER UNTIL A PLAN IS BOUGHT', () => {
  const a = db.agentAllowance(theirAgent.id);

  assert.strictEqual(a.active, false,
    'This account signed up moments ago and has paid nothing. Its AI employee must not be '
    + 'answering customers.');
  assert.strictEqual(a.trialing, false, 'and nothing is carrying it');

  const lic = db.getAgentLicense(theirAgent.id);
  assert.strictEqual(lic.licensed, false, 'and it must not be licensed');
  assert.match(String(lic.reason || ''), /plan/i,
    `the reason must point at the plan, which is the thing to do: "${lic.reason}"`);
  assert.doesNotMatch(String(lic.reason || ''), /trial/i,
    `and must not mention a trial, ended or otherwise: "${lic.reason}"`);
});

test('AND IT CANNOT RENT A PHONE NUMBER, WHICH IS A REAL MONTHLY BILL', () => {
  const refused = guard.checkChannel(fresh.id, 'phone', theirAgent.id);
  assert.ok(refused && refused.status >= 400,
    'An account that has paid nothing can rent a phone number — billed to us every month. '
    + 'The trial used to pay for this with a 60-minute cap; there is no trial and no cap now.');
});

test('AND IT GETS NO MANAGED AI', () => {
  const ai = db.aiAllowance ? db.aiAllowance(fresh.id) : null;
  if (!ai) return;                       // older shape; the licence test above covers it
  assert.strictEqual(ai.active, false,
    'managed AI was part of what the trial handed out. With no trial and no plan, there is '
    + 'nothing to hand out.');
});

/* =====================================================================
   2. AND BUYING A PLAN STILL SWITCHES EVERYTHING ON
   ---------------------------------------------------------------------
   The point of the change is that paying is the way in. If removing
   the trial had also broken the paid path, the product would sell
   nothing at all — a failure that a test only about refusals would
   never see.
===================================================================== */
test('AND THE MOMENT A PLAN IS BOUGHT, THE EMPLOYEE WORKS', async () => {
  const plan = plans.PLANS.find(p => p.phone) || plans.PLANS[0];
  await db.setUserPlan(fresh.id, plan.id);

  const a = db.agentAllowance(theirAgent.id);
  assert.strictEqual(a.active, true, 'paying must be the way in');
  assert.strictEqual(a.plan.id, plan.id);
  assert.strictEqual(db.getAgentLicense(theirAgent.id).licensed, true);
  assert.strictEqual(guard.checkChannel(fresh.id, 'phone', theirAgent.id), null,
    'and the phone line the plan includes must now be available');
});

/* =====================================================================
   3. THE TRIAL CANNOT BE SWITCHED BACK ON FROM THE ENVIRONMENT
===================================================================== */
test('FREE_TRIAL_DAYS IN THE ENVIRONMENT DOES NOTHING', async () => {
  assert.strictEqual(process.env.FREE_TRIAL_DAYS, '30',
    'this test is only meaningful while the variable is set');

  const another = await db.createUser({
    name: 'Second', company: 'Second Co',
    email: `second_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x',
  });
  const status = db.getBillingStatus(db.findUserById(another.id));

  assert.strictEqual(status.trialActive, false,
    'FREE_TRIAL_DAYS=30 brought the trial back. A trial that can be switched on by typing a '
    + 'number into Render will be switched on one day, by somebody who does not know the word '
    + 'has been removed from six pages of the site.');
  assert.strictEqual(status.trialDaysLeft, 0);
  assert.strictEqual(status.freeSeats, 0, 'and no free seat comes with it');

  const src = read(__dirname, '..', 'db.js');
  assert.doesNotMatch(src, /process\.env\.FREE_TRIAL_DAYS/,
    'db.js still reads FREE_TRIAL_DAYS. Deleting the plumbing is what makes this permanent; a '
    + 'variable that is read but ignored is an invitation to make it work again.');
});

test('AND THERE IS NO TRIAL PLAN LEFT TO HAND OUT', () => {
  assert.strictEqual(typeof plans.trialPlan, 'undefined',
    'the trial plan accessor is gone');
  assert.strictEqual(plans.getPlan('trial'), null,
    'and the id resolves to nothing. A hidden free plan that can still be looked up by id is '
    + 'one stray database record away from giving somebody an allowance nobody decided to give.');
  assert.ok(!plans.PLANS.some(p => p.id === 'trial'),
    'and it is not for sale either');
});

/* =====================================================================
   4. AND NOTHING ON THE SITE STILL PROMISES ONE
   ---------------------------------------------------------------------
   Comments explaining the removal are allowed and are the point of
   writing one; this strips them before looking, so the project can
   keep its own history without failing its own test.
===================================================================== */
const PAGES = ['index.html', 'pricing.html', 'faq.html', 'guide.html', 'terms.html',
  'refunds.html', 'billing.html', 'dashboard.html', 'wizard.html', 'deploy.html',
  'signup.html', 'login.html'];

test('NO PAGE OFFERS A FREE TRIAL, A FREE PERIOD OR A FREE FIRST EMPLOYEE', () => {
  const offenders = [];
  for (const page of PAGES) {
    let text;
    try { text = read(SITE, page); } catch { continue; }
    const visible = text
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '');

    const promises = [
      /free trial/i,
      /try it free/i,
      /free for \d+ days/i,
      /\bfree for your first\b/i,
      /\b\d+[- ]day free\b/i,
    ];
    for (const re of promises) {
      const hit = visible.match(re);
      /* "There is no free trial" is the opposite of a promise. */
      if (hit && !/no free trial/i.test(visible.slice(Math.max(0, hit.index - 40), hit.index + 40))) {
        offenders.push(`${page}: "${visible.slice(Math.max(0, hit.index - 30), hit.index + 50).replace(/\s+/g, ' ').trim()}"`);
      }
    }
  }
  assert.deepStrictEqual(offenders, [],
    'A page still promises a free trial that the software refuses. The customer finds out '
    + 'after signing up, which is the moment they decide what kind of company this is:\n      '
    + offenders.join('\n      '));
});

test('AND THE BUTTON ON EVERY PAGE NO LONGER SAYS "TRY IT FREE"', () => {
  const app = read(SITE, 'js', 'app.js');
  const code = app.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(code, /Try it free/i,
    'the signed-out navigation button appears on every page of the site, which makes it the '
    + 'single most-seen promise on it');
});

test('AND THE TERMS AND THE REFUND POLICY AGREE WITH THE SOFTWARE', () => {
  const terms = read(SITE, 'terms.html');
  const refunds = read(SITE, 'refunds.html');

  assert.match(terms, /no free\s*\n?\s*trial|There is no free trial/i,
    'the terms still described a 15-day free period. These are the documents a customer is '
    + 'held to; they are the last place a stale promise should survive.');
  assert.doesNotMatch(terms, /first 15 days from account creation/i,
    'and the old clause must be gone, not merely contradicted elsewhere in the same document');

  assert.match(refunds, /There is no free trial/i,
    'the refund policy should say plainly that nothing is charged before a plan is chosen');
  assert.doesNotMatch(refunds, /Your free trial<\/h2>/i,
    'and must not still have a section headed "Your free trial"');
});
