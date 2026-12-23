/* =====================================================================
   crm-role-records.test.js
   ---------------------------------------------------------------------
   "AI AGENT MUST PUT EVERY REAL TIME RECORD IN THAT CORRECTLY AND EVERY
    DETAIL SPECIFIC TO THEIR ROLE ... AN ORDER TAKER AGENT RECEIVES AND
    BOOKS AN ORDER ON WHATSAPP, IN THE CRM IT SHOULD LIST FROM WHERE THE
    ORDER RECEIVED AS WHATSAPP, TIME ORDER WAS PLACED, DETAILS OF THE
    CUSTOMER WHO PLACES THE ORDER, DETAILS OF THE ORDER ... AND NOTES
    SECTION TOO. SIMILARLY A COMPLAINT TAKER AGENT ..."

   Before this, every conversation did become a live record — but the
   record was the same shape whatever the agent's job was, and its
   captured fields were drawn by turning key names into words. An order
   read:

       delivery_or_pickup   delivery
       order_complete       true

   which is data, not a record of an order. Four things were missing on
   every role: an exact time rather than "20 min ago", the customer's
   details as a block, the role's own fields with labels a shop owner
   would use, and somewhere to write anything else down.

   Each role now declares its own record in roles/crm-shapes.js, and
   that one declaration drives three things that used to be written
   separately: what the model is asked to capture, what the app's panel
   renders, and what a spreadsheet row carries. Deriving them from one
   place is what stops them disagreeing.

   These tests run the REAL agent runtime with a real documents folder,
   and a model stand-in that returns the hidden data block the prompt
   actually asks for — so what is asserted is what a real conversation
   would leave behind.
===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createRuntimeInstance } = require('../../desktop-app/runtime-core/server-core');
const shapes = require('../../desktop-app/runtime-core/roles/crm-shapes');

const AI_PORT = 4993;
let aiServer;
let replyFor = () => 'Hello.';

before(async () => {
  aiServer = http.createServer((req, res) => {
    let b = '';
    req.on('data', d => b += d);
    req.on('end', () => {
      let p = {};
      try { p = JSON.parse(b || '{}'); } catch { /* ignore */ }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: replyFor(JSON.stringify(p.messages || [])) } }],
        usage: { prompt_tokens: 40, completion_tokens: 15 },
      }));
    });
  });
  await new Promise(r => aiServer.listen(AI_PORT, '127.0.0.1', r));
});
after(() => { try { aiServer && aiServer.close(); } catch { /* closed */ } });

