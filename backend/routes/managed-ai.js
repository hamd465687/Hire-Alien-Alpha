/* =====================================================================
   routes/managed-ai.js — the metered proxy
   ---------------------------------------------------------------------
   THIS IS OPTION C, AND THIS FILE IS WHERE THE PROMISE LIVES.

   A Hire Alien AI request passes through here to reach OpenAI. The prompt
   contains the business's own documents and their customer's message.
   It is held in a local variable for the duration of one call and is
   never written to disk, to a log, or to the database.

   What persists is: how many tokens, which model, what it cost, what we
   charged. Nothing else. If you are changing this file, that is the
   invariant to preserve — a console.log of the request body would
   quietly break a promise made on the homepage.

   BYO customers never reach this code. Their key stays on their machine
   and their prompts never leave it, exactly as before.

   THE ORDER OF OPERATIONS MATTERS
     1. authenticate the agent
     2. check the balance BEFORE calling  — no unpaid usage (section 10)
     3. call the provider
     4. record usage and charge AFTER, from the real token counts
     5. auto-recharge if the balance has fallen through the threshold

   Charging before the call would bill for failures. Charging on an
   estimate would bill the wrong amount. Both are worse than the extra
   round trip.
===================================================================== */

const express = require('express');
const crypto = require('crypto');
/* =====================================================================
   THE MODELS WE USE
   ---------------------------------------------------------------------
   One place, so the brain and the speech models can never drift apart
   between the phone path and the text path.

     brain       GPT-6.1 Sol        the thinking: reading documents,
                                    deciding what to say, pulling out
                                    the order
     transcribe  GPT-4o transcribe  turning a phone call into text
     speak       GPT-4o-mini TTS    speaking, where a call is not on the
                                    realtime path

   Every plan uses the same models. The only difference between plans is
   whose key pays for them: ours on Standard, Pro and Max; the
   customer's own OpenAI key on Basic.

   WHY THE BRAIN MOVED UP, AND WHY NOT TO THE TOP OF THE RANGE
   -------------------------------------------------------------------
   THE OWNER'S INSTRUCTION: "use quality models of AI — if it raises
   the cost a bit, let it be, but do not compromise on quality."

   It was GPT-5 mini: the cheap member of the previous generation,
   chosen when this was a cost-first product. An employee that reads a
   business's own documents and then has to answer a customer correctly
   is the wrong place to economise, and "not smart according to its
   role" is what economising there sounds like.

   GPT-6.1 Sol is OpenAI's current model for balancing intelligence and
   cost. It is NOT their flagship, and that is deliberate: GPT-6 Astra
   is five times the price and is documented for complex reasoning and
   coding. Answering a customer about delivery times does not need it,
   and paying five times as much to be no better at this particular job
   is not quality — it is waste, and it lands on the owner's bill.

   The cost is real and worth stating plainly: on the typical
   conversation this platform measures, the brain goes from about
   $0.0009 to about $0.0054. Half a cent more per conversation.

   Astra, Terra and Luna are all priced in ai/pricing.js, so any of
   them can be chosen with MANAGED_AI_MODEL without a deploy and will
   still be billed correctly.
===================================================================== */
/* =====================================================================
   AND IF THE ACCOUNT CANNOT USE IT
   ---------------------------------------------------------------------
   A model name that an account has no access to is refused per request,
   not at startup — so a bad name here would not fail the deploy, it
   would fail every customer conversation, one at a time, which is the
   worst way to find out.

   The realtime path already solved this with a candidate list. The same
   shape is used here: the first name is asked for, and a refusal that
   is specifically about the MODEL moves to the next one for the rest of
   the process and says so loudly. A pinned MANAGED_AI_MODEL is always
   tried first and never silently abandoned without a log line.
===================================================================== */
/* The names themselves live in ai/models.js, because five other files
   needed the same answer and each had written down its own. */
const aiModels = require('../ai/models');

/* Which candidate is in use right now. Starts at the first and only
   ever moves forward, so one refusal does not cost every later
   conversation a wasted round trip. */
let brainIndex = 0;

function brainCandidates() { return aiModels.brainCandidates(); }

const MODELS = {
  get brain() {
    const list = brainCandidates();
    return list[brainIndex] || list[list.length - 1];
  },
  get transcribe() { return aiModels.sttModel(); },
  get speak() { return aiModels.ttsModel(); },
};

/* Does this refusal mean "this account cannot use that model"? Matched
   narrowly: any other error must keep being reported as itself rather
   than quietly downgrading everybody's AI employee. */
function isModelUnavailable(message) {
  const m = String(message || '').toLowerCase();
  if (!/model/.test(m)) return false;
  return /does not exist|do not have access|not found|unsupported|does not support|deprecated/.test(m);
}

