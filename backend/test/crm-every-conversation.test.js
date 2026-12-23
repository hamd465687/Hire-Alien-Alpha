/* =====================================================================
   crm-every-conversation.test.js — "every conversation must be
   recorded in the CRM in real time"
   ---------------------------------------------------------------------
   That was the owner's requirement, in their words, and it is a
   stronger claim than it looks. It means:

     - EVERY channel, not just the website. A WhatsApp enquiry that
       never reaches the CRM is a customer the business cannot call
       back.
     - Under the RIGHT channel. If an Instagram message is filed as a
       website chat, the owner cannot tell where their trade comes
       from, and the record is worse than useless because it is
       confidently wrong.
     - IN REAL TIME. On the customer's FIRST message, not when an order
       completes — someone who asks a price and leaves is exactly the
       person worth chasing.
     - BOTH SIDES. A transcript with only the customer's half cannot be
       checked, and a business that cannot see what its AI promised
       cannot stand behind it.
     - And it must SURVIVE A RESTART, or a closed laptop erases the
       day's enquiries.

   The CRM lives on the business's own computer, which is the privacy
   promise: these records never reach our servers. So this drives the
   real agent runtime, the same code the desktop app runs.

   The last test here is a security one, and it is the reason this file
   exists at all rather than just the first five.
===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');

const { createRuntimeInstance } = require('../../desktop-app/runtime-core/server-core');
const { neutraliseCell } = require('../../desktop-app/runtime-core/sheets');

const RUNTIME_PORT = 4951;
const AI_PORT = 4950;
const DATA_DIR = path.join(os.tmpdir(), `crm-test-${process.pid}`);
const KNOWLEDGE = path.join(DATA_DIR, 'knowledge');

let aiMock, runtime;
const prompts = [];

function startAiMock() {
  aiMock = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => body += d);
    req.on('end', () => {
      if (/\/chat\/completions$/.test(req.url)) {
        try { prompts.push(JSON.parse(body)); } catch { /* recorded as raw */ }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
          choices: [{ message: { role: 'assistant', content: 'A margherita is $11.50. Would you like one?' } }],
          usage: { prompt_tokens: 50, completion_tokens: 12 },
        }));
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
  });
  return new Promise(r => aiMock.listen(AI_PORT, '127.0.0.1', r));
}

