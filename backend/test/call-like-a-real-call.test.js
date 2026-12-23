/* =====================================================================
   call-like-a-real-call.test.js — one whole call, behaving like a call
   ---------------------------------------------------------------------
   THE OWNER, after four releases I had called fixed:

     "it greets, I hear half greeting, it then pause, say some other
      sentence with no purpose, does not listen to exactly, nor the
      receiving end is working properly nor the speaker end. This call
      should and must work like a professional real call."

   Every one of those four releases passed its tests. The tests were
   the problem: they were kinder than a phone line in two specific
   ways, and both of them hid this fault completely.

   ONE — MY CARRIER STAYED QUIET UNTIL TOLD TO SPEAK. A real one opens
   the media stream and then streams continuously, on both tracks, from
   that moment, whether anybody is talking or not. One of my fixes
   rested on there being a quiet window before the greeting in which
   the caller's track could be identified. On a real line that window
   is full of frames — on BOTH tracks — so the branding landed on both
   of them, our own voice was trusted as the caller's, and everything
   downstream followed from that.

   TWO — MY MODEL NEVER DID ANYTHING ON ITS OWN. The real one listens.
   It decides for itself when it has heard speech, and it cancels its
   own sentence when it believes the caller has cut in. So if our own
   voice reaches it, IT CHOPS ITS OWN GREETING, pauses, and then says
   something that follows from a conversation it had with itself. That
   is not a vague resemblance to the report. That is the report.

   This file uses test/helpers/fake-call.js, which supplies both of
   those honestly, and then asks for the only thing that matters:

       A WHOLE CALL THAT WORKS.

   A greeting heard in full. The caller heard. A reply. A second
   exchange. A closing. And at no point the agent talking to itself.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');

const bridge = require('../voice/realtime-bridge.js');
const { voice, CALLER_VOICE } = require('./helpers/ulaw');
const { createCarrier, createListeningModel, sleep, loudnessOf } = require('./helpers/fake-call');

/* The caller's own voice: a different pitch, a different syllable
   rate and different harmonics from the agent's — which is what two
   voices actually are. Earlier versions of these tests made both from
   one generator with a different seed, and two such "voices" are far
   more alike than a person and a synthesised agent ever are. The
   algorithm was being pushed towards paranoia to tell apart audio that
   does not exist, at the cost of the audio that does. */
const CALLER = voice(400, CALLER_VOICE);

/* Waits for something to become true, up to a deadline, and says what
   it was still waiting for if it never did. Fixed sleeps made two of
   these tests report a fault that was only my own timing: a turn is
   not over the moment the caller stops talking — a pause has to pass
   before anyone can know they have finished. */
/* How many frames of actual SPEECH the model has been given. An open
   phone line is never silent, so counting every frame counts the
   harness rather than the product. */
function loudAppends(model) {
  return model.seen.appends.filter(a => loudnessOf(a) > 500).length;
}

async function eventually(what, condition, ms = 4000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (condition()) return;
    await sleep(100);
  }
  assert.fail(`${what} — still not true after ${ms}ms`);
}

async function placeCall(model, carrier, opts = {}) {
  const prev = process.env.OPENAI_REALTIME_URL;
  process.env.OPENAI_REALTIME_URL = model.url;

  const turns = [];
  const logs = [];
  let ended = null;

  const call = bridge.bridgeCall({
    twilioWs: carrier.ws,
    apiKey: 'sk-test',
    instructions: 'You are the receptionist for Tony\'s Pizzeria.',
    voice: 'marin',
    tools: [],
    carrier: 'telnyx',
    log: (m, level) => logs.push({ m: String(m), level }),
    onTurn: t => turns.push(t),
    onEnd: info => { ended = info; },
    ...opts,
  });

  carrier.connect();

  return {
    turns, logs, call,
    get ended() { return ended; },
    restore: () => {
      try { call.end(); } catch { /* already closed */ }
      carrier.stop();
      if (prev === undefined) delete process.env.OPENAI_REALTIME_URL;
      else process.env.OPENAI_REALTIME_URL = prev;
    },
  };
}

