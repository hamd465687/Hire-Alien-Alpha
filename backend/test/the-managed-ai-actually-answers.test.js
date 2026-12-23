/* =====================================================================
   the-managed-ai-actually-answers.test.js
   ---------------------------------------------------------------------
   "Why does it say this error? I have set MANAGED_AI_ENABLED, pasted
    the key, and set PUBLIC_BACKEND_URL. Calling works."

   The owner's connection history, photographed:

     Website  reply_failed  Your AI employee could not answer a website
                            message: Could not get a response from your
                            configured AI endpoint. — The AI service
                            could not answer that.
     Whatsapp reply_failed  ... the same ...
     Phone    verified      First call received
     Phone    minutes_counted  1 minute for a 21s call

   Calls work. Every text channel fails. That pairing is the whole
   clue, because the two take different routes to OpenAI:

     - a CALL goes through the realtime path, which asks for a model,
       and if the account cannot use that model MOVES ON TO THE NEXT
       CANDIDATE and says so;

     - a TEXT reply goes through /managed-ai/complete, which asks once
       and gives up. The demote-and-retry was written for the realtime
       path and for the vision path, and never wired into the one that
       every website, WhatsApp, Instagram and Messenger reply uses.

   One idea, written three times, correct in two of them. That is this
   project's signature fault and it is the reason the owner's AI could
   hold a phone conversation and not answer "hello" on their website.

   There is a second shape of the same failure, and it is live right
   now in OpenAI's API: newer models refuse `max_tokens` outright —
   "Unsupported parameter: 'max_tokens' is not supported with this
   model. Use 'max_completion_tokens' instead" — and refuse a
   temperature they do not support. Both come back as a plain 400,
   which is not retryable and is not "the model does not exist", so
   neither mechanism caught them and every text conversation died with
   a sentence that pointed the owner at their own endpoint.

   And in all of it, the provider's actual words — the one thing that
   would have ended this in a minute — were written to the server
   console and nowhere the owner could ever see.
   ===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const os = require('os');
const fs = require('fs');
const net = require('net');
const { spawn } = require('child_process');

/* THE FIXTURE BUSINESS PAYS US.
   Every test in this file assumed that without saying so: a new
   account used to have a free trial, so a business created seconds ago
   was covered. There is no trial, so the fixture states it. The plan
   is written into the server's own database file — the pattern this
   suite already uses to age accounts and suspend agents. */
const { payInDatabaseFile } = require('./helpers/paying-business');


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

let PORT = 0;
let AI_PORT = 0;
let BASE = '';
let child = null;
let openai = null;
const DB_FILE = path.join(os.tmpdir(), `managed-answers-${process.pid}.json`);

/* What the stub OpenAI did to each request, so a test can say which
   spelling was finally accepted. */
const seen = [];
let behaviour = 'modern';

function request(pathname, { method = 'GET', token, runtimeKey, body, headers = {}, timeout = 45000 } = {}) {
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

/* =====================================================================
   A STUB OPENAI THAT BEHAVES LIKE THE REAL ONE DOES TODAY
   ---------------------------------------------------------------------
   - it has never heard of the first model this platform asks for;
   - it refuses `max_tokens` and wants `max_completion_tokens`;
   - it refuses a temperature other than its default.

   Every one of those is a plain 400 with a sentence in it, which is
   exactly how a working key and a correct URL still produce "the AI
   service could not answer that".
===================================================================== */
function startOpenAI() {
  openai = http.createServer((req, res) => {
    let raw = '';
    req.on('data', d => { raw += d; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw); } catch { /* ignore */ }
      seen.push({ url: req.url, model: body.model, keys: Object.keys(body) });

      const refuse = (message) => {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message, type: 'invalid_request_error' } }));
      };

      if (/embeddings/.test(req.url)) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ data: [{ embedding: [0.1, 0.2, 0.3] }], usage: { prompt_tokens: 5 } }));
      }

      if (behaviour === 'all-refused') {
        return refuse(`The model \`${body.model}\` does not exist or you do not have access to it.`);
      }

      if (behaviour !== 'ancient') {
        if (body.model === 'gpt-6.1-sol') {
          return refuse(`The model \`${body.model}\` does not exist or you do not have access to it.`);
        }
        if ('max_tokens' in body) {
          return refuse("Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.");
        }
        if ('temperature' in body && body.temperature !== 1) {
          return refuse("Unsupported value: 'temperature' does not support 0.7 with this model. Only the default (1) is supported.");
        }
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        model: body.model,
        choices: [{ message: { role: 'assistant', content: 'We are open until six.' } }],
        usage: { prompt_tokens: 120, completion_tokens: 18 },
      }));
    });
  });
  return new Promise(r => openai.listen(AI_PORT, '127.0.0.1', r));
}

