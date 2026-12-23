/* =====================================================================
   routes/billing.js
   One plan, priced in plan.js, per AI employee ("seat"). The business's very
   first agent is free for their first 30 days — no card required.

   Real Stripe Checkout integration, built to match Stripe's own 2026
   guidance rather than the more naive "just trust the redirect"
   pattern: a webhook listener (checkout.session.completed) is the
   authoritative source of truth for whether a seat actually got paid
   for, since a user closing their browser tab before the redirect
   completes would otherwise mean the payment succeeded but nothing
   ever recorded it. The frontend's /confirm-checkout call (fired right
   after Stripe redirects back) is kept too, purely for instant UI
   feedback — but either path can be the one that actually adds the
   seat, and a shared idempotency check means a payment that triggers
   both never adds two seats for one payment.
===================================================================== */

const express = require('express');
const crypto = require('crypto');
const paddle = require('../paddle');
const safepay = require('../safepay');
const db = require('../db');
const plan = require('../plan');
const quote = require('../billing/quote');
const billingProvider = require('../billing/provider');
const pricing = require('../ai/pricing');
const { requireAuth } = require('../middleware');
/* The address a PAYING CUSTOMER is returned to, which is not the same
   question as the address a provider delivers webhooks to — see the long
   note on browserReturnBase. Returning someone to a different origin
   than the one they signed in on hands them a page with no session in
   it, which is the "it signed me out after paying" fault. */
const { browserReturnBase } = require('../public-url');

const router = express.Router();

// Pinned rather than left to "whatever's latest" — an unpinned
// integration can have its behavior silently change if Stripe advances
// their default API version later. Update deliberately, not by accident.
const STRIPE_API_VERSION = '2024-06-20';

function getStripe() {
  if (!process.env.STRIPE_SECRET_KEY) return null;
  const Stripe = require('stripe');
  return new Stripe(process.env.STRIPE_SECRET_KEY, { apiVersion: STRIPE_API_VERSION });
}

router.post('/create-checkout-session', requireAuth, async (req, res) => {
  const stripe = getStripe();
  if (!stripe) {
    return res.status(503).json({
      error: 'Billing is not configured yet.',
      hint: 'Add STRIPE_SECRET_KEY and STRIPE_PRICE_ID to backend/.env to enable real payments.',
    });
  }
  if (!process.env.STRIPE_PRICE_ID) {
    return res.status(503).json({ error: 'STRIPE_PRICE_ID is not set in backend/.env.' });
  }

  try {
    const origin = req.headers.origin || 'http://localhost:5500';
    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      line_items: [{ price: process.env.STRIPE_PRICE_ID, quantity: 1 }],
      success_url: `${origin}/dashboard.html?upgraded=1&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/dashboard.html`,
      client_reference_id: req.userId,
      // Mirrored into metadata too (Stripe's current guidance): some
      // webhook payloads carry metadata more consistently across
      // related objects (e.g. the subscription created from this
      // session) than client_reference_id alone does.
      metadata: { userId: req.userId },
    });
    res.json({ url: session.url });
  } catch (err) {
    console.error('[billing] Stripe error:', err.message);
    res.status(500).json({ error: 'Could not start checkout.', detail: err.message });
  }
});

/* Adds the paid seat exactly once per Checkout Session, no matter which
   path (webhook or frontend confirm) gets there first. */
async function fulfillCheckoutSession(sessionId, userId) {
  if (db.hasProcessedCheckoutSession(sessionId)) {
    return { alreadyProcessed: true, billing: db.getBillingStatus(db.findUserById(userId)) };
  }
  const user = await db.addPaidSeat(userId, 1);
  await db.markCheckoutSessionProcessed(sessionId);
  return { alreadyProcessed: false, billing: db.getBillingStatus(user) };
}

/* Kept for instant UI feedback right after Stripe's redirect — but per
   Stripe's own current guidance, this is a nice-to-have, not the real
   guarantee. It still independently re-verifies payment status with
   Stripe directly rather than trusting the redirect's presence alone. */
router.post('/confirm-checkout', requireAuth, async (req, res) => {
  const { session_id } = req.body;
  const stripe = getStripe();
  if (!stripe || !session_id) {
    return res.status(400).json({ error: 'Missing session_id or billing not configured.' });
  }

  try {
    const session = await stripe.checkout.sessions.retrieve(session_id);
    if (session.client_reference_id !== req.userId) {
      return res.status(403).json({ error: 'This checkout session does not belong to your account.' });
    }
    if (session.payment_status !== 'paid') {
      return res.status(402).json({ error: 'Payment has not completed yet.' });
    }
    const { billing } = await fulfillCheckoutSession(session_id, req.userId);
    res.json({ ok: true, billing });
  } catch (err) {
    console.error('[billing] Confirm error:', err.message);
    res.status(500).json({ error: 'Could not confirm checkout.', detail: err.message });
  }
});

/* The real source of truth. Stripe calls this directly, server-to-
   server, regardless of what the business's browser does — this is
   what actually guarantees a real payment turns into a real seat even
   if the browser tab closed before the redirect ever loaded.

   Needs the RAW request body for signature verification, which is why
   server.js mounts this route's raw-body parser before the general
   express.json() middleware — Stripe's signature is computed over the
   exact bytes sent, and re-serialized JSON would not match. */