/* =====================================================================
   THE WHOLE CALL
===================================================================== */
test('A WHOLE PROFESSIONAL CALL: greeting heard in full, then a real conversation, then a close',
  async () => {
    const model = await createListeningModel({
      greeting: 'Good afternoon, Tony\'s Pizzeria, how can I help you?',
      greetingFrames: 250,                   /* five seconds */
      reply: (n) => [
        { text: 'A large quattro formaggi, of course. Anything else?', frames: 110, seed: 1.1 },
        { text: 'That is twenty minutes. See you then.', frames: 90, seed: 1.2 },
        { text: 'Thank you for calling. Goodbye.', frames: 70, seed: 1.3 },
      ][n - 1],
    });
    const carrier = createCarrier({ echoDelayMs: 160 });
    let c = null;

    try {
      c = await placeCall(model, carrier);

      /* ---- THE START ------------------------------------------------
         The agent answers and greets. The caller listens, as people
         do. Nothing should interrupt this. */
      await sleep(1500);
      assert.strictEqual(model.selfInterruptions().length, 0,
        'THE AGENT CUT OFF ITS OWN GREETING. Something in its ear was taken for the caller '
        + 'speaking — and since the caller said nothing at all here, it can only be the '
        + "agent's own voice coming back. This is the owner's report exactly: half a "
        + 'greeting, a pause, then a sentence that follows from a conversation the agent '
        + `had with itself. Model's own account: ${JSON.stringify(model.log, null, 1)}`);

      await sleep(4200);                    /* the rest of the greeting */

      assert.strictEqual(model.selfInterruptions().length, 0,
        'the agent cut itself off later in the greeting');
      assert.strictEqual(model.heardSpeechWhileWeSpoke().length, 0,
        'the model believed the caller was speaking while the agent was — with the caller '
        + 'silent. Our own voice is reaching the model.');

      const greetingFrames = carrier.played.length;
      assert.ok(greetingFrames >= 240,
        `the caller heard only ${greetingFrames} of the greeting's 250 frames — a greeting `
        + 'cut short');

      /* ---- THE MIDDLE -----------------------------------------------
         Now the caller speaks. They must be heard. */
      const askedFor = CALLER.slice(0, 70);         /* 1.4 seconds */
      await carrier.callerSays(askedFor);
      await sleep(1200);                            /* the pause that ends a turn */

      assert.ok(model.callerTurns() >= 1,
        'THE CALLER SPOKE AND THE MODEL NEVER RECEIVED A TURN FROM THEM. The agent greeted '
        + 'and then heard nothing, which is the other half of the report. '
        + `Model's own account: ${JSON.stringify(model.log, null, 1)}`);

      /* Measured from before the caller spoke, not after: the model
         answers as soon as it judges the turn over, and its reply can
         be on its way before this line runs. An earlier version of
         this test snapshotted afterwards and reported "0 frames" for a
         reply that had already played — a measurement fault, not a
         product one, and worth recording as such. */
      assert.ok(carrier.played.length - greetingFrames >= 80,
        `the agent's answer barely reached the caller `
        + `(${carrier.played.length - greetingFrames} frames after the greeting)`);

      /* ---- AND A SECOND EXCHANGE, which is where a call either holds
         together or falls apart ---------------------------------------- */
      await carrier.callerSays(CALLER.slice(80, 140));
      await eventually('the second thing the caller said was not heard',
        () => model.callerTurns() >= 2, 4000);
      await sleep(1600);

      /* ---- THE CLOSE ------------------------------------------------ */
      await carrier.callerSays(CALLER.slice(160, 200));
      await eventually("the caller's closing words were not heard",
        () => model.callerTurns() >= 3, 4000);
      await sleep(1400);

      /* ---- AND THE AGENT NEVER ONCE TALKED TO ITSELF ---------------- */
      assert.strictEqual(model.selfInterruptions().length, 0,
        `the agent interrupted itself ${model.selfInterruptions().length} time(s) during the `
        + 'conversation');

      /* ---- AND THE WRITTEN RECORD MATCHES THE CALL ------------------ */
      const spoken = c.turns.filter(t => t.who === 'agent').map(t => String(t.text || ''));
      const heard = c.turns.filter(t => t.who === 'customer').map(t => String(t.text || ''));
      assert.ok(spoken.length >= 3,
        `the record has only ${spoken.length} line(s) from the agent: `
        + JSON.stringify(c.turns));
      assert.ok(heard.length >= 3,
        `the record has only ${heard.length} line(s) from the caller: `
        + JSON.stringify(c.turns));
      assert.ok(!spoken.some(t => /cut in here/.test(t)),
        'a sentence is marked as interrupted although nobody interrupted: ' + spoken.join(' | '));

      /* In order, agent first — it is the one who answers the phone. */
      const order = c.turns.map(t => t.who);
      assert.strictEqual(order[0], 'agent',
        `the record starts with ${order[0]} rather than the agent's greeting: ${order}`);

      /* ---- THE CALL ENDS CLEANLY ------------------------------------ */
      c.call.end();
      await sleep(200);
      assert.ok(c.ended, 'the call never reported that it had ended, so it is never billed');
      assert.ok(c.ended.seconds >= 1, `a call of ${c.ended.seconds}s was recorded`);
    } finally {
      if (c) c.restore();
      await model.close();
    }
  });

