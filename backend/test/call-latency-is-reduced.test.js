/* =====================================================================
   call-latency-is-reduced.test.js
   ---------------------------------------------------------------------
   The companion to call-latency-is-measured.test.js. That file proves
   the figures exist and are honest. This one proves the three things
   that were actually SLOW, and one fault found while looking for them.

   WHAT THE MEASUREMENT SHOWED, before any of this was changed. Driving
   a whole call through the harness and varying only how long turn
   detection waits through silence:

       waits 200ms  ->  the caller hears a reply 263ms after they stop
       waits 500ms  ->                           566ms
       waits 800ms  ->                           869ms

   Our own handling: under a millisecond. So there was nothing to
   optimise in the audio path, and three things to fix elsewhere.

   1. EAGERNESS WAS SET TO THE SLOWEST VALUE THERE IS.
      `semantic_vad` with `eagerness: 'low'`. OpenAI's own VAD guide:
      low "lets the user take their time", high "chunks audio as soon
      as possible", auto is medium. It was chosen in a round when the
      complaint was the opposite one — the agent cutting people off.
      Semantic detection scores whether the words sound finished, so a
      complete sentence is answered at once at any eagerness and only
      trailing-off speech waits. Shortening the cap therefore speeds up
      the sentences that were already complete without cutting anybody
      off, which is why the same change is NOT made to the
      silence-based fallback.

   2. A DOCUMENT LOOKUP RAN A SECOND LANGUAGE MODEL.
      When the voice model asked what was on the menu, the question
      crossed the open link to the owner's computer and that computer
      called ITS OWN model to compose a sentence about the documents.
      The caller listened to silence throughout. The voice model is the
      one that has to speak and is already told to answer from the
      documents — it wants the sections, not a paraphrase. One local
      search instead of a search plus a model call, and one fewer model
      between the price in the file and the price the caller is told.

   3. THE SAME QUESTION WAS ASKED TWICE. Covered in the companion file.

   AND THE FAULT FOUND ON THE WAY, WHICH IS NOT ABOUT SPEED AT ALL:

   4. THE `internal` FLAG WAS DROPPED BY ONE OF THE TWO TRANSPORTS.
      A lookup is marked internal so the owner's app does not open a
      CRM card for the agent's own question. agent-link sets it, and
      there is a test proving it reaches the websocket. The app also
      has a LONG POLL for when the socket is not up, and that route
      builds its response field by field and never listed `internal`.
      So on that transport every lookup on every call still opened the
      junk card the owner has now photographed twice. The guard was
      real, the test was real, and it covered one of the two ways the
      question travels.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { EventEmitter } = require('events');

/* THE DATABASE PATH IS FIXED WHEN db.js IS FIRST REQUIRED, so it is
   redirected here, before any require can resolve it. A test that
   writes into backend/data/db.json leaves the file in the project and
   the packaging guard then fails the build — which has happened in
   this project once already. */
const TMP_DB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'latency-db-'));
process.env.DB_FILE = path.join(TMP_DB_DIR, 'db.json');

const bridge = require('../voice/realtime-bridge.js');