router.post('/webhook', async (req, res) => {
  const stripe = getStripe();
  if (!stripe || !process.env.STRIPE_WEBHOOK_SECRET) {
    // Not configured — acknowledge harmlessly rather than erroring, so
    // Stripe doesn't retry a webhook this deployment isn't using yet.
    return res.status(200).json({ received: true, note: 'Webhook not configured on this deployment.' });
  }

  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.warn('[billing] Webhook signature verification failed:', err.message);
    return res.status(400).send(`Webhook signature verification failed.`);
  }

  if (event.type === 'checkout.session.completed') {
    const session = event.data.object;
    const userId = session.client_reference_id || session.metadata?.userId;
    if (userId && session.payment_status === 'paid') {
      await fulfillCheckoutSession(session.id, userId);
      console.log(`[billing] Webhook confirmed payment for user ${userId}, session ${session.id}`);
    }
  }

  /* A subscription ending must take the seat back. Without this a
     cancelled customer kept every AI employee running for free. */
  if (event.type === 'customer.subscription.deleted') {
    const sub = event.data.object;
    const userId = sub.metadata?.userId || sub.metadata?.user_id;
    if (userId) {
      await db.removePaidSeat(userId, 1);
      console.log(`[billing] Stripe subscription ended -> seat REVOKED for ${userId}`);
    } else {
      console.warn('[billing] Stripe subscription.deleted had no userId in metadata — seat not revoked.');
    }
  }

  /* A failed renewal is not an instant cancellation — Stripe retries for
     days. We log it so the operator can see it, but only revoke when the
     subscription is genuinely gone, so nobody loses service over a card
     that simply needed re-authorising. */
  if (event.type === 'invoice.payment_failed') {
    const inv = event.data.object;
    console.warn(`[billing] Payment failed for customer ${inv.customer} — Stripe will retry. Seat kept for now.`);
  }

  res.json({ received: true });
});

/* The pages read the price from here rather than hardcoding it.

   The price was written into three HTML pages and the app. A change
   meant editing all of them and getting every one right; missing one
   means a customer reads $10 on the pricing page and is charged $33 at
   the till. That is a chargeback caused by a typo. */
router.get('/plan', (req, res) => {
  res.json({
    price: plan.priceLabel(),
    priceMonthly: plan.priceLabelMonthly(),
    priceProse: plan.priceLabelProse(),
    amountCents: plan.SEAT_PRICE_CENTS,
    trialDays: plan.FREE_TRIAL_DAYS,
    trialSeats: plan.FREE_TRIAL_SEATS,
    included: plan.INCLUDED,
    notIncluded: plan.NOT_INCLUDED,
  });
});

/* =====================================================================
   THE CHECKOUT A CUSTOMER ACTUALLY SEES
   ---------------------------------------------------------------------
   Two questions, then a bill. No account needed to see the price — a
   shop owner deciding whether this is worth $33 should not have to sign
   up first to find out.
===================================================================== */

/* The quote. Public on purpose: pricing behind a login is a dark
   pattern, and she is standing behind a counter deciding. */
router.get('/quote', (req, res) => {
  const aiChoice = req.query.ai === 'managed' ? 'managed' : 'own_key';
  const credit = req.query.credit ? Number(req.query.credit) : null;

  /* The model the platform really uses, asked for in one place. This
     line used to name a different default, so a quote priced the
     customer's month against a model their AI employee was not using. */
  const model = require('../ai/models').brainModel();
  const priceRow = db.getAiPricing('openai', model);

  /* A managed quote with no pack chosen yet is not an error — it is
     someone asking "what are my options?". The pack list still comes
     back, just without a total, because she cannot choose a pack until
     she can see them and their conversation counts.

     Rejecting this was why the pack screen came up empty: the page
     asked for the options and got a 400. */
  const browsing = aiChoice === 'managed' && (credit == null || Number.isNaN(credit));

  const q = browsing
    ? { ok: true, aiChoice, browsing: true, lines: [], totalCents: null, totalLabel: null,
        breakdown: quote.seatBreakdown() }
    : quote.buildQuote({ aiChoice, creditDollars: credit, priceRow });

  if (!q.ok) return res.status(400).json({ error: q.error });

  res.json({
    ...q,
    managedAvailable: !!(process.env.MANAGED_AI_ENABLED === 'true' && process.env.MANAGED_AI_KEY),
    perConversation: priceRow
      ? pricing.formatCharge(pricing.priceRequest({
          pricing: { ...priceRow, markupPercent: priceRow.markupPercent ?? pricing.DEFAULT_MARKUP_PERCENT },
          usage: pricing.TYPICAL_CONVERSATION }).customerChargeMicros)
      : null,
    packs: priceRow
      ? pricing.packsWithEstimates({ ...priceRow, markupPercent: priceRow.markupPercent ?? pricing.DEFAULT_MARKUP_PERCENT })
      : pricing.CREDIT_PACKS.map(a => ({ amount: a, label: '$' + a, conversations: null })),
  });
});

/* Starts payment for the whole bill: the seat, plus credit if they
   chose it, in ONE Safepay transaction.

   One transaction because two charges from the same company on the same
   day reads like a double-charge on a statement, and the customer
   disputes it before asking. One line, one amount, one receipt. */
router.post('/checkout', requireAuth, async (req, res) => {
  const aiChoice = req.body?.aiChoice === 'managed' ? 'managed' : 'own_key';
  const credit = req.body?.credit != null ? Number(req.body.credit) : null;

  /* The model the platform really uses, asked for in one place. This
     line used to name a different default, so a quote priced the
     customer's month against a model their AI employee was not using. */
  const model = require('../ai/models').brainModel();
  const priceRow = db.getAiPricing('openai', model);
  const q = quote.buildQuote({ aiChoice, creditDollars: credit, priceRow });
  if (!q.ok) return res.status(400).json({ error: q.error });

  if (aiChoice === 'managed' && !(process.env.MANAGED_AI_ENABLED === 'true' && process.env.MANAGED_AI_KEY)) {
    return res.status(503).json({
      error: 'We cannot handle the AI for you just yet. Use your own key for now, or contact support.',
    });
  }

  const safepay = require('../safepay');
  if (!safepay.isConfigured()) {
    return res.status(503).json({
      error: 'Card payments are not switched on yet.',
      hint: 'The owner needs to add Safepay keys. See COMPLETE-MANUAL.md, Part C.',
    });
  }

  try {
    /* Built from THIS request, so the customer comes back to the origin
       their session lives on. See browserReturnBase. */
    const base = browserReturnBase(req);
    if (!base) {
      console.error('[billing] No host on the request and neither PUBLIC_SITE_URL nor '
        + 'PUBLIC_BACKEND_URL is set, so there is nowhere to return the customer after paying. '
        + 'Refusing rather than handing the provider a relative address it would resolve '
        + 'against its own domain.');
      return res.status(503).json({
        error: 'Card payments are not finished being set up on this site.',
        hint: 'Set PUBLIC_SITE_URL to your https domain in Render, then try again.',
        code: 'return_url_unset',
      });
    }
    const session = await safepay.createCombinedCheckout({
      userId: req.userId,
      seatCents: q.recurringCents,
      creditCents: q.oneOffCents,
      totalCents: q.totalCents,
      aiChoice,
      redirectUrl: base + '/dashboard.html?welcome=1',
      cancelUrl: base + '/pricing.html?cancelled=1',
    });

    /* Remember what they chose BEFORE they pay, so when the webhook
       lands we know whether to switch on Hire Alien AI. Reading the intent
       off the payment alone would leave someone who paid for credit
       without it. */
    /* Nothing to store: the order id carries the choice, so a webhook
       can be honoured even if this server restarted in between. */

    res.json({ ok: true, checkoutUrl: session.checkoutUrl, total: q.totalLabel });
  } catch (err) {
    console.error(`[billing] checkout failed for ${req.userId}: ${err.message}`);
    res.status(502).json({ error: 'We could not start the payment. Please try again in a moment.' });
  }
});

