/* =====================================================================
   call-hears-the-caller.test.js — the fault that survived four fixes
   ---------------------------------------------------------------------
   THE OWNER'S REPORT, in four consecutive releases: "on the call it
   greets, but it does not listen to me nor reply back."

   Each time I fixed something that was not the cause. The session
   shape matches the official schema. The model was reachable. The
   greeting proved the outbound path worked. None of it mattered.

   THE REAL CAUSE, MEASURED

   The carrier is asked for `both_tracks`, because six builds on a real
   phone line established that `inbound_track` delivers silence on this
   kind of stream. So our own voice genuinely comes back to us — and it
   comes back RE-ENCODED, so matching bytes cannot see it. Something
   therefore had to keep it out, and what was put in was a blanket
   "ignore everything while we are speaking".

   That discarded the CALLER for as long as our greeting was playing.
   A greeting is five seconds; a caller answers "how can I help you?"
   the instant they hear it. Measured on the real bridge:

       caller speaks 0.5s in  ->  0 of 50 frames reached the model
       caller speaks 2s   in  ->  0 of 50 frames reached the model
       caller speaks 4s   in  ->  50 of 50

   Nothing in the log said so — the lost frames were counted as echo.

   AND THE FIX BEFORE THIS ONE WAS NOT ENOUGH EITHER, which is why
   this file was rewritten rather than extended. That fix learned which
   track the caller was on from the frames arriving BEFORE we first
   played audio. Sound in principle; measured to be empty in practice,
   because the carrier sent nothing in that window. The caller was
   silenced exactly as before. A fix that depends on winning a race is
   not a fix, and the test that passed it was passing because its own
   audio was constant bytes with no shape for anything to recognise.

   WHAT DECIDES IT NOW

   We know exactly what we played and when it is audible. An echo of it
   is the same sound arriving a moment later: loud where we were loud,
   quiet in our pauses. A person talking has no reason to match our
   sentence. So the two are told apart by comparing the SHAPE of each
   track against the shape of what we played — measurement, not a
   label, not a byte, not a hope about timing. See
   voice/echo-classifier.js.

   WHAT THIS FILE PROVES, by driving the real bridge with real
   telephone audio built in test/helpers/ulaw.js:

     1. A caller talking over the greeting is heard — even when they
        say nothing at all until after the greeting has started, which
        is the case the previous fix got wrong.
     2. Our own re-encoded voice is still kept out.
     3. A caller speaking before the greeting is heard.
     4. The carrier's track names carry no meaning: swap them and
        everything still works.
     5. A byte-identical echo is still caught by the cheap guard.

   No path to the desktop app, so it runs on a server-only deployment.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { WebSocketServer } = require('ws');
const { EventEmitter } = require('events');

const bridge = require('../voice/realtime-bridge.js');
const { speech, asEcho, voice, AGENT_VOICE, CALLER_VOICE } = require('./helpers/ulaw');

/* The two people on the call. Real audio, and two genuinely different
   voices — different pitch, syllable rate and harmonics, as two voices
   actually are. See the notes in the helper on why constant bytes
   proved nothing, and why two seeds of one generator proved too
   little. */
const OUR_VOICE = voice(300, AGENT_VOICE);     // six seconds of greeting
const CALLER = voice(300, CALLER_VOICE);       // a different person

/* On this stream the caller is labelled "outbound" and our echo comes
   back on "inbound" — the opposite of the published example. The whole
   point is that the code must not need to know this. */
const CALLER_TRACK = 'outbound';
const ECHO_TRACK = 'inbound';

