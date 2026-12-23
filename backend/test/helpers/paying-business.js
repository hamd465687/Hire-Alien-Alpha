/* =====================================================================
   helpers/paying-business.js
   ---------------------------------------------------------------------
   WHY THIS EXISTS

   Removing the free trial broke thirty test files and a hundred and
   fifty-eight tests, almost none of which are about billing. A test
   about whether freezing an agent stops it answering, or whether a
   phone number is bought twice, was relying on the trial to make its
   fixture business work at all.

   That reliance was invisible while the trial existed, which is the
   interesting part: every one of those tests was quietly asserting
   "and the business is covered", without saying so and without anyone
   choosing it.

   The fix is not to weaken the billing. It is to make the fixtures say
   what they always meant: this is a business that pays us. That is the
   normal state of a customer, and it is what those tests are actually
   about.

   WHY ONE HELPER RATHER THAN THIRTY EDITS

   Because the next change to how a business becomes covered should
   mean editing one file, not thirty. The trial taught that lesson by
   costing a hundred and fifty-eight failures.

   TWO WAYS IN, because the suite has two shapes of test:

     payInProcess(db, userId)   — the test requires db.js itself and
                                  shares its database.
     payOverHttp(base, userId)  — the test spawned a server and talks
                                  to it over HTTP, so it must go
                                  through the admin API or it would be
                                  writing to a file the server also
                                  owns.
   ===================================================================== */

/** The plan fixtures get: a real, paid plan with everything switched on. */
const FIXTURE_PLAN = 'pro';

/**
 * Put a business on a plan, in a test that shares this process's database.
 * Returns the plan id used.
 */
async function payInProcess(db, userId, planId = FIXTURE_PLAN) {
  await db.setUserPlan(userId, planId, { reference: 'test:fixture' });
  return planId;
}

/**
 * Put a business on a plan through the admin API, for a test that
 * spawned its own server. The server owns its database file, so writing
 * to it from here would be two processes editing the same JSON.
 *
 * `adminKey` must match the ADMIN_KEY the server was started with.
 */
async function payOverHttp(base, userId, adminKey, planId = FIXTURE_PLAN) {
  const res = await fetch(`${base}/api/admin/accounts/${userId}/plan`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Admin-Key': adminKey,
    },
    body: JSON.stringify({ planId, reason: 'test fixture' }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(
      `Could not put the test business on a plan (${res.status}). Without a plan its AI `
      + `employees do not answer, so the test under this would fail for a reason that has `
      + `nothing to do with what it is testing. Server said: ${text.slice(0, 200)}`);
  }
  return planId;
}

module.exports = { payInProcess, payOverHttp, FIXTURE_PLAN };

/* =====================================================================
   THE THIRD WAY: WRITE IT INTO THE DATABASE THE SERVER IS USING
   ---------------------------------------------------------------------
   For the many tests that spawn a server and talk to it over HTTP.
   Going through the admin API would be cleaner in principle, but it
   needs each of those files to also pass an ADMIN_KEY into the child
   process, and two thirds of them do not.

   Writing the plan record straight into the server's JSON file is a
   pattern this suite already uses and relies on — agent-link.test.js,
   ai-not-configured.test.js and agent-gets-a-number.test.js all reach
   in to age an account or suspend an agent the same way, and have done
   for a long time. The server reads the file per request, so the next
   request sees it.

   The record written here is the one setUserPlan writes, field for
   field. If that shape ever changes, assertPlanShape below fails and
   says so, rather than this quietly writing a record the server does
   not understand.
===================================================================== */
const fs = require('fs');

function payInDatabaseFile(dbFile, userId, planId = FIXTURE_PLAN) {
  const raw = JSON.parse(fs.readFileSync(dbFile, 'utf-8'));
  const user = (raw.users || []).find(u => u.id === userId);
  if (!user) {
    throw new Error(
      `No account ${userId} in ${dbFile}. Without a plan on it, its AI employees do not `
      + 'answer, and the test below would fail for a reason unrelated to what it tests.');
  }
  const now = new Date().toISOString();
  user.plan = { id: planId, status: 'active', since: now, renewedAt: now, reference: 'test:fixture' };
  user.paidSeats = Math.max(user.paidSeats || 0, 1);
  user.planHistory = (user.planHistory || []).concat([
    { at: now, plan: planId, reference: 'test:fixture', boughtFromAgentId: null },
  ]).slice(-50);
  fs.writeFileSync(dbFile, JSON.stringify(raw, null, 2));
  return planId;
}

/** Fails loudly if the record written above has drifted from the real one. */
async function assertPlanShape(db, assert) {
  const probe = await db.createUser({
    name: 'Shape', company: 'Shape', email: `shape_${Date.now()}@example.com`,
    password: 'Str0ngPassw0rd!x',
  });
  const real = await db.setUserPlan(probe.id, FIXTURE_PLAN, { reference: 'test:fixture' });
  assert.deepStrictEqual(Object.keys(real).sort(),
    ['id', 'reference', 'renewedAt', 'since', 'status'].sort(),
    'setUserPlan writes a different plan record than payInDatabaseFile does, so the fixtures '
    + 'that write straight into the database file are writing something the server may not '
    + 'read the same way.');
}

module.exports.payInDatabaseFile = payInDatabaseFile;
module.exports.assertPlanShape = assertPlanShape;