/* =====================================================================
   1. TURN DETECTION IS NOT SET TO ITS SLOWEST SETTING
===================================================================== */
test('SEMANTIC TURN DETECTION DOES NOT WAIT LONGER THAN IT HAS TO', () => {
  const prev = process.env.VOICE_VAD_EAGERNESS;
  const prevMode = process.env.VOICE_TURN_DETECTION;
  try {
    delete process.env.VOICE_VAD_EAGERNESS;
    process.env.VOICE_TURN_DETECTION = 'semantic';

    const session = bridge.sessionUpdateGA({
      instructions: 'x', voice: 'marin', tools: [], hearing: {},
    });
    const td = session.session.audio.input.turn_detection;

    assert.strictEqual(td.type, 'semantic_vad',
      'semantic detection is what judges whether a sentence sounds finished; without it the '
      + 'only protection against cutting people off is waiting longer');
    assert.notStrictEqual(td.eagerness, 'low',
      'Eagerness is still at `low`, which is the longest wait OpenAI offers. Measured, that '
      + 'wait is the pause almost one for one: 800ms of waiting is 869ms before the caller '
      + 'hears anything, against an asked-for 300-700ms.');
    assert.ok(['auto', 'medium', 'high'].includes(td.eagerness),
      `unexpected eagerness "${td.eagerness}"`);

    /* And interruption must still be on, or none of the barge-in
       handling further up the file is ever asked to work. */
    assert.strictEqual(td.interrupt_response, true,
      'the caller can no longer interrupt the agent');
    assert.strictEqual(td.create_response, true,
      'the model would no longer answer on its own, so the agent would hear the caller and '
      + 'say nothing — which is the worst fault in this file\'s history');
  } finally {
    if (prev === undefined) delete process.env.VOICE_VAD_EAGERNESS; else process.env.VOICE_VAD_EAGERNESS = prev;
    if (prevMode === undefined) delete process.env.VOICE_TURN_DETECTION; else process.env.VOICE_TURN_DETECTION = prevMode;
  }
});

test('and it can be changed on a real line without a deploy', () => {
  const prev = process.env.VOICE_VAD_EAGERNESS;
  const prevMode = process.env.VOICE_TURN_DETECTION;
  try {
    process.env.VOICE_TURN_DETECTION = 'semantic';
    for (const value of ['low', 'high', 'auto']) {
      process.env.VOICE_VAD_EAGERNESS = value;
      const td = bridge.sessionUpdateGA({ instructions: 'x', voice: 'marin', tools: [], hearing: {} })
        .session.audio.input.turn_detection;
      assert.strictEqual(td.eagerness, value,
        `VOICE_VAD_EAGERNESS=${value} was ignored, so the one number worth trying on a real `
        + 'line cannot be tried without a release');
    }

    /* Nonsense is ignored rather than sent on: an API that rejects the
       session update leaves the caller listening to silence, which is
       a far worse outcome than a typo being overruled. */
    process.env.VOICE_VAD_EAGERNESS = 'immediately';
    const td = bridge.sessionUpdateGA({ instructions: 'x', voice: 'marin', tools: [], hearing: {} })
      .session.audio.input.turn_detection;
    assert.ok(['auto', 'medium', 'high', 'low'].includes(td.eagerness),
      `a misspelled setting was passed to the API as "${td.eagerness}", and a rejected session `
      + 'update is a silent call');
  } finally {
    if (prev === undefined) delete process.env.VOICE_VAD_EAGERNESS; else process.env.VOICE_VAD_EAGERNESS = prev;
    if (prevMode === undefined) delete process.env.VOICE_TURN_DETECTION; else process.env.VOICE_TURN_DETECTION = prevMode;
  }
});

test('the silence-based fallback is NOT sped up, because silence is all it has', () => {
  const prevMode = process.env.VOICE_TURN_DETECTION;
  try {
    process.env.VOICE_TURN_DETECTION = 'server';
    const td = bridge.sessionUpdateGA({ instructions: 'x', voice: 'marin', tools: [], hearing: {} })
      .session.audio.input.turn_detection;
    assert.strictEqual(td.type, 'server_vad');
    assert.ok(td.silence_duration_ms >= 800,
      `The fallback now waits only ${td.silence_duration_ms}ms. It has no idea whether a pause `
      + 'is a thought, so the only thing stopping it cutting somebody off mid-address is '
      + 'waiting longer. Speeding this up buys 300ms and costs the owner the complaint they '
      + 'made two rounds ago.');
    assert.strictEqual(td.prefix_padding_ms, 300,
      'the padding before detected speech is gone, so the first consonant of every name and '
      + 'every house number is cut off again');
  } finally {
    if (prevMode === undefined) delete process.env.VOICE_TURN_DETECTION; else process.env.VOICE_TURN_DETECTION = prevMode;
  }
});

