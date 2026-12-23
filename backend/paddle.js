/* =====================================================================
   paddle.js — Paddle Billing
   ---------------------------------------------------------------------
   Paddle is the merchant of record: it charges the customer's card,
   handles sales tax in every country, and pays out to Payoneer, which
   is how money reaches a Pakistani bank. Stripe does not onboard
   Pakistani businesses at all, so this is the route.

   THE CARD NEVER TOUCHES THIS SERVER.
   Paddle's checkout renders in an iframe inside our own page. The
   customer sees a card form on our domain; the card details go
   straight from their browser to Paddle. That is the difference
   between PCI SAQ A (a short self-assessment) and SAQ D (annual
   on-site audits costing tens of thousands). It is also why Netflix
   and Spotify do exactly the same thing.

   SIGNATURE VERIFICATION — the details that bite
   Paddle sends:  Paddle-Signature: ts=<unix>;h1=<64 hex chars>
   and signs the string  "<ts>:<raw body>"  with HMAC-SHA256.

   Three ways this commonly goes wrong, all avoided below:
     1. Signing the parsed-and-re-stringified body instead of the raw
        bytes. Any reordering or reformatting changes the hash.
     2. Forgetting the "ts:" prefix — the HMAC code looks right and
        every signature still fails.
     3. Comparing with === . A non-constant-time comparison leaks the
        expected signature a byte at a time; this was a real published
        vulnerability in a popular billing library (GHSA-mjgf-xj26-9qf9,
        May 2026). timingSafeEqual is used here for that reason.
===================================================================== */

const crypto = require('crypto');

/* Paddle retries with backoff and expects a response within about five
   seconds, so everything here stays fast and does no network calls. */
const REPLAY_TOLERANCE_SECONDS = 300;   // five minutes

/* =====================================================================
   WHAT "CONFIGURED" MEANS, AND WHY IT IS NOW TWO QUESTIONS

   It used to be one: the API key AND the webhook secret, both, or
   Paddle counted as not set up at all.

   That is what made the Pay button die. An operator sets the API key
   and the prices, presses Pay to see whether it works — and has not
   created the webhook destination yet, because there has been nothing
   to receive. Paddle therefore counts as unconfigured, the site falls
   through to the provider underneath it (Safepay, whose keys are still
   sitting in the environment from before the switch), and the customer
   is sent to a payment company that refused the account. Nothing in
   that chain is an error, so nothing is reported.

   They are two different questions and are now asked separately:

     canCheckout()        — can we take a payment? Needs the API key.
     canVerifyWebhooks()  — can we believe what comes back? Needs the
                            webhook secret.

   The second guards the webhook route, which is where trust actually
   matters: an unsigned event still grants nothing. It no longer stands
   in the way of the first, because refusing to sell anything until the
   receipts are wired up is not caution, it is a dead button.
===================================================================== */
function canCheckout() {
  return !!process.env.PADDLE_API_KEY;
}
function canVerifyWebhooks() {
  return !!process.env.PADDLE_WEBHOOK_SECRET;
}
function isConfigured() {
  return canCheckout();
}

function apiBase() {
  if (process.env.PADDLE_API_BASE) return process.env.PADDLE_API_BASE.replace(/\/$/, '');
  return (process.env.PADDLE_ENVIRONMENT || 'production').toLowerCase() === 'sandbox'
    ? 'https://sandbox-api.paddle.com'
    : 'https://api.paddle.com';
}

/* =====================================================================
   WHICH PADDLE PRICE IS THIS PLAN
   ---------------------------------------------------------------------
   Paddle holds its own catalogue, so each plan here needs the id of
   the price that represents it there — PADDLE_PRICE_STANDARD and so
   on. There is deliberately no fallback: a plan with no price mapped
   must fail at the till with a sentence an operator can act on, rather
   than quietly selling whichever price happened to be lying around.
===================================================================== */
function priceIdFor(planId) {
  const key = 'PADDLE_PRICE_' + String(planId || '').toUpperCase().replace(/[^A-Z0-9]/g, '_');
  return process.env[key] || null;
}

function missingPriceMessage(planId) {
  const key = 'PADDLE_PRICE_' + String(planId || '').toUpperCase().replace(/[^A-Z0-9]/g, '_');
  return `This plan is not set up in Paddle yet. Create a price for it in the Paddle `
    + `dashboard and set ${key} to that price id (pri_...), then redeploy.`;
}

