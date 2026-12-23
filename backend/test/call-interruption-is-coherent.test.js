/* =====================================================================
   call-interruption-is-coherent.test.js — "half words, pause, then
   another random line"
   ---------------------------------------------------------------------
   THE OWNER'S REPORT: on the call the agent "speaks half words, pause
   then other random line, does not listen to correctly to what I say."

   Three separate faults produced that one experience, and all three
   lived in the handful of lines that run when a caller talks over the
   agent. Only the first of the three things that must happen was
   happening.

   ONE — STOP THE SOUND. Already done: the carrier's queued audio was
   dropped, so the agent went quiet when interrupted.

   TWO — TELL THE MODEL WHAT THE CALLER ACTUALLY HEARD. Not done, and
   it is a requirement of the API rather than a nicety. OpenAI's guide
   is explicit that over WebRTC or SIP the server holds the output
   buffer and trims it itself, but "with a WebSocket connection the
   client manages audio playback, and thus must stop playback and
   handle truncation" — by sending `conversation.item.truncate` with
   the played duration as `audio_end_ms`, which "removes the unplayed
   portion from the conversation".

   We never sent it. So when a caller cut in two seconds into a
   six-second sentence, the caller heard two seconds and the model
   remembered six. Its next line then continued from four seconds of
   speech that, to the caller, never existed. THAT is the "random
   line" — it was not random at all, it was a perfectly sensible reply
   to a conversation only one of the two parties had had.

   THREE — STOP BELIEVING WE ARE STILL SPEAKING. Clearing the
   carrier's queue silences the line instantly, but the bridge still
   counted those discarded seconds as its own voice being in the air,
   and held the caller's reply back as possible echo for all of them.
   The caller interrupts, the agent goes quiet, the caller speaks — and
   is not heard. "Does not listen to what I say."

   AND A FOURTH THING, found while measuring the other three:
   cancelling a reply is not instant. Frames of the abandoned sentence
   keep arriving for a moment and were being played — just after we had
   cleared the queue to stop that very sentence. The caller heard the
   line cut off, a gap, and then a stray fragment of it. Half a word
   out of nowhere.

   Every test here drives the real bridge.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { WebSocketServer } = require('ws');
const { EventEmitter } = require('events');

const bridge = require('../voice/realtime-bridge.js');
const { voice, AGENT_VOICE, CALLER_VOICE } = require('./helpers/ulaw');

/* Six seconds of the agent talking, as one sentence. */
const SENTENCE = voice(300, AGENT_VOICE);
const CALLER = voice(300, CALLER_VOICE);

