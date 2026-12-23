/* =====================================================================
   billing/provider.js — who takes the money
   ---------------------------------------------------------------------
   Safepay refused the account, so Paddle takes over as merchant of
   record. The requirement was narrow and worth keeping in mind while
   reading this file:

       "Billing is happening for Safepay right now; it must be the same
        for Paddle. Just replace the APIs and webhooks."

   So everything above this line is untouched. A plan still belongs to
   one AI employee, a payment for a named employee still lands on that
   employee, the webhook is still the authority and the return journey
   is still the safety net. Only the company charging the card changes.

   WHY A SEAM RATHER THAN A FIND-AND-REPLACE

   routes/plans.js called safepay.* by name in four places. Replacing
   those with paddle.* would have worked exactly once, and the next
   time a provider said no — which has now happened once, and could
   happen again while Paddle reviews the account — the same two
   thousand lines would be rewritten a third time.

   So the routes ask "the billing provider" for three things, and this
   file decides who that is. Adding a provider means writing those
   three functions, not editing the routes.

   Paddle is preferred when it is configured, because it is the one
   being moved to. Safepay still works where it is the only one set up,
   so a deployment mid-switch keeps taking money instead of going dark
   on its customers for the length of a review.
===================================================================== */
const paddle = require('../paddle');
const safepay = require('../safepay');

function active() {
  if (paddle.isConfigured()) return 'paddle';
  if (safepay.isConfigured()) return 'safepay';
  return 'none';
}

function isConfigured() {
  return active() !== 'none';
}

/* A sentence for an operator looking at a dead checkout button. */
function notConfiguredMessage() {
  return 'No payment provider is set up on this deployment. Set PADDLE_API_KEY and '
    + 'PADDLE_WEBHOOK_SECRET (and a PADDLE_PRICE_* for each plan) in your environment, '
    + 'then redeploy.';
}

/**
 * Opens a checkout for ONE AI employee's plan.
 *
 * Returns { checkoutUrl, orderId, tracker } — the same three things
 * whoever is taking the money, because that is what the route writes
 * down before the customer leaves, and reads when they come back.
 */
async function createPlanCheckout({ user, plan, agentId, redirectUrl, cancelUrl }) {
  if (active() === 'paddle') {
    return paddle.createPlanCheckout({
      user, planId: plan.id, agentId, redirectUrl,
    });
  }
  if (active() === 'safepay') {
    /* The SAME function the plan route called before this seam existed.
       Safepay has two checkout creators — one for its own subscription
       plan object, one for a plan priced here — and calling the other
       one looks correct, compiles, and silently charges the wrong
       thing. It is called with the same arguments for the same
       reason. */
    const session = await safepay.createPlanCheckout({
      userId: user.id,
      planId: plan.id,
      amountCents: plan.priceCents,
      redirectUrl,
      cancelUrl,
    });
    return { checkoutUrl: session.checkoutUrl, orderId: session.orderId, tracker: session.tracker };
  }
  const err = new Error(notConfiguredMessage());
  err.code = 'no_provider';
  throw err;
}

/**
 * What the provider itself says about a payment.
 *
 * This is the authority for the return journey. The browser only says
 * WHICH payment to ask about — if this answered from the request, one
 * customer could confirm another's payment, or their own payment for a
 * cheaper plan, and be granted the expensive one.
 *
 * Returns { paid: boolean, status: string }.
 * Throws if the provider could not be reached, which the route treats
 * as "ask again later" rather than as "unpaid" — the webhook will
 * still arrive and do it properly.
 */
async function fetchPaymentStatus({ orderId, tracker }) {
  if (active() === 'paddle') {
    const txn = await paddle.fetchTransaction(orderId);
    return { paid: paddle.transactionIsPaid(txn), status: (txn && txn.status) || 'unknown' };
  }
  if (active() === 'safepay') {
    const status = await safepay.fetchTrackerStatus(tracker);
    const state = String(status?.state || status?.status || '').toLowerCase();
    return { paid: state === 'paid' || state === 'completed' || status?.paid === true, status: state };
  }
  const err = new Error(notConfiguredMessage());
  err.code = 'no_provider';
  throw err;
}

module.exports = { active, isConfigured, notConfiguredMessage, createPlanCheckout, fetchPaymentStatus };
