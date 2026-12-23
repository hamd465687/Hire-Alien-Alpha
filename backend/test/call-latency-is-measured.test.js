/* =====================================================================
   call-latency-is-measured.test.js
   ---------------------------------------------------------------------
   THE OWNER'S INSTRUCTION: "optimize the calling system to deliver an
   extremely natural, human-like, real-time conversation with minimal to
   zero noticeable pauses ... Set an engineering target of under 1
   second from the end of the customer's speech to the first audible AI
   response, ideally 300-700 ms. Measure latency at every stage (STT,
   LLM, TTS, network and playback), identify bottlenecks, and
   continuously optimize them."

   WHAT THIS FILE CAN AND CANNOT HONESTLY PROVE

   Nothing here can measure how long OpenAI takes to think. Claiming
   otherwise would repeat the mistake that cost four releases of this
   file: a test that is kinder than reality, reported as proof.

   What it CAN prove, and does:

     1. THE FIGURES EXIST AND ARE RIGHT. Until this round nothing in
        the bridge measured anything, so "it feels slow" and "it is
        slow" were the same report and every change was judged by ear.
        The clock starts where the owner's target starts — the moment
        the API says the caller stopped speaking — and not a hair later
        at `committed`, which would flatter every reading by exactly
        the amount we are trying to see.

     2. WE ADD ALMOST NOTHING OF OUR OWN. `ourMs` is the first byte of
        a reply arriving here and leaving for the carrier. It is the
        only stage that is entirely ours. If anything in the bridge
        ever starts buffering, this is what catches it.

     3. THE CALLER'S WORDS ARE NOT HELD BACK. Audio withheld from the
        model while we work out whether it is our own echo is time the
        caller is talking and the model cannot hear them. On a normal
        line that must be zero by the time a conversation is running.

     4. A DOCUMENT LOOKUP IS THE BOTTLENECK, AND IT IS NAMED AS ONE.
        A lookup goes to the business's own computer and can take
        seconds, every one of them dead air. The measurement attributes
        it, so "the agent pauses" stops being unexplained.

     5. AND THE SAME QUESTION IS NOT LOOKED UP TWICE. A caller who
        asks what is on the menu and then asks about one of the items
        used to pay the round trip again. That is the one piece of this
        latency we can remove outright rather than measure.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');

const bridge = require('../voice/realtime-bridge.js');
const { voice, CALLER_VOICE } = require('./helpers/ulaw');
const { createCarrier, createListeningModel, sleep, loudnessOf } = require('./helpers/fake-call');

const CALLER = voice(400, CALLER_VOICE);

async function eventually(what, condition, ms = 8000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (condition()) return;
    await sleep(50);
  }
  assert.fail(`${what} — still not true after ${ms}ms`);
}

function placeCall(model, carrier, opts = {}) {
  const prev = process.env.OPENAI_REALTIME_URL;
  process.env.OPENAI_REALTIME_URL = model.url;

  const logs = [];
  let ended = null;
  const call = bridge.bridgeCall({
    twilioWs: carrier.ws,
    apiKey: 'sk-test',
    instructions: "You are the receptionist for Tony's Pizzeria.",
    voice: 'marin',
    tools: [],
    carrier: 'telnyx',
    log: (m, level) => logs.push({ m: String(m), level }),
    onTurn: () => {},
    onEnd: (info) => { ended = info; },
    ...opts,
  });
  carrier.connect();

  return {
    logs, call,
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
   1. THE CLOCK STARTS WHERE THE OWNER'S TARGET STARTS
===================================================================== */
test('EVERY REPLY IS TIMED FROM THE MOMENT THE CALLER STOPPED SPEAKING', async () => {
  const model = await createListeningModel({
    greeting: 'Tony\'s Pizzeria, how can I help?',
    greetingFrames: 60,
    reply: () => ({ text: 'Of course.', frames: 40, seed: 1.1 }),
  });
  const carrier = createCarrier({ echoDelayMs: 160 });
  let c = null;

  try {
    c = placeCall(model, carrier);
    await eventually('the greeting was played', () => carrier.heardFrames().length > 20);

    /* Three exchanges, so there is a spread to take a median of. */
    for (let i = 0; i < 3; i += 1) {
      await carrier.callerSays(CALLER.slice(0, 40));
      await eventually(`reply ${i + 1} was timed`,
        () => c.call.latency().answered >= i + 1);
    }

    const lat = c.call.latency();
    assert.strictEqual(lat.answered, 3,
      `three replies were spoken and ${lat.answered} were timed. A figure that is not `
      + 'recorded cannot be improved, and this product has spent two rounds tuning the call '
      + 'by ear.');
    assert.strictEqual(lat.unanswered, 0,
      `${lat.unanswered} caller turn(s) got no reply at all, which the measurement is `
      + 'supposed to make visible rather than hide');

    assert.ok(typeof lat.medianAnswerMs === 'number' && lat.medianAnswerMs >= 0,
      `no median reply time was produced: ${JSON.stringify(lat)}`);
    assert.ok(lat.worstAnswerMs >= lat.medianAnswerMs,
      `the worst case is below the median, so these are not the same measurement: ${JSON.stringify(lat)}`);

    /* The stand-in model waits ~500ms of quiet before it calls the turn
       over, exactly as turn detection does, and that wait is INSIDE
       the owner's figure. So the number must be at least that — a
       reading below it would mean the clock is being started after the
       wait, which is the flattering mistake this test exists to rule
       out. */
    assert.ok(lat.medianAnswerMs >= 300,
      `The median reply time came out at ${lat.medianAnswerMs}ms, below the turn-detection `
      + 'wait that is part of it. The clock is being started after the wait rather than when '
      + 'the caller stopped speaking, which would make every future reading flattering and '
      + 'useless.');
  } finally {
    if (c) c.restore();
    await model.close();
  }
});

