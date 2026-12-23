/* =====================================================================
   routes/plans.js — choosing and paying for a plan
===================================================================== */
const express = require('express');
const db = require('../db');
const plans = require('../plans');
const safepay = require('../safepay');
const billingProvider = require('../billing/provider');
const paddle = require('../paddle');
const { requireAuth } = require('../middleware');

const router = express.Router();

/* The plan list. Public: a shop owner deciding whether this is worth it
   should not have to sign up to see a price. publicView() strips the
   hidden AI credit, so it cannot leak from here. */
router.get('/', (req, res) => {
  res.json({
    included: plans.PLANS.filter(p => p.group === 'included').map(plans.publicView),
    own: plans.PLANS.filter(p => p.group === 'own').map(plans.publicView),
  });
});

/* What the logged-in business is on, and how much of its allowance is
   left. MINUTES are shown — a cafe owner can judge "340 of 500 minutes
   used". AI COST is not: that is our cost to manage, not hers. */
router.get('/mine', requireAuth, (req, res) => {
  const a = db.planAllowance(req.userId);
  const rec = db.getUserPlan(req.userId);
  if (!a.active) {
    return res.json({
      active: false,
      status: rec ? rec.status : 'none',
      message: rec
        ? 'Your plan has ended, so your AI employee is paused. Renew to switch it back on.'
        : 'Choose a plan to switch your AI employee on.',
      renewPlan: rec ? rec.id : null,
    });
  }
  const view = plans.publicView(a.plan);

  /* =====================================================================
     AN ALLOWANCE RUNNING OUT IS WORTH A NOTIFICATION
     ---------------------------------------------------------------------
     This is the page a business looks at least often and the figure that
     hurts most when it runs out: an AI that goes quiet mid-conversation
     is found out from a customer's complaint.

     Raised from here because this is where the figures are already
     computed, and made idempotent by `key` so that a dashboard polling
     every ten seconds cannot produce a column of identical bells. Never
     awaited: a notification must not slow down or break the page it is
     reporting on.
  ===================================================================== */
  {
    const warn = (key, title, body) => {
      db.addNotification(req.userId, { key, title, body, kind: 'warning', href: 'billing.html' })
        .catch(() => { /* a bell is never worth failing a page for */ });
    };
    const minutePercent = a.plan.phone && a.plan.minutes
      ? Math.round((a.minutesUsed / a.plan.minutes) * 100) : 0;
    const textPercent = a.textsIncluded
      ? Math.round((a.textsUsed / a.textsIncluded) * 100) : 0;

    if (a.plan.phone && a.minutesLeft <= 0) {
      warn('minutes_out', 'Your call minutes are used up',
        'Your AI has stopped answering the phone until your plan renews. Add a plan with more minutes to carry on now.');
    } else if (minutePercent >= 90) {
      warn('minutes_90', `${minutePercent}% of your call minutes are used`,
        `${a.minutesLeft.toLocaleString()} minutes left this month.`);
    }

    if (a.textsLeft <= 0) {
      warn('texts_out', 'Your text replies are used up',
        'Your AI has stopped replying on WhatsApp, Instagram, Messenger and your website until your plan renews.');
    } else if (textPercent >= 90) {
      warn('texts_90', `${textPercent}% of your text replies are used`,
        `${a.textsLeft.toLocaleString()} replies left this month.`);
    }
  }

  /* =====================================================================
     A TRIAL IS ACTIVE WITHOUT A PLAN RECORD, AND THIS CRASHED ON IT
     ---------------------------------------------------------------------
     planAllowance() deliberately reports the free trial as an active
     allowance — that is what lets a trial demonstrate the product. But
     there is no plan RECORD during a trial, because nobody has bought
     anything, so `rec` is null.

     These three lines read rec.since, rec.renewedAt and planExpiresAt(rec)
     unguarded. So every brand-new business, for the whole of its
     fifteen-day trial, got HTTP 500 from this route — the one the
     dashboard calls to draw its usage cards. The cards showed "Could not
     load right now" and the owner had no idea whether their trial was
     working.

     Found by opening the real dashboard in a browser as a new signup,
     which is the only way this was ever going to show up: every test
     here creates a plan first.
  ===================================================================== */
  const trialing = !rec;

  res.json({
    active: true,
    plan: view,
    /* A trial began when the account did. */
    since: rec ? rec.since : (db.findUserById(req.userId) || {}).createdAt || null,
    renewedAt: rec ? rec.renewedAt : null,
    renewsBy: rec ? new Date(db.planExpiresAt(rec)).toISOString() : null,
    /* Said plainly, because "renews" is the wrong word for a trial and
       the page needs to be able to say "trial ends" instead. */
    trialing,
    /* Days rather than a date: it is what the billing status actually
       knows, and "4 days left" is what an owner wants to read. */
    trialDaysLeft: trialing
      ? (db.getBillingStatus(db.findUserById(req.userId)) || {}).trialDaysLeft ?? null
      : null,
    minutes: a.plan.phone ? {
      used: a.minutesUsed,
      included: a.plan.minutes,
      left: a.minutesLeft,
      percentUsed: Math.min(100, Math.round((a.minutesUsed / a.plan.minutes) * 100)),
    } : null,

    /* Text replies, shown the same way as minutes. The customer needs to
       see this coming: an allowance that runs out with no warning means
       their AI goes quiet mid-conversation and they find out from a
       customer. */
    texts: {
      used: a.textsUsed,
      included: a.textsIncluded,
      left: a.textsLeft,
      percentUsed: Math.min(100, Math.round((a.textsUsed / a.textsIncluded) * 100)),
    },

    /* The same figures split by AI employee, so an owner with two of
       them can see WHICH one is using the minutes. A single total is
       not something you can act on.

       Minutes are shown; AI cost is not. That is our cost to manage,
       and most owners do not know what it means. */
    agents: db.getAgentsForUser(req.userId).map(ag => {
      const u = db.getAgentUsage(req.userId, ag.id);
      /* THIS employee's own plan and its own allowance. A plan belongs
         to an AI employee, so this is the figure that decides whether
         THIS one keeps answering — not the business total above it. */
      /* =================================================================
         WHAT THIS EMPLOYEE SPENT — NOT A SECOND COPY OF THE ALLOWANCE.

         This used to hand back the employee's own plan and its own
         meters, which was right when each employee had one. Under a
         shared plan that code returns the SAME allowance for every
         employee, so the page would have drawn four identical pairs of
         meters and invited the owner to believe in four allowances.

         The allowance is reported once, above. Here each employee
         reports only its share of it: how much of the month this one
         accounts for. That is the question the split is for.
      ================================================================= */
      const own = db.agentAllowance(ag.id);
      const share = own.share || { minutesUsed: 0, textsUsed: 0, conversations: 0 };

      /* =================================================================
         A REAL FIGURE MUST NOT ROUND AWAY TO NOTHING.

         THE OWNER'S REPORT: an AI employee with conversations behind it
         showed 0%, 0%, 0% on the dashboard, and read as a counter that
         was not counting.

         It was counting. Two replies out of a plan's eleven thousand is
         0.018%, and Math.round made that a zero. Every figure on that
         card was arithmetically correct and told the owner the opposite
         of the truth.

         So: anything above nothing is reported as at least 1. Zero now
         means zero — nothing has happened — which is the only thing a
         person can safely read off a 0%. The page says "<1%" where the
         real number is smaller than that, and shows the counts beside
         it, because "2 of 11,000 replies" is what the owner actually
         wants to know on a quiet week.
      ================================================================= */
      const pct = (part, whole) => {
        if (!(whole > 0) || !(part > 0)) return 0;
        return Math.min(100, Math.max(1, Math.round((part / whole) * 100)));
      };
      /* True when the bar is showing a rounded-up 1% for something
         smaller, so the page can print "<1%" rather than claim a whole
         percent that was not used. */
      const under1 = (part, whole) => whole > 0 && part > 0 && (part / whole) * 100 < 1;
      return {
        id: ag.id,
        name: ag.name,
        role: ag.role,
        minutesUsed: u.minutesUsed,
        textReplies: u.textReplies || 0,
        conversations: u.conversations,
        /* The business's plan, which is this employee's plan, because
           there is only one. */
        plan: own.active ? plans.publicView(own.plan) : null,
        shared: true,
        inherited: false,
        trialing: !!own.trialing,
        /* This employee's slice of the shared month, as a share of the
           plan and as a share of what the business has used. */
        share: {
          minutesUsed: share.minutesUsed,
          textsUsed: share.textsUsed,
          aiUsedMicros: share.aiUsedMicros || 0,
          conversations: share.conversations,
          /* Of the whole plan — what this employee has taken out of
             the month. These are the figures the dashboard draws, and
             unlike the old per-employee meters they genuinely differ
             between employees, because they are shares of one pot. */
          percentOfPlanMinutes: own.active && own.plan.minutes
            ? pct(share.minutesUsed, own.plan.minutes) : 0,
          percentOfPlanTexts: own.active && own.plan.textReplies
            ? pct(share.textsUsed, own.plan.textReplies) : 0,
          percentOfPlanAi: own.active && own.aiCreditMicros
            ? pct(share.aiUsedMicros || 0, own.aiCreditMicros) : 0,
          /* Of what the business has spent so far — "who is eating the
             month", which is a different and also useful question. */
          percentOfUsedMinutes: pct(share.minutesUsed, own.minutesUsed || 0),
          percentOfUsedTexts: pct(share.textsUsed, own.textsUsed || 0),
          /* What the plan allows, sent so the page can print the real
             counts beside the bars instead of a bare percentage. */
          planMinutes: own.active ? own.plan.minutes : 0,
          planTexts: own.active ? own.plan.textReplies : 0,
          aiCreditMicros: own.aiCreditMicros || 0,
          /* Where the bar is rounded up from something smaller. */
          minutesUnder1: under1(share.minutesUsed, own.active ? own.plan.minutes : 0),
          textsUnder1: under1(share.textsUsed, own.active ? own.plan.textReplies : 0),
          aiUnder1: under1(share.aiUsedMicros || 0, own.aiCreditMicros || 0),
        },
        /* THIS employee's AI as a percentage of its own allowance,
           worked out from the tokens its own conversations actually
           used. The owner asked for it in percent rather than dollars,
           which is also the only form that means anything to them: a
           token price is our problem, "81% of its AI used" is theirs. */
        ai: own.active && own.aiCreditMicros > 0 ? {
          percentUsed: Math.min(100, Math.round((own.aiUsedMicros / own.aiCreditMicros) * 100)),
          exhausted: own.aiLeftMicros <= 0,
        } : null,
        /* THIS employee's AI, in a word. Shown per employee because
           the allowance is per employee: one can have spent its AI for
           the month while another has barely started. */
        aiStatus: !own.active ? 'no_plan'
          : (own.plan.aiIncluded
              ? (own.aiLeftMicros > 0 ? 'working' : 'paused_until_next_month')
              : 'your_own_key'),
        channelsAllowed: own.active
          ? ['whatsapp', 'instagram', 'messenger', 'website', 'phone']
            .filter(ch => plans.channelAllowed(own.plan.id, ch))
          : [],
      };
    }),
    /* A simple health word instead of a dollar figure. She needs to know
       whether it is working, not what it costs us. */
    aiStatus: a.plan.aiIncluded
      ? (a.aiLeftMicros > 0 ? 'working' : 'paused_until_next_month')
      : 'your_own_key',
    channelsAllowed: ['whatsapp', 'instagram', 'messenger', 'website', 'phone']
      .filter(ch => plans.channelAllowed(a.plan.id, ch)),
  });
});

