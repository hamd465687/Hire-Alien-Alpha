/* =====================================================================
   call-survives-a-refused-session.test.js
   ---------------------------------------------------------------------
   THE OWNER'S REPORT: "on the call it greets, when I speak no reply
   comes back nor does it listen."

   THAT IS THE SIGNATURE OF A REFUSED session.update, and it is a
   regression I introduced.

   The greeting is asked for on a timer so a slow handshake is not dead
   air, so it plays. The session carrying TURN DETECTION is the one that
   was refused — so the model never decides the caller has finished
   speaking, and never answers. A polite hello, then nothing.

   The old error handler decided WHICH field to drop by pattern-matching
   the error text. That only works while every possible refusal has been
   anticipated, and the last two releases added four new fields to the
   session: semantic turn detection, a newer transcriber, keyword hints,
   and noise reduction.

   `noise_reduction` had no matcher. Its refusal says "Unknown
   parameter", which the GA-shape test matched, so the answer was to
   re-send in the OLD BETA SHAPE — which the GA API refuses outright.
   Greeting, then silence.

   SO THE FIX IS TO STOP GUESSING. Any refusal steps down to a simpler
   session. This file refuses each new field in turn, and one field that
   does not exist at all, and requires that the call ends up with
   working turn detection every time.

   No path to the desktop app, so it runs on a server-only deployment.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { WebSocketServer } = require('ws');
const { EventEmitter } = require('events');

const bridge = require('../voice/realtime-bridge.js');

/* A stand-in that refuses any session mentioning `refuse`, the way the
   API refuses a field it does not know. */
function fakeModel({ refuse = null, refuseShape = false, refuseFirst = 0 } = {}) {
  const seen = { sessions: [] };
  const clients = [];
  const server = http.createServer();
  const wss = new WebSocketServer({ noServer: true });

  const mentions = (session, field) => JSON.stringify(session).includes(`"${field}"`);

  server.on('upgrade', (req, socket, head) => {
    wss.handleUpgrade(req, socket, head, (ws) => {
      clients.push(ws);
      ws.on('error', () => {});
      ws.on('message', (raw) => {
        let m;
        try { m = JSON.parse(raw.toString()); } catch { return; }
        if (m.type !== 'session.update') return;
        seen.sessions.push(m.session);

        /* Refuses the first N sessions with a reason that names nothing
           in them — "a refusal nobody anticipated". A matcher cannot be
           written for this, which is the point: the only safe response
           is to simplify and try again. */
        if (refuseFirst > 0 && seen.sessions.length <= refuseFirst) {
          return ws.send(JSON.stringify({
            type: 'error',
            error: { message: "Unknown parameter: 'session.some_future_field'." },
          }));
        }

        if (refuseShape && m.session.type === 'realtime') {
          return ws.send(JSON.stringify({
            type: 'error',
            error: { message: "Unknown parameter: 'session.output_modalities'." },
          }));
        }
        if (refuse && mentions(m.session, refuse)) {
          return ws.send(JSON.stringify({
            type: 'error',
            error: { message: `Unknown parameter: 'session.audio.input.${refuse}'.` },
          }));
        }
        ws.send(JSON.stringify({ type: 'session.updated' }));
      });
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      seen, clients,
      url: `ws://127.0.0.1:${server.address().port}/v1/realtime`,
      close: () => new Promise((r) => {
        for (const c of clients) { try { c.terminate(); } catch { /* gone */ } }
        wss.close(() => server.close(r));
      }),
    }));
  });
}

function fakeCarrier() {
  const ws = new EventEmitter();
  ws.sent = []; ws.readyState = 1;
  ws.send = (d) => ws.sent.push(d);
  ws.close = () => { ws.readyState = 3; };
  return ws;
}

const settle = (ms = 500) => new Promise(r => setTimeout(r, ms));