function fakeModel() {
  const got = { appends: [], events: [] };
  const clients = [];
  const server = http.createServer();
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (q, so, h) => wss.handleUpgrade(q, so, h, (ws) => {
    clients.push(ws);
    ws.on('error', () => {});
    ws.on('message', (raw) => {
      let m; try { m = JSON.parse(raw.toString()); } catch { return; }
      got.events.push(m);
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
    log: (m) => logs.push(String(m)),
    onEnd: () => {},
  });

  carrier.emit('message', JSON.stringify({ event: 'start', start: { stream_id: 's1' } }));
  for (let i = 0; i < 100 && !model.clients.length; i += 1) await sleep(20);
  await sleep(400);

  const ws = model.clients[0];
  return {
    logs, carrier, model: ws,
    /** The agent says a sentence, as one item, pushed as fast as the
     *  real model pushes it. */
    say: (itemId, frames = 300) => {
      ws.send(JSON.stringify({ type: 'response.created', response: { id: 'resp_' + itemId } }));
      for (let i = 0; i < frames; i += 1) {
        ws.send(JSON.stringify({
          type: 'response.output_audio.delta', delta: SENTENCE[i % SENTENCE.length],
          item_id: itemId,
        }));
      }
    },
    /** The model's own voice detection reporting that the caller has
     *  started talking. */
    callerCutsIn: () => ws.send(JSON.stringify({ type: 'input_audio_buffer.speech_started' })),
    speakLive: async (frames, track) => {
      for (const payload of frames) {
        carrier.emit('message', JSON.stringify({ event: 'media', media: { payload, track } }));
        await sleep(20);
      }
    },
    /** What the carrier was told to play, and when it was told to stop. */
    framesPlayed: () => carrier.sent.filter(x => x.includes('"media"')).length,
    cleared: () => carrier.sent.filter(x => x.includes('"clear"')).length,
    truncates: () => model.got.events.filter(e => e.type === 'conversation.item.truncate'),
    restore: () => {
      try { call.end(); } catch { /* already closed */ }
      if (prev === undefined) delete process.env.OPENAI_REALTIME_URL;
      else process.env.OPENAI_REALTIME_URL = prev;
    },
  };
}

/* =====================================================================
   1. THE MODEL IS TOLD WHAT THE CALLER HEARD
===================================================================== */
test('THE MODEL IS TOLD HOW MUCH OF ITS SENTENCE THE CALLER REALLY HEARD', async () => {
  const model = await fakeModel();
  let c = null;
  try {
    c = await startCall(model);
    c.say('assistant_1');                 /* six seconds of speech */
    await sleep(1200);                    /* the caller hears ~1.2s */
    c.callerCutsIn();
    await sleep(200);

    const cuts = c.truncates();
    assert.strictEqual(cuts.length, 1,
      'The caller cut in and the model was never told. Over a WebSocket the model cannot '
      + 'know how much of its own audio reached the caller, so its memory keeps the WHOLE '
      + 'sentence — including the seconds the caller never heard — and its next line answers '
      + 'a conversation only it has had. That is the "random line" in the report.');

    const cut = cuts[0];
    assert.strictEqual(cut.item_id, 'assistant_1',
      `the wrong sentence was trimmed: ${JSON.stringify(cut)}`);
    assert.strictEqual(cut.content_index, 0,
      'content_index must name the audio part of the message');

    /* The caller heard about 1.2 seconds. Timers are not exact, so this
       is generous — but it must be the REAL figure and not the length
       of the sentence, which is what makes the model coherent. */
    assert.ok(cut.audio_end_ms >= 700 && cut.audio_end_ms <= 2600,
      `the model was told the caller heard ${cut.audio_end_ms}ms of a sentence they heard `
      + 'about 1200ms of. A wrong figure is as bad as none: too high and the model still '
      + 'believes it said words the caller never heard.');

    /* And never more than it actually generated. */
    assert.ok(cut.audio_end_ms <= 6000,
      `${cut.audio_end_ms}ms is longer than the sentence itself`);
  } finally {
    if (c) c.restore();
    await model.close();
  }
});

test('and the sound stops at the same moment', async () => {
  const model = await fakeModel();
  let c = null;
  try {
    c = await startCall(model);
    c.say('assistant_1');
    await sleep(1000);
    const playedBefore = c.framesPlayed();
    c.callerCutsIn();
    await sleep(300);

    assert.ok(c.cleared() >= 1,
      'the carrier was never told to drop its queue, so the caller hears the agent finish a '
      + 'sentence they already interrupted');
    assert.strictEqual(c.framesPlayed(), playedBefore,
      'more audio was sent to the carrier AFTER the caller interrupted');
  } finally {
    if (c) c.restore();
    await model.close();
  }
});

/* =====================================================================
   2. NO STRAY FRAGMENT OF THE ABANDONED SENTENCE
===================================================================== */
test('AUDIO STILL ARRIVING FOR THE CUT-OFF SENTENCE IS NEVER PLAYED', async () => {
  const model = await fakeModel();
  let c = null;
  try {
    c = await startCall(model);
    c.say('assistant_1');
    await sleep(1000);
    c.callerCutsIn();
    await sleep(150);

    const playedBefore = c.framesPlayed();

    /* Cancelling is not instant: these are the frames already in
       flight when the caller cut in. */
    for (let i = 0; i < 25; i += 1) {
      c.model.send(JSON.stringify({
        type: 'response.output_audio.delta', delta: SENTENCE[i], item_id: 'assistant_1' }));
    }
    await sleep(250);

    assert.strictEqual(c.framesPlayed(), playedBefore,
      'frames of the sentence the caller had just cut off were played to them anyway — a '
      + 'stray fragment after the line had gone quiet, which is the "half words" in the '
      + 'report');
  } finally {
    if (c) c.restore();
    await model.close();
  }
});

test('but the NEXT sentence plays normally', async () => {
  /* The guard above must not outstay its welcome: a reply that comes
     after the interruption is a new item and must be heard. */
  const model = await fakeModel();
  let c = null;
  try {
    c = await startCall(model);
    c.say('assistant_1');
    await sleep(1000);
    c.callerCutsIn();
    await sleep(150);

    const before = c.framesPlayed();
    c.say('assistant_2', 40);
    await sleep(300);

    assert.ok(c.framesPlayed() - before >= 35,
      `only ${c.framesPlayed() - before} of the 40 frames of the agent's NEXT sentence were `
      + 'played. The guard against stale audio is swallowing fresh audio, which would leave '
      + 'the caller in silence after interrupting.');
  } finally {
    if (c) c.restore();
    await model.close();
  }
});

/* =====================================================================
   3. AND THE CALLER IS HEARD IMMEDIATELY AFTERWARDS
===================================================================== */
test('AFTER INTERRUPTING, THE CALLER IS HEARD AT ONCE — NOT SECONDS LATER', async () => {
  const model = await fakeModel();
  let c = null;
  try {
    c = await startCall(model);

    /* Six seconds of audio handed over in milliseconds. Before the
       fix, the bridge went on believing it was speaking for all six —
       even after throwing that audio away — and held the caller's
       reply back as possible echo the whole time. */
    c.say('assistant_1');
    await sleep(800);
    c.callerCutsIn();
    await sleep(100);

    const before = model.got.appends.length;
    const said = CALLER.slice(0, 25);     /* half a second of speech */
    await c.speakLive(said, 'outbound');
    await sleep(300);

    const want = new Set(said);
    const heard = model.got.appends.slice(before).filter(a => want.has(a)).length;
    assert.ok(heard >= 20,
      `Only ${heard} of the caller's 25 frames reached the model after they interrupted. The `
      + 'agent had stopped talking, the line was quiet, and the caller was still not being '
      + 'heard — because audio nobody would ever play was still counted as being in the air.');
  } finally {
    if (c) c.restore();
    await model.close();
  }
});

/* =====================================================================
   4. AND NOTHING IS TRIMMED WHEN NOBODY INTERRUPTED
===================================================================== */
test('a sentence nobody interrupts is never trimmed', async () => {
  /* Trimming a sentence the caller heard in full would delete words
     from the model's memory that it really did say — the same
     incoherence, caused by the cure instead of the disease. */
  const model = await fakeModel();
  let c = null;
  try {
    c = await startCall(model);
    c.say('assistant_1', 25);
    await sleep(700);
    c.model.send(JSON.stringify({ type: 'response.done', response: { id: 'resp_assistant_1' } }));
    await sleep(200);

    assert.strictEqual(c.truncates().length, 0,
      `${c.truncates().length} sentence(s) were trimmed although nobody interrupted`);
  } finally {
    if (c) c.restore();
    await model.close();
  }
});

test('and a caller who speaks when the agent is silent causes no trim', async () => {
  const model = await fakeModel();
  let c = null;
  try {
    c = await startCall(model);
    /* The agent has said nothing at all. */
    c.callerCutsIn();
    await sleep(200);
    assert.strictEqual(c.truncates().length, 0,
      'a trim was sent for a sentence that was never spoken, which the API answers with an '
      + "error the owner cannot act on — the same noise as the old \"no active response\" one");
  } finally {
    if (c) c.restore();
    await model.close();
  }
});

/* =====================================================================
   5. AND THE LOG SAYS IT HAPPENED
===================================================================== */
test('the log records that the caller took the floor', async () => {
  const model = await fakeModel();
  let c = null;
  try {
    c = await startCall(model);
    c.say('assistant_1');
    await sleep(900);
    c.callerCutsIn();
    /* Enough for the "is the caller being heard" line to be written. */
    await c.speakLive(CALLER.slice(0, 20), 'outbound');
    await sleep(9500);

    const said = c.logs.join('\n');
    assert.match(said, /took the floor/,
      `the owner's call log never mentions the interruption. Lines were:\n${said}`);
  } finally {
    if (c) c.restore();
    await model.close();
  }
});

/* =====================================================================
   6. AND THE WRITTEN RECORD MATCHES THE CALL THAT HAPPENED
   ---------------------------------------------------------------------
   Trimming the model's memory does not trim its transcript — OpenAI's
   guide says so outright: truncation "solves the problem of removing
   unplayed audio but doesn't provide a truncated transcript". So the
   owner's call history was recording whole sentences the caller had
   cut off a second into, which is the written half of the same fault:
   read it back and the agent appears to have said things the caller
   never heard, with the next line answering them.
===================================================================== */
test('A SENTENCE THE CALLER CUT OFF IS WRITTEN DOWN AS CUT OFF', async () => {
  const model = await fakeModel();
  let c = null;
  const turns = [];
  try {
    const prev = process.env.OPENAI_REALTIME_URL;
    process.env.OPENAI_REALTIME_URL = model.url;
    const carrier = new EventEmitter();
    carrier.sent = []; carrier.readyState = 1;
    carrier.send = d => carrier.sent.push(d);
    carrier.close = () => { carrier.readyState = 3; };
    const call = bridge.bridgeCall({
      twilioWs: carrier, apiKey: 'sk-test', instructions: 'Answer.', voice: 'marin',
      tools: [], carrier: 'telnyx', log: () => {},
      onTurn: (t) => turns.push(t),
      onEnd: () => {},
    });
    carrier.emit('message', JSON.stringify({ event: 'start', start: { stream_id: 's1' } }));
    for (let i = 0; i < 100 && !model.clients.length; i += 1) await sleep(20);
    await sleep(400);
    const ws = model.clients[0];

    ws.send(JSON.stringify({ type: 'response.created', response: { id: 'r1' } }));
    for (let i = 0; i < 300; i += 1) {
      ws.send(JSON.stringify({
        type: 'response.output_audio.delta', delta: SENTENCE[i], item_id: 'assistant_1' }));
    }
    await sleep(1000);
    ws.send(JSON.stringify({ type: 'input_audio_buffer.speech_started' }));
    await sleep(150);

    /* The model reports the transcript of everything it GENERATED. */
    ws.send(JSON.stringify({
      type: 'response.output_audio_transcript.done',
      response_id: 'r1', item_id: 'assistant_1',
      transcript: 'Good afternoon, you have reached Tony\'s Pizzeria, we are open until '
        + 'eleven tonight and our specials this week are the quattro formaggi and the diavola.',
    }));
    await sleep(250);

    try { call.end(); } catch { /* closed */ }
    if (prev === undefined) delete process.env.OPENAI_REALTIME_URL;
    else process.env.OPENAI_REALTIME_URL = prev;

    const agentLines = turns.filter(t => t.who === 'agent');
    assert.ok(agentLines.length,
      `the agent's words were never written to the record at all: ${JSON.stringify(turns)}`);
    const written = String(agentLines[agentLines.length - 1].text
      || agentLines[agentLines.length - 1].content || '');

    assert.match(written, /quattro formaggi/,
      'the agent\'s words were dropped from the record rather than marked — the owner needs '
      + `to see what it was saying: ${written}`);
    assert.match(written, /cut in/,
      'The record shows the agent saying a whole sentence that the caller cut off a second '
      + 'into. Read back, the agent appears to have said things the caller never heard, and '
      + `the next line answers them. Written: ${written}`);
  } finally {
    await model.close();
  }
});

test('a sentence nobody cut off is written down plainly', async () => {
  const model = await fakeModel();
  const turns = [];
  try {
    const prev = process.env.OPENAI_REALTIME_URL;
    process.env.OPENAI_REALTIME_URL = model.url;
    const carrier = new EventEmitter();
    carrier.sent = []; carrier.readyState = 1;
    carrier.send = d => carrier.sent.push(d);
    carrier.close = () => { carrier.readyState = 3; };
    const call = bridge.bridgeCall({
      twilioWs: carrier, apiKey: 'sk-test', instructions: 'Answer.', voice: 'marin',
      tools: [], carrier: 'telnyx', log: () => {},
      onTurn: (t) => turns.push(t), onEnd: () => {},
    });
    carrier.emit('message', JSON.stringify({ event: 'start', start: { stream_id: 's1' } }));
    for (let i = 0; i < 100 && !model.clients.length; i += 1) await sleep(20);
    await sleep(400);
    const ws = model.clients[0];
    ws.send(JSON.stringify({ type: 'response.created', response: { id: 'r1' } }));
    for (let i = 0; i < 30; i += 1) {
      ws.send(JSON.stringify({
        type: 'response.output_audio.delta', delta: SENTENCE[i], item_id: 'assistant_1' }));
    }
    await sleep(700);
    ws.send(JSON.stringify({
      type: 'response.output_audio_transcript.done',
      response_id: 'r1', item_id: 'assistant_1',
      transcript: 'We are open until eleven tonight.',
    }));
    await sleep(250);
    try { call.end(); } catch { /* closed */ }
    if (prev === undefined) delete process.env.OPENAI_REALTIME_URL;
    else process.env.OPENAI_REALTIME_URL = prev;

    const agentLines = turns.filter(t => t.who === 'agent');
    const written = agentLines.length
      ? String(agentLines[agentLines.length - 1].text
        || agentLines[agentLines.length - 1].content || '') : '';
    assert.ok(!/cut in/.test(written),
      `a sentence the caller heard in full was marked as interrupted: ${written}`);
  } finally {
    await model.close();
  }
});
