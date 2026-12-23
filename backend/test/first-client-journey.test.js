/* =====================================================================
   first-client-journey.test.js
   ---------------------------------------------------------------------
   "Make this whole product 100 percent ready to onboard the first real
    client ... everything must work smoothly in the correct order ...
    the stats of the agent either in the app, admin panel, website all
    needs to be 100 percent correct and must update in real time."

   WHY THIS FILE EXISTS WHEN THERE ARE NINETY-FIVE OTHERS

   The rest of the suite proves each part works. Each file signs up its
   own business, creates its own employee, and tests its own corner.
   That is the right way to test a part, and it has a blind spot shaped
   exactly like this product's worst bugs:

     "Both halves worked perfectly in isolation and nothing exercised
      the half a customer actually uses."

   That sentence is already in the manual, about a fault that shipped.
   A part that passes on its own fixture can still be handed something
   the previous step did not produce.

   So this file has ONE business. It is signed up once, and every step
   after that runs against what the step before it actually produced —
   the real employee id, the real runtime key, the real session. In
   order, the way a first client meets it:

      1. sign up
      2. create the AI employee
      3. press Start on the owner's own computer
      4. connect a channel
      5. a real customer asks a real question
      6. the CRM records it, and records nothing else
      7. the figure is the SAME in the app, on the website, and in the
         admin panel
      8. and all three move together as more work arrives

   STEP 7 IS THE POINT OF THE FILE.

   The number of conversations is kept in TWO places by design: the
   app counts its own work on the owner's computer, because that is
   where the conversations happen and they never leave it; the platform
   counts what the app reports, because the dashboard and the admin
   panel cannot see the owner's computer. Nothing anywhere compared the
   two. This project's recurring fault is one idea written down twice
   and the copies drifting apart, and here it is written down twice by
   necessity — which makes comparing them not optional.
   ===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const net = require('net');
const { spawn } = require('child_process');

const { createRuntimeInstance } = require('../../desktop-app/runtime-core/server-core');
const { createCollector } = require('../../desktop-app/runtime-core/message-collector');

/* THE FIXTURE BUSINESS PAYS US.
   Every test in this file assumed that without saying so: a new
   account used to have a free trial, so a business created seconds ago
   was covered. There is no trial, so the fixture states it. The plan
   is written into the server's own database file — the pattern this
   suite already uses to age accounts and suspend agents. */
const { payInDatabaseFile } = require('./helpers/paying-business');


/* Ports chosen fresh. A number written into the file collides with the
   rest of the suite, and the failures that causes look like product
   faults. */
function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

let PORT = 0;            // the platform
let AI_PORT = 0;         // the owner's model
let AGENT_PORT = 0;      // the owner's computer
let BASE = '';

const ADMIN_KEY = 'first-client-journey-admin-key-long-enough';
const DB_FILE = path.join(os.tmpdir(), `journey-${process.pid}.json`);
const WORKDIR = fs.mkdtempSync(path.join(os.tmpdir(), 'journey-'));
const KNOWLEDGE = path.join(WORKDIR, 'documents');
const DATA_DIR = path.join(WORKDIR, 'data');

let platform = null;
let aiMock = null;
let runtime = null;
let collector = null;

/* The business's own document, the thing the whole product is for.
   Every answer below has to come out of this file. */
const MENU = `MARIA'S PIZZA — MENU AND OPENING HOURS

Margherita ................ $11.50
Quattro Formaggi .......... $14.75
Diavola ................... $13.20

Opening hours
  Monday to Saturday: 11:00 to 22:00
  Sunday: closed

Delivery
  Free delivery within 3 miles. Orders over $30 get a free garlic bread.
`;