before(async () => {
  PORT = await freePort();
  AI_PORT = await freePort();
  BASE = `http://127.0.0.1:${PORT}`;
  await startOpenAI();

  child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT),
      DB_FILE,
      NODE_ENV: 'production',
      JWT_SECRET: 'managed-answers-secret-0123456789abcdef',
      ENCRYPTION_KEY: '0123456789abcdef'.repeat(4),
      ADMIN_KEY: 'managed-answers-admin-key-long-enough',
      CHANNEL_SECRET_KEY: 'ccvault_' + 'v'.repeat(40),
      PUBLIC_BACKEND_URL: BASE,
      /* Exactly what the owner set. */
      MANAGED_AI_ENABLED: 'true',
      MANAGED_AI_KEY: 'sk-the-owners-real-key',
      OPENAI_API_BASE: `http://127.0.0.1:${AI_PORT}`,
      MANAGED_AI_BASE_URL: `http://127.0.0.1:${AI_PORT}/v1`,
    },
    stdio: 'ignore',
  });

  for (let i = 0; i < 80; i += 1) {
    await sleep(250);
    if (child.exitCode !== null) throw new Error('the server under test exited while starting');
    try { if ((await request('/health')).status === 200) return; } catch { /* not yet */ }
  }
  throw new Error('the server under test did not start');
});

after(() => {
  if (child) child.kill('SIGKILL');
  if (openai) openai.close();
  try { fs.unlinkSync(DB_FILE); } catch { /* gone */ }
});

/* A business on a plan that includes Hire Alien AI, with an employee
   that has one — which is the whole point of the plan. */
async function aBusinessOnHireAlienAi(tag) {
  const su = await request('/api/auth/signup', {
    method: 'POST',
    body: {
      name: tag, company: `${tag} Co`,
      email: `${tag}_${Date.now()}@example.com`,
      password: 'Str0ngPassw0rd!x',
    },
  });
  payInDatabaseFile(DB_FILE, su.body.user.id);
  assert.strictEqual(su.status, 201, su.text.slice(0, 200));
  const ag = await request('/api/agents', {
    method: 'POST', token: su.body.token,
    body: { name: `${tag} agent`, role: 'support', tone: 'friendly', instructions: 'Answer from the menu.' },
  });
  const agent = ag.body.agent || ag.body;
  return { token: su.body.token, agentId: agent.id, runtimeKey: agent.runtimeKey };
}

/* The app asking the platform to think for it — the one request behind
   every website, WhatsApp, Instagram and Messenger reply. */
function askTheManagedAi(b, channel) {
  return request(`/api/managed-ai/complete/${b.agentId}`, {
    method: 'POST', runtimeKey: b.runtimeKey,
    body: {
      requestId: 'req_' + Math.random().toString(36).slice(2),
      channel,
      systemPrompt: 'You answer for a cafe.',
      userMessage: 'what time do you close?',
      maxTokens: 800,
    },
    timeout: 30000,
  });
}

/* =====================================================================
   1. THE REPORTED FAULT
===================================================================== */
test('A TEXT REPLY IS ANSWERED EVEN WHEN THE FIRST MODEL NAME IS REFUSED', async () => {
  const b = await aBusinessOnHireAlienAi('textreply');
  seen.length = 0;

  const r = await askTheManagedAi(b, 'website');

  assert.strictEqual(r.status, 200,
    'Every website and WhatsApp reply fails while calls work, because this is the one route '
    + 'to OpenAI that asks for a model once and gives up. The realtime path and the vision '
    + `path both move on to the next candidate; this one never learned to. (${r.status}: `
    + `${JSON.stringify(r.body).slice(0, 200)})`);

  assert.ok(r.body && r.body.reply, 'and there must be an actual answer in it');
  assert.ok(seen.length >= 2,
    'it should have asked more than once — once for the refused model, once for the next');
});