function post(port, pathname, body) {
  return new Promise((resolve) => {
    const data = JSON.stringify(body);
    const rq = http.request({
      host: '127.0.0.1', port, path: pathname, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
    }, (res) => { let s = ''; res.on('data', d => s += d); res.on('end', () => { let j; try { j = JSON.parse(s); } catch { j = s; } resolve({ status: res.statusCode, body: j }); }); });
    rq.on('error', e => resolve({ status: 0, body: { error: e.message } }));
    rq.write(data); rq.end();
  });
}
function get(port, pathname) {
  return new Promise((resolve) => {
    const rq = http.request({ host: '127.0.0.1', port, path: pathname, method: 'GET' }, (res) => {
      let s = ''; res.on('data', d => s += d);
      res.on('end', () => { let j; try { j = JSON.parse(s); } catch { j = s; } resolve({ status: res.statusCode, body: j }); });
    });
    rq.on('error', () => resolve({ status: 0, body: {} }));
    rq.end();
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* Runs one real agent of a given role, sends it one customer message,
   and hands back what the CRM screen would be given. */
async function conversationAs(role, port, customerMessage, modelReply) {
  replyFor = () => modelReply;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `crmrole-${role}-`));
  const knowledge = path.join(dir, 'k');
  fs.mkdirSync(knowledge);
  fs.writeFileSync(path.join(knowledge, 'info.txt'),
    'Margherita Pizza $11.50\nGarlic Bread $4.25\nRefund policy: full refund for a late or cold delivery.\n'
    + 'Open 11am to 11pm. We hire kitchen staff. Appointments available weekdays.\n');

  const rt = createRuntimeInstance({
    name: 'Agent', role, tone: 'friendly', instructions: 'Do your job.',
    port, knowledge_folder: knowledge, data_dir: dir, privacy_key: 'k',
    agent_id: `agt_${role}`, runtime_key: 'rk',
    ai_endpoint: {
      provider: 'openai-compatible',
      base_url: `http://127.0.0.1:${AI_PORT}/v1`,
      api_key: 'sk', model: 'm',
    },
  }, () => {});
  await rt.start();
  await sleep(800);

  await post(port, '/chat', {
    message: customerMessage,
    conversation_id: 'wa:923001234567',
    channel: 'whatsapp',
    from: '923001234567',
    customer_name: 'Ahmed',
  });
  await sleep(600);

  const crm = await get(port, '/crm');
  return { rt, crm: crm.body, record: (crm.body.records || [])[0], port };
}

/* =====================================================================
   THE OWNER'S FIRST EXAMPLE: AN ORDER TAKEN ON WHATSAPP
===================================================================== */
test('AN ORDER RECORDS ITS CHANNEL, TIME, CUSTOMER, ORDER AND NOTES', async () => {
  const { rt, crm, record } = await conversationAs('orders', 4994,
    'two margheritas and a garlic bread for delivery to 14 Gulberg, paying cash',
    `Two Margheritas and a garlic bread to 14 Gulberg, cash on arrival. That's $27.25.
<<<DATA>>>
{"needs_human":false,"name":"Ahmed Raza","phone":"923001234567",
 "notes":"Gate buzzer is broken — call on arrival.",
 "items":[{"name":"Margherita Pizza","quantity":2},{"name":"Garlic Bread","quantity":1}],
 "order_total":"$27.25","delivery_or_pickup":"delivery",
 "delivery_address":"14 Gulberg","payment_method":"cash","order_complete":true}
<<<END_DATA>>>`);

  try {
    assert.ok(record, 'the conversation must have left a record');

    /* 1. WHERE IT CAME FROM. Not extracted — we already know it, which
          is why it is always right. */
    assert.strictEqual(record.channel, 'whatsapp');

    /* 2. WHEN IT WAS PLACED. An exact timestamp, so a shop reconciling
          its day has a clock time and not only "20 min ago". */
    assert.ok(record.createdAt, 'the time it arrived must be recorded');
    assert.ok(!Number.isNaN(new Date(record.createdAt).getTime()), 'and be a real date');

    /* 3. WHO PLACED IT. */
    assert.strictEqual(record.customer.name, 'Ahmed Raza',
      'the name the customer gave, not only the channel profile name');
    assert.strictEqual(record.customer.phone, '923001234567');

    /* 4. WHAT THE ORDER IS — in this role's own terms. */
    assert.deepStrictEqual(record.details.items, [
      { name: 'Margherita Pizza', quantity: 2 },
      { name: 'Garlic Bread', quantity: 1 },
    ], 'each item with the quantity the customer actually stated');
    assert.strictEqual(record.details.order_total, '$27.25');
    assert.strictEqual(record.details.delivery_or_pickup, 'delivery');
    assert.strictEqual(record.details.delivery_address, '14 Gulberg');
    assert.strictEqual(record.details.payment_method, 'cash');
    assert.strictEqual(record.details.order_complete, true);

    /* 5. NOTES. Asked for on every role, for anything that fits no field. */
    assert.ok(Array.isArray(record.notes) && record.notes.length >= 1,
      'the AI\'s note must be kept');
    assert.match(record.notes[0].text, /buzzer/i);
    assert.strictEqual(record.notes[0].who, 'agent');

    /* And the panel is told how to draw all of it, for THIS role. */
    assert.strictEqual(crm.role, 'orders');
    assert.strictEqual(crm.shape.title, 'Orders');
    const labels = crm.shape.fields.map(f => f.label);
    assert.ok(labels.includes('What they ordered'),
      `the panel must label the order in the owner's words, not "items": ${labels.join(', ')}`);

    /* Nothing the model captured may be silently dropped. */
    const declared = new Set(crm.shape.fields.map(f => f.key));
    const housekeeping = new Set(['name', 'phone', 'email', 'needs_human', 'handoff_reason']);
    const orphans = Object.keys(record.details).filter(k => !declared.has(k) && !housekeeping.has(k));
    assert.deepStrictEqual(orphans, [],
      `these were captured but belong to no field: ${orphans.join(', ')}`);
  } finally { await rt.stop(); }
});

/* =====================================================================
   THE OWNER'S SECOND EXAMPLE: A COMPLAINT
===================================================================== */
test('A COMPLAINT RECORDS ITS TIME, WHO MADE IT, WHAT IT IS AND NOTES', async () => {
  const { rt, crm, record } = await conversationAs('complaint', 4995,
    'order 8812 arrived cold and an hour late last night, I want a refund',
    `I'm sorry — cold and an hour late is not acceptable. Logged against order 8812; our policy covers a refund.
<<<DATA>>>
{"needs_human":false,"name":"Sara Khan","phone":"923339876543",
 "notes":"Second complaint from this customer this month.",
 "issue_summary":"Order arrived cold and about an hour late.",
 "severity":"high","what_happened":"Delivery was roughly an hour late and the food was cold.",
 "when_it_happened":"Last night","reference_number":"8812",
 "resolution_offered":"Full refund under the delivery policy.","wants":"A refund."}
<<<END_DATA>>>`);

  try {
    assert.ok(record);
    assert.strictEqual(record.channel, 'whatsapp');
    assert.ok(record.createdAt, 'the time the complaint was taken');

    assert.strictEqual(record.customer.name, 'Sara Khan');
    assert.strictEqual(record.customer.phone, '923339876543');

    assert.match(record.details.issue_summary, /cold/i, 'what the complaint actually is');
    assert.strictEqual(record.details.severity, 'high');
    assert.strictEqual(record.details.reference_number, '8812');
    assert.match(record.details.wants, /refund/i);

    assert.ok(record.notes.length >= 1);
    assert.match(record.notes[0].text, /second complaint/i);

    assert.strictEqual(crm.shape.title, 'Complaints');
    const labels = crm.shape.fields.map(f => f.label);
    assert.ok(labels.includes('What the complaint is'), labels.join(', '));
    assert.ok(labels.includes('How serious'), labels.join(', '));
  } finally { await rt.stop(); }
});

/* =====================================================================
   THE OWNER'S NOTES, AND THAT THEY ARE NOT THE CONVERSATION
===================================================================== */
test('the owner can add a note, and it is kept apart from the conversation', async () => {
  /* An owner's note used to be pushed into the transcript, where it was
     buried among the customer's messages and scrolled away during a
     long call. */
  const { rt, record, port } = await conversationAs('orders', 4996,
    'one margherita for pickup',
    `One Margherita for pickup, $11.50.
<<<DATA>>>
{"needs_human":false,"items":[{"name":"Margherita Pizza","quantity":1}],"delivery_or_pickup":"pickup"}
<<<END_DATA>>>`);

  try {
    const before = (record.transcript || []).length;
    const res = await post(port, '/crm/' + record.id, { note: 'Rang them back, all sorted.' });
    assert.strictEqual(res.status, 200);

    const after = res.body.record;
    assert.ok((after.notes || []).some(n => n.who === 'owner' && /all sorted/.test(n.text)),
      'the owner\'s note must be in the notes');
    assert.strictEqual((after.transcript || []).length, before,
      'and must NOT have been added to the conversation');
  } finally { await rt.stop(); }
});

/* =====================================================================
   EVERY ROLE, NOT ONLY THE TWO THE OWNER NAMED
===================================================================== */
test('EVERY ROLE THE WEBSITE OFFERS HAS ITS OWN RECORD DESIGN', async () => {
  /* The owner asked for "all the other agents specific to their role,
     specific for all the roles we have on our website". The list is
     read from the website's own validation so a role added there
     without a record design here fails this test rather than quietly
     falling back to a generic screen. */
  const routes = fs.readFileSync(path.join(__dirname, '..', 'routes', 'agents.js'), 'utf-8');
  const m = routes.match(/const VALID_ROLES = \[([^\]]+)\]/);
  assert.ok(m, 'the website\'s role list must be readable');
  const roles = m[1].split(',').map(x => x.trim().replace(/['"]/g, '')).filter(Boolean);
  assert.ok(roles.length >= 7, `expected the full role list, got ${roles.join(', ')}`);

  for (const role of roles) {
    const s = shapes.shapeFor(role);
    assert.ok(s.title, `${role} needs a title for its panel`);
    assert.ok(s.noun, `${role} needs a word for one of its records`);
    assert.ok(s.notes && s.notes.label, `${role} must have a notes section — asked for on every role`);

    /* Every role carries the two facts that are never extracted. */
    assert.deepStrictEqual(s.head.map(f => f.label), ['Received on', 'Time received'],
      `${role} must record where it came from and when`);
    /* And the customer, by name. */
    assert.ok(s.customer.some(f => f.label === 'Name'), `${role} must record who the customer is`);
    assert.ok(s.customer.some(f => f.label === 'Phone'), `${role} must record how to reach them`);

    /* A custom agent has no fixed job, so no fixed fields — and says so
       by showing whatever was captured instead of nothing. */
    if (role === 'custom') {
      assert.strictEqual(s.showUnknownFields, true,
        'a custom agent must show what it captured, since it has no declared fields');
      continue;
    }

    assert.ok(s.fields.length >= 3,
      `${role} must declare the fields its job actually needs, not fall back to generic`);
    for (const f of s.fields) {
      assert.ok(f.key && f.label, `${role} has a field with no key or label`);
      assert.ok(!/_/.test(f.label),
        `${role}'s label "${f.label}" reads like a field name; it is shown to a shop owner`);
      assert.strictEqual(f.label[0], f.label[0].toUpperCase(),
        `${role}'s label "${f.label}" should start with a capital`);
    }
  }
});

test('what the model is asked to capture comes from the same declaration', async () => {
  /* The panel, the spreadsheet and the model's instructions were three
     separate lists. Now they are derived from one, which is the only
     reason they can be relied on to agree. */
  for (const role of ['orders', 'complaint', 'support', 'receptionist', 'appointment', 'hr']) {
    const s = shapes.shapeFor(role);
    const hints = shapes.extractionHintsFor(role);
    assert.ok(hints, `${role} must tell the model what to capture`);
    for (const f of s.fields) {
      assert.match(hints, new RegExp(`\\b${f.key}\\b`),
        `${role} renders "${f.key}" but never asks the model for it`);
    }
  }
  /* And a custom agent asks for nothing extra, because it declares nothing. */
  assert.strictEqual(shapes.extractionHintsFor('custom'), null);
});

test('a spreadsheet row carries the same columns the panel shows', async () => {
  const cols = shapes.sheetColumnsFor('orders').map(c => c.label);
  assert.strictEqual(cols[0], 'Time received');
  assert.strictEqual(cols[1], 'Received on');
  assert.ok(cols.includes('Customer'));
  assert.ok(cols.includes('What they ordered'));
  assert.strictEqual(cols[cols.length - 1], 'Notes',
    'notes last, so a row reads in the same order as the card');
});

test('an unknown role degrades to showing what it captured, not to nothing', async () => {
  /* A role added in future without a design here must still produce a
     usable screen. */
  const s = shapes.shapeFor('something-new');
  assert.strictEqual(s.showUnknownFields, true);
  assert.ok(s.notes.label, 'and still have notes');
});
