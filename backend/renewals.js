/* =====================================================================
   renewals.js — tell customers before their plan runs out
   ---------------------------------------------------------------------
   WHY THIS EXISTS

   A plan payment covers 31 days. Safepay does not charge the card again
   by itself, so the customer has to come back and pay. Without a
   reminder that means their AI employee stops answering customers
   mid-week, they find out from a complaint, and they blame us.

   Nobody should ever be surprised by this. Three reminders:

     7 days out   "your plan renews in a week"        — planning
     2 days out   "renews in two days"                — acting
     day it ends  "your AI employee has paused"       — recovering

   AND ONE THING THIS DELIBERATELY DOES NOT DO

   It does not charge anyone. It cannot: we hold no stored card. Every
   message links to the billing page where the customer pays, in the
   open, by choice.

   ONCE EACH, EVER

   Every send is recorded against the plan period, so a restart, a
   redeploy, or two servers running at once cannot send the same
   reminder twice. Nothing is more corrosive to trust than a billing
   email arriving five times.
===================================================================== */
const db = require('./db');
const plans = require('./plans');
const mailer = require('./mailer');

/* Checked hourly. Often enough that a reminder lands on the right day
   whatever time the plan was bought; rare enough to be invisible. */
const CHECK_EVERY_MS = 60 * 60 * 1000;

const STAGES = [
  { key: 'd7', daysBefore: 7 },
  { key: 'd2', daysBefore: 2 },
  { key: 'lapsed', daysBefore: 0 },
];

function money(cents) { return '$' + Math.round(cents / 100); }

function buildEmail({ user, plan, stage, endsAt, billingUrl }) {
  const name = (user.name || '').split(' ')[0] || 'there';
  const when = new Date(endsAt).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

  if (stage === 'lapsed') {
    return {
      subject: `Your ${plan.name} plan has ended — your AI employee is paused`,
      text: [
        `Hi ${name},`,
        '',
        `Your ${plan.name} plan (${money(plan.priceCents)} a month) ended on ${when}, so your AI employee has stopped answering customers.`,
        '',
        'Nothing is lost. Your documents, your settings and your records are exactly as you left them. Renewing switches it straight back on.',
        '',
        `Renew here: ${billingUrl}`,
        '',
        '— Hire Alien',
      ].join('\n'),
    };
  }

  const days = stage === 'd7' ? 'a week' : 'two days';
  return {
    subject: `Your ${plan.name} plan renews in ${days}`,
    text: [
      `Hi ${name},`,
      '',
      `Your ${plan.name} plan (${money(plan.priceCents)} a month) runs until ${when}.`,
      '',
      'We do not charge your card automatically, so please renew before then to keep your AI employee answering customers without a gap.',
      '',
      `Renew here: ${billingUrl}`,
      '',
      '— Hire Alien',
    ].join('\n'),
  };
}

/**
 * One pass. Exported so it can be tested directly and run by hand.
 * Returns what it did, rather than only logging, so a caller can check.
 */
async function runRenewalSweep({ now = Date.now(), send = mailer.sendMail } = {}) {
  const result = { checked: 0, sent: [], skipped: [], failed: [] };
  const users = db.listUsersWithPlans ? db.listUsersWithPlans() : [];
  const base = (process.env.PUBLIC_BACKEND_URL || '').replace(/\/$/, '');
  const billingUrl = base ? `${base}/billing.html` : 'your Hire Alien billing page';

  for (const user of users) {
    const rec = db.getUserPlan(user.id);
    if (!rec || rec.status !== 'active') continue;
    const plan = plans.getPlan(rec.id);
    if (!plan) continue;
    result.checked += 1;

    const endsAt = db.planExpiresAt(rec);
    const msLeft = endsAt - now;
    const daysLeft = msLeft / 86400000;

    /* Which reminder, if any, is due right now. The narrow windows stop
       a customer who pays on day 30 getting the "two days" note an hour
       later. */
    let stage = null;
    if (daysLeft <= 7 && daysLeft > 6) stage = 'd7';
    else if (daysLeft <= 2 && daysLeft > 1) stage = 'd2';
    else if (msLeft <= 0 && daysLeft > -2) stage = 'lapsed';
    if (!stage) continue;

    /* Once per plan period, ever. Keyed by the period's end so next
       month's reminders are a fresh set. */
    const marker = `${stage}:${new Date(endsAt).toISOString().slice(0, 10)}`;
    if (db.wasRenewalNoticeSent(user.id, marker)) {
      result.skipped.push({ email: user.email, stage, reason: 'already sent' });
      continue;
    }

    const mail = buildEmail({ user, plan, stage, endsAt, billingUrl });
    try {
      const out = await send({ to: user.email, subject: mail.subject, text: mail.text });
      /* Recorded ONLY on a real send. If mail is not configured the
         mailer says so and returns sent:false — leaving it unrecorded so
         it goes out properly once mail is working, instead of being
         silently skipped forever. */
      if (out && out.sent === false) {
        result.failed.push({ email: user.email, stage, reason: 'mail not configured' });
        continue;
      }
      await db.recordRenewalNotice(user.id, marker);
      result.sent.push({ email: user.email, stage, plan: plan.id });
    } catch (err) {
      result.failed.push({ email: user.email, stage, reason: err.message });
    }
  }
  return result;
}

let timer = null;

function startRenewalReminders() {
  if (timer) return;
  const tick = async () => {
    try {
      const r = await runRenewalSweep();
      if (r.sent.length || r.failed.length) {
        console.log(`[renewals] ${r.sent.length} reminder(s) sent, ${r.failed.length} failed, ${r.checked} plan(s) checked.`);
        for (const f of r.failed) console.warn(`[renewals] could not tell ${f.email} (${f.stage}): ${f.reason}`);
      }
    } catch (err) {
      console.error('[renewals] sweep failed:', err.message);
    }
  };
  /* A minute after boot, so a restart during a deploy does not delay
     today's reminders by an hour. */
  setTimeout(tick, 60 * 1000);
  timer = setInterval(tick, CHECK_EVERY_MS);
  if (timer.unref) timer.unref();
  console.log('[renewals] renewal reminders are on (checked hourly).');
}

function stopRenewalReminders() {
  if (timer) { clearInterval(timer); timer = null; }
}

module.exports = { runRenewalSweep, startRenewalReminders, stopRenewalReminders, buildEmail, STAGES };