async function runCall(model) {
  const prev = process.env.OPENAI_REALTIME_URL;
  process.env.OPENAI_REALTIME_URL = model.url;
  const carrier = fakeCarrier();
  const logs = [];
  let ended = null;

  const call = bridge.bridgeCall({
    twilioWs: carrier,
    apiKey: 'sk-test',
    instructions: 'Answer the phone.',
    voice: 'marin',
    tools: [],
    hearing: { keywords: ['Joe\'s Pizza', 'small', 'large'], prompt: 'A telephone call.' },
    carrier: 'telnyx',
    log: (m, level) => logs.push({ m: String(m), level }),
    onEnd: (u) => { ended = u || {}; },
  });

  carrier.emit('message', JSON.stringify({ event: 'start', start: { stream_id: 's1' } }));
  for (let i = 0; i < 100 && !model.clients.length; i++) await settle(20);
  await settle(700);

  return {
    logs, ended,
    restore: () => {
      try { call.end(); } catch { /* already closed */ }
      if (prev === undefined) delete process.env.OPENAI_REALTIME_URL;
      else process.env.OPENAI_REALTIME_URL = prev;
    },
  };
}

/* The one property that matters: whatever was refused, the call must
   end up with a session the API accepted, and that session must have
   turn detection in it. */
function turnDetectionOf(session) {
  if (!session) return null;
  return (session.audio && session.audio.input && session.audio.input.turn_detection)
    || session.turn_detection || null;
}

async function expectSurvives(refuse) {
  const model = await fakeModel({ refuse });
  let run = null;
  try {
    run = await runCall(model);

    assert.ok(model.seen.sessions.length >= 2,
      `"${refuse}" was refused and nothing simpler was tried, so the call has no turn `
      + 'detection — the caller hears the greeting and then silence.');

    const accepted = model.seen.sessions[model.seen.sessions.length - 1];
    assert.ok(!JSON.stringify(accepted).includes(`"${refuse}"`),
      `the final session still asks for "${refuse}", which this account refuses`);

    const td = turnDetectionOf(accepted);
    assert.ok(td && td.type,
      `the call settled on a session with NO turn detection after "${refuse}" was refused. `
      + 'That is exactly the reported fault: the model never decides the caller has finished '
      + 'speaking, so it greets and then never replies.');
    assert.ok(td.create_response !== false,
      'turn detection is present but the model is not allowed to answer by itself');

    return { model, run };
  } finally {
    if (run) run.restore();
    await model.close();
  }
}

/* ---------------------------------------------------------------------
   EVERY FIELD THE LAST TWO RELEASES ADDED
--------------------------------------------------------------------- */
test('the call survives noise_reduction being refused — the actual regression', async () => {
  /* This is the field I added with no fallback. Its refusal says
     "Unknown parameter", which the old code read as a SHAPE complaint
     and answered by sending the beta shape, which GA refuses outright. */
  await expectSurvives('noise_reduction');
});

test('the call survives the keyword hints being refused', async () => {
  await expectSurvives('keywords');
});

test('the call survives the transcriber being refused', async () => {
  await expectSurvives('transcription');
});

test('the call survives semantic turn detection being refused', async () => {
  const { model } = await expectSurvives('semantic_vad');
  const accepted = model.seen.sessions[model.seen.sessions.length - 1];
  assert.strictEqual(turnDetectionOf(accepted).type, 'server_vad',
    'it must fall back to silence-based detection, not to nothing');
});

test('the call survives a refusal nobody anticipated', async () => {
  /* The whole point. A refusal no matcher was ever written for must not
     be able to produce a silent call — that is how this bug happened,
     and writing one more matcher would only postpone the next one.

     The stand-in refuses the first two sessions with a reason that
     names nothing recognisable, so there is nothing to pattern-match
     and the only possible correct response is to simplify and retry. */
  const model = await fakeModel({ refuseFirst: 2 });
  let run = null;
  try {
    run = await runCall(model);

    assert.ok(model.seen.sessions.length >= 3,
      `only ${model.seen.sessions.length} session(s) were sent. An unrecognised refusal left `
      + 'the call with no turn detection: the caller hears the greeting and then silence.');

    const td = turnDetectionOf(model.seen.sessions[model.seen.sessions.length - 1]);
    assert.ok(td && td.type,
      'the call settled on a session with no turn detection, which is the reported fault');

    assert.ok(run.logs.some(l => /refused/i.test(l.m)),
      'nothing was logged, so an engineer has no way to find out which field the account '
      + 'cannot use');
  } finally {
    if (run) run.restore();
    await model.close();
  }
});

