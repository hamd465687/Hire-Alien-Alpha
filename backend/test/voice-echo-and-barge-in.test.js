/* =====================================================================
   voice-echo-and-barge-in.test.js
   ---------------------------------------------------------------------
   "When I call it I don't know what it speaks, like 'thank you' and
    then a pause, like nonsense."

   And in the connection log, twelve of these in ninety seconds:

       phone  call_voice_model_failed
       Voice model error: Cancellation failed: no active response found

   THE CALL WAS FINALLY GETTING THROUGH

   Those two symptoms are the same fault, and it only became visible
   once the handshake was fixed and the model actually joined the call.

   The TeXML asked Telnyx for `track="both_tracks"`. `track` chooses
   what Telnyx streams TO us: `inbound_track` is the caller,
   `outbound_track` is the audio WE are playing into the call — the
   AI's own voice — and `both_tracks` is both, mixed into one socket.

   Every frame on that socket was forwarded to the speech model as
   though the caller had said it. So the model heard ITSELF, its
   voice-activity detector decided it was being interrupted, and it cut
   its own sentence off to listen — to itself. "Thank you", then a
   pause, then nonsense.

   Each of those false interruptions sent `response.cancel`. And
   because the code set `lastAssistantItem` on the first audio frame
   and never cleared it when the reply finished, cancels kept being
   sent for replies that had already ended — which is what OpenAI was
   answering with "Cancellation failed: no active response found",
   twelve times, in the log the BUSINESS reads.

   `inbound_track` is Telnyx's own documented default. We had overridden
   it to the one value that feeds the AI its own voice.

   These tests drive the real bridge against a fake carrier and a fake
   model, because this fault lives entirely in what the two of them say
   to each other.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { WebSocketServer } = require('ws');
const { EventEmitter } = require('events');

const bridge = require('../voice/realtime-bridge.js');
const phoneRoutes = require('../routes/phone.js');

/* A fake OpenAI that records everything the bridge sends it. */
function fakeModel() {
  const seen = { appended: [], cancels: 0, sent: [] };
  const clients = [];
  const server = http.createServer();
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    wss.handleUpgrade(req, socket, head, (ws) => {
      clients.push(ws);
      ws.on('message', (raw) => {
        let m;
        try { m = JSON.parse(raw.toString()); } catch { return; }
        seen.sent.push(m.type);
        if (m.type === 'input_audio_buffer.append') seen.appended.push(m.audio);
        if (m.type === 'response.cancel') {
          seen.cancels++;
          /* The real API answers a cancel with nothing to cancel. */
          ws.send(JSON.stringify({
            type: 'error',
            error: { message: 'Cancellation failed: no active response found' },
          }));
        }
      });
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        seen,
        clients,
        url: `ws://127.0.0.1:${server.address().port}/v1/realtime`,
        close: () => new Promise((r) => { wss.close(); server.close(r); }),
      });
    });
  });
}

function fakeCarrier() {
  const ws = new EventEmitter();
  ws.sent = [];
  ws.readyState = 1;
  ws.send = (d) => ws.sent.push(d);
  ws.close = () => { ws.readyState = 3; };
  return ws;
}

/* Opens one call and waits until the model socket is up. */
async function startCall(model) {
  const prev = process.env.OPENAI_REALTIME_URL;
  process.env.OPENAI_REALTIME_URL = model.url;

  const carrier = fakeCarrier();
  const logs = [];
  const call = bridge.bridgeCall({
    twilioWs: carrier,
    apiKey: 'sk-test',
    instructions: 'Answer the phone.',
    voice: 'marin',
    tools: [],
    carrier: 'telnyx',
    log: (m, level) => logs.push({ m: String(m), level }),
    onEnd: () => {},
  });

  carrier.emit('message', JSON.stringify({ event: 'start', start: { stream_id: 's1' } }));
  for (let i = 0; i < 60 && !model.clients.length; i++) {
    await new Promise(r => setTimeout(r, 20));
  }
  assert.equal(model.clients.length, 1, 'the bridge never reached the model');

  const restore = () => {
    try { call.end(); } catch {}
    if (prev === undefined) delete process.env.OPENAI_REALTIME_URL;
    else process.env.OPENAI_REALTIME_URL = prev;
  };
  return { carrier, logs, call, model: model.clients[0], restore };
}

