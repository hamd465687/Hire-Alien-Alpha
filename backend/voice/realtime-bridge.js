/* =====================================================================
   voice/realtime-bridge.js — audio in both directions, live
   ---------------------------------------------------------------------
   Twilio sends raw call audio over a WebSocket (Media Streams). We hold
   a second WebSocket open to OpenAI's Realtime API and pass audio
   between them. The model hears the caller as they speak and speaks
   back while they are still listening.

   WHY THIS REPLACES THE OLD PATH
   The previous implementation used TwiML Gather/Say: caller speaks,
   silence, transcribe, think, speak. Two to four seconds of dead air
   per turn. On a phone call that does not read as "AI thinking" — it
   reads as a broken line, and callers hang up.

   THE BETA INTERFACE IS GONE, AND SENDING ITS HEADER KILLS THE CALL
   This is the bug that made every call ring, answer, sit in silence and
   drop after a few seconds.

   The old beta was reached by sending the header

       OpenAI-Beta: realtime=v1

   OpenAI's own documentation now says, in as many words, "Remove the
   OpenAI-Beta: realtime=v1 header when calling the GA interface." The
   beta interface was switched off in May 2026. Sending that header to
   the GA endpoint is refused at the WebSocket handshake — before a
   single byte of audio moves — so the bridge never opened, the call was
   ended as `model_error`, and the caller heard nothing at all. The call
   connecting is not evidence the AI connected: the carrier answers the
   call, we answer the carrier, and only then do we reach the model.

   So no beta header is sent. OpenAI-Safety-Identifier is sent instead,
   which OpenAI recommends (not requires) and which identifies the
   calling business rather than the caller.

   THE SESSION SHAPE, AS GA DEFINES IT
   The beta accepted flat strings:
       { input_audio_format: 'g711_ulaw', output_audio_format: 'g711_ulaw' }
   GA rejects that with "Unknown parameter: 'session.input_audio_format'"
   and wants the nested object, with the session's own type named:

       { type: 'realtime',
         output_modalities: ['audio'],
         audio: { input:  { format: { type: 'audio/pcmu' }, ... },
                  output: { format: { type: 'audio/pcmu' }, voice } } }

   `audio/pcmu` is GA's name for G.711 mu-law, which is exactly what both
   carriers send. It takes NO `rate` field — only `audio/pcm` carries a
   rate (24000). Adding `rate: 8000` here is refused.

   AUDIO FORMAT: Twilio media streams are G.711 μ-law, 8kHz, base64.
   Both sides must agree or the caller hears static.
===================================================================== */

const WebSocket = require('ws');
/* Tells our own voice from the caller's by comparing what arrives
   against what we actually played. The long explanation of why
   nothing simpler works is in that file. */
const { createEchoClassifier, THRESHOLDS: ECHO } = require('./echo-classifier');
/* Anything at or below this is a quiet line rather than speech. */
const QUIET = ECHO.SILENCE;
/* Below this much actual speech there is nothing to judge a track on,
   so an undecided track that short is treated as a caller's brief word
   rather than as a suspect. */
const QUIET_FRAMES_TO_JUDGE = ECHO.MIN_SPEECH_FRAMES;

/* =====================================================================
   WHICH MODEL, AND WHY THERE IS A LIST
   ---------------------------------------------------------------------
   OpenAI removed the dated preview models (gpt-4o-realtime-preview and
   friends) when the Realtime API went GA. Asking for one now returns
   404 at the handshake, which a caller hears as silence.

   The documented current model is gpt-realtime-2.1. The others are
   kept as fallbacks because model availability differs by account and
   by tier: a 404 on the first name is tried against the next rather
   than dropping a live call. Set MANAGED_AI_REALTIME_MODEL to pin one.
===================================================================== */
const REALTIME_MODELS = [
  'gpt-realtime-2.1',
  'gpt-realtime',
  'gpt-realtime-1.5',
  'gpt-realtime-mini',
];

function modelCandidates() {
  const pinned = String(process.env.MANAGED_AI_REALTIME_MODEL || '').trim();
  if (pinned) return [pinned, ...REALTIME_MODELS.filter(m => m !== pinned)];
  return [...REALTIME_MODELS];
}

const OPENAI_REALTIME_URL = (model) =>
  (process.env.OPENAI_REALTIME_URL || 'wss://api.openai.com/v1/realtime') +
  '?model=' + encodeURIComponent(model || modelCandidates()[0]);

/* Both candidate session shapes. Tried in order. */
/* =====================================================================
   THE VOICE
   ---------------------------------------------------------------------
   This answers the phone for a real business, so it has to sound like a
   competent adult receptionist — not a demo.

   "marin" is OpenAI's own recommendation for realtime quality and is
   described as professional and clear. "alloy", the previous default, is
   the basic one.

   The list matters as much as the default: GA documents exactly these
   ten built-in voices. Ordinary OpenAI voices that are NOT among them —
   fable, onyx, nova — make the session fail to start, which the caller
   hears as silence then a dropped line. So anything unrecognised falls
   back rather than breaking the call. */
const REALTIME_VOICES = new Set([
  'alloy', 'ash', 'ballad', 'coral', 'echo',
  'sage', 'shimmer', 'verse', 'marin', 'cedar',
]);
const DEFAULT_VOICE = 'marin';

function safeVoice(requested) {
  const v = String(requested || '').trim().toLowerCase();
  if (REALTIME_VOICES.has(v)) return v;
  if (v) {
    console.warn(`[voice] "${v}" is not a realtime voice, so ${DEFAULT_VOICE} is being used instead. `
      + `Realtime accepts: ${[...REALTIME_VOICES].join(', ')}.`);
  }
  return DEFAULT_VOICE;
}

/* =====================================================================
   WHY A REFUSED HANDSHAKE MUST EXPLAIN ITSELF
   ---------------------------------------------------------------------
   Every one of these failures sounds identical on the phone: the call
   is answered, then nothing, then it drops. The owner cannot tell a
   wrong key from an unpaid account from a withdrawn model, and neither
   could we — the log said only "Unexpected server response: 403".

   So each status is turned into the sentence a non-technical owner can
   act on, and that sentence is what gets recorded against the call.
===================================================================== */
function explainHandshake(status, body, model) {
  const raw = String(body || '').slice(0, 500);
  const beta = /realtime beta|beta interface/i.test(raw);

  switch (status) {
    case 401:
    case 403:
      if (beta) {
        return 'OpenAI refused the call because it was asked for the old beta voice interface, '
          + 'which has been switched off. The server needs updating to this build.';
      }
      if (status === 401) {
        return 'OpenAI rejected the API key for voice. Check OPENAI_API_KEY on the server '
          + '(or the business\'s own key if they supplied one). Detail: ' + raw;
      }
      return 'OpenAI refused the voice connection. The commonest cause is an account with no '
        + 'paid credit: the Realtime API needs at least one payment on the account before it '
        + 'will answer. Detail: ' + raw;
    case 404:
      return `OpenAI does not offer the voice model "${model}" on this account.`;
    case 429:
      return 'OpenAI is rate-limiting voice calls on this account right now. Detail: ' + raw;
    default:
      return `OpenAI refused the voice connection (HTTP ${status}). Detail: ${raw}`;
  }
}

/* Identifies the BUSINESS to OpenAI's abuse systems, never the caller.
   Hashed so no phone number or account name leaves this machine. */
function safetyIdentifier(seed) {
  const s = String(seed || process.env.SAFETY_IDENTIFIER_SEED || 'hirealien');
  return 'ha_' + require('crypto').createHash('sha256').update(s).digest('hex').slice(0, 32);
}

/* One place, so the two session shapes below cannot disagree about
   which transcriber is in use. */
/* Asked of ai/models.js rather than written out again here. This file
   used to carry its own `process.env.MANAGED_AI_STT_MODEL ||
   'gpt-4o-transcribe'`, which is how the platform ended up with six
   disagreeing answers to "which model do we use" — the admin readiness
   screen could report one transcriber while calls used another, and
   each line was correct where it stood. */
function sttModel() {
  return require('../ai/models').sttModel();
}

/* =====================================================================
   TURN DETECTION, AND THE ONE FALLBACK THAT IS WORTH HAVING
   ---------------------------------------------------------------------
   `semantic_vad` is the right mode for a phone call and is what we ask
   for. It is a newer field than `server_vad`, so a model or account
   that does not offer it would reject the whole session.update — and a
   rejected session.update is a caller listening to silence, which is
   the worst outcome in this file's history.

   So the tuned silence-based settings are kept as a named fallback,
   used only when the API has actually refused semantic VAD once. They
   are NOT the old settings: the old ones are why this needed fixing.

     prefix_padding_ms  300. This was MISSING, and its absence is a
         distinct fault from the chunking above. Without padding the
         audio handed to the transcriber starts at the moment speech was
         DETECTED, so the first consonant is already gone — "Burgess"
         arrives as "urgess", "fifty" as "ifty". On names, street names
         and digits, which is most of what a caller says that matters,
         the first sound is the one you cannot guess from context.
         OpenAI's VAD guide uses 300 in its own example.

     threshold  0.6, above their example's 0.5. A phone line carries
         line noise, a speakerphone carries the room, and a 0.5
         threshold treats both as speech — which both triggers replies
         to nothing and, worse, keeps the turn open so the real words
         are buried in a long noisy chunk.

     silence_duration_ms  800, up from 600. Silence-based detection has
         no idea whether a pause is a thought, so the only protection
         against cutting mid-sentence is to wait longer. 600 ms is
         inside the natural pause people leave in the middle of an
         address.

   Either mode can be forced with VOICE_TURN_DETECTION=semantic|server
   without a deploy.
===================================================================== */
const SERVER_VAD = {
  type: 'server_vad',
  threshold: 0.6,
  prefix_padding_ms: 300,
  silence_duration_ms: 800,
  create_response: true,
  interrupt_response: true,
};

/* =====================================================================
   EAGERNESS WAS THE PAUSE, AND IT WAS MEASURED
   ---------------------------------------------------------------------
   THE OWNER'S INSTRUCTION: "minimal to zero noticeable pauses ...
   under 1 second from the end of the customer's speech to the first
   audible AI response, ideally 300-700 ms."

   With the measurement added this round, the relationship turns out to
   be almost exactly one to one. Driving a whole call through the test
   harness and varying only how long turn detection waits through
   silence:

       waits 200ms  ->  the caller hears a reply 263ms after they stop
       waits 500ms  ->                           566ms
       waits 800ms  ->                           869ms

   Our own share of that is under a millisecond. The wait IS the pause.

   `eagerness` tunes the MAXIMUM of that wait (OpenAI's VAD guide:
   `low` "lets the user take their time", `high` "chunks audio as soon
   as possible", `auto` is equivalent to `medium`). It was set to `low`,
   which is the slowest value there is — chosen in an earlier round
   when the complaint was the opposite one, that the agent cut the
   caller off.

   `auto` is right, and not as a compromise. Semantic detection scores
   whether the words sound FINISHED: a complete sentence is answered at
   once at any eagerness, and only trailing-off speech waits. So
   shortening the cap speeds up the sentences that were already
   complete and leaves a hesitating caller the time they need. That is
   why the fix is here and not in the silence-based settings below,
   where there is nothing but silence to judge by and shortening the
   wait really would cut people off mid-address.

   Tunable without a deploy, because this is the one number worth
   trying on a real line: VOICE_VAD_EAGERNESS=low|auto|high.
===================================================================== */
function vadEagerness() {
  const asked = String(process.env.VOICE_VAD_EAGERNESS || '').trim().toLowerCase();
  return ['low', 'auto', 'medium', 'high'].includes(asked) ? asked : 'auto';
}

const SEMANTIC_VAD = {
  type: 'semantic_vad',
  get eagerness() { return vadEagerness(); },
  create_response: true,
  interrupt_response: true,
};

/* Flipped for the rest of the process once the API has told us it does
   not know semantic VAD on this account. Per-process rather than
   per-call so one refusal does not cost every later caller a retry. */
let semanticVadRefused = false;

function turnDetection() {
  const forced = String(process.env.VOICE_TURN_DETECTION || '').trim().toLowerCase();
  if (forced === 'server') return { ...SERVER_VAD };
  if (forced === 'semantic') return { ...SEMANTIC_VAD };
  return semanticVadRefused ? { ...SERVER_VAD } : { ...SEMANTIC_VAD };
}

/* =====================================================================
   IS THIS ERROR THE SESSION BEING REFUSED?
   ---------------------------------------------------------------------
   Broad on purpose, and that is the opposite of how this file used to
   treat refusals. The old matchers were deliberately narrow so that an
   unrelated error could not trigger a downgrade — which is sound
   reasoning that produced a dead phone line, because a refusal nobody
   had anticipated then matched NOTHING and the session was simply never
   accepted.

   The cost of being wrong in each direction is not symmetrical. A
   false positive re-sends a slightly simpler session, which the caller
   never notices. A false negative is a caller hearing a greeting and
   then silence. So this matches anything that looks like the session
   being rejected, and the things that are definitely NOT a session
   problem are excluded by name.
===================================================================== */
function isSessionRejection(message) {
  const m = String(message || '').toLowerCase();
  if (!m) return false;

  /* A cancel that raced a reply ending is not a session problem, and is
     handled on its own below. */
  if (/cancellation failed|no active response/.test(m)) return false;
  /* Nor is a rate limit: a simpler session will not help, and dropping
     the transcript for it would lose the record for nothing. */
  if (/rate limit|quota|insufficient_quota|billing/.test(m)) return false;

  return /session|parameter|unknown|invalid|unsupported|not supported|expected|unrecognized|unrecognised/
    .test(m);
}

