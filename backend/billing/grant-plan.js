/* =====================================================================
   billing/grant-plan.js — a paid plan becomes an employee's plan
   ---------------------------------------------------------------------
   A plan is bought for ONE AI employee. Two different routes find out
   that the money arrived — the Safepay webhook, and the customer
   landing back on the billing page — and before this each granted the
   plan with its own copy of the steps. Two copies of one idea is this
   project's oldest fault class, and the cost here is the worst kind:
   whichever copy was forgotten, somebody has paid and not received.

   So the steps live here, once, and both routes call this.

   WHY A PLAN BOUGHT FOR AN EMPLOYEE IS NOT ALSO THE ACCOUNT'S PLAN

   The account's plan carries employees that hold none of their own.
   If buying for one employee also set the account's plan, every
   sibling would be carried by it, and "buy one plan, run as many as
   you like" would be back the day after it was fixed. A purchase made
   for a named employee is recorded against that employee and nowhere
   else.
===================================================================== */
const db = require('../db');
const plans = require('../plans');

/**
 * @param {object} o
 * @param {string} o.userId   the business that paid
 * @param {string} o.planId
 * @param {string} o.orderId  the payment reference, used for the audit trail
 * @param {string} [o.agentId] the employee this plan was bought for, if any
 * @returns {Promise<{plan: object, agentId: string|null}|null>}
 */
async function grantPaidPlan({ userId, planId, orderId, agentId = null }) {
  const p = plans.getPlan(planId);
  if (!p) return null;

  /* The employee is only honoured if it really belongs to the payer.
     Without this check an order could name somebody else's employee
     and switch their plan. */
  let target = null;
  if (agentId) {
    const agent = db.getAgentByIdPublic(agentId);
    if (agent && agent.ownerId === userId) target = agent.id;
  }

  /* =====================================================================
     THE PLAN IS THE BUSINESS'S, WHICHEVER EMPLOYEE IT WAS BOUGHT FROM.

     It used to be recorded against the named employee instead, and the
     comment above this said why: so that buying one plan could not
     switch on all of them. That was the right guard for a product
     where each employee had its own allowance. It is the wrong guard
     for this one.

     A business buys ONE plan and shares it across every AI employee it
     makes. So the purchase goes to the account. The employee it was
     bought from is still recorded — people buy from the page they are
     standing on, and it is useful to know which — but it decides
     nothing.
  ===================================================================== */
  await db.setUserPlan(userId, p.id, { reference: orderId, boughtFromAgentId: target || null });

  /* AI-included plans switch the managed path on; own-key plans must
     not, or we pay for AI the business supplies itself. The setting is
     per account because the key is. */
  await db.setAiSettings(userId, { managedAiEnabled: p.aiIncluded });

  return { plan: p, agentId: target };
}

/** The employee a pending order was for, if it belongs to the payer. */
function agentIdForOrder({ orderId, userId }) {
  const pending = db.findPendingPlanOrder({ orderId, userId });
  if (!pending || !pending.agentId) return null;
  if (pending.userId !== userId) return null;
  return pending.agentId;
}

module.exports = { grantPaidPlan, agentIdForOrder };
