/* =====================================================================
   voice/voice-choice.js — male or female, chosen once and kept
   ---------------------------------------------------------------------
   THE OWNER'S REQUEST: "during the AI agent creation process, the user
   must be given an option to select the preferred voice for the agent,
   with two choices: Male Voice or Female Voice... This selection must be
   saved in the agent's configuration and consistently applied to all
   subsequent calls handled by that agent."

   WHY A SEPARATE FILE FOR WHAT LOOKS LIKE A TWO-ENTRY LOOKUP

   Because the same question gets asked in four places — the creation
   form, the agent record, the dashboard where it is changed, and the
   bridge that opens the call — and this product's recurring fault is
   exactly that: one value written down in several places, which then
   disagree. The admin key was written down twice. The origin policy was
   written down three times. The model name was written down six times,
   and the figures the platform quoted were right about a model it was
   not using.

   So the mapping lives here and everything asks.

   WHICH TWO VOICES, AND WHY THESE
   -------------------------------------------------------------------
   The Realtime API offers exactly ten built-in voices, and OpenAI does
   not label them by gender — a name that is not one of the ten makes
   the session fail to start, which a caller hears as silence and then a
   dropped line. So the choice is between real names from that list,
   checked against how each is actually described:

     female  ->  marin   "natural, crisp, high-quality"
     male    ->  cedar   "natural, lucid, high-fidelity"

   These are also the two OpenAI itself recommends for Realtime quality,
   which is a happy coincidence rather than the reason: the owner asked
   for voices that sound natural and professional rather than robotic,
   and the recommended pair is the best available answer to that.

   `marin` was already the platform default, so **an agent created
   before this feature existed keeps the exact voice it has always
   had**, and its owner hears no change. That is deliberate: a release
   that silently swapped a business's phone voice would be a worse
   surprise than not having the feature.

   The eight other voices are still accepted on an agent record, for an
   owner who has set one deliberately, and are mapped back to a gender
   so the dashboard can show the right option selected rather than
   guessing.
===================================================================== */

/* The voice each choice speaks with. */
const VOICE_FOR = {
  female: 'marin',
  male: 'cedar',
};

/* Every voice the Realtime API accepts, and how each is perceived.
   Used only to answer "which option should the form show as selected"
   for an agent whose voice was set by hand. `alloy` is documented as
   deliberately neutral; it is reported as female here because the form
   offers two choices and the platform's own default has always been a
   female voice, so that is the less surprising of the two answers. */
const GENDER_OF = {
  marin: 'female',
  coral: 'female',
  sage: 'female',
  shimmer: 'female',
  alloy: 'female',
  cedar: 'male',
  ash: 'male',
  ballad: 'male',
  echo: 'male',
  verse: 'male',
};

const CHOICES = ['female', 'male'];
const DEFAULT_CHOICE = 'female';

/**
 * Reads whatever the browser or an older agent record offers and
 * returns 'male', 'female', or null if nothing usable was given.
 *
 * Deliberately generous about the INPUT and strict about the output.
 * A form can send "Male Voice", a select can send "male", an older
 * record holds the voice name itself, and an API caller may send
 * anything at all. Each of those has one obvious intended meaning, and
 * refusing them would only produce support messages.
 *
 * Returns null rather than the default for an unrecognised value, so a
 * caller can tell "they did not choose" from "they chose female".
 */
function readChoice(raw) {
  if (raw === null || raw === undefined) return null;
  const v = String(raw).trim().toLowerCase();
  if (!v) return null;

  /* The exact choices, and the form's own wording. */
  if (/^(female|woman|f)$/.test(v) || /\bfemale\b/.test(v)) return 'female';
  if (/^(male|man|m)$/.test(v) || /\bmale\b/.test(v)) return 'male';

  /* A real voice name, from an agent record set before this existed or
     by an owner who picked one deliberately. */
  if (GENDER_OF[v]) return GENDER_OF[v];

  return null;
}

/**
 * The choice stored on an agent, or the default.
 *
 * Reads `voiceGender` first — the field this feature writes — and falls
 * back to the `voice` name an older agent record carries. An agent that
 * predates this feature therefore reports the gender of the voice it
 * has actually been speaking with, rather than a default that might
 * contradict it.
 */