/* Does this error from the API mean "I do not know semantic VAD"?
   Matched narrowly: a genuine refusal of this one field, and not any
   other invalid-session error, which must keep being reported as
   itself rather than silently downgrading the call quality. */
function isSemanticVadRefusal(err) {
  const blob = JSON.stringify(err || '').toLowerCase();
  if (!blob.includes('semantic_vad') && !blob.includes('eagerness')) return false;
  return blob.includes('unknown') || blob.includes('invalid')
    || blob.includes('unsupported') || blob.includes('not supported');
}

/* =====================================================================
   NOISE REDUCTION, AND THE ONE SHAPE THE API ACCEPTS
   ---------------------------------------------------------------------
   Spread into the session rather than assigned, because OMITTING the
   field and setting it to null mean different things to the API:
   omitting leaves the current setting alone, null switches it off. An
   owner who asks for it off should get it off, and everyone else should
   get the default without the field appearing at all.
===================================================================== */
function noiseReduction() {
  const want = String(process.env.VOICE_NOISE_REDUCTION || '').trim().toLowerCase();
  if (want === 'off' || want === 'none' || want === 'false') {
    return { noise_reduction: null };
  }
  if (want === 'far_field' || want === 'far') {
    return { noise_reduction: { type: 'far_field' } };
  }
  return { noise_reduction: { type: 'near_field' } };
}

/* The transcriber's own configuration. `hearing` carries the keyword
   list and context built for this particular business; a call that
   somehow arrives without one still gets a transcript, because a
   missing hint is worth far less than a missing record. */
function transcription(hearing, { model } = {}) {
  const out = { model: model || sttModel(), language: 'en' };
  if (hearing && Array.isArray(hearing.keywords) && hearing.keywords.length) {
    out.keywords = hearing.keywords;
  }
  if (hearing && hearing.prompt) out.prompt = hearing.prompt;
  return out;
}

/* =====================================================================
   THE FALLBACK LADDER
   ---------------------------------------------------------------------
   Five sessions, each simpler than the last. Used by the error handler
   in bridgeCall: any refusal steps down one rung rather than trying to
   work out from the message which field was at fault.

   Guessing was the old design and it failed the moment a field was
   added without a matching guess — see the long note at the error
   handler. Stepping down cannot fail that way, because it does not need
   to know what was wrong.

   `rung` is clamped by the caller; this is total over 0..SESSION_RUNGS-1.
===================================================================== */
const SESSION_RUNGS = 5;

/* What each step down actually costs, in words an engineer reading the
   connection log can act on.

   The first version of the ladder logged only "retrying with a simpler
   session (step 2 of 4)", which says nothing about what the account
   cannot do. A quality regression that is invisible in the log is one
   that survives a release — the whole reason the old, narrower handlers
   named what they were giving up. Stepping down generically must not
   cost that. */
const RUNG_COST = [
  'the full session',
  'without noise reduction on the caller\'s audio, and without the keyword hints that help '
    + 'the transcriber expect this business\'s own words',
  'using semantic turn detection no longer — this account does not offer it, so calls now use '
    + 'tuned silence detection and callers may be cut off mid-sentence a little more often — '
    + 'and falling back to the previous transcriber',
  'without a written transcript at all, so this call will not appear in the CRM in writing. '
    + 'The conversation itself is unaffected',
  'with nothing but the bare minimum: no tools, so the AI cannot look anything up or record '
    + 'an order on this call',
];

function sessionForRung(rung, { instructions, voice, tools, hearing, gaShape = true }) {
  /* The older session shape has none of the newer fields in it, so its
     only meaningful rung is "simpler turn detection". */
  if (!gaShape) {
    const beta = sessionUpdateBeta({ instructions, voice, tools, hearing: rung >= 1 ? null : hearing });
    if (rung >= 2) beta.session.turn_detection = { ...SERVER_VAD };
    if (rung >= 3) delete beta.session.input_audio_transcription;
    return beta;
  }

  const s = sessionUpdateGA({ instructions, voice, tools, hearing: rung >= 1 ? null : hearing });
  const input = s.session.audio.input;

  /* 1: the two newest fields. Noise reduction did not exist in this
        product a release ago, and keyword hints are newer still — so on
        an account that refuses something, these are the first suspects
        and the cheapest to lose. */
  if (rung >= 1) delete input.noise_reduction;

  /* 2: the previous transcriber, and silence-based turn detection.
        Both are older and more widely available than what rung 0 asks
        for. */
  if (rung >= 2) {
    input.transcription = { model: require('../ai/models').sttFallbackModel(), language: 'en' };
    input.turn_detection = { ...SERVER_VAD };
  }

  /* 3: no written transcript at all. The owner loses the record of the
        call; the caller keeps the call, which is the right trade. */
  if (rung >= 3) delete input.transcription;

  /* 4: nothing left but what a call cannot work without. Turn detection
        stays, because a session without it is precisely the fault this
        ladder exists to prevent. */
  if (rung >= 4) {
    s.session.audio.input = {
      format: input.format,
      turn_detection: { ...SERVER_VAD },
    };
    delete s.session.tools;
  }

  return s;
}

function sessionUpdateGA({ instructions, voice, tools, hearing }) {
  return {
    type: 'session.update',
    session: {
      type: 'realtime',
      /* Audio only. Asking for ['text','audio'] makes GA emit text
         alongside the speech, which costs tokens on every turn and is
         never read on a phone call. */
      output_modalities: ['audio'],
      instructions,
      audio: {
        input: {
          // MIME-style type, as the GA API expects an object here.
          format: { type: 'audio/pcmu' },
          /* =====================================================================
             CLEANING THE AUDIO BEFORE ANYTHING TRIES TO UNDERSTAND IT
             ---------------------------------------------------------------------
             THE OWNER'S REPORT: "the agent must accurately understand
             spoken words without misinterpreting them."

             This is the one setting that helps the MODEL hear, rather
             than only the transcriber. Everything else about accuracy in
             this release is either instructions to the model or hints to
             the transcriber; this is the audio itself.

             `near_field` and not `far_field`, and the choice matters.
             Far-field processing is built for a laptop or conference
             microphone across a room and suppresses accordingly. Applied
             to a phone held against someone's face — which is most
             calls — it over-suppresses, and what goes first is exactly
             what this release is trying to protect: the quiet leading
             consonant of a name or a digit. A caller on speakerphone is
             better served by less suppression than by the wrong kind.

             Set VOICE_NOISE_REDUCTION=far_field for a business whose
             callers are mostly hands-free, or `off` to send the audio
             through untouched.
          ===================================================================== */
          ...noiseReduction(),
          /* WHICH TRANSCRIBER, AND WHY NOT THE CHEAP ONE.
             -----------------------------------------------------------
             A phone line is the hardest audio there is: 8 kHz, one
             byte a sample, compressed for the network, often a
             speakerphone in a noisy room. The "mini" transcriber was
             the default here and it is the one that mis-hears names,
             street addresses and digits — which on an order or a
             callback number is the difference between a record the
             business can act on and one it cannot.

             The full transcriber is used instead. It costs more per
             minute of audio and it is worth it: the transcript IS the
             product for the owner reading their CRM. Overridable with
             MANAGED_AI_STT_MODEL for anyone who would rather have the
             cheaper one.

             Naming the language stops the transcriber guessing on a
             short or noisy first word, which is where mis-hearings
             start on a phone line.

             `keywords` and `prompt` are the first lever this product has
             ever had on the specific mis-hearings an owner complains
             about: the terms are literal words to expect, built from the
             business's own name and the vocabulary of the job. See
             voice/hearing.js — including why every term is sanitised,
             which is that an invalid keyword rejects the whole session
             update and a rejected session update is a silent call. */
          transcription: transcription(hearing),
          /* create_response AND interrupt_response ARE SET ON PURPOSE.
             -----------------------------------------------------------
             They decide whether the model answers by itself when the
             caller stops talking, and whether a caller can talk over
             it. OpenAI's VAD guide documents both fields and states no
             default for either.

             An undocumented default is not something a phone line
             should depend on: if create_response were ever false, the
             model would hear every word and never reply, which is
             exactly the fault this build is fixing and is invisible
             from the outside. Said out loud, it cannot drift. */
          /* =====================================================================
             WHEN HAS THE CALLER FINISHED SPEAKING?
             ---------------------------------------------------------------------
             THE OWNER'S REPORT: "on the call it does not understand
             correctly, it is not smart according to its role, and the chat
             history of the call it writes into the app is totally
             incorrect."

             Those read as three faults and they are substantially one, and
             it is this field. Everything downstream — what the model
             answers, and what the transcriber writes into the owner's CRM —
             is decided by WHERE the caller's speech is cut into turns. Cut
             it in the wrong place and a competent model answers half a
             sentence competently, which is indistinguishable from a stupid
             model, and the record shows fragments that genuinely are "not
             what I spoke".

             `server_vad` cuts purely on silence. It cannot tell the
             difference between someone who has finished and someone who is
             thinking, so on a phone call it cuts at:

               "I'd like two large pepperoni ... and"   [cut]
               "a garlic bread"                         [cut]

             The model is handed "I'd like two large pepperoni and", answers
             it, and the owner's record contains two fragments neither of
             which is a sentence. Every natural pause in an address, a name
             spelled out, or a phone number read in groups does this. The
             faster and more polite the agent is, the worse it gets, because
             it replies into the gap.

             `semantic_vad` is OpenAI's documented answer to exactly this:
             it uses a model to judge whether the caller has actually
             finished a thought, and their VAD guide states it "waits longer
             when the user's speech trails off" and is the mode to choose
             when you want "fewer interruptions or transcripts that aren't
             chunked before the user finishes". That is this product's
             requirement stated in their words.

             `eagerness: 'low'` is chosen deliberately over the default
             ('auto', equivalent to 'medium'). The guide describes low as
             letting the user take their time. A caller ordering food,
             giving an address, or reciting a card number needs exactly
             that; the cost is a slightly longer pause before the agent
             replies, which is what a thoughtful person sounds like anyway
             and is far cheaper than answering the wrong half of a
             sentence.

             Both response fields are still stated out loud for the reason
             given above.
          ===================================================================== */
          turn_detection: turnDetection(),
        },
        output: {
          format: { type: 'audio/pcmu' },
          voice: safeVoice(voice),
        },
      },
      tools: tools || [],
    },
  };
}

function sessionUpdateBeta({ instructions, voice, tools, hearing }) {
  return {
    type: 'session.update',
    session: {
      modalities: ['text', 'audio'],
      instructions,
      voice: safeVoice(voice),
      input_audio_format: 'g711_ulaw',
      output_audio_format: 'g711_ulaw',
      /* Same hints as the GA shape. The two used to be able to drift —
         a deployment on the older shape quietly kept a worse
         transcriber — which is why both now go through one helper. */
      input_audio_transcription: transcription(hearing),
      turn_detection: turnDetection(),
      /* 0.8 was the old value and it is wrong for this job. A
         receptionist reading a business's own prices and hours should
         say the same thing twice when asked twice; sampling variety is
         a feature for creative writing and a defect here. It also
         feeds the "not smart according to its role" complaint: higher
         temperature is where a model starts improvising around its
         brief instead of following it. */
      temperature: 0.6,
      tools: tools || [],
    },
  };
}

/**
 * Bridges one phone call.
 *
 * @param {object} o
 *   o.twilioWs    the open Twilio media-stream socket
 *   o.apiKey      OpenAI key — the platform's, or the customer's for BYO
 *   o.instructions the agent's system prompt, already built
 *   o.voice       which voice to speak with
 *   o.tools       the agent's tools, in OpenAI function format
 *   o.hearing     { keywords, prompt } — what the TRANSCRIBER should
 *                 expect to hear, built for this business by
 *                 voice/hearing.js. Optional: without it the call still
 *                 runs and is still transcribed, just with no hints.
 *   o.onToolCall  async (name, args) => result
 *   o.onEnd       called with { inputTokens, outputTokens, seconds }
 *   o.log         (message, level) => void
 */