/* =====================================================================
   AND THE SAME CALL ON A LINE WITH THE TRACK NAMES THE OTHER WAY ROUND
   ---------------------------------------------------------------------
   The carrier's own labels are already known to be the opposite of its
   documentation on this kind of stream. Nothing may depend on them.
===================================================================== */
test('the same call works with the carrier\'s track names swapped', async () => {
  const model = await createListeningModel({ greetingFrames: 200 });
  const carrier = createCarrier({ callerTrack: 'inbound', echoTrack: 'outbound' });
  let c = null;
  try {
    c = await placeCall(model, carrier);
    await sleep(5000);
    assert.strictEqual(model.selfInterruptions().length, 0,
      'with the labels the other way round the agent cut off its own greeting — something '
      + 'is relying on what the carrier calls its tracks');

    await carrier.callerSays(CALLER.slice(0, 60));
    await eventually('with the labels the other way round the caller was never heard',
      () => model.callerTurns() >= 1, 4000);
  } finally {
    if (c) c.restore();
    await model.close();
  }
});

/* =====================================================================
   AND ON A LINE WITH NO ECHO AT ALL
   ---------------------------------------------------------------------
   Not every line echoes. A fix for echo must not need echo to exist.
===================================================================== */
test('the same call works on a line with no echo at all', async () => {
  const model = await createListeningModel({ greetingFrames: 150 });
  const carrier = createCarrier({ echoGain: 0 });
  let c = null;
  try {
    c = await placeCall(model, carrier);
    await sleep(4000);
    assert.strictEqual(model.selfInterruptions().length, 0,
      'the agent interrupted itself on a line with no echo on it');
    await carrier.callerSays(CALLER.slice(0, 60));
    await eventually('on a line with no echo, where nothing needs filtering at all, the '
      + 'caller was still not heard', () => model.callerTurns() >= 1, 4000);
  } finally {
    if (c) c.restore();
    await model.close();
  }
});

/* =====================================================================
   AND WHEN THE CALLER REALLY DOES CUT IN, IT STILL WORKS
   ---------------------------------------------------------------------
   The opposite failure: so much caution about echo that a real
   interruption stops working. A professional call allows both.
===================================================================== */
test('a caller who really does cut in over the agent is heard, and the agent yields',
  async () => {
    const model = await createListeningModel({ greetingFrames: 300 });
    const carrier = createCarrier({ echoDelayMs: 160 });
    let c = null;
    try {
      c = await placeCall(model, carrier);
      await sleep(1600);                 /* the greeting is well under way */

      /* The caller talks over it, properly — a sentence, not a cough. */
      /* Counted as SPEECH frames, not as every frame the carrier sends:
         an open line is never silent, so the model is receiving a
         continuous stream of quiet the whole time. Counting all of it
         measured the harness, not the product. */
      const loudBefore = loudAppends(model);
      const interrupting = carrier.callerSays(CALLER.slice(0, 60));
      await eventually("the caller's interruption never reached the model while they were "
        + 'still hearing the greeting, so they cannot interrupt at all',
        () => loudAppends(model) - loudBefore >= 30, 4000);
      await interrupting;
      await eventually('the caller interrupted and their words never became a turn',
        () => model.callerTurns() >= 1, 4000);

      /* NOT "while the model was still generating". The model pushes
         six seconds of speech in under two, so by the time a caller
         talks over the greeting the model usually considers that
         sentence finished — while the caller is still listening to it.
         What matters is that the caller's words REACHED the model
         while they were still hearing us, and that we stopped the
         sound and told the model how much they had heard. Asserting on
         generation state instead tested an artifact of how fast the
         model streams. */

      assert.ok(model.truncations().length >= 1,
        'the agent was cut off and the model was never told how much the caller had heard, '
        + 'so its next line follows from words the caller never heard');
      assert.ok(carrier.queueCleared >= 1,
        'the carrier was never told to stop playing the interrupted sentence');
    } finally {
      if (c) c.restore();
      await model.close();
    }
  });

