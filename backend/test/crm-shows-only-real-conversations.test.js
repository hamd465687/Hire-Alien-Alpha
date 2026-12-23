/* =====================================================================
   crm-shows-only-real-conversations.test.js
   ---------------------------------------------------------------------
   THE OWNER'S REPORT: "the CRM interface displays unnecessary and
   irrelevant cards, such as random incoming-call addresses or other
   unrelated information alongside the actual card representing a call
   made to the AI agent."

   THE CAUSE, WHICH IS NOT A LAYOUT PROBLEM

   The app's /chat endpoint answers two quite different things that
   happen to arrive by the same route:

     - a real customer message from WhatsApp or a website, which should
       absolutely open a CRM card; and
     - the AGENT asking its own documents something in the middle of a
       phone call — "what size pizzas do we do?" — because the documents
       live on the business's computer and the call is bridged on the
       platform.

   /chat could not tell them apart. So one phone call produced TWO
   cards: the real one, keyed `call:<id>`, and a second keyed to the
   conversation id, holding the agent's own question filed as the
   customer's words and the answer from the documents filed as the
   reply. Not what anybody said, sitting next to the card that was.

   The same lookup counted as a message handled, so a call that checked
   three prices reported four conversations — part of why the figures
   read wrong.

   WHAT THIS PROVES, by driving the real runtime with real documents:
     1. A customer message opens exactly one card.
     2. An internal lookup opens NONE, and is not written into the card
        the call already has.
     3. An internal lookup is not counted as work done for a customer.
     4. The lookup still gets its answer — a guard that breaks the thing
        it guards is worse than the fault, because the agent would then
        tell a caller it cannot check anything.
===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');

const { createRuntimeInstance } = require('../../desktop-app/runtime-core/server-core');

const RUNTIME_PORT = 4973;
const AI_PORT = 4972;
const DATA_DIR = path.join(os.tmpdir(), `crm-internal-${process.pid}`);
const KNOWLEDGE = path.join(DATA_DIR, 'knowledge');

let aiMock, runtime;

function startAiMock() {
  aiMock = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      if (/\/chat\/completions$/.test(req.url)) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
          choices: [{ message: { role: 'assistant', content: 'We do small, medium and large.' } }],
          usage: { prompt_tokens: 40, completion_tokens: 9 },
        }));
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
  });
  return new Promise(r => aiMock.listen(AI_PORT, '127.0.0.1', r));
}

function request(pathname, { method = 'GET', body } = {}) {
  return new Promise((resolve) => {
    let data = null;
    const headers = {};
    if (body !== undefined) { data = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
    if (data) headers['Content-Length'] = Buffer.byteLength(data);
    const req = http.request({ host: '127.0.0.1', port: RUNTIME_PORT, path: pathname, method, headers }, (res) => {
      let b = ''; res.on('data', d => { b += d; });
      res.on('end', () => { let p; try { p = JSON.parse(b); } catch { p = b; } resolve({ status: res.statusCode, body: p }); });
    });
    req.on('error', e => resolve({ status: 0, body: { error: e.message } }));
    if (data) req.write(data);
    req.end();
  });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

before(async () => {
  fs.mkdirSync(KNOWLEDGE, { recursive: true });
  fs.writeFileSync(path.join(KNOWLEDGE, 'menu.txt'),
    'Pizza sizes: small 10 inch, medium 12 inch, large 16 inch.\nWe deliver within 3 miles.\n');
  await startAiMock();
  runtime = createRuntimeInstance({
    name: 'Maria',
    company: "Joe's Pizza",
    role: 'orders',
    tone: 'friendly',
    instructions: 'Take pizza orders.',
    port: RUNTIME_PORT,
    knowledge_folder: KNOWLEDGE,
    data_dir: DATA_DIR,
    privacy_key: 'crm-internal-test-key',
    agent_id: 'agt_internal',
    ai_endpoint: {
      provider: 'openai-compatible',
      base_url: `http://127.0.0.1:${AI_PORT}/v1`,
      api_key: 'sk-test',
      model: 'gpt-6.1-sol',
    },
  }, () => {});
  await runtime.start();
  await sleep(600);
});

after(async () => {
  try { if (runtime && runtime.stop) await runtime.stop(); } catch { /* already down */ }
  if (aiMock) aiMock.close();
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch { /* gone */ }
});

async function cards() {
  const r = await request('/crm');
  return (r.body && r.body.records) || [];
}

