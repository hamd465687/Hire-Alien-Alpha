/* =====================================================================
   billing/credit-ledger.js — the money record
   ---------------------------------------------------------------------
   Two append-only logs and no stored balance anywhere.

   WHY BALANCE IS NEVER A COLUMN
   A stored balance and a transaction log disagree eventually — a crash
   between the two writes, a retry, a bug in one path. When they
   disagree you cannot tell which is right, and you are arguing with a
   customer about their money with no way to settle it.

   Deriving the balance from the transactions means there is one truth.
   It is slower, and that is the correct trade: this is money.

   IMMUTABLE MEANS IMMUTABLE
   Nothing here updates or deletes a transaction. A mistake is corrected
   by appending an ADJUSTMENT that says what was wrong and why. The
   original stays. That is what makes the log auditable rather than
   merely present.

   Amounts are integer MICRO-DOLLARS throughout. See ai/pricing.js.
===================================================================== */

const crypto = require('crypto');

const TYPES = {
  AI_TOPUP: 'AI_TOPUP',           // customer bought credit
  AI_USAGE: 'AI_USAGE',           // an AI request was billed
  AUTO_RECHARGE: 'AUTO_RECHARGE', // balance hit the threshold and we charged the card
  REFUND: 'REFUND',               // money given back
  ADJUSTMENT: 'ADJUSTMENT',       // a correction, always with a reason
};
const ALL_TYPES = Object.values(TYPES);

/* Which way each type moves the balance. Explicit rather than inferred
   from the sign of the amount, so a negative top-up (which should never
   happen) cannot silently drain an account. */
const DIRECTION = {
  AI_TOPUP: +1,
  AUTO_RECHARGE: +1,
  REFUND: -1,        // credit taken back out when money is returned
  AI_USAGE: -1,
  ADJUSTMENT: 0,     // carries its own sign, see below
};

function newTransaction({ businessId, type, amountMicros, referenceId, description, metadata }) {
  if (!businessId) throw new Error('A transaction must belong to a business.');
  if (!ALL_TYPES.includes(type)) throw new Error(`Unknown transaction type "${type}".`);

  const amount = Math.round(Number(amountMicros));
  if (!Number.isFinite(amount)) throw new Error('A transaction needs a numeric amount.');

  /* Every type except ADJUSTMENT must be a positive magnitude; the
     direction comes from the type. An ADJUSTMENT may be either sign,
     because it exists to correct in both directions — but it must say
     why, or it is indistinguishable from tampering. */
  if (type === TYPES.ADJUSTMENT) {
    if (!description || !description.trim()) {
      throw new Error('An adjustment must carry a reason.');
    }
  } else if (amount <= 0) {
    throw new Error(`A ${type} must have a positive amount.`);
  }

  return {
    id: 'txn_' + crypto.randomBytes(9).toString('base64url'),
    business_id: businessId,
    type,
    amount_micros: amount,
    direction: type === TYPES.ADJUSTMENT ? Math.sign(amount) : DIRECTION[type],
    reference_id: referenceId || null,
    description: description || null,
    metadata: metadata || {},
    created_at: new Date().toISOString(),
  };
}

/** The balance, derived. The only correct way to ask. */
function balanceOf(transactions) {
  let micros = 0;
  for (const t of transactions) {
    if (t.type === TYPES.ADJUSTMENT) micros += t.amount_micros;   // carries its own sign
    else micros += DIRECTION[t.type] * Math.abs(t.amount_micros);
  }
  return micros;
}

/** What the dashboard shows: bought, used, left. */
function summarise(transactions) {
  let purchased = 0, used = 0, refunded = 0, adjusted = 0;
  for (const t of transactions) {
    const a = Math.abs(t.amount_micros);
    if (t.type === TYPES.AI_TOPUP || t.type === TYPES.AUTO_RECHARGE) purchased += a;
    else if (t.type === TYPES.AI_USAGE) used += a;
    else if (t.type === TYPES.REFUND) refunded += a;
    else if (t.type === TYPES.ADJUSTMENT) adjusted += t.amount_micros;
  }
  return {
    purchasedMicros: purchased,
    usedMicros: used,
    refundedMicros: refunded,
    adjustedMicros: adjusted,
    balanceMicros: balanceOf(transactions),
    transactionCount: transactions.length,
  };
}