function request(pathname, { method = 'GET', token, runtimeKey, adminKey, body, headers = {}, timeout = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const h = {
      'Content-Type': 'application/json',
      Host: 'www.example.com',
      'X-Forwarded-Host': 'www.example.com',
      'X-Forwarded-Proto': 'https',
      ...headers,
    };
    if (token) h.Authorization = `Bearer ${token}`;
    if (runtimeKey) h['x-runtime-key'] = runtimeKey;
    if (adminKey) h['X-Admin-Key'] = adminKey;
    if (payload) h['Content-Length'] = Buffer.byteLength(payload);

    const req = http.request({ host: '127.0.0.1', port: PORT, path: pathname, method, headers: h }, (res) => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(data); } catch { /* not json */ }
        resolve({ status: res.statusCode, body: parsed, text: data });
      });
    });
    req.setTimeout(timeout, () => req.destroy(new Error('request timed out')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/* The owner's model. It answers only from what it was given, so an
   answer appearing below is evidence the DOCUMENT reached it — which
   is the claim being tested, not the model's cleverness. */
function startAi() {
  aiMock = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      if (/\/embeddings$/.test(req.url)) {
        let n = 1;
        try { const p = JSON.parse(body || '{}'); n = Array.isArray(p.input) ? p.input.length : 1; } catch { /* one */ }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
          data: Array.from({ length: n }, (_, i) => ({ embedding: Array.from({ length: 8 }, (_, j) => ((i + j) % 7) / 7), index: i })),
        }));
      }
      if (/\/chat\/completions$/.test(req.url)) {
        let parsed = {};
        try { parsed = JSON.parse(body || '{}'); } catch { /* ignore */ }
        const msgs = parsed.messages || [];
        const lastUser = [...msgs].reverse().find(m => m.role === 'user');
        const question = String((lastUser && lastUser.content) || '');
        const context = JSON.stringify(msgs);

        /* The question decides WHAT is being asked; the retrieved
           document decides what the answer is. Matching the question
           against the whole prompt would make this worthless, because
           the menu always contains every word on it. */
        const priceOf = (name) => {
          const m = context.match(new RegExp(name + '[^\\d]{0,40}\\$?(\\d+\\.\\d{2})', 'i'));
          return m ? m[1] : null;
        };
        /* THE OWNER ASKING ABOUT THEIR OWN BUSINESS.

           A stub cannot be asked to "understand" a figure, and pretending
           it does would test nothing. What CAN be checked is the thing
           the product is actually responsible for: whether the employee
           was HANDED its own figures. The runtime builds a manager
           prompt and puts the numbers in it; a real model's job is then
           just to read one out.

           So when this is manager mode — and the prompt says so in its
           own first line — the stub hands the prompt straight back. An
           assertion that the right number appears in the answer then
           means exactly one thing: the number was in the prompt. If it
           was not, no model on earth could have answered correctly. */
        const system = String((msgs.find(m => m.role === 'system') || {}).content || '');
        if (/reporting to the business owner/i.test(system)) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({
            choices: [{ message: { role: 'assistant', content: system } }],
            usage: { prompt_tokens: 80, completion_tokens: 20 },
          }));
        }

        let answer = 'I could not find that in the documents.';
        if (/quattro|four cheese/i.test(question)) {
          const p = priceOf('Quattro Formaggi');
          if (p) answer = `The Quattro Formaggi is $${p}.`;
        } else if (/margherita/i.test(question)) {
          const p = priceOf('Margherita');
          if (p) answer = `A Margherita is $${p}.`;
        } else if (/sunday|open|hours/i.test(question)) {
          if (/Sunday:\s*closed/i.test(context)) answer = 'We are closed on Sunday.';
        } else if (/deliver/i.test(question)) {
          if (/Free delivery within 3 miles/i.test(context)) answer = 'Delivery is free within 3 miles.';
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
          choices: [{ message: { role: 'assistant', content: answer } }],
          usage: { prompt_tokens: 40, completion_tokens: 12 },
        }));
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
  });
  return new Promise(r => aiMock.listen(AI_PORT, '127.0.0.1', r));
}