test('a real customer message opens exactly one card', async () => {
  const sent = await request('/chat', {
    method: 'POST',
    body: {
      message: 'Do you deliver to 94110?',
      channel: 'whatsapp',
      conversation_id: 'wa:1',
      from: '+14155551212',
    },
  });
  assert.strictEqual(sent.status, 200, 'a customer must get an answer');
  await sleep(200);

  const list = await cards();
  assert.strictEqual(list.length, 1, `expected one card, found ${list.length}`);
  assert.strictEqual(list[0].channel, 'whatsapp');
});

test('the agent looking something up mid-call opens NO card', async () => {
  const before = await cards();

  /* Exactly the request a phone call makes: the voice tool asks the
     business's own documents a question, over the open link, which
     lands here. */
  const lookup = await request('/chat', {
    method: 'POST',
    body: {
      message: 'What sizes of pizza do we do?',
      channel: 'phone',
      conversation_id: 'phone:call_abc',
      from: 'phone:call_abc',
      internal: true,
    },
  });

  /* THE GUARD MUST NOT BREAK THE THING IT GUARDS.
     If this stops working the agent tells a caller it cannot check
     anything — which is a worse fault than the stray card, and one
     this product has already shipped once. */
  assert.strictEqual(lookup.status, 200,
    'the lookup got no answer, so the agent would tell the caller it cannot check anything');
  assert.ok(lookup.body && lookup.body.reply, 'the lookup must come back with an answer');

  await sleep(200);
  const after = await cards();
  assert.strictEqual(after.length, before.length,
    `The agent's own question opened a CRM card. That is the owner's report: a card holding `
    + 'the agent\'s words filed as the customer\'s, beside the real one. '
    + `Cards before: ${before.length}, after: ${after.length}.`);

  /* And it must not have been filed into an existing card either —
     which would put the agent's internal question into the middle of
     somebody's conversation. */
  for (const card of after) {
    const texts = (card.transcript || []).map(t => t.text).join(' | ');
    assert.ok(!/sizes of pizza do we do/i.test(texts),
      `the agent's internal question was written into a customer's conversation: ${texts}`);
  }
});

test('a lookup is not counted as a conversation the employee handled', async () => {
  /* Read from the runtime instance rather than over HTTP: these are the
     very figures the app's own Stats screen and daily report are built
     from, so asking the same function they ask is the point. */
  const wasMessages = runtime.getStats().todayMessages;
  assert.strictEqual(typeof wasMessages, 'number', 'the runtime should report today\'s messages');

  for (let i = 0; i < 3; i++) {
    await request('/chat', {
      method: 'POST',
      body: {
        message: `What is the price of a large? (${i})`,
        channel: 'phone',
        conversation_id: 'phone:call_xyz',
        from: 'phone:call_xyz',
        internal: true,
      },
    });
  }
  await sleep(300);

  assert.strictEqual(runtime.getStats().todayMessages, wasMessages,
    'Three internal lookups were counted as three conversations handled. A chatty call that '
    + 'checks three prices then reports four conversations, which is part of why the owner '
    + 'reads these figures as wrong.');
});

test('and a customer message IS still counted', async () => {
  const wasMessages = runtime.getStats().todayMessages;

  await request('/chat', {
    method: 'POST',
    body: { message: 'Can I get a large margherita?', channel: 'whatsapp', conversation_id: 'wa:2', from: '+14155559999' },
  });
  await sleep(300);

  assert.strictEqual(runtime.getStats().todayMessages, wasMessages + 1,
    'skipping internal lookups must not have switched off counting altogether');
});

/* =====================================================================
   AND THE FLAG MUST SURVIVE THE JOURNEY
   ---------------------------------------------------------------------
   The tests above post to the app's /chat endpoint directly, which
   proves the app honours the flag. They say nothing about whether the
   flag ever ARRIVES — and it travels three hops to get there:

       the voice tool asks  ->  agent-link builds the work item
         ->  the collector posts it to /chat on the owner's computer

   Found by mutation: breaking the middle hop — agent-link no longer
   setting `internal` — broke none of the tests above, because they
   skipped that hop entirely. A fix that is only tested at its
   destination is a fix that can be silently disconnected at its
   source, which is the exact shape of several faults in this product's
   history.
===================================================================== */
const { test: t2 } = require('node:test');
const { EventEmitter } = require('events');