/* =====================================================================
   2. OUR OWN SHARE OF IT IS A ROUNDING ERROR
===================================================================== */
test('NOTHING IN THE BRIDGE BUFFERS THE REPLY', async () => {
  const model = await createListeningModel({
    greeting: 'Hello.',
    greetingFrames: 40,
    reply: () => ({ text: 'Right away.', frames: 60, seed: 1.1 }),
  });
  const carrier = createCarrier({ echoDelayMs: 160 });
  let c = null;

  try {
    c = placeCall(model, carrier);
    await eventually('the greeting was played', () => carrier.heardFrames().length > 20);
    await carrier.callerSays(CALLER.slice(0, 40));
    await eventually('a reply was timed', () => c.call.latency().answered >= 1);

    const lat = c.call.latency();
    assert.ok(lat.maxOurMs !== null, 'our own share of the delay was never measured');
    assert.ok(lat.maxOurMs <= 50,
      `This file added ${lat.maxOurMs}ms of its own between receiving the first byte of a `
      + 'reply and sending it to the carrier. Nothing here is supposed to buffer: the comment '
      + 'on that line says "straight back to the caller, no buffering — this is the latency", '
      + 'and this is the test that makes that comment true.');
  } finally {
    if (c) c.restore();
    await model.close();
  }
});

/* =====================================================================
   3. THE CALLER IS NEVER LEFT UNHEARD ONCE THE CALL IS RUNNING
===================================================================== */
test('NO CALLER SPEECH IS STILL BEING WITHHELD BY THE END OF A NORMAL CALL', async () => {
  const model = await createListeningModel({
    greeting: 'Tony\'s Pizzeria.',
    greetingFrames: 50,
    reply: () => ({ text: 'Certainly.', frames: 40, seed: 1.1 }),
  });
  const carrier = createCarrier({ echoDelayMs: 160 });
  let c = null;

  try {
    c = placeCall(model, carrier);
    await eventually('the greeting was played', () => carrier.heardFrames().length > 20);
    await carrier.callerSays(CALLER.slice(0, 60));
    await eventually('a reply was timed', () => c.call.latency().answered >= 1);
    await carrier.callerSays(CALLER.slice(60, 120));
    await eventually('a second reply was timed', () => c.call.latency().answered >= 2);

    c.call.end();
    await eventually('the call reported its figures', () => c.ended && c.ended.latency);

    assert.strictEqual(c.ended.latency.heldFrames, 0,
      `${c.ended.latency.heldFrames} frames of the caller's speech were still being withheld `
      + 'from the model when the call ended. That is the caller talking and the agent unable '
      + 'to hear them, which is the half of the owner\'s complaint about the "receiving end".');
  } finally {
    if (c) c.restore();
    await model.close();
  }
});