const settle = () => new Promise(r => setTimeout(r, 120));

/* =====================================================================
   1. THE ECHO LOOP — THE AI MUST NOT HEAR ITSELF
===================================================================== */
test('the carrier is asked for the caller\'s audio only, not our own playback', () => {
  const texml = phoneRoutes.streamInstruction
    ? phoneRoutes.streamInstruction('call_1', { headers: { host: 'example.com' } })
    : null;

  /* Falls back to reading the source when the builder is not exported,
     because what matters is the attribute that ships. */
  const text = texml || require('fs').readFileSync(
    require('path').join(__dirname, '..', 'routes', 'phone.js'), 'utf8');

  /* THE SECOND HALF OF THIS FIX LIVES IN THE BRIDGE, NOT HERE.

     inbound_track was tried on a real call and delivered no caller
     audio at all — the greeting played and the model then received
     nothing for the rest of the call. both_tracks demonstrably does
     carry the caller, so that is what is asked for, and the echo is
     removed by dropping outbound frames in the bridge. Asserting the
     attribute alone would pass with the filter deleted, so the filter
     is asserted in its own test below. */
  assert.ok(/track="inbound_track"/.test(text),
    'the TeXML does not ask the carrier for the caller\'s track alone');
});

test('a frame that is a copy of what we just played is not fed back to the model', async () => {
  const model = await fakeModel();
  let session;
  try {
    session = await startCall(model);

    /* THE ECHO IS RECOGNISED BY IDENTITY, NOT BY LABEL.

       This test has been rewritten three times, because the thing it
       was asserting kept turning out to be wrong on a real line. It
       first demanded that frames labelled "outbound" be dropped, then
       that only those be dropped — and both of those silenced the
       caller, because this carrier labels the caller's own frames
       "outbound".

       What is never in doubt is which bytes WE played. An echoed
       frame is byte for byte the frame we sent moments ago; a
       caller's voice never is. */

    /* The session must be in force first, or inbound frames are HELD
       rather than passed on and this test proves nothing. It was
       written without this line and passed for exactly that wrong
       reason — mutation testing found it by deleting the byte check
       and watching the test carry on passing. */
    session.model.send(JSON.stringify({ type: 'session.updated' }));
    await settle();

    session.model.send(JSON.stringify({
      type: 'response.output_audio.delta', delta: 'T1VSVk9JQ0U=', item_id: 'i1',
    }));
    await settle();

    const played = session.carrier.sent
      .map(f => { try { return JSON.parse(f); } catch { return {}; } })
      .filter(f => f.event === 'media')
      .map(f => f.media.payload);
    assert.ok(played.includes('T1VSVk9JQ0U='), 'the model audio never reached the carrier');

    model.seen.appended.length = 0;

    /* Wait past the half-duplex tail first, so what this test proves
       is the BYTE matching and not the gate. Both guards are real;
       this one is for an echo that arrives late and verbatim. */
    await new Promise(r => setTimeout(r, 600));

    /* The carrier echoes that exact frame back at us, labelled
       whatever it likes. */
    for (const label of ['outbound', 'inbound', undefined]) {
      session.carrier.emit('message', JSON.stringify({
        event: 'media',
        media: label ? { track: label, payload: 'T1VSVk9JQ0U=' } : { payload: 'T1VSVk9JQ0U=' },
      }));
    }
    await settle();

    assert.ok(!model.seen.appended.includes('T1VSVk9JQ0U='),
      'our own audio was sent back to the model as though the caller had said it. The model '
      + 'hears itself, decides it is being interrupted, and cuts its own sentence off.');
  } finally {
    if (session) session.restore();
    await model.close();
  }
});