t2('agent-link carries the internal flag to the owner\'s computer', () => {
  const agentLink = require('../agent-link');

  /* A stand-in for the app's held socket that records what it is sent. */
  const sent = [];
  const ws = new EventEmitter();
  ws.readyState = 1;
  ws.send = (raw) => { try { sent.push(JSON.parse(raw)); } catch { sent.push(raw); } };
  ws.close = () => {};

  const agentId = 'agt_internal_flag';
  agentLink.register(agentId, ws, { machineId: 'test' });

  /* The lookup a phone call makes. The promise is deliberately not
     awaited — nothing is going to answer this socket, and what is
     under test is what went down it. */
  agentLink.ask(agentId, {
    text: 'What sizes do we do?', channel: 'phone',
    conversationId: 'phone:call_1', sender: '+14155551212', internal: true,
  }, { timeoutMs: 1000 }).catch(() => { /* expected: nothing answers */ });

  const lookup = sent.find(w => w && w.type === 'chat');
  assert.ok(lookup, 'nothing was sent to the owner\'s computer at all');
  assert.strictEqual(lookup.internal, true,
    'The lookup reached the owner\'s computer WITHOUT being marked internal, so the app has no '
    + 'way to tell it from a customer message and will open a CRM card for it.');

  /* And a real customer message must NOT be marked, or the fix would
     switch off the CRM for everybody. */
  agentLink.ask(agentId, {
    text: 'Do you deliver?', channel: 'whatsapp',
    conversationId: 'wa:1', sender: '+14155559999',
  }, { timeoutMs: 1000 }).catch(() => { /* expected */ });

  const customer = sent.filter(w => w && w.type === 'chat').pop();
  assert.strictEqual(customer.internal, false,
    'a real customer message was marked internal, which would stop it reaching the CRM at all');
});

t2('the collector forwards the flag rather than dropping it', () => {
  /* The last hop. The collector builds the body that /chat reads, and
     a field it does not copy is a field the app never sees. */
  const src = fs.readFileSync(
    path.join(__dirname, '..', '..', 'desktop-app', 'runtime-core', 'message-collector.js'), 'utf8');
  assert.match(src, /internal: work\.internal === true/,
    'the collector does not pass `internal` on to /chat, so the app cannot tell an internal '
    + 'lookup from a customer message however carefully the platform marked it');
});

/* =====================================================================
   AND THE OTHER ROUTE A LOOKUP TAKES
   ---------------------------------------------------------------------
   THE OWNER'S REPORT, with a screenshot: a card in the Orders section
   titled `phone:call_4J-pM05Yk9IP`, with "Do this: Read and reply if
   needed", whose "customer message" was the agent's own question about
   delivery and the menu. A card with nothing in it that anyone could
   act on, sitting beside the real one for the same call.

   The guard above was real and it had a hole beside it. A document
   lookup during a call takes ONE OF TWO ROUTES — over the open link,
   or, for an install that is directly reachable, a plain request to
   /chat. The first sends `internal: true`. The second sends
   `lookup_only: true` and always has.

   Nothing on this side has ever read `lookup_only`. Two names for one
   idea, one of them understood and one of them ignored: the same shape
   of fault as the two copies of the widget and the two places a website
   was recorded. The guard tested perfectly and the fault shipped
   anyway, because the test used the name that worked.

   The title in the screenshot is the proof of which route it took:
   `phone:call_...` is the conversation id, which is what this endpoint
   files a card under when no caller number is given — and the link
   route always gives one.
===================================================================== */
test('A LOOKUP ON THE OTHER ROUTE OPENS NO CARD EITHER', async () => {
  const before = await cards();

  /* Exactly what backend/voice/tools.js sends on that route — not a
     tidied-up version of it. */
  const lookup = await request('/chat', {
    method: 'POST',
    body: {
      message: 'Do you offer delivery for pizza orders, and is a small pepperoni pizza '
        + 'available on the menu?',
      channel: 'phone',
      conversation_id: 'phone:call_4J-pM05Yk9IP',
      lookup_only: true,
    },
  });

  assert.strictEqual(lookup.status, 200,
    'the lookup got no answer, so the agent would tell the caller it cannot check anything');
  assert.ok(lookup.body && lookup.body.reply, 'the lookup must come back with an answer');

  await sleep(200);
  const after = await cards();
  assert.strictEqual(after.length, before.length,
    'The agent asked its own documents a question and a card appeared in the Orders section '
    + 'for it — titled with the call\'s internal id, holding the agent\'s words as though a '
    + 'customer had spoken them, and with nothing in it anyone can act on. That is the '
    + `owner's screenshot exactly. Cards before: ${before.length}, after: ${after.length}.`);

  for (const card of after) {
    const texts = (card.transcript || []).map(t => t.text).join(' | ');
    assert.ok(!/offer delivery for pizza orders/i.test(texts),
      `the agent's own question was written into a customer's conversation: ${texts}`);
  }
});