/* =====================================================================
   A PRODUCT ID IS NOT A PRICE ID
   ---------------------------------------------------------------------
   Paddle shows you the PRODUCT id at the top of the product page —
   pro_... — in large type, and keeps the PRICE ids in a table further
   down. Copying the one on offer is the obvious thing to do, and it is
   wrong: a product can carry several prices (monthly, yearly, other
   currencies), so Paddle charges a price and never a product.

   Sent a pro_ id, Paddle answers with a schema dump: "Must validate
   one and only one schema (oneOf); price is required; item_id is
   required; quantity: Must be less than or equal to -1". Only the last
   line of it is true, and none of it says "that is a product id".

   So the mistake is caught here, by shape, before the request is made,
   and named in a sentence.

   WHY THIS CHECKS THE PREFIX AND NOT PADDLE'S EXACT PATTERN

   Paddle's own pattern is ^pri_[a-z\d]{26}$. Enforcing the 26 would
   turn any future change at Paddle's end — a longer id, a dash, a
   different alphabet — into every payment on this site failing, for a
   value that was perfectly good. Refusing a real price id is a worse
   failure than passing on a doubtful one, which Paddle will reject
   anyway and whose reply is now repeated in full. So this catches the
   mistake people actually make, and leaves the judging to Paddle.
===================================================================== */
const PRICE_ID_SHAPE = /^pri_[a-z\d_-]{6,}$/i;

function priceIdProblem(planId) {
  const key = 'PADDLE_PRICE_' + String(planId || '').toUpperCase().replace(/[^A-Z0-9]/g, '_');
  const value = process.env[key];
  if (!value) return null;                       // missing is a different message
  if (PRICE_ID_SHAPE.test(value.trim())) return null;
  if (/^pro_/.test(value.trim())) {
    return `${key} holds a PRODUCT id (pro_...), and Paddle charges a price, not a product. `
      + `In Paddle go to Catalog -> Products, open the product, scroll to its Prices at the `
      + `bottom, and copy the id beginning pri_ from the price row. Put that in ${key} and redeploy.`;
  }
  return `${key} does not look like a Paddle price id. It should begin pri_ and is found in `
    + `Catalog -> Products, under the product's Prices. Copy it again and redeploy.`;
}

/* =====================================================================
   PADDLE WILL NOT ACCEPT A NULL
   ---------------------------------------------------------------------
   This is the fault behind "Paddle replied 400: Invalid request."

   Paddle's API rejects null for an optional field. It does not want
   the field set to nothing; it wants the field ABSENT. And because the
   refusal is its generic bad_request — "Invalid request.", no field
   named, no reason given — it tells you nothing about which key did it.

   What sent one: a plan bought without choosing an AI employee first.
   agent_id was set to null to mean "no employee", which reads
   perfectly well in our own code and is a malformed request to Paddle.
   Every payment made that way failed, and the only sign of it was a
   sentence saying to try again in a moment.

   So nothing leaves here set to null. A key with no value is left out
   of the request entirely, which is what "no value" means to Paddle.
   This is done once, here, rather than at each call site, because the
   next person to add a field will not know this rule exists.
===================================================================== */
function withoutNulls(value) {
  if (Array.isArray(value)) return value.map(withoutNulls);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === null || v === undefined) continue;
      out[k] = withoutNulls(v);
    }
    return out;
  }
  return value;
}

