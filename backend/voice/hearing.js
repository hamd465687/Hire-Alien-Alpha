/* =====================================================================
   voice/hearing.js — helping the transcriber expect the right words
   ---------------------------------------------------------------------
   THE OWNER'S REPORT: "the agent must accurately understand spoken
   words and context without misinterpreting them. For example, when a
   caller says 'small', the agent sometimes interprets it as 'medium'.
   Similarly, when callers dictate phone numbers the agent frequently
   captures incorrect digits."

   WHAT THIS FILE CAN AND CANNOT FIX, SAID PLAINLY

   There are two separate things happening on a call, and conflating
   them wastes a round of work:

     1. The MODEL hears the caller's audio directly and answers from it.
        Nothing in this file changes what the model hears. A size
        substituted in a spoken reply is fixed by the instructions (see
        voice/tools.js, "GETTING THE DETAILS RIGHT") and by the noise
        reduction and turn detection in realtime-bridge.js.

     2. The TRANSCRIBER is a separate model producing the written record
        that lands in the owner's CRM. THAT is what this file improves.
        It is also what the owner reads when deciding what to do about a
        call, so it is not a side issue — but it is a different one.

   HOW IT HELPS. OpenAI's current transcription models accept
   `keywords`: literal terms to expect in the audio, treated as hints
   rather than forced into the transcript. On a phone line the words
   that get mangled are the ones a general-purpose model has no reason
   to expect — a business's own name, a street suffix, the sizes on its
   menu. Naming them is worth more than any amount of prompt wording.

   WHAT IS DELIBERATELY NOT HERE
   The business's documents. Its menu, its prices and its customer
   details live on its own computer and never reach this server, which
   is the whole privacy design — so the keywords here are built only
   from what the platform already knows: the business's name, the
   employee's name, and the vocabulary of the job it does. A business
   that wants its own product names recognised adds them in the app,
   where its documents already are.

   THE SHARP EDGE, AND WHY THE SANITISER IS NOT OPTIONAL
   The API documents that INVALID KEYWORD INPUT REJECTS THE WHOLE
   SESSION UPDATE. A rejected session update is a call with no turn
   detection — a caller listening to silence. So a single stray
   character in a business's name would take down every one of its
   calls. Each term is therefore cleaned and then checked, and anything
   still questionable is dropped rather than sent. A missing keyword
   costs a slightly worse transcript; a rejected session costs the call.
===================================================================== */

/* The documented constraints: one line, and none of these characters.
   Checked by exclusion rather than by an allow-list of what we think
   is fine, because the failure is the whole call. */
const FORBIDDEN = /[<>\r\n]/;
const MAX_TERM_LENGTH = 60;
const MAX_KEYWORDS = 100;

/* =====================================================================
   WHAT A PHONE CALLER SAYS THAT A GENERAL MODEL DOES NOT EXPECT
   ---------------------------------------------------------------------
   These are the words whose mis-hearing an owner actually notices,
   because each one changes what the business has to do.

   The size words are here for the reported fault. A keyword list does
   not make "small" and "medium" easier to tell apart from each other —
   they are both ordinary English words the transcriber already knows.
   What it does is raise the whole set so a half-caught syllable lands
   on a size word rather than on something else entirely, which is the
   failure that produces nonsense in the record.
===================================================================== */
const PHONE_CALL_TERMS = [
  /* Sizes and quantities, which carry the price. */
  'small', 'medium', 'large', 'extra large', 'regular',
  'single', 'double', 'triple', 'half', 'dozen', 'half dozen',
  /* Said constantly and transcribed as each other. */
  'delivery', 'pickup', 'takeout', 'dine in', 'curbside',
  'cash', 'card', 'credit card', 'debit',
  /* Address parts. A street suffix caught wrongly makes an address
     undeliverable, which on a delivery order is the whole job. */
  'street', 'avenue', 'boulevard', 'road', 'drive', 'lane', 'court',
  'place', 'terrace', 'parkway', 'highway', 'suite', 'apartment', 'unit',
  'north', 'south', 'east', 'west', 'northeast', 'northwest',
  'southeast', 'southwest', 'ZIP code',
  /* Times and days, for bookings. */
  'morning', 'afternoon', 'evening', 'tonight', 'noon', 'midnight',
  'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday',
  'today', 'tomorrow', 'next week', 'this week', 'weekend',
  'AM', 'PM', 'o\'clock', 'thirty', 'fifteen', 'forty five',
  /* Spoken digits. A dictated phone number is the reported fault, and
     these are the ones that collide: "oh" for zero, and the
     five/nine/one/nine family over a compressed line. */
  'zero', 'oh', 'one', 'two', 'three', 'four', 'five',
  'six', 'seven', 'eight', 'nine', 'double oh',
  'area code', 'extension',
];