/* =====================================================================
   A SELF-CHECK FOR THE OWNER
   ---------------------------------------------------------------------
   "Subscribe does nothing" has five possible causes and no way to tell
   them apart from the browser. This names the one that applies.

   Admin-key protected, and it NEVER returns a key — only whether each
   one is present and whether Safepay accepts them.
===================================================================== */
/* THE SAME DOOR AS THE ADMIN PANEL, NOT A SECOND ONE.

   This check had its own copy of the authorisation, and that copy was
   weaker in two ways that matter:

     - it accepted the key from the QUERY STRING, so the admin key ended
       up in the hosting platform's request logs, in browser history and
       in Referer headers. OWASP lists this as information exposure and
       says plainly that HTTPS does not fix it.

     - it compared with !==, which returns as soon as two characters
       differ. That timing difference is enough to recover a key one
       character at a time, which is why the admin gate hashes both
       sides and compares in constant time.

   A second, weaker door into the same house is worth less than no
   second door, so this now uses the real one. It also brings the
   lockout after repeated failures, which this endpoint never had. */
const { requireAdminKey } = require('./admin');

router.get('/safepay/selfcheck', requireAdminKey, async (req, res) => {

  const env = (process.env.SAFEPAY_ENVIRONMENT || 'sandbox').toLowerCase();
  const checks = [];
  const add = (name, ok, fix) => checks.push({ name, ok, fix: ok ? null : fix });

  add('SAFEPAY_API_KEY is set', !!process.env.SAFEPAY_API_KEY,
      'Add it in Render → Environment. Get it from your Safepay dashboard → Developers → API.');
  add('SAFEPAY_SECRET_KEY is set', !!process.env.SAFEPAY_SECRET_KEY,
      'Add it in Render → Environment. Same page as the API key.');
  /* SAFEPAY_PLAN_ID is no longer used. Plans are charged as one-off
     payments, so there is no Safepay subscription plan to create — and
     no shell command to run, which matters on Render's free tier where
     there is no shell at all. Reported only so anyone who set it knows
     it is now ignored. */
  if (process.env.SAFEPAY_PLAN_ID) {
    checks.push({
      name: 'SAFEPAY_PLAN_ID is set but no longer used',
      ok: true,
      fix: null,
      note: 'Harmless. Plans are one-off payments now; you can delete this variable.',
    });
  }
  add('SAFEPAY_WEBHOOK_SECRET is set', !!process.env.SAFEPAY_WEBHOOK_SECRET,
      'Safepay → Developers → Endpoints → your endpoint → View shared secret.');
  add('PUBLIC_SITE_URL is set', !!(process.env.PUBLIC_SITE_URL || process.env.PUBLIC_BACKEND_URL),
      'Needed so Safepay knows where to send the customer back to.');

  /* Do the keys actually work, and does a payment session actually get
     created? Creating a tracker is the exact step that was missing and
     produced "unable to make request" on the checkout page, so the
     self-check now performs it for real rather than only checking that
     variables exist. */
  let reachable = null, reachError = null;
  if (process.env.SAFEPAY_API_KEY && process.env.SAFEPAY_SECRET_KEY) {
    try {
      /* The SAME call a paying customer makes. Probing the old
         subscription endpoint passed while real checkouts failed, which
         is worse than having no self-check at all. */
      const probe = await safepay.createPlanCheckout({
        userId: 'selfcheck', planId: 'standard', amountCents: 25000,
        redirectUrl: 'https://example.com/ok',
        cancelUrl: 'https://example.com/no',
      });
      if (!probe || !probe.tracker) {
        throw new Error('Safepay accepted the request but returned no payment tracker.');
      }
      reachable = true;
    } catch (err) {
      reachable = false;
      reachError = err.message;
    }
  }

  add(`A real payment session can be created (${env})`, reachable === true,
      /401|403|authenticate|unauthor/i.test(reachError || '')
        ? `Safepay rejected the keys. Sandbox and production are SEPARATE accounts with separate keys — check you signed up at sandbox.getsafepay.com and used THOSE keys while SAFEPAY_ENVIRONMENT is "${env}".`
        : (reachError || 'Could not reach Safepay.'));

  const failed = checks.filter(c => !c.ok);
  res.json({
    environment: env,
    ok: failed.length === 0,
    summary: failed.length === 0
      ? 'Everything is set up. Subscribe should work.'
      : `${failed.length} thing(s) need fixing before Subscribe will work.`,
    checks,
  });
});

module.exports = router;

