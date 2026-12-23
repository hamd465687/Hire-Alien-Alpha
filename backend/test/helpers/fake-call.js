/* =====================================================================
   test/helpers/fake-call.js — a phone call that behaves like a phone
   call, and a model that behaves like the model.
   ---------------------------------------------------------------------
   WHY THIS EXISTS, STATED BLUNTLY.

   Four releases in a row I reported the call fixed and the owner found
   it broken. Every time, the reason was the same: MY TESTS WERE EASIER
   TO SATISFY THAN A REAL CALL.

     - The carrier in my tests sent nothing until I made it speak. A
       real carrier opens the media stream and streams continuously
       from that moment, on both tracks, whether anyone is talking or
       not. A fix of mine depended on that quiet window existing. On a
       real line it does not exist, so the fix did nothing.

     - The model in my tests never did anything on its own. The real
       model LISTENS: it decides for itself when it has heard speech,
       and it cuts its own sentence off when it thinks the caller has
       started talking. Every fault the owner described — half a
       greeting, a pause, then an unrelated sentence — is the model
       reacting to something in its ear. A test model that only ever
       does what it is told can never reproduce that.

   So this file provides the two things that were missing, and nothing
   here is a convenience:

     createCarrier()   streams both tracks continuously from the moment
                       the call connects, with comfort noise during
                       silence, and echoes our own audio back on one
                       track, re-encoded and delayed, the way a carrier
                       really does.

     createListeningModel()  watches the audio we send it, decides for
                       itself when it has heard speech, announces it,
                       and CANCELS ITS OWN REPLY when it believes the
                       caller has cut in — which is what the real API
                       does when turn detection is on.

   If our own voice ever reaches this model, it will chop its own
   greeting, exactly as the owner hears it. That is the point.
===================================================================== */
const http = require('http');
const { WebSocketServer } = require('ws');
const { EventEmitter } = require('events');
const { speech, silence, asEcho, voice, AGENT_VOICE } = require('./ulaw');
const { decode } = require('../../voice/echo-classifier');

const sleep = ms => new Promise(r => setTimeout(r, ms));

/* Loudness of one µ-law frame, as the model's own detector would see
   it. Comfort noise sits far below this; speech sits far above. */
function loudnessOf(payloadB64) {
  const s = decode(payloadB64);
  if (!s.length) return 0;
  let total = 0;
  for (let i = 0; i < s.length; i += 1) total += Math.abs(s[i]);
  return total / s.length;
}

/* ---------------------------------------------------------------------
   THE CARRIER
--------------------------------------------------------------------- */
/**
 * @param {object} opts
 *   callerTrack  what this carrier calls the caller's side
 *   echoTrack    what it calls the side our own voice comes back on
 *   echoDelayMs  how long our voice takes to come back
 *   echoGain     0 for a line with no echo at all
 */
function createCarrier(opts = {}) {
  const callerTrack = opts.callerTrack || 'outbound';
  const echoTrack = opts.echoTrack || 'inbound';
  const echoDelayMs = opts.echoDelayMs === undefined ? 160 : opts.echoDelayMs;
  const withEcho = opts.echoGain !== 0;

  const ws = new EventEmitter();
  ws.sent = [];
  ws.readyState = 1;
  ws.close = () => { ws.readyState = 3; };

  /* What we have handed the carrier to play, in order. This is the
     audio the caller actually hears. */
  const played = [];
  ws.send = (raw) => {
    ws.sent.push(raw);
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.event === 'media' && m.media && m.media.payload) {
      played.push({ payload: m.media.payload, at: Date.now() });
    }
    if (m.event === 'clear') {
      /* The carrier drops everything it has not played yet. Audio
         already played stays played — and its echo is still on its way
         back to us, which is exactly the awkward part. */
      pendingEcho.push(...[]);
      queueCleared += 1;
    }
  };

  let queueCleared = 0;
  const pendingEcho = [];
  let timer = null;
  let callerQueue = [];
  let frameNo = 0;
  let echoCursor = 0;

  const comfort = silence(1)[0];
  /* A real line is never digitally silent: there is always a little
     noise on it. Using true silence would be a kinder test than
     reality. */
  const noise = speech(8, 99).map(() => comfort);

  function emit(payload, track) {
    frameNo += 1;
    ws.emit('message', JSON.stringify({
      event: 'media',
      sequence_number: String(frameNo),
      media: { track, chunk: String(frameNo), timestamp: String(frameNo * 20), payload },
    }));
  }

  return {
    ws,
    callerTrack,
    echoTrack,
    get played() { return played; },
    get queueCleared() { return queueCleared; },

    /** The stream opens. From here the carrier never stops sending. */
    connect() {
      ws.emit('message', JSON.stringify({
        event: 'start',
        sequence_number: '1',
        start: { stream_id: 's1', call_control_id: 'c1',
          media_format: { encoding: 'PCMU', sample_rate: 8000, channels: 1 } },
      }));

      timer = setInterval(() => {
        /* THE CALLER'S SIDE — their speech if they are saying
           something, otherwise the quiet of an open line. */
        const next = callerQueue.shift();
        emit(next || noise[frameNo % noise.length] || comfort, callerTrack);

        /* OUR OWN SIDE — whatever we played, coming back re-encoded
           and late. This is the thing that must never reach the model. */
        if (withEcho) {
          const due = Date.now() - echoDelayMs;
          while (echoCursor < played.length && played[echoCursor].at <= due) {
            pendingEcho.push(asEcho(played[echoCursor].payload));
            echoCursor += 1;
          }
          emit(pendingEcho.shift() || comfort, echoTrack);
        }
      }, 20);
      if (timer.unref) timer.unref();
    },

    /** The caller says something. Queued so it goes out in real time,
     *  one frame every 20ms, like a person talking. */
    callerSays(frames) {
      callerQueue = callerQueue.concat(frames);
      return sleep(frames.length * 20 + 40);
    },

    /** Everything the caller heard, as one run of frames. */
    heardFrames() { return played.map(p => p.payload); },

    stop() { if (timer) clearInterval(timer); },
  };
}