/* =====================================================================
   THE USAGE LEDGER
   Separate from the balance log on purpose. This one records what
   happened technically — model, tokens, our cost, their charge. The
   balance log records what happened financially.

   Keeping them apart means the accounting treatment can change later
   (recognising revenue on consumption rather than on purchase, as
   section 16 anticipates) without touching the raw record of what was
   actually used.
===================================================================== */
function newUsageRecord({
  businessId, agentId, channel, requestId, provider, providerProjectId,
  model, inputTokens, outputTokens, actualCostMicros, customerChargeMicros,
}) {
  if (!businessId) throw new Error('A usage record must belong to a business.');
  if (!requestId) throw new Error('A usage record must carry a request id.');

  return {
    id: 'use_' + crypto.randomBytes(9).toString('base64url'),
    business_id: businessId,
    agent_id: agentId || null,
    channel: channel || null,
    /* Unique. A retried proxy call must not bill twice — the same
       discipline already used for provider webhooks. */
    request_id: requestId,
    provider: provider || null,
    provider_project_id: providerProjectId || null,
    model: model || null,
    input_tokens: Math.max(0, Number(inputTokens) || 0),
    output_tokens: Math.max(0, Number(outputTokens) || 0),
    actual_provider_cost_micros: Math.round(Number(actualCostMicros) || 0),
    customer_charge_micros: Math.round(Number(customerChargeMicros) || 0),
    created_at: new Date().toISOString(),
  };
}

/** Profitability, for the admin dashboard. */
function profitability(usageRecords) {
  let revenue = 0, cost = 0, inTok = 0, outTok = 0;
  for (const u of usageRecords) {
    revenue += u.customer_charge_micros;
    cost += u.actual_provider_cost_micros;
    inTok += u.input_tokens;
    outTok += u.output_tokens;
  }
  return {
    aiRevenueMicros: revenue,
    providerCostMicros: cost,
    grossMarginMicros: revenue - cost,
    /* TWO DIFFERENT PERCENTAGES, BOTH CORRECT, EASILY CONFUSED.

       With a 20% markup: revenue = cost x 1.2, so
         margin on revenue = 0.2 / 1.2 = 16.7%
         markup on cost    = 0.2 / 1.0 = 20.0%

       Showing 16.7% beside a setting that says "20% markup" reads like
       a bug or a leak, and an owner checking their books would be right
       to worry. Both are returned, each named for what it measures. */
    marginPercentOfRevenue: revenue > 0 ? Math.round(((revenue - cost) / revenue) * 1000) / 10 : 0,
    markupPercentOnCost: cost > 0 ? Math.round(((revenue - cost) / cost) * 1000) / 10 : 0,
    /* Kept so nothing that already reads marginPercent changes meaning
       underneath it. */
    marginPercent: revenue > 0 ? Math.round(((revenue - cost) / revenue) * 1000) / 10 : 0,
    inputTokens: inTok,
    outputTokens: outTok,
    requests: usageRecords.length,
  };
}

/* =====================================================================
   SPENDING CONTROLS
   Section 10: never allow unlimited unpaid AI.
===================================================================== */
function canSpend({ balanceMicros, estimatedChargeMicros, settings = {}, spentThisMonthMicros = 0 }) {
  if (settings.paused) {
    return { allowed: false, reason: 'Hire Alien AI is paused for this account.', code: 'paused' };
  }

  const monthlyLimit = Number(settings.monthlyLimitMicros) || 0;
  if (monthlyLimit > 0 && spentThisMonthMicros + estimatedChargeMicros > monthlyLimit) {
    return {
      allowed: false,
      code: 'monthly_limit',
      reason: 'This account has reached its monthly AI limit. Raise the limit or wait for next month.',
    };
  }

  /* The estimate must fit, not merely the current balance be positive.
     Checking "balance > 0" lets a large request overshoot into a
     negative balance, which is exactly the unpaid usage section 10
     forbids. */
  const minimum = Number(settings.minimumBalanceMicros) || 0;
  if (balanceMicros - estimatedChargeMicros < minimum) {
    return {
      allowed: false,
      code: 'insufficient_balance',
      reason: 'Not enough AI credit left. Top up to carry on.',
      shortfallMicros: Math.max(0, minimum + estimatedChargeMicros - balanceMicros),
    };
  }

  return { allowed: true };
}

/** Should we top the account up automatically, and by how much? */
function shouldAutoRecharge({ balanceMicros, settings = {} }) {
  if (!settings.autoRechargeEnabled) return { should: false };
  const threshold = Number(settings.rechargeThresholdMicros) || 0;
  const amount = Number(settings.rechargeAmountMicros) || 0;
  if (amount <= 0) return { should: false, reason: 'No recharge amount configured.' };
  if (balanceMicros > threshold) return { should: false };
  return { should: true, amountMicros: amount };
}

module.exports = {
  TYPES, ALL_TYPES, DIRECTION,
  newTransaction, balanceOf, summarise,
  newUsageRecord, profitability,
  canSpend, shouldAutoRecharge,
};
