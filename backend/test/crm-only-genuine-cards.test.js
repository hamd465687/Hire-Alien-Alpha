/* =====================================================================
   crm-only-genuine-cards.test.js
   ---------------------------------------------------------------------
   THE OWNER'S REPORT, for the second time, with a screenshot the first
   time: "why it show crm cards like these phone : call then some random
   number and just 1 conversation ... it's irrelevant like just the
   cards showing phone call coming from a genuine number should be
   displayed there not any kind of irrelevant cards."

   The LAST round fixed the two routes a document lookup takes, and the
   tests for it pass. The owner is still looking at the card. Three
   things were missed, and none of them is the lookup routes.

   1. NOTHING EVER CLEANED UP WHAT WAS ALREADY THERE.
      The guard stops new junk cards being written. The owner's CRM file
      on their own computer still holds every one written before it, and
      it is loaded and displayed on every start. A fix that only applies
      to future data leaves the complaint exactly as it was — which is
      why the same screenshot came back.

   2. THE OWNER'S OWN TEST CHAT OPENS A CUSTOMER CARD.
      /test-chat exists so trying the agent out "never gets confused
      with real customer traffic". It shares its handler with /chat and
      sends nothing to say which route it came in on, so every message
      the owner typed into the test box opened a card in their Orders
      section, titled with a conversation id. Same fault class as the
      lookup routes: one idea, and the only thing that knew the
      difference was the door it came through.

   3. A CONVERSATION ID COULD STILL BECOME A PERSON.
      /chat keyed its record off `from || conversation_id || <generated
      id>` and then used that same value as the person on the other end.
      One value doing two jobs. realIdentity() scrubs the display, but
      only for the shapes it knows; the honest fix is that a
      conversation id is never offered as an identity in the first
      place.

   WHAT THIS PROVES, with the real runtime and a real CRM file:
     - a junk record already on disk is neither shown nor counted, and
       is gone from the file after a restart;
     - a REAL call is still shown, including one with a withheld number,
       and a phone order with no call id is still shown;
     - the owner's test chat leaves no card;
     - no card ever names a conversation id as the customer.
===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');

const APP = path.join(__dirname, '..', '..', 'desktop-app', 'runtime-core');
const { createRuntimeInstance } = require(path.join(APP, 'server-core'));
const { Crm } = require(path.join(APP, 'crm'));

const RUNTIME_PORT = 4981;
const AI_PORT = 4982;
const DATA_DIR = path.join(os.tmpdir(), `crm-genuine-${process.pid}`);
const KNOWLEDGE = path.join(DATA_DIR, 'knowledge');
const AGENT_ID = 'agt_genuine';

let aiMock, runtime;

function startAiMock() {
  aiMock = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      if (/\/chat\/completions$/.test(req.url)) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
          choices: [{ message: { role: 'assistant', content: 'Yes, we deliver.' } }],
          usage: { prompt_tokens: 30, completion_tokens: 5 },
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
const crmFile = () => path.join(DATA_DIR, `crm-${AGENT_ID}.json`);

/* The owner's file, as it is on their computer right now: one junk card
   written by an older release, and one real call beside it. Written
   BEFORE the runtime starts, because loading it is what has to be
   proved. */