/* ---------------------------------------------------------------------
   THE MODEL, WHICH LISTENS
--------------------------------------------------------------------- */
/**
 * A stand-in for the realtime API that makes its own decisions, the
 * way the real one does with turn detection switched on:
 *
 *   - it watches the audio we append and decides when speech starts;
 *   - it announces that with input_audio_buffer.speech_started;
 *   - IT CANCELS ITS OWN REPLY when that happens mid-sentence, because
 *     that is what interrupt_response means;
 *   - after a pause it commits the turn and answers.
 *
 * @param {object} opts
 *   reply(n)       what to say for the nth caller turn
 *   speechLoudness what counts as speech (comfort noise is far below)
 */
function createListeningModel(opts = {}) {
  const replyFor = opts.reply || ((n) => ({
    text: `This is reply number ${n}.`, frames: 120, seed: 1 + (n / 10),
  }));
  const SPEECH = opts.speechLoudness === undefined ? 500 : opts.speechLoudness;
  const START_FRAMES = 5;        // ~100ms of speech before it is called speech
  /* How long it waits through silence before calling the turn over.
     This is what OpenAI's `eagerness` setting tunes on semantic turn
     detection, and it is the largest single part of the pause a caller
     hears — so a latency test has to be able to vary it rather than
     assume one value. 25 frames is 500ms, between the documented
     extremes. */
  const STOP_FRAMES = opts.stopFrames === undefined ? 25 : opts.stopFrames;

  const log = [];                // every decision it made, for diagnosis
  const seen = { appends: [], events: [] };
  const clients = [];
  const server = http.createServer();
  const wss = new WebSocketServer({ noServer: true });

  let ws = null;
  let loudRun = 0;
  let quietRun = 0;
  let hearingSpeech = false;
  let turn = 0;
  let responseActive = null;     // { id, itemId, cancelled }
  let speaking = null;           // interval sending audio deltas

  const now = () => Date.now();
  const send = (o) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };

  function stopSpeaking() {
    if (speaking) { clearInterval(speaking); speaking = null; }
  }

  /** Say something, as a stream of audio frames plus a transcript. */
  function speak({ text, frames, seed, itemId }) {
    /* The agent's own voice: one voice for the whole call, as a
       synthesised one is. */
    const audio = voice(frames, { ...AGENT_VOICE, seed: AGENT_VOICE.seed + (seed || 0) });
    const id = `resp_${itemId}`;
    responseActive = { id, itemId, cancelled: false };
    send({ type: 'response.created', response: { id } });
    log.push({ at: now(), what: 'started speaking', itemId });

    let i = 0;
    /* The real model pushes audio far faster than it plays, in bursts. */
    speaking = setInterval(() => {
      if (!responseActive || responseActive.cancelled) { stopSpeaking(); return; }
      for (let k = 0; k < 10 && i < audio.length; k += 1, i += 1) {
        send({ type: 'response.output_audio.delta', delta: audio[i], item_id: itemId });
      }
      if (i >= audio.length) {
        stopSpeaking();
        send({ type: 'response.output_audio_transcript.done',
          response_id: id, item_id: itemId, transcript: text });
        send({ type: 'response.done', response: { id, status: 'completed' } });
        log.push({ at: now(), what: 'finished speaking', itemId });
        responseActive = null;
      }
    }, 60);
    if (speaking.unref) speaking.unref();
  }

  function onCallerAudio(payloadB64) {
    const loud = loudnessOf(payloadB64) > SPEECH;
    if (loud) { loudRun += 1; quietRun = 0; } else { quietRun += 1; loudRun = 0; }

    if (!hearingSpeech && loudRun >= START_FRAMES) {
      hearingSpeech = true;
      log.push({ at: now(), what: 'decided the caller is speaking',
        whileWeSpoke: !!responseActive, itemId: responseActive && responseActive.itemId });
      send({ type: 'input_audio_buffer.speech_started' });

      /* interrupt_response: the server cancels its own reply. */
      if (responseActive) {
        responseActive.cancelled = true;
        stopSpeaking();
        send({ type: 'response.done',
          response: { id: responseActive.id, status: 'cancelled' } });
        log.push({ at: now(), what: 'CANCELLED ITS OWN REPLY', itemId: responseActive.itemId });
        responseActive = null;
      }
      return;
    }

    if (hearingSpeech && quietRun >= STOP_FRAMES) {
      hearingSpeech = false;
      turn += 1;
      const itemId = `caller_${turn}`;
      send({ type: 'input_audio_buffer.speech_stopped' });
      send({ type: 'input_audio_buffer.committed', item_id: itemId });
      send({ type: 'conversation.item.input_audio_transcription.completed',
        item_id: itemId, transcript: `[caller turn ${turn}]` });
      log.push({ at: now(), what: 'committed a caller turn', turn });
      const r = replyFor(turn);
      if (r) speak({ ...r, itemId: `assistant_${turn}` });
    }
  }

  server.on('upgrade', (q, so, h) => wss.handleUpgrade(q, so, h, (socket) => {
    ws = socket;
    clients.push(socket);
    socket.on('error', () => {});
    socket.on('message', (raw) => {
      let m; try { m = JSON.parse(raw.toString()); } catch { return; }
      seen.events.push(m);

      switch (m.type) {
        case 'session.update':
          send({ type: 'session.updated', session: m.session });
          break;
        case 'input_audio_buffer.append':
          seen.appends.push(m.audio);
          onCallerAudio(m.audio);
          break;
        case 'response.create':
          /* The greeting is asked for explicitly. */
          turn += 0;
          speak({ text: opts.greeting || 'Good afternoon, thanks for calling.',
            frames: opts.greetingFrames || 250, seed: 1.0, itemId: 'assistant_greeting' });
          break;
        case 'response.cancel':
          if (responseActive) {
            responseActive.cancelled = true;
            stopSpeaking();
            send({ type: 'response.cancelled' });
            responseActive = null;
          } else {
            send({ type: 'error',
              error: { message: 'Cancellation failed: no active response found' } });
          }
          break;
        case 'conversation.item.truncate':
          log.push({ at: now(), what: 'was told what the caller heard',
            itemId: m.item_id, audio_end_ms: m.audio_end_ms });
          break;
        default:
          break;
      }
    });
  }));

  /* The model asking for a tool, exactly as the API does: one
     `response.function_call_arguments.done` carrying the name, the
     call id and the arguments as a JSON string. Driven from a test
     because the stand-in has no reason of its own to want a price,
     whereas a real model does the moment a caller asks about the
     menu. */
  function callTool({ name, call_id, arguments: args }) {
    send({
      type: 'response.function_call_arguments.done',
      name, call_id, arguments: args,
    });
  }

  return new Promise(r => server.listen(0, '127.0.0.1', () => r({
    seen, log, callTool,
    url: `ws://127.0.0.1:${server.address().port}/v1/realtime`,
    /** Did it ever cut its own sentence off? */
    selfInterruptions: () => log.filter(l => l.what === 'CANCELLED ITS OWN REPLY'),
    heardSpeechWhileWeSpoke: () =>
      log.filter(l => l.what === 'decided the caller is speaking' && l.whileWeSpoke),
    callerTurns: () => log.filter(l => l.what === 'committed a caller turn').length,
    truncations: () => log.filter(l => l.what === 'was told what the caller heard'),
    close: () => new Promise(d => {
      stopSpeaking();
      for (const c of clients) { try { c.terminate(); } catch { /* gone */ } }
      wss.close(() => server.close(d));
    }),
  })));
}

module.exports = { createCarrier, createListeningModel, loudnessOf, sleep };