/* =====================================================================
   LEMON SQUEEZY — for sellers Stripe cannot serve
   ---------------------------------------------------------------------
   Stripe does not operate in Pakistan (among other countries), so a
   seller there cannot be paid by it at all. Lemon Squeezy acts as
   merchant of record: it takes the customer's card, handles the sales
   tax, and pays the seller out — including to a Payoneer account,
   which is how money reaches Pakistan.

   Payoneer itself is NOT a checkout. It cannot charge a customer's
   card on a website; it only receives money. So the flow is:
       customer's card -> Lemon Squeezy -> Payoneer -> your bank

   Both providers can be configured at once; whichever is set up will
   work. Seats are credited through exactly the same code path, so the
   rest of the product does not care which one was used.
===================================================================== */

/* Lemon Squeezy signs webhooks with HMAC-SHA256 over the raw body.
   Compared using timingSafeEqual so the check cannot be probed by
   measuring how long a wrong signature takes to reject. */
function verifyLemonSignature(rawBody, signatureHeader, secret) {
  if (!signatureHeader || !secret) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const given = Buffer.from(String(signatureHeader), 'utf8');
  const mine = Buffer.from(expected, 'utf8');
  if (given.length !== mine.length) return false;
  try { return crypto.timingSafeEqual(given, mine); } catch { return false; }
}

router.post('/lemonsqueezy/webhook', async (req, res) => {
  const secret = process.env.LEMONSQUEEZY_WEBHOOK_SECRET;
  if (!secret) {
    // Answer 200 so Lemon Squeezy doesn't retry forever against a
    // deployment that simply isn't using it.
    return res.json({ received: true, note: 'Lemon Squeezy is not configured on this deployment.' });
  }

  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body));
  if (!verifyLemonSignature(raw, req.headers['x-signature'], secret)) {
    console.warn('[billing] Lemon Squeezy webhook signature verification failed.');
    return res.status(400).send('Webhook signature verification failed.');
  }

  let event;
  try { event = JSON.parse(raw.toString('utf8')); }
  catch { return res.status(400).send('Malformed webhook body.'); }

  const eventName = event?.meta?.event_name;
  // These mean "this account is paid up for a seat".
  const GRANTS = ['order_created', 'subscription_created', 'subscription_payment_success'];
  // And these mean the money has stopped, so the seat must go back.
  // Without handling these, a cancelled customer kept everything
  // running for free forever.
  const REVOKES = ['subscription_expired', 'subscription_cancelled', 'subscription_payment_failed', 'order_refunded'];

  if (!GRANTS.includes(eventName) && !REVOKES.includes(eventName)) {
    return res.json({ received: true, ignored: eventName });
  }

  // We ask Lemon Squeezy to pass the account id back in custom data.
  const userId = event?.meta?.custom_data?.user_id || event?.meta?.custom_data?.userId;
  const eventId = String(event?.data?.id || '');

  if (!userId) {
    console.warn('[billing] Lemon Squeezy webhook had no user_id in custom_data — cannot credit a seat.');
    return res.json({ received: true, note: 'No user_id supplied.' });
  }

  // Same idempotency guard as Stripe: providers retry, and a retry must
  // never hand out a second seat.
  const marker = 'ls_' + eventId;
  if (await db.hasProcessedCheckoutSession(marker)) {
    return res.json({ received: true, duplicate: true });
  }

  const user = db.findUserById(userId);
  if (!user) {
    console.warn('[billing] Lemon Squeezy webhook referenced an unknown account:', userId);
    return res.json({ received: true, note: 'Unknown account.' });
  }

  if (REVOKES.includes(eventName)) {
    await db.removePaidSeat(userId, 1);
    await db.markCheckoutSessionProcessed(marker);
    console.log(`[billing] Lemon Squeezy ${eventName} -> seat REVOKED for ${userId}`);
    return res.json({ received: true, revoked: true });
  }

  await db.addPaidSeat(userId, 1);
  await db.markCheckoutSessionProcessed(marker);
  console.log(`[billing] Lemon Squeezy ${eventName} -> seat added for ${userId}`);
  res.json({ received: true });
});

/* Tells the dashboard which provider to send people to, so the
   "Add a seat" button can behave correctly without the front end
   needing to know anything about billing internals. */
/* =====================================================================
   ONE DECISION, IN ONE PLACE
   ---------------------------------------------------------------------
   This used to decide for itself, and it decided the opposite way from
   billing/provider.js: Safepay first here, Paddle first there.

   On a deployment mid-switch — Paddle's keys added, Safepay's old keys
   still sitting in Render, which is exactly what the manual told the
   operator to do — the two answers disagreed. The page asked here and
   was told "safepay", so it sent the customer to the company that had
   just refused the account, while the plan routes were quite happily
   building Paddle checkouts a few lines away. Neither side was wrong on
   its own terms, and nothing logged an error.

   So the question is asked once now, of the seam, and this route
   reports that answer rather than forming its own.
===================================================================== */
router.get('/provider', (req, res) => {
  const who = billingProvider.active();
  if (who === 'safepay') {
    return res.json({ provider: 'safepay', ...safepay.browserConfig() });
  }
  if (who === 'paddle') {
    return res.json({ provider: 'paddle', ...paddle.browserConfig() });
  }
  if (process.env.LEMONSQUEEZY_CHECKOUT_URL) {
    return res.json({ provider: 'lemonsqueezy', checkoutUrl: process.env.LEMONSQUEEZY_CHECKOUT_URL });
  }
  if (process.env.STRIPE_SECRET_KEY && process.env.STRIPE_PRICE_ID) {
    return res.json({ provider: 'stripe' });
  }
  res.json({ provider: 'none' });
});


/* =====================================================================
   PADDLE BILLING
   Paddle charges the card and pays out to Payoneer. Stripe does not
   onboard Pakistani businesses, so this is the route that works.
===================================================================== */

/* What the browser needs to open the checkout. The client token is
   designed to be public; the API key and webhook secret never leave
   this server. */
router.get('/paddle/config', (req, res) => {
  res.json(paddle.browserConfig());
});