async function api(pathname, { method = 'GET', body } = {}) {
  const key = process.env.PADDLE_API_KEY;
  if (!key) throw new Error('PADDLE_API_KEY is not set.');

  const res = await fetch(apiBase() + pathname, {
    method,
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      /* Paddle versions its API by date; pinning means a change at
         their end cannot alter the shape of a reply we already parse. */
      'Paddle-Version': process.env.PADDLE_API_VERSION || '1',
    },
    body: body === undefined ? undefined : JSON.stringify(withoutNulls(body)),
    signal: AbortSignal.timeout(20000),
  });

  const text = await res.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { /* not json */ }

  if (!res.ok) {
    /* Paddle's errors carry a sentence worth repeating — "price not
       found", "customer email invalid". Losing it leaves an operator
       with a status code. */
    const detail = parsed?.error?.detail || parsed?.error?.code || text.slice(0, 200);

    /* Paddle's generic bad_request names no field in `detail`, but it
       often lists the offending ones in `errors`. Dropping that left
       "Invalid request." as the entire explanation for a request with
       one bad key in it, which is how a null agent_id went unnoticed.
       The request id is kept too: it is the one thing Paddle's support
       asks for. */
    const fields = Array.isArray(parsed?.error?.errors)
      ? parsed.error.errors
        .map(e => [e.field, e.message].filter(Boolean).join(': '))
        .filter(Boolean)
      : [];
    const err = new Error(`Paddle replied ${res.status}: ${detail}`
      + (fields.length ? ` (${fields.join('; ')})` : '')
      + (parsed?.meta?.request_id ? ` [request ${parsed.meta.request_id}]` : ''));
    err.paddleFields = fields;
    err.status = res.status;
    /* Paddle's machine-readable code, kept so the layers above can turn
       it into an instruction instead of an apology. Thrown away before,
       which is how "no default payment link has been set" reached the
       person who could fix it in thirty seconds as "please try again in
       a moment". */
    err.paddleCode = parsed?.error?.code || null;
    err.paddleDetail = parsed?.error?.detail || null;
    throw err;
  }
  return parsed && parsed.data;
}

/* =====================================================================
   WHAT PADDLE'S REFUSALS ACTUALLY MEAN
   ---------------------------------------------------------------------
   Every one of these is a setting in the Paddle dashboard or in Render,
   and every one of them is fixed in under a minute BY THE PERSON WHO
   PRESSED THE BUTTON — if they are told which. Returning "please try
   again in a moment" for a permanent configuration fault sends them
   away to wait for something that will never change on its own.
===================================================================== */
const PADDLE_FAULTS = {
  transaction_default_checkout_url_not_set:
    'Paddle has no default payment link, so it will not create a payment. '
    + 'In Paddle go to Checkout -> Checkout settings, set the default payment link to '
    + 'https://www.hirealien.com/checkout.html, and press Pay again. This is required in '
    + 'the sandbox as well as live.',
  checkout_url_domain_not_approved:
    'Paddle has not approved this website yet, so it will not send customers to it. '
    + 'In Paddle go to My account -> Settings -> Website approval and add your domain. '
    + 'The sandbox approves it immediately.',
  price_not_found:
    'One of the PADDLE_PRICE_* values in Render names a price that does not exist in this '
    + 'Paddle account. Sandbox prices do not exist in the live account and vice versa — check '
    + 'you copied the price id (pri_...) from the same environment as your API key.',
  forbidden:
    'This Paddle API key is not allowed to create transactions. Make a new key in Paddle under '
    + 'Developer tools -> Authentication with read and write permissions, and put it in Render '
    + 'as PADDLE_API_KEY.',
  authentication_malformed:
    'PADDLE_API_KEY does not look like a Paddle key. Copy it again from Paddle under '
    + 'Developer tools -> Authentication — it is the long value beginning pdl_, not the client token.',
  invalid_token:
    'PADDLE_API_KEY was refused by Paddle. A sandbox key only works against the sandbox: check '
    + 'PADDLE_ENVIRONMENT in Render says sandbox when the key is a sandbox key, and production '
    + 'when it is a live one.',
  bad_request:
    'Paddle refused the request itself rather than any setting. The usual cause is a price id '
    + 'from the wrong environment — a sandbox pri_... used against the live account, or the '
    + 'reverse. Check PADDLE_ENVIRONMENT in Render matches the account your PADDLE_PRICE_* ids '
    + 'came from.',
};

/** A sentence an operator can act on, or null if this is not a known fault. */
function explainFault(err) {
  if (!err) return null;
  const code = err.paddleCode || err.code || null;
  if (code && PADDLE_FAULTS[code]) return PADDLE_FAULTS[code];
  /* Paddle does not always send a code with a 403. */
  if (err.status === 403) return PADDLE_FAULTS.forbidden;
  if (err.status === 401) return PADDLE_FAULTS.invalid_token;
  return null;
}