function seedTheOwnersFile() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const junk = {
    id: 'rec_junk1',
    key: 'phone:call_4J-pM05Yk9IP',
    channel: 'phone',
    from: 'phone:call_4J-pM05Yk9IP',
    callId: null,
    kind: 'enquiry',
    customer: { name: null, phone: null, email: null },
    intent: null,
    status: 'new',
    priority: 'normal',
    action: 'Read and reply if needed',
    reference: null,
    details: {},
    notes: [],
    transcript: [{
      who: 'customer',
      text: 'Do you offer delivery for pizza orders, and is a small pepperoni pizza available?',
      at: new Date().toISOString(),
    }],
    live: false,
    createdAt: new Date().toISOString(),
    lastSeenAt: new Date().toISOString(),
  };
  const realCall = {
    id: 'rec_real1',
    key: 'call:call_realone',
    channel: 'phone',
    from: '+14155550123',
    callId: 'call_realone',
    kind: 'order',
    customer: { name: 'Tony', phone: '+14155550123', email: null },
    intent: 'Large pepperoni',
    status: 'in_progress',
    priority: 'high',
    action: 'Make the pizza',
    reference: 'ORD-9001',
    details: { items: ['large pepperoni'] },
    notes: [],
    transcript: [{ who: 'customer', text: 'One large pepperoni please', at: new Date().toISOString() }],
    live: false,
    createdAt: new Date().toISOString(),
    lastSeenAt: new Date().toISOString(),
  };
  /* A call that really happened from a withheld number. Nothing in it
     says who rang, which is exactly how a junk card looks from the
     outside — so if the cleanup is written carelessly this one goes
     too, and the owner loses a real conversation. */
  const withheld = {
    id: 'rec_withheld',
    key: 'call:call_withheld',
    channel: 'phone',
    from: null,
    callId: 'call_withheld',
    kind: 'enquiry',
    customer: { name: null, phone: null, email: null },
    intent: 'Asked about opening hours',
    status: 'new',
    priority: 'normal',
    action: 'Read and reply if needed',
    reference: null,
    details: {},
    notes: [],
    transcript: [{ who: 'customer', text: 'What time do you close?', at: new Date().toISOString() }],
    live: false,
    createdAt: new Date().toISOString(),
    lastSeenAt: new Date().toISOString(),
  };
  /* A phone order that arrived on /record without a call id. It has a
     reference the customer is holding, so it is work however it was
     keyed. */
  const orderNoCallId = {
    id: 'rec_order_nocall',
    key: 'phone:+14155550999',
    channel: 'phone',
    from: '+14155550999',
    callId: null,
    kind: 'order',
    customer: { name: null, phone: '+14155550999', email: null },
    intent: 'Two margheritas',
    status: 'in_progress',
    priority: 'high',
    action: 'Make the pizzas',
    reference: 'ORD-9002',
    details: { items: ['margherita', 'margherita'] },
    notes: [],
    transcript: [],
    live: false,
    createdAt: new Date().toISOString(),
    lastSeenAt: new Date().toISOString(),
  };
  fs.writeFileSync(crmFile(),
    JSON.stringify({ version: 1, records: [junk, realCall, withheld, orderNoCallId] }, null, 2), 'utf-8');
}

