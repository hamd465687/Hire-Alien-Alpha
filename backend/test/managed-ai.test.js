/* =====================================================================
   managed-ai.test.js
   The ledger is money, so these are the tests that matter most.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');

const ledger = require('../billing/credit-ledger');
const pricing = require('../ai/pricing');
const { AIProvider, createProvider, registerProvider, listProviders } = require('../ai/provider');

test('the balance is derived from transactions, never stored', () => {
  const txns = [
    ledger.newTransaction({ businessId: 'a', type: 'AI_TOPUP', amountMicros: pricing.toMicros(25), referenceId: 'p1' }),
    ledger.newTransaction({ businessId: 'a', type: 'AI_USAGE', amountMicros: pricing.toMicros(2.50), referenceId: 'r1' }),
    ledger.newTransaction({ businessId: 'a', type: 'AI_USAGE', amountMicros: pricing.toMicros(5), referenceId: 'r2' }),
    ledger.newTransaction({ businessId: 'a', type: 'AI_USAGE', amountMicros: pricing.toMicros(10), referenceId: 'r3' }),
  ];

  // The spec's own worked example.
  const s = ledger.summarise(txns);
  assert.strictEqual(pricing.formatDollars(s.purchasedMicros), '25.00');
  assert.strictEqual(pricing.formatDollars(s.usedMicros), '17.50');
  assert.strictEqual(pricing.formatDollars(s.balanceMicros), '7.50');

  /* No transaction carries a balance field. If one ever does, a stored
     balance has crept in and will eventually disagree with the log. */
  for (const t of txns) {
    assert.ok(!('balance' in t), 'a transaction must not carry a balance');
  }
});

test('money arithmetic does not drift', () => {
  /* Floating point loses precision over many additions. A ledger that
     drifts by fractions of a cent per request cannot be reconciled. */
  let float = 0;
  let micros = 0;
  for (let i = 0; i < 10000; i++) { float += 0.1 + 0.2; micros += 300000; }

  assert.notStrictEqual(float, 3000, 'floats are expected to drift — that is why we do not use them');
  assert.strictEqual(pricing.toDollars(micros), 3000, 'integer micro-dollars must be exact');
});

test('a transaction can never be edited — corrections are appended', () => {
  assert.throws(
    () => ledger.newTransaction({ businessId: 'a', type: 'AI_TOPUP', amountMicros: -1000 }),
    /positive amount/,
    'a negative top-up must be impossible'
  );
  assert.throws(
    () => ledger.newTransaction({ businessId: 'a', type: 'ADJUSTMENT', amountMicros: -1000 }),
    /must carry a reason/,
    'an adjustment without a reason is indistinguishable from tampering'
  );

  const ok = ledger.newTransaction({
    businessId: 'a', type: 'ADJUSTMENT', amountMicros: -1000,
    description: 'Duplicate charge on r5, corrected',
  });
  assert.strictEqual(ok.amount_micros, -1000);
  assert.strictEqual(ok.direction, -1);
});

test('unpaid AI is never served', () => {
  const settings = {};
  const charge = pricing.toMicros(0.50);

  // An empty account cannot spend.
  const broke = ledger.canSpend({ balanceMicros: 0, estimatedChargeMicros: charge, settings });
  assert.strictEqual(broke.allowed, false);
  assert.strictEqual(broke.code, 'insufficient_balance');

  /* A positive balance is not enough — the request must FIT. Checking
     only "balance > 0" lets a large request overshoot into a negative
     balance, which is exactly the unpaid usage the spec forbids. */
  const tooSmall = ledger.canSpend({
    balanceMicros: pricing.toMicros(0.10), estimatedChargeMicros: charge, settings,
  });
  assert.strictEqual(tooSmall.allowed, false, 'a request larger than the balance must be refused');

  const fits = ledger.canSpend({
    balanceMicros: pricing.toMicros(5), estimatedChargeMicros: charge, settings,
  });
  assert.strictEqual(fits.allowed, true);

  // A paused account is refused whatever its balance.
  const paused = ledger.canSpend({
    balanceMicros: pricing.toMicros(100), estimatedChargeMicros: charge, settings: { paused: true },
  });
  assert.strictEqual(paused.allowed, false);
  assert.strictEqual(paused.code, 'paused');

  // And a monthly limit is honoured.
  const capped = ledger.canSpend({
    balanceMicros: pricing.toMicros(100),
    estimatedChargeMicros: pricing.toMicros(5),
    settings: { monthlyLimitMicros: pricing.toMicros(20) },
    spentThisMonthMicros: pricing.toMicros(18),
  });
  assert.strictEqual(capped.allowed, false);
  assert.strictEqual(capped.code, 'monthly_limit');
});