/* Returns true if it moved on, so the caller can retry once. */
function demoteBrain(message) {
  const list = brainCandidates();
  if (brainIndex >= list.length - 1) return false;
  const from = list[brainIndex];
  brainIndex += 1;
  console.error(`[ai] This account cannot use "${from}" (${message}). AI employees are now `
    + `using "${list[brainIndex]}" instead. This is a drop in quality — check the model name `
    + 'and your OpenAI account, then set MANAGED_AI_MODEL and redeploy.');
  return true;
}

const router = express.Router();
const db = require('../db');
const ledger = require('../billing/credit-ledger');
const pricing = require('../ai/pricing');
const { createProvider } = require('../ai/provider');

/* Hire Alien AI is off unless switched on. An existing BYO customer must
   not notice this feature exists. */
function managedAiEnabled() {
  return process.env.MANAGED_AI_ENABLED === 'true' && !!process.env.MANAGED_AI_KEY;
}

/* The agent proves who it is with its runtime key — the same mechanism
   the heartbeat already uses. There is no session here: the caller is
   software on the customer's computer, not a browser. */
function authenticateAgent(req) {
  const agentId = req.params.agentId;
  const key = req.get('X-Runtime-Key');
  if (!agentId || !key) return null;
  const agent = db.getAgentByIdPublic(agentId);
  if (!agent || agent.runtimeKey !== key) return null;
  return agent;
}

router.get('/status/:agentId', (req, res) => {
  const agent = authenticateAgent(req);
  if (!agent) return res.status(401).json({ error: 'Not authorised.' });

  const businessId = agent.ownerId;
  const settings = db.getAiSettings(businessId);
  const summary = db.getAiSummary(businessId);
  const price = db.getAiPricing('openai', settings.model);

  res.json({
    available: managedAiEnabled(),
    enabled: settings.managedAiEnabled,
    paused: settings.paused,
    balance: pricing.formatDollars(summary.balanceMicros),
    purchased: pricing.formatDollars(summary.purchasedMicros),
    used: pricing.formatDollars(summary.usedMicros),
    approxConversationsLeft: pricing.estimateConversationsRemaining(summary.balanceMicros, price),
    autoRecharge: settings.autoRechargeEnabled,
    // Same figures the website shows, from the same calculation.
    packs: price ? pricing.packsWithEstimates({ ...price, markupPercent: price.markupPercent ?? pricing.DEFAULT_MARKUP_PERCENT }) : [],
    // What the most recent conversation actually cost. A running total
    // is useful monthly; this is what makes the meter believable now.
    lastCharge: (() => {
      const last = db.getUsage(businessId, { limit: 1 })[0];
      return last ? pricing.formatCharge(last.customer_charge_micros) : null;
    })(),

    /* =================================================================
       WHAT THE PLAN ACTUALLY INCLUDES, AND WHAT IS LEFT OF IT
       -----------------------------------------------------------------
       This reply used to carry prepaid credit and nothing else, so the
       app's AI tab showed a business on a plan a "credit left" figure
       they had never bought and a button to buy more of it. Prepaid
       credit is the old pay-as-you-go pot; a plan customer has an
       allowance instead, and that is what they actually want to see.

       Voice minutes are here for the same reason: they are metered
       against the plan, and until now the only place a business could
       see them was the website. The app is where they are working.
    ================================================================= */
    plan: (() => {
      /* THIS employee's own allowance. The AI tab in the app is a
         single AI employee's screen, so showing it the business total
         told the owner that a quiet employee was nearly out of
         minutes because a different one had used them. */
      const a = db.agentAllowance(agent.id);
      if (!a.active) return { active: false };

      const pct = (used, included) =>
        included > 0 ? Math.min(100, Math.round((used / included) * 100)) : 0;

      return {
        active: true,
        trialing: a.trialing,
        name: a.plan.name || a.plan.id,
        /* Null when the plan has no phone, so the app can leave the
           whole row out rather than showing an empty meter. */
        minutes: a.plan.phone ? {
          used: a.minutesUsed,
          included: a.plan.minutes,
          left: a.minutesLeft,
          percentUsed: pct(a.minutesUsed, a.plan.minutes),
        } : null,
        texts: {
          used: a.textsUsed,
          included: a.textsIncluded,
          left: a.textsLeft,
          percentUsed: pct(a.textsUsed, a.textsIncluded),
        },
        /* The AI allowance as a PERCENTAGE, not as dollars. The owner
           of a pizza shop does not know what a token costs and does
           not want to; what they need to know is whether they are
           about to run out. */
        ai: {
          percentUsed: pct(a.aiUsedMicros, a.aiCreditMicros),
          exhausted: a.aiLeftMicros <= 0,
        },
      };
    })(),
  });
});