/* =====================================================================
   WHY IS PAY NOT WORKING?
   ---------------------------------------------------------------------
   Two rounds were spent guessing at this from the outside, because the
   only thing anybody could see was a button that did nothing. The
   deployment knows the answer: it has the keys, it can call Paddle, and
   Paddle names its refusals precisely.

   So it asks. This route checks every setting a payment needs and then
   makes a REAL call to Paddle with the real key — a harmless read of
   the account's own prices — and reports what came back in words.

   What it deliberately does NOT do:
     - return any key, token or secret, not even partially. It reports
       whether each is set, never what it is.
     - touch a customer's data. It reads settings and Paddle's reply.
   It requires a signed-in account, because "is this site's payment set
   up" is not something a passing stranger needs to know.
===================================================================== */
router.get('/paddle/selftest', requireAuth, async (req, res) => {
  const env = (process.env.PADDLE_ENVIRONMENT || 'production').toLowerCase();
  const checks = [];
  const add = (name, ok, note) => checks.push({ name, ok, note });

  add('Paddle API key (PADDLE_API_KEY)', paddle.canCheckout(),
    paddle.canCheckout() ? 'Set.' : 'Not set in Render. Without it no payment can be created.');
  add('Client token (PADDLE_CLIENT_TOKEN)', !!process.env.PADDLE_CLIENT_TOKEN,
    process.env.PADDLE_CLIENT_TOKEN
      ? 'Set.'
      : 'Not set in Render. The payment form cannot open without it — this is the value '
        + 'beginning test_ or live_, not the API key.');
  add('Webhook secret (PADDLE_WEBHOOK_SECRET)', paddle.canVerifyWebhooks(),
    paddle.canVerifyWebhooks()
      ? 'Set.'
      : 'Not set. Payment still works without it, but a completed payment will not grant the '
        + 'plan until it is set and the notification destination is created in Paddle.');
  add(`Environment (PADDLE_ENVIRONMENT = ${env})`, true,
    env === 'sandbox'
      ? 'Sandbox. Use sandbox keys, sandbox price ids and a test card. Real cards are declined.'
      : 'Live. Use live keys and live price ids. Sandbox ids are rejected here.');

  /* Which provider the site will actually use, which is the thing that
     silently went to Safepay before. */
  const who = billingProvider.active();
  add('Who takes the money', who === 'paddle',
    who === 'paddle' ? 'Paddle.'
      : who === 'safepay'
        ? 'Safepay — not Paddle. Paddle has no API key set, so the site fell back to the '
          + 'Safepay keys still in Render. Set PADDLE_API_KEY, or remove the SAFEPAY_* keys.'
        : 'Nobody. No payment provider has its keys set.');

  /* Every plan needs a price id, and a plan without one fails at the
     till rather than at boot. */
  let allPlans = [];
  try { allPlans = require('../plans').PLANS || []; } catch { allPlans = []; }
  const missing = allPlans
    .filter(p => p.id && p.id !== 'trial' && !paddle.priceIdFor(p.id))
    .map(p => p.id);
  if (allPlans.length) {
    add('A Paddle price for every plan', missing.length === 0,
      missing.length === 0
        ? 'Every plan has one.'
        : `These plans have no price id, so paying for them fails: ${missing.join(', ')}. `
          + `Set PADDLE_PRICE_${missing[0].toUpperCase()} and so on in Render.`);

    /* AND EACH ONE IS ACTUALLY A PRICE ID.

       Paddle puts the product id (pro_...) at the top of the product
       page and the price ids (pri_...) in a table below it, so the
       wrong one is the easy one to copy. Paddle's refusal when you do
       is a schema dump that never says the word "product". */
    const wrong = allPlans
      .map(p => paddle.priceIdProblem(p.id))
      .filter(Boolean);
    add('Every price id is a price, not a product', wrong.length === 0,
      wrong.length === 0
        ? 'All of them begin pri_, as Paddle requires.'
        : wrong[0] + (wrong.length > 1 ? ` (${wrong.length} of them are wrong this way.)` : ''));
  }

  /* THE REAL CALL. Everything above reads our own settings; only this
     can tell us what Paddle thinks of them. */
  let paddleSays = null;
  if (paddle.canCheckout()) {
    try {
      await paddle.api('/prices?per_page=1');
      add('Paddle accepts this API key', true, 'Yes — the key works against the '
        + (env === 'sandbox' ? 'sandbox.' : 'live account.'));
    } catch (err) {
      paddleSays = paddle.explainFault(err) || err.message;
      add('Paddle accepts this API key', false, paddleSays);
    }

    /* THE CHECK THAT WOULD HAVE SAVED A ROUND.

       Everything above tests the setup around the payment. Only this
       tests the payment: it makes the same call pressing Pay makes,
       with the same body, against the same account. A key that works
       and prices that exist can still produce a transaction Paddle
       refuses — which is exactly what happened, and no amount of
       checking settings would have found it.

       It does create a real transaction in your Paddle account. That
       is what pressing Pay does too; an unpaid one is abandoned and
       costs nothing. */
    const first = (allPlans.find(p => paddle.priceIdFor(p.id)) || null);
    const page = browserReturnBase(req) ? browserReturnBase(req) + '/checkout.html' : null;
    if (first && page) {
      try {
        const probe = await paddle.createPlanCheckout({
          user: db.findUserById(req.userId),
          planId: first.id,
          agentId: null,
          redirectUrl: page,
        });
        add('Paddle will actually open a payment', !!probe.checkoutUrl,
          probe.checkoutUrl
            ? `Yes — a test payment for the ${first.id} plan opened correctly.`
            : 'Paddle created the payment but gave no link to it. Check the default payment link '
              + 'in Checkout -> Checkout settings.');
      } catch (err) {
        add('Paddle will actually open a payment', false,
          paddle.explainFault(err) || err.message);
      }
    }
  }

  const ready = checks.every(c => c.ok);
  res.json({
    ready,
    environment: env,
    provider: who,
    paymentPage: browserReturnBase(req) ? browserReturnBase(req) + '/checkout.html' : null,
    checks,
    summary: ready
      ? 'Everything a payment needs is set. If Pay still does nothing, the fault is in the '
        + 'browser — open the developer console on the billing page and look for a red line.'
      : 'Something a payment needs is not set. The failed lines above say which, and what to do.',
  });
});

