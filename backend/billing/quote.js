/* =====================================================================
   billing/quote.js — what they owe, and where it goes
   ---------------------------------------------------------------------
   A cafe owner about to type her card number wants two things answered:

     "how much, exactly?"
     "what am I paying for?"

   A single "$33.00" with no explanation invites the thought that we made
   the number up. So every quote here comes with a breakdown of the real
   costs behind it — the phone number, the minutes, the hosting — and
   then the total she will actually be charged.

   TWO PATHS

     has their own AI key  ->  $33, and that is the whole bill
     wants us to handle AI ->  $33 + the credit pack they pick, charged
                               together in ONE transaction

   One transaction matters. Two separate charges on a card statement
   from the same company on the same day reads like a double-charge, and
   the customer disputes it. One line, one amount, one receipt.

   MONEY IS INTEGER CENTS THROUGHOUT
   Never a float. $33.00 is 3300. The breakdown figures are illustrative
   and clearly labelled as such; the TOTAL is exact and is the number
   the card is charged.
===================================================================== */

const plan = require('../plan');
const pricing = require('../ai/pricing');

/* Where the monthly fee actually goes.

   These are real costs, rounded to sensible monthly figures, and they
   are presented as "roughly" because they genuinely vary with use. What
   must never vary is the total: the customer is charged exactly the
   seat price, whatever these add up to. Any gap is our margin and we
   say so rather than padding the list to look like it balances. */
function seatBreakdown() {
  const seat = plan.SEAT_PRICE_CENTS;
  const items = [
    {
      label: 'A phone number for your AI',
      detail: 'Bought and kept for you, in your own area code where one is free.',
      approxCents: 115,
    },
    {
      label: 'The calls it answers',
      detail: 'Around 300 minutes of forwarded calls a month. Heavy users cost us more; the price does not change.',
      approxCents: 255,
    },
    {
      label: 'WhatsApp, Instagram, Messenger and your website',
      detail: 'All four channels, no per-message fee.',
      approxCents: 0,
    },
    {
      label: 'Running the service',
      detail: 'Servers, storage, backups, and keeping your connections alive around the clock.',
      approxCents: 430,
    },
  ];

  const accountedFor = items.reduce((n, i) => n + i.approxCents, 0);

  return {
    items,
    /* Said plainly. A breakdown engineered to sum to exactly the price
       is a fiction, and a customer who does the arithmetic and finds it
       too neat trusts the rest of the page less. */
    marginNote: `The rest — about $${((seat - accountedFor) / 100).toFixed(2)} — is what we keep to build and support the product.`,
    totalCents: seat,
  };
}

/**
 * Builds the bill.
 *
 * @param {'own_key'|'managed'} aiChoice
 * @param {number|null} creditDollars  a pack amount, only for 'managed'
 * @param {object|null} priceRow       AI pricing, for conversation counts
 */
function buildQuote({ aiChoice, creditDollars = null, priceRow = null }) {
  const lines = [];
  const seat = plan.SEAT_PRICE_CENTS;

  lines.push({
    key: 'seat',
    label: 'Hire Alien — one AI employee',
    sublabel: 'Monthly. Cancel any time.',
    amountCents: seat,
    recurring: true,
  });

  let creditCents = 0;
  let conversations = null;

  if (aiChoice === 'managed') {
    const amount = Number(creditDollars);
    if (!pricing.CREDIT_PACKS.includes(amount)) {
      return {
        ok: false,
        error: `Choose one of: ${pricing.CREDIT_PACKS.map(a => '$' + a).join(', ')}.`,
      };
    }
    creditCents = Math.round(amount * 100);

    if (priceRow) {
      const withMarkup = {
        ...priceRow,
        markupPercent: priceRow.markupPercent ?? pricing.DEFAULT_MARKUP_PERCENT,
      };
      conversations = pricing.estimateConversationsRemaining(
        pricing.toMicros(amount), withMarkup,
        pricing.TYPICAL_CONVERSATION.inputTokens,
        pricing.TYPICAL_CONVERSATION.outputTokens
      );
    }

    lines.push({
      key: 'credit',
      label: 'AI credit',
      sublabel: conversations
        ? `About ${conversations.toLocaleString()} customer conversations. Does not expire.`
        : 'Does not expire, and unused credit stays yours.',
      amountCents: creditCents,
      recurring: false,
    });
  }

  const subtotalCents = seat + creditCents;

  /* Tax is added by Safepay at the point of payment, from the card's
     billing country — we cannot know it here, and inventing a figure
     would mean the total on this page differs from the one on the
     card. Saying so is better than a wrong number. */
  const total = subtotalCents;

  return {
    ok: true,
    aiChoice,
    lines,
    subtotalCents,
    totalCents: total,
    totalLabel: `$${(total / 100).toFixed(2)}`,
    taxNote: 'Any sales tax or VAT for your country is added at the payment step.',
    /* What recurs, so nobody is surprised next month. */
    recurringCents: seat,
    recurringLabel: `$${(seat / 100).toFixed(2)} a month`,
    oneOffCents: creditCents,
    oneOffLabel: creditCents ? `$${(creditCents / 100).toFixed(2)} once` : null,
    trialDays: plan.FREE_TRIAL_DAYS,
    breakdown: seatBreakdown(),
    conversations,
  };
}

module.exports = { buildQuote, seatBreakdown };