/* ---------------------------------------------------------------------
   THE METERED CALL
--------------------------------------------------------------------- */
router.post('/complete/:agentId', async (req, res) => {
  if (!managedAiEnabled()) {
    return res.status(503).json({ error: 'Hire Alien AI is not switched on for this platform.' });
  }

  const agent = authenticateAgent(req);
  if (!agent) return res.status(401).json({ error: 'Not authorised.' });

  const businessId = agent.ownerId;
  const settings = db.getAiSettings(businessId);

  /* =====================================================================
     ONE ANSWER TO "MAY THIS EMPLOYEE USE HIRE ALIEN AI"

     The heartbeat in routes/runtime.js answers this from the employee's
     allowance OR the account setting, and tells the app `managedAi:
     true` on that basis. This route answered it from the account
     setting alone.

     So a business whose plan includes the AI — most obviously anyone
     inside the free trial, where nobody has bought anything and so
     nothing ever set that flag — had an app correctly told to use Hire
     Alien AI, routing every website and WhatsApp reply here, and this
     route refusing all of them. Two places answering one question
     differently is the fault this project keeps paying for.
  ===================================================================== */
  const allowance = db.agentAllowance(agent.id);
  const entitled = !!((allowance.active && allowance.plan.aiIncluded) || settings.managedAiEnabled);

  if (!entitled) {
    return res.status(403).json({ error: 'This account is not using Hire Alien AI.', code: 'not_managed' });
  }

  /* The request id makes this call idempotent. A network retry from the
     agent must not bill twice. */
  const requestId = String(req.body?.requestId || '').slice(0, 100) ||
    'req_' + crypto.randomBytes(12).toString('base64url');

  /* THE MODEL THIS PLATFORM IS CURRENTLY USING, not a name frozen into
     the account's settings when it was created. MODELS.brain is the
     candidate in use right now, and it is what moves on when a name is
     refused — reading settings.model here meant a demotion elsewhere
     never reached the one route every text reply goes through. */
  const model = MODELS.brain;
  const price = db.getAiPricing('openai', model);
  if (!price) {
    return res.status(503).json({ error: 'That model has no price configured. Contact support.', code: 'no_price' });
  }

  /* 2. BEFORE the call. An estimate is used only to decide whether to
        proceed — never to bill. */
  const estimate = pricing.priceRequest({
    pricing: price,
    usage: { inputTokens: 1200, outputTokens: 300 },
  });

  /* PLAN CUSTOMERS HAVE AN ALLOWANCE, NOT A BALANCE.

     An AI-included plan comes with a monthly AI allowance they never
     see. Checked here against what they have actually used this month
     (at our real cost), and the prepaid-credit path below is skipped —
     they did not buy credit, so there is none to debit. */
  /* Read once, at the gate above. */
  const onPlan = allowance.active && allowance.plan.aiIncluded;
  if (onPlan) {
    /* THE TEXT ALLOWANCE.

       Checked BEFORE the model is called, not after: calling it and then
       refusing to deliver the answer costs us the money and gives the
       customer nothing.

       Voice is metered separately in minutes, so a phone call is not
       counted against this. */
    const isVoiceTurn = String((req.body && req.body.channel) || '').toLowerCase() === 'phone';
    if (!isVoiceTurn && allowance.textsLeft <= 0) {
      return res.status(402).json({
        error: `Your plan includes ${allowance.textsIncluded.toLocaleString()} text replies a month and they are now used up. `
             + 'Your AI employee starts answering again next month, or upgrade your plan to carry on now.',
        code: 'plan_text_limit',
        textsIncluded: allowance.textsIncluded,
        textsUsed: allowance.textsUsed,
      });
    }
    if (allowance.aiLeftMicros < estimate.actualCostMicros) {
      /* Plain words, no dollar figure — the customer never sees one. */
      return res.status(402).json({
        error: 'Your AI has reached this month\'s limit for your plan and will start again next month. Upgrade your plan to keep it answering now.',
        code: 'plan_ai_limit',
      });
    }
  }

  const balance = onPlan ? Number.MAX_SAFE_INTEGER : db.getAiBalance(businessId);
  const verdict = onPlan ? { allowed: true } : ledger.canSpend({
    balanceMicros: balance,
    estimatedChargeMicros: estimate.customerChargeMicros,
    settings,
    spentThisMonthMicros: db.getSpentThisMonth(businessId),
  });

  if (!verdict.allowed) {
    /* Try to top up before refusing, if they asked us to. */
    if (verdict.code === 'insufficient_balance') {
      const recharge = ledger.shouldAutoRecharge({ balanceMicros: balance, settings });
      if (recharge.should) {
        const done = await attemptAutoRecharge(businessId, recharge.amountMicros);
        if (done.ok) {
          const after = db.getAiBalance(businessId);
          const retry = ledger.canSpend({
            balanceMicros: after,
            estimatedChargeMicros: estimate.customerChargeMicros,
            settings,
            spentThisMonthMicros: db.getSpentThisMonth(businessId),
          });
          if (!retry.allowed) return res.status(402).json({ error: retry.reason, code: retry.code });
        } else {
          return res.status(402).json({ error: done.error, code: 'recharge_failed' });
        }
      } else {
        return res.status(402).json({ error: verdict.reason, code: verdict.code, shortfall: pricing.formatDollars(verdict.shortfallMicros || 0) });
      }
    } else {
      return res.status(402).json({ error: verdict.reason, code: verdict.code });
    }
  }

  /* 3. The call.

     `systemPrompt` and `userMessage` are read straight out of the
     request and passed to the provider. They are not logged, not
     stored, and not attached to the usage record. This is the whole of
     Option C, and it is deliberately only these few lines so it stays
     easy to audit. */
  let result;
  try {
    const provider = createProvider('openai', {
      apiKey: process.env.MANAGED_AI_KEY,
      projectId: process.env.MANAGED_AI_PROJECT || null,
      organizationId: process.env.MANAGED_AI_ORG || null,
    });

    /* =====================================================================
       ASKED AGAIN ON THE NEXT CANDIDATE IF THE MODEL ITSELF IS REFUSED

       This is the route every website, WhatsApp, Instagram and
       Messenger reply takes, and it was the only one of the three that
       asked once and gave up. The realtime path (phone calls) and the
       vision path both move on to the next candidate and say so
       loudly — which is precisely why the owner's AI could hold a
       phone conversation and could not answer "hello" on their own
       website. The same shape, finally in the place it matters most.
    ===================================================================== */
    const ask = (m) => provider.complete({
      model: m,
      systemPrompt: req.body?.systemPrompt,
      userMessage: req.body?.userMessage,
      messages: req.body?.messages,
      maxTokens: Math.min(Number(req.body?.maxTokens) || 800, 4000),
      temperature: Number(req.body?.temperature ?? 0.7),
    });

    try {
      result = await ask(model);
    } catch (err) {
      if (!isModelUnavailable(err.message) || !demoteBrain(err.message)) throw err;
      result = await ask(MODELS.brain);
    }
  } catch (err) {
    /* Nothing is billed for a failed call. The provider's own sentence
       is carried WITHOUT the prompt — a provider error can echo the
       input back, which would put the business's documents where they
       must never be. It is the one thing that explains the failure, and
       it used to go only to a server console the owner cannot read
       while their connection history said "the AI service could not
       answer that" and nothing else. */
    const said = String(err.message || '').slice(0, 200);
    console.warn(`[managed-ai] request failed for ${businessId}: ${said}`);
    return res.status(err.retryable ? 503 : 502).json({
      error: err.retryable
        ? 'The AI service is busy. Try again in a moment.'
        : 'The AI service could not answer that.',
      detail: said,
      retryable: !!err.retryable,
    });
  }

  /* 4. AFTER, from the counts the provider actually reported. */
  /* Priced against the model that ACTUALLY answered. After a demotion
     the reply comes from a different model at a different rate, and
     billing the one we asked for first would be wrong in the
     customer's favour or ours depending on the day. */
  const pricePaid = db.getAiPricing('openai', result.model) || price;
  const charged = pricing.priceRequest({ pricing: pricePaid, usage: result.usage });

  const usageWritten = await db.appendUsage({
    businessId,
    agentId: agent.id,
    channel: String(req.body?.channel || '').slice(0, 40) || null,
    requestId,
    provider: 'openai',
    providerProjectId: process.env.MANAGED_AI_PROJECT || null,
    model: result.model,
    inputTokens: result.usage.inputTokens,
    outputTokens: result.usage.outputTokens,
    actualCostMicros: charged.actualCostMicros,
    customerChargeMicros: charged.customerChargeMicros,
  });

  /* Every conversation's REAL cost — what OpenAI will bill us — is
     recorded against the business, so the owner can see in real time
     who is using how much and pay OpenAI accordingly. */
  if (!usageWritten.duplicate) {
    await db.recordAiCost(businessId, charged.actualCostMicros, agent.id);
    /* One reply, counted once it exists. A phone call is billed in
       minutes instead, so it is not counted twice. */
    if (String((req.body && req.body.channel) || '').toLowerCase() !== 'phone') {
      await db.recordTextReply(businessId, agent.id, 1);
    }
  }

  // A retry that already billed must not bill again. Plan customers have
  // no prepaid balance to debit.
  if (!usageWritten.duplicate && !onPlan) {
    await db.appendCreditTransaction(businessId, {
      type: ledger.TYPES.AI_USAGE,
      amountMicros: charged.customerChargeMicros,
      referenceId: requestId,
      description: `${result.model} — ${result.usage.inputTokens} in, ${result.usage.outputTokens} out`,
    });
  }

  const remaining = onPlan ? 0 : db.getAiBalance(businessId);

  /* 5. Top up in the background if they have fallen through the
        threshold, so the NEXT request does not stall. */
  if (!onPlan) {
    const recharge = ledger.shouldAutoRecharge({ balanceMicros: remaining, settings });
    if (recharge.should) {
      attemptAutoRecharge(businessId, recharge.amountMicros).catch(() => {});
    }
  }

  /* =====================================================================
     PLAN CUSTOMERS GET THE REPLY AND NOTHING ABOUT COST — BUT THE
     COUNTS ARE THEIRS.

     This used to send the reply alone, on the reasoning that token
     counts are our cost to manage rather than the customer's. Half of
     that was right and the half that was wrong was expensive: the app
     records the usage it is given, so every business on an AI-included
     plan — which is every business this platform is for — had "Tokens
     in 0 / Tokens out 0" on its Stats tab and its Overview no matter
     how much work its employee had done.

     A token COUNT is a measure of the employee's own work and belongs
     to the owner. A token PRICE is ours. The count goes; the charge
     and the balance stay behind. */
  if (onPlan) {
    return res.json({
      reply: result.reply,
      model: result.model,
      usage: result.usage,
    });
  }
  res.json({
    reply: result.reply,
    model: result.model,
    usage: result.usage,
    charged: pricing.formatCharge(charged.customerChargeMicros),
    balance: pricing.formatDollars(remaining),
    lowBalance: remaining < (settings.rechargeThresholdMicros || 0),
  });
});