router.post('/paddle/webhook', async (req, res) => {
  const secret = process.env.PADDLE_WEBHOOK_SECRET;
  if (!secret) {
    // 200 so Paddle does not retry against a deployment not using it.
    return res.json({ received: true, note: 'Paddle is not configured on this deployment.' });
  }

  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body));
  const check = paddle.verifySignature(raw, req.headers['paddle-signature'], secret);
  if (!check.ok) {
    console.warn('[billing] Paddle webhook rejected:', check.reason);
    return res.status(400).send('Signature verification failed.');
  }

  let event;
  try { event = JSON.parse(raw.toString('utf8')); }
  catch { return res.status(400).send('Malformed webhook body.'); }

  const type = event.event_type;
  const action = paddle.classify(type);

  /* Paddle expects a reply within about five seconds and retries
     otherwise. Anything not affecting billing is acknowledged straight
     away rather than doing work Paddle is waiting on. */
  if (action === 'ignore') return res.json({ received: true, ignored: type });

  if (action === 'warn') {
    console.warn(`[billing] Paddle ${type} — a payment failed. Paddle retries for up to 3 days; access is kept for now.`);
    return res.json({ received: true, noted: type });
  }

  const userId = paddle.extractUserId(event);
  if (!userId) {
    console.warn('[billing] Paddle event had no user_id in custom_data — nothing can be granted.');
    return res.json({ received: true, note: 'No user_id supplied.' });
  }

  /* Paddle retries, and a retry must never grant a second time. The
     event id is what identifies one delivery; the transaction id is
     the fallback, because an event id is only absent on a malformed
     body and a random marker would make every retry look new. */
  const marker = 'paddle_' + (paddle.extractEventId(event)
    || paddle.extractTransactionId(event) || crypto.randomUUID());
  if (await db.hasProcessedCheckoutSession(marker)) {
    return res.json({ received: true, duplicate: true });
  }

  const user = db.findUserById(userId);
  if (!user) {
    console.warn('[billing] Paddle event referenced an unknown account:', userId);
    return res.json({ received: true, note: 'Unknown account.' });
  }

  const agentId = paddle.extractAgentId(event);

  /* =====================================================================
     A PLAN FOR AN AI EMPLOYEE — NOT A SEAT FOR AN ACCOUNT

     What stood here added and removed account SEATS. That was written
     before a plan belonged to an AI employee, and it is the pooled
     model this product spent two rounds removing: one payment, every
     employee covered.

     The grant goes through the same one function the Safepay webhook
     and the return journey already use. Three routes to one outcome
     must not disagree about what a payment means, and the one thing
     they must agree on is WHICH employee was paid for.
  ===================================================================== */
  if (action === 'revoke') {
    /* THE PLAN IS THE BUSINESS'S, SO CANCELLING IT STOPS THE BUSINESS'S.

       This used to take the plan off one named employee and leave the
       siblings running. That followed from each employee holding its
       own plan; now there is one plan, shared, and a cancelled
       subscription is the end of that one plan. Taking it off a single
       employee would have left a cancelled customer fully served. */
    await db.lapseUserPlan(userId, `paddle:${type}`);
    await db.markCheckoutSessionProcessed(marker);
    console.log(`[billing] Paddle ${type} -> account plan lapsed for ${userId}`);
    return res.json({ received: true, revoked: true });
  }

  /* Topping up AI credit is a different purchase from a plan, and it
     has to be handled before the plan branch: classify() reads it as a
     completed payment and would otherwise grant a plan nobody bought.
     Written the same way as the Safepay path above, through the same
     ledger, so the two cannot drift. */
  if (paddle.isCreditPurchase(event)) {
    const dollars = paddle.creditAmountDollars(event);
    if (!dollars) {
      console.warn('[billing] A Paddle credit purchase arrived without an amount.');
      return res.json({ received: true, note: 'Unreadable credit purchase.' });
    }
    const pricingLib = require('../ai/pricing');
    const result = await db.appendCreditTransaction(userId, {
      type: 'AI_TOPUP',
      amountMicros: pricingLib.toMicros(dollars),
      referenceId: marker,
      description: `Bought $${dollars.toFixed(2)} of AI credit`,
    });
    await db.markCheckoutSessionProcessed(marker);
    console.log(`[billing] Paddle AI credit +$${dollars.toFixed(2)} for ${userId}`
      + (result.duplicate ? ' (already applied)' : ''));
    return res.json({ received: true, credited: !result.duplicate });
  }

  const planId = paddle.extractPlanId(event);
  if (!planId) {
    console.warn(`[billing] Paddle ${type} carried no plan_id — nothing to grant.`);
    return res.json({ received: true, note: 'No plan_id supplied.' });
  }

  const granted = await require('../billing/grant-plan').grantPaidPlan({
    userId,
    planId,
    orderId: paddle.extractTransactionId(event) || marker,
    agentId,
  });
  if (!granted) {
    console.warn(`[billing] Paddle ${type} named a plan we do not sell: ${planId}`);
    return res.json({ received: true, note: 'Unknown plan.' });
  }

  await db.markCheckoutSessionProcessed(marker);
  console.log(`[billing] Paddle ${type} -> ${granted.plan.name}`
    + (granted.agentId ? ` for ${granted.agentId}` : ` on the account ${userId}`));
  res.json({ received: true, plan: granted.plan.id, agentId: granted.agentId });
});


/* =====================================================================
   SAFEPAY — monthly recurring, international cards
   Built against Safepay's current official documentation. The card is
   entered on Safepay's own hosted page and never reaches this server.
===================================================================== */

router.get('/safepay/config', (req, res) => {
  res.json(safepay.browserConfig());
});

/* Starts a subscription. The price is NEVER taken from the request —
   it is fixed in safepay.js and enforced by the plan held at Safepay. */