test('and neither route is counted as work the employee did', async () => {
  const wasMessages = runtime.getStats().todayMessages;
  for (let i = 0; i < 3; i += 1) {
    await request('/chat', {
      method: 'POST',
      body: {
        message: `What is on the menu, question ${i}?`,
        channel: 'phone',
        conversation_id: 'phone:call_other_route',
        lookup_only: true,
      },
    });
  }
  await sleep(200);
  assert.strictEqual(runtime.getStats().todayMessages, wasMessages,
    'Three of the agent\'s own lookups were counted as three customers handled. The owner '
    + 'then asks how many conversations it had today and is told a number that is mostly '
    + 'the agent talking to itself.');
});

/* =====================================================================
   AND A CARD NEVER SHOWS THIS SYSTEM'S OWN IDS AS A PERSON
   ---------------------------------------------------------------------
   The screenshot's card named its customer "phone:call_4J-pM05Yk9IP".
   That is our id for the call. The cause of that card is fixed above,
   but a card is read by a person, and an id tells them nothing except
   that the software is confused — so the display is made safe on its
   own as well.
===================================================================== */
test('an internal id is never stored as the person on the other end', () => {
  const { realIdentity } = require('../../desktop-app/runtime-core/crm');

  for (const id of ['phone:call_4J-pM05Yk9IP', 'call_4J-pM05Yk9IP', 'website:conv_x9',
    'conv_abc123', 'whatsapp:wamid.ABC']) {
    assert.strictEqual(realIdentity(id), null,
      `"${id}" is one of our own ids and would be shown to the owner as the customer`);
  }

  /* And a real identity is never thrown away, which would be the same
     fault in the other direction. */
  for (const real of ['+923001234567', '07700 900123', 'joe@example.com', 'Tony']) {
    assert.strictEqual(realIdentity(real), real,
      `a real contact "${real}" was discarded`);
  }
});

test('AND THE RECORD ITSELF USES IT — not just the function in isolation', () => {
  /* Testing the helper alone proved nothing about the card the owner
     sees: deleting its use in the record left every assertion above
     passing. Found by removing the fix and watching the tests stay
     green, which is the only way that kind of gap shows up. */
  const os = require('os');
  const fsx = require('fs');
  const pathx = require('path');
  const { Crm } = require('../../desktop-app/runtime-core/crm');

  const dir = pathx.join(os.tmpdir(), `crm-id-${process.pid}-${Date.now()}`);
  fsx.mkdirSync(dir, { recursive: true });
  const crm = new Crm({ agentId: 'agt_id_test', dataDir: dir, onChange: () => {} });

  const r = crm.touch({
    channel: 'phone',
    from: 'phone:call_4J-pM05Yk9IP',
    callId: 'call_4J-pM05Yk9IP',
    turn: { who: 'customer', text: 'hello' },
  });

  assert.strictEqual(r.from, null,
    'The card stores our own id for the call as the person on the other end, so the owner '
    + `reads "phone:call_4J-pM05Yk9IP" where a name or a number belongs. Got: ${r.from}`);

  const real = crm.touch({
    channel: 'phone', from: '+14155550111', callId: 'call_real',
    turn: { who: 'customer', text: 'hello' },
  });
  assert.strictEqual(real.from, '+14155550111',
    'a real caller number was discarded, which is the same fault the other way round');

  fsx.rmSync(dir, { recursive: true, force: true });
});

test('the platform sends a flag the app understands on BOTH lookup routes', () => {
  /* A source check, because the two routes are in different files and
     the fault was that one of them used a name nothing read. */
  const fs = require('fs');
  const path = require('path');
  const tools = fs.readFileSync(
    path.join(__dirname, '..', 'voice', 'tools.js'), 'utf-8');

  const linkRoute = tools.slice(tools.indexOf('agentLink.ask'));
  assert.match(linkRoute.slice(0, 2000), /internal:\s*true/,
    'the lookup over the open link no longer marks itself internal');

  const directRoute = tools.slice(tools.indexOf("'/chat'"));
  assert.match(directRoute.slice(0, 2000), /internal:\s*true/,
    'the direct lookup route sends only `lookup_only`, which older apps read and newer ones '
    + 'do too — but the app that shipped in between reads only `internal`, and for it every '
    + "lookup opens a junk card in the owner's Orders section");
});