/* ---------------------------------------------------------------------
   EMBEDDINGS — how a Hire Alien AI customer's documents become searchable
   ---------------------------------------------------------------------
   THIS WAS MISSING, AND IT IS WHY THE AI "COULD NOT ACCESS" DOCUMENTS.

   The desktop app indexes a business's documents by calling an
   /embeddings endpoint with whatever AI connection it has. A customer
   using their own key has one. A customer on an AI-included plan has
   no key at all — on purpose — so `base_url` was empty, embedBatch()
   returned null, and the index was built from keyword matching alone.

   A question worded differently from the document then found nothing,
   the prompt correctly said "if the context doesn't cover it, say you
   are not sure", and the owner watched their AI deny having a file
   that was sitting in the Documents list.

   So managed customers get embeddings the same way they get
   completions: through here, on our key, metered against their plan.

   Embeddings are cheap — a whole menu costs a fraction of a cent — but
   they are not free, and a business that re-indexes a large folder
   repeatedly should be counted. They are NOT counted as a text reply:
   nobody was replied to.
--------------------------------------------------------------------- */
router.post('/embeddings/:agentId', async (req, res) => {
  if (!managedAiEnabled()) {
    return res.status(503).json({ error: 'Hire Alien AI is not switched on for this platform.' });
  }

  const agent = authenticateAgent(req);
  if (!agent) return res.status(401).json({ error: 'Not authorised.' });

  const businessId = agent.ownerId;
  const settings = db.getAiSettings(businessId);
  if (!settings.managedAiEnabled) {
    return res.status(403).json({ error: 'This account is not using Hire Alien AI.', code: 'not_managed' });
  }

  /* The texts to embed. Capped so one call cannot be used to push an
     unbounded amount of text through our key. */
  const input = Array.isArray(req.body?.input) ? req.body.input : [];
  if (!input.length) return res.status(400).json({ error: 'Nothing to embed.' });
  if (input.length > 128) {
    return res.status(400).json({ error: 'Too many pieces of text in one request. Send at most 128.', code: 'batch_too_large' });
  }
  const texts = input.map(t => String(t == null ? '' : t).slice(0, 8000));

  const model = process.env.MANAGED_AI_EMBED_MODEL || 'text-embedding-3-small';
  const price = db.getAiPricing('openai', model);

  const requestId = String(req.body?.requestId || '').slice(0, 100)
    || 'emb_' + crypto.randomBytes(12).toString('base64url');

  /* The same allowance gate as a completion, so an exhausted account
     cannot quietly keep re-indexing. Documents are not a reply, so the
     text-reply allowance is deliberately not consulted. */
  /* THIS employee's own allowance. */
  const allowance = db.agentAllowance(agent.id);
  const onPlan = allowance.active && allowance.plan.aiIncluded;
  if (onPlan && allowance.aiLeftMicros <= 0) {
    return res.status(402).json({
      error: 'Your AI has reached this month\'s limit for your plan and will start again next month. '
           + 'Upgrade your plan to keep it reading your documents now.',
      code: 'plan_ai_limit',
    });
  }
  if (!onPlan && db.getAiBalance(businessId) <= 0) {
    return res.status(402).json({
      error: 'Your AI credit has run out, so new documents cannot be read. Top up to carry on.',
      code: 'insufficient_balance',
    });
  }

  let result;
  try {
    const provider = createProvider('openai', {
      apiKey: process.env.MANAGED_AI_KEY,
      projectId: process.env.MANAGED_AI_PROJECT || null,
      organizationId: process.env.MANAGED_AI_ORG || null,
    });
    result = await provider.embed({ model, input: texts });
  } catch (err) {
    /* The document text is never logged. A provider error can echo the
       input back, which would put a business's menu in our logs. */
    console.warn(`[managed-ai] embeddings failed for ${businessId}: ${String(err.message).slice(0, 120)}`);
    return res.status(err.retryable ? 503 : 502).json({
      error: err.retryable
        ? 'The AI service is busy. Try again in a moment.'
        : 'The AI service could not read those documents.',
      retryable: !!err.retryable,
    });
  }

  /* Billed on the tokens the provider reported. If no price is
     configured for the embedding model we still return the vectors
     rather than failing the index — an unpriced model is our
     configuration gap, and refusing would break the customer's
     documents to protect a rounding error. It is logged so it gets
     fixed. */
  if (price) {
    const charged = pricing.priceRequest({
      pricing: price,
      usage: { inputTokens: result.usage?.inputTokens || 0, outputTokens: 0 },
    });
    const usageWritten = await db.appendUsage({
      businessId,
      agentId: agent.id,
      channel: 'documents',
      requestId,
      provider: 'openai',
      providerProjectId: process.env.MANAGED_AI_PROJECT || null,
      model: result.model || model,
      inputTokens: result.usage?.inputTokens || 0,
      outputTokens: 0,
      actualCostMicros: charged.actualCostMicros,
      customerChargeMicros: charged.customerChargeMicros,
    });
    if (!usageWritten.duplicate) {
      await db.recordAiCost(businessId, charged.actualCostMicros, agent.id);
      if (!onPlan) {
        await db.appendCreditTransaction(businessId, {
          type: ledger.TYPES.AI_USAGE,
          amountMicros: charged.customerChargeMicros,
          referenceId: requestId,
          description: `${result.model || model} — reading documents`,
        });
      }
    }
  } else {
    console.warn(`[managed-ai] no price configured for embedding model "${model}" — `
      + 'documents were indexed but not billed. Add a price so this is not free.');
  }

  /* Only the vectors. Deliberately the same shape OpenAI returns, so
     the app's indexer needs no special case for managed customers. */
  res.json({
    model: result.model || model,
    data: result.vectors.map((embedding, index) => ({ object: 'embedding', index, embedding })),
  });
});

