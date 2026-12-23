/* =====================================================================
   ai/models.js — which model the AI employees think with, named ONCE
   ---------------------------------------------------------------------
   WHY THIS FILE EXISTS

   The answer to "which model does this platform use?" was written out
   separately in six places, and they did not agree:

     routes/managed-ai.js   process.env.MANAGED_AI_MODEL || 'gpt-5-mini'
     routes/admin.js        process.env.MANAGED_AI_MODEL || 'gpt-4o-mini'
     routes/billing.js      process.env.MANAGED_AI_MODEL || 'gpt-4o-mini'   (twice)
     db.js                  process.env.MANAGED_AI_MODEL || 'gpt-4o-mini'

   With MANAGED_AI_MODEL unset — which is the normal case, because the
   whole point of a default is not having to set it — conversations ran
   on one model while every price, quote, conversation estimate and
   admin health check was calculated for a DIFFERENT one. The figures
   were not approximately right; they were right about a model the
   platform was not using. A quote told a customer what their month
   would cost at the wrong rate, and the admin readiness screen
   confirmed a model nobody was talking to.

   Nothing was going to catch that, because each line was correct where
   it stood. This is the same shape as the two admin key names and the
   two origin policies: a value that must be one thing, written down
   more than once.

   It is now written down here. Everything else asks.

   WHICH MODEL, AND THE OWNER'S INSTRUCTION BEHIND IT
   -------------------------------------------------------------------
   "Use quality models of AI — if it raises the cost a bit, let it be,
   but do not compromise on quality."

   GPT-6.1 Sol is OpenAI's current model for balancing intelligence
   with cost. The flagship (GPT-6 Astra) is five times the price and is
   documented for complex reasoning and coding, which is not what
   answering a customer about opening hours needs — paying five times
   as much to be no better at this job is waste, and it lands on the
   business's bill.

   Every name in the list is priced in ai/pricing.js, so a deployment
   pinned to any of them is still billed correctly.
===================================================================== */

/* In preference order. The first is what a fresh deployment uses; the
   rest exist so a refusal that is specifically about the model can move
   on instead of failing every customer conversation one at a time. */
const BRAIN_CANDIDATES = ['gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-5-mini'];

const EMBED_MODEL = 'text-embedding-3-small';

/* =====================================================================
   THE TRANSCRIBER
   ---------------------------------------------------------------------
   THE OWNER'S REPORT: "the call transcripts recorded in the CRM are
   frequently inaccurate."

   It was `gpt-4o-transcribe`, chosen in an earlier round as the full
   model rather than the mini one — which was the right call at the
   time and is no longer the best available. OpenAI has since marked
   that whole family deprecated, with a shutdown date, and published
   two replacements:

     gpt-transcribe        accurate transcription of a COMPLETED audio
                           turn. Documented as working in a realtime
                           WebSocket session once a turn is committed,
                           with higher accuracy there.
     gpt-live-transcribe   low-latency continuous streaming.

   `gpt-transcribe` is the one for this job, and the reason is the shape
   of our session rather than a preference. Voice activity detection
   commits the caller's audio as a turn — that is the same
   `input_audio_buffer.committed` the transcript ordering is built on —
   so every piece of audio we transcribe is a completed turn, which is
   the case gpt-transcribe is documented as most accurate on.

   `gpt-live-transcribe` is NOT used, and not because it is worse: its
   documented constraint is that turn detection must be null, and a
   conversation with no turn detection is a model that never decides
   the caller has finished and never replies. It belongs in a
   transcription-only session, which this is not.

   It also accepts `keywords`, a list of literal terms to expect, which
   is the first lever this product has ever had on the specific
   mis-hearings an owner complains about.

   The old name stays as a fallback, because a model name an account
   cannot use is a call with no written record at all.
===================================================================== */
const STT_MODEL = 'gpt-transcribe';
const STT_FALLBACK = 'gpt-4o-transcribe';
const TTS_MODEL = 'gpt-4o-mini-tts';

/* A pinned MANAGED_AI_MODEL always wins and is always tried first, so
   an owner who has chosen a model keeps it. */
function brainCandidates() {
  const pinned = String(process.env.MANAGED_AI_MODEL || '').trim();
  if (pinned) return [pinned, ...BRAIN_CANDIDATES.filter(m => m !== pinned)];
  return [...BRAIN_CANDIDATES];
}

/* The model to QUOTE, PRICE and REPORT against. Deliberately the first
   candidate rather than whichever one a particular request ended up
   using: a price shown to a customer must not change because one
   conversation was demoted. The cost actually recorded against a
   business always uses the model that really answered — see the call
   sites in routes/managed-ai.js. */
function brainModel() {
  return brainCandidates()[0];
}

function embedModel() {
  return String(process.env.MANAGED_AI_EMBED_MODEL || '').trim() || EMBED_MODEL;
}

function sttModel() {
  return String(process.env.MANAGED_AI_STT_MODEL || '').trim() || STT_MODEL;
}

/* The previous generation's name, used only once the current one has
   been refused for a specific account. */
function sttFallbackModel() {
  return STT_FALLBACK;
}

function ttsModel() {
  return String(process.env.MANAGED_AI_TTS_MODEL || '').trim() || TTS_MODEL;
}

module.exports = {
  BRAIN_CANDIDATES,
  brainCandidates,
  brainModel,
  embedModel,
  sttModel,
  sttFallbackModel,
  ttsModel,
};