before(async () => {
  fs.mkdirSync(KNOWLEDGE, { recursive: true });
  fs.writeFileSync(path.join(KNOWLEDGE, 'menu.txt'), 'We deliver within 3 miles.\n');
  seedTheOwnersFile();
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
    privacy_key: 'crm-genuine-test-key',
    agent_id: AGENT_ID,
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

test('THE CARD IN THE OWNER\'S SCREENSHOT IS NOT ON THE SCREEN', async () => {
  const list = await cards();
  const junk = list.find(r => r.id === 'rec_junk1');
  assert.strictEqual(junk, undefined,
    'The card the owner photographed is still displayed. It was written by an older release '
    + 'and is sitting in their CRM file; the guard added last round only stops NEW ones. '
    + 'A fix that does not touch what is already on disk leaves the complaint untouched.');
});

test('and the real conversations beside it are all still there', async () => {
  const list = await cards();
  const ids = list.map(r => r.id);
  for (const keep of ['rec_real1', 'rec_withheld', 'rec_order_nocall']) {
    assert.ok(ids.includes(keep),
      `${keep} was removed. Cleaning up junk must not cost the owner a real conversation: `
      + 'a withheld number and an order with no call id both look anonymous from the outside. '
      + `Shown: ${ids.join(', ')}`);
  }
});

test('the junk card is not in the counts either', async () => {
  const r = await request('/crm');
  const counts = r.body && r.body.counts;
  assert.ok(counts, 'no counts came back');
  assert.strictEqual(counts.total, 3,
    `The headline figure still counts the junk card, so the owner reads "4 this quarter" `
    + `for three conversations. Got ${counts.total}.`);
});

test('and it is gone from the file, not merely hidden', async () => {
  /* Hiding it would mean it comes back the moment anything else reads
     the file, and would leave the owner's own data holding a record of
     a conversation that never happened. */
  const raw = JSON.parse(fs.readFileSync(crmFile(), 'utf-8'));
  const ids = (raw.records || []).map(r => r.id);
  assert.ok(!ids.includes('rec_junk1'),
    `the junk record is still written back to the owner's own file: ${ids.join(', ')}`);
  assert.ok(ids.includes('rec_real1'), 'a real record was dropped from the file');
});

test('THE OWNER TRYING THEIR OWN AGENT OUT LEAVES NO CUSTOMER CARD', async () => {
  const before = await cards();

  /* Exactly what the app sends when the owner types into the test box:
     no channel, no sender, just a message and a conversation id. */
  const sent = await request('/test-chat', {
    method: 'POST',
    body: { message: 'hello, testing you', conversation_id: 'conv_ownertest1' },
  });
  assert.strictEqual(sent.status, 200, 'the test box must still get a reply');
  assert.ok(sent.body && sent.body.reply, 'the test box got no reply');

  await sleep(250);
  const after = await cards();
  assert.strictEqual(after.length, before.length,
    'The owner tried their own agent out and it opened a card in their Orders section, '
    + 'titled with a conversation id. /test-chat exists so that testing "never gets confused '
    + 'with real customer traffic", and it shares its handler with /chat without saying which '
    + `door it came in by. Cards before: ${before.length}, after: ${after.length}.`);
});

test('a real website visitor DOES still open a card', async () => {
  /* The other direction of the same fix: if marking the test route
     switched the website off, every real visitor would vanish. */
  const before = await cards();
  const sent = await request('/chat', {
    method: 'POST',
    body: { message: 'Do you deliver to Shadman?', channel: 'website', conversation_id: 'conv_realvisitor' },
  });
  assert.strictEqual(sent.status, 200);
  await sleep(250);
  const after = await cards();
  assert.strictEqual(after.length, before.length + 1,
    'a real website visitor no longer opens a card, so the fix for the test box switched off '
    + 'the website as well');
});

test('NO CARD EVER NAMES A CONVERSATION ID AS THE CUSTOMER', async () => {
  const list = await cards();
  for (const r of list) {
    const shown = r.from || '';
    assert.ok(!/^(phone|website|whatsapp|instagram|messenger|sms|email):|^(call|conv|rec)_/i.test(shown),
      `a card offers "${shown}" as the person on the other end. That is one of our own ids, `
      + 'and it tells the owner nothing except that the software is confused.');
  }
});

/* =====================================================================
   AND THE SCREEN THE OWNER IS ACTUALLY LOOKING AT
   ---------------------------------------------------------------------
   Everything above is the agent's side. The last step between an id and
   the owner's eyes is the renderer, and three of its screens read the
   same field. Rather than assert that some text appears in the file —
   which a disabled branch would also satisfy, and has, in this project
   before — the shipped functions are lifted out of the file and RUN.
===================================================================== */
function labelFunctionsFromTheRealRenderer() {
  const src = fs.readFileSync(
    path.join(__dirname, '..', '..', 'desktop-app', 'renderer', 'renderer.js'), 'utf8');

  const pick = (re, what) => {
    const m = src.match(re);
    assert.ok(m, `${what} is not in renderer.js any more, so the cards are drawn by something `
      + 'other than the code this test checks');
    return m[0];
  };

  const shape = pick(/const OUR_OWN_ID_SHAPE = [^\n]+/, 'the id pattern');
  const realContact = pick(/function realContact\(value\) \{[\s\S]*?\n\}/, 'realContact()');
  const anonymous = pick(/const ANONYMOUS = \{[\s\S]*?\n  \};/, 'the anonymous labels');
  const whoLabel = pick(/function whoLabel\(r\) \{[\s\S]*?\n  \}/, 'whoLabel()');

  // eslint-disable-next-line no-new-func
  return new Function(`${shape}\n${realContact}\n${anonymous}\n${whoLabel}\n`
    + 'return { realContact, whoLabel };')();
}

/* =====================================================================
   A CONVERSATION ID THAT LOOKS NOTHING LIKE ONE OF OUR IDS
   ---------------------------------------------------------------------
   Found by mutation: putting the old `from || conversation_id` line
   back broke nothing, because every id this app generates for itself
   starts "conv_" and the display guard recognises that shape.

   Meta's thread ids do not. They are plain numbers — 17841412345678 —
   and a plain number sails through any pattern that is looking for our
   own prefixes. It would be printed as the customer, and worse, it
   looks enough like a phone number to be dialled.

   This is exactly why the fix is structural and not a pattern: a
   conversation id is never offered as an identity, so there is no
   shape left to recognise.
===================================================================== */
test('A NUMERIC THREAD ID NEVER BECOMES THE CUSTOMER', async () => {
  const sent = await request('/chat', {
    method: 'POST',
    body: {
      message: 'hi there',
      channel: 'instagram',
      conversation_id: '17841412345678',
    },
  });
  assert.strictEqual(sent.status, 200);
  await sleep(250);

  const card = (await cards()).find(r => r.channel === 'instagram');
  assert.ok(card, 'a real Instagram message no longer opens a card at all');
  assert.strictEqual(card.from, null,
    `Meta's thread id became the person on the other end: "${card.from}". It is not one of our `
    + 'own id shapes, so no pattern catches it, and it looks enough like a phone number to be '
    + 'dialled by somebody trying to ring the customer back.');
  assert.strictEqual(card.key, 'instagram:17841412345678',
    `the thread must still key the record so the customer's next message grows this card: ${card.key}`);
});

/* The two redundant guards. The cleanup on load means list() and
   counts() normally never see one of these, so removing either changed
   nothing and no test noticed — they were belt-and-braces with nothing
   holding them up. A record is put in front of them directly. */
test('the list and the counts both refuse a junk card on their own', () => {
  const dir = path.join(os.tmpdir(), `crm-guard-${process.pid}-${Date.now()}`);
  fs.mkdirSync(dir, { recursive: true });
  const crm = new Crm({ agentId: 'agt_guard', dataDir: dir, onChange: () => {}, log: () => {} });

  const real = crm.touch({
    channel: 'phone', from: '+14155550123', callId: 'call_g1',
    turn: { who: 'customer', text: 'one large pepperoni' },
  });
  assert.ok(real, 'the real record was not created');

  /* Straight into the loaded set, as though it had got past everything
     upstream — which is the only thing these two guards are for. */
  crm.records.push({
    id: 'rec_pushed_junk',
    key: 'phone:call_pushed',
    channel: 'phone',
    from: null,
    callId: null,
    customer: {},
    details: {},
    notes: [],
    transcript: [{ who: 'customer', text: 'what is on the menu?' }],
    status: 'new',
    reference: null,
    createdAt: new Date().toISOString(),
    lastSeenAt: new Date().toISOString(),
  });

  const shown = crm.list({}).map(r => r.id);
  assert.ok(!shown.includes('rec_pushed_junk'),
    `list() handed a junk card to the screen: ${shown.join(', ')}`);
  assert.strictEqual(crm.counts().total, 1,
    `counts() counted the junk card, so the headline figure and the list disagree: `
    + `${crm.counts().total}`);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('THE CARD PRINTS A PERSON OR SAYS PLAINLY THAT NOBODY TOLD US', () => {
  const { whoLabel } = labelFunctionsFromTheRealRenderer();

  /* The owner's screenshot, through the real function. */
  assert.strictEqual(
    whoLabel({ channel: 'phone', from: 'phone:call_4J-pM05Yk9IP', customer: {} }),
    'A caller',
    'the card still prints our own id for the call where a name belongs');

  for (const id of ['call_4J-pM05Yk9IP', 'conv_abc123', 'website:conv_x9', 'wamid.ABC']) {
    const shown = whoLabel({ channel: 'website', from: id, customer: {} });
    assert.strictEqual(shown, 'Someone on the website',
      `"${id}" reached the card as the customer and was shown as "${shown}"`);
  }

  /* And a real contact is never replaced by a label, which would be the
     same fault the other way round — the owner would lose the number
     they need in order to ring somebody back. */
  assert.strictEqual(whoLabel({ channel: 'phone', from: '+14155550123', customer: {} }),
    '+14155550123', 'a real caller number was hidden behind a label');
  assert.strictEqual(whoLabel({ channel: 'phone', from: null, customer: { name: 'Tony' } }),
    'Tony', 'a real name was hidden behind a label');
  assert.strictEqual(whoLabel({ channel: 'whatsapp', from: null, customer: {} }),
    'Someone on WhatsApp', 'the channel is not named, so the owner cannot tell where it came from');
});

test('a conversation id is never offered as an identity in the first place', () => {
  /* Not the display guard — the input. /chat used one value for two
     jobs: keying the record AND naming the person. realIdentity()
     scrubs the shapes it recognises; a value that is never offered
     cannot be missed by a pattern.

     Keying must be unchanged, or every website visitor's follow-up
     message starts a new card. */
  const dir = path.join(os.tmpdir(), `crm-key-${process.pid}-${Date.now()}`);
  fs.mkdirSync(dir, { recursive: true });
  const crm = new Crm({ agentId: 'agt_key_test', dataDir: dir, onChange: () => {} });

  const first = crm.touch({
    channel: 'website', conversationId: 'conv_abc',
    turn: { who: 'customer', text: 'hello' },
  });
  const second = crm.touch({
    channel: 'website', conversationId: 'conv_abc',
    turn: { who: 'customer', text: 'are you there?' },
  });
  assert.strictEqual(first.id, second.id,
    'two messages in one website conversation opened two cards: the conversation id no longer '
    + 'keys the record, so every follow-up looks like a new customer');
  assert.strictEqual(first.from, null,
    `the conversation id became the person on the other end: ${first.from}`);
  assert.strictEqual(first.key, 'website:conv_abc',
    `the key changed shape, which orphans every conversation already on disk: ${first.key}`);

  /* A real sender still keys and names the record exactly as before. */
  const wa = crm.touch({
    channel: 'whatsapp', from: '+14155551212', conversationId: 'wa:thread1',
    turn: { who: 'customer', text: 'hi' },
  });
  assert.strictEqual(wa.from, '+14155551212', 'a real sender was discarded');
  assert.strictEqual(wa.key, 'whatsapp:+14155551212',
    `a real sender must still key the record as it always did: ${wa.key}`);

  fs.rmSync(dir, { recursive: true, force: true });
});
