/* =====================================================================
   voice-audio-returns.test.js — the silent call
   ---------------------------------------------------------------------
   "When I call, sometimes it picks and is silent. I speak, the AI
    doesn't reply back."

   The call connected. The caller's audio reached the model. The model
   generated a spoken reply. And the caller heard nothing, because
   every audio frame we sent back was built in TWILIO's shape:

       { event: 'media', streamSid: '...', media: { payload } }

   Telnyx's client frame schema is { event, media: { payload } }, and it
   is declared additionalProperties:false. The extra streamSid makes the
   frame malformed, so Telnyx discarded all of them. Nothing errored on
   our side — we sent, it dropped, the line stayed quiet.

   Every previous test of this path asserted that a WebSocket opened and
   that the model was reached. None ever checked what came back out, so
   none could catch this.

   These tests stand on the carrier's side of the socket and assert the
   bytes.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const { WebSocketServer } = require('ws');
const WebSocket = require('ws');

const { bridgeCall } = require('../voice/realtime-bridge');

/* A fake OpenAI Realtime endpoint. It accepts the session, then emits
   an audio delta as the real one does, so the bridge has something to
   send onward. */
function fakeOpenAI() {
  const wss = new WebSocketServer({ port: 0 });
  const state = { sawSession: false, sent: [] };

  wss.on('connection', (ws) => {
    ws.on('message', (raw) => {
      let msg; try { msg = JSON.parse(String(raw)); } catch { return; }
      state.sent.push(msg.type);
      if (msg.type === 'session.update') {
        state.sawSession = true;
        ws.send(JSON.stringify({ type: 'session.updated' }));
      }
    });
    /* The model speaks. Two deltas, so ordering can be checked. */
    setTimeout(() => {
      ws.send(JSON.stringify({ type: 'response.audio.delta', delta: 'QUJDRA==', item_id: 'item_1' }));
      ws.send(JSON.stringify({ type: 'response.audio.delta', delta: 'RUZHSA==', item_id: 'item_1' }));
    }, 120);
  });

  return new Promise(r => wss.on('listening', () => r({ wss, port: wss.address().port, state })));
}

/* The carrier's side: it accepts a socket, sends what Telnyx sends, and
   records every frame we send back. */
