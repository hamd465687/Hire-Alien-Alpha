/* =====================================================================
   plan.js — what a seat costs, in one place
   ---------------------------------------------------------------------
   WHY THIS FILE EXISTS

   The price was written out in 33 different places: server code, three
   HTML pages, the app, the licence messages, the Safepay plan script,
   the tests. Changing it meant finding all 33 and getting every one
   right, and missing one means a customer is told $10 on the pricing
   page and charged $33 at the till. That is the kind of mistake that
   ends in a chargeback and a bad review, from a typo.

   Now there is one number. Everything else asks this file.

   WHY $33 AND NOT $10

   Because a phone number costs real money and the old price did not
   cover it:

     the phone number we buy them        ~$1.15 / month
     inbound minutes on that number      ~$0.0085 / minute
     a busy cafe, say 300 minutes        ~$2.55 / month
     hosting, storage, bandwidth         a few dollars
     ------------------------------------------------
     our cost per customer               roughly $6-8

   At $10 a seat, one talkative cafe wiped out the margin on three quiet
   ones. At $33 the platform pays for itself on every customer, with
   room for a heavy phone user, and the business is still replacing a
   part-time employee for the price of two coffees a week.

   Hire Alien AI is NOT in this. It is billed separately, per conversation,
   because the alternative is charging a quiet shop for a busy one's
   usage — see ai/pricing.js.
===================================================================== */

/* The monthly price of ONE AI employee, in cents.

   Cents, not dollars, and an integer: money never touches a float
   anywhere in this system. $33.00 is 3300. */
const SEAT_PRICE_CENTS = 3300;

/* Days of full use before payment is required. */
const FREE_TRIAL_DAYS = Number(process.env.FREE_TRIAL_DAYS ?? 15);

/* How many AI employees the trial covers. One: enough to see whether
   it works for you, not enough to run a business on for free. */
const FREE_TRIAL_SEATS = 1;

function seatPriceDollars() {
  return SEAT_PRICE_CENTS / 100;
}

/** "$33" — for prose. No trailing .00, because nobody writes that. */
function priceLabel() {
  const d = seatPriceDollars();
  return '$' + (Number.isInteger(d) ? d : d.toFixed(2));
}

/** "$33/month" — for buttons and headings. */
function priceLabelMonthly() {
  return priceLabel() + '/month';
}

/** "$33 a month" — reads better in a sentence. */
function priceLabelProse() {
  return priceLabel() + ' a month';
}

/* What the seat actually includes, so no screen has to guess and no
   two screens can disagree. */
const INCLUDED = [
  'One AI employee, on every channel',
  'WhatsApp, Instagram, Messenger, your phone number and your website',
  'A phone number for your AI, and the calls it answers',
  'Your documents, kept on your own computer',
];

/* What it does NOT include. Stated as plainly as what it does — a
   customer who discovers a second charge they were not told about is
   right to be angry, however small it is. */
const NOT_INCLUDED = [
  'The AI itself — either use your own key, or buy credit from us per conversation',
];

module.exports = {
  SEAT_PRICE_CENTS,
  FREE_TRIAL_DAYS,
  FREE_TRIAL_SEATS,
  seatPriceDollars,
  priceLabel,
  priceLabelMonthly,
  priceLabelProse,
  INCLUDED,
  NOT_INCLUDED,
};