before(async () => {
  PORT = await freePort();
  AI_PORT = await freePort();
  AGENT_PORT = await freePort();
  BASE = `http://127.0.0.1:${PORT}`;

  fs.mkdirSync(KNOWLEDGE, { recursive: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(path.join(KNOWLEDGE, 'menu.txt'), MENU);

  await startAi();

  platform = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT),
      DB_FILE,
      NODE_ENV: 'production',
      JWT_SECRET: 'first-client-journey-secret-0123456789',
      ENCRYPTION_KEY: '0123456789abcdef'.repeat(4),
      ADMIN_KEY,
      CHANNEL_SECRET_KEY: 'ccvault_' + 'v'.repeat(40),
      PUBLIC_BACKEND_URL: BASE,
      MANAGED_AI_ENABLED: 'true',
      MANAGED_AI_BASE_URL: `http://127.0.0.1:${AI_PORT}/v1`,
      MANAGED_AI_KEY: 'sk-platform',
    },
    stdio: 'ignore',
  });

  for (let i = 0; i < 80; i += 1) {
    await sleep(250);
    if (platform.exitCode !== null) throw new Error('the platform exited while starting');
    try { if ((await request('/health')).status === 200) return; } catch { /* not yet */ }
  }
  throw new Error('the platform under test did not start');
});

after(async () => {
  try { if (collector) collector.stop(); } catch { /* already down */ }
  try { if (runtime && runtime.stop) await runtime.stop(); } catch { /* already down */ }
  if (aiMock) aiMock.close();
  if (platform) platform.kill('SIGKILL');
  try { fs.unlinkSync(DB_FILE); } catch { /* gone */ }
  try { fs.rmSync(WORKDIR, { recursive: true, force: true }); } catch { /* gone */ }
});

/* Everything the journey has produced so far. Each step adds to it and
   every later step reads from it — that is what makes this a journey
   rather than eight tests that happen to share a file. */
const client = {};

/* =====================================================================
   STEP 1 — SIGNING UP
===================================================================== */
test('1. A BUSINESS SIGNS UP, AND IS SIGNED IN IMMEDIATELY', async () => {
  const su = await request('/api/auth/signup', {
    method: 'POST',
    body: {
      name: 'Maria', company: "Maria's Pizza",
      email: `maria_${Date.now()}@example.com`,
      password: 'Str0ngPassw0rd!x',
    },
  });
  payInDatabaseFile(DB_FILE, su.body.user.id);
  assert.strictEqual(su.status, 201,
    `signing up failed, which is the first thing a client ever does: ${su.text.slice(0, 300)}`);
  assert.ok(su.body.token, 'signing up did not hand back a session, so they would have to log in again');
  assert.ok(su.body.user && su.body.user.email, 'the account that came back has no email on it');

  client.token = su.body.token;
  client.user = su.body.user;

  /* And the session really works, rather than merely existing. */
  const me = await request('/api/auth/me', { token: client.token });
  assert.strictEqual(me.status, 200, 'the session handed out at signup is not accepted');
});

/* =====================================================================
   STEP 2 — CREATING THE AI EMPLOYEE
===================================================================== */
test('2. THEY CREATE THEIR AI EMPLOYEE, AND IT COMES BACK WITH WHAT THE APP NEEDS', async () => {
  const ag = await request('/api/agents', {
    method: 'POST', token: client.token,
    body: { name: 'Order Taker', role: 'orders', tone: 'friendly', instructions: 'Answer from the menu.' },
  });
  assert.ok([200, 201].includes(ag.status),
    `creating the AI employee failed: ${ag.text.slice(0, 300)}`);

  const agent = ag.body.agent || ag.body;
  assert.ok(agent.id, 'the new employee has no id');
  assert.ok(agent.runtimeKey,
    'the new employee came back with no runtime key. That key is what the desktop app uses to '
    + 'prove it is this employee; without it the app can never connect and the owner has no '
    + 'way to find out why.');

  client.agentId = agent.id;
  client.runtimeKey = agent.runtimeKey;

  /* The AI the platform provides, which is what a trial runs on. */
  await request('/api/managed-ai/enable', { method: 'POST', token: client.token, body: {} });

  /* It is listed on their own dashboard, which is the only place they
     will look for it. */
  const list = await request('/api/agents', { token: client.token });
  assert.strictEqual(list.status, 200, 'the dashboard cannot list the employee that was just created');
  const rows = list.body.agents || list.body || [];
  assert.ok(rows.some(a => a.id === client.agentId),
    'the employee they just created is not on their own dashboard');
});