/* ---------------------------------------------------------------------
   AND THE LADDER ITSELF
--------------------------------------------------------------------- */
test('every rung of the fallback carries turn detection', () => {
  const o = {
    instructions: 'x', voice: 'marin', tools: [{ type: 'function', name: 't' }],
    hearing: { keywords: ['a'], prompt: 'p' },
  };
  for (let r = 0; r < bridge.SESSION_RUNGS; r++) {
    const td = turnDetectionOf(bridge.sessionForRung(r, o).session);
    assert.ok(td && td.type,
      `rung ${r} has no turn detection. A session without it is the fault this ladder exists `
      + 'to prevent: the model never decides the caller has finished and never replies.');
  }

  /* AND IT REALLY DOES ASK FOR LESS, or the retries are pointless.
     ----------------------------------------------------------------
     Measured by counting the OPTIONAL FEATURES asked for, not by the
     length of the JSON. Length was the first thing I tried and it is a
     bad proxy: rung 2 swaps semantic turn detection for the
     silence-based kind, which has MORE fields in it, so a shorter-each-
     time rule failed on a ladder that was behaving correctly. What
     matters is that each rung asks for a subset of what the one above
     it asked for. */
  const featuresOf = (r) => {
    const sess = bridge.sessionForRung(r, o).session;
    const i = sess.audio.input;
    return [
      i.noise_reduction ? 'noise_reduction' : null,
      i.transcription ? 'transcription' : null,
      i.transcription && i.transcription.keywords ? 'keywords' : null,
      i.turn_detection && i.turn_detection.type === 'semantic_vad' ? 'semantic_vad' : null,
      sess.tools && sess.tools.length ? 'tools' : null,
    ].filter(Boolean);
  };

  for (let r = 1; r < bridge.SESSION_RUNGS; r++) {
    const above = featuresOf(r - 1);
    const here = featuresOf(r);
    assert.ok(here.length < above.length || here.length === 0,
      `rung ${r} asks for as much as rung ${r - 1} (${here.join(', ') || 'nothing'}), so `
      + 'stepping down achieves nothing and the retry is a wasted round trip on a live call');
    for (const f of here) {
      assert.ok(above.includes(f),
        `rung ${r} asks for "${f}", which rung ${r - 1} did not — a fallback must only ever `
        + 'ask for less, never for something new');
    }
  }

  /* And the bottom rung must be bare. */
  assert.deepStrictEqual(featuresOf(bridge.SESSION_RUNGS - 1), [],
    'the last rung still asks for optional extras, so there is no final attempt that an '
    + 'account cannot refuse');
});

test('a rate limit is not treated as a session problem', () => {
  /* Dropping the transcript because the account is rate-limited would
     lose the owner's record for nothing — a simpler session does not
     help with a quota. */
  assert.strictEqual(bridge.isSessionRejection('Rate limit reached for realtime'), false);
  assert.strictEqual(bridge.isSessionRejection('insufficient_quota'), false);
  /* Nor is the cancel race, which is normal and already handled. */
  assert.strictEqual(bridge.isSessionRejection('Cancellation failed: no active response found'), false);

  /* But anything that looks like the session being refused is. */
  for (const m of [
    "Unknown parameter: 'session.audio.input.noise_reduction'.",
    "Invalid value for 'session.audio.input.transcription.model'",
    'Unsupported parameter: session.audio.input.turn_detection.eagerness',
    'expected an object',
  ]) {
    assert.strictEqual(bridge.isSessionRejection(m), true, `"${m}" should step the session down`);
  }
});
