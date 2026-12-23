/* A duplicate function name in one file is silently fatal in JavaScript:
   the later declaration replaces the earlier, with no warning. It cost a
   real bug here — two getUsage()s in db.js, and every plan's minutes and
   AI spend read as NaN. This fails the build if it happens again. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const files = ['db.js', 'safepay.js', 'plans.js', 'routes/billing.js', 'routes/admin.js',
               'routes/managed-ai.js', 'routes/plans.js'];

for (const f of files) {
  test(`no function is declared twice in ${f}`, () => {
    const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    const names = [...src.matchAll(/^(?:async )?function (\w+)\(/gm)].map(m => m[1]);
    const dupes = names.filter((n, i) => names.indexOf(n) !== i);
    assert.deepStrictEqual([...new Set(dupes)], [], `declared twice in ${f}: ${dupes.join(', ')}`);
  });
}

test('the hidden AI credit never appears in what a customer sees', () => {
  const plans = require('../plans');
  for (const p of plans.PLANS) {
    const v = plans.publicView(p);
    assert.ok(!('aiCreditUsd' in v), `${p.id} leaks aiCreditUsd`);
    assert.ok(!('aiCreditMicros' in v), `${p.id} leaks aiCreditMicros`);
    assert.ok(!JSON.stringify(v.features).includes('$' + p.aiCreditUsd + ' '),
      `${p.id} names its credit figure in the feature list`);
  }
});

test('every plan includes a phone and every messaging channel', () => {
  const plans = require('../plans');
  for (const p of plans.PLANS) {
    assert.strictEqual(plans.channelAllowed(p.id, 'phone'), true, `${p.id} should allow a phone`);
    for (const ch of ['whatsapp', 'instagram', 'messenger', 'website']) {
      assert.strictEqual(plans.channelAllowed(p.id, ch), true, `${p.id} / ${ch}`);
    }
  }
});

test('Basic does not include the AI; the others do', () => {
  const plans = require('../plans');
  assert.strictEqual(plans.getPlan('basic').aiIncluded, false);
  for (const id of ['standard', 'pro', 'max']) {
    assert.strictEqual(plans.getPlan(id).aiIncluded, true, id);
  }
});

test('each plan carries the voice minutes it advertises', () => {
  const plans = require('../plans');
  const expected = { basic: 3500, standard: 3500, pro: 7500, max: 11000 };
  for (const [id, mins] of Object.entries(expected)) {
    assert.strictEqual(plans.getPlan(id).minutes, mins, id);
  }
});

test('the price charged is the price advertised', () => {
  const plans = require('../plans');
  const expected = { basic: 8900, standard: 16000, pro: 29900, max: 49900 };
  for (const [id, cents] of Object.entries(expected)) {
    assert.strictEqual(plans.getPlan(id).priceCents, cents, id);
    assert.strictEqual(plans.priceLabel(plans.getPlan(id)), '$' + cents / 100, id);
  }
});

/* THE BUG THIS FOUND, KEPT; THE BEHAVIOUR IT ASSERTED, REVERSED.

   It used to require that a business inside its free trial could
   connect every channel before choosing a plan. The bug it caught was
   not about trials at all: an id was being passed where a USER OBJECT
   was expected, so "usr_abc".createdAt came back undefined, the date
   arithmetic produced nonsense, and the guard locked people out with
   no error anywhere — a shadowed variable failing silently, which is
   what this whole file is about.

   There is no trial now, so a business with no plan must be REFUSED.
   The id/object confusion is still worth guarding, and it still is
   here: the guard is called with an id, and must come back with a
   clean, deliberate refusal rather than a crash or an accident. */
test('the channel guard refuses an unpaid business cleanly, given only an id', () => {
  const guard = require('../plan-guard');
  const db = require('../db');
  const orig = { find: db.findUserById, plan: db.getUserPlan };
  db.findUserById = () => ({ id: 'usr_unpaid', createdAt: new Date().toISOString(), paidSeats: 0 });
  db.getUserPlan = () => null;
  try {
    for (const ch of ['phone', 'whatsapp', 'website']) {
      const out = guard.checkChannel('usr_unpaid', ch);
      assert.ok(out && typeof out.status === 'number',
        `an unpaid business must be refused ${ch} with a real answer, not undefined`);
      assert.ok(out.status >= 400 && out.status < 500,
        `and it is the customer's situation to fix, not a server fault (${ch}: ${out.status})`);
      assert.match(String(out.body && out.body.error || ''), /plan/i,
        `and the message must point at the plan: ${JSON.stringify(out.body)}`);
    }
  } finally { db.findUserById = orig.find; db.getUserPlan = orig.plan; }
});