/* =====================================================================
   4. THE FIGURES REACH THE OWNER'S LOG AND THE CALL RECORD
===================================================================== */
test('the call reports its own reply speed where a person can read it', async () => {
  const model = await createListeningModel({
    greeting: 'Hello.',
    greetingFrames: 40,
    reply: () => ({ text: 'Yes.', frames: 30, seed: 1.1 }),
  });
  const carrier = createCarrier({ echoDelayMs: 160 });
  let c = null;

  try {
    c = placeCall(model, carrier);
    await eventually('the greeting was played', () => carrier.heardFrames().length > 20);
    await carrier.callerSays(CALLER.slice(0, 40));
    await eventually('a reply was timed', () => c.call.latency().answered >= 1);

    c.call.end();
    await eventually('the call ended', () => c.ended);

    assert.ok(c.ended.latency, 'the call record carries no latency at all, so nothing can be '
      + 'tracked over time or compared between releases');
    assert.ok(typeof c.ended.latency.medianAnswerMs === 'number');

    const line = c.logs.map(l => l.m).find(m => /Reply speed/i.test(m));
    assert.ok(line,
      'nothing in the owner\'s log says how fast the agent replied, so a slow call leaves no '
      + 'evidence of what was slow about it');
    assert.match(line, /\d+ms typical/, `the log line carries no figure: "${line}"`);
    assert.match(line, /lookup/i,
      `the log line does not say whether document lookups were part of it: "${line}"`);
  } finally {
    if (c) c.restore();
    await model.close();
  }
});

/* =====================================================================
   5. A DOCUMENT LOOKUP IS ATTRIBUTED, NOT HIDDEN
===================================================================== */
test('TIME SPENT LOOKING SOMETHING UP IS MEASURED AND BLAMED CORRECTLY', async () => {
  const LOOKUP_MS = 700;
  const model = await createListeningModel({
    greeting: 'Hello.',
    greetingFrames: 40,
    /* The real model, asked a question about the business, calls the
       tool and only speaks once it has the answer. */
    reply: () => null,
  });

  /* The stand-in above answers nothing by itself; the tool call is
     driven directly, which is what the real model does the moment a
     caller asks about the menu. */
  const carrier = createCarrier({ echoDelayMs: 160 });
  let c = null;

  try {
    let asked = 0;
    c = placeCall(model, carrier, {
      tools: [{ type: 'function', name: 'get_business_info' }],
      onToolCall: async () => {
        asked += 1;
        await sleep(LOOKUP_MS);
        return { answer: 'Margherita, pepperoni and quattro formaggi.' };
      },
    });
    await eventually('the greeting was played', () => carrier.heardFrames().length > 20);

    /* Exactly what the API sends when the model wants a lookup. */
    model.callTool({ name: 'get_business_info', call_id: 'call_1', arguments: '{"question":"what pizzas do you have?"}' });
    await eventually('the lookup was timed', () => c.call.latency().lookups >= 1, 6000);

    assert.strictEqual(asked, 1, 'the lookup never ran');
    const lat = c.call.latency();
    assert.ok(lat.lookupMsTotal >= LOOKUP_MS - 50,
      `A lookup that took ${LOOKUP_MS}ms was recorded as ${lat.lookupMsTotal}ms. Every one of `
      + 'those milliseconds is silence on a live line, and if it is not attributed here the '
      + 'owner is left with "the agent pauses" and no cause.');
  } finally {
    if (c) c.restore();
    await model.close();
  }
});

