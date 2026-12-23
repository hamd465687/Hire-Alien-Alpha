/* =====================================================================
   call-listens-and-records.test.js — the call hears, understands, and
   writes down what was actually said
   ---------------------------------------------------------------------
   THE OWNER'S REPORT: "on the call it does not understand correctly, it
   is not smart according to its role, and the chat history of the call
   conversation it writes on the app orders section is totally
   incorrect. Use quality models — if it raises the cost a bit, let it
   be, but do not compromise on quality. It should listen correctly,
   understand, write chat history correctly, and answer smartly, short
   and to the point."

   Those read as several faults. Most of them are one fault, and it is
   the question of WHERE a caller's speech is cut into turns.

   Everything downstream is decided by that cut. Cut it on silence alone
   and a natural pause inside an address or a phone number ends the turn:

       "I'd like two large pepperoni ... and"      [turn ends]
       "a garlic bread"                            [turn ends]

   The model is then handed half a sentence. It answers the half
   competently — which from the outside is indistinguishable from a
   stupid model — and the owner's CRM card fills with fragments that
   genuinely are not what anybody said.

   WHAT THIS FILE PROVES, ALL OF IT BY DRIVING THE REAL BRIDGE OVER A
   REAL WEBSOCKET AGAINST A SERVER THAT SPEAKS THE API'S EVENTS:

     1. The session asks for semantic turn detection, which judges
        whether the caller has FINISHED A THOUGHT rather than merely
        stopped making noise, at the eagerness that lets them take their
        time.
     2. If the account cannot do that, the call is not dropped and not
        left without turn detection — it downgrades to tuned
        silence-based detection, including the prefix padding whose
        absence was eating the first consonant of every name and digit.
     3. A caller's transcript that arrives late is still filed BEFORE
        the reply it prompted, not after it.
     4. The same holds when the caller's place was never reserved at all.
     5. A spoken turn that reaches us under two event names, or as two
        items of one reply, keeps ONE position — it does not get filed
        at the end of the call.
     6. The transcriber is the full one, not the mini one that mis-hears
        names and digits on 8 kHz phone audio.

   This file deliberately contains no path to the desktop app, so it
   runs on a server-only deployment where the app half is absent.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { WebSocketServer } = require('ws');
const { EventEmitter } = require('events');

const bridge = require('../voice/realtime-bridge.js');

/* ---------------------------------------------------------------------
   A stand-in for OpenAI that speaks the real event names. It is a real
   WebSocket server on a real port: the bridge connects to it with its
   own client, so every assertion below is about what the shipped code
   actually puts on the wire.
--------------------------------------------------------------------- */
function fakeModel({ refuseSemanticVad = false } = {}) {
  const seen = { sessions: [], types: [] };
  const clients = [];
  const server = http.createServer();
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    wss.handleUpgrade(req, socket, head, (ws) => {
      clients.push(ws);
      ws.on('error', () => { /* a torn-down test must not throw here */ });
      ws.on('message', (raw) => {
        let m;
        try { m = JSON.parse(raw.toString()); } catch { return; }
        seen.types.push(m.type);
        if (m.type !== 'session.update') return;

        seen.sessions.push(m.session);
        const td = turnDetectionOf(m.session);

        /* An account without semantic VAD refuses the field by name,
           in the wording the API uses for an unknown parameter. */
        if (refuseSemanticVad && td && td.type === 'semantic_vad') {
          ws.send(JSON.stringify({
            type: 'error',
            error: { message: "Unknown parameter: 'session.audio.input.turn_detection.semantic_vad'." },
          }));
          return;
        }
        ws.send(JSON.stringify({ type: 'session.updated' }));
      });
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        seen,
        clients,
        url: `ws://127.0.0.1:${server.address().port}/v1/realtime`,
        close: () => new Promise((r) => {
          for (const c of clients) { try { c.terminate(); } catch { /* already gone */ } }
          wss.close(() => server.close(r));
        }),
      });
    });
  });
}

/* The GA shape nests this under session.audio.input; the older shape
   puts it at the top. Read both, so a test cannot pass merely because
   the shape changed. */
function turnDetectionOf(session) {
  if (!session) return null;
  return (session.audio && session.audio.input && session.audio.input.turn_detection)
    || session.turn_detection
    || null;
}