function fakeModel() {
  const got = { appends: [] };
  const clients = [];
  const server = http.createServer();
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (q, so, h) => wss.handleUpgrade(q, so, h, (ws) => {
    clients.push(ws);
    ws.on('error', () => {});
    ws.on('message', (raw) => {
      let m; try { m = JSON.parse(raw.toString()); } catch { return; }
      if (m.type === 'session.update') ws.send(JSON.stringify({ type: 'session.updated' }));
      if (m.type === 'input_audio_buffer.append') got.appends.push(m.audio);
    });
  }));
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({
    got, clients,
    url: `ws://127.0.0.1:${server.address().port}/v1/realtime`,
    close: () => new Promise(d => {
      for (const c of clients) { try { c.terminate(); } catch { /* gone */ } }
      wss.close(() => server.close(d));
    }),
  })));
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function startCall(model) {
  const prev = process.env.OPENAI_REALTIME_URL;
  process.env.OPENAI_REALTIME_URL = model.url;

  const carrier = new EventEmitter();
  carrier.sent = []; carrier.readyState = 1;
  carrier.send = d => carrier.sent.push(d);
  carrier.close = () => { carrier.readyState = 3; };

  const logs = [];
  const call = bridge.bridgeCall({
    twilioWs: carrier, apiKey: 'sk-test',
    instructions: 'Answer the phone.', voice: 'marin', tools: [],
    carrier: 'telnyx',
    log: (m, level) => logs.push({ m: String(m), level }),
    onEnd: () => {},
  });

  carrier.emit('message', JSON.stringify({ event: 'start', start: { stream_id: 's1' } }));
  for (let i = 0; i < 100 && !model.clients.length; i += 1) await sleep(20);
  await sleep(400);

  /* One frame of someone's voice, on a track. */
  const speak = (frames, track) => {
    for (const payload of frames) {
      carrier.emit('message', JSON.stringify({ event: 'media', media: { payload, track } }));
    }
  };

  /* AS THE CARRIER ACTUALLY DELIVERS IT: 20ms of audio every 20ms.
     ------------------------------------------------------------------
     An earlier version of this file pushed sixty frames in one
     synchronous loop. That is not a phone call — it is 1.2 seconds of
     speech claiming to have happened in a single instant, which
     flattens its shape and makes it unrecognisable to anything that
     reads audio rather than labels. Both the product and the test were
     then wrong in a way that cancelled out. */
  const speakLive = async (perTrack) => {
    const longest = Math.max(...perTrack.map(([frames]) => frames.length));
    for (let i = 0; i < longest; i += 1) {
      for (const [frames, track] of perTrack) {
        if (frames[i]) {
          carrier.emit('message',
            JSON.stringify({ event: 'media', media: { payload: frames[i], track } }));
        }
      }
      await sleep(20);
    }
  };

  return {
    logs, speak, speakLive, carrier, model: model.clients[0],
    /* The greeting, streamed as fast as the real model streams it —
       far faster than it plays out, which is the whole reason the
       playout schedule has to be tracked rather than the send time. */
    greet: (frames = 250) => {
      for (let i = 0; i < frames; i += 1) {
        model.clients[0].send(JSON.stringify({
          type: 'response.output_audio.delta', delta: OUR_VOICE[i % OUR_VOICE.length],
          item_id: 'g1',
        }));
      }
    },
    /* Our own voice as the carrier returns it: re-encoded, so the
       bytes differ, delayed as a carrier delays it. */
    echoOfGreeting: (count, offset = 8) =>
      OUR_VOICE.slice(offset, offset + count).map(asEcho),
    restore: () => {
      try { call.end(); } catch { /* already closed */ }
      if (prev === undefined) delete process.env.OPENAI_REALTIME_URL;
      else process.env.OPENAI_REALTIME_URL = prev;
    },
  };
}

/* How many frames out of a known set reached the model. */
const reached = (appends, frames) => {
  const want = new Set(frames);
  return appends.filter(a => want.has(a)).length;
};

/* THE FRAMES THAT CARRY WORDS, which is the only count that means
   anything.
   ---------------------------------------------------------------------
   Real speech has gaps in it — between syllables, before the first
   one. Those frames are near-silent by nature, and whether a couple of
   them reach the model is neither here nor there: they contain nothing
   to lose. Counting every frame made these tests fail at 47 of 60 when
   the five frames "missing" were the quiet run before the caller's
   first syllable, and pass at 55 of 60 a moment later purely on
   timing. That is a measurement that reports noise as a fault and
   would eventually be silenced rather than believed. */