/* Starts payment for a plan. The amount comes from plans.js — never the
   browser — so nobody can post { priceCents: 1 } for a $399 plan. */
router.post('/checkout', requireAuth, async (req, res) => {
  const p = plans.getPlan(String(req.body?.plan || ''));
  if (!p) {
    return res.status(400).json({ error: 'Choose one of the plans on the pricing page.' });
  }

  /* WHICH AI EMPLOYEE THIS PLAN IS FOR.

     A plan belongs to one AI employee, so the purchase names one. It
     must be an employee of the account doing the paying — otherwise an
     order could name somebody else's and change their plan. Left out
     (an older page, or a business with no employee yet), the plan goes
     on the account as it always did, which is what carries a first
     employee once it is created. */
  let forAgentId = null;
  const asked = typeof req.body?.agentId === 'string' ? req.body.agentId.slice(0, 80) : '';
  if (asked) {
    const mine = db.getAgentsForUser(req.userId).find(a => a.id === asked);
    if (!mine) {
      return res.status(404).json({ error: 'That AI employee is not on your account.' });
    }
    forAgentId = mine.id;
  }
  /* Asked of whoever is taking the money, not of one named provider.
     Hard-coded to Safepay, this turned every Paddle deployment's
     checkout button into a 503 that named the wrong product. */
  if (!billingProvider.isConfigured()) {
    return res.status(503).json({
      error: 'Payments are not finished being set up on this site.',
      hint: billingProvider.notConfiguredMessage() + ' See the manual, Part C.',
    });
  }

  /* From THIS request, not from the environment: the customer's session
     lives on the origin their browser is using, and returning them to a
     different one hands them a page with no session in it — which is
     the "paying signs me out" fault. See browserReturnBase. */
  const base = require('../public-url').browserReturnBase(req);
  if (!base) {
    console.error('[plans] No host on the request and no PUBLIC_SITE_URL, so there is nowhere '
      + 'to return the customer after paying.');
    return res.status(503).json({
      error: 'Card payments are not finished being set up on this site.',
      hint: 'Set PUBLIC_SITE_URL to your https domain in Render, then try again.',
      code: 'return_url_unset',
    });
  }
  try {
    /* WHOEVER IS TAKING THE MONEY.

       This used to name Safepay. Safepay refused the account, so it is
       Paddle now — and the next time a provider says no, this line
       does not change again: the seam decides who, the route only
       asks for a checkout. */
    const session = await billingProvider.createPlanCheckout({
      user: db.findUserById(req.userId),
      plan: p,
      agentId: forAgentId,
      /* THE PAGE PADDLE TURNS INTO A PAYMENT LINK.

         Not the page to return to afterwards — Paddle has no hosted
         checkout, so this is the page the customer is SENT TO, with
         ?_ptxn=<transaction> appended, and the form opens because
         Paddle.js is loaded there. This said billing.html, which
         loads no Paddle.js, so the customer landed back where they
         started and nothing opened. */
      redirectUrl: base + '/checkout.html',
      cancelUrl: base + '/pricing.html?cancelled=1',
    });
    /* Remembered so the return journey can be verified.

       Without this, confirming a payment would mean trusting whatever
       tracker the browser sent us — and anyone could post someone
       else's tracker, or their own tracker for a cheaper plan, and be
       granted the expensive one. The pairing of tracker to user and
       plan is decided HERE, before they leave, and the confirm route
       reads it rather than the request. */
    await db.rememberPendingPlanOrder({
      userId: req.userId,
      planId: p.id,
      orderId: session.orderId,
      tracker: session.tracker,
      amountCents: p.priceCents,
      agentId: forAgentId,
    });

    res.json({
      ok: true, checkoutUrl: session.checkoutUrl, plan: p.id, total: plans.priceLabel(p),
      agentId: forAgentId,
      /* Returned so the page can confirm on the way back even if the
         redirect loses its query string. */
      tracker: session.tracker, orderId: session.orderId,
    });
  } catch (err) {
    console.error(`[plans] checkout failed for ${req.userId}: ${err.message}`);

    /* WHY THIS NO LONGER SAYS "TRY AGAIN IN A MOMENT".

       It said that for every failure, including the ones that will
       never come right on their own: no default payment link set, the
       domain not approved, a price id from the wrong environment. The
       server knew exactly which — Paddle names it in a code — wrote it
       to a log nobody was reading, and told the one person who could
       fix it to wait.

       A setting that is wrong is reported as a setting that is wrong,
       with the fix in the sentence. Only a genuine outage is a
       "try again". */
    const fix = paddle.explainFault(err)
      || (['no_paddle_price', 'bad_paddle_price'].includes(err.code) ? err.message : null);
    if (fix) {
      return res.status(400).json({
        error: 'This site cannot take a payment yet — a payment setting needs fixing.',
        hint: fix,
        code: err.paddleCode || err.code || 'payment_setup',
        detail: err.message,
      });
    }
    res.status(502).json({
      error: 'We could not open the payment page. Please try again in a moment.',
      hint: 'If this keeps happening, press "Why is Pay not working?" below — it asks Paddle '
        + 'directly and says what is wrong.',
      detail: err.message,
    });
  }
});

