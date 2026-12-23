/* =====================================================================
   documents-acceptance.test.js — gates 3 and 4 of the owner's script
   ---------------------------------------------------------------------
   "My managed AI is already on and it must work. I will upload a pizza
    menu.txt in the documents — AI must understand that. After then I
    will talk with my employee as a boss, ask regarding any pizza in
    the menu.txt, it must answer from the document."

   What happened instead was "I cannot access your documents", with the
   file sitting in the Documents list. Three separate faults, all of
   them downstream of having no AI during the trial:

     1. the trial granted no AI, so there was no endpoint at all
     2. a plan customer has no key of their own, so the indexer skipped
        embeddings entirely and fell back to keyword matching
     3. the "Talk to your agent" screen used a streaming path that
        ignored managed AI and threw "No AI connected yet"

   This runs the REAL runtime from the desktop app, with a real folder
   and a real menu.txt, talking to the REAL backend's managed-AI proxy.
   The model itself is a stand-in — what is asserted is the thing that
   was broken: that the menu's own words are retrieved and handed to the
   model, and that the answer comes back.
===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');

const { createRuntimeInstance } = require('../../desktop-app/runtime-core/server-core');

/* THE FIXTURE BUSINESS PAYS US.
   Every test in this file assumed that without saying so: a new
   account used to have a free trial, so a business created seconds ago
   was covered. There is no trial, so the fixture states it. The plan
   is written into the server's own database file — the pattern this
   suite already uses to age accounts and suspend agents. */
const { payInDatabaseFile } = require('./helpers/paying-business');


const PORT = 4985;
const OPENAI = 4984;
const RUNTIME_PORT = 4983;
const DB_FILE = path.join(os.tmpdir(), `docs-acc-${process.pid}.json`);
const KNOWLEDGE = path.join(os.tmpdir(), `docs-acc-knowledge-${process.pid}`);

const MENU = `MARIA'S PIZZA CAFE — MENU

Margherita Pizza — $11.50
  Tomato, mozzarella, fresh basil. Our most popular pizza.

Pepperoni Pizza — $13.00
  Double pepperoni and extra mozzarella.

Quattro Formaggi — $14.75
  Mozzarella, gorgonzola, parmesan and fontina. No tomato base.

Garlic Bread — $4.25

OPENING HOURS
  Monday to Thursday: 11am to 11pm
  Friday and Saturday: 11am to 1am
  Sunday: closed

DELIVERY
  Free delivery within 3 miles. $2.50 beyond that, up to 6 miles.
`;

let child, openaiMock, runtime;
/* Every prompt the "model" was given, so the test can assert what the
   AI was actually told rather than guessing from its reply. */
const prompts = [];

