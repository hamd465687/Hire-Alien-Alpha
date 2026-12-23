/* =====================================================================
   test/helpers/ulaw.js — real telephone audio, for tests that have to
   be honest about what a phone call sounds like.
   ---------------------------------------------------------------------
   WHY THIS EXISTS.

   Tests of the call bridge used to use constant bytes — 160 copies of
   0x11 for "the caller", 0x99 for "us" — because they only ever needed
   to tell one frame from another. Two of those constants were a trap:

     - 0xff repeated is DIGITAL SILENCE in µ-law, not sound. A probe
       built on it was measuring whether silence reaches the model, and
       reported a fault where there was none.
     - a constant byte is a flat tone with no shape at all. Whose voice
       it is cannot be judged from it, by us or by anyone, so a test
       built on it cannot prove that our own echo is told apart from a
       person — which is the one thing that matters on this line.

   So anything testing the audio path builds audio HERE: speech-shaped,
   properly companded, with an echo made the way a carrier really makes
   one — decoded, attenuated, filtered and re-encoded, so the bytes
   differ while the sound is the same.
===================================================================== */
const FRAME_BYTES = 160;                    // 20ms of 8kHz G.711

/* Linear 16-bit -> µ-law, the standard companding. */
function encodeUlaw(samples) {
  const out = Buffer.alloc(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    let s = Math.max(-32635, Math.min(32635, Math.round(samples[i])));
    const sign = s < 0 ? 0x80 : 0;
    if (s < 0) s = -s;
    s += 0x84;
    let exp = 7;
    for (let mask = 0x4000; (s & mask) === 0 && exp > 0; mask >>= 1) exp -= 1;
    const mant = (s >> (exp + 3)) & 0x0f;
    out[i] = ~(sign | (exp << 4) | mant) & 0xff;
  }
  return out.toString('base64');
}

const { ULAW } = require('../../voice/echo-classifier');

/**
 * Frames of one person speaking: syllables with pauses between them,
 * which is what gives real speech a recognisable shape.
 * @param {number} frames how many 20ms frames
 * @param {number} seed   a different seed is a different voice
 */
function speech(frames, seed) {
  let phase = seed;
  const out = [];
  for (let f = 0; f < frames; f += 1) {
    const syllable = Math.sin((f / 6) + seed) > -0.2;
    const amp = syllable ? 6000 + 4000 * Math.sin(f / 3 + seed) : 40;
    const s = new Float64Array(FRAME_BYTES);
    for (let i = 0; i < FRAME_BYTES; i += 1) {
      phase += 0.19 + 0.03 * Math.sin(seed + f / 11);
      s[i] = amp * Math.sin(phase);
    }
    out.push(encodeUlaw(s));
  }
  return out;
}

/** Digital silence — a quiet line, not sound. */
function silence(frames = 1) {
  const q = encodeUlaw(new Float64Array(FRAME_BYTES));
  return new Array(frames).fill(q);
}

/**
 * What a carrier does to our own voice on the way back: decode,
 * attenuate, filter, re-encode. The SOUND survives; the BYTES do not,
 * which is precisely why matching bytes never caught this echo.
 */
function asEcho(payloadB64) {
  const buf = Buffer.from(payloadB64, 'base64');
  const s = new Float64Array(buf.length);
  let prev = 0;
  for (let i = 0; i < buf.length; i += 1) {
    const v = ULAW[buf[i]] * 0.72;
    prev = prev * 0.25 + v * 0.75;
    s[i] = prev;
  }
  return encodeUlaw(s);
}

/**
 * A voice with a character of its own, so that two of them are as
 * different as two people are.
 *
 * WHY THIS MATTERS. The first version of these tests made every voice
 * from one generator with a different seed — the same sine sweep at the
 * same syllable rate, shifted in phase. Two such "voices" are far more
 * alike than a person and a synthesised agent ever are, and the
 * algorithm being tested was pushed towards paranoia to tell them
 * apart: tuned on audio that does not exist, at the cost of the audio
 * that does.
 *
 * @param {number} frames  20ms frames to produce
 * @param {object} v        pitch (Hz), rate (syllables/sec), breath
 *                          (0-1 noise), seed
 */
function voice(frames, v = {}) {
  const pitch = v.pitch || 120;
  const rate = v.rate || 4;
  const breath = v.breath === undefined ? 0.15 : v.breath;
  const seed = v.seed || 0;
  /* Formant-ish: a fundamental plus two harmonics at fixed ratios,
     which is what makes one voice sound unlike another. */
  const h2 = v.h2 === undefined ? 0.5 : v.h2;
  const h3 = v.h3 === undefined ? 0.25 : v.h3;

  let rng = (seed * 2654435761) % 2147483647 || 12345;
  const noise = () => {
    rng = (rng * 1103515245 + 12345) % 2147483648;
    return ((rng / 2147483648) * 2) - 1;
  };

  const out = [];
  let t = 0;
  for (let f = 0; f < frames; f += 1) {
    const s = new Float64Array(FRAME_BYTES);
    for (let i = 0; i < FRAME_BYTES; i += 1) {
      t += 1 / 8000;
      /* Syllables: an envelope that opens and closes at this voice's
         own rate, never perfectly in step with another's. */
      const env = Math.max(0, Math.sin((2 * Math.PI * rate * t) + seed));
      const w = Math.sin(2 * Math.PI * pitch * t)
        + (h2 * Math.sin(2 * Math.PI * pitch * 2 * t))
        + (h3 * Math.sin(2 * Math.PI * pitch * 3 * t));
      s[i] = (7000 * env * w) + (breath * 900 * noise());
    }
    out.push(encodeUlaw(s));
  }
  return out;
}

/* The two people in these tests: a synthesised agent and a caller.
   Different pitch, different syllable rate, different harmonics —
   which is what two voices actually are. */
const AGENT_VOICE = { pitch: 165, rate: 3.6, h2: 0.55, h3: 0.2, breath: 0.08, seed: 1 };
const CALLER_VOICE = { pitch: 103, rate: 5.1, h2: 0.3, h3: 0.45, breath: 0.22, seed: 7 };

module.exports = { encodeUlaw, speech, silence, asEcho, voice,
  AGENT_VOICE, CALLER_VOICE, FRAME_BYTES };