/* =====================================================================
   CONFIRMING A PAYMENT ON THE WAY BACK
   ---------------------------------------------------------------------
   The webhook remains the authority. This exists because a webhook has
   to be configured in the Safepay dashboard before it ever fires, and
   until then a customer could pay, land back on the billing page, and
   find no plan — money gone, account unchanged, and nothing on screen
   to explain it.

   The browser only says WHICH payment to ask about. Safepay's own
   answer decides, the plan and user come from what we wrote down
   before they left, and the grant is keyed on the same marker the
   webhook uses — so whichever arrives first wins and the second is a
   no-op.
===================================================================== */
router.post('/confirm', requireAuth, async (req, res) => {
  const tracker = typeof req.body?.tracker === 'string' ? req.body.tracker.slice(0, 200) : null;
  const orderId = typeof req.body?.orderId === 'string' ? req.body.orderId.slice(0, 200) : null;

  const pending = db.findPendingPlanOrder({ tracker, orderId, userId: req.userId });
  if (!pending) {
    return res.status(404).json({
      error: 'We could not find a payment to check. If you have just paid, give it a moment and reload.',
      code: 'no_pending_order',
    });
  }

  /* IT MUST BELONG TO WHOEVER IS ASKING.

     findPendingPlanOrder can be given a tracker from the request, so
     this is the check that stops one customer confirming another
     customer's payment and being granted their plan. */
  if (pending.userId !== req.userId) {
    return res.status(403).json({ error: 'That payment belongs to a different account.' });
  }

  const p = plans.getPlan(pending.planId);
  if (!p) return res.status(400).json({ error: 'That plan no longer exists. Please contact support.' });

  /* Already granted — by the webhook, or by an earlier reload of this
     page. Report success rather than an error: from the customer's
     point of view it worked, which is the truth. */
  const marker = 'plan_' + pending.orderId;
  if (await db.hasProcessedCheckoutSession(marker)) {
    return res.json({ ok: true, alreadyActive: true, plan: p.id, planName: p.name });
  }

  let status;
  try {
    status = await billingProvider.fetchPaymentStatus({
      orderId: pending.orderId,
      tracker: pending.tracker,
    });
  } catch (err) {
    /* We could not ask. Deliberately NOT granting the plan: the
       webhook will still arrive and do it properly. Saying so is
       better than guessing in either direction. */
    console.warn(`[plans] could not verify ${pending.orderId} with `
      + `${billingProvider.active()}: ${err.message}`);
    return res.status(503).json({
      error: 'We could not confirm the payment just now. If it went through, your plan will switch on shortly.',
      code: 'verify_unavailable',
    });
  }

  if (!status.paid) {
    /* 200 with ok:false, exactly as this answered before the provider
       changed. The billing page retries a few times on this shape,
       because a payment can take a moment to register and telling
       somebody who has just paid that it did not work is the worst
       outcome available. Changing the status code here would have
       sent that retry down the error path instead. */
    return res.json({
      ok: false, paid: false, plan: p.id,
      state: status.status || null,
      error: 'That payment has not been recorded as completed yet.',
    });
  }

  /* Granted in ONE place, shared with the webhook: two routes to the
     same outcome must not disagree, and a plan bought for a named AI
     employee belongs to that employee. */
  const granted = await require('../billing/grant-plan').grantPaidPlan({
    userId: pending.userId,
    planId: p.id,
    orderId: pending.orderId,
    agentId: pending.agentId || null,
  });
  await db.markCheckoutSessionProcessed(marker);
  console.log(`[plans] ${pending.userId} is now on ${p.name} (confirmed on return).`);

  res.json({
    ok: true, paid: true, plan: p.id, planName: p.name,
    agentId: granted ? granted.agentId : null,
    minutes: p.minutes, textReplies: p.textReplies, aiIncluded: p.aiIncluded,
  });
});

module.exports = router;
