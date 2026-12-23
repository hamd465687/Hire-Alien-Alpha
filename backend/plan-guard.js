/* =====================================================================
   plan-guard.js — may this business connect this channel?
   ---------------------------------------------------------------------
   The $20 messaging plan includes every channel except the phone. That
   has to be refused on the SERVER: hiding the Phone card in the browser
   is decoration, and anyone can call the API directly.

   Every route that connects a channel calls this. One function, so the
   rule cannot drift between them.
===================================================================== */
const db = require('./db');
const plans = require('./plans');

/**
 * Returns null if allowed, or { status, body } to send back if not.
 *
 * During the free trial every channel is open — a business should be
 * able to try the phone before deciding whether to pay for it.
 */
function checkChannel(userId, channel, agentId = null) {
  /* =====================================================================
     A CHANNEL BELONGS TO AN AI EMPLOYEE, AND SO DOES THE PLAN

     Asked about the ACCOUNT, this let an employee nobody had paid for
     connect a channel and rent a phone number — a real monthly bill on
     our side — because a DIFFERENT employee was on a plan. Creating an
     AI employee has to come before buying a plan for it, since the plan
     belongs to the employee, and that is only safe if an uncovered
     employee cannot reach anything that costs money.

     Called without an employee (older callers, account-wide questions)
     this behaves exactly as it always did.
  ===================================================================== */
  if (agentId) {
    const a = db.agentAllowance(agentId);
    if (!a.active) {
      return {
        status: 402,
        body: {
          error: 'Your business has no plan, so your AI employees cannot connect channels. '
            + 'Choose a plan and all of them can.',
          code: 'no_plan',
          action: { label: 'See plans', href: 'pricing.html' },
        },
      };
    }

    /* =====================================================================
       PHONE NUMBERS ARE COUNTED, BECAUSE EACH ONE IS A REAL MONTHLY BILL
       ---------------------------------------------------------------------
       Every plan has always advertised "1 phone number", and nothing has
       ever enforced it — it did not need to. One plan covered one AI
       employee, so the employee cap was the number cap, by accident.

       Making employees unlimited removed that accident and left the
       promise unguarded: a business on the cheapest plan could create
       twenty AI employees and rent twenty numbers, each one billed to us
       every month, for one subscription.

       So it is counted now, across the whole business, and it is counted
       here rather than in the renting code because this is the question
       every route already asks before it spends money. An employee that
       already holds a number is not asked to pay twice for it.
    ===================================================================== */
    const isPhoneChannel = channel === 'phone' || channel === 'voice';
    if (isPhoneChannel) {
      const allowed = Number(a.plan.phoneNumbers) || 0;
      const inUse = db.agentsWithPhoneNumbers
        ? db.agentsWithPhoneNumbers(db.getAgentOwnerId(agentId), agentId)
        : 0;
      if (allowed > 0 && inUse >= allowed) {
        return {
          status: 403,
          body: {
            error: `Your ${a.plan.name} plan includes ${allowed} phone number`
              + `${allowed === 1 ? '' : 's'}, and ${inUse === 1 ? 'it is' : 'they are'} already `
              + 'in use by your other AI employees. Move the number to this one, or upgrade '
              + 'your plan for another.',
            code: 'phone_numbers_used_up',
            action: { label: 'See plans', href: 'pricing.html?need=phone' },
          },
        };
      }
    }

    if (plans.channelAllowed(a.plan.id, channel)) return null;

    /* =====================================================================
       A CHANNEL NOBODY SELLS IS NOT A BILLING PROBLEM
       ---------------------------------------------------------------------
       Telegram, WooCommerce and Shopify are in the catalogue and are not
       built. Falling through to the refusal below told a customer "your
       Pro plan does not include this channel" — which is true in the
       narrowest sense and misleading in every way that matters: it
       implies that some plan does, and invites an upgrade that would
       change nothing.

       This was hidden until the free trial was removed. Trial accounts
       passed through this guard untouched and reached the route, which
       refuses an unbuilt channel accurately. Paying customers got the
       misleading message, and nobody noticed because the tests all ran
       on trial accounts.

       A channel no plan offers is left to the route, which knows the
       difference between "not in your plan" and "we do not do that".
    ===================================================================== */
    const everSold = channel === 'phone' || channel === 'voice'
      || plans.MESSAGING_CHANNELS.includes(channel);
    if (!everSold) return null;
    return {
      status: 403,
      body: {
        error: isPhoneChannel
          ? `This AI employee's plan (${a.plan.name}) does not include a phone number. Give it a plan with calls to connect its phone.`
          : `This AI employee's plan (${a.plan.name}) does not include this channel.`,
        code: 'channel_not_in_plan',
        action: { label: 'See plans with calls', href: 'pricing.html?need=phone' },
      },
    };
  }

  const rec = db.getUserPlan(userId);

  /* getBillingStatus takes a USER OBJECT, not an id.

     Passing the id string made it read "usr_abc".createdAt — undefined —
     so the account's age came out as NaN, and NaN < 15 is false: the
     trial always read as over. Every business still inside its free
     trial was told "Choose a plan" and locked out of every channel. */
  const user = db.findUserById(userId);
  const billing = user ? db.getBillingStatus(user) : null;

  // No plan yet, but still inside the trial: let them try everything.
  /* The free trial used to open every channel here. There is no trial:
     a business with no current plan reaches the refusal below. */
  void billing;

  if (!db.planIsCurrent(rec)) {
    return {
      status: 402,
      body: {
        error: 'Choose a plan to connect channels.',
        code: 'no_plan',
        action: { label: 'See plans', href: 'pricing.html' },
      },
    };
  }

  if (plans.channelAllowed(rec.id, channel)) return null;

  const p = plans.getPlan(rec.id);
  const isPhone = channel === 'phone' || channel === 'voice';
  return {
    status: 403,
    body: {
      error: isPhone
        ? `Your plan (${p.name}) does not include a phone number. Upgrade to a plan with calls to connect your phone.`
        : `Your plan (${p.name}) does not include this channel.`,
      code: 'channel_not_in_plan',
      action: { label: 'See plans with calls', href: 'pricing.html?need=phone' },
    },
  };
}

module.exports = { checkChannel };
