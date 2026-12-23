/* =====================================================================
   plans.js — the six plans, in one place
   ---------------------------------------------------------------------
   Everything that depends on a plan asks this file: the pricing page,
   the checkout amount, the webhook that grants it, which channels a
   customer may connect, how many phone minutes they get, and how much
   AI credit sits behind the scenes.

   One file, so a price can never be advertised as one number and
   charged as another.

   WHY THE AI CREDIT IS HIDDEN FROM CUSTOMERS

   Most small businesses do not know what "AI credit" is and should not
   have to. A cafe owner wants the thing to answer the phone; asking her
   to budget tokens is asking her to learn our job. So the AI plans say
   "AI included" and the credit figure lives only here and in the owner's
   admin panel, where it matters for paying OpenAI.

   MONEY IS INTEGER CENTS / MICRO-DOLLARS. Never a float.
===================================================================== */

const MICROS_PER_DOLLAR = 1_000_000;

/* aiIncluded  — we provide the AI; customer never sees a credit figure
   ownKey      — customer supplies their own OpenAI/Claude key
   phone       — whether the local-number channel is allowed at all
   minutes     — inbound call minutes per month; 0 means no phone
   aiCreditUsd — monthly AI allowance, OWNER-ONLY, never shown */
/* =====================================================================
   THE FREE TRIAL IS A PLAN, BECAUSE IT HAS TO BEHAVE LIKE ONE.

   The trial used to grant a seat and nothing else: planAllowance()
   returned {active:false, plan:null} for anyone who had not paid, so
   the heartbeat told the desktop app managedAi:false for all fifteen
   days.

   Everything downstream of that broke, and none of it looked related:

     - the app's Managed AI switch could not be turned on at all
     - with no AI endpoint, the knowledge indexer could not embed a
       single document, so the agent answered "I cannot access your
       documents" while the owner was looking at the file sitting in
       the Documents list
     - the first impression of the product was an AI employee that
       could not read, during the one period designed to sell it

   So the trial is a real plan with real, capped numbers. It is not
   sold and not listed: `hidden` keeps it out of the pricing page and
   out of anything a customer can choose. The caps are deliberately
   small — enough to test every channel properly, not enough to run a
   business on for free.
===================================================================== */
/* =====================================================================
   THE FREE TRIAL PLAN HAS BEEN REMOVED
   ---------------------------------------------------------------------
   TRIAL_PLAN stood here: a hidden plan, never for sale, with 60
   minutes, 200 replies and a three-dollar AI ceiling, handed to every
   account for its first fifteen days.

   There is no trial. A business buys a plan and its AI employees work;
   until then they do not.

   The constant is gone rather than left unused, and getPlan() no
   longer resolves the id 'trial'. That matters: a plan object that
   still existed and could still be looked up by id is one stray
   database record away from handing somebody a free allowance that
   nothing on the site offers and nobody decided to give.
===================================================================== */

const PLANS = [
  /* ---- Bring your own OpenAI key ---- */
  {
    id: 'basic',
    name: 'Basic',
    group: 'own',
    priceCents: 8900,
    aiIncluded: false,        // they paste their own OpenAI key into the app
    ownKey: true,
    phone: true,
    phoneNumbers: 1,
    minutes: 3500,
    textReplies: 5000,
    aiCreditUsd: 0,
    tagline: 'For a business that already pays OpenAI.',
  },

  /* ---- AI included: nothing to set up, nothing to think about ---- */
  {
    id: 'standard',
    name: 'Standard',
    group: 'included',
    priceCents: 16000,
    aiIncluded: true,
    ownKey: false,
    phone: true,
    phoneNumbers: 1,
    minutes: 3500,
    textReplies: 6000,
    /* What we expect to pay OpenAI for a business using the whole
       allowance: speech in, speech out, and the thinking in between.
       Never shown to a customer — it exists so the admin panel can warn
       us before a business costs more than it pays. */
    aiCreditUsd: 45,
    tagline: 'For a busy business with steady calls.',
  },
  {
    id: 'pro',
    name: 'Pro',
    group: 'included',
    priceCents: 29900,
    aiIncluded: true,
    ownKey: false,
    phone: true,
    phoneNumbers: 1,
    minutes: 7500,
    textReplies: 11000,
    aiCreditUsd: 90,
    tagline: 'For high call volume, all day.',
    featured: true,
  },
  {
    id: 'max',
    name: 'Max',
    group: 'included',
    priceCents: 49900,
    aiIncluded: true,
    ownKey: false,
    phone: true,
    phoneNumbers: 1,
    minutes: 11000,
    textReplies: 16000,
    aiCreditUsd: 140,
    tagline: 'For the busiest phone lines.',
  },
];

/* Every channel except the phone, which is what the $20 plan gets. */
const MESSAGING_CHANNELS = ['whatsapp', 'instagram', 'messenger', 'website'];

function getPlan(id) {
  return PLANS.find(p => p.id === id) || null;
}

/** Can a customer on this plan connect this channel? */
function channelAllowed(planId, channel) {
  const p = getPlan(planId);
  if (!p) return false;
  if (channel === 'phone' || channel === 'voice') return p.phone;
  return MESSAGING_CHANNELS.includes(channel);
}

function priceLabel(p) {
  const d = p.priceCents / 100;
  return '$' + (Number.isInteger(d) ? d : d.toFixed(2));
}

/**
 * What a CUSTOMER may see about a plan.
 *
 * aiCreditUsd is deliberately absent. It is the one field that must
 * never reach a browser — hence a separate function rather than
 * trusting every caller to remember to delete it.
 */
function publicView(p) {
  const features = [];
  /* THE FIRST LINE OF EVERY PLAN, because it is the thing that changed
     and the thing a customer most needs to know before choosing. One
     plan is the business's; the AI employees it makes share it. Said
     here rather than only on the pricing page, so the plan describes
     itself correctly wherever it is shown — the billing page and the
     app read this same list. */
  features.push('As many AI employees as you want — they share this plan');
  features.push(`${p.phoneNumbers} phone number for your AI — your calls forward to it`);
  features.push(`${p.minutes.toLocaleString()} voice minutes a month, shared across your AI employees`);
  features.push(`${p.textReplies.toLocaleString()} text replies a month across WhatsApp, Instagram, Messenger and your website, shared across your AI employees`);
  features.push(p.aiIncluded
    ? 'AI usage included — nothing to set up'
    : 'AI usage not included — paste your own OpenAI key into the app');

  return {
    id: p.id,
    name: p.name,
    group: p.group,
    price: priceLabel(p),
    priceCents: p.priceCents,
    priceMonthly: priceLabel(p) + '/month',
    aiIncluded: p.aiIncluded,
    ownKey: p.ownKey,
    phone: p.phone,
    minutes: p.minutes,
    textReplies: p.textReplies,
    tagline: p.tagline,
    featured: !!p.featured,
    features,
  };
}

/** Everything, for the owner's admin panel only. */
function ownerView(p) {
  return { ...publicView(p), aiCreditUsd: p.aiCreditUsd, aiCreditMicros: p.aiCreditUsd * MICROS_PER_DOLLAR };
}

module.exports = {
  PLANS, MESSAGING_CHANNELS, MICROS_PER_DOLLAR,
  getPlan, channelAllowed, publicView, ownerView, priceLabel,
};