function request(pathname, { method = 'GET', body, port = RUNTIME_PORT } = {}) {
  return new Promise((resolve) => {
    let data = null;
    const headers = {};
    if (body !== undefined) { data = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
    if (data) headers['Content-Length'] = Buffer.byteLength(data);
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method, headers }, (res) => {
      let b = ''; res.on('data', d => b += d);
      res.on('end', () => {
        let p; try { p = JSON.parse(b); } catch { p = b; }
        resolve({ status: res.statusCode, body: p, text: b });
      });
    });
    req.on('error', e => resolve({ status: 0, body: { error: e.message }, text: '' }));
    if (data) req.write(data);
    req.end();
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

function makeRuntime() {
  return createRuntimeInstance({
    name: 'Order Taker',
    role: 'orders',
    tone: 'friendly',
    instructions: 'Take pizza orders.',
    port: RUNTIME_PORT,
    knowledge_folder: KNOWLEDGE,
    data_dir: DATA_DIR,
    privacy_key: 'crm-test-privacy-key',
    agent_id: 'agt_crmtest',
    ai_endpoint: {
      provider: 'openai-compatible',
      base_url: `http://127.0.0.1:${AI_PORT}/v1`,
      api_key: 'sk-test',
      model: 'gpt-4o-mini',
    },
  }, () => {});
}

before(async () => {
  fs.mkdirSync(KNOWLEDGE, { recursive: true });
  fs.writeFileSync(path.join(KNOWLEDGE, 'menu.txt'), 'Margherita $11.50\nQuattro Formaggi $15.00\n');
  await startAiMock();
  runtime = makeRuntime();
  await runtime.start();
  await sleep(600);
});

after(async () => {
  try { if (runtime && runtime.stop) await runtime.stop(); } catch { /* already down */ }
  if (aiMock) aiMock.close();
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch { /* gone */ }
});

async function crm() {
  const r = await request('/crm');
  return (r.body && r.body.records) || [];
}

async function messageFrom(channel, from, text, conversationId) {
  return request('/chat', {
    method: 'POST',
    body: { message: text, conversation_id: conversationId, channel, from, customer_name: null },
  });
}

/* ---------------------------------------------------------------------
   EVERY CHANNEL, UNDER ITS OWN NAME
--------------------------------------------------------------------- */

test('a message on EVERY channel creates a CRM record under the right channel', async () => {
  /* The failure this prevents is subtle and bad: everything filed as
     "website", so the owner cannot tell WhatsApp trade from Instagram
     trade and the record is confidently wrong rather than missing. */
  const cases = [
    ['whatsapp', '923001110001'],
    ['instagram', 'ig_user_0002'],
    ['messenger', 'psid_0003'],
    ['website', 'visitor_0004'],
  ];

  for (const [channel, from] of cases) {
    const r = await messageFrom(channel, from, 'how much is a margherita', `conv-${channel}`);
    assert.strictEqual(r.status, 200, `${channel} was not answered: ${r.text.slice(0, 200)}`);
  }
  await sleep(700);   // past the CRM's save debounce

  const records = await crm();
  for (const [channel, from] of cases) {
    const row = records.find(x => x.channel === channel);
    assert.ok(row,
      `a ${channel} conversation left no CRM record — the business cannot follow up a customer `
      + `it cannot see. Channels present: ${records.map(x => x.channel).join(', ') || 'none'}`);
    assert.strictEqual(String(row.from), String(from),
      `the ${channel} record must identify WHO wrote in, or there is nobody to call back`);
  }
});

test('a phone call is recorded as a call, with its call id', async () => {
  /* Voice comes in through its own endpoint, so it is a separate path
     that could silently not record. */
  const r = await request('/voice-turn', {
    method: 'POST',
    body: { callId: 'call_crm_1', from: '+923005550001', who: 'customer', text: 'I want to order a pizza', live: true },
  });
  assert.strictEqual(r.status, 200, `a voice turn was refused: ${r.text.slice(0, 200)}`);
  await sleep(700);

  const row = (await crm()).find(x => x.channel === 'phone');
  assert.ok(row, 'a phone call must appear in the CRM like any other conversation');
  assert.strictEqual(row.callId, 'call_crm_1', 'and carry the call id, so it can be matched to the recording');
});

/* ---------------------------------------------------------------------
   IN REAL TIME, AND ON THE FIRST MESSAGE
--------------------------------------------------------------------- */

test('the record exists after the FIRST message, not only once an order completes', async () => {
  /* Someone who asks a price and goes quiet is exactly the person a
     business wants to chase. If the CRM only recorded completed
     orders, that person would be invisible. */
  const before = (await crm()).length;
  await messageFrom('whatsapp', '923009990001', 'are you open today?', 'conv-firstmsg');
  await sleep(700);

  const records = await crm();
  assert.strictEqual(records.length, before + 1, 'one new enquiry, one new record');
  const row = records.find(x => String(x.from) === '923009990001');
  assert.ok(row, 'a single question with no order must still be recorded');
  assert.ok(row.createdAt, 'with the time it arrived');

  /* NOT asserted as literally "new". By the time the record is read the
     AI has already answered, so the CRM moves it to
     waiting_on_customer — which is more useful than "new", because it
     says whose turn it is. What matters is that it is OPEN: it must not
     arrive already closed, or the owner would never see it in a list of
     things to deal with. */
  assert.ok(['new', 'in_progress', 'waiting_on_customer', 'needs_attention'].includes(row.status),
    `a fresh enquiry must be in an open state, got "${row.status}"`);
  assert.notStrictEqual(row.status, 'done',
    'a customer who just wrote in has not been dealt with yet');
});

test('both sides of the conversation are in the transcript', async () => {
  /* A business that cannot see what its AI promised cannot stand
     behind it. */
  await messageFrom('whatsapp', '923009990002', 'how much is a margherita', 'conv-bothsides');
  await sleep(700);

  const row = (await crm()).find(x => String(x.from) === '923009990002');
  assert.ok(row, 'the record must exist');
  const who = (row.transcript || []).map(t => t.who);
  assert.ok(who.includes('customer'), `the customer's own words must be kept: ${JSON.stringify(row.transcript)}`);
  assert.ok(who.includes('agent'),
    `the AI's reply must be kept too, or the owner cannot see what was promised on their behalf: `
    + JSON.stringify(row.transcript));

  const customerTurn = row.transcript.find(t => t.who === 'customer');
  assert.match(customerTurn.text, /margherita/i, 'and it must be what they actually said');
});

test('a second message continues the SAME record rather than starting a new one', async () => {
  /* One customer, one conversation. A new record per message would
     turn a short exchange into a list of strangers. */
  await messageFrom('whatsapp', '923009990003', 'hello', 'conv-same');
  await sleep(500);
  const first = (await crm()).find(x => String(x.from) === '923009990003');

  await messageFrom('whatsapp', '923009990003', 'how much is a margherita', 'conv-same');
  await sleep(700);

  const rows = (await crm()).filter(x => String(x.from) === '923009990003');
  assert.strictEqual(rows.length, 1,
    `one customer must have one record, found ${rows.length}`);
  assert.strictEqual(rows[0].id, first.id, 'and it must be the same record, updated');
  assert.ok(rows[0].transcript.length >= 3, 'with the whole exchange in it');
});

test('two customers on the same channel stay apart', async () => {
  await messageFrom('whatsapp', '923009990004', 'first customer', 'conv-a');
  await messageFrom('whatsapp', '923009990005', 'second customer', 'conv-b');
  await sleep(700);

  const records = await crm();
  const a = records.find(x => String(x.from) === '923009990004');
  const b = records.find(x => String(x.from) === '923009990005');
  assert.ok(a && b, 'both customers must be recorded');
  assert.notStrictEqual(a.id, b.id, 'two people must never share one record');
  assert.ok(!JSON.stringify(a.transcript).includes('second customer'),
    'one customer\'s words must never appear in another\'s record');
});

/* ---------------------------------------------------------------------
   IT MUST SURVIVE THE COMPUTER BEING TURNED OFF
--------------------------------------------------------------------- */

test('records survive the agent being restarted', async () => {
  /* The CRM is the business's record of its customers. Losing it when
     the laptop is closed would make it worthless. */
  await messageFrom('whatsapp', '923009990006', 'remember me after a restart', 'conv-persist');
  await sleep(300);

  /* flush, then stop, then start again — the ordinary shutdown. */
  await runtime.stop();
  await sleep(300);

  runtime = makeRuntime();
  await runtime.start();
  await sleep(600);

  const row = (await crm()).find(x => String(x.from) === '923009990006');
  assert.ok(row, 'the CRM must be read back from disk after a restart, not start empty');
  assert.match(JSON.stringify(row.transcript), /remember me after a restart/,
    'and the conversation itself must still be there');
});

/* ---------------------------------------------------------------------
   THE OWNER HAS TO BE ABLE TO WORK IT
--------------------------------------------------------------------- */

test('the owner can mark a record done, and it stays done', async () => {
  await messageFrom('whatsapp', '923009990007', 'please call me back', 'conv-status');
  await sleep(700);

  const row = (await crm()).find(x => String(x.from) === '923009990007');
  assert.ok(row, 'the record must exist');

  const upd = await request(`/crm/${row.id}`, { method: 'POST', body: { status: 'done' } });
  assert.strictEqual(upd.status, 200, `the update was refused: ${upd.text.slice(0, 200)}`);
  await sleep(700);

  const after = (await crm()).find(x => x.id === row.id);
  assert.strictEqual(after.status, 'done', 'a record marked done must stay done');
});

test('an invalid status is refused rather than stored', async () => {
  /* A CRM whose status column can hold anything cannot be filtered,
     and a filter that silently misses records is worse than none. */
  await messageFrom('whatsapp', '923009990008', 'another enquiry', 'conv-badstatus');
  await sleep(700);
  const row = (await crm()).find(x => String(x.from) === '923009990008');

  await request(`/crm/${row.id}`, { method: 'POST', body: { status: 'not-a-real-status' } });
  await sleep(500);

  const after = (await crm()).find(x => x.id === row.id);
  assert.notStrictEqual(after.status, 'not-a-real-status',
    'only the known statuses may be stored');
});

/* ---------------------------------------------------------------------
   THE SECURITY ONE — AND THE REASON THIS FILE EXISTS
--------------------------------------------------------------------- */

test('A CUSTOMER CANNOT PUT A FORMULA IN THE OWNER\'S SPREADSHEET', async () => {
  /* CRM rows are pushed to the owner's Google Sheet, and the Sheets API
     is called with valueInputOption=USER_ENTERED, which Google's own
     reference defines as "the values will be parsed as if the user
     typed them into the UI".

     Typing =IMPORTRANGE(...) into a cell does not store that text — it
     RUNS. So a customer messaging the business on WhatsApp could place
     a live formula in the owner's spreadsheet: pulling data out of
     their other sheets, or showing a link that appears to come from the
     business. OWASP calls this formula injection, and its list of
     dangerous leading characters is the one checked here.

     The customer's text is never altered in the CRM itself — the owner
     should see exactly what was sent. It is neutralised at the point it
     becomes a spreadsheet cell. */
  const attacks = [
    '=IMPORTRANGE("other-sheet-id","A1")',
    '=HYPERLINK("http://evil.example","Click for your refund")',
    '+1+cmd|\' /C calc\'!A0',
    '@SUM(1+1)*cmd',
    '\t=1+1',
    '\r=1+1',
    '＝IMPORTRANGE("x","y")',      // full-width, a formula in some locales
  ];

  for (const attack of attacks) {
    const out = neutraliseCell(attack);
    assert.notStrictEqual(out[0], attack[0],
      `"${attack}" would still be parsed as a formula by Google Sheets`);
    assert.strictEqual(out[0], "'",
      `a dangerous value must be marked as text, got "${out.slice(0, 20)}"`);
    assert.ok(out.includes(attack),
      'and the original text must be preserved for the owner to read');
  }
});

test('legitimate values are NOT mangled, including negative numbers', async () => {
  /* The reason this is not simply switched to Google's RAW option: the
     owner sums order totals. If a refund of -50 arrived as text, their
     total would silently be wrong — and a CRM whose figures cannot be
     added up is not much of a CRM.

     A minus sign is both an attack character and the start of every
     negative number, so anything that parses as a real number is left
     exactly as it is. */
  const keep = ['11.50', '-50', '-0.5', '0', '1e3', 'Ahmed Khan', 'margherita, extra cheese',
    '12 Jinnah Road', 'order #4471'];
  for (const v of keep) {
    assert.strictEqual(neutraliseCell(v), v, `"${v}" is ordinary data and must be untouched`);
  }

  /* Types other than strings pass through as themselves. */
  assert.strictEqual(neutraliseCell(42), 42);
  assert.strictEqual(neutraliseCell(true), true);
  assert.strictEqual(neutraliseCell(null), '');
  assert.strictEqual(neutraliseCell(undefined), '');
});

test('the CRM itself keeps the customer\'s words exactly as sent', async () => {
  /* Neutralising belongs at the spreadsheet boundary, not in the
     record. The owner needs to see what the customer actually typed —
     including, if it happens, an attempt at this. */
  await messageFrom('whatsapp', '923009990009', '=IMPORTRANGE("x","y")', 'conv-raw');
  await sleep(700);

  const row = (await crm()).find(x => String(x.from) === '923009990009');
  assert.ok(row, 'the record must exist');
  const said = row.transcript.find(t => t.who === 'customer');
  assert.strictEqual(said.text, '=IMPORTRANGE("x","y")',
    'the CRM must show exactly what was sent, unaltered');
});