/* =====================================================================
   A CHECKOUT FOR ONE AI EMPLOYEE'S PLAN

   custom_data is the only thing that survives the trip out to Paddle
   and back on every webhook, so the employee being paid for travels in
   it. Without that the money lands on the account, which is the pooled
   pot this product spent two rounds removing.
===================================================================== */
async function createPlanCheckout({ user, planId, agentId, redirectUrl }) {
  const priceId = priceIdFor(planId);
  if (!priceId) {
    const err = new Error(missingPriceMessage(planId));
    err.code = 'no_paddle_price';
    throw err;
  }
  /* Caught before the call, because Paddle's own answer to this does
     not mention products at all. */
  const wrongShape = priceIdProblem(planId);
  if (wrongShape) {
    const err = new Error(wrongShape);
    err.code = 'bad_paddle_price';
    throw err;
  }

  const txn = await api('/transactions', {
    method: 'POST',
    body: {
      items: [{ price_id: priceId, quantity: 1 }],
      custom_data: {
        user_id: user.id,
        agent_id: agentId || null,
        plan_id: planId,
      },
      /* Paddle appends ?_ptxn=<id> to this, which is what opens the
         checkout when they land. */
      checkout: redirectUrl ? { url: redirectUrl } : undefined,
    },
  });

  /* THE PAYMENT LINK, BUILT HERE IF PADDLE DID NOT SEND ONE.

     checkout.url is documented as nullable, and a transaction that
     comes back without one leaves the customer with a Pay button that
     reaches the end of its work and has nowhere to send them — the
     exact shape of "nothing happens".

     The link is not a secret or a signed thing: Paddle's own docs
     describe it as the payment page plus ?_ptxn= and the transaction
     id. So when Paddle omits it and we know the page we asked for, we
     can compose the identical link rather than give up. */
  let checkoutUrl = (txn.checkout && txn.checkout.url) || null;
  if (!checkoutUrl && redirectUrl && txn.id) {
    checkoutUrl = redirectUrl
      + (redirectUrl.includes('?') ? '&' : '?')
      + '_ptxn=' + encodeURIComponent(txn.id);
  }

  return {
    checkoutUrl,
    orderId: txn.id,
    tracker: txn.id,
  };
}

/* Top-up of AI credit: the same call, a one-off price rather than a
   subscription one. */
async function createCreditCheckout({ user, priceId, redirectUrl, amountDollars }) {
  const price = priceId || process.env.PADDLE_PRICE_AI_CREDIT || null;
  if (!price) {
    const err = new Error('Topping up AI credit is not set up in Paddle yet. Create a price '
      + 'for it and set PADDLE_PRICE_AI_CREDIT to that price id (pri_...).');
    err.code = 'no_paddle_price';
    throw err;
  }
  const txn = await api('/transactions', {
    method: 'POST',
    body: {
      items: [{ price_id: price, quantity: 1 }],
      custom_data: { user_id: user.id, kind: 'ai_credit', amount_dollars: amountDollars || null },
      checkout: redirectUrl ? { url: redirectUrl } : undefined,
    },
  });
  return { checkoutUrl: (txn.checkout && txn.checkout.url) || null, orderId: txn.id, tracker: txn.id };
}

/* What Paddle itself says about a transaction — the authority for the
   return journey, because the browser only says WHICH one to ask
   about. */
async function fetchTransaction(transactionId) {
  if (!/^txn_[A-Za-z0-9]+$/.test(String(transactionId || ''))) {
    throw new Error('That is not a Paddle transaction id.');
  }
  return api(`/transactions/${transactionId}`);
}

/* Paddle's word for "the money arrived". `billed` and `paid` are on
   the way; only `completed` means done. */
function transactionIsPaid(txn) {
  return !!txn && txn.status === 'completed';
}

async function cancelSubscription(subscriptionId, { immediately = false } = {}) {
  return api(`/subscriptions/${subscriptionId}/cancel`, {
    method: 'POST',
    body: { effective_from: immediately ? 'immediately' : 'next_billing_period' },
  });
}

/* Only the CLIENT token is ever sent to a browser. It is designed to be
   public — it identifies the seller and can open a checkout, nothing
   more. The API key and webhook secret stay here. */
function browserConfig() {
  return {
    configured: isConfigured(),
    clientToken: process.env.PADDLE_CLIENT_TOKEN || null,
    environment: process.env.PADDLE_ENVIRONMENT || 'production',
  };
}

function parseSignatureHeader(header) {
  if (!header || typeof header !== 'string') return null;
  let ts = null, h1 = null;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key === 'ts') ts = value;
    else if (key === 'h1') h1 = value;
  }
  if (!ts || !h1) return null;
  if (!/^\d+$/.test(ts) || !/^[0-9a-f]{64}$/i.test(h1)) return null;
  return { ts, h1 };
}