function fakeCarrier() {
  const ws = new EventEmitter();
  ws.sent = [];
  ws.readyState = 1;
  ws.send = (d) => ws.sent.push(d);
  ws.close = () => { ws.readyState = 3; };
  return ws;
}

async function startCall(model, { onTurn } = {}) {
  const prev = process.env.OPENAI_REALTIME_URL;
  process.env.OPENAI_REALTIME_URL = model.url;

  const carrier = fakeCarrier();
  const logs = [];
  const call = bridge.bridgeCall({
    twilioWs: carrier,
    apiKey: 'sk-test',
    instructions: 'Answer the phone for this business.',
    voice: 'marin',
    tools: [],
    carrier: 'telnyx',
    onTurn,
    log: (m, level) => logs.push({ m: String(m), level }),
    onEnd: () => {},
  });

  carrier.emit('message', JSON.stringify({ event: 'start', start: { stream_id: 's1' } }));
  for (let i = 0; i < 100 && !model.clients.length; i++) {
    await new Promise(r => setTimeout(r, 20));
  }
  assert.equal(model.clients.length, 1, 'the bridge never reached the model');

  return {
    carrier,
    logs,
    call,
    socket: model.clients[0],
    restore: () => {
      try { call.end(); } catch { /* already closed */ }
      if (prev === undefined) delete process.env.OPENAI_REALTIME_URL;
      else process.env.OPENAI_REALTIME_URL = prev;
    },
  };
}

const settle = (ms = 150) => new Promise(r => setTimeout(r, ms));

/* =====================================================================
   TEARDOWN THAT HAPPENS EVEN WHEN AN ASSERTION FAILS
   ---------------------------------------------------------------------
   Written the obvious way first — assertions, then close the sockets —
   this file hung the whole test run the moment a test failed. An
   assertion throws, the closing lines never execute, and a real
   WebSocket server plus a real client socket are left listening, so
   node has no reason to exit. Four stranded processes, the run never
   finishing, and the cause looking like the code under test rather than
   the harness. It was found by mutation-testing this very file: the
   first deliberate break hung instead of failing.

   A failing test must fail fast and loudly. So every test body runs
   inside this, and the sockets close in a finally.
===================================================================== */
async function withCall({ model: modelOptions, onTurn } = {}, body) {
  const model = await fakeModel(modelOptions || {});
  let session = null;
  try {
    const turns = [];
    session = await startCall(model, { onTurn: onTurn === false ? undefined : (t) => turns.push(t) });
    await settle();
    await body({ model, session, socket: session.socket, turns, logs: session.logs });
  } finally {
    if (session) session.restore();
    await model.close();
  }
}

/* Sends a list of API events down the model socket, in order. */
function emit(socket, events) {
  for (const e of events) socket.send(JSON.stringify(e));
}

/* =====================================================================
   1. THE CALLER IS ALLOWED TO FINISH A SENTENCE
===================================================================== */
/* =====================================================================
   WHAT THIS TEST USED TO PIN, AND WHY IT CHANGED
   ---------------------------------------------------------------------
   It required `eagerness: 'low'`, with this reasoning: low is the
   value that waits for speech which trails off, and a caller giving an
   address or a card number must not be cut off. The CONCERN is right
   and is kept. The constant was the wrong way to honour it.

   The owner then asked for the opposite thing — "minimal to zero
   noticeable pauses ... ideally 300-700 ms" — and the measurement
   added this round settles which mechanism protects what. Driving a
   whole call and varying only how long turn detection waits:

       waits 200ms  ->  the caller hears a reply 263ms after they stop
       waits 500ms  ->                           566ms
       waits 800ms  ->                           869ms

   Our own handling is under a millisecond, so the wait IS the pause.
   And `eagerness` is not what keeps a caller from being cut off:
   SEMANTIC detection is. It scores whether the words sound finished,
   so a complete sentence is answered at once at any eagerness and only
   trailing-off speech waits at all. `eagerness` caps that wait.

   So the requirement, stated properly: semantic detection must be in
   force, the cap must not be at its slowest setting, and a business
   whose callers really do hesitate must be able to put it back without
   a release. Those are asserted below, and the remaining risk — being
   handed half a sentence — is answered in the instructions, which now
   tell the model to ask the caller to carry on rather than guess the
   rest of a number.
===================================================================== */
test('the call asks for semantic turn detection, and does not wait longer than it has to', async () => {
  await withCall({}, async ({ model }) => {
    const td = turnDetectionOf(model.seen.sessions[0]);
    assert.ok(td, 'the session asked for no turn detection at all — the model would never reply');

    assert.equal(td.type, 'semantic_vad',
      'Turn detection fell back to plain silence detection. That is the fault the owner '
      + 'reported: a pause inside an address or a phone number ends the turn, so the model '
      + 'is handed half a sentence and the CRM records a fragment. This — not the eagerness '
      + 'setting — is what protects a caller reading out a card number.');

    assert.notEqual(td.eagerness, 'low',
      'Eagerness is back at the longest wait OpenAI offers. Measured, that wait is the pause '
      + 'the caller hears almost one for one: 800ms of waiting is 869ms of silence, against '
      + 'an asked-for 300-700ms.');
    assert.ok(['auto', 'medium', 'high'].includes(td.eagerness),
      `unexpected eagerness "${td.eagerness}"`);

    /* Both stated rather than left to an undocumented default: if
       create_response were ever false the model would hear every word
       and never speak, which is invisible from outside the call. */
    assert.equal(td.create_response, true);
    assert.equal(td.interrupt_response, true);
  });
});