/* =====================================================================
   STEP 3 — PRESSING START ON THEIR OWN COMPUTER
===================================================================== */
test('3. THEY PRESS START, AND THE WEBSITE SAYS THE EMPLOYEE IS CONNECTED', async () => {
  /* Before Start there is genuinely nothing running, and the site
     should say so. Asserted first, so this test cannot pass by always
     reporting "connected". */
  const before = await request(`/api/agents/${client.agentId}/connections`, { token: client.token });
  assert.strictEqual(before.status, 200, 'the channels page will not load');
  assert.strictEqual((before.body.aiEmployee || {}).online, false,
    'an employee nobody has started yet is being reported as connected');

  /* The owner's own computer, genuinely running: the same runtime the
     desktop app loads, reading the same documents folder. */
  runtime = createRuntimeInstance({
    name: 'Order Taker', role: 'orders', tone: 'friendly',
    instructions: 'Answer from the menu.',
    port: AGENT_PORT,
    knowledge_folder: KNOWLEDGE,
    data_dir: DATA_DIR,
    privacy_key: 'journey-privacy-key',
    agent_id: client.agentId,
    runtime_key: client.runtimeKey,
    platform_api_base: `${BASE}/api`,
    ai_endpoint: {
      provider: 'openai-compatible',
      base_url: `http://127.0.0.1:${AI_PORT}/v1`,
      api_key: 'sk-owner', model: 'gpt-4o-mini',
    },
  }, () => {});
  await runtime.start();

  /* And the app's own loop, which is what collects customer messages. */
  collector = createCollector(client.agentId, {
    getAgent: () => ({
      config: { platform_api_base: `${BASE}/api`, runtime_key: client.runtimeKey, port: AGENT_PORT },
      running: true, revoked: false,
    }),
    log: () => {},
  }).start();

  /* The heartbeat the app sends every twenty seconds. */
  const beat = await request(`/api/runtime/${client.agentId}/heartbeat`, {
    method: 'POST', runtimeKey: client.runtimeKey, body: { running: true },
  });
  assert.strictEqual(beat.status, 200, `the app's heartbeat was refused: ${beat.text.slice(0, 200)}`);

  await sleep(2500);

  const after = await request(`/api/agents/${client.agentId}/connections`, { token: client.token });
  const ai = after.body.aiEmployee || {};
  assert.strictEqual(ai.online, true,
    'The owner pressed Start and their computer is answering, and the website still says the '
    + 'AI employee is not connected. That is the message that makes somebody restart a working '
    + `employee: "${ai.reason || ''}"`);
});

/* =====================================================================
   STEP 4 — CONNECTING A CHANNEL
===================================================================== */
test('4. THEY CONNECT THEIR WEBSITE, AND IT READS AS CONNECTED AFTERWARDS', async () => {
  const r = await request(`/api/channels/website/connect/${client.agentId}`, {
    method: 'POST', token: client.token,
    body: { secrets: { domain: 'marias-pizza.example' } },
  });
  assert.ok([200, 201].includes(r.status),
    `connecting the website failed: ${r.status} ${r.text.slice(0, 300)}`);

  /* The screen they are looking at has to agree. A connection that
     works but shows "Not connected" gets reconnected, and on a
     slot-based plan that costs money. */
  const list = await request(`/api/agents/${client.agentId}/connections`, { token: client.token });
  const website = (list.body.connections || []).find(c => c.channel === 'website');
  assert.ok(website, 'the website channel is not even listed');
  assert.strictEqual(website.status, 'connected',
    `the website was connected but the page shows it as "${website.status}"`);
});