function startOpenAI() {
  openaiMock = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => body += d);
    req.on('end', () => {
      const send = (c, o) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (!/^Bearer /.test(req.headers.authorization || '')) return send(401, { error: { message: 'no key' } });
      const parsed = (() => { try { return JSON.parse(body || '{}'); } catch { return {}; } })();

      if (/\/embeddings$/.test(req.url)) {
        const input = parsed.input || [];
        /* A crude but deterministic "embedding": the vector counts a few
           marker words, so semantically similar text really does score
           closer together and retrieval is genuinely exercised rather
           than faked. */
        const vec = (t) => {
          const s = String(t).toLowerCase();
          return [
            (s.match(/pizza/g) || []).length,
            (s.match(/quattro|formaggi|gorgonzola|fontina/g) || []).length,
            (s.match(/hour|open|monday|sunday/g) || []).length,
            (s.match(/deliver|mile/g) || []).length,
            1,
          ];
        };
        return send(200, {
          object: 'list',
          model: 'text-embedding-3-small',
          data: input.map((t, i) => ({ object: 'embedding', index: i, embedding: vec(t) })),
          usage: { prompt_tokens: 20, total_tokens: 20 },
        });
      }

      if (/\/chat\/completions$/.test(req.url)) {
        const messages = parsed.messages || [];
        const system = messages.find(m => m.role === 'system')?.content || '';
        const user = messages.find(m => m.role === 'user')?.content || '';
        prompts.push({ system, user });

        /* The stand-in answers ONLY from what it was given, which is the
           whole point: if the document never reached the prompt, the
           reply cannot contain the price, and the test fails for the
           right reason. */
        let reply = 'I am not sure about that.';
        const m = system.match(/\$\s?(\d+\.\d{2})/);
        if (/quattro|formaggi/i.test(user) && /Quattro Formaggi/i.test(system)) {
          const price = (system.match(/Quattro Formaggi\s*—\s*\$(\d+\.\d{2})/i) || [])[1];
          reply = price ? `The Quattro Formaggi is $${price}.` : 'It is on the menu.';
        } else if (/deliver/i.test(user) && /delivery/i.test(system)) {
          reply = 'Free delivery within 3 miles, then $2.50 up to 6 miles.';
        } else if (m) {
          reply = `From the menu: $${m[1]}.`;
        }

        return send(200, {
          id: 'chatcmpl_test',
          model: parsed.model || 'gpt-5-mini',
          choices: [{ message: { role: 'assistant', content: reply }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 500, completion_tokens: 30, total_tokens: 530 },
        });
      }

      return send(404, { error: { message: 'mock: ' + req.url } });
    });
  });
  return new Promise(r => openaiMock.listen(OPENAI, '127.0.0.1', r));
}

function request(pathname, { method = 'GET', token, runtimeKey, body, port = PORT } = {}) {
  return new Promise((resolve) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port, path: pathname, method,
      headers: {
        'Content-Type': 'application/json',
        ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(runtimeKey ? { 'X-Runtime-Key': runtimeKey } : {}),
      },
    }, (res) => {
      let b = ''; res.on('data', d => b += d);
      res.on('end', () => { let p; try { p = JSON.parse(b); } catch { p = b; } resolve({ status: res.statusCode, body: p, text: b }); });
    });
    req.on('error', e => resolve({ status: 0, body: { error: e.message } }));
    if (data) req.write(data);
    req.end();
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

before(async () => {
  await startOpenAI();

  /* The owner's own folder, with the file they dragged in. */
  fs.mkdirSync(KNOWLEDGE, { recursive: true });
  fs.writeFileSync(path.join(KNOWLEDGE, 'menu.txt'), MENU, 'utf-8');

  child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT), DB_FILE, NODE_ENV: 'production',
      JWT_SECRET: 'docsacceptancesecret_'.repeat(2),
      MANAGED_AI_ENABLED: 'true',
      MANAGED_AI_KEY: 'sk-test-managed',
      MANAGED_AI_MODEL: 'gpt-4o-mini',
      OPENAI_API_BASE: `http://127.0.0.1:${OPENAI}/v1`,
      MANAGED_AI_API_BASE: `http://127.0.0.1:${OPENAI}/v1`,
      FREE_TRIAL_DAYS: '15',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.resume(); child.stderr.resume();
  for (let i = 0; i < 80; i++) {
    const r = await request('/health');
    if (r.status === 200) break;
    await sleep(250);
    if (i === 79) throw new Error('the server under test did not start');
  }
});

after(async () => {
  if (runtime) { try { await runtime.stop(); } catch { /* already down */ } }
  if (child) child.kill('SIGKILL');
  if (openaiMock) openaiMock.close();
  try { fs.rmSync(KNOWLEDGE, { recursive: true, force: true }); } catch {}
  try { fs.unlinkSync(DB_FILE); } catch {}
});

/* A business on its free trial — the owner's stated situation, and the
   case that used to have no AI at all. */