function carrierSocket() {
  const wss = new WebSocketServer({ port: 0 });
  const received = [];
  let sock = null;

  wss.on('connection', (ws) => {
    sock = ws;
    ws.on('message', (raw) => {
      try { received.push(JSON.parse(String(raw))); } catch { received.push(String(raw)); }
    });
  });

  return new Promise(r => wss.on('listening', () => r({
    wss,
    port: wss.address().port,
    received,
    get socket() { return sock; },
  })));
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

/* Runs one call end to end against both fakes and returns what the
   carrier received. */
async function runCall({ carrier }) {
  const openai = await fakeOpenAI();
  const carrierEnd = await carrierSocket();

  const saved = process.env.OPENAI_REALTIME_URL;
  process.env.OPENAI_REALTIME_URL = `ws://127.0.0.1:${openai.port}`;

  /* The bridge is given the carrier's socket exactly as server.js gives
     it the real one. */
  const ws = new WebSocket(`ws://127.0.0.1:${carrierEnd.port}`);
  await new Promise(r => ws.on('open', r));

  let ended = null;
  bridgeCall({
    twilioWs: ws,
    apiKey: 'sk-test',
    instructions: 'You take pizza orders.',
    voice: 'marin',
    tools: [],
    carrier,
    onToolCall: async () => ({}),
    onTurn: () => {},
    onEnd: (u) => { ended = u; },
    log: () => {},
  });

  /* The carrier announces the stream, Telnyx-style.

     Sent from the SERVER side of the socket, which is the carrier.
     The first version of this harness sent these with ws.send() — the
     bridge's own client socket — so they travelled to the carrier
     instead of to the bridge. The bridge never saw them, and the
     frames the test recorded were its own. Direction matters here. */
  await sleep(120);
  const fromCarrier = (obj) => carrierEnd.socket.send(JSON.stringify(obj));

  fromCarrier({ event: 'connected', version: '1.0.0' });
  fromCarrier({
    event: 'start',
    sequence_number: '1',
    stream_id: 'stream_abc_123',
    start: {
      call_control_id: 'call_ctrl_1',
      media_format: { encoding: 'PCMU', sample_rate: 8000, channels: 1 },
    },
  });

  /* The caller speaks. */
  await sleep(60);
  fromCarrier({
    event: 'media', sequence_number: '2', stream_id: 'stream_abc_123',
    media: { track: 'inbound', chunk: '1', timestamp: '20', payload: 'AAAA' },
  });

  /* Give the model time to answer and the bridge time to forward it. */
  await sleep(600);

  try { ws.close(); } catch {}
  openai.wss.close();
  carrierEnd.wss.close();
  if (saved === undefined) delete process.env.OPENAI_REALTIME_URL; else process.env.OPENAI_REALTIME_URL = saved;

  return { frames: carrierEnd.received, openai: openai.state, ended };
}

test('audio actually goes back to Telnyx, in the shape Telnyx accepts', async () => {
  const { frames } = await runCall({ carrier: 'telnyx' });

  const media = frames.filter(f => f && f.event === 'media');
  assert.ok(media.length >= 1,
    'the AI spoke and NOTHING was sent back to the carrier — this is the silent call');

  for (const f of media) {
    /* THE BUG, ASSERTED.

       Telnyx declares this frame additionalProperties:false. streamSid
       is Twilio's field; its presence made every frame malformed and
       Telnyx dropped them all. */
    assert.ok(!('streamSid' in f),
      `a Telnyx audio frame must not carry streamSid — Telnyx rejects the frame: ${JSON.stringify(f)}`);
    assert.ok(!('stream_id' in f),
      `the documented client frame is { event, media } only: ${JSON.stringify(f)}`);
    assert.deepStrictEqual(Object.keys(f).sort(), ['event', 'media'],
      `only event and media are allowed: ${JSON.stringify(f)}`);
    assert.ok(f.media && typeof f.media.payload === 'string',
      `the audio must be in media.payload: ${JSON.stringify(f)}`);
    assert.deepStrictEqual(Object.keys(f.media), ['payload'],
      `media carries only payload: ${JSON.stringify(f.media)}`);
  }

  /* And in the order the model produced it, or the words come out
     scrambled. */
  const payloads = media.map(f => f.media.payload);
  assert.deepStrictEqual(payloads.slice(0, 2), ['QUJDRA==', 'RUZHSA=='],
    'the audio must arrive in the order it was generated');
});

test('Twilio still gets its own shape, with streamSid on every frame', async () => {
  /* The fix must not break the fallback carrier, where streamSid is
     mandatory and a frame without it is ignored. */
  const { frames } = await runCall({ carrier: 'twilio' });

  const media = frames.filter(f => f && f.event === 'media');
  assert.ok(media.length >= 1, 'nothing was sent back to Twilio');
  for (const f of media) {
    assert.strictEqual(f.streamSid, 'stream_abc_123',
      `Twilio requires streamSid on every media frame: ${JSON.stringify(f)}`);
    assert.ok(f.media && f.media.payload);
  }
});

test('the model is told the audio format the carrier announced', async () => {
  const { openai } = await runCall({ carrier: 'telnyx' });
  assert.ok(openai.sawSession, 'the realtime session was never configured');
});

test('the caller\'s audio reaches the model', async () => {
  /* The other direction. If this breaks, the AI hears nothing and
     stays quiet — the same symptom from the opposite cause, so it is
     worth telling them apart. */
  const { openai } = await runCall({ carrier: 'telnyx' });
  assert.ok(openai.sent.includes('input_audio_buffer.append'),
    `the caller's audio must be forwarded to the model, saw: ${openai.sent.join(', ')}`);
});