router.post('/safepay/subscribe', requireAuth, async (req, res) => {
  if (!safepay.isConfigured()) {
    console.warn('[safepay] A customer tried to subscribe but SAFEPAY_API_KEY / SAFEPAY_SECRET_KEY are not set. See COMPLETE-MANUAL.md, Part C.');
    return res.status(503).json({ error: 'Card payments are not available on this account yet. Please contact support.' });
  }
  const user = db.findUserById(req.userId);
  if (!user) return res.status(404).json({ error: 'Account not found.' });

  /* The origin the customer is on right now, which is the one holding
     their session. Returning them anywhere else looks exactly like
     being signed out by the payment. See browserReturnBase. */
  const site = browserReturnBase(req);
  if (!site) {
    console.error('[safepay] No host on the request and neither PUBLIC_SITE_URL nor '
      + 'PUBLIC_BACKEND_URL is set, so there is nowhere to return the customer after paying.');
    return res.status(503).json({
      error: 'Card payments are not finished being set up on this site.',
      hint: 'Set PUBLIC_SITE_URL to your https domain in Render, then try again.',
      code: 'return_url_unset',
    });
  }
  try {
    const { checkoutUrl, customerToken, planId } = await safepay.createSubscriptionCheckout({
      user,
      redirectUrl: `${site}/dashboard.html?subscribed=1`,
      cancelUrl: `${site}/dashboard.html?cancelled=1`,
    });
    if (!checkoutUrl) throw new Error('Safepay did not return a checkout address.');

    /* Recorded as PENDING, not active. The browser coming back is not
       proof of payment — only the signed webhook is. */
    await db.saveSubscription(req.userId, {
      provider: 'safepay',
      status: 'pending',
      planId,
      customerId: customerToken,
    });

    res.json({ checkoutUrl });
  } catch (err) {
    console.error('[safepay] Could not start a subscription:', err.message);

    /* SETUP PROBLEMS ARE NOT THE CUSTOMER'S FAULT, AND HIDING THEM
       WASTES THE OWNER'S TIME.

       "Please try again" was returned for everything — including "you
       never created the Safepay plan", which no amount of trying again
       will fix. The owner testing their own site saw a button that did
       nothing and no way to learn why.

       Setup faults now say what to do. Safe to show: they name a
       missing step, never a key or anyone's details. */
    const setup =
      /no safepay plan|plan.*not configured|SAFEPAY_PLAN_ID/i.test(err.message) ? {
        error: 'Payments are not finished being set up on this site.',
        hint: 'The plan has not been created. In Render open Shell and run:  npm run create-safepay-plan  — then put the id it prints into SAFEPAY_PLAN_ID and save.',
        code: 'plan_missing',
      }
      : /not configured|api key|secret key/i.test(err.message) ? {
        error: 'Payments are not finished being set up on this site.',
        hint: 'SAFEPAY_API_KEY and SAFEPAY_SECRET_KEY need to be set in Render. See the manual, Part C.',
        code: 'keys_missing',
      }
      : null;

    if (setup) return res.status(503).json(setup);
    res.status(400).json({ error: 'Could not open the payment page. Please try again or contact support.', detail: err.message });
  }
});