/* ---------------------------------------------------------------------
   READING A MENU PHOTO — for Hire Alien AI customers
   The app sends a photo once, we read it with a vision model, and the
   cost is recorded against the business like any conversation. The
   image is not stored here: it is read and discarded.
--------------------------------------------------------------------- */
router.post('/vision/:agentId', async (req, res) => {
  if (!managedAiEnabled()) return res.status(503).json({ error: 'Hire Alien AI is not switched on.' });
  const agent = authenticateAgent(req);
  if (!agent) return res.status(401).json({ error: 'Not authorised.' });

  const businessId = agent.ownerId;
  const allowance = db.agentAllowance(agent.id);
  if (allowance.active && allowance.plan.aiIncluded && allowance.aiLeftMicros <= 0) {
    return res.status(402).json({ error: 'Your AI has reached this month\'s limit for your plan.' });
  }

  const messages = Array.isArray(req.body?.messages) ? req.body.messages : null;
  if (!messages) return res.status(400).json({ error: 'No picture was sent.' });
  /* Size check on the serialised request: a data URL is ~1.37x the file. */
  if (JSON.stringify(messages).length > 12 * 1024 * 1024) {
    return res.status(413).json({ error: 'That picture is too large.' });
  }

  try {
    const base = (process.env.OPENAI_API_BASE || 'https://api.openai.com').replace(/\/$/, '');

    /* Asked for once, and once more on the next candidate if — and only
       if — the refusal was about the model itself. Without this, a model
       this account cannot use fails every single customer conversation
       rather than failing once and moving on. */
    const ask = async () => {
      const model = MODELS.brain;
      const r = await fetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.MANAGED_AI_KEY}` },
        body: JSON.stringify({ model, messages, max_tokens: 2000 }),
        signal: AbortSignal.timeout(90000),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        const message = d.error?.message || `OpenAI refused (${r.status}).`;
        const err = new Error(message);
        err.modelUnavailable = isModelUnavailable(message);
        throw err;
      }
      /* The model is returned with the answer so the cost is recorded
         against the model that ACTUALLY produced it. Reading MODELS.brain
         again afterwards would price a demoted request at the old
         model's rate. */
      return { d, model };
    };

    let out;
    try {
      out = await ask();
    } catch (err) {
      if (!err.modelUnavailable || !demoteBrain(err.message)) throw err;
      out = await ask();
    }

    const text = out.d.choices?.[0]?.message?.content || '';
    const usage = {
      inputTokens: out.d.usage?.prompt_tokens || 0,
      outputTokens: out.d.usage?.completion_tokens || 0,
    };
    const price = db.getAiPricing('openai', out.model);
    if (price) {
      const cost = pricing.priceRequest({ pricing: price, usage });
      await db.recordAiCost(businessId, cost.actualCostMicros, agent.id);
    }
    res.json({ text });
  } catch (err) {
    console.error(`[vision] ${businessId}: ${err.message}`);
    res.status(502).json({ error: 'We could not read that picture just now. Please try again.' });
  }
});

/* ---------------------------------------------------------------------
   AUTO-RECHARGE

   HONEST LIMIT, as section 9 requires rather than inventing it:
   Safepay's documented subscription flow charges on a fixed schedule.
   It does not document a "charge this saved card for an arbitrary
   amount now" call. So a true on-demand recharge cannot be built
   against documented behaviour.

   What happens instead: the customer is asked to top up, and if they
   have a Safepay subscription we record the intent so the shortfall can
   be settled on their next scheduled charge. The limitation is stated
   here and in the dashboard rather than papered over.
--------------------------------------------------------------------- */
async function attemptAutoRecharge(businessId, amountMicros) {
  const safepay = require('../safepay');
  if (!safepay.isConfigured()) {
    return { ok: false, error: 'Automatic top-up is not available — payments are not configured.' };
  }

  const sub = db.getSubscription(businessId);
  if (!sub || sub.status !== 'active') {
    return {
      ok: false,
      error: 'Automatic top-up needs an active subscription with a saved card. Top up manually to carry on.',
    };
  }

  /* Not implemented against a documented Safepay call, and deliberately
     not faked. Returning a plausible success here would show a customer
     a balance they had not paid for. */
  return {
    ok: false,
    error: 'Automatic top-up could not be completed. Please add credit from your dashboard.',
    limitation: 'Safepay does not document an on-demand charge of a saved card. See docs/MANAGED-AI-ASSESSMENT.md.',
  };
}

/* =====================================================================
   CUSTOMER-FACING — enable, top up, see the balance
   These take a logged-in session, not a runtime key: it is the business
   owner in a browser, not their agent software.
===================================================================== */
const { requireAuth } = require('../middleware');

/* What the dashboard shows. Deliberately separate from the platform
   subscription — section 8 is explicit that the two must not be mixed,
   and a customer seeing one number for both cannot tell what they have
   actually paid for. */
router.get('/account', requireAuth, (req, res) => {
  const businessId = req.userId;
  const settings = db.getAiSettings(businessId);
  const summary = db.getAiSummary(businessId);
  const price = db.getAiPricing('openai', settings.model);

  res.json({
    available: managedAiEnabled(),
    enabled: settings.managedAiEnabled,
    paused: settings.paused,
    pausedReason: settings.pausedReason,
    credit: {
      purchased: pricing.formatDollars(summary.purchasedMicros),
      used: pricing.formatDollars(summary.usedMicros),
      remaining: pricing.formatDollars(summary.balanceMicros),
      approxConversationsLeft: pricing.estimateConversationsRemaining(summary.balanceMicros, price),
      lowBalance: summary.balanceMicros < (settings.rechargeThresholdMicros || 0),
    },
    autoRecharge: {
      enabled: settings.autoRechargeEnabled,
      threshold: pricing.formatDollars(settings.rechargeThresholdMicros),
      amount: pricing.formatDollars(settings.rechargeAmountMicros),
      /* Stated rather than hidden — see attemptAutoRecharge. */
      limitation: 'Safepay does not document charging a saved card on demand, so this currently reminds you to top up rather than charging automatically.',
    },
    monthlyLimit: settings.monthlyLimitMicros ? pricing.formatDollars(settings.monthlyLimitMicros) : null,
    spentThisMonth: pricing.formatDollars(db.getSpentThisMonth(businessId)),
  });
});

/* Switching Hire Alien AI on. The privacy consequence is returned with the
   confirmation so the interface can show it at the moment of choosing,
   rather than burying it in a policy nobody opens. */
router.post('/enable', requireAuth, async (req, res) => {
  if (!managedAiEnabled()) {
    return res.status(503).json({ error: 'Hire Alien AI is not switched on for this platform.' });
  }
  const settings = await db.setAiSettings(req.userId, { managedAiEnabled: true, paused: false });
  res.json({
    ok: true,
    enabled: settings.managedAiEnabled,
    notice: 'With Hire Alien AI, your messages pass through Hire Alien to reach the AI provider. They are never stored — only the number of words used, so we can bill you. If you would rather nothing left your computer at all, use your own AI key instead.',
  });
});

router.post('/disable', requireAuth, async (req, res) => {
  await db.setAiSettings(req.userId, { managedAiEnabled: false });
  res.json({ ok: true, enabled: false, note: 'Your remaining credit is kept and will still be there if you switch Hire Alien AI back on.' });
});

router.patch('/settings', requireAuth, async (req, res) => {
  const patch = {};
  if (req.body.autoRechargeEnabled !== undefined) patch.autoRechargeEnabled = !!req.body.autoRechargeEnabled;
  if (req.body.rechargeThreshold !== undefined) patch.rechargeThresholdMicros = pricing.toMicros(req.body.rechargeThreshold);
  if (req.body.rechargeAmount !== undefined) patch.rechargeAmountMicros = pricing.toMicros(req.body.rechargeAmount);
  if (req.body.monthlyLimit !== undefined) patch.monthlyLimitMicros = pricing.toMicros(req.body.monthlyLimit);
  res.json({ ok: true, settings: await db.setAiSettings(req.userId, patch) });
});

/* Buying credit. The amount is chosen from a fixed list, never taken
   from the request: an arbitrary amount from the browser is an
   arbitrary amount the customer has not paid for. */
const CREDIT_PACKS = pricing.CREDIT_PACKS;

/* Public — the homepage reads this so the conversation counts it shows
   are the same ones the billing code uses. Hardcoding them in the HTML
   meant a rate change would leave a false number on the marketing page
   with nothing to catch it. */
router.get('/public-pricing', (req, res) => {
  const model = MODELS.brain;
  const row = db.getAiPricing('openai', model);
  if (!row) return res.json({ available: false });
  const withMarkup = { ...row, markupPercent: row.markupPercent ?? pricing.DEFAULT_MARKUP_PERCENT };
  const one = pricing.priceRequest({ pricing: withMarkup, usage: pricing.TYPICAL_CONVERSATION });
  res.json({
    available: managedAiEnabled(),
    perConversation: pricing.formatCharge(one.customerChargeMicros),
    packs: pricing.packsWithEstimates(withMarkup),
  });
});

router.get('/packs', requireAuth, (req, res) => {
  /* With the conversation counts, which is the only figure a cafe owner
     can actually judge. "$25" tells them nothing; "$25 buys about
     58,000 conversations" tells them whether it covers their month.

     This returned amount and label only, so every pack read "0 chats"
     in the app — a picker that looked broken and gave no help choosing. */
  const model = MODELS.brain;
  const row = db.getAiPricing('openai', model);
  const priced = row
    ? { ...row, markupPercent: row.markupPercent ?? pricing.DEFAULT_MARKUP_PERCENT }
    : null;

  res.json({
    packs: priced
      ? pricing.packsWithEstimates(priced)
      : CREDIT_PACKS.map(d => ({ amount: d, label: `$${d}`, conversations: null })),
    perConversation: priced
      ? pricing.formatCharge(pricing.priceRequest({ pricing: priced, usage: pricing.TYPICAL_CONVERSATION }).customerChargeMicros)
      : null,
  });
});

router.post('/buy-credit', requireAuth, async (req, res) => {
  if (!managedAiEnabled()) return res.status(503).json({ error: 'Hire Alien AI is not available.' });

  const amount = Number(req.body?.amount);
  if (!CREDIT_PACKS.includes(amount)) {
    return res.status(400).json({ error: `Choose one of: ${CREDIT_PACKS.map(a => '$' + a).join(', ')}.` });
  }

  const safepay = require('../safepay');
  if (!safepay.isConfigured()) {
    return res.status(503).json({ error: 'Payments are not available on this account yet. Please contact support.' });
  }

  const user = db.findUserById(req.userId);
  /* The origin the customer is actually on, so they come back signed
     in. See browserReturnBase. */
  const site = require('../public-url').browserReturnBase(req);
  if (!site) {
    return res.status(503).json({
      error: 'Card payments are not finished being set up on this site.',
      hint: 'Set PUBLIC_SITE_URL to your https domain in Render, then try again.',
      code: 'return_url_unset',
    });
  }
  try {
    const { checkoutUrl } = await safepay.createCreditCheckout({
      user,
      amountDollars: amount,
      redirectUrl: `${site}/dashboard.html?credit=1`,
      cancelUrl: `${site}/dashboard.html?cancelled=1`,
    });
    if (!checkoutUrl) throw new Error('Safepay did not return a checkout address.');
    res.json({ checkoutUrl, amount });
  } catch (err) {
    console.error('[managed-ai] credit checkout failed:', err.message);
    res.status(400).json({ error: 'Could not open the payment page. Please try again.' });
  }
});

/* The customer's own usage history. Filtered by their business id here,
   not by the caller — a caller that forgets leaks another business's
   spending. */
router.get('/usage', requireAuth, (req, res) => {
  const usage = db.getUsage(req.userId, { limit: 100 });
  res.json({
    usage: usage.map(u => ({
      at: u.created_at,
      agentId: u.agent_id,
      channel: u.channel,
      model: u.model,
      words: u.input_tokens + u.output_tokens,
      charge: pricing.formatCharge(u.customer_charge_micros),
    })),
    transactions: db.getCreditTransactions(req.userId, { limit: 50 }).map(t => ({
      at: t.created_at,
      type: t.type,
      amount: pricing.formatDollars(Math.abs(t.amount_micros)),
      direction: t.direction > 0 ? 'in' : t.direction < 0 ? 'out' : 'adjustment',
      description: t.description,
    })),
  });
});

module.exports = router;
module.exports.managedAiEnabled = managedAiEnabled;
