/* =====================================================================
   voice-model-handshake.test.js
   ---------------------------------------------------------------------
   "When I call that number it picks up and it hangs up after a few
    seconds of silence. The point is that the call is not being
    answered by the agent."

   THE BUG THIS FILE EXISTS TO CATCH

   The call connecting was never evidence that the AI connected. There
   are three hops, not one:

       caller -> carrier        the phone rings and is answered
       carrier -> us            the carrier opens the audio socket
       us -> OpenAI             the bridge reaches the voice model

   Hops one and two were working, which is exactly why the call picked
   up. Hop three was refused at the WebSocket handshake, before any
   audio moved, because we sent

       OpenAI-Beta: realtime=v1

   OpenAI's documentation now says plainly: "Remove the OpenAI-Beta:
   realtime=v1 header when calling the GA interface." The beta was
   switched off in May 2026, and the GA endpoint refuses that header.
   So the model socket never opened, the bridge ended the call as
   `model_error`, and the caller heard the thing they reported: answer,
   silence, drop.

   WHY THE OLD TESTS ALL PASSED ANYWAY

   Every existing voice test mocked OpenAI with a plain WebSocket
   server, and a plain WebSocket server accepts any headers you send
   it. The mock was more permissive than the real thing, so the suite
   agreed with the bug. That is the same lesson the Fiwano conformance
   file was written for: a mock built from the same assumption as the
   code cannot disagree with it.

   So the server below is written from OpenAI's published contract and
   REFUSES what OpenAI refuses:

     * the beta header            -> 403, as the GA interface does
     * a withdrawn model name     -> 404, as a removed model does
     * a flat input_audio_format  -> an `error` event, as GA does

   Those three refusals are the test. Delete the fix and this file
   fails; it is not describing the code, it is holding it to the
   vendor's spec.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { WebSocketServer } = require('ws');
const { EventEmitter } = require('events');

const bridge = require('../voice/realtime-bridge.js');

/* ---------------------------------------------------------------------
   A stand-in for OpenAI that enforces the GA contract.
------------------------------------------------------------------ */
function fakeOpenAI({ withdrawnModels = [], refuseTranscriber = false } = {}) {
  const seen = { headers: [], models: [], sessions: [] };
  /* The live model-side sockets, so a test can push events at the
     bridge exactly as OpenAI would. */
  const clients = [];
  const server = http.createServer();
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://x');
    const model = url.searchParams.get('model');
    seen.headers.push(req.headers);
    seen.models.push(model);

    /* GA refuses the beta header outright. This is the real failure. */
    if (req.headers['openai-beta']) {
      const body = JSON.stringify({
        error: { message: 'The realtime beta interface has been removed.' },
      });
      socket.write(
        'HTTP/1.1 403 Forbidden\r\nContent-Type: application/json\r\n'
        + `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
      );
      socket.destroy();
      return;
    }

    /* A model that no longer exists is a 404 at the handshake. */
    if (withdrawnModels.includes(model)) {
      const body = JSON.stringify({
        error: { message: `The model \`${model}\` does not exist.` },
      });
      socket.write(
        'HTTP/1.1 404 Not Found\r\nContent-Type: application/json\r\n'
        + `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
      );
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      clients.push(ws);
      ws.on('message', (raw) => {
        let m;
        try { m = JSON.parse(raw.toString()); } catch { return; }
        if (m.type !== 'session.update') return;
        const s = m.session || {};
        seen.sessions.push(s);

        /* GA rejects the beta's flat audio fields by name. */
        for (const flat of ['input_audio_format', 'output_audio_format',
          'input_audio_transcription', 'turn_detection', 'modalities']) {
          if (flat in s) {
            ws.send(JSON.stringify({
              type: 'error',
              error: { message: `Unknown parameter: 'session.${flat}'.` },
            }));
            return;
          }
        }
        if (s.type !== 'realtime') {
          ws.send(JSON.stringify({
            type: 'error',
            error: { message: "Missing required parameter: 'session.type'." },
          }));
          return;
        }
        const fmt = s.audio && s.audio.input && s.audio.input.format;
        if (typeof fmt === 'string') {
          ws.send(JSON.stringify({
            type: 'error',
            error: {
              message: "Invalid type for 'session.audio.input.format': "
                + 'expected an object, but got a string instead.',
            },
          }));
          return;
        }
        /* An account that cannot use the named transcription model.
           The refusal names session.audio.input.transcription, which
           is why it was once mistaken for a shape complaint. */
        if (refuseTranscriber && s.audio && s.audio.input && s.audio.input.transcription) {
          ws.send(JSON.stringify({
            type: 'error',
            error: {
              message: "Invalid value for 'session.audio.input.transcription.model': "
                + 'the model is not available to this account.',
            },
          }));
          return;
        }
        if (fmt && fmt.rate) {
          ws.send(JSON.stringify({
            type: 'error',
            error: { message: "Unknown parameter: 'session.audio.input.format.rate'." },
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
        close: () => new Promise((r) => { wss.close(); server.close(r); }),
      });
    });
  });
}

/* A stand-in for the carrier's audio socket. */
function fakeCarrier() {
  const ws = new EventEmitter();
  ws.sent = [];
  ws.readyState = 1;
  ws.send = (d) => ws.sent.push(d);
  ws.close = () => { ws.readyState = 3; };
  return ws;
}

/* Runs one call against the fake OpenAI and reports how it ended. */
function runCall({ url, carrier = 'telnyx' } = {}) {
  const prevUrl = process.env.OPENAI_REALTIME_URL;
  const prevModel = process.env.MANAGED_AI_REALTIME_MODEL;
  process.env.OPENAI_REALTIME_URL = url;
  delete process.env.MANAGED_AI_REALTIME_MODEL;

  return new Promise((resolve) => {
    const carrierWs = fakeCarrier();
    const logs = [];
    let settled = false;
    let call = null;

    const finish = (end) => {
      if (settled) return;
      settled = true;
      if (prevUrl === undefined) delete process.env.OPENAI_REALTIME_URL;
      else process.env.OPENAI_REALTIME_URL = prevUrl;
      if (prevModel !== undefined) process.env.MANAGED_AI_REALTIME_MODEL = prevModel;
      /* Read the line's state BEFORE hanging up: the hangup below is
         the test's own, and asserting after it would only measure
         that. */
      const carrierLiveAtEnd = carrierWs.readyState === 1;
      /* Hang up, or the open sockets keep the test process alive. A
         bridge that holds the line is correct behaviour, not a leak. */
      try { if (call) call.end(); } catch {}
      resolve({ end, logs, carrierWs, carrierLiveAtEnd });
    };

    call = bridge.bridgeCall({
      twilioWs: carrierWs,
      apiKey: 'sk-test',
      instructions: 'Answer the phone.',
      voice: 'marin',
      tools: [],
      carrier,
      log: (m, level) => logs.push({ m: String(m), level }),
      onEnd: (info) => finish(info),
    });

    carrierWs.emit('message', JSON.stringify({
      event: 'start', start: { stream_id: 'stream-1' },
    }));

    /* No end within a second means the session was accepted and the
       bridge is sitting there holding the call, which is success. */
    setTimeout(() => finish(null), 1000);
  });
}

/* =====================================================================
   1. THE BUG ITSELF
===================================================================== */
test('the voice model handshake sends no OpenAI-Beta header', async () => {
  const openai = await fakeOpenAI();
  try {
    const { end, carrierLiveAtEnd } = await runCall({ url: openai.url });

    assert.ok(openai.seen.headers.length >= 1,
      'the bridge never tried to reach the voice model at all');

    for (const h of openai.seen.headers) {
      assert.ok(!('openai-beta' in h),
        'the bridge still sends OpenAI-Beta, which the GA interface refuses — '
        + 'this is what made a call answer and then sit in silence');
    }

    assert.equal(end, null,
      'the call ended instead of staying open: ' + JSON.stringify(end));
    assert.ok(carrierLiveAtEnd,
      'the bridge dropped the caller\'s line instead of holding it open');
  } finally {
    await openai.close();
  }
});

test('a refused handshake is explained in words, not left as silence', async () => {
  /* Forced by making every candidate model withdrawn, which is the
     one refusal a caller can hit without a misconfigured server. */
  const openai = await fakeOpenAI({
    withdrawnModels: ['gpt-realtime-2.1', 'gpt-realtime', 'gpt-realtime-1.5', 'gpt-realtime-mini'],
  });
  try {
    const { end, logs } = await runCall({ url: openai.url });

    assert.ok(end, 'the call never ended, so no reason was ever recorded');
    assert.match(String(end.reason), /model_rejected|model_unavailable/,
      'the call ended with a reason that does not name the refusal: ' + end.reason);

    const text = logs.map(l => l.m).join('\n');
    assert.match(text, /does not offer the voice model|every model name was refused/,
      'nothing in the log tells the owner why the call died:\n' + text);
  } finally {
    await openai.close();
  }
});

test('a withdrawn model is retried against the next one rather than dropping the call', async () => {
  const openai = await fakeOpenAI({ withdrawnModels: ['gpt-realtime-2.1'] });
  try {
    const { end } = await runCall({ url: openai.url });

    assert.ok(openai.seen.models.length >= 2,
      'only one model was tried, so a withdrawn first choice drops the call: '
      + JSON.stringify(openai.seen.models));
    assert.equal(openai.seen.models[0], 'gpt-realtime-2.1');
    assert.equal(end, null, 'the call ended even though a later model was available');
  } finally {
    await openai.close();
  }
});

/* =====================================================================
   1b. THE PREFLIGHT — THE ANSWER BEFORE A CUSTOMER HAS TO RING
===================================================================== */
test('the preflight confirms the model would answer, without billing a call', async () => {
  const openai = await fakeOpenAI();
  const prevUrl = process.env.OPENAI_REALTIME_URL;
  process.env.OPENAI_REALTIME_URL = openai.url;
  try {
    const r = await bridge.preflightVoiceModel({ apiKey: 'sk-test' });
    assert.equal(r.ok, true, 'the preflight said no when the model would have answered: ' + r.detail);
    assert.match(r.detail, /accepted a voice connection/);

    /* No session was configured and no audio sent, so nothing is
       billable — billing starts with audio. */
    assert.equal(openai.seen.sessions.length, 0,
      'the preflight configured a session, which is more than a check needs to do');
  } finally {
    if (prevUrl === undefined) delete process.env.OPENAI_REALTIME_URL;
    else process.env.OPENAI_REALTIME_URL = prevUrl;
    await openai.close();
  }
});

test('the preflight says plainly when OpenAI refuses the account', async () => {
  const openai = await fakeOpenAI({
    withdrawnModels: ['gpt-realtime-2.1', 'gpt-realtime', 'gpt-realtime-1.5', 'gpt-realtime-mini'],
  });
  const prevUrl = process.env.OPENAI_REALTIME_URL;
  process.env.OPENAI_REALTIME_URL = openai.url;
  try {
    const r = await bridge.preflightVoiceModel({ apiKey: 'sk-test' });
    assert.equal(r.ok, false);
    assert.equal(r.status, 404);
    assert.match(r.detail, /does not offer the voice model/);
  } finally {
    if (prevUrl === undefined) delete process.env.OPENAI_REALTIME_URL;
    else process.env.OPENAI_REALTIME_URL = prevUrl;
    await openai.close();
  }
});

test('the preflight needs no network to say there is no key', async () => {
  const r = await bridge.preflightVoiceModel({ apiKey: '' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no_key');
});

test('a 403 is explained as an unpaid account, not as a code', () => {
  const text = bridge.explainHandshake(403, '{"error":{"message":"insufficient quota"}}', 'gpt-realtime-2.1');
  assert.match(text, /paid credit|payment/i,
    'a 403 on realtime is almost always an account with no payment on it, and the owner '
    + 'needs telling that in words: ' + text);

  /* The specific refusal this whole investigation was about. */
  const beta = bridge.explainHandshake(403,
    '{"error":{"message":"The realtime beta interface has been removed."}}', 'gpt-realtime-2.1');
  assert.match(beta, /beta|updating/i);
});

/* =====================================================================
   2. THE SESSION SHAPE GA ACTUALLY ACCEPTS
===================================================================== */
test('the session is sent in the GA shape and is accepted first time', async () => {
  const openai = await fakeOpenAI();
  try {
    const { logs } = await runCall({ url: openai.url });

    assert.equal(openai.seen.sessions.length, 1,
      'the session was sent more than once, so the first shape was rejected');

    const s = openai.seen.sessions[0];
    assert.equal(s.type, 'realtime', 'session.type is required by GA');
    assert.deepEqual(s.output_modalities, ['audio']);
    assert.deepEqual(s.audio.input.format, { type: 'audio/pcmu' },
      'G.711 mu-law is audio/pcmu in GA, as an object, with no rate field');
    assert.deepEqual(s.audio.output.format, { type: 'audio/pcmu' });
    assert.equal(s.audio.output.voice, 'marin');
    assert.ok(s.audio.input.turn_detection, 'turn detection belongs under audio.input');
    assert.ok(s.audio.input.transcription, 'transcription belongs under audio.input');

    for (const flat of ['input_audio_format', 'output_audio_format', 'modalities', 'voice']) {
      assert.ok(!(flat in s), `session.${flat} is the beta shape and GA refuses it`);
    }

    const text = logs.map(l => l.m).join('\n');
    assert.ok(!/retrying in beta shape/i.test(text),
      'the GA shape was rejected and the beta fallback ran:\n' + text);
  } finally {
    await openai.close();
  }
});

test('the beta session shape is what GA refuses, so the fallback is a real fallback', () => {
  const beta = bridge.sessionUpdateBeta({ instructions: 'x', voice: 'marin', tools: [] });
  assert.equal(beta.session.input_audio_format, 'g711_ulaw',
    'the beta shape must stay the beta shape for the fallback to mean anything');
  const ga = bridge.sessionUpdateGA({ instructions: 'x', voice: 'marin', tools: [] });
  assert.ok(!('input_audio_format' in ga.session));
});

test('a refused transcriber costs the transcript, never the call', async () => {
  const openai = await fakeOpenAI({ refuseTranscriber: true });
  try {
    const { end, logs } = await runCall({ url: openai.url });

    /* The transcriber writes the owner's copy of the conversation. It
       has nothing to do with the audio the caller hears, so losing it
       must not drop a customer mid-sentence. */
    assert.equal(end, null,
      'a refused transcriber ended the call: ' + JSON.stringify(end));

    /* =====================================================================
       THREE ATTEMPTS, EACH CHEAPER THAN THE LAST
       ---------------------------------------------------------------------
       This used to expect exactly two: ask for a transcript, and on any
       refusal give up on one entirely. That was too blunt once the
       transcriber moved to a newer model name — an account that did not
       yet offer it would have lost the written record of every call,
       silently, while the model it had been using all along was still
       available.

       The guarantee this test exists for is unchanged and is asserted
       above: a refused transcriber must never drop the call. What has
       changed is that the owner now gets two chances at a transcript
       before losing it:

         1. the current model, with keyword hints
         2. the previous model, with no hints (keywords can themselves
            be the thing refused)
         3. no transcription at all

       This stand-in refuses every transcriber, so all three are seen.
    ===================================================================== */
    /* =====================================================================
       COUNTED AS A PROPERTY, NOT AS A FIXED NUMBER OF ATTEMPTS
       ---------------------------------------------------------------------
       This expected exactly three sessions, which was right for the
       step-down ladder of the previous release and wrong for this one —
       the ladder now gives the owner one MORE chance at a transcript
       before giving up on it, so a correct improvement failed a test
       that had pinned the step count.

       Pinning the count was the mistake. What this test is actually for
       is the guarantee in its own name: a refused transcriber must cost
       the transcript and never the call. So that is what is asserted,
       plus the two properties that make the retries worth making at
       all — each attempt asks for less, and the last one asked for no
       transcriber.
    ===================================================================== */
    assert.ok(openai.seen.sessions.length >= 2,
      'the session was never re-sent, so the call had no turn detection and the caller would '
      + 'have heard the greeting and then silence');

    assert.ok(openai.seen.sessions[0].audio.input.transcription,
      'the first attempt should still ask for a transcript');

    const last = openai.seen.sessions[openai.seen.sessions.length - 1];
    assert.ok(!last.audio.input.transcription,
      'after every transcriber was refused the session must end up with none at all');

    /* It must have genuinely tried the older transcriber rather than
       jumping straight to giving up — an account that merely lacks the
       newest model should keep its written record. */
    const models = openai.seen.sessions
      .map(x => x.audio.input.transcription && x.audio.input.transcription.model)
      .filter(Boolean);
    assert.ok(new Set(models).size >= 2,
      `only ${JSON.stringify(models)} was tried. An account that cannot use the current `
      + 'transcriber but could use the previous one would silently lose the written record '
      + 'of every call.');

    /* And the keyword hints must be dropped along the way: an invalid
       keyword is itself one of the things the API refuses a session
       for, so carrying them through every retry could be the reason
       every retry fails. */
    assert.ok(openai.seen.sessions.slice(1).every(x => {
      const t = x.audio.input.transcription;
      return !t || !t.keywords;
    }), 'a retry still carried the keyword hints, which may be the very thing being refused');

    /* And every retry must stay in the GA shape, not fall back to beta —
       the bug this test was written for. */
    for (const [i, sess] of openai.seen.sessions.entries()) {
      assert.equal(sess.type, 'realtime',
        `attempt ${i + 1} used the beta shape, which the GA interface refuses outright`);
    }

    const text = logs.map(l => l.m).join('\n');
    assert.match(text, /without a written transcript/i,
      'nothing tells the owner the transcript is missing:\n' + text);
  } finally {
    await openai.close();
  }
});

/* =====================================================================
   3. THE VOICE LIST, AGAINST THE PUBLISHED ONE
===================================================================== */
test('every voice GA documents is accepted, and anything else falls back', () => {
  const documented = ['alloy', 'ash', 'ballad', 'coral', 'echo',
    'sage', 'shimmer', 'verse', 'marin', 'cedar'];

  for (const v of documented) {
    const s = bridge.sessionUpdateGA({ instructions: 'x', voice: v, tools: [] });
    assert.equal(s.session.audio.output.voice, v,
      `${v} is a documented realtime voice but was replaced — the business asked for it and `
      + 'would not get it');
  }

  /* Not realtime voices. Passing one through would fail the session
     and the caller would hear silence, so these must fall back. */
  for (const v of ['fable', 'onyx', 'nova', 'nonsense', '']) {
    const s = bridge.sessionUpdateGA({ instructions: 'x', voice: v, tools: [] });
    assert.ok(documented.includes(s.session.audio.output.voice),
      `"${v}" was passed through to the model and would break the call`);
  }
});

/* =====================================================================
   4. AUDIO STILL REACHES THE CALLER
===================================================================== */
/* GA renamed this event: response.audio.delta became
   response.output_audio.delta. Both spellings must reach the caller,
   because a rename that nobody handles mutes every call while raising
   no error anywhere — the hardest version of this bug to find. */
for (const eventName of ['response.audio.delta', 'response.output_audio.delta']) {
  test(`model audio sent as ${eventName} is played to the caller`, async () => {
    const openai = await fakeOpenAI();
    const prevUrl = process.env.OPENAI_REALTIME_URL;
    process.env.OPENAI_REALTIME_URL = openai.url;
    let call = null;
    try {
      const carrierWs = fakeCarrier();
      call = bridge.bridgeCall({
        twilioWs: carrierWs,
        apiKey: 'sk-test',
        instructions: 'x',
        voice: 'marin',
        tools: [],
        carrier: 'telnyx',
        log: () => {},
        onEnd: () => {},
      });
      carrierWs.emit('message', JSON.stringify({ event: 'start', start: { stream_id: 's' } }));

      /* Wait for the model socket to be open on the server side. */
      for (let i = 0; i < 50 && !openai.clients.length; i++) {
        await new Promise(r => setTimeout(r, 20));
      }
      assert.equal(openai.clients.length, 1, 'the bridge never connected to the model');

      carrierWs.sent.length = 0;
      openai.clients[0].send(JSON.stringify({
        type: eventName, delta: 'QUJD', item_id: 'item_1',
      }));
      for (let i = 0; i < 50 && !carrierWs.sent.length; i++) {
        await new Promise(r => setTimeout(r, 20));
      }

      assert.equal(carrierWs.sent.length, 1,
        `audio arriving as ${eventName} was never played to the caller — the call `
        + 'would be silent with no error raised anywhere');

      const frame = JSON.parse(carrierWs.sent[0]);
      assert.equal(frame.event, 'media');
      assert.equal(frame.media.payload, 'QUJD');
      assert.ok(!('streamSid' in frame),
        'Telnyx declares its frame schema additionalProperties:false, so an extra '
        + 'streamSid makes every frame malformed and silently discarded');
    } finally {
      try { if (call) call.end(); } catch {}
      if (prevUrl === undefined) delete process.env.OPENAI_REALTIME_URL;
      else process.env.OPENAI_REALTIME_URL = prevUrl;
      await openai.close();
    }
  });
}