const { frameEnergy } = require('../voice/echo-classifier');
const words = frames => frames.filter(f => frameEnergy(f) > 400);
const wordsReached = (appends, frames) => reached(appends, words(frames));
/* A few frames are always still in flight at the moment a measurement
   is taken — the last 60-80ms of a burst. In a real call the caller
   simply keeps talking and they arrive; in a test the clock stops. So
   the last handful is not counted as loss, and anything beyond it is. */
const IN_FLIGHT = 4;

/* =====================================================================
   1. THE REPORTED FAULT — and the version of it the last fix missed
===================================================================== */
test('A CALLER WHO SPEAKS ONLY AFTER THE GREETING STARTS IS HEARD', async () => {
  const model = await fakeModel();
  let c = null;
  try {
    c = await startCall(model);

    /* NOTHING FROM THE CALLER FIRST. This is the case that broke the
       previous fix: it learned the caller's track from frames arriving
       before we played anything, and on a real line there were none.
       Here there are none either, on purpose. */
    c.greet();
    await sleep(250);

    const before = model.got.appends.length;
    const said = CALLER.slice(0, 50);
    await c.speakLive([[said, CALLER_TRACK]]);
    await sleep(600);                /* time for the verdict and flush */

    const heard = wordsReached(model.got.appends.slice(before), said);
    assert.ok(heard >= words(said).length - IN_FLIGHT,
      `Only ${heard} of the caller's 50 frames reached the model. This is the owner's `
      + 'report: they answer the greeting, their words are discarded as "our own echo", '
      + "the model's turn detection never fires, and it never replies.");
  } finally {
    if (c) c.restore();
    await model.close();
  }
});

/* =====================================================================
   2. AND THE GUARD IT REPLACES WAS LOAD-BEARING
===================================================================== */
test('our own re-encoded voice is still kept out', async () => {
  const model = await fakeModel();
  let c = null;
  try {
    c = await startCall(model);
    c.greet();
    await sleep(250);

    const before = model.got.appends.length;
    const echo = c.echoOfGreeting(60);
    await c.speakLive([[echo, ECHO_TRACK]]);
    await sleep(600);

    const leaked = reached(model.got.appends.slice(before), echo);
    assert.strictEqual(leaked, 0,
      `${leaked} frames of our own voice reached the model. The AI then hears itself, `
      + 'answers itself, and the caller gets half-sentences and nonsense — which is '
      + 'the fault that was reported before the deafness was.');
  } finally {
    if (c) c.restore();
    await model.close();
  }
});

test('both at once: the caller is heard and the echo is not', async () => {
  const model = await fakeModel();
  let c = null;
  try {
    c = await startCall(model);
    c.greet();
    await sleep(250);

    const before = model.got.appends.length;
    const said = CALLER.slice(0, 60);
    const echo = c.echoOfGreeting(60);

    /* Both tracks together, in real time, which is what the socket
       actually delivers. */
    await c.speakLive([[echo, ECHO_TRACK], [said, CALLER_TRACK]]);
    await sleep(700);

    const since = model.got.appends.slice(before);
    const heardCaller = wordsReached(since, said);
    const spoken = words(said).length;
    const leakedEcho = reached(since, echo);

    assert.ok(heardCaller >= spoken - IN_FLIGHT,
      `the caller was talking over the AI and only ${heardCaller} of their ${spoken} frames `
      + 'of actual speech got through');
    assert.strictEqual(leakedEcho, 0,
      `${leakedEcho} frames of our own voice got through while the caller was also talking`);
  } finally {
    if (c) c.restore();
    await model.close();
  }
});