test('an unpriced model is refused, never served free', () => {
  assert.throws(
    () => pricing.priceRequest({ pricing: null, usage: { inputTokens: 100, outputTokens: 50 } }),
    /No price configured/,
    'serving an unpriced model is how an unexplainable bill arrives'
  );
});

test('markup is configurable and cost is kept separately from charge', () => {
  const usage = { inputTokens: 1000, outputTokens: 1000 };

  const at20 = pricing.priceRequest({ pricing: { inputPer1k: 1000, outputPer1k: 1000, markupPercent: 20 }, usage });
  assert.strictEqual(at20.actualCostMicros, 2000);
  assert.strictEqual(at20.customerChargeMicros, 2400);
  assert.strictEqual(at20.marginMicros, 400);

  const at50 = pricing.priceRequest({ pricing: { inputPer1k: 1000, outputPer1k: 1000, markupPercent: 50 }, usage });
  assert.strictEqual(at50.customerChargeMicros, 3000, 'changing the markup must change the charge');
  assert.strictEqual(at50.actualCostMicros, 2000, 'but never the recorded provider cost');
});

test('profitability reproduces the specification example', () => {
  const records = [ledger.newUsageRecord({
    businessId: 'ahmed', requestId: 'r1',
    inputTokens: 1000, outputTokens: 200,
    actualCostMicros: pricing.toMicros(5.20),
    customerChargeMicros: pricing.toMicros(7.83),
  })];
  const p = ledger.profitability(records);
  assert.strictEqual(pricing.formatDollars(p.aiRevenueMicros), '7.83');
  assert.strictEqual(pricing.formatDollars(p.providerCostMicros), '5.20');
  assert.strictEqual(pricing.formatDollars(p.grossMarginMicros), '2.63');
});

test('auto-recharge fires at the threshold and not above it', () => {
  const settings = {
    autoRechargeEnabled: true,
    rechargeThresholdMicros: pricing.toMicros(5),
    rechargeAmountMicros: pricing.toMicros(20),
  };
  assert.strictEqual(ledger.shouldAutoRecharge({ balanceMicros: pricing.toMicros(6), settings }).should, false);

  const fires = ledger.shouldAutoRecharge({ balanceMicros: pricing.toMicros(4.80), settings });
  assert.strictEqual(fires.should, true);
  assert.strictEqual(pricing.formatDollars(fires.amountMicros), '20.00');

  // Off unless asked for.
  assert.strictEqual(ledger.shouldAutoRecharge({ balanceMicros: 0, settings: {} }).should, false);
});

test('a usage record carries counts and cost — never the prompt', () => {
  const u = ledger.newUsageRecord({
    businessId: 'a', agentId: 'agt_1', requestId: 'r1',
    model: 'gpt-4o-mini', inputTokens: 1200, outputTokens: 300,
    actualCostMicros: 300, customerChargeMicros: 360,
  });

  /* Option C in one assertion: the record has no field that could hold
     a prompt, a reply, or a document. If one is ever added, this fails. */
  const FORBIDDEN = ['prompt', 'systemPrompt', 'userMessage', 'reply', 'content', 'messages', 'text'];
  for (const f of FORBIDDEN) {
    assert.ok(!(f in u), `a usage record must never carry "${f}"`);
  }
  assert.strictEqual(u.input_tokens, 1200);
  assert.strictEqual(u.customer_charge_micros, 360);
});

