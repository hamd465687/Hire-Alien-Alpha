/* =====================================================================
   ai/pricing.js — what a request costs, and what we charge for it
   ---------------------------------------------------------------------
   Two numbers per request, kept separate for the whole life of the
   record:

     actualProviderCost   what OpenAI bills us
     customerCharge       what we bill the business

   The difference is the margin. Keeping both means the admin dashboard
   can show real profitability rather than an estimate, and means a
   later change to the markup cannot retroactively rewrite what a
   customer was charged last month.

   NOTHING IS HARDCODED. Rates live in the database and are editable by
   an admin, because OpenAI changes prices and a code deploy is the
   wrong response to that.

   ON MONEY AND FLOATING POINT
   Every amount is handled in MICRO-DOLLARS (millionths) as integers.
   0.1 + 0.2 !== 0.3 in floating point, and a ledger that drifts by
   fractions of a cent per request is a ledger nobody can reconcile.
   Tokens are cheap enough that cents are too coarse — a single request
   can cost less than a hundredth of a cent — so micro-dollars it is.
===================================================================== */

const MICROS_PER_DOLLAR = 1000000;

/* Starting rates, in micro-dollars per 1000 tokens. These seed the
   database on first run; after that the stored values win, so an admin
   edit is never overwritten by a deploy. */
/* Rates in micro-dollars per 1,000 tokens.

   OpenAI publishes per MILLION tokens, so $0.15/M becomes 150 here:
     $0.15 / 1,000,000 tokens = $0.00015 per 1,000 = 150 micro-dollars.

   Checked against OpenAI's published rates. They change these several
   times a year, which is why an admin can edit them without a deploy —
   see the admin pricing screen. */
const SEED_PRICING = [
  /* =====================================================================
     THE CURRENT MODELS, AND WHY THE DEFAULT IS THE MIDDLE ONE
     ---------------------------------------------------------------------
     THE OWNER'S INSTRUCTION: "use quality models of AI — if it raises
     the cost a bit, let it be, but do not compromise on quality."

     Taken literally in both halves. The default moves up to GPT-6.1 Sol,
     which OpenAI describes as balancing intelligence and cost, and not
     to the flagship: GPT-6 Astra is five times the price and is
     documented for complex reasoning and coding, which is not what
     answering a customer about delivery times needs. Spending five
     times as much per conversation to be no better at this particular
     job is not quality, it is waste, and it would land on the owner's
     own bill.

     Astra is listed here so it can be chosen with MANAGED_AI_MODEL
     without a deploy, and so that choosing it is priced correctly.

     Rates are in micro-dollars per 1,000 tokens. OpenAI publishes per
     MILLION tokens, and the conversion is a factor of a thousand:

       $2.00 per 1M = $0.002 per 1,000 tokens = 2,000 micro-dollars.

     So the rule is simply "dollars per million, times a thousand".
     Checked against the gpt-4.1 row further down, which is $2.00/M and
     was already verified against their published rate at 2000.
  ===================================================================== */
  // The default from this release on. $2.00/M in, $10.00/M out.
  { provider: 'openai', model: 'gpt-6.1-sol',   inputPer1k: 2000,  outputPer1k: 10000 },
  // Faster and cheaper, same generation. $1.00/M in, $5.00/M out.
  { provider: 'openai', model: 'gpt-6.1-terra', inputPer1k: 1000,  outputPer1k: 5000 },
  // The flagship, for an owner who asks for it. $10/M in, $50/M out.
  { provider: 'openai', model: 'gpt-6-astra',   inputPer1k: 10000, outputPer1k: 50000 },
  // High volume where quality can dip. $0.10/M in, $0.50/M out.
  { provider: 'openai', model: 'gpt-6-luna',    inputPer1k: 100,   outputPer1k: 500 },

  /* The previous generations. Kept so an existing deployment pinned to
     one with MANAGED_AI_MODEL is still priced correctly — a missing row
     means its usage is recorded as free, which is the one failure mode
     worth carrying a few stale rows to avoid. */
  { provider: 'openai', model: 'gpt-5-mini',    inputPer1k: 250,  outputPer1k: 2000 },
  { provider: 'openai', model: 'gpt-4o-mini',   inputPer1k: 150,  outputPer1k: 600 },
  { provider: 'openai', model: 'gpt-4.1-nano',  inputPer1k: 100,  outputPer1k: 400 },
  { provider: 'openai', model: 'gpt-4.1-mini',  inputPer1k: 400,  outputPer1k: 1600 },
  { provider: 'openai', model: 'gpt-4.1',       inputPer1k: 2000, outputPer1k: 8000 },
  // Legacy, grandfathered for existing accounts.
  { provider: 'openai', model: 'gpt-4o',        inputPer1k: 2500, outputPer1k: 10000 },
  { provider: 'openai', model: 'text-embedding-3-small', inputPer1k: 20, outputPer1k: 0 },
];