/* A one-off plan payment must not buy service forever. */
test('a plan lapses 31 days after its last payment', () => {
  const db = require('../db');
  const now = Date.now(), day = 86400000;
  assert.strictEqual(db.planIsCurrent({ status: 'active', renewedAt: new Date(now - 5 * day).toISOString() }), true);
  assert.strictEqual(db.planIsCurrent({ status: 'active', renewedAt: new Date(now - 32 * day).toISOString() }), false);
  assert.strictEqual(db.planIsCurrent({ status: 'lapsed', renewedAt: new Date(now).toISOString() }), false);
  assert.strictEqual(db.planIsCurrent(null), false);
});

/* Minutes are counted from the number that was dialled, so two
   businesses must never share one. Sharing turned a routing quirk into
   one business paying for another's calls. */
test('the shared fallback number is never handed to a second business', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'routes', 'phone.js'), 'utf8');
  assert.ok(src.includes('refused to share'), 'the guard against sharing a number is missing');
  assert.ok(/findConnectionByNumber\(process\.env\.PLATFORM_VOICE_NUMBER\)/.test(src),
    'nothing checks whether the shared number is already in use');
});

/* THE WORST BUG THIS PROJECT HAD.

   A customer paying $250 for Standard got licensed:false, with "Your AI
   credit has run out. Top up on your dashboard." Their agent never ran.
   The licence check read the old prepaid credit balance, which is zero
   for plan customers because they never buy credit.

   This fails the build if a paid plan ever stops licensing an agent
   again. */
test('the licence check uses the plan allowance before any prepaid balance', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'db.js'), 'utf8');
  const fn = src.slice(src.indexOf('function getAgentLicense'));
  const planCheck = fn.indexOf('allow.active && allow.plan.aiIncluded');
  const balance = fn.indexOf('const balance = getAiBalance(user.id)');
  assert.ok(planCheck > -1, 'the licence check must look at the plan allowance');
  assert.ok(balance === -1 || planCheck < balance,
    'the plan allowance must be checked BEFORE any prepaid balance, or a paying plan customer with no credit is told their credit ran out');
  // The prepaid branch may remain for older customers, but only as a fallback.
  if (balance > -1) {
    assert.ok(/\} else if \(ai && ai\.managedAiEnabled\) \{/.test(fn),
      'the prepaid balance must sit in an else-if after the plan check');
  }
});

/* Switching an agent back on must let it run, not leave it stopped. */
test('approving an agent clears the stop instruction', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'db.js'), 'utf8');
  assert.ok(/approval === 'approved' && agent\.desiredState === 'stopped'/.test(src),
    'approving must clear desiredState, or the app keeps the agent stopped');
});

/* The downloaded config must give the customer's computer an ADDRESS it
   can actually call. A relative "/api" is meaningless on their machine:
   every heartbeat fails silently, so licences are never checked, the
   AI-included switch never arrives, and a deleted AI employee stays in
   their app forever. */
test('the agent config carries an absolute platform address', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'routes', 'agents.js'), 'utf8');
  assert.ok(/function platformApiBase\(req\)/.test(src), 'the address helper is missing');
  assert.ok(!/PUBLIC_BACKEND_URL \|\| ''\) \+ '\/api'/.test(src),
    'a missing PUBLIC_BACKEND_URL must not produce the relative path "/api"');
  const occurrences = (src.match(/platform_api_base:/g) || []).length;
  /* MATCHED ON "USES THE HELPER", NOT ON THE EXACT SPELLING.

     This required the call to read exactly "platformApiBase(req)".
     The helper later had to become asynchronous — it now checks that
     the address actually answers before putting it in a file — and
     "await platformApiBase(req)" broke this test while breaking
     nothing whatsoever in the product. A test that fails when a
     function gains an await is testing the typing. */
  const viaHelper = (src.match(/platform_api_base:\s*(?:await\s+)?platformApiBase\(req\)/g) || []).length;
  assert.strictEqual(occurrences, viaHelper, 'every config must use the helper');
});