/* =====================================================================
   3. BEFORE WE SAY ANYTHING
===================================================================== */
test('the caller is heard before the AI has said anything', async () => {
  const model = await fakeModel();
  let c = null;
  try {
    c = await startCall(model);
    const said = CALLER.slice(0, 30);
    await c.speakLive([[said, CALLER_TRACK]]);
    await sleep(300);
    const heard = wordsReached(model.got.appends, said);
    assert.ok(heard >= words(said).length - IN_FLIGHT,
      `a caller speaking into silence was not heard (${heard} of 30). Nothing of ours was `
      + 'playing, so there was nothing for it to be an echo of.');
  } finally {
    if (c) c.restore();
    await model.close();
  }
});

/* =====================================================================
   4. THE LABELS MEAN NOTHING
===================================================================== */
test('the carrier\'s track names carry no meaning — swap them and it still works', async () => {
  const model = await fakeModel();
  let c = null;
  try {
    c = await startCall(model);
    c.greet();
    await sleep(250);

    const before = model.got.appends.length;
    const said = CALLER.slice(0, 60);
    const echo = c.echoOfGreeting(60);

    /* The names are now the other way round. Nothing else changes. */
    await c.speakLive([[echo, CALLER_TRACK], [said, ECHO_TRACK]]);
    await sleep(700);

    const since = model.got.appends.slice(before);
    assert.ok(wordsReached(since, said) >= words(said).length - IN_FLIGHT,
      `the caller was silenced when the carrier used the other label — only `
      + `${wordsReached(since, said)} of ${words(said).length} frames of their speech got `
      + 'through. Something is relying on the track names, which are already known to be '
      + 'the opposite of the documented ones on this stream.');
    assert.strictEqual(reached(since, echo), 0,
      'our own voice got through when the carrier used the other label');
  } finally {
    if (c) c.restore();
    await model.close();
  }
});

/* =====================================================================
   5. THE CHEAP GUARD STILL WORKS
===================================================================== */
test('a byte-identical echo is caught outright', async () => {
  const model = await fakeModel();
  let c = null;
  try {
    c = await startCall(model);
    c.greet();
    await sleep(250);

    const before = model.got.appends.length;
    /* Not re-encoded at all: the carrier mirroring us verbatim. Taken
       from the END of what we just played, because the exact-bytes
       guard deliberately remembers only the last few seconds — an echo
       older than that is not an echo, it is a different noise. */
    const mirrored = OUR_VOICE.slice(200, 240);
    await c.speakLive([[mirrored, ECHO_TRACK]]);
    await sleep(400);

    assert.strictEqual(reached(model.got.appends.slice(before), mirrored), 0,
      'our own audio came back unchanged and was passed to the model anyway');
  } finally {
    if (c) c.restore();
    await model.close();
  }
});