function bridgeCall({ twilioWs, apiKey, instructions, voice, tools, hearing, onToolCall, onTurn, onEnd, carrier, log = () => {} }) {
  let openaiWs = null;
  let streamSid = null;

  /* =====================================================================
     THE CARRIERS DO NOT SPEAK THE SAME WEBSOCKET DIALECT, AND THAT IS
     WHY A CALL CONNECTED AND THEN SAT IN SILENCE.

     A caller rang, the call was answered, the AI heard them and
     generated a reply — and the caller heard nothing at all.

     Every audio frame we sent back was built in Twilio's shape:

         { event: 'media', streamSid: '...', media: { payload } }

     Telnyx's client frame schema is { event, media: { payload } } and
     it is declared `additionalProperties: false`. The extra `streamSid`
     makes the whole frame malformed, so Telnyx discarded every one of
     them. From our side the call looked perfect: the model spoke, the
     frames were sent, no error was raised. From the caller's side the
     line was dead.

     The barge-in `clear` frame had the same fault twice over — it sent
     streamSid AND stream_id — so interrupting the AI did not work
     either.

     Frames are now built for whichever carrier is on the other end.
  ===================================================================== */
  const isTelnyx = String(carrier || process.env.VOICE_PROVIDER || 'telnyx').toLowerCase() === 'telnyx';

  /** Audio to play into the call, in the carrier's own shape. */
  function mediaFrame(payloadB64, itemId) {
    /* Remembered so the same bytes coming back can be recognised as
       our own and kept out of the model's ear. See the long note in
       the media handler: this is what replaced trusting the carrier's
       track label, which turned out to be the opposite way round from
       the spec and silenced the caller twice.

       Bounded at roughly three seconds of audio. A frame is 20ms, so
       150 of them is plenty to cover an echo and small enough that the
       lookup stays instant and the memory never grows. */
    if (payloadB64) {
      /* From this moment on, something coming back COULD be our echo.
         Before it, nothing could. */
      everPlayedAudio = true;
      notePlayed(payloadB64, itemId);
      recentlyPlayed.add(payloadB64);
      playedOrder.push(payloadB64);
      if (playedOrder.length > 150) {
        recentlyPlayed.delete(playedOrder.shift());
      }
    }
    if (isTelnyx) return JSON.stringify({ event: 'media', media: { payload: payloadB64 } });
    return JSON.stringify({ event: 'media', streamSid, media: { payload: payloadB64 } });
  }

  /** Drop whatever is queued, because the caller started talking. */
  function clearFrame() {
    if (isTelnyx) return JSON.stringify({ event: 'clear' });
    return JSON.stringify({ event: 'clear', streamSid });
  }

  /* Telnyx needs no stream id to be echoed, so waiting for one would
     mean never sending audio if the start frame were missed. Twilio
     genuinely requires it on every frame. */
  function canSendAudio() {
    return isTelnyx ? true : !!streamSid;
  }
  let startedAt = Date.now();
  let usedGaShape = true;
  /* Tried once and only once: a transcriber that is refused twice is
     a loop, and a loop on a live call is billed by the second. */
  let droppedTranscription = false;
  /* How many times the transcriber has been stepped down for this call.
     Bounded so a refusal cannot become a loop, which on a live call is
     billed by the second. */
  let transcriberAttempt = 0;
  /* Which rung of the fallback ladder this call is on. Only ever moves
     down, so a refusal cannot become a loop — on a live call that is
     billed by the second. */
  let sessionRung = 0;

  /* Sends the session for the current rung, in whichever shape this
     call is using, and asks for the greeting. Through greet(), which is
     idempotent, so a re-sent session cannot produce a second hello on
     top of one the fallback timer already asked for. */
  function sendSessionForRung({ greetAfter = true } = {}) {
    try {
      openaiWs.send(JSON.stringify(sessionForRung(sessionRung, {
        instructions, voice, tools, hearing, gaShape: usedGaShape,
      })));
    } catch (err) {
      log('Could not send the voice session: ' + err.message, 'error');
      return;
    }
    /* ONLY ON A RETRY. The FIRST session must not pull the greeting
       forward: the greeting waits for `session.updated` precisely so it
       cannot be spoken before the audio format and the voice are in
       force, with a timer as the backstop against a slow handshake.
       Greeting 250ms after the first send would undo that and
       reintroduce a fault this file has already been through.

       On a retry it is right, because by then the greeting has usually
       already been asked for and greet() is idempotent — what matters
       is that a call whose first session was refused still gets one. */
    if (greetAfter) setTimeout(greet, 250);
  }
  let closed = false;

  /* Counted here rather than trusted from elsewhere, because this is
     what the customer is billed for. */
  const usage = { inputTokens: 0, outputTokens: 0 };

  /* =====================================================================
     LATENCY, MEASURED RATHER THAN HOPED FOR
     ---------------------------------------------------------------------
     THE OWNER'S INSTRUCTION: "Measure latency at every stage (STT, LLM,
     TTS, network and playback), identify bottlenecks, and continuously
     optimize them... under 1 second from the end of the customer's
     speech to the first audible AI response, ideally 300-700 ms."

     Nothing in this file measured anything. "It feels slow" and "it is
     slow" were the same report, and every change was judged by ear,
     which is how two rounds of threshold tuning were lost earlier in
     this file's history.

     WHAT IS MEASURED, AND WHAT EACH NUMBER ACTUALLY MEANS. The stages
     are not all ours, and pretending otherwise would be the same
     mistake as a test that is kinder than reality:

       answerMs      the caller stopped speaking -> the first byte of
                     the reply left for the carrier. THIS IS THE FIGURE
                     THE OWNER ASKED FOR. It contains the model's own
                     turn-detection wait, its thinking and its speech
                     synthesis, plus whatever we add.
       ourMs         the first byte of the reply reached us -> it left
                     for the carrier. This is the only part that is
                     entirely ours, and it should be a fraction of a
                     millisecond because nothing is buffered.
       lookupMs      time spent inside a document lookup during a turn.
                     Dead air on a live line, and the one stage that
                     can run into seconds.
       heldMs        caller audio we deliberately withheld from the
                     model while deciding whether it was our own echo.

     Kept per turn and summarised at the end of the call, where the
     owner's own log can show it.
  ===================================================================== */
  const timing = {
    turns: [],          // { answerMs, ourMs, lookupMs }
    lookups: [],        // { ms, ok }
    /* The open turn: when the caller stopped, and whether we have
       played anything for it yet. */
    pending: null,
  };

  /* =====================================================================
     WHEN DID THE CALLER ACTUALLY STOP TALKING?
     ---------------------------------------------------------------------
     Not when `input_audio_buffer.speech_stopped` arrives. That event
     fires once turn detection has WAITED through the silence it needs
     to be sure — up to 800ms with silence-based detection, longer on a
     trailing-off sentence with semantic detection. The caller stopped
     talking at the start of that silence and has been waiting ever
     since.

     Anchoring on the event would therefore subtract the single largest
     part of the pause the owner is complaining about, and report a
     flattering number. The first version of this measurement did
     exactly that and read 60ms on a line that a person would hear
     pause for over half a second.

     So the anchor is the last frame of real speech we actually
     forwarded. We see every frame and how loud it is, the time is our
     own wall clock, and it needs nothing from the API.
  ===================================================================== */
  let lastLoudCallerFrameAt = 0;

  function turnEnded(at = lastLoudCallerFrameAt || Date.now()) {
    /* A new turn supersedes an unanswered one — the caller spoke
       again. Recorded as unanswered rather than dropped, because "the
       agent never replied to that" is exactly the fault to see. */
    if (timing.pending && !timing.pending.answeredAt) {
      timing.turns.push({ answerMs: null, unanswered: true });
    }
    timing.pending = { stoppedAt: at, answeredAt: null, lookupMs: 0 };
  }

  function noteLookup(ms, ok) {
    timing.lookups.push({ ms, ok: !!ok });
    if (timing.pending) timing.pending.lookupMs += ms;
  }

  /** The first audio of a reply is on its way to the caller. */
  function firstAudioOut(receivedAt, sentAt) {
    const p = timing.pending;
    if (!p || p.answeredAt) return;
    p.answeredAt = sentAt;
    timing.turns.push({
      answerMs: Math.max(0, sentAt - p.stoppedAt),
      ourMs: Math.max(0, sentAt - receivedAt),
      lookupMs: p.lookupMs,
    });
  }

  function latencyReport() {
    const answered = timing.turns.filter(t => typeof t.answerMs === 'number');
    const values = answered.map(t => t.answerMs).sort((a, b) => a - b);
    const at = (q) => (values.length ? values[Math.min(values.length - 1,
      Math.floor(q * values.length))] : null);
    const sum = (f) => answered.reduce((s, t) => s + (f(t) || 0), 0);
    return {
      turns: timing.turns.length,
      answered: answered.length,
      unanswered: timing.turns.filter(t => t.unanswered).length,
      /* The median is what the caller experiences most of the time and
         the 95th is what makes them say "it keeps pausing", so both are
         reported: an average hides a few terrible turns inside a good
         one. */
      medianAnswerMs: at(0.5),
      p95AnswerMs: at(0.95),
      worstAnswerMs: values.length ? values[values.length - 1] : null,
      /* Ours alone. If this is ever more than a millisecond or two,
         something in this file started buffering. */
      maxOurMs: answered.length ? Math.max(...answered.map(t => t.ourMs || 0)) : null,
      /* Which mode was in force, because the two have very different
         floors: silence-based detection waits 800ms by design and
         nothing can be done about that from here. Without this, a slow
         call on the fallback looks like a regression. */
      turnDetection: turnDetection().type,
      eagerness: turnDetection().eagerness || null,
      lookups: timing.lookups.length,
      lookupMsTotal: timing.lookups.reduce((s, l) => s + l.ms, 0),
      lookupMsInAnsweredTurns: sum(t => t.lookupMs),
      heldFrames: 0,     // filled in at the end from the hold counters
    };
  }

  /* Twilio keeps sending audio while the model is speaking. If the
     caller interrupts, whatever is already queued must be dropped or
     the model talks over them for several seconds. */
  let markQueue = [];
  let lastAssistantItem = null;
  /* Whether the model is speaking RIGHT NOW. Interrupting is only
     meaningful while it is, and asking to cancel when it is not is an
     error rather than a no-op. */
  let responseActive = false;

  /* =====================================================================
     THE TRANSCRIPT, IN THE ORDER IT WAS ACTUALLY SPOKEN
     ---------------------------------------------------------------------
     THE OWNER'S REPORT: "the conversations recorded in each task card's
     Conversations section are frequently inaccurate — that is not what I
     said and not what the agent said."

     Reading the saved conversations back, the WORDS were usually right
     and the ORDER was wrong, which reads far worse than a mis-heard
     word: a reply appears above the question it answers, so the AI looks
     as though it answered something nobody asked.

     The cause is in the API's timing, and it is not a bug there. Two
     different clocks were being treated as one:

       - what the CALLER said is transcribed by a separate speech model,
         and the text arrives when that model finishes — hundreds of
         milliseconds after they stopped speaking, and routinely AFTER
         the AI has already begun, and sometimes finished, replying.
       - what the AI said is known when it finishes speaking.

     The record was written in the order the TEXT arrived, so a quick
     reply overtook the question. On a fast exchange — exactly the
     efficient, short conversation this build is trying to produce — it
     happens on nearly every turn.

     So a turn's PLACE is taken at the moment it happens, in real time
     (`input_audio_buffer.committed` for the caller, `response.created`
     for the AI), and its WORDS are filled in whenever they arrive. The
     record is then written in spoken order, whatever order the text
     turned up in.

     The sequence number travels with the turn so the business's own app
     can insert it correctly too — it receives these over a network,
     which is one more place the order can be lost.
  ===================================================================== */
  let turnSeq = 0;
  /* id → sequence. Bounded: a long call is a few hundred turns, and an
     entry is removed as soon as its words arrive. */
  const turnSlots = new Map();
  /* What has already been written, so the same line is never recorded
     twice when the API emits both the old and the new event name for
     it. */
  const turnsEmitted = new Set();

  /* The highest sequence handed to each speaker so far. Used to place a
     turn whose reservation is missing — see emitTurn. */
  let lastSeqOf = { customer: 0, agent: 0 };

  function reserveTurn(who, id) {
    if (!id || turnSlots.has(id)) return;
    const seq = ++turnSeq;
    lastSeqOf[who] = seq;
    turnSlots.set(id, { who, seq, at: new Date().toISOString() });
    /* A call that somehow never resolves its slots must not grow
       without bound. Oldest first, because those are the ones whose
       text is never coming. */
    if (turnSlots.size > 400) {
      const oldest = turnSlots.keys().next().value;
      turnSlots.delete(oldest);
    }
  }

  function emitTurn(who, id, text, { failed = false } = {}) {
    if (!onTurn) return;
    const clean = typeof text === 'string' ? text.trim() : '';
    if (!clean && !failed) return;          // nothing was said

    /* One line, one entry — however many event names it arrives under. */
    const fingerprint = `${who}:${id || ''}:${clean}`;
    if (turnsEmitted.has(fingerprint)) return;
    turnsEmitted.add(fingerprint);

    /* =====================================================================
       THE SLOT IS KEPT, NOT CONSUMED
       ---------------------------------------------------------------------
       It used to be deleted here, and that quietly undid the ordering
       this whole mechanism exists for.

       One spoken turn can reach us under more than one event name, and
       a response can carry more than one audio item. The first of them
       found the reservation and took its sequence; the second found the
       slot gone — because the first had just deleted it — and fell
       through to the branch below, which allocated a BRAND NEW number
       at the END of the call so far. So a second fragment of the same
       sentence was filed after everything that had happened since,
       including the agent's reply to it.

       The slot is now left in place, so every event for one spoken turn
       agrees about where that turn belongs. Equal sequences keep their
       arrival order, which for two items of one response is the order
       they were spoken. The map is still bounded by the sweep in
       reserveTurn.
    ===================================================================== */
    const slot = (id && turnSlots.get(id)) || null;

    /* =====================================================================
       AND WHEN THERE IS GENUINELY NO RESERVATION
       ---------------------------------------------------------------------
       `++turnSeq` was the old answer, and on a phone call it is
       precisely the wrong one — it is the answer that produces the
       complaint. The caller's words are transcribed by a separate model
       and arrive hundreds of milliseconds late, routinely after the
       agent has already replied. Putting them at the end of the
       sequence therefore files the QUESTION BELOW ITS OWN ANSWER, which
       is the "that is not what I spoke" the owner is reading.

       A caller turn with no reservation is placed immediately BEFORE
       the agent's most recent turn instead, because that is what
       actually happened: they spoke, and then the agent answered. A
       fractional step keeps every reserved integer exactly where it is
       and needs no renumbering.

       An agent turn with no reservation really does belong at the end —
       the agent's words are known the moment it finishes saying them,
       so there is nothing late about them.
    ===================================================================== */
    let seq;
    let at;
    if (slot) {
      seq = slot.seq;
      at = slot.at;
    } else if (who === 'customer' && lastSeqOf.agent > lastSeqOf.customer) {
      seq = lastSeqOf.agent - 0.5;
      at = new Date().toISOString();
    } else {
      seq = ++turnSeq;
      lastSeqOf[who] = seq;
      at = new Date().toISOString();
    }

    onTurn({
      who,
      /* Said plainly in the record rather than left blank, because a
         blank line reads as though nobody spoke. */
      text: clean || '(this line could not be transcribed)',
      seq,
      at,
      notTranscribed: failed || undefined,
    });
  }

  /* The opening greeting: asked for once, only after the session has
     been applied, with a timer so a missing confirmation cannot leave
     the caller in silence. */
  let greeted = false;
  let greetFallback = null;

  /* =====================================================================
     IS THE CALLER BEING HEARD AT ALL?
     ---------------------------------------------------------------------
     Three separate faults have now produced the same symptom: the AI
     greets the caller and then never speaks again. From the outside
     they are indistinguishable, and each one cost a round of guessing.

     They are distinguishable from in here. If frames are arriving, the
     caller is being heard and the fault is further along; if none are,
     the carrier is not sending us the caller at all and no amount of
     work on the model will help.

     So the call says which, in the log the business reads, within a
     few seconds of the greeting finishing.
  ===================================================================== */
  let inboundFrames = 0;
  let heardWatchdog = null;

  /* =====================================================================
     DO NOT POUR AUDIO IN BEFORE THE MODEL KNOWS WHAT FORMAT IT IS
     ---------------------------------------------------------------------
     The carrier starts sending the caller's audio the instant the call
     connects — before our session has been applied. Until it is, the
     model expects its default 24kHz studio audio, and we would be
     handing it 8kHz telephone audio: a burst of noise at the head of
     the input buffer, in a format the model was never told about.

     So the caller's audio WAITS for the session — and waiting means
     held, not thrown away. An earlier version of this dropped those
     frames, which silently swallowed the first words of anyone who
     started speaking over the greeting. They are queued instead and
     handed to the model the instant the session is in force.

     This is tied to the greeting rather than to session.updated alone,
     so the two can never disagree: whichever way the session settles —
     confirmed, or the two-second fallback — audio starts flowing at
     the same moment the AI starts speaking. It cannot leave the caller
     permanently unheard waiting for a confirmation that never comes.
  ===================================================================== */
  let sessionReady = false;
  /* Held, not dropped. Bounded at roughly four seconds of audio: long
     enough to cover any sane startup, short enough that a session
     which never settles cannot grow this without limit. */
  const audioBeforeReady = [];
  const MAX_HELD_FRAMES = 200;
  /* What arrived on a track whose owner was not yet known, while our
     own audio was playing. Held PER TRACK, because the whole point is
     that one of them turns out to be the caller and the other turns
     out to be us — and they must not be mixed into one queue.

     Bounded at roughly two seconds per track: long enough to cover the
     moment of uncertainty at the start of a call, short enough that a
     track which never resolves cannot grow without limit. */
  const heldByTrack = new Map();
  const MAX_HELD_PER_TRACK = 100;

  /* How much of what is held for a side is actual speech, as opposed to
     the quiet of an open line. Used to tell a caller's brief word from
     a sustained echo of our own sentence — see resolveHeld. */
  const heldSpeech = new Map();

  function holdWhileUndecided(label, payload, loudness) {
    if (!heldByTrack.has(label)) heldByTrack.set(label, []);
    const q = heldByTrack.get(label);
    q.push(payload);
    if (loudness > QUIET) heldSpeech.set(label, (heldSpeech.get(label) || 0) + 1);
    /* The newest words are the ones still worth answering. */
    if (q.length > MAX_HELD_PER_TRACK) q.shift();
  }

  /* Anything waiting on a verdict for this track. */
  function held(label) {
    const q = heldByTrack.get(label);
    return !!(q && q.length);
  }

  function heldCount(label) {
    const q = heldByTrack.get(label);
    return q ? q.length : 0;
  }

  /* Settle one track that is still waiting on a verdict, now that our
     own voice has stopped. A track can be here two ways and they
     deserve opposite answers.

     TOO LITTLE SOUND TO JUDGE — a caller who said one short word.
     There is no evidence against it and a word is exactly what must
     not be lost, so it goes in.

     ENOUGH SOUND, SCORING IN THE MIDDLE — it resembled what we played
     without clearly matching it. A sustained stretch that half-matches
     our own sentence is far more likely to be our echo than a stranger
     who happens to half-match it, so it is discarded; the caller, if
     it is one, is still speaking and the next frames go straight
     through. */
  function resolveHeld(label) {
    if (!held(label)) return;
    const latest = classifier.judge(label);
    if (latest.verdict === 'ours') {
      echoFramesDropped += heldCount(label);
      dropHeld(label);
      return;
    }
    if (latest.verdict === 'theirs') noteTrackVerdict(label, 'theirs');

    /* AN ECHO STOPS WHEN WE STOP. A CALLER DOES NOT.
       -------------------------------------------------------------------
       This is the rule that makes the held audio safe to release, and it
       needs no comparison, no threshold and no luck.

       Recognising our own voice by its shape is a best-effort thing: it
       works when the clocks line up and degrades when the machine is
       busy. For a while this code released held audio whenever
       recognition had not PROVEN it ours — which meant that on a loaded
       server our own greeting went into the model after all, and the
       agent answered itself. Measured: the echo tests failed about one
       run in three, and it was the product failing, not the test.

       But the moment our own playout ends, the two become trivially
       distinguishable. Our echo ends with it, within the carrier's
       delay. A caller carries on talking. So:

         - a side still speaking into our silence is the caller, and
           everything held for it is delivered;
         - a side that fell quiet exactly when we did was our own voice,
           and what is held for it is dropped unheard;
         - until one of those is true, it waits.

       Nothing is lost either way: a caller who has stopped talking has
       said their piece and it is already in, and an echo nobody hears
       costs nothing. */
    const quietFor = Date.now() - (playoutUntil + HALF_DUPLEX_TAIL_MS);
    const spokeIntoOurSilence = classifier.speechWhileSilent(label);

    /* AN ECHO OF A LONG SENTENCE IS LONG.
       -------------------------------------------------------------------
       The rule above cannot, on its own, tell a caller who said one word
       over the greeting and then waited from an echo that stopped when
       we did: both fall silent at the same moment. But our greeting runs
       for seconds, so an echo of it runs for seconds too. A word does
       not.

       So a brief held utterance is treated as the caller's and
       delivered. Being wrong costs a fraction of a second of our own
       voice reaching the model; being wrong the other way loses the
       caller's word entirely, with nothing to correct it. */
    const spokenWhileHeld = heldSpeech.get(label) || 0;
    /* A SHORT BURST IS JUDGED ON WHAT IT SOUNDS LIKE, NOT ONLY ON ITS
       LENGTH.
       -----------------------------------------------------------------
       The exemption below exists for a caller who says one word over
       the greeting and then waits. But the echo of a SHORT reply is
       brief too, and length alone cannot tell those apart — measured:
       during a conversation of short replies the agent interrupted
       itself twice, because each short echo was released as though it
       were a caller's word.

       There is evidence available even when there is not enough for a
       verdict: how much the burst resembles the audio we just played.
       A copy of our own reply scores high; a person's word does not.
       So the exemption applies only to something that does NOT sound
       like us. */
    const soundsLikeUs = latest.score >= ECHO.ECHO_SCORE;
    const briefEnoughToBeAWord = spokenWhileHeld > 0
      && spokenWhileHeld < QUIET_FRAMES_TO_JUDGE
      && !soundsLikeUs;

    if (latest.verdict !== 'theirs' && !spokeIntoOurSilence && !briefEnoughToBeAWord) {
      if (quietFor < ECHO_SETTLES_MS) return;      // still deciding; keep holding
      echoFramesDropped += heldCount(label);
      dropHeld(label);
      if (!echoByItsSilenceLogged) {
        echoByItsSilenceLogged = true;
        log(`Track "${label}" fell silent the moment we did, so what it sent while we were `
          + 'speaking was our own voice — not passed to the model.');
      }
      return;
    }

    /* ANYTHING SPEAKING INTO OUR SILENCE IS DELIVERED.
       -------------------------------------------------------------------
       This used to throw away held audio whose score merely LEANED
       towards ours — on the reasoning that a sustained half-match is
       more likely to be our echo than a stranger who half-matches us.
       That reasoning is fine and the behaviour was still wrong, because
       the two mistakes do not cost the same.

       Discarding here loses the caller's words outright, with nothing to
       correct it and nothing in the log: the agent heard nothing and did
       nothing, which is the fault reported four releases running.
       Delivering a stretch that turns out to be our echo costs a moment
       of the agent hearing itself, and the judgement that follows ends
       it.

       Caught by a test where the carrier's track names were the other
       way round: the caller's own words scored in the middle for a
       second and were silently binned. */
    flushHeldAudio(label);
  }

  /* AND IT MUST NOT WAIT FOR THE NEXT FRAME TO ARRIVE.
     -------------------------------------------------------------------
     Releasing held audio only when another frame turns up was a hole of
     exactly the kind this whole fix exists to close: a caller who says
     one word and then waits for an answer produces no further frames,
     so their word would sit in the queue until the call ended. The
     carrier does keep streaming on a `both_tracks` connection — but
     "the carrier will surely send something" is the assumption that
     already cost two releases, so nothing is left resting on it.

     This runs a few times a second, costs nothing, and releases held
     audio the moment our own voice has finished. */
  /* IF THE SIDE WE ARE LISTENING TO GOES DEAD, LISTEN TO THE OTHER ONE.
     -------------------------------------------------------------------
     The model's own turn detection needs an unbroken stream: it decides
     the caller has finished by hearing a PAUSE, and a pause is audio.
     Starve it and it never decides anything, so the agent never
     answers — which is the worst of all the faults on this call and the
     one reported most often.

     So the side being forwarded has to be one that is actually still
     sending. A carrier can stop sending a track mid-call — a leg put
     on hold, a renegotiated stream — and without this the agent would
     go deaf for the rest of the call with nothing in the log to say
     why. Caught by a test where the chosen side fell silent and the
     caller was never heard again. */
  function keepTheStreamAlive() {
    if (!forwardTrack) return;
    const mine = lastFrameAt.get(forwardTrack) || 0;
    if (Date.now() - mine <= STREAM_GONE_MS) return;

    for (const [label, at] of lastFrameAt) {
      if (label === forwardTrack) continue;
      if (Date.now() - at > STREAM_GONE_MS) continue;
      if (classifier.decided(label) === 'ours') continue;
      log(`Track "${forwardTrack}" has stopped sending — listening to "${label}" instead.`,
        'warn');
      forwardTrack = label;
      forwardTrackProven = classifier.decided(label) === 'theirs';
      flushHeldAudio(label);
      return;
    }
  }

  const heldSweep = setInterval(() => {
    if (closed) return;
    keepTheStreamAlive();
    if (weAreSpeaking()) return;
    for (const label of Array.from(heldByTrack.keys())) resolveHeld(label);
  }, 150);
  if (heldSweep.unref) heldSweep.unref();

  function dropHeld(label) {
    const q = heldByTrack.get(label);
    if (q) q.length = 0;
    heldSpeech.set(label, 0);
  }

  /* Sends everything this track said while its verdict was still open,
     in the order it was said, and says so where an engineer can see
     it. */
  function flushHeldAudio(label) {
    const q = label === undefined ? null : heldByTrack.get(label);
    if (!q || !q.length) return;
    if (!openaiWs || openaiWs.readyState !== WebSocket.OPEN) {
      q.length = 0;
      return;
    }
    const n = q.length;
    for (const held of q) {
      openaiWs.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: held }));
    }
    q.length = 0;
    heldSpeech.set(label, 0);
    heldFramesFlushed += n;
  }

  /* The audio we have just played into the call, so the same bytes
     echoing back are recognised as ours rather than mistaken for the
     caller. Identity, not labels — see the media handler. */
  const recentlyPlayed = new Set();
  const playedOrder = [];
  let echoFramesDropped = 0;
  /* Counted separately from the echo, because they mean opposite
     things: an echo dropped is the guard working, and a caller's frame
     held is the guard costing the caller a moment. Reported in the
     same line so the two can never be confused again — they were, and
     that is why this took three releases to find. */
  let heldFramesFlushed = 0;
  /* Frames the caller spoke while the AI was still talking, which now
     reach the model instead of being thrown away. Counted so the log
     can show that barge-in is working rather than leaving it to be
     inferred from a caller's complaint. */
  let bargeInFrames = 0;
  /* Fragments of a sentence the caller had already cut off, which used
     to be played to them a moment after the line went quiet. */
  let staleFramesDropped = 0;
  /* How many times the caller talked over the agent and was given the
     floor properly. */
  let interruptions = 0;

  /* WHOSE VOICE IS THIS? — decided by comparing the shape of each
     incoming track against the shape of the audio we actually played,
     which is the only signal on this line that is neither a guess nor
     a race. See voice/echo-classifier.js for why every cheaper answer
     was tried on a real line and failed. */
  const classifier = createEchoClassifier();
  let everPlayedAudio = false;

  /* THE ONE TRACK THE MODEL HEARS. Null until a frame has arrived.
     `forwardTrackProven` is false while it is only the first track we
     happened to see, and true once there is evidence it is the
     caller. */
  let forwardTrack = null;
  let forwardTrackProven = false;
  /* Frames from the side of the call that is not being forwarded. They
     used to be appended too, which gave the model two interleaved
     conversations to listen to. */
  let otherTrackFramesDropped = 0;
  /* When each side of the call last sent us anything. */
  const lastFrameAt = new Map();
  /* A side that has sent nothing for this long has stopped. */
  const STREAM_GONE_MS = 400;
  /* How long after our own audio ends an echo of it may still arrive.
     Past this, a side that has gone quiet was echoing us. */
  const ECHO_SETTLES_MS = Number(process.env.VOICE_ECHO_SETTLES_MS) || 500;
  let echoByItsSilenceLogged = false;

  /* Said once per track, the first time it is known, so that "it
     greeted and then heard nothing" can never again be diagnosed by
     guesswork. */
  const trackVerdicts = new Map();
  function noteTrackVerdict(label, who) {
    if (trackVerdicts.get(label) === who) return;
    trackVerdicts.set(label, who);
    log(who === 'theirs'
      ? `Listening to the caller on track "${label || '(unlabelled)'}".`
      : `Our own voice comes back on track "${label || '(unlabelled)'}" and is being kept out.`,
    'info');
  }

  /* =====================================================================
     WHEN WILL THE CALLER HAVE FINISHED HEARING US?
     ---------------------------------------------------------------------
     Half duplex has to be measured against PLAYOUT, not against when we
     happened to hand the audio over. The model does not speak in real
     time: it can push three seconds of speech down the socket in a few
     milliseconds. Timing the gate from "the last frame we sent" would
     then open it almost immediately, while the carrier is still playing
     those three seconds into the call — and the echo of them would walk
     straight back in. That is the same fault as before wearing a watch.

     So each frame advances a running "we are still talking until"
     mark by exactly its own duration. G.711 at 8kHz is one byte per
     sample, so the bytes in a frame ARE its milliseconds times eight.
     A burst of audio closes the gate for as long as that audio lasts,
     which is the honest answer.

     The tail afterwards is deliberately short. Every millisecond of it
     is time a caller can start speaking and not be heard, so it covers
     the carrier's own buffer and no more.
  ===================================================================== */
  let playoutUntil = 0;
  const HALF_DUPLEX_TAIL_MS = Number(process.env.VOICE_HALF_DUPLEX_TAIL_MS) || 250;

  /* HOW MUCH OF EACH SENTENCE THE CALLER HAS ACTUALLY HEARD.
     -------------------------------------------------------------------
     On a WebSocket connection the model has NO IDEA how much of its own
     audio reached the caller — OpenAI's own guide is explicit about it:
     over WebRTC or SIP the server holds the output buffer and can trim
     it itself, but "with a WebSocket connection the client manages
     audio playback, and thus must stop playback and handle
     truncation."

     We were not handling it, and that is the whole of the reported
     fault. When a caller talks over the agent we throw away whatever
     the carrier still has queued — so the caller hears half a sentence
     — but the model was never told. Its memory kept the ENTIRE
     sentence, every word of it, including the three seconds the caller
     never heard. Its next line then followed on from words that, to
     the caller, were never spoken: half a sentence, a pause, and then
     a reply to nothing.

     So each sentence's playout is tracked here, and on an interruption
     the model is told exactly how many milliseconds of it were really
     heard. */
  const itemPlayout = new Map();          // item id -> { firstFrom, ms }
  /* The sentence whose audio is in the caller's ear at this moment. */
  let itemBeingHeard = null;
  /* Sentences the caller cut off. Any audio still arriving for one of
     these is stale and must never reach the carrier. */
  const abandonedItems = new Set();

  function notePlayed(payloadB64, itemId) {
    /* base64 → bytes → milliseconds of 8kHz G.711. */
    const bytes = Math.floor((String(payloadB64 || '').length * 3) / 4);
    const ms = Math.max(0, Math.round(bytes / 8));
    /* WHEN this frame will be audible in the call, not when we handed
       it over — the model can push three seconds of speech down the
       socket in a few milliseconds, so the two are nothing alike. The
       echo comparison is only meaningful against the real schedule. */
    const from = Math.max(playoutUntil, Date.now());
    playoutUntil = from + ms;
    classifier.wePlayed(payloadB64, from);

    if (itemId) {
      /* WHAT THE CALLER IS HEARING RIGHT NOW.
         ----------------------------------------------------------------
         Deliberately not the same thing as "the model is generating a
         reply". The model pushes six seconds of speech down the socket
         in under two, so for most of the time the caller is listening
         to a sentence the model considers finished. Interruptions
         happen in that window more often than anywhere else — and the
         code keyed its truncation to generation, so for the commonest
         timing of all it threw the sentence's identity away and never
         told the model what the caller had heard. */
      itemBeingHeard = itemId;
      const seen = itemPlayout.get(itemId);
      if (seen) seen.ms += ms;
      else itemPlayout.set(itemId, { firstFrom: from, ms });
      /* One entry per sentence, and a call is minutes long. */
      if (itemPlayout.size > 50) {
        itemPlayout.delete(itemPlayout.keys().next().value);
      }
    }
  }

  /** Milliseconds of this sentence the caller has really heard by now.
   *  The carrier plays continuously from the first frame's playout
   *  moment, so the honest answer is the time since then — never more
   *  than the sentence actually contains. */
  function msHeardOf(itemId) {
    const seen = itemPlayout.get(itemId);
    if (!seen) return 0;
    const elapsed = Date.now() - seen.firstFrom;
    return Math.max(0, Math.min(seen.ms, Math.round(elapsed)));
  }

  /* WE HAVE STOPPED SPEAKING, BECAUSE WE JUST THREW THE AUDIO AWAY.
     -------------------------------------------------------------------
     This was the second half of the same fault. Clearing the carrier's
     queue stops the sound instantly, but `playoutUntil` still said we
     were mid-sentence for every second of the audio we had just
     discarded — up to five or six of them. For all that time the
     bridge believed its own voice was in the air, so the caller's
     reply was held back as possible echo.

     In other words: the caller interrupts, the agent goes quiet, the
     caller speaks — and is not heard, for seconds, because of audio
     nobody will ever play. "It does not listen to what I say", exactly
     as reported. */
  function stoppedSpeaking() {
    playoutUntil = Date.now();
  }

  function weAreSpeaking() {
    return playoutUntil > 0 && Date.now() < (playoutUntil + HALF_DUPLEX_TAIL_MS);
  }

  /* What this carrier actually calls its tracks. Reported once, so
     nobody has to infer it from symptoms again. */
  const trackLabelsSeen = new Map();

  function watchForCallerAudio() {
    if (heardWatchdog) return;
    heardWatchdog = setTimeout(() => {
      if (closed) return;
      /* Everything learned about this call's audio, in one line. The
         track labels are included because three rounds were spent
         inferring them from symptoms. */
      const labels = [...trackLabelsSeen.entries()]
        .map(([name, n]) => `${name}=${n}`).join(', ') || 'none';

      if (inboundFrames > 0) {
        log(`The caller is being heard: ${inboundFrames} audio frames so far `
          + `(carrier track labels: ${labels}; ${echoFramesDropped} frames of our own voice `
          + 'were recognised and kept out'
          + (forwardTrack ? `; the model is listening to track "${forwardTrack}" only` : '')
          + (otherTrackFramesDropped
            ? `; ${otherTrackFramesDropped} frames from the other side of the call were not `
              + 'mixed into it' : '')
          + (interruptions ? `; the caller took the floor ${interruptions} time(s)` : '')
          + (staleFramesDropped ? `; ${staleFramesDropped} stale frames of a cut-off `
            + 'sentence were not played' : '')
          + ').');
        return;
      }
      log('The caller cannot be heard: the carrier has sent no audio from them at all. '
        + 'The AI will greet them and then appear to ignore everything they say. This is a '
        + 'carrier streaming setting, not the AI — check that the number\'s stream is '
        + 'configured to send the call\'s audio.', 'error');
    }, 8000);
    if (heardWatchdog.unref) heardWatchdog.unref();
  }

  function greet() {
    if (greeted) return;
    greeted = true;
    /* From here the model's audio settings are in force, so the
       caller's audio can safely be passed to it. See sessionReady. */
    sessionReady = true;
    /* Anything the caller said while we were getting ready goes now,
       in the order they said it. */
    if (audioBeforeReady.length && openaiWs && openaiWs.readyState === WebSocket.OPEN) {
      log(`Sending the model the ${audioBeforeReady.length} audio frames the caller spoke `
        + 'while the session was being set up.');
      for (const held of audioBeforeReady) {
        openaiWs.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: held }));
      }
    }
    audioBeforeReady.length = 0;
    if (greetFallback) clearTimeout(greetFallback);
    if (openaiWs && openaiWs.readyState === WebSocket.OPEN) {
      openaiWs.send(JSON.stringify({ type: 'response.create' }));
    }
  }

  /* A model that answers each tool result with another tool call loops
     forever, and every loop is billed. Testing found exactly this: a
     mock that always responded produced 39,790 audio chunks and 13
     million tokens from a single call before it was stopped.

     On a real call that is a runaway bill and a caller hearing nothing.
     So tool calls are capped per turn, and the model is told plainly to
     answer with what it already has. */
  const MAX_TOOL_CALLS_PER_TURN = 6;
  let toolCallsThisTurn = 0;

  /* =====================================================================
     THE SAME QUESTION IS NOT ASKED TWICE IN ONE CALL
     ---------------------------------------------------------------------
     A document lookup leaves this server, crosses the open link to the
     business's own computer, searches their files and comes back. On
     domestic broadband that is most of a second, and the caller hears
     silence for all of it.

     Last round the agent was told — correctly — to look things up
     before answering, every time. The unintended consequence is that a
     caller who asks what is on the menu and then asks the price of one
     of the items pays that round trip TWICE for the same document, and
     a model re-checking itself can pay it three times in one turn.

     So a successful lookup is remembered for the length of the call.

     ONLY get_business_info. Nothing that CHANGES anything is ever
     cached: ordering the same pizza twice in one call is two orders,
     and an allow-list rather than a deny-list means a tool added later
     is not silently cached by default.

     In memory, for this call, and gone when it ends. The documents
     stay on the owner's computer; this holds an answer the agent is
     already saying out loud, for as long as the conversation it belongs
     to.
  ===================================================================== */
  const CACHEABLE_TOOLS = new Set(['get_business_info']);
  const lookupCache = new Map();
  const MAX_CACHED_LOOKUPS = 40;
  let lookupsAnsweredFromMemory = 0;

  /* The allow-list is the ONLY thing keeping an action out of here, and
     it is deliberately the only thing.

     An earlier version also required an argument called `question`,
     which happened to exclude order-taking as a side effect. Mutation
     testing showed the consequence: adding create_order to the
     allow-list broke nothing, because the second guard silently caught
     it. Two guards where one is dead weight means the live one is
     untested — and this is not a guard to discover is missing. A
     caller who orders a margherita, changes their mind and orders
     another margherita must get two pizzas.

     So the key is built from ALL of the arguments, and the allow-list
     stands alone and is tested. */
  function cacheKeyFor(name, args) {
    if (!CACHEABLE_TOOLS.has(name)) return null;
    if (lookupCache.size >= MAX_CACHED_LOOKUPS) return null;
    /* "What pizzas do you have?" and "what pizzas do you have" are one
       question. Punctuation and spacing are all that differ between a
       caller repeating themselves and a model re-checking itself. Keys
       are sorted so two orderings of the same arguments are one key. */
    let shape;
    try {
      shape = JSON.stringify(args ?? {}, Object.keys(args ?? {}).sort());
    } catch { return null; }
    const normalised = shape.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    return normalised && normalised !== '' ? `${name}:${normalised}` : null;
  }

  /* A call that never ends is a bill that never stops. Twilio times out
     eventually, but not before real money is spent. */
  const MAX_CALL_SECONDS = Number(process.env.MAX_CALL_SECONDS) || 600;

  const hardStop = setTimeout(() => {
    log(`Call reached the ${MAX_CALL_SECONDS}s limit — ending it.`, 'warn');
    endCall('max_duration');
  }, MAX_CALL_SECONDS * 1000);
  if (hardStop.unref) hardStop.unref();

  /* Which model names are still untried, in order. */
  let remainingModels = modelCandidates();
  let currentModel = null;

  function connectToModel() {
    currentModel = remainingModels.shift();
    if (!currentModel) {
      log('No realtime model could be reached — every model name was refused.', 'error');
      endCall('model_unavailable');
      return;
    }

    openaiWs = new WebSocket(OPENAI_REALTIME_URL(currentModel), {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        /* NO OpenAI-Beta header. See the note at the top of this file:
           sending it is refused by the GA interface and is what made
           every call answer and then sit in silence. */
        'OpenAI-Safety-Identifier': safetyIdentifier(),
      },
    });

    /* The handshake can be refused before the socket ever opens, and
       `error` alone reports only "Unexpected server response: 403",
       which tells the owner nothing. This reads the real status and
       body so the reason is written down in plain words. */
    openaiWs.on('unexpected-response', (_req, res) => {
      let body = '';
      res.on('data', (c) => { if (body.length < 2000) body += c.toString(); });
      res.on('end', () => {
        const detail = explainHandshake(res.statusCode, body, currentModel);
        /* A model that this account cannot use is worth retrying with
           the next name; anything else is a real fault and retrying
           would only waste the caller's time. */
        if (res.statusCode === 404 && remainingModels.length) {
          log(`${detail} Trying ${remainingModels[0]} instead.`, 'warn');
          /* Same trap as in the preflight below: a socket stripped of
             its listeners still emits an error as it is discarded, and
             an error with no listener is an uncaught exception that
             takes the server down — during a live call. The deaf
             handler absorbs it. */
          try {
            openaiWs.removeAllListeners();
            openaiWs.on('error', () => {});
            openaiWs.terminate();
          } catch {}
          connectToModel();
          return;
        }
        log(detail, 'error');
        endCall('model_rejected:' + res.statusCode);
      });
    });

    openaiWs.on('open', () => {
      log(`Connected to the voice model (${currentModel}).`);
      /* Sent through the ladder so the first attempt and every retry go
         by the same route. Two senders would be two things to keep in
         step, and this file has already been bitten once by exactly
         that. */
      sendSessionForRung({ greetAfter: false });

      /* SPEAK FIRST — BUT NOT BEFORE THE SESSION HAS BEEN APPLIED.
         --------------------------------------------------------------
         The caller should not have to say hello twice, so we ask for a
         greeting rather than waiting. The question is WHEN.

         This used to be a flat 300ms timer, which is a race. The
         session we just sent is what tells the model to speak G.711
         mu-law at 8kHz; until it has been applied the model's default
         is 24kHz PCM. A greeting generated in that window comes back
         in the wrong format, and we hand it to the carrier as though
         it were mu-law — which the caller hears not as silence but as
         garble: a word or two, then noise.

         So the greeting waits for `session.updated`, which is the
         model confirming the settings are in force. The timer stays
         only as a fallback: if that confirmation never arrives, a
         greeting in a doubtful format is still better than a caller
         listening to nothing. */
      greetFallback = setTimeout(() => {
        if (greeted) return;
        log('The model did not confirm the session in time; greeting anyway.', 'warn');
        greet();
      }, 2000);
      if (greetFallback.unref) greetFallback.unref();
    });

    openaiWs.on('message', (raw) => handleModelMessage(raw));

    openaiWs.on('error', (err) => {
      log('Voice model connection failed: ' + err.message, 'error');
      /* Never leave the caller in silence — section 28. The TwiML
         fallback is played by the route that owns this socket. */
      endCall('model_error');
    });

    openaiWs.on('close', () => { if (!closed) endCall('model_closed'); });
  }

  async function handleModelMessage(raw) {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }

    switch (msg.type) {
      case 'error': {
        const m = msg.error?.message || 'unknown';

        /* =====================================================================
           A REJECTED SESSION MUST NEVER LEAVE A CALL WITH NO TURN DETECTION
           ---------------------------------------------------------------------
           THE OWNER'S REPORT: "on the call it greets, when I speak no
           reply comes back nor does it listen."

           That is the exact signature of a session.update the API
           refused. The greeting is asked for on a timer so a slow
           handshake is not dead air, so it plays — and then the session
           carrying TURN DETECTION was never accepted, so the model never
           decides the caller has finished speaking and never answers.
           From the outside: a polite hello, then nothing.

           WHAT USED TO BE HERE, AND WHY IT BROKE
           This block decided WHICH field to drop by pattern-matching the
           error text: one matcher for the transcriber, one for keywords,
           one for semantic turn detection. That works only while you can
           predict every refusal, and the last two releases added four new
           fields to the session — semantic_vad, a newer transcriber,
           keyword hints, and noise reduction.

           `noise_reduction` had no matcher. A refusal of it says
           "Unknown parameter", which is exactly what the GA-shape test
           further down matches, so the answer was to re-send the session
           in the OLD BETA SHAPE — which the GA API refuses outright.
           Greeting, then silence, and a logged cause naming the wrong
           thing entirely. I added that field; this is my regression.

           SO IT NO LONGER GUESSES.
           On ANY session rejection it steps down to a simpler session
           and tries again. Each rung drops the most optional thing
           remaining, and the last rung is a session with nothing in it
           that an account can plausibly refuse. The call survives even a
           refusal nobody has seen before, which is the only property
           that actually matters here — every one of these failures
           sounds identical on the phone, and the caller has hung up long
           before anyone reads a log.

           The rungs, in order:
             0  everything: semantic turn detection, the current
                transcriber with keyword hints, noise reduction
             1  drop noise reduction and the hints — the newest fields,
                and the likeliest to be unknown to an older account
             2  drop to the previous transcriber and silence-based turn
                detection
             3  no transcription at all
             4  bare: instructions, voice, formats, turn detection

           Turn detection is present on every rung INCLUDING the last,
           because a session without it is the fault being fixed.
        ===================================================================== */
        if (isSessionRejection(m) && sessionRung < SESSION_RUNGS - 1) {
          sessionRung += 1;
          log(`The voice session was refused (${m}). Retrying ${RUNG_COST[sessionRung] || 'more simply'}`
            + ` (step ${sessionRung} of ${SESSION_RUNGS - 1}). The caller's call is unaffected.`, 'warn');
          sendSessionForRung();
          return;
        }

        /* OUT OF GA RUNGS: TRY THE OLDER SESSION SHAPE ONCE.
           --------------------------------------------------------------
           The last thing to try, and it has to stay. An account still on
           the previous realtime interface refuses the GA shape at every
           rung, because the complaint is about the SHAPE rather than
           about any field inside it — so simplifying the contents never
           helps. One attempt in the old shape, then the ladder starts
           again from the top in that shape.

           Deliberately last rather than first: the GA API refuses the
           beta shape outright, so trying it early would turn a
           recoverable refusal into a dead call. That is exactly the
           sequence that produced this bug report. */
        if (isSessionRejection(m) && usedGaShape) {
          usedGaShape = false;
          sessionRung = 0;
          log('The voice session was refused at every level in the current shape; trying the '
            + 'older session shape. Note which one works and simplify this.', 'warn');
          sendSessionForRung();
          return;
        }

        /* Out of rungs. Say so plainly: this is the state where a caller
           would have heard a greeting and then nothing, and an engineer
           needs the real reason rather than a guess. */
        if (isSessionRejection(m)) {
          log(`The voice session was refused at every level of fallback. Last reason: ${m}. `
            + 'The caller will hear the greeting and then silence. This is a platform fault, '
            + 'not an account setting.', 'error');
          break;
        }

        /* A RACE THAT IS NOT A FAULT, AND MUST NOT READ LIKE ONE.
           -------------------------------------------------------------
           Even with the response lifecycle tracked properly, a caller
           can start speaking in the instant between a reply finishing
           and us being told it finished. The cancel is already in
           flight, and OpenAI answers "Cancellation failed: no active
           response found".

           Nothing is wrong: the reply the caller interrupted had just
           ended by itself. But this is logged where the BUSINESS reads
           it, under "what each connection actually did", and a column
           of red errors naming something they cannot act on is worse
           than no log at all — it hides the faults that do matter.

           So this one is noted quietly and never raised to the owner. */
        if (/cancellation failed|no active response/i.test(m)) {
          log('A reply ended at the same moment the caller spoke, so there was nothing left '
            + 'to interrupt. The call is unaffected.', 'warn');
          break;
        }

        log('Voice model error: ' + m, 'error');
        break;
      }

      case 'response.audio.delta':
      case 'response.output_audio.delta': {
        const itemId = msg.item_id || lastAssistantItem || 'item';

        /* AUDIO FROM A SENTENCE THE CALLER ALREADY CUT OFF.
           -------------------------------------------------------------
           Cancelling a reply is not instant: frames of it are already
           in flight and keep arriving for a moment afterwards. They
           were being played — AFTER we had just cleared the carrier's
           queue to stop that very sentence. The caller heard the line
           cut off, a gap, and then a stray fragment of the sentence
           they had interrupted. Half a word out of nowhere.

           Anything belonging to an abandoned sentence is now dropped
           here, which is the only place it can be. */
        if (abandonedItems.has(itemId)) {
          staleFramesDropped += 1;
          break;
        }

        // Straight back to the caller, no buffering — this is the latency.
        if (canSendAudio() && msg.delta) {
          /* Taken before the send and after it, so the only part of the
             journey that is OURS is measured on its own rather than
             blamed on the model or credited to it. */
          const receivedAt = Date.now();
          twilioWs.send(mediaFrame(msg.delta, itemId));
          firstAudioOut(receivedAt, Date.now());
          if (!lastAssistantItem) lastAssistantItem = itemId;
          markQueue.push('m');
        }
        break;
      }

      /* The model has accepted the session, so the audio format and
         the voice are now in force. This is the moment it is safe to
         ask for the greeting. */
      case 'session.updated': {
        greet();
        break;
      }

      /* A reply has begun. Tracked so an interruption cancels a reply
         that is genuinely still being spoken, and only then.

         Also where the AGENT's place in the transcript is reserved —
         see the long note on turn ordering. A reply begins in real
         time; its words are not known until it has finished speaking. */
      case 'response.created': {
        responseActive = true;
        if (msg.response && msg.response.id) reserveTurn('agent', msg.response.id);
        break;
      }

      /* THE CALLER'S TURN ENDED HERE, IN REAL TIME.
         ---------------------------------------------------------------
         This is the event that fixes out-of-order transcripts: it fires
         the moment the caller stops talking, whereas the TEXT of what
         they said arrives later. Their place in the conversation is
         taken now and filled in when the words turn up. */
      /* THE MOMENT THE CALLER STOPPED TALKING.
         ---------------------------------------------------------------
         The owner's target is stated from here: "under 1 second from
         the end of the customer's speech to the first audible AI
         response". This is the API telling us that moment has arrived,
         so it is where the clock starts. `committed` below is a hair
         later and was the only one handled, which would have flattered
         every measurement by exactly the amount we are trying to see. */
      case 'input_audio_buffer.speech_stopped': {
        turnEnded();
        break;
      }

      case 'input_audio_buffer.committed': {
        if (msg.item_id) reserveTurn('customer', msg.item_id);
        /* A turn can be committed without a speech_stopped reaching us
           — the event is dropped, or turn detection is off and the
           commit came from us. The clock still has to start, and
           starting it slightly late is far better than reporting
           nothing. */
        if (!timing.pending) turnEnded();
        break;
      }

      /* THE SAME RESERVATION, FROM A SECOND EVENT.
         ---------------------------------------------------------------
         `committed` above is the right moment and the usual one. This
         is here because the whole ordering mechanism depends on the
         caller HAVING a reservation, and the fallback for not having
         one can only ever be an estimate.

         `conversation.item.created` carries the same `item.id` that
         `committed` reports, so reserveTurn's own guard makes this a
         no-op in the normal case. It matters only when `committed` did
         not reach us — a dropped frame on the control socket, or an API
         that stops sending it — and in that case this takes the place
         at very nearly the right moment instead of guessing later.

         Restricted to the caller's own items: an assistant item is
         created as the reply is built, which is already covered by
         response.created and would otherwise reserve the agent a second
         slot for one reply. */
      case 'conversation.item.created': {
        const item = msg.item || {};
        if (item.id && item.role === 'user') reserveTurn('customer', item.id);
        break;
      }

      case 'input_audio_buffer.speech_started': {
        toolCallsThisTurn = 0;   // a fresh turn from the caller
        /* The caller started talking over the model. Drop whatever the
           carrier still has queued, or they hear the model finish a
           sentence they already interrupted — which feels like being
           ignored. */
        /* =============================================================
           THE CALLER HAS CUT IN. THREE THINGS HAVE TO HAPPEN TOGETHER.
           -------------------------------------------------------------
           Only the first of them used to happen, and the other two are
           the reported fault: "it speaks half words, pause, then
           another random line, and does not listen to what I say."

           ONE — stop the sound. Drop whatever the carrier still has
           queued, or the caller hears the agent finish a sentence they
           already interrupted.

           TWO — tell the model what the caller ACTUALLY HEARD. Over a
           WebSocket the server cannot know: OpenAI's guide says the
           client "must stop playback and handle truncation", by
           sending `conversation.item.truncate` with the played
           duration, which "removes the unplayed portion from the
           conversation". Without it the model's memory holds every
           word it generated, including the seconds the caller never
           heard — so its next line answers a sentence that, to the
           caller, was never spoken. That is the "random line".

           THREE — stop believing we are still speaking. The audio we
           just discarded was still counted as being in the air, so the
           caller's reply was held back as possible echo for every
           second of it. That is the "does not listen to me".
        ============================================================= */
        /* Only a sentence the caller is still hearing can be cut off.
           One that finished playing was heard in full, and trimming it
           would delete words they really did hear. */
        const stillPlaying = weAreSpeaking();
        const interrupted = stillPlaying ? (itemBeingHeard || lastAssistantItem) : null;
        const heardMs = interrupted ? msHeardOf(interrupted) : 0;

        if (markQueue.length && canSendAudio()) {
          twilioWs.send(clearFrame());
          markQueue = [];
        }

        if (interrupted && heardMs > 0) {
          /* Sent without waiting for anything to be confirmed — the
             guide is explicit that playback must not wait on the
             server's own cancellation. */
          openaiWs.send(JSON.stringify({
            type: 'conversation.item.truncate',
            item_id: interrupted,
            content_index: 0,
            audio_end_ms: heardMs,
          }));
          abandonedItems.add(interrupted);
          if (abandonedItems.size > 50) {
            abandonedItems.delete(abandonedItems.values().next().value);
          }
          interruptions += 1;
        }

        stoppedSpeaking();

        /* CANCEL ONLY A REPLY THAT IS STILL RUNNING.
           -------------------------------------------------------------
           This used to fire whenever anything had ever been played,
           because `lastAssistantItem` was set on the first audio frame
           and then never cleared. Once the model had finished speaking,
           the next thing the caller said still sent a cancel — for a
           response that had already ended — and OpenAI answered
           "Cancellation failed: no active response found".

           Harmless in itself, but it filled the owner's connection log
           with errors that named nothing they could act on, and it hid
           the real fault underneath. Now the response lifecycle is
           tracked, so a cancel is only ever sent while a reply is
           actually in progress. */
        if (responseActive) {
          openaiWs.send(JSON.stringify({ type: 'response.cancel' }));
          responseActive = false;
        }
        lastAssistantItem = null;
        break;
      }

      /* A reply ended on its own, or was cancelled. Either way nothing
         is running any more, so there is nothing left to interrupt. */
      case 'response.cancelled': {
        responseActive = false;
        lastAssistantItem = null;
        break;
      }

      /* =================================================================
         THE CALL, AS IT IS SPOKEN
         -----------------------------------------------------------------
         Both sides are pushed to the business's own machine as each line
         completes, so the owner watches the record fill in while the
         customer is still talking. Best effort, never awaited: a slow
         laptop must not delay a live phone call.
      ================================================================= */
      case 'conversation.item.input_audio_transcription.completed': {
        emitTurn('customer', msg.item_id, msg.transcript);
        break;
      }

      /* A TRANSCRIPTION THAT FAILED USED TO VANISH SILENTLY.
         ---------------------------------------------------------------
         The caller spoke, the model heard them and answered, and the
         words were never written down — so the saved conversation shows
         the AI replying to nothing. Reading it back, it looks as though
         the AI invented a reply, or as though the customer said
         something they did not.

         The turn is now kept, marked as not transcribed, so the record
         shows that somebody spoke here and that we could not write it
         down. A gap you can see is worth far more than a gap you
         cannot. */
      case 'conversation.item.input_audio_transcription.failed': {
        const why = (msg.error && (msg.error.message || msg.error.code)) || 'unknown reason';
        log(`A line the caller spoke could not be transcribed (${why}). `
          + 'It is marked in the record rather than dropped.', 'warn');
        emitTurn('customer', msg.item_id, null, { failed: true });
        break;
      }

      /* GA renames several events and, during the changeover, a
         deployment can see either spelling. They are the same line, so
         the de-duplication inside emitTurn is what stops the agent's
         words being written into the record twice. */
      case 'response.audio_transcript.done':
      case 'response.output_audio_transcript.done': {
        /* A SENTENCE THE CALLER CUT OFF IS RECORDED AS SUCH.
           -------------------------------------------------------------
           The model sends the transcript of everything it GENERATED,
           and trimming its memory does not trim this: OpenAI's guide
           says plainly that truncation "solves the problem of removing
           unplayed audio but doesn't provide a truncated transcript".

           So the owner's call history was claiming the agent said
           whole sentences that the caller cut off after a second or
           two — which makes the written record disagree with the call
           that actually happened, and makes the next line look like a
           non-sequitur to anyone reading it back.

           The words are kept, because they are what the agent was
           saying, and the interruption is marked, because that is what
           happened. Guessing which word the caller got to would be
           inventing detail we do not have. */
        const cutOff = msg.item_id && abandonedItems.has(msg.item_id);
        const text = cutOff && msg.transcript
          ? `${msg.transcript} … (the caller cut in here, so they did not hear the rest)`
          : msg.transcript;
        emitTurn('agent', msg.response_id || msg.item_id, text);
        break;
      }

      case 'response.function_call_arguments.done': {
        if (++toolCallsThisTurn > MAX_TOOL_CALLS_PER_TURN) {
          log(`One turn asked for more than ${MAX_TOOL_CALLS_PER_TURN} tools — stopping to avoid a loop.`, 'warn');
          openaiWs.send(JSON.stringify({
            type: 'conversation.item.create',
            item: {
              type: 'function_call_output',
              call_id: msg.call_id,
              output: JSON.stringify({ error: 'Too many lookups. Answer the caller with what you already know.' }),
            },
          }));
          break;
        }

        // The model wants to do something — look up a price, take an order.
        if (typeof onToolCall === 'function') {
          let args = {};
          try { args = JSON.parse(msg.arguments || '{}'); } catch {}
          let result;
          /* Timed because this is the one stage that can run into
             SECONDS, and all of them are dead air: the agent has
             nothing to say until the answer comes back from the
             business's own computer. Measured per call so the owner's
             log can name it as the cause rather than leaving "the
             agent pauses" unexplained. */
          const toolStart = Date.now();
          const cacheKey = cacheKeyFor(msg.name, args);
          if (cacheKey && lookupCache.has(cacheKey)) {
            result = lookupCache.get(cacheKey);
            lookupsAnsweredFromMemory += 1;
            noteLookup(0, true);
          } else {
            try {
              result = await onToolCall(msg.name, args);
            } catch (err) {
              result = { error: err.message };
            }
            noteLookup(Date.now() - toolStart, !(result && result.error));
            /* A failure is NOT remembered. The owner's laptop being
               slow or asleep for one second says nothing about the
               next second, and caching the failure would make one bad
               moment last the whole call. */
            if (cacheKey && result && !result.error) lookupCache.set(cacheKey, result);
          }
          openaiWs.send(JSON.stringify({
            type: 'conversation.item.create',
            item: {
              type: 'function_call_output',
              call_id: msg.call_id,
              output: JSON.stringify(result ?? {}),
            },
          }));
          openaiWs.send(JSON.stringify({ type: 'response.create' }));
        }
        break;
      }

      case 'response.done': {
        /* The reply is finished generating, so there is nothing left to
           cancel. Not clearing these is what produced a cancel for a
           response that had already ended.

           markQueue is deliberately NOT cleared here. It tracks audio
           handed to the CARRIER, and the carrier is still playing it
           out for a second or two after the model stops generating. A
           caller who interrupts in that window must still flush what is
           queued, or they hear the rest of a sentence they have already
           talked over. Clearing it here broke exactly that, and the
           end-to-end barge-in test caught it. */
        responseActive = false;
        lastAssistantItem = null;

        // Token counts arrive here. This is what the customer is billed on.
        const u = msg.response?.usage;
        if (u) {
          usage.inputTokens += u.input_tokens || 0;
          usage.outputTokens += u.output_tokens || 0;
        }
        break;
      }
    }
  }

  twilioWs.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }

    switch (msg.event) {
      case 'connected':
        /* Telnyx sends this before `start`; Twilio never sends it.
           Handled so it is not logged as an unknown event. */
        break;

      case 'start': {
        /* THE ONE REAL DIFFERENCE BETWEEN THE TWO CARRIERS.

           Both send base64 G.711 mu-law at 8kHz and both use the event
           names start / media / stop. They disagree only on field
           naming: Twilio says `streamSid`, Telnyx says `stream_id`.
           Reading whichever is present lets one bridge serve both,
           rather than two near-identical copies drifting apart. */
        const s = msg.start || {};
        streamSid = s.streamSid || s.stream_id || msg.stream_id || null;
        startedAt = Date.now();
        log(`Call audio started (${streamSid}).`);
        watchForCallerAudio();
        connectToModel();
        break;
      }

      case 'media': {
        const payload = msg.media && msg.media.payload;
        /* How loud this frame was, worked out once below and needed
           again at the point it is handed to the model. */
        let frameLoudness = 0;

        /* =============================================================
           THE TRACK LABEL IS NOT TRUSTED. HERE IS WHY.
           -------------------------------------------------------------
           Three builds reached a real phone line, and together they
           say something the documentation does not:

             both_tracks, forwarding everything   the caller WAS heard.
               The model's detector fired again and again over ninety
               seconds and it generated reply after reply.

             inbound_track                        nothing heard at all.

             both_tracks, dropping the frames
             Telnyx labels "outbound"             nothing heard at all.

           The first and third differ by one thing: that filter. So the
           frames it dropped were the caller's — which means this
           stream labels the caller "outbound", the opposite way round
           from the example in the published spec.

           Rather than guess at the label a fourth time, this stops
           reading it. OUR OWN AUDIO IS NOT SOMETHING WE HAVE TO
           RECOGNISE — it is something we SENT, moments earlier, and we
           still have the exact bytes. An echoed frame is byte for byte
           the frame we played; a caller's frame never is.

           So the echo is removed by remembering what we just sent, and
           everything else goes to the model. This cannot silence a
           caller whatever any label says, because a caller's audio is
           never a copy of ours.
        ============================================================= */
        /* =============================================================
           THE AI MUST NOT HEAR ITSELF. TWO GUARDS, NEITHER OF WHICH
           CAN SILENCE A CALLER.
           -------------------------------------------------------------
           The carrier is now asked for the caller's track alone, so in
           principle none of our own audio comes back at all. These are
           here because "in principle" has been wrong four times, and
           the cost of it being wrong again is a conversation like the
           last one: the AI talking over itself, transcribing its own
           voice as the customer, and chopping its sentences in half.

           GUARD ONE — the same bytes we just played. Cheap and exact.
           Catches an echo that is mirrored verbatim. It did NOT catch
           the last one, because that echo came back re-encoded.

           GUARD TWO — half duplex. While the AI is actually speaking,
           and for a moment afterwards, nothing is passed to the model.
           This catches an echo however it is re-encoded, re-chunked or
           labelled, because it does not try to recognise the audio at
           all: it knows we are talking, so anything arriving now is
           either our own voice or something we will hear again in a
           moment when the caller repeats it.

           WHY THIS CANNOT PRODUCE A DEAD LINE. The gate is open except
           while the AI is mid-sentence. The moment it stops speaking
           the gate opens, so a caller always gets through. The worst
           this can do is lose words spoken ON TOP of the AI — the
           caller cannot barge in mid-sentence. That is a real cost and
           it is the right way round: a conversation with strict turns
           works, while a conversation where the AI argues with itself
           does not.
        ============================================================= */
        if (payload && recentlyPlayed.has(payload)) {
          echoFramesDropped += 1;
          break;
        }

        /* =============================================================
           HELD WHILE WE SPEAK — NEVER THROWN AWAY
           -------------------------------------------------------------
           THE OWNER'S REPORT, three releases running: "it greets, but
           does not listen to me nor reply back."

           THIS IS THE CAUSE, and it was measured rather than guessed.
           The half-duplex guard used to `break` here, DISCARDING the
           caller's audio for as long as our own greeting was playing
           out. A greeting is about five seconds. A caller answers "how
           can I help you?" the instant they hear it — which is inside
           that window — so every frame of their reply was thrown away.
           The model received nothing, so its turn detection never
           fired, so it never answered. The caller tries again, is
           swallowed again, and hangs up.

           Measured on the real bridge with a five-second greeting:
             caller speaks 0.5s in  ->  0 of 50 frames reached the model
             caller speaks 2s in    ->  0 of 50 frames reached the model
             caller speaks 4s in    ->  50 of 50
           Everything a caller said in the first four seconds was gone,
           and nothing in the logs said so — the frames were counted as
           our own echo.

           The guard's PURPOSE is sound: the model must not hear our
           voice coming back. What was wrong was the remedy. Holding the
           audio achieves the same thing — the model hears none of it
           while we are speaking — without losing a word of what the
           caller actually said. The moment the gate opens, it all goes
           in the order they said it.

           AND THIS CANNOT RE-ADMIT AN ECHO. Anything reaching this
           point has already passed the exact-bytes guard above, so it
           is not a verbatim copy of what we played. What is held here
           is the caller. Bounded, so a long reply cannot grow without
           limit, and the oldest goes first because the newest words are
           the ones that still make sense to answer.
        ============================================================= */
        /* =============================================================
           WHICH TRACK IS THE CALLER? LEARNED, NOT GUESSED.
           -------------------------------------------------------------
           The carrier is asked for `both_tracks`, because six builds on
           a real line proved that is the only setting that carries the
           caller at all — `inbound_track` delivered silence. So our own
           voice genuinely does come back, re-encoded, which is why
           byte-matching alone could not remove it and why the blanket
           half-duplex gate existed.

           The published track labels are no use here: on this stream
           they are the opposite way round from the documentation, which
           is what made two earlier builds silence the caller entirely.

           But there is one fact that needs no documentation. BEFORE WE
           HAVE PLAYED A SINGLE FRAME, nothing coming back can be our
           echo. An echo cannot precede the sound it echoes. The carrier
           streams continuously from the moment the call connects, and
           the greeting takes a few hundred milliseconds to arrive — so
           every label seen in that window belongs to the caller, with
           certainty, on this call and this carrier.

           That is enough to tell the two apart for the rest of the
           call, and it means a caller can be heard WHILE the AI is
           speaking — which is what a phone call is, and what the
           interrupt handling further up was always meant to enable.
        ============================================================= */
        if (payload) {
          const label = String((msg.media && msg.media.track) || '');
          lastFrameAt.set(label, Date.now());
          const loudness = classifier.weHeard(label, payload, Date.now());
          /* Carried out of this block so the append site below can tell
             speech from the comfort noise an open line is full of. */
          frameLoudness = loudness;

          /* An open verdict is re-examined as the call goes on: a thin
             first second must not condemn the rest of it either way.
             Once a verdict rests on certainty it is left alone. */
          let who = classifier.decided(label);
          if (who === 'unknown' || !classifier.settled(label)) {
            who = classifier.judge(label).verdict;
          }

          /* =============================================================
             THE MODEL GETS ONE VOICE. NOT TWO.
             -------------------------------------------------------------
             This is the fault the owner heard as "does not listen to
             exactly, nor the receiving end nor the speaker end".

             The carrier sends BOTH sides of the call down this one
             socket, and both were being appended to the model — which
             listens to a SINGLE MONO STREAM. So its ear received two
             conversations interleaved, forty milliseconds of audio for
             every twenty of real time, the caller's words chopped
             between frames of the other side. Measured: of seventy
             frames the caller spoke, the model could make out speech in
             forty-two of them and never once decided a turn had
             happened. The caller talks and the agent does nothing.

             And the other side of that stream was our own voice, so the
             agent's speech detector heard the agent, and cut the
             agent's own greeting off.

             From here, exactly ONE track is ever forwarded. Everything
             else is dropped, however it is labelled.

             WHICH ONE, AND HOW IT IS CORRECTED:

               - A track proven to be OURS is never forwarded, and if it
                 was being forwarded, that choice is undone.
               - A track proven to be the CALLER'S — because it spoke
                 before we had played anything, or while we were silent,
                 or because its waveform is nothing like ours — is
                 locked on to, and everything held for it is sent in the
                 order it was spoken.
               - Until there is proof, the first track seen is used
                 provisionally, because a continuous stream is what the
                 model's own turn detection needs: starve it of audio
                 and it never decides the caller has finished, so it
                 never answers at all.
               - A provisional track is NOT forwarded while our own
                 voice is playing, because that is exactly when it might
                 be an echo. It is held instead, and released the moment
                 the track is proven.
          ============================================================= */
          if (who === 'ours') {
            echoFramesDropped += 1;
            noteTrackVerdict(label, 'ours');
            dropHeld(label);
            if (forwardTrack === label) {
              /* We had been using the wrong side of the call. */
              log(`Our own voice is on track "${label}" after all — switching away from it.`,
                'warn');
              forwardTrack = null;
              forwardTrackProven = false;
            }
            break;
          }

          if (who === 'theirs') {
            /* THE FIRST PROVEN CALLER KEEPS THE FLOOR.
               ---------------------------------------------------------
               This branch used to hand the floor to whichever side had
               most recently been judged the caller, and that quietly
               undid the whole guarantee below: on a line that carries
               the caller on BOTH sides — mirrored lines exist, and
               there is nothing for an echo detector to reject on one —
               the two sides took it from each other frame by frame, so
               both were forwarded after all and the model heard every
               word twice, interleaved. The symptom is identical to
               mixing them deliberately.

               A second side is only ever adopted if the one we are
               using turns out to be our own voice, which is handled
               above. */
            if (!forwardTrack || !forwardTrackProven) {
              if (forwardTrack && forwardTrack !== label) dropHeld(forwardTrack);
              forwardTrack = label;
              forwardTrackProven = true;
              noteTrackVerdict(label, 'theirs');
            } else if (forwardTrack !== label) {
              /* Also the caller, as far as the evidence goes, but we
                 already have one voice and the model hears one. */
              otherTrackFramesDropped += 1;
              dropHeld(label);
              break;
            }
            flushHeldAudio(label);
          } else {
            /* Not yet known. */
            if (!forwardTrack) forwardTrack = label;          // provisional
            if (forwardTrack !== label) {
              /* Another track is already carrying the conversation.
                 Keep this one's speech in case it turns out to be the
                 caller after all, but it does not reach the model. */
              if (loudness > QUIET) holdWhileUndecided(label, payload, loudness);
              break;
            }
            if (weAreSpeaking()) {
              /* Our own voice is in the air, so this could be it. */
              holdWhileUndecided(label, payload, loudness);
              break;
            }
          }

          /* The one and only stream. */
          if (forwardTrack !== label) {
            otherTrackFramesDropped += 1;
            break;
          }
        }

        if (payload) {
          const label = String((msg.media && msg.media.track) || '(none)');
          trackLabelsSeen.set(label, (trackLabelsSeen.get(label) || 0) + 1);
        }

        /* Proof that the caller is being heard at all, used by the
           watchdog below: without it, "the model never replied" and
           "no audio ever arrived" look identical from the outside. */
        if (payload) inboundFrames += 1;

        if (!payload) break;

        if (!sessionReady) {
          /* Held until the model knows what format this is, then sent.
             Never discarded: these are the caller's first words. */
          if (audioBeforeReady.length < MAX_HELD_FRAMES) audioBeforeReady.push(payload);
          break;
        }

        if (openaiWs && openaiWs.readyState === WebSocket.OPEN) {
          /* The last moment the caller was audibly saying something.
             This is where a turn's clock is anchored — see the note on
             lastLoudCallerFrameAt. Taken here rather than on arrival
             because a frame we hold back is not a frame the model
             heard. */
          if (frameLoudness > QUIET) lastLoudCallerFrameAt = Date.now();
          openaiWs.send(JSON.stringify({
            type: 'input_audio_buffer.append',
            audio: payload,
          }));
        }
        break;
      }

      case 'stop':
        endCall('caller_hung_up');
        break;
    }
  });

  twilioWs.on('close', () => endCall('socket_closed'));
  twilioWs.on('error', () => endCall('socket_error'));

  function endCall(reason) {
    if (closed) return;
    closed = true;
    clearTimeout(hardStop);
    clearInterval(heldSweep);
    if (heardWatchdog) clearTimeout(heardWatchdog);
    const seconds = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
    try { if (openaiWs && openaiWs.readyState === WebSocket.OPEN) openaiWs.close(); } catch {}
    try { if (twilioWs.readyState === WebSocket.OPEN) twilioWs.close(); } catch {}
    log(`Call ended (${reason}) after ${seconds}s.`);

    /* THE FIGURES, WHERE SOMEBODY CAN READ THEM.
       ----------------------------------------------------------------
       Written as one line per call rather than per turn: a line per
       turn on a busy server is noise, and the median with the worst
       case beside it is what actually tells you whether the line felt
       real. A lookup total is called out separately because it is the
       one number the owner can do something about — it means their own
       computer was slow to answer, or that the agent is looking things
       up it has already been told. */
    const lat = latencyReport();
    /* Speech still being withheld at the end of the call: the one
       figure that means the caller was talking and the model could not
       hear them. Zero is the only acceptable value on a normal call. */
    lat.heldFrames = Array.from(heldSpeech.values()).reduce((s, n) => s + n, 0);
    if (lat.answered) {
      log(`Reply speed: ${lat.medianAnswerMs}ms typical, ${lat.worstAnswerMs}ms worst, `
        + `over ${lat.answered} repl${lat.answered === 1 ? 'y' : 'ies'}`
        + (lat.lookupMsTotal
          ? `; ${lat.lookups} document lookup(s) took ${lat.lookupMsTotal}ms of that`
          : '; no document lookups were needed')
        + (lookupsAnsweredFromMemory
          ? `; ${lookupsAnsweredFromMemory} repeated lookup(s) were answered instantly from `
            + 'what the call already had'
          : '')
        + `. Our own handling added ${lat.maxOurMs}ms at worst.`);
    }
    if (typeof onEnd === 'function') {
      onEnd({ ...usage, seconds, reason, latency: lat });
    }
  }

  return {
    end: () => endCall('ended_by_server'),
    /* Readable while the call is still going, which is what a test
       needs and what a live diagnostics view would want. */
    latency: () => latencyReport(),
  };
}