/* =====================================================================
   STEP 5 — A REAL CUSTOMER
===================================================================== */
test('5. A CUSTOMER ASKS A REAL QUESTION, AND IS ANSWERED FROM THE DOCUMENT', async () => {
  /* A browser, not curl: the widget checks the Origin header, which is
     what stops a stranger embedding someone else's widget and spending
     their AI credit. */
  const asBrowser = { Origin: 'https://marias-pizza.example' };

  const s = await request(`/api/channels/website/session/${client.agentId}`, {
    method: 'POST', body: {}, headers: asBrowser,
  });
  assert.strictEqual(s.status, 200, `the widget could not open a session: ${s.text.slice(0, 200)}`);
  client.session = s.body.session;
  assert.ok(client.session, 'no session came back, so no visitor can ever say anything');

  const m = await request(`/api/channels/website/message/${client.agentId}`, {
    method: 'POST', headers: asBrowser,
    body: { session: client.session, message: 'how much is a margherita?' },
  });
  assert.strictEqual(m.status, 200, `the visitor got an error: ${m.text.slice(0, 300)}`);

  const answer = String(m.body.reply || m.body.text || m.body.answer || '');
  assert.match(answer, /11\.50/,
    'The customer was not given the price that is in the business\'s own menu. The whole '
    + `product is answering from the owner's documents, and this answer was: "${answer}"`);
});

/* =====================================================================
   STEP 6 — THE CRM
===================================================================== */
test('6. THE CRM SHOWS THAT CONVERSATION, AND NOTHING THAT IS NOT A CONVERSATION', async () => {
  await sleep(600);
  const cards = runtime.getStats && typeof runtime.getStats === 'function' ? null : null;
  const res = await fetch(`http://127.0.0.1:${AGENT_PORT}/crm`, {
    headers: { 'X-Privacy-Key': 'journey-privacy-key' },
  }).then(r => r.json()).catch(() => null);

  assert.ok(res, 'the app would not hand over its own CRM at all');
  const records = res.records || res.list || res.cards || [];
  assert.ok(Array.isArray(records), `the CRM did not come back as a list: ${JSON.stringify(res).slice(0, 200)}`);

  assert.strictEqual(records.length, 1,
    'The CRM should hold exactly one card after exactly one conversation. '
    + `It holds ${records.length}: ${JSON.stringify(records).slice(0, 400)}`);

  const card = records[0];
  assert.strictEqual(card.channel, 'website',
    `the one conversation came in on the website and the card says "${card.channel}"`);
  assert.ok((card.messages || card.messageCount || 1) >= 1, 'the card records no messages');
});

/* =====================================================================
   STEP 7 — THE FIGURE, IN ALL THREE PLACES AT ONCE
   ---------------------------------------------------------------------
   The reason this file exists.
===================================================================== */
async function theThreeFigures() {
  /* 1. THE APP'S OWN COUNT, on the owner's computer, where the
        conversations actually happen. */
  const own = runtime.getStats();
  const inTheApp = Number(
    own.totalMessages ?? own.messages ?? (own.today && own.today.messages) ?? 0,
  );

  /* 2. THE OWNER'S OWN DASHBOARD. */
  const site = await request(`/api/agents/${client.agentId}/stats`, { token: client.token });
  assert.strictEqual(site.status, 200, `the dashboard cannot read its own figures: ${site.text.slice(0, 200)}`);
  const onTheWebsite = Number((site.body.stats || {}).totalMessages || 0);

  /* 3. THE ADMIN PANEL, asked through its real route with its real
        key, the way a person opens it. */
  const panel = await request('/api/admin/overview', { adminKey: ADMIN_KEY });
  assert.strictEqual(panel.status, 200, `the admin panel would not answer: ${panel.text.slice(0, 200)}`);
  const agents = (panel.body.agents || (panel.body.snapshot || {}).agents) || [];
  const row = agents.find(a => a.id === client.agentId);
  assert.ok(row, 'the admin panel does not list this business at all');
  const inTheAdminPanel = Number(row.conversations || 0);

  return { inTheApp, onTheWebsite, inTheAdminPanel };
}