test('AND HALF A SENTENCE IS ANSWERED WITH "GO ON", NOT WITH A GUESS', () => {
  /* The other half of shortening the wait. Turn detection can still
     hand over a fragment, and the cost of guessing the rest of a
     delivery address is far more than the 300ms that was gained. */
  const fs = require('fs');
  const path = require('path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'voice', 'tools.js'), 'utf8');

  assert.match(src, /STOPS IN THE MIDDLE, DO NOT GUESS THE REST/,
    'Nothing tells the agent what to do when it is handed half of what the caller said. It '
    + 'will answer the fragment — reading back half a phone number as though it were the '
    + 'whole one — which is the exact cost of having shortened the turn-detection wait.');
  assert.match(src, /go on|carry on/i,
    'the agent is told not to guess but not what to say instead, which leaves it silent');
});

/* =====================================================================
   2. AN ACCOUNT WITHOUT SEMANTIC VAD KEEPS ITS CALL
   ---------------------------------------------------------------------
   Turn detection is not optional the way the transcriber is. A session
   with none means the model never decides the caller has finished, so
   it never replies — the silent call this codebase has already been
   through three times.
===================================================================== */
test('semantic turn detection being refused downgrades the call instead of dropping it', async () => {
  await withCall({ model: { refuseSemanticVad: true } }, async ({ model, logs }) => {
    await settle(400);

    assert.ok(model.seen.sessions.length >= 2,
      'The refusal was not answered with another session, so the call had no turn detection '
      + 'and the caller would have heard silence.');

    const retry = turnDetectionOf(model.seen.sessions[model.seen.sessions.length - 1]);
    assert.equal(retry.type, 'server_vad', 'it should fall back to silence detection');

    /* THE PADDING IS A FAULT IN ITS OWN RIGHT, not a nicety.
       Without it the audio handed to the transcriber begins at the
       moment speech was DETECTED, so the first consonant is already
       gone: "Burgess" arrives as "urgess", "fifty" as "ifty". On names,
       street names and digits the first sound is the one context cannot
       recover. */
    assert.equal(retry.prefix_padding_ms, 300,
      'Without prefix padding the first sound of every name and number is clipped.');

    assert.ok(retry.threshold >= 0.6,
      'A phone line carries line noise and room noise; 0.5 treats both as speech.');
    assert.ok(retry.silence_duration_ms >= 800,
      'Silence detection cannot tell a pause from an ending, so it has to wait longer. '
      + '600ms sits inside the natural pause people leave mid-address.');

    /* And the engineer is told, because a quietly downgraded call is
       how a quality regression survives a release. */
    assert.ok(logs.some(l => /semantic turn detection/i.test(l.m)),
      'the downgrade was not logged anywhere');
  });
});

/* =====================================================================
   3. THE QUESTION IS FILED ABOVE ITS OWN ANSWER
   ---------------------------------------------------------------------
   The caller's words are transcribed by a separate model and arrive
   hundreds of milliseconds late — routinely after the agent has already
   replied. This is the real sequence of events on a fast exchange, and
   the record has to come out in spoken order regardless.
===================================================================== */
test('a caller transcript that arrives after the reply is still recorded before it', async () => {
  await withCall({}, async ({ socket, turns }) => {
    emit(socket, [
      // The caller speaks and stops. Their place is taken now.
      { type: 'input_audio_buffer.committed', item_id: 'item_caller_1' },
      // The agent starts replying before the transcript is ready.
      { type: 'response.created', response: { id: 'resp_1' } },
      // The agent's words are known as it finishes.
      {
        type: 'response.output_audio_transcript.done',
        response_id: 'resp_1',
        transcript: 'Sure, two large pepperoni and a garlic bread. Anything else?',
      },
      // Only NOW does the caller's transcript land.
      {
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'item_caller_1',
        transcript: "I'd like two large pepperoni and a garlic bread.",
      },
    ]);
    await settle();

    assert.equal(turns.length, 2, 'both lines should be recorded');

    const spoken = [...turns].sort((a, b) => a.seq - b.seq);
    assert.equal(spoken[0].who, 'customer',
      'The caller asked first, so the caller must be first in the record. Filed the other '
      + 'way round, the agent looks as though it answered something nobody asked.');
    assert.equal(spoken[1].who, 'agent');
    assert.ok(spoken[0].seq < spoken[1].seq);
  });
});

/* =====================================================================
   4. AND WHEN THE CALLER'S PLACE WAS NEVER RESERVED AT ALL
   ---------------------------------------------------------------------
   The reservation can be missing: a dropped frame on the control
   socket, or an API that stops sending `input_audio_buffer.committed`.
   The old fallback gave the turn the NEXT sequence number, which on a
   phone call is the one answer that is always wrong — the caller's
   words are late by definition, so "next" means after the reply they
   prompted. The question was filed below its own answer.

   A caller line with no reservation now goes immediately before the
   agent's most recent turn, because that is what actually happened.
===================================================================== */
test('a caller line whose place was never reserved is still filed before the reply', async () => {
  await withCall({}, async ({ socket, turns }) => {
    /* Deliberately NO input_audio_buffer.committed and no
       conversation.item.created for this caller turn. */
    emit(socket, [
      { type: 'response.created', response: { id: 'rX' } },
      {
        type: 'response.output_audio_transcript.done', response_id: 'rX',
        transcript: 'Of course, what name is it under?',
      },
      {
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'orphan_1', transcript: 'I need to change my booking.',
      },
    ]);
    await settle();

    const customer = turns.find(t => t.who === 'customer');
    const agent = turns.find(t => t.who === 'agent');
    assert.ok(customer && agent, 'both lines should be recorded');
    assert.ok(customer.seq < agent.seq,
      'A caller line with no reservation was filed after the agent\'s reply. The caller\'s '
      + 'transcript is late by definition, so appending it puts the question below its own '
      + 'answer — which is exactly what the owner read back as "not what I spoke".');
  });
});

/* =====================================================================
   5. ONE SPOKEN TURN KEEPS ONE PLACE
   ---------------------------------------------------------------------
   The slot used to be DELETED when the first event for a turn arrived.
   A reply carrying two audio items, or a turn reaching us under both
   the old and the new event name with any difference in the text, then
   found no slot and was given a brand new sequence at the END of the
   call so far — after the agent's reply to it, and after everything
   else that had happened since.
===================================================================== */
test('a reply delivered as two items keeps one position instead of being filed at the end', async () => {
  await withCall({}, async ({ socket, turns }) => {
    emit(socket, [
      { type: 'input_audio_buffer.committed', item_id: 'c1' },
      { type: 'response.created', response: { id: 'r1' } },
      // Two separate pieces of the SAME reply.
      {
        type: 'response.output_audio_transcript.done', response_id: 'r1',
        transcript: 'Let me check that for you.',
      },
      {
        type: 'response.output_audio_transcript.done', response_id: 'r1',
        transcript: 'Yes, we deliver to that ZIP code.',
      },
      // Then the caller's own words, late as always.
      {
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'c1', transcript: 'Do you deliver to 94110?',
      },
    ]);
    await settle();

    const agentTurns = turns.filter(t => t.who === 'agent');
    assert.equal(agentTurns.length, 2, 'both halves of the reply should be recorded');
    assert.equal(agentTurns[0].seq, agentTurns[1].seq,
      'Two pieces of one reply must share the reply\'s position. Given separate numbers, the '
      + 'second is filed at the end of the call — below the caller\'s next question.');

    const customer = turns.find(t => t.who === 'customer');
    assert.ok(customer.seq < agentTurns[0].seq, 'the caller still comes first');
  });
});

/* =====================================================================
   6. AND THE SAME LINE IS NEVER WRITTEN TWICE
===================================================================== */
test('a line arriving under both the old and the new event name is recorded once', async () => {
  await withCall({}, async ({ socket, turns }) => {
    emit(socket, [
      { type: 'response.created', response: { id: 'r9' } },
      { type: 'response.audio_transcript.done', response_id: 'r9', transcript: 'We close at nine.' },
      { type: 'response.output_audio_transcript.done', response_id: 'r9', transcript: 'We close at nine.' },
    ]);
    await settle();

    assert.equal(turns.filter(t => t.text === 'We close at nine.').length, 1,
      'the same sentence was recorded twice');
  });
});

/* =====================================================================
   7. THE TRANSCRIBER IS THE ONE THAT CAN HEAR A PHONE LINE
   ---------------------------------------------------------------------
   The transcript IS the product for an owner reading their CRM, and
   8 kHz single-byte phone audio is the hardest input there is. The mini
   transcriber is the one that mis-hears names, street names and digits
   — on a callback number that is the difference between a record the
   business can act on and one it cannot.
===================================================================== */
test('calls are transcribed with the full model, not the mini one', async () => {
  await withCall({}, async ({ model }) => {
    const s = model.seen.sessions[0];
    const t = (s.audio && s.audio.input && s.audio.input.transcription) || s.input_audio_transcription;
    assert.ok(t, 'no transcriber was configured, so no call would reach the CRM in writing');
    assert.ok(!/mini/.test(t.model),
      `The cheap transcriber (${t.model}) mis-hears names and digits on phone audio.`);
    assert.equal(t.language, 'en',
      'naming the language stops it guessing on a short or noisy first word');
  });
});

/* =====================================================================
   8. THE TRANSCRIBER IS TOLD WHAT TO EXPECT
   ---------------------------------------------------------------------
   THE OWNER'S REPORT: "the agent must accurately understand spoken
   words without misinterpreting them — when a caller says 'small' it
   sometimes interprets it as 'medium'" — and separately, "the call
   transcripts recorded in the CRM are frequently inaccurate."

   Those are two faults with two causes, and it is worth being exact
   about which this covers. The model hears the caller's audio directly
   and answers from it; nothing here changes that. What this covers is
   the SECOND model, the transcriber, whose output is the written record
   the owner reads in their CRM when deciding what to do about a call.

   On a phone line the words that get mangled are the ones a general
   model has no reason to expect: a business's own name, a street
   suffix, the sizes on its menu. The current transcription models
   accept a list of literal terms to expect, and this is the first
   release that sends one.
===================================================================== */
test('the call tells the transcriber the business\'s own words to expect', async () => {
  const model = await fakeModel();
  let session = null;
  try {
    const prev = process.env.OPENAI_REALTIME_URL;
    process.env.OPENAI_REALTIME_URL = model.url;
    const carrier = fakeCarrier();
    const hearing = require('../voice/hearing');
    const agent = { company: 'Joe\'s Pizza', name: 'Maria', role: 'orders' };
    const call = bridge.bridgeCall({
      twilioWs: carrier,
      apiKey: 'sk-test',
      instructions: 'Answer the phone.',
      voice: 'marin',
      tools: [],
      hearing: {
        keywords: hearing.keywordsFor({ agent }),
        prompt: hearing.transcriptionPromptFor({ agent }),
      },
      carrier: 'telnyx',
      log: () => {},
      onEnd: () => {},
    });
    session = {
      restore: () => {
        try { call.end(); } catch { /* already closed */ }
        if (prev === undefined) delete process.env.OPENAI_REALTIME_URL;
        else process.env.OPENAI_REALTIME_URL = prev;
      },
    };
    carrier.emit('message', JSON.stringify({ event: 'start', start: { stream_id: 's1' } }));
    for (let i = 0; i < 100 && !model.clients.length; i++) await new Promise(r => setTimeout(r, 20));
    await settle();

    const s = model.seen.sessions[0];
    const t = (s.audio && s.audio.input && s.audio.input.transcription) || s.input_audio_transcription;
    assert.ok(t, 'no transcriber was configured at all');

    assert.ok(Array.isArray(t.keywords) && t.keywords.length,
      'The transcriber was given no keyword hints, so it has no idea this call is to a pizza '
      + 'shop and every term peculiar to the business is a guess.');
    assert.ok(t.keywords.includes('Joe\'s Pizza'),
      'the business\'s own name is the single term most certain to be said and least likely to '
      + 'be expected — it must be in the hints');
    assert.ok(t.keywords.includes('small') && t.keywords.includes('large'),
      'the size words are the reported mis-hearing and must be named');
    assert.ok(t.prompt && /telephone call/i.test(t.prompt),
      'the transcriber should be told what kind of audio this is');

    /* AND IT MUST BE IMPOSSIBLE FOR THIS TO TAKE A CALL DOWN.
       The API rejects a session outright for invalid keyword input, and
       a rejected session update is a caller listening to silence. So
       the rule is not "we sanitise" but "nothing unsanitised can be in
       here", checked on the wire. */
    for (const k of t.keywords) {
      assert.strictEqual(typeof k, 'string');
      assert.ok(!/[<>\r\n]/.test(k), `keyword ${JSON.stringify(k)} carries a character the API `
        + 'rejects, and an invalid keyword rejects the whole session — every call to this '
        + 'business would be silent');
      assert.ok(k.length > 0 && k.length <= 60, `keyword ${JSON.stringify(k)} is the wrong length`);
    }
  } finally {
    if (session) session.restore();
    await model.close();
  }
});

/* =====================================================================
   9. AND A BUSINESS CANNOT BREAK ITS OWN CALLS BY ITS NAME
   ---------------------------------------------------------------------
   The keyword list is built partly from text the business supplies.
   Invalid keyword input rejects the whole session update, and a session
   with no turn detection never replies — so a stray character in a
   company name would turn into silent calls for that business only,
   which is close to undiagnosable from the outside.
===================================================================== */
test('a hostile or malformed business name cannot reach the keyword list', () => {
  const hearing = require('../voice/hearing');
  const keywords = hearing.keywordsFor({
    agent: { company: 'Bad<script>\nName\r', name: 'A\tB', role: 'orders' },
    extra: ['fine term', '', '   ', null, 42, 'x'.repeat(200), 'has <angles>', '!!!'],
  });

  for (const k of keywords) {
    assert.strictEqual(typeof k, 'string');
    assert.ok(!/[<>\r\n]/.test(k), `${JSON.stringify(k)} would be rejected by the API`);
    assert.ok(k.trim() === k && k.length > 0 && k.length <= hearing.MAX_TERM_LENGTH);
    assert.ok(/[\p{L}\p{N}]/u.test(k), `${JSON.stringify(k)} is a hint about nothing`);
  }
  assert.ok(keywords.includes('fine term'), 'a usable term should survive');
  assert.ok(keywords.length <= hearing.MAX_KEYWORDS, 'the list must stay bounded');
});

/* =====================================================================
   10. THE AUDIO IS CLEANED BEFORE ANYTHING TRIES TO UNDERSTAND IT
   ---------------------------------------------------------------------
   This is the one accuracy setting that helps the MODEL hear rather
   than only the transcriber.

   near_field and not far_field, on purpose: far-field processing is
   built for a microphone across a room, and applied to a phone held
   against someone's face it over-suppresses — and what goes first is
   the quiet leading consonant of a name or a digit, which is exactly
   what the rest of this release is protecting.
===================================================================== */
test('the caller\'s audio is noise-reduced for a handset, not for a conference room', async () => {
  await withCall({}, async ({ model }) => {
    const s = model.seen.sessions[0];
    const nr = s.audio && s.audio.input && s.audio.input.noise_reduction;
    assert.ok(nr, 'the caller\'s audio is sent through with no noise reduction at all');
    assert.strictEqual(nr.type, 'near_field',
      'far_field suppression on a handset call strips the quiet leading consonants that names '
      + 'and digits depend on');
  });
});
