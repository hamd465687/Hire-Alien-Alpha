/* =====================================================================
   voice-texml-shape.test.js — the robot voice saying "application"
   ---------------------------------------------------------------------
   A caller rang the AI's number. It answered, a recorded voice said
   something about an "application", and the call ended. That is
   Telnyx's own "an application error has occurred" — what it plays when
   its TeXML translator cannot parse the document we returned.

   We were returning the Stream verb bare:

       <Response><Stream url="..."/><Pause/></Response>

   Telnyx nests <Stream> inside <Start>. Twilio's TwiML uses <Connect>,
   which is where the mistake came from: the two dialects are similar
   enough to copy and different enough to break. Misplaced, the whole
   document is rejected — so the AI was never attached to the call and
   the caller heard an error instead of an employee.

   THE TEST THAT MISSED IT asserted only that the output contained
   "<Stream" and "bidirectional". The broken markup satisfied both.
   These assert the structure, because the structure is the bug.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');

/* The generator is not exported, so the route file is read and the
   relevant function exercised through a tiny harness. Reading the
   source keeps this honest: it checks what the server will actually
   send, not a copy of the logic rewritten in the test. */
function streamInstructionFor(provider, { publicUrl = 'https://www.hirealien.com' } = {}) {
  const saved = { vp: process.env.VOICE_PROVIDER, url: process.env.PUBLIC_BACKEND_URL };
  process.env.VOICE_PROVIDER = provider;
  process.env.PUBLIC_BACKEND_URL = publicUrl;
  try {
    /* Fresh require each time: the module reads the environment when
       the functions run, but the require cache would otherwise hold a
       module whose closure was built under different settings. */
    const path = require.resolve('../routes/phone');
    delete require.cache[path];
    const src = require('fs').readFileSync(path, 'utf-8');

    /* Pull out the two functions this test is about and evaluate them
       in isolation, so no express app or database is needed. */
    const streamUrlSrc = src.slice(src.indexOf('function streamUrl('));
    const streamUrlFn = streamUrlSrc.slice(0, streamUrlSrc.indexOf('\n}\n') + 3);
    const instrSrc = src.slice(src.indexOf('function streamInstruction('));
    const instrFn = instrSrc.slice(0, instrSrc.indexOf('\n}\n') + 3);
    const provSrc = src.slice(src.indexOf('function voiceProviderId('));
    const provFn = provSrc.slice(0, provSrc.indexOf('\n}\n') + 3);

    // eslint-disable-next-line no-new-func
    const make = new Function(`${provFn}\n${streamUrlFn}\n${instrFn}\nreturn streamInstruction;`);
    return make()('call_test_1');
  } finally {
    if (saved.vp === undefined) delete process.env.VOICE_PROVIDER; else process.env.VOICE_PROVIDER = saved.vp;
    if (saved.url === undefined) delete process.env.PUBLIC_BACKEND_URL; else process.env.PUBLIC_BACKEND_URL = saved.url;
  }
}

test('Telnyx gets <Stream> nested inside <Connect>, which is what a two-way call needs', () => {
  /* THIS HAS NOW BEEN WRONG TWICE, SO THE HISTORY MATTERS.

     First we sent <Stream> bare inside <Response>. Telnyx could not
     parse it and played its own "an application error has occurred" —
     the robot voice the owner heard.

     Then I moved it inside <Start>, because Telnyx's Stream verb
     reference documents that form, and this test asserted it. The
     document parsed, the call was answered, and the caller heard
     SILENCE. <Start> forks a COPY of the call's audio to a socket and
     returns immediately — it is for observing a call, not for being one
     side of it. Nothing sent back became the caller's audio.

     <Connect> hands the call's audio to the socket and holds the call
     there. It is what working bidirectional Telnyx integrations use.

     The lesson, written down because I kept missing it: a document that
     PARSES is not a document that does the right thing. Check the verb
     against what it is for. */
  const xml = streamInstructionFor('telnyx');

  assert.match(xml, /<Connect>\s*<Stream\b/,
    `a two-way call needs <Stream> inside <Connect>; <Start> only forks a copy of the audio `
    + `and leaves the caller listening to silence. Got: ${xml}`);
  assert.match(xml, /<\/Connect>/, '<Connect> must be closed');

  assert.ok(!/<Start>/.test(xml),
    `<Start> observes a call rather than joining it — that is the silent-call bug: ${xml}`);
});