/* =====================================================================
   2. A LOOKUP ASKS FOR THE DOCUMENTS, ON BOTH ROUTES
===================================================================== */
test('THE VOICE TOOL ASKS FOR DOCUMENTS RATHER THAN A SENTENCE, ON BOTH ROUTES', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'voice', 'tools.js'), 'utf8');

  const linkRoute = src.slice(src.indexOf('agentLink.ask'));
  assert.match(linkRoute.slice(0, 2500), /documentsOnly:\s*true/,
    'the lookup over the open link still asks the owner\'s computer to compose a sentence, '
    + 'which means running a second language model while the caller listens to silence');

  const directRoute = src.slice(src.indexOf("'/chat'"));
  assert.match(directRoute.slice(0, 2500), /documents_only:\s*true/,
    'the direct lookup route still asks for a composed sentence. Two routes for one idea with '
    + 'the fix on only one of them is the exact fault that shipped the junk CRM card.');
});

test('agent-link puts the request on the wire', () => {
  const agentLink = require('../agent-link');
  const sent = [];
  const ws = new EventEmitter();
  ws.readyState = 1;
  ws.send = (raw) => { try { sent.push(JSON.parse(raw)); } catch { sent.push(raw); } };
  ws.close = () => {};

  const agentId = 'agt_docs_only';
  agentLink.register(agentId, ws, { machineId: 'test' });

  agentLink.ask(agentId, {
    text: 'what is on the menu?', channel: 'phone',
    conversationId: 'phone:call_1', internal: true, documentsOnly: true,
  }, { timeoutMs: 500 }).catch(() => { /* nothing answers */ });

  const work = sent.find(w => w && w.type === 'chat');
  assert.ok(work, 'nothing reached the owner\'s computer');
  assert.strictEqual(work.documents_only, true,
    'the request went without it, so the owner\'s computer runs a model the caller waits for');

  /* And a real customer message must never take this route: a person
     on WhatsApp wants an answer, not a pile of document sections. */
  agentLink.ask(agentId, {
    text: 'do you deliver?', channel: 'whatsapp', conversationId: 'wa:1',
  }, { timeoutMs: 500 }).catch(() => {});
  const customer = sent.filter(w => w && w.type === 'chat').pop();
  assert.strictEqual(customer.documents_only, false,
    'a WhatsApp customer would be sent raw document sections instead of a reply');
});

test('the collector hands it on to the app', () => {
  const src = fs.readFileSync(
    path.join(__dirname, '..', '..', 'desktop-app', 'runtime-core', 'message-collector.js'), 'utf8');
  assert.match(src, /documents_only: work\.documents_only === true/,
    'the collector does not copy the flag, so the app never sees it however carefully the '
    + 'platform set it — which is exactly how `internal` was lost once already');
});