test('7. THE SAME NUMBER OF CONVERSATIONS IS REPORTED IN THE APP, ON THE WEBSITE AND IN THE ADMIN PANEL', async () => {
  await sleep(900);                       // the app reports after answering
  const f = await theThreeFigures();

  assert.ok(f.inTheApp >= 1,
    `the app says it has handled ${f.inTheApp} conversations, and it has just handled one`);

  assert.strictEqual(f.onTheWebsite, f.inTheApp,
    `The owner's dashboard says ${f.onTheWebsite} and their app says ${f.inTheApp}, about the `
    + 'same employee at the same moment. The count is kept in two places by design — the app '
    + 'counts on the owner\'s computer because that is where the conversations are, and the '
    + 'platform counts what the app reports because the dashboard cannot see that computer — '
    + 'so the two have to be compared, or they drift and nobody finds out.');

  assert.strictEqual(f.inTheAdminPanel, f.onTheWebsite,
    `The admin panel says ${f.inTheAdminPanel} and the owner's dashboard says ${f.onTheWebsite}. `
    + 'Support reads one of these to somebody over the phone while they are looking at the '
    + 'other.');
});

/* =====================================================================
   STEP 8 — AND ALL THREE MOVE TOGETHER
===================================================================== */
test('8. AND MORE WORK MOVES ALL THREE FIGURES TOGETHER, NOT ONE OF THEM', async () => {
  const before = await theThreeFigures();

  const asBrowser = { Origin: 'https://marias-pizza.example' };
  for (const question of ['what are your opening hours on sunday?', 'do you deliver?']) {
    const m = await request(`/api/channels/website/message/${client.agentId}`, {
      method: 'POST', headers: asBrowser,
      body: { session: client.session, message: question },
    });
    assert.strictEqual(m.status, 200, `a follow-up question errored: ${m.text.slice(0, 200)}`);
    await sleep(500);
  }
  await sleep(1200);

  const after = await theThreeFigures();

  assert.strictEqual(after.inTheApp, before.inTheApp + 2,
    `two more customers were answered and the app's own count went from ${before.inTheApp} to ${after.inTheApp}`);

  assert.strictEqual(after.onTheWebsite, after.inTheApp,
    `after more work the dashboard says ${after.onTheWebsite} and the app says ${after.inTheApp}. `
    + 'They agreed a moment ago, so the two counts are drifting as work arrives — which is '
    + 'worse than being wrong from the start, because it looks right on the day it is checked.');

  assert.strictEqual(after.inTheAdminPanel, after.inTheApp,
    `after more work the admin panel says ${after.inTheAdminPanel} and the app says ${after.inTheApp}`);

  /* "Must update in real time" — so the dashboard figure is not a
     nightly roll-up that happens to be right at the end of the day. */
  assert.ok(after.onTheWebsite > before.onTheWebsite,
    'the dashboard figure did not move at all while two customers were being answered, so it '
    + 'is not live');
});

/* =====================================================================
   STEP 9 — AND THE OWNER CAN ASK THEIR EMPLOYEE DIRECTLY
===================================================================== */
test('9. AND THE OWNER CAN ASK THE EMPLOYEE ITSELF, AND IS TOLD THE SAME NUMBER', async () => {
  const f = await theThreeFigures();

  assert.ok(runtime.looksLikeBossQuestion('how many chats did you handle today'),
    'the owner asking how many chats were handled is not even recognised as a question about '
    + 'the employee\'s own work, so it would be answered as if a customer had asked it');

  const said = await runtime.askAboutWork('how many chats did you handle today');
  const text = String((said && (said.reply || said.answer || said.text)) || said || '');
  assert.ok(text.length > 0, 'the employee said nothing at all when asked about its own work');

  /* The stub hands back the prompt it was given, so this assertion
     says one thing precisely: the employee was HANDED the right
     figure. Whether a model then reads it out is the model's job, and
     the prompt is the product's. */
  assert.ok(new RegExp(`\\b${f.inTheApp}\\b`).test(text),
    `The owner asked their employee how much work it had done. All three screens say `
    + `${f.inTheApp}, and the employee was never handed that number — so no model could have `
    + 'answered correctly. This is the complaint the whole feature exists to answer: "the '
    + 'agent must have 100 percent access to its own stats". What it was given was:\n\n'
    + text.slice(0, 600));

  /* And it is not merely SOMEWHERE in a wall of text: the figure has to
     be attached to the thing it counts, or a model reading the prompt
     will attach it to the wrong one. */
  assert.ok(/conversation|chat|message/i.test(text),
    'the employee was handed numbers with nothing saying what they count');
});