/* Vocabulary that belongs to the job rather than to the phone. Kept
   next to the role briefs in spirit: an order taker and a complaint
   handler hear different words, and loading both costs accuracy on
   each. */
const ROLE_TERMS = {
  orders: ['order', 'on the side', 'no onions', 'extra', 'allergy', 'gluten free',
    'well done', 'to go', 'add', 'remove', 'instead of', 'make that'],
  appointment: ['appointment', 'booking', 'reschedule', 'cancel', 'availability',
    'consultation', 'walk in', 'first available', 'how long', 'running late'],
  complaint: ['complaint', 'refund', 'replacement', 'manager', 'wrong order',
    'late', 'cold', 'missing', 'damaged', 'charged twice', 'receipt'],
  receptionist: ['opening hours', 'closed', 'directions', 'parking', 'message',
    'call back', 'speak to', 'available', 'quote', 'price list'],
};

/* Role names drift across this codebase, so they are matched loosely
   here rather than looked up — a role spelled 'appointments' must not
   silently lose its vocabulary. */
function roleTermsFor(role) {
  const r = String(role || '').toLowerCase();
  if (/order/.test(r)) return ROLE_TERMS.orders;
  if (/appoint|book|schedul/.test(r)) return ROLE_TERMS.appointment;
  if (/complain|support|issue/.test(r)) return ROLE_TERMS.complaint;
  return ROLE_TERMS.receptionist;
}

/**
 * Cleans one term, or returns null if it cannot be made safe.
 *
 * Returning null rather than a repaired string on anything doubtful is
 * the point: see the note above about a rejected session update.
 */
function cleanTerm(raw) {
  if (typeof raw !== 'string') return null;

  /* Collapse every kind of whitespace — including the newlines and tabs
     that are forbidden — into single spaces, then trim. */
  const term = raw.replace(/\s+/g, ' ').trim();

  if (!term) return null;
  if (term.length > MAX_TERM_LENGTH) return null;
  if (FORBIDDEN.test(term)) return null;

  /* Control characters. Not named in the constraint, and a term
     carrying one is a term worth losing. */
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(term)) return null;

  /* Must contain something a person could say. A term of pure
     punctuation is a hint about nothing. */
  if (!/[\p{L}\p{N}]/u.test(term)) return null;

  return term;
}

/**
 * The keyword list for one call.
 *
 * @param {object} o
 *   o.agent     the AI employee: its name, company and role
 *   o.extra     terms the business added itself, if any
 * @returns {string[]} safe to send as `keywords`
 */
function keywordsFor({ agent = {}, extra = [] } = {}) {
  const wanted = [
    /* The business's own name first. It is the single term most
       certain to be said on the call and least likely to be in a
       general model's expectations. */
    agent.company,
    agent.name,
    ...roleTermsFor(agent.role),
    ...PHONE_CALL_TERMS,
    ...(Array.isArray(extra) ? extra : []),
  ];

  const out = [];
  const seen = new Set();
  for (const raw of wanted) {
    const term = cleanTerm(raw);
    if (!term) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(term);
    if (out.length >= MAX_KEYWORDS) break;
  }
  return out;
}

/**
 * The free-text context for the transcriber.
 *
 * Short on purpose. This is guidance about the KIND of audio, not a
 * place to restate the agent's job — the transcriber is not answering
 * anybody, and a long prompt here only dilutes it.
 */
function transcriptionPromptFor({ agent = {} } = {}) {
  const business = cleanTerm(agent.company) || 'a small business';
  return `A telephone call to ${business}. The caller may give a name, a street `
    + 'address, and a phone number as separate digits. Transcribe digits as digits. '
    + 'Do not correct or complete what the caller says.';
}

module.exports = {
  keywordsFor,
  transcriptionPromptFor,
  cleanTerm,
  roleTermsFor,
  MAX_KEYWORDS,
  MAX_TERM_LENGTH,
};