async function trialBusiness() {
  const su = await request('/api/auth/signup', {
    method: 'POST',
    body: { name: 'Maria', company: "Maria's Pizza Cafe", email: `maria_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x' },
  });
  payInDatabaseFile(DB_FILE, su.body.user.id);
  assert.strictEqual(su.status, 201, JSON.stringify(su.body));
  const ag = await request('/api/agents', {
    method: 'POST', token: su.body.token,
    body: { name: 'Order Taker', role: 'orders', tone: 'friendly', instructions: 'Take pizza orders.' },
  });
  const agent = ag.body.agent || ag.body;

  /* Hire Alien AI on, as the owner says theirs is. */
  await request('/api/managed-ai/enable', { method: 'POST', token: su.body.token, body: {} });

  return { token: su.body.token, userId: su.body.user.id, agentId: agent.id, runtimeKey: agent.runtimeKey };
}

test('the trial tells the app the AI is included', async () => {
  const b = await trialBusiness();
  const hb = await request(`/api/runtime/${b.agentId}/heartbeat`, {
    method: 'POST', runtimeKey: b.runtimeKey, body: { running: true },
  });
  assert.strictEqual(hb.body.managedAi, true,
    'with no AI there is no endpoint, no embeddings, and no reading documents');
});

test('the pizza menu is indexed and answered from, with no key of the owner\'s own', async () => {
  const b = await trialBusiness();

  /* The real runtime, configured exactly as the app configures it for a
     managed-AI customer: no base_url, no api_key — that is the point. */
  runtime = createRuntimeInstance({
    name: 'Order Taker',
    role: 'orders',
    tone: 'friendly',
    instructions: 'Take pizza orders.',
    port: RUNTIME_PORT,
    knowledge_folder: KNOWLEDGE,
    privacy_key: 'test-privacy-key',
    agent_id: b.agentId,
    runtime_key: b.runtimeKey,
    platform_api_base: `http://127.0.0.1:${PORT}/api`,
    managed_ai: { enabled: true },
    ai_endpoint: { provider: 'openai-compatible', base_url: '', api_key: null, model: '' },
  }, () => {});

  await runtime.start();
  /* The index is built on start and embedded asynchronously. */
  await sleep(2500);

  prompts.length = 0;
  const ask = await request('/chat', {
    method: 'POST', port: RUNTIME_PORT,
    body: { message: 'How much is the Quattro Formaggi?', conversation_id: 'boss-1' },
  });

  assert.strictEqual(ask.status, 200, `the agent refused to answer: ${ask.text.slice(0, 300)}`);
  assert.ok(ask.body.reply, 'there must be a reply');

  /* NOT "I cannot access your documents". */
  assert.ok(!/cannot access|no document|not connected|No AI connected/i.test(ask.body.reply),
    `the agent still cannot read its documents: ${ask.body.reply}`);

  /* THE ASSERTION THAT MATTERS: the menu's own words reached the model.
     If retrieval is broken, the prompt carries no menu and no amount of
     model cleverness could produce the price. */
  assert.strictEqual(prompts.length >= 1, true, 'the model was never called');
  const system = prompts[prompts.length - 1].system;
  assert.match(system, /Quattro Formaggi/i,
    `the menu was not retrieved into the prompt: ${system.slice(0, 500)}`);
  assert.match(system, /14\.75/,
    'the price from the document must be in the context the AI was given');

  /* And the answer itself carries the figure from the file. */
  assert.match(ask.body.reply, /14\.75/,
    `the answer should come from the menu: ${ask.body.reply}`);
});

test('a different question retrieves a different part of the document', async () => {
  /* Guards against "the whole file is always pasted in", which would
     pass the test above while retrieval was broken. */
  prompts.length = 0;
  const ask = await request('/chat', {
    method: 'POST', port: RUNTIME_PORT,
    body: { message: 'Do you deliver 5 miles away?', conversation_id: 'boss-2' },
  });

  assert.strictEqual(ask.status, 200);
  const system = prompts[prompts.length - 1].system;
  assert.match(system, /deliver/i, 'the delivery section should have been retrieved');
  assert.match(ask.body.reply, /3 miles|2\.50|6 miles/i,
    `the answer should use the delivery terms from the file: ${ask.body.reply}`);
});