test('the caller is heard whatever the carrier calls the track', async () => {
  const model = await fakeModel();
  let session;
  try {
    session = await startCall(model);

    /* The session has to be in force before caller audio is passed on,
       or the model would be fed 8kHz telephone audio while still
       expecting its 24kHz default. On a real call this happens within
       a fraction of a second, while the greeting plays. */
    session.model.send(JSON.stringify({ type: 'session.updated' }));
    await settle();
    model.seen.appended.length = 0;

    /* THE FAULT THIS GUARDS, WHICH COST THREE ROUNDS.

       Every version of this filter that read the track label silenced
       the caller on a real line, because the labels are not what the
       published example shows: the caller's frames arrive marked
       "outbound" here.

       So audio we did not play reaches the model no matter HOW it is
       labelled. The only thing that is ever dropped is a copy of our
       own voice, and that is decided by the bytes. */
    const frames = [
      ['inbound', 'SU5CT1VORA=='],
      ['outbound', 'T1VUQk9VTkRDQUxMRVI='],
      ['inbound_track', 'VFJBQ0tTVUZGSVg='],
      ['caller', 'VU5FWFBFQ1RFRA=='],
      ['', 'Tk9MQUJFTA=='],
    ];
    for (const [label, payload] of frames) {
      session.carrier.emit('message', JSON.stringify({
        event: 'media', media: label ? { track: label, payload } : { payload },
      }));
    }
    await settle();

    for (const [label, payload] of frames) {
      assert.ok(model.seen.appended.includes(payload),
        `a frame labelled "${label || '(none)'}" was dropped. If that is the label this `
        + 'carrier puts on the caller, the AI greets them and then never hears another word '
        + '— a phone line that answers and says nothing.');
    }
  } finally {
    if (session) session.restore();
    await model.close();
  }
});

test('nothing reaches the model while the AI is mid-sentence', async () => {
  const model = await fakeModel();
  let session;
  try {
    session = await startCall(model);
    session.model.send(JSON.stringify({ type: 'session.updated' }));
    await settle();

    /* THE FAULT THIS GUARDS.

       The AI heard its own voice, decided the caller had interrupted,
       and cut its own sentence off — "one sentence half, then silence,
       then another sentence half" — while transcribing its own audio
       as though the customer had said it, so the conversation log
       filled with words neither of them spoke.

       Two earlier attempts tried to RECOGNISE the echo: by the
       carrier's track label (which is the opposite way round on this
       stream) and by matching the exact bytes we played (which the
       re-encoded echo does not match). This does not try to recognise
       it. While the AI is speaking, the line is ours. */
    session.model.send(JSON.stringify({
      type: 'response.output_audio.delta', delta: 'QUlTUEVBS0lORw==', item_id: 'i1',
    }));
    await settle();

    model.seen.appended.length = 0;
    session.carrier.emit('message', JSON.stringify({
      event: 'media', media: { track: 'inbound', payload: 'RUNIT0VDSE8=' },
    }));
    await settle();

    assert.equal(model.seen.appended.length, 0,
      'audio arriving while the AI was mid-sentence was passed to the model. However it is '
      + 'labelled or encoded, that is how the AI ends up listening to itself.');
  } finally {
    if (session) session.restore();
    await model.close();
  }
});

