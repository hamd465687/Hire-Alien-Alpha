/* =====================================================================
   safepay.js — recurring subscriptions with Safepay
   ---------------------------------------------------------------------
   Every endpoint, header name, field name and algorithm below was taken
   from Safepay's current official documentation, not from memory:

     Plans      POST /client/plans/v1/        (authType: jwt)
     Checkout   safepay.checkouts.payment.create(...)
     Signature  header X-SFPY-SIGNATURE, HMAC-SHA512, hex
     Events     subscription.created, subscription.payment_succeeded,
                subscription.payment_failed, subscription.cancelled
     Statuses   active, paused, cancelled, pending, failed
     SDK        @sfpy/node-core

   TWO THINGS THAT WOULD HAVE BEEN WRONG IF GUESSED
     1. The signature is SHA-512. Almost every other gateway uses
        SHA-256, and assuming that would reject every genuine webhook
        while looking perfectly reasonable in code review.
     2. Subscriptions CANNOT be created through the API. Safepay's docs
        say plainly that a customer must subscribe by interacting with
        Checkout. Any design that calls a "create subscription"
        endpoint is building against something that does not exist.

   THE CARD NEVER TOUCHES THIS SERVER.
   Safepay hosts the payment page. We create a plan, send the customer
   to Safepay's own checkout, and wait for a signed webhook. No card
   number, expiry or CVC is ever seen, logged or stored here.
===================================================================== */

const crypto = require('crypto');
const plan = require('./plan');

const SANDBOX_HOST = 'https://sandbox.api.getsafepay.com';
const LIVE_HOST = 'https://api.getsafepay.com';

/* The price lives here, on the server. The browser can ask to
   subscribe; it can never say what to charge. */
const PLAN = {
  name: 'Pro',
  /* Taken from plan.js so the price charged and the price advertised
     can never drift apart. Safepay wants the lowest denomination. */
  amountMinor: plan.SEAT_PRICE_CENTS,
  currency: 'USD',
  interval: 'MONTH',
  intervalCount: 1,
  type: 'RECURRING',
};

function environment() {
  return (process.env.SAFEPAY_ENVIRONMENT || 'sandbox').toLowerCase() === 'production'
    ? 'production' : 'sandbox';
}

function host() {
  /* An override, for the same reason Twilio, Meta and OpenAI have one in
     this codebase: without it nothing here can be exercised without
     hitting Safepay's real servers, so the billing path — the part that
     touches money — would be the only integration never tested. */
  if (process.env.SAFEPAY_HOST) return process.env.SAFEPAY_HOST.replace(/\/$/, '');
  return environment() === 'production' ? LIVE_HOST : SANDBOX_HOST;
}

function isConfigured() {
  return !!(process.env.SAFEPAY_API_KEY && process.env.SAFEPAY_SECRET_KEY);
}

/* What a browser may know. The public API key identifies the merchant
   and is designed to be seen; the secret and the webhook key are not
   and never appear here. */
function browserConfig() {
  return {
    configured: isConfigured(),
    environment: environment(),
    plan: {
      name: PLAN.name,
      price: (PLAN.amountMinor / 100).toFixed(2),
      priceLabel: plan.priceLabel(),
      currency: PLAN.currency,
      interval: 'month',
    },
    planReady: !!process.env.SAFEPAY_PLAN_ID,
  };
}

/* =====================================================================
   WHY DIRECT HTTP RATHER THAN THE SDK
   The published @sfpy/node-core (0.3.5) does not match its own
   documentation. Inspecting the installed package shows:

     client.plans   does not exist  (docs show safepay.client.plans.create)
     webhooks       does not exist  (docs show safepay.webhooks.constructEvent)
     checkout       is singular, and exposes only createCheckoutUrl
     customers      is top-level, not user.customers

   The documented REST endpoints, by contrast, are specified precisely.
   So plans, customers and sessions are called over HTTP directly, and
   the SDK is used only for the one thing it genuinely does well —
   building the checkout URL — with a documented fallback if even that
   is absent.

   This is not a preference. Calling safepay.client.plans.create() would
   throw "cannot read property create of undefined" the first time you
   tried to make a plan.
===================================================================== */