/* A typical customer conversation for a small business: the agent's
   instructions plus a few retrieved lines from their documents, and a
   short spoken-length reply. Measured from real captures rather than
   guessed, and used for every "how many conversations" figure so the
   website, the app and the dashboard cannot disagree. */
const TYPICAL_CONVERSATION = { inputTokens: 1200, outputTokens: 300 };

/* The credit packs. Conversation counts are DERIVED from the rates
   above, never typed in — so a price change cannot leave a stale
   marketing number behind. */
/* $5 included: it is the smallest amount worth charging a card for,
   and it lets someone try Hire Alien AI without committing. It still buys
   over eleven thousand conversations. */
const CREDIT_PACKS = [5, 10, 25, 50, 100];

function packsWithEstimates(pricingRow) {
  return CREDIT_PACKS.map(dollars => ({
    amount: dollars,
    label: `$${dollars}`,
    conversations: estimateConversationsRemaining(
      toMicros(dollars), pricingRow,
      TYPICAL_CONVERSATION.inputTokens, TYPICAL_CONVERSATION.outputTokens
    ),
  }));
}

const DEFAULT_MARKUP_PERCENT = 20;

function toMicros(dollars) {
  return Math.round(Number(dollars) * MICROS_PER_DOLLAR);
}

function toDollars(micros) {
  return Number(micros) / MICROS_PER_DOLLAR;
}

/** Balances and totals. Always two decimals. */
function formatDollars(micros) {
  return (Math.round(Number(micros) / 10000) / 100).toFixed(2);
}

/* A single request costs a fraction of a cent, so two decimals shows
   "$0.00" and a customer reasonably concludes the meter is broken.
   Small amounts therefore get the precision they need to be believable,
   and anything genuinely negligible says so in words. */
function formatCharge(micros) {
  const m = Math.abs(Number(micros) || 0);
  if (m === 0) return '$0.00';
  if (m < 100) return 'less than a cent';          // under $0.0001
  if (m < 10000) {                                  // under one cent
    const cents = m / 10000;
    return `${cents < 0.01 ? '<0.01' : cents.toFixed(2)}¢`;
  }
  return '$' + formatDollars(m);
}

/**
 * What one request cost and what to charge for it.
 *
 * @param {object} o
 *   o.pricing  the row for this provider+model
 *   o.usage    { inputTokens, outputTokens }
 * @returns { actualCostMicros, customerChargeMicros, marginMicros }
 */
function priceRequest({ pricing, usage }) {
  if (!pricing) {
    /* An unpriced model must not be served rather than served free.
       Serving it free is how a bill arrives that nobody can explain. */
    throw new Error(`No price configured for that model. An administrator must add it before it can be used.`);
  }

  const input = Math.max(0, Number(usage.inputTokens) || 0);
  const output = Math.max(0, Number(usage.outputTokens) || 0);

  /* Rounded once at the end, not per component — rounding twice
     introduces a bias that compounds across millions of requests. */
  const actualCostMicros = Math.round(
    (input / 1000) * pricing.inputPer1k + (output / 1000) * pricing.outputPer1k
  );

  const markup = Number.isFinite(Number(pricing.markupPercent))
    ? Number(pricing.markupPercent)
    : DEFAULT_MARKUP_PERCENT;

  const customerChargeMicros = Math.round(actualCostMicros * (1 + markup / 100));

  return {
    actualCostMicros,
    customerChargeMicros,
    marginMicros: customerChargeMicros - actualCostMicros,
    markupPercent: markup,
  };
}

/* A rough guide shown before a request, so the dashboard can say "about
   this many conversations left". Deliberately named an estimate: token
   counts are only known after the fact, and presenting a guess as a
   fact invites an argument about a bill. */
function estimateConversationsRemaining(balanceMicros, pricing, avgInputTokens = 900, avgOutputTokens = 150) {
  if (!pricing || balanceMicros <= 0) return 0;
  const { customerChargeMicros } = priceRequest({
    pricing,
    usage: { inputTokens: avgInputTokens, outputTokens: avgOutputTokens },
  });
  if (customerChargeMicros <= 0) return 0;
  return Math.floor(balanceMicros / customerChargeMicros);
}

module.exports = {
  MICROS_PER_DOLLAR, SEED_PRICING, DEFAULT_MARKUP_PERCENT,
  toMicros, toDollars, formatDollars, formatCharge,
  TYPICAL_CONVERSATION, CREDIT_PACKS, packsWithEstimates,
  priceRequest, estimateConversationsRemaining,
};