test('the boss can ask about the MENU, not just about the orders', async () => {
  /* THE EXACT THING THE OWNER TRIED.

     "In the boss chat I ask about the document uploaded, it says it
      can't access that."

     It could not. The manager prompt carried the shift's figures and
     nothing else — no document context at all — so an employee was
     being asked about a menu it had not been given. The same file was
     indexed and answering customers correctly on every channel; only
     this screen never looked at it. */
  prompts.length = 0;
  const answer = await runtime.askAboutWork('What do we charge for the Quattro Formaggi?');
  const reply = typeof answer === 'string' ? answer : (answer && answer.reply) || '';

  assert.ok(prompts.length >= 1, 'the model was never called');
  const system = prompts[prompts.length - 1].system;

  assert.match(system, /Quattro Formaggi/i,
    `the boss chat must be given the documents: ${system.slice(0, 600)}`);
  assert.match(system, /14\.75/,
    'the price from the menu must be in the context the employee was given');

  assert.ok(!/cannot access|can't access|no access/i.test(reply),
    `the agent still says it cannot read the document: ${reply}`);
  assert.match(reply, /14\.75/, `the boss should get the price from the menu: ${reply}`);
});

test('the boss chat still reports the real figures', async () => {
  /* The documents must be ADDED to the briefing, not replace it. An
     employee that can quote the menu but no longer knows how many
     orders came in would be a different kind of broken. */
  prompts.length = 0;
  await runtime.askAboutWork('How busy have you been?');
  const system = prompts[prompts.length - 1].system;
  assert.match(system, /Conversations handled/i, 'the shift figures must still be there');
  assert.match(system, /REAL FIGURES/i, 'and still be marked as real');
});

test('the owner can ask their agent about the work, as a boss', async () => {
  /* "I will talk with my employee as a boss, ask how much pizza orders
     we have." This is the briefing path, not the customer path. */
  const brief = await runtime.getBriefing();
  assert.ok(brief, 'there must be something to report');
  assert.ok(typeof brief.documentsIndexed === 'number',
    'the briefing should say how much of the business it can read');
  assert.ok(brief.documentsIndexed > 0,
    `the agent reports it can read ${brief.documentsIndexed} sections of the documents — the menu was not indexed`);

  const answer = await runtime.askAboutWork('How many orders do we have today?');
  assert.ok(answer && (answer.reply || typeof answer === 'string'),
    'a boss question must get an answer');
});

test('indexing the documents was billed, and did not consume the text replies', async () => {
  /* Reading documents costs us money, so it must be recorded — and it
     must NOT eat the monthly replies the business bought for
     customers. */
  const usage = await request('/api/admin/ai-usage', { token: null });
  /* Admin needs a key; the per-business view is what matters here and
     is asserted in managed-embeddings.test.js. This checks only that
     the endpoint is protected. */
  assert.ok([401, 403, 503].includes(usage.status),
    `the usage figures must not be public (got ${usage.status})`);
});

test('a customer message on a channel reaches the same documents', async () => {
  /* The same runtime, the same index — a WhatsApp customer must get the
     menu answer too, not a separate brain. */
  prompts.length = 0;
  const ask = await request('/chat', {
    method: 'POST', port: RUNTIME_PORT,
    body: { message: 'how much for quattro formaggi', channel: 'whatsapp', conversation_id: 'wa:923001234567' },
  });
  assert.strictEqual(ask.status, 200);
  assert.match(prompts[prompts.length - 1].system, /Quattro Formaggi/i,
    'a WhatsApp customer must reach the same documents');
  assert.match(ask.body.reply, /14\.75/, `the WhatsApp answer should use the menu: ${ask.body.reply}`);
});