/* The authoritative source of truth for subscription status. */
router.post('/safepay/webhook', async (req, res) => {
  const secret = process.env.SAFEPAY_WEBHOOK_SECRET;
  if (!secret) {
    // 200 so Safepay stops retrying against a deployment not using it.
    return res.json({ received: true, note: 'Safepay is not configured here.' });
  }

  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body));
  const check = safepay.verifySignature(raw, req.get('X-SFPY-SIGNATURE'), secret);
  if (!check.ok) {
    console.warn('[safepay] Webhook rejected:', check.reason);
    return res.status(400).send('Signature verification failed.');
  }

  let event;
  try { event = JSON.parse(raw.toString('utf8')); }
  catch { return res.status(400).send('Malformed body.'); }

  const type = event.type || event.event_type;

  /* A PLAN PAYMENT — checked first, because it is the main way in now.

     Keyed on the ORDER id so a retried webhook with a fresh event id
     cannot grant the plan twice. */
  if (safepay.isPlanCheckout(safepay.extractOrderId(event))
      && /succeeded|completed|paid/i.test(type)) {
    const orderId = safepay.extractOrderId(event);
    const parsed = safepay.parsePlanCheckout(orderId);
    if (!parsed) {
      console.warn(`[safepay] A plan payment arrived that could not be read: ${orderId}`);
      return res.json({ received: true, note: 'Unreadable plan order.' });
    }
    const marker = 'plan_' + orderId;
    if (await db.hasProcessedCheckoutSession(marker)) {
      return res.json({ received: true, duplicate: true });
    }
    const p = require('../plans').getPlan(parsed.planId);
    if (!p) {
      console.warn(`[safepay] Paid for a plan that does not exist: ${parsed.planId}`);
      return res.json({ received: true, note: 'Unknown plan.' });
    }
    /* Granted in ONE place, shared with the confirm-on-return route.
       The order id carries the business and the plan; which AI employee
       the plan was bought for was written down before the customer left
       for the payment page. */
    const grant = require('../billing/grant-plan');
    const granted = await grant.grantPaidPlan({
      userId: parsed.userId,
      planId: p.id,
      orderId,
      agentId: grant.agentIdForOrder({ orderId, userId: parsed.userId }),
    });
    await db.markCheckoutSessionProcessed(marker);
    console.log(`[safepay] ${parsed.userId} is now on ${p.name}`
      + (granted && granted.agentId ? ` for ${granted.agentId}.` : '.'));
    return res.json({ received: true, handled: 'plan', plan: p.id });
  }

  /* A FIRST PAYMENT — the seat, plus credit if they chose it.

     Checked before everything else because a start_ order contains
     both. Treated as a credit purchase it would add credit and never
     grant the seat; treated as a subscription it would grant the seat
     and swallow the credit. Either way the customer paid for something
     they did not receive. */
  if (safepay.isStartCheckout(safepay.extractOrderId(event))
      && /succeeded|completed|paid/i.test(type)) {
    const orderId = safepay.extractOrderId(event);
    const parsed = safepay.parseStartCheckout(orderId);
    if (!parsed) {
      console.warn(`[safepay] A start checkout arrived that could not be read: ${orderId}`);
      return res.json({ received: true, note: 'Unreadable start checkout.' });
    }

    /* Keyed on the ORDER id, not the event id.

       An order id is one per checkout and never changes. Event ids
       change per delivery, so if Safepay ever retried with a fresh one
       we would grant the seat and the credit twice — the customer paid
       once. The order id cannot do that. */
    const marker = 'start_' + orderId;
    if (await db.hasProcessedCheckoutSession(marker)) {
      return res.json({ received: true, duplicate: true });
    }

    /* The SEAT first. If granting credit then failed we would rather
       they be subscribed without credit than paid-up with a dead agent
       — one is a top-up away from working, the other looks like theft. */
    await db.addPaidSeat(parsed.userId, 1);

    if (parsed.aiChoice === 'managed') {
      await db.setAiSettings(parsed.userId, { managedAiEnabled: true });
      if (parsed.creditCents > 0) {
        const pricingLib = require('../ai/pricing');
        await db.appendCreditTransaction(parsed.userId, {
          type: 'AI_TOPUP',
          amountMicros: pricingLib.toMicros(parsed.creditCents / 100),
          referenceId: marker,
          description: `Bought $${(parsed.creditCents / 100).toFixed(2)} of AI credit at signup`,
        });
      }
    }

    await db.markCheckoutSessionProcessed(marker);
    console.log(`[safepay] Start checkout paid for ${parsed.userId}: seat granted`
      + (parsed.creditCents ? ` plus $${(parsed.creditCents / 100).toFixed(2)} credit` : '')
      + ` (${parsed.aiChoice}).`);
    return res.json({ received: true, handled: 'start_checkout' });
  }

  /* An AI credit purchase is a one-off, not a subscription payment.
     Handled next, because classify() would read it as a successful
     payment and grant a platform seat instead of adding credit. */
  if (safepay.isCreditPurchase(event) && /succeeded|completed|paid/i.test(type)) {
    const userId = safepay.creditPurchaseUserId(event);
    const dollars = safepay.creditPurchaseAmountDollars(event);
    if (!userId || !dollars) {
      console.warn('[safepay] A credit purchase arrived without a business or an amount.');
      return res.json({ received: true, note: 'Unreadable credit purchase.' });
    }
    const pricingLib = require('../ai/pricing');
    const marker = 'credit_' + (safepay.extractEventId(event) || crypto.randomUUID());
    if (await db.hasProcessedCheckoutSession(marker)) {
      return res.json({ received: true, duplicate: true });
    }
    const result = await db.appendCreditTransaction(userId, {
      type: 'AI_TOPUP',
      amountMicros: pricingLib.toMicros(dollars),
      referenceId: marker,
      description: `Bought $${dollars.toFixed(2)} of AI credit`,
    });
    await db.markCheckoutSessionProcessed(marker);
    console.log(`[safepay] AI credit +$${dollars.toFixed(2)} for ${userId}${result.duplicate ? ' (already applied)' : ''}`);
    return res.json({ received: true, credited: !result.duplicate });
  }

  const action = safepay.classify(type);
  if (action === 'ignore') return res.json({ received: true, ignored: type });

  // Safepay retries; a retry must never grant a second seat.
  const marker = 'safepay_' + (safepay.extractEventId(event) || crypto.randomUUID());
  if (await db.hasProcessedCheckoutSession(marker)) {
    return res.json({ received: true, duplicate: true });
  }

  /* Match the event to an account. The subscription id is the reliable
     key for recurring charges months later; metadata is a fallback. */
  const subscriptionId = safepay.extractSubscriptionId(event);
  const customerId = safepay.extractCustomerId(event);
  let userId = safepay.extractUserId(event);
  if (!userId) userId = db.findUserBySubscription({ subscriptionId, customerId });

  if (!userId) {
    console.warn(`[safepay] ${type} could not be matched to an account (subscription=${subscriptionId}).`);
    return res.json({ received: true, note: 'Unmatched event.' });
  }

  if (action === 'warn') {
    await db.saveSubscription(userId, { provider: 'safepay', status: 'failed', subscriptionId, lastPaymentStatus: 'failed' });
    console.warn(`[safepay] Payment failed for ${userId}. Access kept — Safepay will retry.`);
    await db.markCheckoutSessionProcessed(marker);
    return res.json({ received: true, noted: type });
  }

  if (action === 'revoke') {
    // Only give back a seat that was actually taken.
    const held = db.getSubscription(userId);
    if (held && held.seatGranted) await db.removePaidSeat(userId, 1);
    await db.saveSubscription(userId, { provider: 'safepay', status: 'cancelled', subscriptionId, seatGranted: false, cancelledAt: new Date().toISOString() });
    await db.markCheckoutSessionProcessed(marker);
    console.log(`[safepay] Subscription cancelled for ${userId} — seat revoked.`);
    return res.json({ received: true, revoked: true });
  }

  /* Grant.

     Track whether a seat is CURRENTLY HELD, not what the status says.
     Keying off status !== 'active' meant a failed payment (status
     'failed') followed by a successful retry granted a SECOND seat —
     and the customer kept it forever, because cancelling only removes
     one. A subscription holds exactly one seat, once. */
  const existing = db.getSubscription(userId);
  if (!existing || !existing.seatGranted) {
    await db.addPaidSeat(userId, 1);
  }
  await db.saveSubscription(userId, {
    provider: 'safepay', status: 'active', subscriptionId, customerId,
    lastPaymentStatus: 'succeeded',
    seatGranted: true,
    currentPeriodStart: new Date().toISOString(),
    nextBillingDate: new Date(Date.now() + 30 * 86400000).toISOString(),
  });
  await db.markCheckoutSessionProcessed(marker);
  console.log(`[safepay] ${type} -> seat active for ${userId}`);
  res.json({ received: true });
});