/* =====================================================================
   THE MODEL IS GIVEN ONE VOICE, NOT TWO
   ---------------------------------------------------------------------
   The model listens to a SINGLE MONO STREAM. The carrier sends both
   sides of the call down one socket, and both were being appended to
   it — so its ear received two conversations interleaved, forty
   milliseconds of audio for every twenty of real time, the caller's
   words chopped between frames of the other side. Measured on the real
   bridge: of seventy frames the caller spoke, the model could make out
   speech in forty-two and never once decided a turn had happened.

   Recognising our own echo usually leaves one track standing, so this
   fault hides whenever the echo detection is working. It shows itself
   when BOTH sides legitimately carry the caller — which is a real
   configuration, not a contrivance: some lines mirror the caller onto
   both tracks, and there is nothing for an echo detector to reject.

   One voice must still reach the model, at the rate a person speaks.
===================================================================== */
test('A LINE THAT MIRRORS THE CALLER ONTO BOTH TRACKS STILL SENDS THE MODEL ONE VOICE',
  async () => {
    const model = await createListeningModel({ greetingFrames: 60 });
    /* No echo of ours at all, and the caller on both sides. */
    const carrier = createCarrier({ echoGain: 0 });
    let c = null;
    try {
      c = await placeCall(model, carrier);
      await sleep(2500);                       /* a short greeting, then quiet */

      const before = loudAppends(model);
      const said = CALLER.slice(0, 60);        /* 1.2 seconds of speech */

      /* The caller's voice on their own side, and mirrored onto the
         other one frame for frame, as a mirrored line delivers it. */
      const speaking = carrier.callerSays(said);
      for (const payload of said) {
        carrier.ws.emit('message', JSON.stringify({
          event: 'media', media: { track: carrier.echoTrack, payload } }));
        await sleep(20);
      }
      await speaking;
      await sleep(200);

      /* Only the speech is counted. An open line sends quiet
         continuously and that is not the thing being measured. */
      const heardSpeech = loudAppends(model) - before;
      assert.ok(heardSpeech <= said.length * 1.4,
        `The caller spoke ${said.length} frames of speech and the model was given `
        + `${heardSpeech}. Both sides of the call are being mixed into one ear, so it hears `
        + 'the words twice over, interleaved, at twice the speed of speech. That is not a '
        + 'conversation — it is why the caller "is not listened to exactly".');
      assert.ok(heardSpeech >= 30,
        `only ${heardSpeech} frames of speech reached the model at all`);

      await eventually('a mirrored line produced no turn at all',
        () => model.callerTurns() >= 1, 4000);
    } finally {
      if (c) c.restore();
      await model.close();
    }
  });

/* =====================================================================
   IF THE SIDE WE ARE LISTENING TO GOES DEAD, THE CALL CARRIES ON
   ---------------------------------------------------------------------
   The model decides the caller has finished by hearing a PAUSE, and a
   pause is audio. Starve it of audio and it never decides anything, so
   the agent never answers at all — the worst of all the faults on this
   call and the one reported most often.

   So the side being forwarded has to be one that is still sending. A
   carrier can stop sending a track mid-call: a leg put on hold, a
   renegotiated stream. Found by accident while testing a mirrored
   line, where the side that took the floor then went quiet and the
   caller was never heard again for the rest of the call.
===================================================================== */
test('THE CALL SURVIVES THE SIDE WE ARE LISTENING TO GOING SILENT', async () => {
  const model = await createListeningModel({ greetingFrames: 60 });
  const carrier = createCarrier({ echoGain: 0 });
  let c = null;
  try {
    c = await placeCall(model, carrier);
    await sleep(1200);

    /* A second side appears, says something, and is adopted. */
    const blip = CALLER.slice(200, 240);
    for (const payload of blip) {
      carrier.ws.emit('message', JSON.stringify({
        event: 'media', media: { track: 'a-track-that-stops', payload } }));
      await sleep(20);
    }

    /* And then it stops dead, while the caller's own side is still
       streaming all along. */
    await sleep(900);

    const before = loudAppends(model);
    await carrier.callerSays(CALLER.slice(0, 60));
    await eventually('after the side being listened to went silent, the caller was never '
      + 'heard again — the agent is deaf for the rest of the call',
      () => loudAppends(model) - before >= 30, 4000);
    await eventually('the caller was heard but no turn ever completed, so the agent never '
      + 'answers', () => model.callerTurns() >= 1, 5000);

    const said = c.logs.map(l => l.m).join('\n');
    assert.match(said, /has stopped sending/,
      `the switch happened but the owner's log never mentions it:\n${said}`);
  } finally {
    if (c) c.restore();
    await model.close();
  }
});