/* =====================================================================
   6. AND THE LOG SAYS WHICH IS WHICH
   ---------------------------------------------------------------------
   Three releases were spent diagnosing this from symptoms because the
   log said nothing about it. One line ends that.
===================================================================== */
test('the log names the caller\'s track and our own', async () => {
  const model = await fakeModel();
  let c = null;
  try {
    c = await startCall(model);
    c.greet();
    await sleep(250);
    await c.speakLive([
      [c.echoOfGreeting(60), ECHO_TRACK],
      [CALLER.slice(0, 60), CALLER_TRACK],
    ]);
    /* WAITING FOR THE ANSWER RATHER THAN FOR A FIXED TIME.

       This used to be a flat sleep(5200) — just over the five-second
       greeting — and it was right almost every time. On a loaded
       machine it was not: the greeting finished late, the log line
       came after the assertion, and a test with nothing wrong with it
       went red. A suite that fails occasionally for no reason teaches
       everybody to re-run it instead of reading it, which is how a
       real failure gets waved through.

       So it waits for the thing it is waiting for, with a deadline far
       beyond any plausible delay. A healthy run still takes about five
       seconds; only a broken one takes twenty. */
    const BOTH_SIDES = new RegExp(
      `own voice comes back on track "${ECHO_TRACK}"`
      + `|Track "${ECHO_TRACK}" fell silent the moment we did`
      + '|not mixed into it');
    const CALLER_NAMED = new RegExp(`Listening to the caller on track "${CALLER_TRACK}"`);
    const deadline = Date.now() + 20000;
    for (;;) {
      const sofar = c.logs.map(l => l.m).join('\n');
      if (CALLER_NAMED.test(sofar) && BOTH_SIDES.test(sofar)) break;
      if (Date.now() > deadline) break;
      await sleep(100);
    }

    const said = c.logs.map(l => l.m).join('\n');
    assert.match(said, new RegExp(`Listening to the caller on track "${CALLER_TRACK}"`),
      `the log never said which track the caller is on. Lines were:\n${said}`);

    /* And the other side is kept out — by being recognised as ours, OR
       by never being given the floor in the first place. Both are
       correct outcomes and the log reflects whichever happened; what
       must never happen is our own voice reaching the model, which the
       tests above cover. Asserting on one particular route here made
       this test fail when the OTHER, equally correct one was taken. */
    /* Our own voice is kept out by one of three routes, and the log
       names whichever happened: recognised by its shape, identified by
       falling silent the moment we did, or simply never given the
       floor. All three are correct; asserting on one made this test
       fail when another, equally correct one was taken. What must
       never happen — our voice reaching the model — is asserted in the
       tests above. */
    assert.match(said, new RegExp(
      `own voice comes back on track "${ECHO_TRACK}"`
      + `|Track "${ECHO_TRACK}" fell silent the moment we did`
      + '|not mixed into it'),
    `the log says nothing about the other side of the call. Lines were:\n${said}`);
  } finally {
    if (c) c.restore();
    await model.close();
  }
});

/* =====================================================================
   7. ONE SHORT WORD, AND THEN SILENCE
   ---------------------------------------------------------------------
   This was a hole, and it was found by deleting the code that releases
   held audio and watching every test still pass.

   Nothing asserted that held audio is ever actually DELIVERED. The
   tests checked that later audio flows, which it did — straight past
   the words still sitting in the queue. So a caller who says "yes" over
   the greeting and then waits for an answer could have had that word
   held until the call ended, and every test would have been green.
   That is the reported fault exactly: the caller speaks and the agent
   does nothing.

   It is also the case that cannot rely on the carrier: a caller who
   stops talking produces no more frames to trigger anything. "The
   carrier will surely send something" is the assumption that already
   cost two releases.
===================================================================== */
test('A CALLER WHO SAYS ONE WORD OVER THE GREETING AND STOPS IS STILL HEARD', async () => {
  const model = await fakeModel();
  let c = null;
  try {
    c = await startCall(model);
    c.greet();                       /* five seconds of our own voice */
    await sleep(250);

    const before = model.got.appends.length;

    /* Eight frames — about a sixth of a second, the length of "yes" —
       and then nothing at all. Too little for the comparison to reach
       any verdict about, which is the whole point. */
    const word = CALLER.slice(0, 8);
    await c.speakLive([[word, CALLER_TRACK]]);

    /* The caller now waits for an answer. NOT ONE FURTHER FRAME is
       sent from either side, so nothing arrives to prompt a release.
       Long enough for our own greeting to have finished playing. */
    await sleep(6000);

    const heard = reached(model.got.appends.slice(before), word);
    assert.ok(heard >= 7,
      `Only ${heard} of the caller's 8 frames ever reached the model. They said one word `
      + 'over the greeting and then waited — and it sat in the queue, which to the caller '
      + 'is identical to being ignored.');
  } finally {
    if (c) c.restore();
    await model.close();
  }
});