/* =====================================================================
   3. THE TRANSPORT THAT DROPPED THE FLAGS
   ---------------------------------------------------------------------
   The long poll is what an app uses whenever the held websocket is not
   up. It builds its reply field by field, and a field added upstream
   is silently dropped. `internal` was.
===================================================================== */
test('THE LONG POLL CARRIES THE FLAGS THAT THE WEBSOCKET CARRIES', async () => {
  const agentLink = require('../agent-link');
  const runtimeRoutes = require('../routes/runtime');
  const express = require('express');
  const db = require('../db');

  /* A real agent with a real runtime key, because the route is guarded
     by that key and a stub would skip the thing under test.

     The database file is redirected to a temporary one first. A test
     that writes into backend/data/db.json leaves it in the project and
     the packaging guard then fails the build — which happened once
     already in this project's history. */
  /* An owning account, because the route refuses work for an agent
     whose owner does not exist — correctly, and that refusal is what a
     stubbed agent walked into. */
  const owner = await db.createUser({
    name: 'Poll Test', company: 'Poll Test Ltd',
    email: `poll-${Date.now()}@example.test`, passwordHash: 'x',
  });
  /* A paying business. This test is about how quickly a call is
     answered, not about billing — but an AI employee whose business
     has no plan does not answer at all, so the fixture has to say it. */
  await require('./helpers/paying-business').payInProcess(db, owner.id);
  const agent = await db.createAgent(owner.id, { name: 'Poller', role: 'orders' });
  assert.ok(agent && agent.id && agent.runtimeKey,
    'could not create a real agent, so the route\'s own guard could not be satisfied');

  const app = express();
  app.use(express.json());
  app.use('/runtime', runtimeRoutes);
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  try {
    /* THE APP PARKS ITS REQUEST FIRST, WHICH IS THE WHOLE POINT OF A
       LONG POLL — and it is also what creates the agent's entry on
       this side, so asking before anybody has polled finds nothing to
       hand it to. The order here is the order on a real install. */
    const polled = new Promise((resolve) => {
      const req = http.request({
        host: '127.0.0.1', port, method: 'GET',
        path: `/runtime/${agent.id}/pull`,
        headers: { 'X-Runtime-Key': agent.runtimeKey },
      }, (res) => {
        let b = ''; res.on('data', d => { b += d; });
        res.on('end', () => { let p; try { p = JSON.parse(b); } catch { p = null; } resolve({ status: res.statusCode, body: p }); });
      });
      req.on('error', (e) => resolve({ status: 0, body: { error: e.message } }));
      req.end();
    });

    await new Promise(r => setTimeout(r, 300));

    /* The lookup a phone call makes, handed to the parked request. */
    agentLink.ask(agent.id, {
      text: 'what is on the menu?', channel: 'phone',
      conversationId: 'phone:call_poll', internal: true, documentsOnly: true,
    }, { timeoutMs: 3000 }).catch(() => { /* nothing answers it */ });

    const got = await polled;

    /* No escape hatch. An earlier version of this test returned early
       when the agent could not be created and then asserted on the
       source text instead — so it passed while exercising nothing,
       which is the whole failure mode this project keeps meeting. */
    assert.strictEqual(got.status, 200,
      `the long poll answered ${got.status} rather than handing over the queued work, so `
      + `nothing here was actually exercised: ${JSON.stringify(got.body)}`);
    assert.ok(got.body && got.body.message, `no work came back: ${JSON.stringify(got.body)}`);

    assert.strictEqual(got.body.internal, true,
      'The long poll handed the lookup over WITHOUT the internal flag. The app cannot tell it '
      + "from a customer message, so it opens a CRM card holding the agent's own question — "
      + 'the card the owner has photographed twice. agent-link sets the flag and there is a '
      + 'test proving it reaches the websocket; this is the other way the question travels.');
    assert.strictEqual(got.body.documents_only, true,
      'the long poll drops documents_only, so this transport still pays for a second model '
      + 'call in the middle of a live call');
  } finally {
    server.close();
    try { fs.rmSync(TMP_DB_DIR, { recursive: true, force: true }); } catch { /* gone */ }
  }
});