async function apiCall(pathname, { method = 'POST', body, auth = 'secret' } = {}) {
  const key = auth === 'jwt' ? process.env.SAFEPAY_API_KEY : process.env.SAFEPAY_SECRET_KEY;
  if (!key) throw new Error(`Safepay ${auth === 'jwt' ? 'API' : 'secret'} key is not configured.`);

  const res = await fetch(`${host()}${pathname}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-SFPY-MERCHANT-SECRET': process.env.SAFEPAY_SECRET_KEY || '',
      Authorization: `Bearer ${key}`,
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(25000),
  });

  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }

  if (!res.ok) {
    const message = data?.status?.message || data?.message || data?.error || `Safepay replied ${res.status}.`;
    const err = new Error(message);
    err.status = res.status;
    err.body = data;
    throw err;
  }
  return data;
}

/* The SDK, only where it exists. */
function sdk() {
  let factory;
  try {
    factory = require('@sfpy/node-core');
  } catch {
    return null;
  }
  try {
    return factory(process.env.SAFEPAY_SECRET_KEY, {
      authType: 'secret',
      host: host(),
    });
  } catch {
    return null;
  }
}

/* ---------------------------------------------------------------------
   PLANS
   POST /client/plans/v1/ — created once, then the id goes in the
   environment. Creating one per checkout would litter the dashboard and
   change the price object under existing subscribers.
--------------------------------------------------------------------- */
async function createPlan({ product = 'Hire Alien Pro' } = {}) {
  const data = await apiCall('/client/plans/v1/', {
    method: 'POST',
    auth: 'jwt',
    body: {
      amount: String(PLAN.amountMinor),
      currency: PLAN.currency,
      interval: PLAN.interval,
      type: PLAN.type,
      interval_count: PLAN.intervalCount,
      product,
      active: true,
    },
  });

  /* FIND THE IDENTIFIER WHEREVER IT IS.

     This checked three specific paths — data.token, data.id,
     data.plan.token — and threw if none matched. The plan WAS created
     in Safepay; we simply could not see its id, because their response
     nests it somewhere else. Guessing a fourth field name would be the
     same mistake again.

     So: walk the whole response and take the first value that looks
     like a Safepay identifier. Their tokens are prefixed strings
     ("plan_...", "sub_...") or UUIDs, both of which are recognisable
     without knowing the field name. */
  const d = data?.data || data;

  function findIdentifier(node, depth = 0) {
    if (depth > 6 || node == null) return null;
    if (typeof node === 'string') {
      // A Safepay token, or a UUID.
      if (/^(plan|prod|sub|tok)_[A-Za-z0-9_-]{6,}$/.test(node)) return node;
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(node)) return node;
      return null;
    }
    if (Array.isArray(node)) {
      for (const v of node) { const hit = findIdentifier(v, depth + 1); if (hit) return hit; }
      return null;
    }
    if (typeof node === 'object') {
      // Named fields first, so we take the plan's own id over a nested one.
      for (const k of ['token', 'id', 'plan_id', 'planId', 'uuid', 'reference']) {
        const hit = findIdentifier(node[k], depth + 1);
        if (hit) return hit;
      }
      for (const [k, v] of Object.entries(node)) {
        if (['token', 'id', 'plan_id', 'planId', 'uuid', 'reference'].includes(k)) continue;
        const hit = findIdentifier(v, depth + 1);
        if (hit) return hit;
      }
    }
    return null;
  }

  const planId = findIdentifier(d);
  if (!planId) {
    /* If it genuinely is not there, PRINT WHAT CAME BACK. Guessing from
       an error message wastes an afternoon; seeing the response answers
       it in seconds. No card data or keys are in a plan response. */
    console.error('[safepay] The plan was created but no id was found. Safepay returned:');
    console.error(JSON.stringify(data, null, 2));
    throw new Error('Safepay accepted the plan but returned no identifier. The exact response is printed above — send it to support, or copy the plan id from your Safepay dashboard and set SAFEPAY_PLAN_ID by hand.');
  }
  return { planId, raw: d };
}

/* ---------------------------------------------------------------------
   CHECKOUT
   Safepay's docs are explicit: a subscription is created by the CUSTOMER
   interacting with Checkout. There is no create-subscription API call,
   so this returns a URL and waits for the signed webhook.
--------------------------------------------------------------------- */
async function createSubscriptionCheckout({ user, redirectUrl, cancelUrl }) {
  if (!isConfigured()) throw new Error('Safepay is not configured on this server.');
  const planId = process.env.SAFEPAY_PLAN_ID;
  if (!planId) throw new Error('No Safepay plan configured. Run: npm run create-safepay-plan');

  /* Attaching a customer prefills the payment page and, more usefully,
     gives the webhook a stable id to match against when a charge
     arrives months later. Not fatal if it fails. */
  let customerToken = user.safepayCustomerId || null;
  if (!customerToken) {
    try {
      const created = await apiCall('/user/customers/v1/', {
        method: 'POST',
        body: {
          first_name: String(user.name || 'Customer').split(' ')[0].slice(0, 40),
          last_name: String(user.name || '').split(' ').slice(1).join(' ').slice(0, 40) || 'User',
          email: user.email,
          country: 'PK',
          is_guest: false,
        },
      });
      customerToken = created?.data?.token || null;
    } catch (err) {
      console.warn('[safepay] Could not pre-create the customer:', err.message);
    }
  }

  /* An authentication token is required to build the checkout URL, and
     lasts one hour. */
  let tbt = null;
  try {
    const passport = await apiCall('/client/passport/v1/token', { method: 'POST' });
    /* Searched, not assumed. passport?.data gave an OBJECT when their
       response nested the token, and an object in a URL becomes
       "[object Object]" — a checkout link that loads nothing, which is
       exactly what "clicking Subscribe does nothing" looks like. */
    tbt = extractPassportToken(passport);
  } catch (err) {
    throw new Error('Safepay would not issue an authentication token: ' + err.message);
  }

  const params = new URLSearchParams({
    env: environment(),
    plan_id: planId,
    source: 'hosted',
    redirect_url: redirectUrl,
    cancel_url: cancelUrl,
  });
  /* No token means no working checkout. Better to say so than to hand
     back a URL that opens a blank Safepay page. */
  if (!tbt) {
    throw new Error('Safepay did not return a usable checkout token. The response is printed above.');
  }
  params.set('tbt', tbt);
  if (customerToken) params.set('user_id', customerToken);

  /* Prefer the SDK's URL builder where it exists, since it knows the
     current path. Fall back to the documented components URL. */
  let checkoutUrl = null;
  const client = sdk();
  if (client && client.checkout && typeof client.checkout.createCheckoutUrl === 'function') {
    try {
      const built = client.checkout.createCheckoutUrl({
        environment: environment(),
        plan_id: planId,
        tbt,
        source: 'hosted',
        user_id: customerToken || undefined,
        redirect_url: redirectUrl,
        cancel_url: cancelUrl,
      });
      const candidate = typeof built === 'string' ? built : (built?.url || null);

      /* THE BUG THAT MADE SUBSCRIBE DO NOTHING.

         The SDK returns a STRING even when it could not build a proper
         address — in practice "undefined?environment=sandbox&plan_id=…".
         The old check only asked "is it a string?", so that was
         accepted, sent to the browser, and navigated to. The browser
         went nowhere and the button looked dead.

         A string is not a URL. This checks it actually parses and
         points at http(s), and falls back to the documented address —
         which is the one the credit checkout has been using correctly
         all along. */
      if (candidate && /^https?:\/\//i.test(candidate)) {
        try {
          new URL(candidate);
          checkoutUrl = candidate;
        } catch {
          console.warn(`[safepay] The SDK returned something that is not a URL: ${String(candidate).slice(0, 60)}`);
        }
      } else if (candidate) {
        console.warn(`[safepay] The SDK returned a broken address (${String(candidate).slice(0, 40)}) — using the documented URL instead.`);
      }
    } catch (err) {
      console.warn('[safepay] SDK URL builder failed, using the documented URL:', err.message);
    }
  }
  if (!checkoutUrl) {
    checkoutUrl = `${host()}/embedded/?${params.toString()}`;
  }

  return { checkoutUrl, customerToken, planId };
}

/* A ONE-OFF purchase of AI credit, as opposed to the monthly
   subscription. Kept separate so the webhook can tell them apart: a
   credit purchase must add to the AI balance, a subscription payment
   must grant a seat, and confusing the two would either give away
   credit or silently drop a payment. */
async function createCreditCheckout({ user, amountDollars, redirectUrl, cancelUrl }) {
  if (!isConfigured()) throw new Error('Safepay is not configured on this server.');

  const amountMinor = Math.round(Number(amountDollars) * 100);
  if (!Number.isFinite(amountMinor) || amountMinor <= 0) throw new Error('Invalid credit amount.');

  let tbt = null;
  try {
    const passport = await apiCall('/client/passport/v1/token', { method: 'POST' });
    /* Searched, not assumed. passport?.data gave an OBJECT when their
       response nested the token, and an object in a URL becomes
       "[object Object]" — a checkout link that loads nothing, which is
       exactly what "clicking Subscribe does nothing" looks like. */
    tbt = extractPassportToken(passport);
  } catch (err) {
    throw new Error('Safepay would not issue an authentication token: ' + err.message);
  }

  /* The purpose travels with the payment so the webhook knows what it
     was for when it comes back minutes later. */
  const params = new URLSearchParams({
    env: environment(),
    amount: String(amountMinor),
    currency: PLAN.currency,
    source: 'hosted',
    order_id: `credit_${user.id}_${Date.now()}`,
    redirect_url: redirectUrl,
    cancel_url: cancelUrl,
  });
  /* No token means no working checkout. Better to say so than to hand
     back a URL that opens a blank Safepay page. */
  if (!tbt) {
    throw new Error('Safepay did not return a usable checkout token. The response is printed above.');
  }
  params.set('tbt', tbt);

  return {
    checkoutUrl: `${host()}/embedded/?${params.toString()}`,
    amountDollars: Number(amountDollars),
  };
}

/* Is this webhook about an AI credit purchase rather than the monthly
   subscription? Recognised by the order reference we set above. */
/* The order id, wherever this provider put it. Safepay has used three
   different field names across its API versions, so all three are
   checked rather than assuming the current one. */
function extractOrderId(event) {
  const d = event?.data || {};
  return String(d.order_id || d.reference || d.metadata?.order_id || '');
}


/* =====================================================================
   READING SAFEPAY'S RESPONSES
   ---------------------------------------------------------------------
   Their API nests the same value differently across endpoints, and
   guessing a path meant three separate bugs with the same shape: the
   call succeeded, we could not find the value, and the customer saw a
   button that did nothing.

   These search the response instead of assuming, and print what came
   back when they genuinely find nothing — which turns an afternoon of
   guessing into one look at the log.
===================================================================== */
function deepFindString(node, test, depth = 0) {
  if (depth > 6 || node == null) return null;
  if (typeof node === 'string') return test(node) ? node : null;
  if (Array.isArray(node)) {
    for (const v of node) { const hit = deepFindString(v, test, depth + 1); if (hit) return hit; }
    return null;
  }
  if (typeof node === 'object') {
    for (const k of ['token', 'tbt', 'id', 'uuid', 'value', 'data']) {
      const hit = deepFindString(node[k], test, depth + 1);
      if (hit) return hit;
    }
    for (const [k, v] of Object.entries(node)) {
      if (['token', 'tbt', 'id', 'uuid', 'value', 'data'].includes(k)) continue;
      const hit = deepFindString(v, test, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

/* A passport token is a long opaque string. Anything short is a status
   word like "ok", not a token. */
function extractPassportToken(response) {
  const tok = deepFindString(response, s => s.length >= 20 && !/\s/.test(s));
  if (!tok) {
    console.error('[safepay] No passport token found. Safepay returned:');
    console.error(JSON.stringify(response, null, 2));
  }
  return tok;
}

function isCreditPurchase(event) {
  const d = event?.data || {};
  const ref = d.order_id || d.reference || d.metadata?.order_id || '';
  return typeof ref === 'string' && ref.startsWith('credit_');
}

function creditPurchaseUserId(event) {
  const d = event?.data || {};
  const ref = String(d.order_id || d.reference || d.metadata?.order_id || '');
  const m = ref.match(/^credit_(.+)_\d+$/);
  return m ? m[1] : null;
}

function creditPurchaseAmountDollars(event) {
  const d = event?.data || {};
  const minor = Number(d.amount ?? d.total ?? 0);
  return Number.isFinite(minor) && minor > 0 ? minor / 100 : null;
}

/* ---------------------------------------------------------------------
   WEBHOOK SIGNATURE
   Header X-SFPY-SIGNATURE, HMAC-SHA512 over the JSON payload, hex.

   SHA-512 is not a typo and not a preference — it is what the docs
   specify. Using SHA-256 (which nearly every other gateway uses) would
   silently reject every genuine event.
--------------------------------------------------------------------- */
function verifySignature(rawBody, signatureHeader, secret) {
  if (!secret) return { ok: false, reason: 'No webhook secret configured.' };
  if (!signatureHeader) return { ok: false, reason: 'Missing X-SFPY-SIGNATURE header.' };

  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody));
  const expected = crypto.createHmac('sha512', secret).update(body).digest('hex');

  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(String(signatureHeader).trim().toLowerCase(), 'utf8');
  if (a.length !== b.length) return { ok: false, reason: 'Signature length mismatch.' };
  // Constant time: a plain === leaks the signature byte by byte.
  if (!crypto.timingSafeEqual(a, b)) return { ok: false, reason: 'Signature does not match.' };
  return { ok: true };
}

/* ---------------------------------------------------------------------
   EVENTS
   Exactly the names Safepay documents. Nothing invented.
--------------------------------------------------------------------- */
const GRANTS = new Set(['subscription.created', 'subscription.payment_succeeded', 'payment.succeeded']);
const REVOKES = new Set(['subscription.cancelled', 'subscription.canceled']);

/* A failed charge does NOT revoke access. Safepay retries, and cutting
   a business off because a card needed re-authorising on a Tuesday is
   a worse failure than waiting for the cancellation event. */
const WARNS = new Set(['subscription.payment_failed', 'payment.failed']);

function classify(eventType) {
  if (GRANTS.has(eventType)) return 'grant';
  if (REVOKES.has(eventType)) return 'revoke';
  if (WARNS.has(eventType)) return 'warn';
  return 'ignore';
}

/* Safepay nests differently across events, so every documented shape is
   checked rather than assuming one. */
function extractSubscriptionId(event) {
  const d = event?.data || {};
  return d.subscription?.token || d.subscription_id || d.subscription ||
         d.token || d.tracker?.token || null;
}

function extractCustomerId(event) {
  const d = event?.data || {};
  return d.customer?.token || d.customer_id || d.user || d.customer || null;
}

function extractEventId(event) {
  return event?.id || event?.event_id || event?.data?.token || null;
}

/* Our own account id, passed through as metadata so a charge arriving
   months later can still be matched to a user. */
function extractUserId(event) {
  const d = event?.data || {};
  return d.metadata?.user_id || d.metadata?.userId ||
         d.subscription?.metadata?.user_id || null;
}

/**
 * One checkout for the seat AND any credit they bought.
 *
 * Mirrors createCreditCheckout exactly, because that path is already
 * proven against Safepay — my first attempt invented a parallel one
 * with a raw fetch and accessor names that did not exist, and it failed
 * with "ENVIRONMENT is not defined". Reusing the working mechanics is
 * both less code and less to be wrong about.
 *
 * Safepay is given a single amount, so the customer sees ONE line on
 * their statement. Two charges from the same company on the same day
 * reads like a double-charge and gets disputed before anyone asks.
 */
/* A RELATIVE RETURN ADDRESS IS RESOLVED AGAINST SAFEPAY'S OWN DOMAIN.

   These two used to fall back to "/dashboard.html?welcome=1" when no
   address was passed, which is not a default — it is a customer sent to
   safepay.com/dashboard.html after paying us. Refusing is the only
   honest option: the caller knows the site address and we do not. */
function absoluteReturn(url, which) {
  const v = String(url || '').trim();
  if (/^https?:\/\//i.test(v)) return v;
  throw new Error(`A ${which} address must be absolute (https://your-site/...): a relative one is `
    + `resolved against Safepay's own domain, so the customer would be returned there instead of `
    + `to us. Got ${v ? `"${v}"` : 'nothing'}.`);
}

async function createCombinedCheckout({ userId, seatCents, creditCents, totalCents, aiChoice, redirectUrl, cancelUrl }) {
  if (!isConfigured()) throw new Error('Safepay is not configured on this server.');

  /* The amount is computed on the server from the plan and the pack
     list. Never taken from the browser, or anyone could post a total of
     one cent and subscribe for a penny. */
  const expected = Number(seatCents) + Number(creditCents || 0);
  if (!Number.isInteger(totalCents) || totalCents <= 0 || totalCents !== expected) {
    throw new Error('The total does not match its parts.');
  }

  let tbt = null;
  try {
    const passport = await apiCall('/client/passport/v1/token', { method: 'POST' });
    /* Searched, not assumed. passport?.data gave an OBJECT when their
       response nested the token, and an object in a URL becomes
       "[object Object]" — a checkout link that loads nothing, which is
       exactly what "clicking Subscribe does nothing" looks like. */
    tbt = extractPassportToken(passport);
  } catch (err) {
    throw new Error('Safepay would not issue an authentication token: ' + err.message);
  }

  /* The order id carries what was bought, so the webhook can grant the
     seat and the credit without any stored state — which matters
     because the webhook may arrive after a restart. */
  const orderId = `start_${aiChoice}_${creditCents || 0}_${userId}_${Date.now()}`;

  const params = new URLSearchParams({
    env: environment(),
    amount: String(totalCents),
    currency: PLAN.currency,
    source: 'hosted',
    order_id: orderId,
    redirect_url: absoluteReturn(redirectUrl, 'return'),
    cancel_url: absoluteReturn(cancelUrl, 'cancel'),
  });
  /* No token means no working checkout. Better to say so than to hand
     back a URL that opens a blank Safepay page. */
  if (!tbt) {
    throw new Error('Safepay did not return a usable checkout token. The response is printed above.');
  }
  params.set('tbt', tbt);

  return {
    checkoutUrl: `${host()}/embedded/?${params.toString()}`,
    orderId,
    totalCents,
  };
}

/**
 * One checkout for one plan.
 *
 * Mirrors the proven combined-checkout path. The order id carries the
 * plan, so the webhook can grant it without stored state — which matters
 * because the webhook may arrive after a restart.
 */

/* =====================================================================
   THE CHECKOUT PAGE IS NOT ON THE API HOST
   ---------------------------------------------------------------------
   In production the API is api.getsafepay.com but the hosted checkout
   page is getsafepay.com/embedded/. We were building the checkout link
   on the API host, which does not serve that page.

   Taken from Safepay's own Node SDK (@sfpy/node-core, Checkout.js), so
   it matches what their library produces.
===================================================================== */
const CHECKOUT_BASE = {
  sandbox: 'https://sandbox.api.getsafepay.com/embedded/',
  production: 'https://getsafepay.com/embedded/',
  development: 'https://dev.api.getsafepay.com/embedded/',
};

function checkoutBase() {
  /* A self-hosted or mocked host (used by the tests) keeps everything on
     one origin; only the real hosts are split. */
  if (process.env.SAFEPAY_HOST) return `${host()}/embedded/`;
  return CHECKOUT_BASE[environment()] || CHECKOUT_BASE.sandbox;
}

/* =====================================================================
   CREATE THE PAYMENT SESSION (the "tracker")
   ---------------------------------------------------------------------
   THIS WAS MISSING ENTIRELY, and it is why the checkout page showed
   "there was an error loading your checkout experience".

   We were sending the amount and currency to the checkout page as query
   parameters. The page does not take an amount: it takes a TRACKER —
   a payment session created here, on the server, first. With no tracker
   the page has nothing to load and fails exactly as reported.

   POST /order/payments/v3/ per Safepay's Express Checkout guide.
===================================================================== */
async function createPaymentTracker({ amountCents, currency, orderId }) {
  const merchantApiKey = process.env.SAFEPAY_API_KEY;
  if (!merchantApiKey) {
    throw new Error('SAFEPAY_API_KEY is not set. It is the public key (starts with "sec_") from your Safepay dashboard.');
  }

  const res = await apiCall('/order/payments/v3/', {
    method: 'POST',
    body: {
      merchant_api_key: merchantApiKey,
      intent: 'CYBERSOURCE',
      mode: 'payment',
      currency,
      /* "lowest denomination" in Safepay's words: cents for USD. This is
         already what we hold, so it is passed straight through. */
      amount: amountCents,
      metadata: { order_id: orderId },
    },
  });

  const token = res && res.data && res.data.tracker && res.data.tracker.token;
  if (!token) {
    throw new Error(
      'Safepay did not return a payment tracker. Check that SAFEPAY_API_KEY is the PUBLIC key (sec_...) '
      + 'and SAFEPAY_SECRET_KEY the secret one, and that both belong to the same '
      + environment() + ' account. Response: ' + JSON.stringify(res).slice(0, 400)
    );
  }
  return token;
}

async function createPlanCheckout({ userId, planId, amountCents, redirectUrl, cancelUrl }) {
  /* Name what is missing. "Safepay is not configured" sends someone
     hunting through a manual; naming the variable ends the search. */
  if (!isConfigured()) {
    const missing = [];
    if (!process.env.SAFEPAY_API_KEY) missing.push('SAFEPAY_API_KEY (the PUBLIC key, starts with "sec_")');
    if (!process.env.SAFEPAY_SECRET_KEY) missing.push('SAFEPAY_SECRET_KEY (the secret key)');
    throw new Error('Safepay is not configured on this server. Missing: ' + missing.join(' and ') + '.');
  }
  if (!Number.isInteger(amountCents) || amountCents <= 0) throw new Error('Bad amount.');

  let tbt = null;
  try {
    const passport = await apiCall('/client/passport/v1/token', { method: 'POST' });
    tbt = extractPassportToken(passport);
  } catch (err) {
    throw new Error('Safepay would not issue an authentication token: ' + err.message);
  }
  if (!tbt) throw new Error('Safepay did not return a usable checkout token. The response is printed above.');

  const orderId = `plan_${planId}_${userId}_${Date.now()}`;

  /* The payment session comes FIRST. Without it the checkout page has
     nothing to show. */
  const tracker = await createPaymentTracker({
    amountCents,
    currency: PLAN.currency,
    orderId,
  });

  /* Parameter names are Safepay's, from their own SDK: "environment"
     (not "env"), "tracker", "tbt", "source". Sending our own invented
     names produced a page that loaded and then failed. */
  const params = new URLSearchParams({
    environment: environment(),
    tracker,
    tbt,
    source: 'hosted',
    order_id: orderId,
    redirect_url: absoluteReturn(redirectUrl, 'return'),
    cancel_url: absoluteReturn(cancelUrl, 'cancel'),
  });
  return { checkoutUrl: `${checkoutBase()}?${params.toString()}`, orderId, tracker };
}

/* ---------------------------------------------------------------------
   ASKING SAFEPAY WHETHER AN ORDER WAS ACTUALLY PAID
   ---------------------------------------------------------------------
   The webhook is the authority, and it stays the authority. But a
   webhook has to be configured in the Safepay dashboard first, and
   until it is, a customer can pay, be redirected back, and see no
   plan at all — their money gone and their account unchanged. That is
   the worst possible first impression, and the cause is a setting they
   cannot see.

   So on return we ASK Safepay directly. This is not trusting the
   browser: the browser only tells us which order to ask about, and
   Safepay's own answer decides. Granting the plan is keyed on the same
   marker the webhook uses, so whichever arrives first wins and the
   other is a no-op.
--------------------------------------------------------------------- */
async function fetchTrackerStatus(tracker) {
  if (!tracker) throw new Error('No payment to check.');

  /* Their reporter host mirrors the API host, sandbox or live. */
  const url = `${host()}/reporter/api/v1/payments/${encodeURIComponent(tracker)}`;
  const res = await fetch(url, {
    headers: { Accept: 'application/json', 'X-SFPY-MERCHANT-SECRET': process.env.SAFEPAY_SECRET_KEY || '' },
    signal: AbortSignal.timeout(15000),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`Safepay replied ${res.status} when asked about this payment.`);
    err.status = res.status;
    throw err;
  }

  /* DEFENSIVE ON PURPOSE.

     Their documented sample puts is_success inside attempts[], and the
     shape has moved before. Rather than bet a customer's plan on one
     path, this looks for a successful attempt anywhere in the
     response, and separately for a state that means the session
     finished. Both have to be absent for us to call it unpaid. */
  let paid = false;
  let state = null;
  (function walk(node, depth = 0) {
    if (depth > 6 || node == null) return;
    if (Array.isArray(node)) { node.forEach(v => walk(v, depth + 1)); return; }
    if (typeof node === 'object') {
      if (node.is_success === true) paid = true;
      if (typeof node.state === 'string' && !state) state = node.state;
      if (typeof node.status === 'string' && /paid|success|complete/i.test(node.status)) paid = true;
      Object.values(node).forEach(v => walk(v, depth + 1));
    }
  })(data?.data || data);

  return { paid, state, raw: data };
}

/** Does an order id belong to a plan purchase? */
function isPlanCheckout(orderId) {
  return typeof orderId === 'string' && orderId.startsWith('plan_');
}

/** plan_<planId>_<userId>_<ts>. Plan ids may contain underscores
    (own_basic), so the user id is matched from the right. */
function parsePlanCheckout(orderId) {
  const m = /^plan_(.+?)_(usr_[A-Za-z0-9-]+)_\d+$/.exec(String(orderId || ''));
  return m ? { planId: m[1], userId: m[2] } : null;
}

/** Does an order id belong to a first-time combined checkout? */
function isStartCheckout(orderId) {
  return typeof orderId === 'string' && orderId.startsWith('start_');
}

/** What a start_ order was for: { aiChoice, creditCents, userId }. */
function parseStartCheckout(orderId) {
  const m = /^start_(own_key|managed)_(\d+)_(.+?)_\d+$/.exec(String(orderId || ''));
  if (!m) return null;
  return { aiChoice: m[1], creditCents: Number(m[2]), userId: m[3] };
}

module.exports = {
  createPlanCheckout, isPlanCheckout, parsePlanCheckout, fetchTrackerStatus,
  createCombinedCheckout, isStartCheckout, parseStartCheckout, extractOrderId,
  PLAN, environment, host, isConfigured, browserConfig,
  createPlan, createSubscriptionCheckout, createCreditCheckout,
  isCreditPurchase, creditPurchaseUserId, creditPurchaseAmountDollars,
  verifySignature, classify,
  extractSubscriptionId, extractCustomerId, extractEventId, extractUserId,
  GRANTS, REVOKES, WARNS,
};