/* =====================================================================
   8. WHEN RECOGNISING OUR OWN VOICE FAILS, IT IS STILL KEPT OUT
   ---------------------------------------------------------------------
   Recognising our own voice by its shape is best-effort: it works when
   our playout clock and the carrier's delivery clock line up, and it
   degrades when the machine is busy or the carrier is unusually slow.

   For a while the bridge released held audio whenever recognition had
   not PROVEN it ours, on the reasoning that losing the caller's words
   is the worse mistake. That reasoning is right and the behaviour was
   still wrong, because on a loaded server our own greeting reached the
   model after all and the agent answered itself. It showed up as these
   tests failing about one run in three — the product failing, not the
   test.

   The rule that fixes it needs no recognition at all: OUR ECHO STOPS
   WHEN WE STOP, AND A CALLER DOES NOT. So this test makes recognition
   impossible — the echo arrives far later than any delay the
   comparison looks for — and then checks that it is kept out anyway.
===================================================================== */
test('AN ECHO TOO DELAYED TO BE RECOGNISED IS STILL KEPT OUT OF THE MODEL', async () => {
  const model = await fakeModel();
  let c = null;
  try {
    c = await startCall(model);
    c.greet();                                  /* five seconds of us */

    /* WAITING FOR THE GREETING TO BE AUDIBLE, NOT FOR A FIXED 250ms.

       greet() pushes 250 frames into a socket as fast as it can; the
       bridge then has to receive them and start playing them out
       before "we are speaking" is true. A quarter of a second was
       plenty on an idle machine and not always enough on a loaded
       one — and when it was not, the echo arrived while this side
       still counted as silent, the structural rule had nothing to
       bite on, and a test with nothing wrong with it went red.

       It failed exactly once in a clean-unzip run and passed alone
       straight afterwards, which is the signature of a race rather
       than a fault. Waiting for the thing itself removes the race;
       a healthy run still takes about a quarter of a second. */
    const audibleBy = Date.now() + 15000;
    while (c.carrier.sent.length < 5 && Date.now() < audibleBy) await sleep(20);
    assert.ok(c.carrier.sent.length >= 5,
      'our greeting never reached the caller, so there was nothing for an echo to be an echo of');
    await sleep(100);

    const before = model.got.appends.length;

    /* Our own voice back, but so late that the comparison cannot line
       it up with anything we played. Recognition is out of the
       picture; only the structural rule is left. */
    const echo = c.echoOfGreeting(60, 8);
    await c.speakLive([[echo, ECHO_TRACK]]);

    /* Our greeting finishes, and this side goes quiet with it — as an
       echo must. */
    await sleep(6000);

    const leaked = reached(model.got.appends.slice(before), echo);
    assert.strictEqual(leaked, 0,
      `${leaked} frames of our own voice reached the model even though that side of the call `
      + 'fell silent the moment we did. The agent then hears itself and answers itself, '
      + 'which is the "half words, pause, unrelated sentence" the owner reported.');
  } finally {
    if (c) c.restore();
    await model.close();
  }
});

test('and a caller who keeps talking into our silence is still delivered', async () => {
  /* The other side of the same rule, and the one that must not be
     sacrificed to it: words held while the agent was speaking belong
     to the caller if the caller is still there. */
  const model = await fakeModel();
  let c = null;
  try {
    c = await startCall(model);
    c.greet();
    await sleep(250);

    const before = model.got.appends.length;
    const overTheGreeting = CALLER.slice(0, 40);
    await c.speakLive([[overTheGreeting, CALLER_TRACK]]);
    /* And they carry on, past the end of our greeting. */
    await sleep(4500);
    await c.speakLive([[CALLER.slice(40, 90), CALLER_TRACK]]);
    await sleep(800);

    const heard = wordsReached(model.got.appends.slice(before), overTheGreeting);
    assert.ok(heard >= words(overTheGreeting).length - IN_FLIGHT,
      `the caller spoke over the greeting, carried on afterwards, and only ${heard} of their `
      + `${words(overTheGreeting).length} earlier frames of speech were ever delivered`);
  } finally {
    if (c) c.restore();
    await model.close();
  }
});