/* =====================================================================
   6. THE SAME QUESTION IS NOT LOOKED UP TWICE
   ---------------------------------------------------------------------
   The one part of this latency that can be removed rather than
   measured. A caller asks what is on the menu; the agent looks it up.
   They then ask the price of one of the items, and the agent — which
   was told last round to look things up before answering, every time —
   went back to the owner's laptop for the same document all over
   again. On a domestic connection that is seconds of dead air for an
   answer we were already holding.
===================================================================== */
test('A REPEATED LOOKUP IS ANSWERED WITHOUT GOING BACK TO THE LAPTOP', async () => {
  const model = await createListeningModel({ greeting: 'Hello.', greetingFrames: 40, reply: () => null });
  const carrier = createCarrier({ echoDelayMs: 160 });
  let c = null;

  try {
    let trips = 0;
    c = placeCall(model, carrier, {
      tools: [{ type: 'function', name: 'get_business_info' }],
      onToolCall: async (name, args) => {
        trips += 1;
        await sleep(120);
        return { answer: `answer for: ${args.question}` };
      },
    });
    await eventually('the greeting was played', () => carrier.heardFrames().length > 20);

    const ask = (n, q) => model.callTool({
      name: 'get_business_info', call_id: `call_${n}`,
      arguments: JSON.stringify({ question: q }),
    });

    ask(1, 'what pizzas do you have?');
    await eventually('the first lookup finished', () => c.call.latency().lookups >= 1, 6000);

    /* The same question, as a caller repeats it — and as a model does
       when it re-checks before answering. */
    ask(2, 'What pizzas do you have?');
    ask(3, 'what pizzas do you have');
    await eventually('the repeats were handled', () => c.call.latency().lookups >= 3, 6000);

    assert.strictEqual(trips, 1,
      `The same question went to the business's computer ${trips} times in one call. The `
      + 'answer was already in hand, and every repeat is dead air a caller is listening to.');

    /* And the repeats must be fast, not merely deduplicated somewhere
       that still waits. */
    const lat = c.call.latency();
    const repeats = lat.lookupMsTotal;
    assert.ok(repeats < 120 * 3,
      `the repeated lookups still cost ${repeats}ms in total, so they were not answered from `
      + 'what we already had');
  } finally {
    if (c) c.restore();
    await model.close();
  }
});

/* =====================================================================
   7. AND NOTHING THAT CHANGES ANYTHING IS EVER REMEMBERED
   ---------------------------------------------------------------------
   Found by mutation: adding create_order to the list of tools whose
   answers are remembered broke nothing. That is the most expensive
   possible version of this cache being wrong — a caller who orders a
   margherita, changes their mind, and then orders a margherita again
   would have the second one silently answered from the first, and the
   kitchen would make one pizza for a customer who is expecting two.

   A lookup can be remembered because asking it twice gives the same
   answer. An action cannot, because doing it twice is the point.
===================================================================== */
test('ORDERING THE SAME THING TWICE IS TWO ORDERS, NOT ONE REMEMBERED ANSWER', async () => {
  const model = await createListeningModel({ greeting: 'Hello.', greetingFrames: 40, reply: () => null });
  const carrier = createCarrier({ echoDelayMs: 160 });
  let c = null;

  try {
    const placed = [];
    c = placeCall(model, carrier, {
      tools: [{ type: 'function', name: 'create_order' }],
      onToolCall: async (name, args) => {
        placed.push(args);
        return { reference: `ORD-${placed.length}` };
      },
    });
    await eventually('the greeting was played', () => carrier.heardFrames().length > 20);

    const order = (n) => model.callTool({
      name: 'create_order', call_id: `call_${n}`,
      arguments: JSON.stringify({ items: ['one margherita'], customerName: 'Tony' }),
    });

    order(1);
    await eventually('the first order was placed', () => placed.length >= 1, 6000);
    order(2);
    /* Given time to be wrong. An assertion straight after the second
       call would pass simply because nothing had happened yet. */
    await sleep(600);

    assert.strictEqual(placed.length, 2,
      `The same order was placed twice and only ${placed.length} reached the business. The `
      + 'second was answered from a remembered result, so a customer ordering two of the same '
      + 'pizza gets one — and the reference they are read out belongs to the first.');
  } finally {
    if (c) c.restore();
    await model.close();
  }
});