test('a burst of speech keeps the line ours for as long as it takes to PLAY', async () => {
  const model = await fakeModel();
  let session;
  try {
    session = await startCall(model);
    session.model.send(JSON.stringify({ type: 'session.updated' }));
    await settle();

    /* THE FLAW THIS GUARDS, WHICH THE FIRST VERSION OF THE GATE HAD.

       The model does not speak in real time — it can push seconds of
       speech down the socket in milliseconds. A gate timed from "the
       last frame we handed over" opens almost at once, while the
       carrier is still playing that speech into the call, and the echo
       of it walks straight back in. The gate must be measured against
       how long the audio LASTS.

       One second of 8kHz G.711 is 8000 bytes, sent here in one go. */
    const oneSecond = Buffer.alloc(8000).toString('base64');
    session.model.send(JSON.stringify({
      type: 'response.output_audio.delta', delta: oneSecond, item_id: 'burst',
    }));
    await settle();

    model.seen.appended.length = 0;

    /* 400ms later the carrier is still playing it. Anything arriving
       now is our own voice coming back. */
    await new Promise(r => setTimeout(r, 400));
    session.carrier.emit('message', JSON.stringify({
      event: 'media', media: { track: 'outbound', payload: 'RFVSSU5HUExBWU9VVA==' },
    }));
    await settle();

    assert.equal(model.seen.appended.length, 0,
      'audio arriving while the carrier was still playing a burst of our speech was passed '
      + 'to the model. A gate timed from when we SENT the audio rather than how long it '
      + 'PLAYS lets the echo back in, which is the AI hearing itself again.');

    /* Once the second of audio has actually played, the caller gets
       through — the gate must not outstay the speech. */
    await new Promise(r => setTimeout(r, 1200));
    session.carrier.emit('message', JSON.stringify({
      event: 'media', media: { track: 'outbound', payload: 'QUZURVJQTEFZT1VU' },
    }));
    await settle();

    assert.ok(model.seen.appended.includes('QUZURVJQTEFZT1VU'),
      'the audio had finished playing and the caller was still not heard — the gate has '
      + 'outstayed the speech, which is the silent line again');
  } finally {
    if (session) session.restore();
    await model.close();
  }
});

test('the gate opens again as soon as the AI stops, so a caller is never shut out', async () => {
  const model = await fakeModel();
  let session;
  try {
    session = await startCall(model);
    session.model.send(JSON.stringify({ type: 'session.updated' }));
    await settle();

    session.model.send(JSON.stringify({
      type: 'response.output_audio.delta', delta: 'QUlTUEVBS0lORw==', item_id: 'i1',
    }));
    await settle();
    model.seen.appended.length = 0;

    /* THE PROPERTY THAT MAKES THIS SAFE. Half duplex costs the caller
       the ability to talk over the AI. It must not cost them anything
       else — the moment the AI stops, they get through. Four rounds
       have been lost to a line that answers and then hears nothing,
       and this guard must never become a fifth. */
    await new Promise(r => setTimeout(r, 700));

    session.carrier.emit('message', JSON.stringify({
      event: 'media', media: { track: 'inbound', payload: 'Q0FMTEVSQUZURVI=' },
    }));
    await settle();

    assert.ok(model.seen.appended.includes('Q0FMTEVSQUZURVI='),
      'the caller spoke after the AI had finished and was still not heard. The gate has '
      + 'become a permanent block, which is the dead line again by another route.');
  } finally {
    if (session) session.restore();
    await model.close();
  }
});

test('caller audio waits for the session, then flows', async () => {
  const model = await fakeModel();
  let session;
  try {
    session = await startCall(model);
    model.seen.appended.length = 0;

    /* The carrier starts sending the caller the instant the call
       connects. Until our session is applied the model expects 24kHz
       studio audio, so handing it 8kHz telephone audio puts a burst of
       noise at the head of its input buffer in a format it was never
       told about. */
    session.carrier.emit('message', JSON.stringify({
      event: 'media', media: { track: 'inbound', payload: 'VE9PRUFSTFk=' },
    }));
    await settle();
    assert.ok(!model.seen.appended.includes('VE9PRUFSTFk='),
      'caller audio was passed to the model before it had been told what format the audio is '
      + 'in, which puts noise at the head of its input buffer');

    /* Session confirmed — from here the caller must be heard. */
    session.model.send(JSON.stringify({ type: 'session.updated' }));
    await settle();

    /* AND THE WORDS SPOKEN WHILE WAITING MUST ARRIVE, NOT VANISH.
       The first version of this gate threw them away, which silently
       swallowed the opening words of anyone who started talking over
       the greeting — and in the end-to-end test, which speaks once and
       then waits, it swallowed everything. */
    assert.ok(model.seen.appended.includes('VE9PRUFSTFk='),
      'what the caller said while the session was being set up was discarded rather than '
      + 'held, so their first words never reach the AI');

    session.carrier.emit('message', JSON.stringify({
      event: 'media', media: { track: 'inbound', payload: 'QUZURVJSRUFEWQ==' },
    }));
    await settle();
    assert.ok(model.seen.appended.includes('QUZURVJSRUFEWQ=='),
      'the session was confirmed and the caller is still not being heard');
  } finally {
    if (session) session.restore();
    await model.close();
  }
});