/* =====================================================================
   4. AND THE APP ANSWERS A DOCUMENTS-ONLY LOOKUP WITHOUT ITS OWN MODEL
===================================================================== */
test('THE APP ANSWERS FROM THE FILES WITHOUT CALLING A LANGUAGE MODEL', async () => {
  const APP = path.join(__dirname, '..', '..', 'desktop-app', 'runtime-core');
  if (!fs.existsSync(path.join(APP, 'server-core.js'))) return;
  const { createRuntimeInstance } = require(path.join(APP, 'server-core'));

  const PORT = 4995;
  const AI_PORT = 4996;
  const DATA = path.join(os.tmpdir(), `docs-only-${process.pid}`);
  const KNOWLEDGE = path.join(DATA, 'knowledge');
  fs.mkdirSync(KNOWLEDGE, { recursive: true });
  fs.writeFileSync(path.join(KNOWLEDGE, 'menu.txt'),
    'PIZZAS\nMargherita 11.50\nPepperoni 13.00\nQuattro Formaggi 14.75\n');

  /* Counts every time a language model is asked for anything. The
     whole point is that this stays at zero. */
  let modelCalls = 0;
  const ai = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      if (/\/chat\/completions$/.test(req.url)) {
        modelCalls += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
          choices: [{ message: { role: 'assistant', content: 'A sentence composed here.' } }],
          usage: { prompt_tokens: 20, completion_tokens: 5 },
        }));
      }
      res.writeHead(404); res.end('{}');
    });
  });
  await new Promise(r => ai.listen(AI_PORT, '127.0.0.1', r));

  const runtime = createRuntimeInstance({
    name: 'Maria', company: "Joe's", role: 'orders', tone: 'friendly',
    instructions: 'Take orders.', port: PORT,
    knowledge_folder: KNOWLEDGE, data_dir: DATA,
    privacy_key: 'docs-only-key', agent_id: 'agt_docs_only_app',
    ai_endpoint: {
      provider: 'openai-compatible', base_url: `http://127.0.0.1:${AI_PORT}/v1`,
      api_key: 'sk-test', model: 'gpt-6.1-sol',
    },
  }, () => {});
  await runtime.start();
  await new Promise(r => setTimeout(r, 700));

  const post = (body) => new Promise((resolve) => {
    const data = JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port: PORT, path: '/chat', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
    }, (res) => {
      let b = ''; res.on('data', d => { b += d; });
      res.on('end', () => { let p; try { p = JSON.parse(b); } catch { p = b; } resolve({ status: res.statusCode, body: p }); });
    });
    req.on('error', e => resolve({ status: 0, body: { error: e.message } }));
    req.write(data); req.end();
  });

  try {
    const before = modelCalls;
    const started = Date.now();
    const r = await post({
      message: 'what pizzas do you have?',
      channel: 'phone',
      conversation_id: 'phone:call_docs',
      internal: true,
      documents_only: true,
    });
    const tookMs = Date.now() - started;

    assert.strictEqual(r.status, 200, `the lookup failed: ${JSON.stringify(r.body)}`);
    assert.ok(r.body && r.body.reply, 'the lookup came back with nothing, so the agent would '
      + 'tell the caller it cannot check anything — a worse fault than the delay');

    assert.strictEqual(modelCalls, before,
      `A documents-only lookup called a language model ${modelCalls - before} time(s) on the `
      + "owner's computer. That is the bottleneck: every millisecond of it is silence on a "
      + 'live line, and the voice model asking the question is the one that has to speak.');

    /* The actual menu, not a paraphrase of it. A price that passes
       through two models is a price that can change on the way. */
    assert.match(r.body.reply, /Margherita/i,
      `the documents did not come back at all: "${r.body.reply}"`);
    assert.match(r.body.reply, /11\.50/,
      `the real price from the real file is not in the answer: "${r.body.reply}"`);

    /* A local search, so this is fast in absolute terms as well as
       relatively. Generous, because a loaded test machine is not a
       measurement of anything. */
    assert.ok(tookMs < 2000,
      `a local document search took ${tookMs}ms, which is not a search`);

    /* And an ordinary customer message still gets a composed reply. */
    const customer = await post({
      message: 'do you deliver?', channel: 'whatsapp', conversation_id: 'wa:9', from: '+14155550000',
    });
    assert.strictEqual(customer.status, 200);
    assert.ok(modelCalls > before,
      'a real customer message no longer gets a composed reply, so the fast path was applied '
      + 'to everybody and every customer now receives raw document sections');
  } finally {
    try { await runtime.stop(); } catch { /* already down */ }
    ai.close();
    try { fs.rmSync(DATA, { recursive: true, force: true }); } catch { /* gone */ }
  }
});
