/* Renewal reminders: the right notice, once, and never a false one.

   Plan payments do not recharge automatically, so these emails are the
   only thing standing between a customer and their AI employee going
   quiet mid-week. Getting them wrong in either direction is bad: no
   email means a silent outage, a duplicate means a billing email
   arriving five times. */
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

const DAY = 86400000;
const db = require('../db');
const renewals = require('../renewals');

function withFakeDb({ plans, notices = {} }, fn) {
  const orig = {
    list: db.listUsersWithPlans, plan: db.getUserPlan,
    was: db.wasRenewalNoticeSent, rec: db.recordRenewalNotice, exp: db.planExpiresAt,
  };
  db.listUsersWithPlans = () => plans.map(p => ({ id: p.id, email: p.email, name: 'Maria' }));
  db.getUserPlan = (id) => {
    const p = plans.find(x => x.id === id);
    return p ? { id: p.plan, status: p.status || 'active', renewedAt: p.renewedAt } : null;
  };
  db.planExpiresAt = (rec) => new Date(rec.renewedAt).getTime() + 31 * DAY;
  db.wasRenewalNoticeSent = (id, marker) => !!(notices[id] || []).includes(marker);
  db.recordRenewalNotice = async (id, marker) => {
    (notices[id] = notices[id] || []).push(marker); return true;
  };
  return Promise.resolve(fn()).finally(() => {
    db.listUsersWithPlans = orig.list; db.getUserPlan = orig.plan;
    db.wasRenewalNoticeSent = orig.was; db.recordRenewalNotice = orig.rec;
    db.planExpiresAt = orig.exp;
  });
}

const at = (daysAgo) => new Date(Date.now() - daysAgo * DAY).toISOString();

test('a week before the end, one reminder goes out', async () => {
  const sent = [];
  await withFakeDb({ plans: [{ id: 'u1', email: 'a@x.com', plan: 'pro', renewedAt: at(24.5) }] }, async () => {
    const r = await renewals.runRenewalSweep({ send: async (m) => { sent.push(m); return { sent: true }; } });
    assert.strictEqual(r.sent.length, 1, 'exactly one reminder');
    assert.strictEqual(r.sent[0].stage, 'd7');
    assert.match(sent[0].subject, /renews in a week/i);
  });
});

test('two days before the end, the urgent one goes out', async () => {
  const sent = [];
  await withFakeDb({ plans: [{ id: 'u1', email: 'a@x.com', plan: 'standard', renewedAt: at(29.5) }] }, async () => {
    const r = await renewals.runRenewalSweep({ send: async (m) => { sent.push(m); return { sent: true }; } });
    assert.strictEqual(r.sent[0].stage, 'd2');
    assert.match(sent[0].subject, /two days/i);
  });
});

test('after it ends, they are told their AI employee has paused', async () => {
  const sent = [];
  await withFakeDb({ plans: [{ id: 'u1', email: 'a@x.com', plan: 'max', renewedAt: at(31.5) }] }, async () => {
    const r = await renewals.runRenewalSweep({ send: async (m) => { sent.push(m); return { sent: true }; } });
    assert.strictEqual(r.sent[0].stage, 'lapsed');
    assert.match(sent[0].text, /paused|stopped/i);
    assert.match(sent[0].text, /nothing is lost/i);
  });
});

test('a plan in the middle of its month gets nothing', async () => {
  await withFakeDb({ plans: [{ id: 'u1', email: 'a@x.com', plan: 'pro', renewedAt: at(12) }] }, async () => {
    const r = await renewals.runRenewalSweep({ send: async () => { throw new Error('must not send'); } });
    assert.strictEqual(r.sent.length, 0);
  });
});

test('the same reminder is never sent twice', async () => {
  const notices = {};
  const plans = [{ id: 'u1', email: 'a@x.com', plan: 'pro', renewedAt: at(24.5) }];
  let count = 0;
  await withFakeDb({ plans, notices }, async () => {
    await renewals.runRenewalSweep({ send: async () => { count += 1; return { sent: true }; } });
    await renewals.runRenewalSweep({ send: async () => { count += 1; return { sent: true }; } });
    await renewals.runRenewalSweep({ send: async () => { count += 1; return { sent: true }; } });
  });
  assert.strictEqual(count, 1, 'three sweeps must still send exactly one email');
});

test('an unsent email is not recorded, so it goes out once mail works', async () => {
  const notices = {};
  const plans = [{ id: 'u1', email: 'a@x.com', plan: 'pro', renewedAt: at(24.5) }];
  await withFakeDb({ plans, notices }, async () => {
    // mail not configured: the mailer reports sent:false
    const r1 = await renewals.runRenewalSweep({ send: async () => ({ sent: false }) });
    assert.strictEqual(r1.sent.length, 0);
    assert.strictEqual(r1.failed.length, 1);
    // once mail is configured, it goes
    const r2 = await renewals.runRenewalSweep({ send: async () => ({ sent: true }) });
    assert.strictEqual(r2.sent.length, 1, 'a reminder that never sent must not be marked as sent');
  });
});

test('a cancelled plan is not chased', async () => {
  await withFakeDb({ plans: [{ id: 'u1', email: 'a@x.com', plan: 'pro', renewedAt: at(24.5), status: 'cancelled' }] }, async () => {
    const r = await renewals.runRenewalSweep({ send: async () => { throw new Error('must not send'); } });
    assert.strictEqual(r.sent.length, 0);
  });
});

test('the email never claims we will charge their card', async () => {
  for (const [days, stage] of [[24.5, 'd7'], [29.5, 'd2'], [31.5, 'lapsed']]) {
    const sent = [];
    await withFakeDb({ plans: [{ id: 'u1', email: 'a@x.com', plan: 'pro', renewedAt: at(days) }] }, async () => {
      await renewals.runRenewalSweep({ send: async (m) => { sent.push(m); return { sent: true }; } });
    });
    assert.ok(sent[0], `${stage} produced no email`);
    assert.ok(!/we will charge|automatically charged|charged automatically/i.test(sent[0].text),
      `${stage}: must not promise an automatic charge — we hold no card`);
  }
});