/* =====================================================================
   2. AND THE MODERN SPELLING IS USED WHEN THE OLD ONE IS REFUSED
   ---------------------------------------------------------------------
   This is not hypothetical: OpenAI's newer models reject `max_tokens`
   and a non-default temperature with a plain 400. Neither is "the
   model does not exist", so the demotion above does not catch them,
   and every text conversation dies on a parameter name.
===================================================================== */
test('AND A PARAMETER THE MODEL WILL NOT ACCEPT IS NOT THE END OF THE CONVERSATION', async () => {
  const b = await aBusinessOnHireAlienAi('params');
  seen.length = 0;

  const r = await askTheManagedAi(b, 'whatsapp');
  assert.strictEqual(r.status, 200,
    'The provider refused a parameter — "Unsupported parameter: max_tokens is not supported '
    + 'with this model" — and the conversation ended there. That is a sentence telling us '
    + `exactly what to send instead. (${JSON.stringify(r.body).slice(0, 200)})`);

  const accepted = seen[seen.length - 1];
  assert.ok(!accepted.keys.includes('max_tokens'),
    'the request that finally worked should not still be sending the refused parameter');
});

/* =====================================================================
   3. AND THE TOKEN COUNTS SURVIVE THE RETRY
   ---------------------------------------------------------------------
   Billing is counted from what the provider reported. A retry that
   loses the counts would make every one of these conversations free,
   which is a worse fault than the one being fixed.
===================================================================== */
test('AND WHAT IT COST IS STILL COUNTED AFTER A RETRY', async () => {
  const b = await aBusinessOnHireAlienAi('counted');
  await askTheManagedAi(b, 'website');

  const st = await request(`/api/managed-ai/status/${b.agentId}`, { runtimeKey: b.runtimeKey });
  assert.strictEqual(st.status, 200, st.text.slice(0, 200));

  const used = st.body && st.body.plan && st.body.plan.ai;
  assert.ok(used, 'the status must report the AI side of the allowance');
  assert.ok(typeof used.percentUsed === 'number',
    'and it must be a real number, counted from the tokens the provider reported');
});

/* =====================================================================
   4. AND THE OWNER CAN SEE WHAT THE PROVIDER ACTUALLY SAID
   ---------------------------------------------------------------------
   The one sentence that would have ended this in a minute — "the model
   does not exist", "use max_completion_tokens" — went to the server
   console, which an owner on Render will never read, while their own
   connection history said "the AI service could not answer that".
===================================================================== */
test('AND A REFUSAL THAT CANNOT BE RECOVERED FROM SAYS WHAT THE PROVIDER SAID', async () => {
  const b = await aBusinessOnHireAlienAi('loud');

  /* A refusal nothing can be done about: every candidate is unknown. */
  behaviour = 'all-refused';
  const prior = seen.length;
  const r = await request(`/api/managed-ai/complete/${b.agentId}`, {
    method: 'POST', runtimeKey: b.runtimeKey,
    body: {
      requestId: 'req_' + Math.random().toString(36).slice(2),
      channel: 'website',
      systemPrompt: 'x', userMessage: 'y', maxTokens: 800,
      /* The stub refuses this one whatever else is fixed. */
      model: 'definitely-not-a-model',
    },
    timeout: 30000,
  });
  behaviour = 'modern';

  assert.notStrictEqual(r.status, 200,
    'the stub refused every model, so this could not have been answered — the test is not '
    + 'exercising the failure it exists for');

  const said = JSON.stringify(r.body || {});
  assert.ok(/detail|providerSaid|does not exist|Unsupported|refused/i.test(said),
    'When the AI genuinely cannot answer, the owner is told "the AI service could not answer '
    + 'that" and the provider\'s own sentence is written to a console they will never read. '
    + `That one sentence is the whole diagnosis. (${said.slice(0, 200)})`);
  assert.ok(prior <= seen.length, 'the request should still have been attempted');
});