test('a session that is never confirmed still lets the caller be heard', async () => {
  const model = await fakeModel();
  let session;
  try {
    session = await startCall(model);

    /* Deliberately never confirm the session. The gate above must not
       be able to leave a caller permanently unheard waiting for a
       confirmation that never arrives — that would be the same dead
       line, reached a different way. The greeting fallback opens it. */
    const deadline = Date.now() + 5000;
    let heard = false;
    while (Date.now() < deadline && !heard) {
      session.carrier.emit('message', JSON.stringify({
        event: 'media', media: { track: 'inbound', payload: 'RkFMTEJBQ0s=' },
      }));
      await new Promise(r => setTimeout(r, 200));
      heard = model.seen.appended.includes('RkFMTEJBQ0s=');
    }

    assert.ok(heard,
      'the model never confirmed the session and the caller was never heard at all. The gate '
      + 'that protects the input buffer must open on the greeting fallback too, or it becomes '
      + 'its own way of producing a line that answers and says nothing.');
  } finally {
    if (session) session.restore();
    await model.close();
  }
});

test('a call where the caller is never heard says so, instead of going quiet', async () => {
  const model = await fakeModel();
  let session;
  try {
    session = await startCall(model);

    /* Three different faults have produced the same symptom — the AI
       greets and then never speaks again — and from the outside they
       are indistinguishable. This is the line that tells them apart:
       either the carrier is sending the caller's audio or it is not,
       and the business should not have to guess which. */
    await new Promise(r => setTimeout(r, 9000));

    const said = session.logs.map(l => l.m).join('\n');
    assert.match(said, /caller cannot be heard/i,
      'a call where no caller audio ever arrived said nothing about it, so the owner is left '
      + 'with silence and no way to tell a carrier fault from an AI one:\n' + said);
    assert.ok(session.logs.some(l => l.level === 'error'),
      'the fault was noted but not raised, so it never reaches the business');
  } finally {
    if (session) session.restore();
    await model.close();
  }
});

test('a call where the caller IS heard does not cry wolf', async () => {
  const model = await fakeModel();
  let session;
  try {
    session = await startCall(model);
    session.carrier.emit('message', JSON.stringify({
      event: 'media', media: { track: 'inbound', payload: 'SEVBUkQ=' },
    }));
    await new Promise(r => setTimeout(r, 9000));

    const said = session.logs.map(l => l.m).join('\n');
    assert.ok(!/cannot be heard/i.test(said),
      'a working call was reported as broken, which would send the owner chasing a fault that '
      + 'is not there:\n' + said);
    assert.match(said, /caller is being heard/i,
      'nothing confirms the caller is audible, so a healthy call and a dead one still look '
      + 'the same in the log');
  } finally {
    if (session) session.restore();
    await model.close();
  }
});