test('an incomplete AI provider is refused at registration', () => {
  class Broken extends AIProvider {
    static get id() { return 'broken-test'; }
    async verifyCredentials() { return { ok: true }; }
  }
  assert.throws(() => new Broken({}), /does not implement/);
  assert.throws(() => registerProvider(Broken), /does not implement/);

  class Full extends AIProvider {
    static get id() { return 'complete-test'; }
    async verifyCredentials() { return { ok: true }; }
    async complete() { return { reply: '', usage: { inputTokens: 0, outputTokens: 0 }, model: 't' }; }
    async listModels() { return []; }
  }
  const before = listProviders().length;
  registerProvider(Full);
  assert.strictEqual(listProviders().length, before + 1, 'a new provider needs no core change');
});

test('a single sub-cent request does not display as zero', () => {
  /* Showing "$0.00" for a real charge makes a customer think the meter
     is broken, and is the sort of thing that generates support mail
     forever. */
  assert.notStrictEqual(pricing.formatCharge(360), '$0.00');
  assert.match(pricing.formatCharge(360), /¢/);
  assert.strictEqual(pricing.formatCharge(pricing.toMicros(7.83)), '$7.83');
  assert.strictEqual(pricing.formatCharge(0), '$0.00');
});

test('spending is decided by whether the request fits, not by rounding', () => {
  /* A single request costs a fraction of a cent, so "is the balance
     above zero" and "can this request be paid for" are different
     questions. Both boundaries are checked here because getting either
     wrong means serving unpaid AI or refusing a customer who has
     credit. */
  const price = { inputPer1k: 150, outputPer1k: 600, markupPercent: 20 };
  const one = pricing.priceRequest({ pricing: price, usage: { inputTokens: 1200, outputTokens: 300 } });
  const cost = one.customerChargeMicros;

  assert.ok(cost > 0 && cost < 10000, 'a request should cost under one cent');

  assert.strictEqual(ledger.canSpend({ balanceMicros: 0, estimatedChargeMicros: cost, settings: {} }).allowed, false,
    'zero balance must refuse');
  assert.strictEqual(ledger.canSpend({ balanceMicros: cost - 1, estimatedChargeMicros: cost, settings: {} }).allowed, false,
    'one micro-dollar short must refuse');
  assert.strictEqual(ledger.canSpend({ balanceMicros: cost, estimatedChargeMicros: cost, settings: {} }).allowed, true,
    'exactly enough must be served');
  assert.strictEqual(ledger.canSpend({ balanceMicros: pricing.toMicros(0.01), estimatedChargeMicros: cost, settings: {} }).allowed, true,
    'a penny really does cover many requests — refusing it would be wrong');
});

test('ten thousand sub-cent charges stay exact', () => {
  /* This is why money is integer micro-dollars. A ledger that drifts by
     a fraction of a cent per request cannot be reconciled with a
     customer after a busy month. */
  const txns = [ledger.newTransaction({ businessId: 'b', type: 'AI_TOPUP', amountMicros: pricing.toMicros(25), referenceId: 'p' })];
  for (let i = 0; i < 10000; i++) {
    txns.push(ledger.newTransaction({ businessId: 'b', type: 'AI_USAGE', amountMicros: 360, referenceId: 'r' + i }));
  }
  assert.strictEqual(ledger.balanceOf(txns), pricing.toMicros(25) - 3600000);
});

test('broken provider numbers cannot credit a customer', () => {
  const price = { inputPer1k: 150, outputPer1k: 600, markupPercent: 20 };
  const negative = pricing.priceRequest({ pricing: price, usage: { inputTokens: -500, outputTokens: -100 } });
  assert.strictEqual(negative.customerChargeMicros, 0, 'negative tokens must never become a credit');

  const zero = pricing.priceRequest({ pricing: price, usage: { inputTokens: 0, outputTokens: 0 } });
  assert.strictEqual(zero.customerChargeMicros, 0, 'a zero-token reply costs nothing');
});