function choiceOfAgent(agent) {
  if (!agent) return DEFAULT_CHOICE;
  return readChoice(agent.voiceGender) || readChoice(agent.voice) || DEFAULT_CHOICE;
}

/**
 * The realtime voice name to open a call with.
 *
 * THE ORDER HERE IS THE WHOLE CONTRACT, and it is worth being explicit
 * about: an explicit `voice` on the agent wins over the male/female
 * choice. That is not a loophole — it is how an agent created before
 * this feature keeps its voice, and how an owner who has deliberately
 * set `shimmer` keeps `shimmer` instead of being moved to `marin`
 * because both are "female".
 *
 * A stored voice that the API would refuse is ignored rather than
 * passed on: safeVoice in realtime-bridge.js would catch it, but
 * catching it here means the fallback is the owner's own CHOICE rather
 * than the platform default, which is closer to what they asked for.
 */
function voiceForAgent(agent) {
  const explicit = agent && typeof agent.voice === 'string' ? agent.voice.trim().toLowerCase() : '';
  const chosen = agent ? readChoice(agent.voiceGender) : null;

  /* A SPECIFIC VOICE IS KEPT ONLY WHILE IT AGREES WITH THE CHOICE.
     ----------------------------------------------------------------
     The first version of this returned the explicit voice whenever
     there was one, and that had a hole: an agent carrying
     voiceGender 'male' AND voice 'shimmer' would answer the phone in a
     female voice, contradicting the option its owner had selected and
     can see selected in the dashboard. Nothing writes that combination
     today — no route sets `voice` at all — but "nothing writes it
     today" is how a latent fault waits.

     So the chosen gender is the authority. An explicit voice survives
     when it belongs to the chosen gender, which is what lets an owner
     who deliberately set `shimmer` keep it rather than being moved to
     `marin`; and when no choice has been made at all, which is what
     lets an agent created before this feature keep the voice it has
     always had. */
  if (explicit && GENDER_OF[explicit]) {
    if (!chosen || GENDER_OF[explicit] === chosen) return explicit;
  }

  return VOICE_FOR[chosen || choiceOfAgent(agent)] || VOICE_FOR[DEFAULT_CHOICE];
}

/* =====================================================================
   THE SAME CHOICE, FOR THE CARRIER'S OWN SPEECH
   ---------------------------------------------------------------------
   Nearly every spoken word on a call comes from the realtime model and
   uses the voices above. But there is an older code path in
   routes/voice.js that speaks through the CARRIER instead — TeXML
   <Say> — and it is used for the outbound dialer and for a few spoken
   fallbacks.

   That path had no voice attribute at all, so it spoke in the carrier's
   default regardless of anything the owner chose. The owner asked for
   the choice to apply to "an incoming or outgoing phone call", so it
   applies here too.

   `man` and `woman` ON PURPOSE, rather than one of the carrier's better
   neural voices. These two have been valid since TwiML existed and
   cannot be rejected by any account. A neural voice name that an
   account does not have enabled is refused, and a refused <Say> is a
   caller hearing nothing — which is a far worse outcome than a plainer
   voice on a path that speaks one sentence. The realtime voices above
   are what the owner actually hears on a normal call.
===================================================================== */
const CARRIER_VOICE_FOR = {
  female: 'woman',
  male: 'man',
};

function carrierVoiceForAgent(agent) {
  return CARRIER_VOICE_FOR[choiceOfAgent(agent)] || CARRIER_VOICE_FOR[DEFAULT_CHOICE];
}

/** Everything the creation form and the dashboard need to draw the choice. */
function options() {
  return CHOICES.map(id => ({
    id,
    label: id === 'male' ? 'Male voice' : 'Female voice',
    voice: VOICE_FOR[id],
  }));
}

module.exports = {
  CHOICES,
  CARRIER_VOICE_FOR,
  carrierVoiceForAgent,
  DEFAULT_CHOICE,
  VOICE_FOR,
  GENDER_OF,
  readChoice,
  choiceOfAgent,
  voiceForAgent,
  options,
};