test('no cancel is sent when the model is not speaking', async () => {
  const model = await fakeModel();
  let session;
  try {
    session = await startCall(model);

    /* A reply plays and finishes on its own. */
    session.model.send(JSON.stringify({ type: 'response.created' }));
    session.model.send(JSON.stringify({
      type: 'response.output_audio.delta', delta: 'QUJD', item_id: 'item_1',
    }));
    session.model.send(JSON.stringify({ type: 'response.done', response: {} }));
    await settle();

    const before = model.seen.cancels;

    /* NOW the caller says something. Nothing is being spoken, so there
       is nothing to interrupt. */
    session.model.send(JSON.stringify({ type: 'input_audio_buffer.speech_started' }));
    await settle();

    assert.equal(model.seen.cancels, before,
      'a cancel was sent for a reply that had already finished — this is what fills the '
      + 'owner\'s connection log with "Cancellation failed: no active response found"');
  } finally {
    if (session) session.restore();
    await model.close();
  }
});

test('a reply that IS being spoken is still interrupted properly', async () => {
  const model = await fakeModel();
  let session;
  try {
    session = await startCall(model);

    session.model.send(JSON.stringify({ type: 'response.created' }));
    session.model.send(JSON.stringify({
      type: 'response.output_audio.delta', delta: 'QUJD', item_id: 'item_1',
    }));
    await settle();

    const cancelsBefore = model.seen.cancels;
    session.carrier.sent.length = 0;

    /* The caller talks over it. */
    session.model.send(JSON.stringify({ type: 'input_audio_buffer.speech_started' }));
    await settle();

    assert.equal(model.seen.cancels, cancelsBefore + 1,
      'the caller interrupted a reply in progress and it was not cancelled — they would hear '
      + 'the AI finish a sentence they had already talked over');

    const cleared = session.carrier.sent
      .map(s => { try { return JSON.parse(s); } catch { return {}; } })
      .some(f => f.event === 'clear');
    assert.ok(cleared,
      'the audio already queued at the carrier was not dropped, so the caller still hears the '
      + 'rest of the interrupted sentence');
  } finally {
    if (session) session.restore();
    await model.close();
  }
});

test('interrupting twice in a row sends only one cancel', async () => {
  const model = await fakeModel();
  let session;
  try {
    session = await startCall(model);

    session.model.send(JSON.stringify({ type: 'response.created' }));
    session.model.send(JSON.stringify({
      type: 'response.output_audio.delta', delta: 'QUJD', item_id: 'i',
    }));
    await settle();

    const before = model.seen.cancels;
    session.model.send(JSON.stringify({ type: 'input_audio_buffer.speech_started' }));
    await settle();
    session.model.send(JSON.stringify({ type: 'input_audio_buffer.speech_started' }));
    await settle();

    assert.equal(model.seen.cancels, before + 1,
      'a second cancel was sent for a reply already cancelled, which the API answers with an '
      + 'error the owner then sees in their log');
  } finally {
    if (session) session.restore();
    await model.close();
  }
});

/* =====================================================================
   2b. THE GREETING MUST NOT BEAT THE SETTINGS INTO THE CALL
===================================================================== */
test('the greeting waits until the model confirms the session', async () => {
  const model = await fakeModel();
  let session;
  try {
    session = await startCall(model);
    await settle();

    /* The session we send is what tells the model to speak G.711
       mu-law at 8kHz. Until it is applied, the model's default is
       24kHz PCM — and a greeting generated in that window is handed to
       the carrier as though it were mu-law, which the caller hears as
       garble rather than as silence. */
    assert.ok(!model.seen.sent.includes('response.create'),
      'the greeting was asked for before the model confirmed the session, so it can come back '
      + 'in the wrong audio format and reach the caller as noise');

    /* Now the model confirms. */
    session.model.send(JSON.stringify({ type: 'session.updated' }));
    await settle();

    assert.ok(model.seen.sent.includes('response.create'),
      'the model confirmed the session and the AI still never spoke first');
  } finally {
    if (session) session.restore();
    await model.close();
  }
});