/* Returns { ok } or { ok: false, reason } — never throws, because a
   malformed header from an attacker must not take the endpoint down. */
function verifySignature(rawBody, signatureHeader, secret) {
  if (!secret) return { ok: false, reason: 'no secret configured' };

  const parsed = parseSignatureHeader(signatureHeader);
  if (!parsed) return { ok: false, reason: 'malformed signature header' };

  /* The timestamp is part of the signed material, so an attacker cannot
     forge a fresh one — which is exactly what makes this check work as
     replay protection rather than decoration. */
  const age = Math.floor(Date.now() / 1000) - Number(parsed.ts);
  if (Math.abs(age) > REPLAY_TOLERANCE_SECONDS) {
    return { ok: false, reason: `timestamp is ${age}s old — refusing a possible replay` };
  }

  // The raw bytes exactly as they arrived. Re-stringifying breaks this.
  const body = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody);
  const expected = crypto.createHmac('sha256', secret)
    .update(`${parsed.ts}:${body}`)
    .digest('hex');

  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(parsed.h1.toLowerCase(), 'utf8');
  if (a.length !== b.length) return { ok: false, reason: 'signature length mismatch' };
  if (!crypto.timingSafeEqual(a, b)) return { ok: false, reason: 'signature does not match' };

  return { ok: true };
}

/* Which events mean "this account is paid up" and which mean "the money
   has stopped".

   subscription.past_due is deliberately NOT a revocation. Paddle retries
   a failed payment up to sixty times over three days; cutting a business
   off because a card needed re-authorising on a Tuesday would be a
   worse failure than waiting. Access ends only when the subscription is
   genuinely gone. */
const GRANTS = new Set([
  'transaction.completed',
  'subscription.created',
  'subscription.activated',
  'subscription.resumed',
]);

const REVOKES = new Set([
  'subscription.canceled',
  'subscription.cancelled',   // both spellings, so a change cannot break billing
  'subscription.paused',
  'transaction.refunded',
]);

const WARNS = new Set(['subscription.past_due', 'transaction.payment_failed']);

function classify(eventType) {
  if (GRANTS.has(eventType)) return 'grant';
  if (REVOKES.has(eventType)) return 'revoke';
  if (WARNS.has(eventType)) return 'warn';
  return 'ignore';
}

/* Our account id is passed to Paddle as custom data when the checkout
   opens, and comes back on every event. Paddle puts it in different
   places depending on the event, so all the known shapes are checked. */
function extractUserId(event) {
  const d = event?.data || {};
  return d.custom_data?.user_id
      || d.custom_data?.userId
      || d.subscription?.custom_data?.user_id
      || d.transaction?.custom_data?.user_id
      || null;
}

function extractEventId(event) {
  return event?.event_id || event?.data?.id || null;
}

/* The employee and the plan ride in custom_data, same as the account
   does, and Paddle puts custom_data in different places depending on
   the event — so all the known shapes are checked, exactly as
   extractUserId already does. */
function customData(event) {
  const d = event?.data || {};
  return d.custom_data || d.subscription?.custom_data || d.transaction?.custom_data || {};
}

function extractAgentId(event) {
  const c = customData(event);
  return c.agent_id || c.agentId || null;
}

function extractPlanId(event) {
  const c = customData(event);
  return c.plan_id || c.planId || null;
}

function isCreditPurchase(event) {
  return customData(event).kind === 'ai_credit';
}

function creditAmountDollars(event) {
  const n = Number(customData(event).amount_dollars);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/* The Paddle id of the transaction an event is about, which is what a
   grant is recorded against so a retry cannot pay twice. */
function extractTransactionId(event) {
  const d = event?.data || {};
  if (typeof d.id === 'string' && d.id.startsWith('txn_')) return d.id;
  return d.transaction_id || d.transaction?.id || null;
}

module.exports = {
  isConfigured, canCheckout, canVerifyWebhooks, explainFault, api,
  browserConfig, verifySignature, parseSignatureHeader,
  classify, extractUserId, extractEventId,
  customData, extractAgentId, extractPlanId, extractTransactionId,
  isCreditPurchase, creditAmountDollars,
  apiBase, priceIdFor, missingPriceMessage, priceIdProblem,
  createPlanCheckout, createCreditCheckout, fetchTransaction, transactionIsPaid,
  cancelSubscription,
  GRANTS, REVOKES, WARNS, REPLAY_TOLERANCE_SECONDS,
};