/* =====================================================================
   PREFLIGHT — ASK THE MODEL WHETHER IT WOULD ANSWER, BEFORE A CUSTOMER
   RINGS
   ---------------------------------------------------------------------
   Everything that can stop a call was checkable in advance EXCEPT the
   one hop that was actually broken: whether OpenAI will accept a voice
   connection on this account at all. So the owner's only way to find
   out was to ring the number and listen to silence, which tells them
   nothing.

   This opens the real handshake — same URL, same headers, same model —
   and hangs up the moment it is accepted. No session is configured, no
   audio moves, and nothing is billed, because billing starts with
   audio. It answers the question the readiness page could not.
===================================================================== */
function preflightVoiceModel({ apiKey, timeoutMs = 6000 } = {}) {
  return new Promise((resolve) => {
    if (!apiKey) {
      return resolve({
        ok: false,
        reason: 'no_key',
        detail: 'There is no AI key for voice on this server, so no call can be answered.',
      });
    }

    const model = modelCandidates()[0];
    let ws;
    let settled = false;
    const done = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      /* Tearing down a socket that never finished connecting makes `ws`
         emit an error. Removing the listeners first and then calling
         terminate leaves that error with nowhere to go, which takes the
         whole server process down with an uncaught exception — on a
         refused handshake, which is exactly the case this function
         exists to report. So a deaf error handler is attached before
         the teardown, not after. */
      try {
        if (ws) {
          ws.removeAllListeners();
          ws.on('error', () => {});
          ws.terminate();
        }
      } catch {}
      resolve(r);
    };

    const timer = setTimeout(() => done({
      ok: false,
      reason: 'timeout',
      detail: `OpenAI did not answer within ${Math.round(timeoutMs / 1000)} seconds. `
        + 'That is usually a network block on the server rather than a problem with the account.',
    }), timeoutMs);
    if (timer.unref) timer.unref();

    try {
      ws = new WebSocket(OPENAI_REALTIME_URL(model), {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'OpenAI-Safety-Identifier': safetyIdentifier(),
        },
      });
    } catch (err) {
      return done({ ok: false, reason: 'error', detail: err.message });
    }

    ws.on('open', () => done({
      ok: true,
      model,
      detail: `OpenAI accepted a voice connection using ${model}, so a call can be answered.`,
    }));

    ws.on('unexpected-response', (_req, res) => {
      let body = '';
      res.on('data', (c) => { if (body.length < 2000) body += c.toString(); });
      res.on('end', () => done({
        ok: false,
        reason: 'http_' + res.statusCode,
        status: res.statusCode,
        detail: explainHandshake(res.statusCode, body, model),
      }));
    });

    ws.on('error', (err) => done({
      ok: false,
      reason: 'error',
      detail: 'Could not reach OpenAI for voice: ' + err.message,
    }));
  });
}

module.exports = {
  bridgeCall,
  sessionUpdateGA,
  sessionUpdateBeta,
  /* The fallback ladder, exported so a test can walk every rung rather
     than only the one a particular refusal happens to reach. */
  sessionForRung,
  SESSION_RUNGS,
  isSessionRejection,
  preflightVoiceModel,
  explainHandshake,
  REALTIME_VOICES,
  REALTIME_MODELS,
  modelCandidates,
};