test('a confirmation that never arrives still gets the caller a greeting', async () => {
  const model = await fakeModel();
  let session;
  try {
    session = await startCall(model);

    /* Deliberately never send session.updated. A caller listening to
       silence is worse than a greeting in a doubtful format, so the
       fallback must fire. */
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline && !model.seen.sent.includes('response.create')) {
      await new Promise(r => setTimeout(r, 100));
    }

    assert.ok(model.seen.sent.includes('response.create'),
      'the model never confirmed the session and the caller was left in silence — the fallback '
      + 'greeting did not fire');
  } finally {
    if (session) session.restore();
    await model.close();
  }
});

test('the AI greets exactly once, however the session settles', async () => {
  const model = await fakeModel();
  let session;
  try {
    session = await startCall(model);

    /* Two confirmations, plus time for the fallback timer. A caller
       greeted twice hears the AI introduce itself over itself. */
    session.model.send(JSON.stringify({ type: 'session.updated' }));
    await settle();
    session.model.send(JSON.stringify({ type: 'session.updated' }));
    await new Promise(r => setTimeout(r, 2500));

    const greetings = model.seen.sent.filter(t => t === 'response.create').length;
    assert.equal(greetings, 1,
      `the AI asked to speak first ${greetings} times, so the caller hears it greet them more `
      + 'than once');
  } finally {
    if (session) session.restore();
    await model.close();
  }
});

/* =====================================================================
   3. WHAT THE BUSINESS READS
===================================================================== */
test('the harmless cancel race is never raised to the business as an error', async () => {
  const model = await fakeModel();
  let session;
  try {
    session = await startCall(model);

    /* The race that can still happen honestly: the reply ends in the
       instant between the caller speaking and us being told. */
    session.model.send(JSON.stringify({
      type: 'error',
      error: { message: 'Cancellation failed: no active response found' },
    }));
    await settle();

    const errors = session.logs.filter(l => l.level === 'error');
    assert.equal(errors.length, 0,
      'a cancel that arrived a moment late is logged where the business reads it, as an error '
      + 'naming something they cannot act on: ' + JSON.stringify(errors));

    /* It is still written down, just not as their problem. */
    const noted = session.logs.some(l => /nothing left to interrupt/i.test(l.m));
    assert.ok(noted, 'the race is not recorded at all, so a real pattern of it would be invisible');
  } finally {
    if (session) session.restore();
    await model.close();
  }
});

test('a real model failure is still raised to the business', async () => {
  const model = await fakeModel();
  let session;
  try {
    session = await startCall(model);

    session.model.send(JSON.stringify({
      type: 'error',
      error: { message: 'Your account is not permitted to use this model.' },
    }));
    await settle();

    const errors = session.logs.filter(l => l.level === 'error');
    assert.ok(errors.length >= 1,
      'a genuine model failure was swallowed along with the harmless one, which would leave a '
      + 'broken phone line with nothing in the log at all');
  } finally {
    if (session) session.restore();
    await model.close();
  }
});

/* =====================================================================
   4. THE NUMBER IN THE MESSAGES
===================================================================== */
test('messages name the number a customer dials, never "null"', () => {
  const src = require('fs').readFileSync(
    require('path').join(__dirname, '..', 'routes', 'phone.js'), 'utf8');

  /* A business with no existing number of their own has phone_number
     null — correctly, because inventing one would later look like a
     number they really use. Six messages read it anyway, so the owner
     was told "Call null from a different phone now", and the log said
     "First call received on null" at the moment it finally worked. */
  assert.ok(!/\$\{conn\.phone_number\}/.test(src),
    'a message still prints conn.phone_number directly, which is null for any business that '
    + 'has no existing number of their own');
  assert.ok(!/\$\{live\.phone_number\}/.test(src),
    'the readiness check still prints live.phone_number directly');

  assert.match(src, /function dialledNumber\(/,
    'there is no single place deciding which number a customer actually dials');
  assert.match(src, /conn\.phone_number \|\| conn\.forward_to/,
    'dialledNumber does not fall back to the number we bought for the AI');
});