test('the Telnyx stream is two-way, or the caller could be heard but not answered', () => {
  const xml = streamInstructionFor('telnyx');
  /* `track` is what we HEAR; the AI speaks because of
     bidirectionalMode="rtp" below. inbound_track — the documented
     "caller only" value — delivered nothing at all on a real inbound
     call, with no filtering in the way. The echo is removed by not
     listening while we speak, which needs no label at all. */
  assert.match(xml, /track="both_tracks"/,
    'inbound_track delivered no caller audio at all on a real inbound TeXML call, twice - so the stream asks for the tracks proven to carry the caller, and the echo is removed by not listening while we speak');
  assert.match(xml, /bidirectionalMode="rtp"/,
    'the default is mp3, which cannot carry the AI\'s voice back into the call');
  assert.match(xml, /bidirectionalCodec="PCMU"/);
  assert.match(xml, /bidirectionalSamplingRate="8000"/);
});

test('the call is held open by Connect itself, with no Pause needed', () => {
  /* Connecting IS the thing that holds the line: the call stays with
     the stream for as long as the stream lives.

     The <Pause> that used to be here was a symptom, not a solution —
     it existed only because <Start> returned immediately and the call
     would otherwise have ended at once. Needing a Pause was the clue
     that the wrong verb was being used. */
  const xml = streamInstructionFor('telnyx');
  assert.ok(!/<Pause/.test(xml),
    `<Connect> holds the call itself; a Pause here means the wrong verb is being used: ${xml}`);
});

test('Twilio still gets its own dialect', () => {
  /* The fix must not break the fallback carrier. There, <Connect> IS
     correct and it holds the call open by itself. */
  const xml = streamInstructionFor('twilio');
  assert.match(xml, /<Connect>\s*<Stream\b/, 'Twilio nests Stream inside Connect');
  assert.ok(!/<Start>/.test(xml), 'Start is Telnyx\'s dialect, not Twilio\'s');
});

test('the audio address is wss in production and ws only for local http', () => {
  /* Telnyx refuses an insecure WebSocket from a public deployment, and
     a wrong scheme here means the stream never opens — the caller hears
     the call answer and then nothing. */
  const prod = streamInstructionFor('telnyx', { publicUrl: 'https://www.hirealien.com' });
  assert.match(prod, /url="wss:\/\/www\.hirealien\.com\/api\/phone\/media\/call_test_1"/,
    `the stream address must be wss and carry the call id: ${prod}`);

  const local = streamInstructionFor('telnyx', { publicUrl: 'http://127.0.0.1:4000' });
  assert.match(local, /url="ws:\/\/127\.0\.0\.1:4000\//, 'plain http locally means ws, or testing is impossible');
});

test('the whole document is well-formed XML', () => {
  /* Telnyx parses this. An unclosed tag anywhere produces the same
     "application error" the caller heard, so the shape is checked as a
     document rather than by pattern alone. */
  const xml = `<?xml version="1.0" encoding="UTF-8"?><Response>${streamInstructionFor('telnyx')}</Response>`;

  /* A minimal well-formedness check: every opening tag is closed, in
     order. Enough to catch the realistic mistakes without adding an
     XML parser dependency. */
  const stack = [];
  const tagRe = /<(\/?)([A-Za-z][\w-]*)([^>]*?)(\/?)>/g;
  let m;
  while ((m = tagRe.exec(xml))) {
    const [, closing, name, attrs, selfClose] = m;
    if (attrs.startsWith('?') || name === 'xml') continue;
    if (selfClose === '/') continue;
    if (closing === '/') {
      assert.strictEqual(stack.pop(), name, `</${name}> does not match the open tag in: ${xml}`);
    } else {
      stack.push(name);
    }
  }
  assert.strictEqual(stack.length, 0, `unclosed tag(s) ${stack.join(', ')} in: ${xml}`);
});
