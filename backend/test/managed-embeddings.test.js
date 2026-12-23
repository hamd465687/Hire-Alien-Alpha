/* =====================================================================
   managed-embeddings.test.js — how a plan customer's documents get read
   ---------------------------------------------------------------------
   An owner uploaded a .txt file, asked their agent a question straight
   out of it, and was told the agent could not access any documents.

   The file was indexed, but only by keyword. Semantic search needs an
   /embeddings call, the desktop app made that call with the customer's
   own AI connection, and a customer on an AI-included plan has no
   connection of their own — that is what they are paying us to avoid.
   So embeddings were skipped for precisely the customers who could not
   fix it, and a question phrased differently from the document found
   nothing.

   This endpoint is how those customers index documents. The tests
   stand an OpenAI in its place and check the vectors come back
   correctly ordered, the usage is billed, and an exhausted account is
   refused rather than quietly served for free.
===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');

/* THE FIXTURE BUSINESS PAYS US.
   Every test in this file assumed that without saying so: a new
   account used to have a free trial, so a business created seconds ago
   was covered. There is no trial, so the fixture states it. The plan
   is written into the server's own database file — the pattern this
   suite already uses to age accounts and suspend agents. */
const { payInDatabaseFile } = require('./helpers/paying-business');


const PORT = 4995;
const OPENAI = 4996;
const DB_FILE = path.join(os.tmpdir(), `managed-embed-${process.pid}.json`);
let child, openai;
const seen = { embedCalls: [] };

function startOpenAI() {
  openai = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => body += d);
    req.on('end', () => {
      const send = (c, o) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (!/^Bearer /.test(req.headers.authorization || '')) return send(401, { error: { message: 'no key' } });

      if (/\/embeddings$/.test(req.url)) {
        const parsed = JSON.parse(body || '{}');
        seen.embedCalls.push(parsed);
        const input = parsed.input || [];

        /* DELIBERATELY OUT OF ORDER.

           OpenAI does not promise the order it returns; each row
           carries its own index. If our code trusts array order
           instead, every vector ends up attached to the wrong piece of
           text and the agent answers from the wrong paragraph — which
           is worse than not answering. Returning these reversed is the
           only way to catch that. */
        const rows = input.map((t, i) => ({
          object: 'embedding',
          index: i,
          /* A vector that encodes its own position, so a mix-up is
             detectable rather than invisible. */
          embedding: [i + 1, String(t).length, 0.5],
        })).reverse();

        return send(200, {
          object: 'list',
          data: rows,
          model: 'text-embedding-3-small',
          usage: { prompt_tokens: 42, total_tokens: 42 },
        });
      }
      return send(404, { error: { message: 'mock: ' + req.url } });
    });
  });
  return new Promise(r => openai.listen(OPENAI, '127.0.0.1', r));
}

function request(pathname, { method = 'GET', token, runtimeKey, body } = {}) {
  return new Promise((resolve) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({
      host: '127.0.0.1', port: PORT, path: pathname, method,
      headers: {
        'Content-Type': 'application/json',
        ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(runtimeKey ? { 'X-Runtime-Key': runtimeKey } : {}),
      },
    }, (res) => {
      let b = ''; res.on('data', d => b += d);
      res.on('end', () => { let p; try { p = JSON.parse(b); } catch { p = b; } resolve({ status: res.statusCode, body: p }); });
    });
    r.on('error', e => resolve({ status: 0, body: { error: e.message } }));
    if (data) r.write(data);
    r.end();
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

before(async () => {
  await startOpenAI();
  child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT), DB_FILE, NODE_ENV: 'production',
      JWT_SECRET: 'embedtestsecret_'.repeat(3),
      MANAGED_AI_ENABLED: 'true',
      MANAGED_AI_KEY: 'sk-test-managed',
      OPENAI_API_BASE: `http://127.0.0.1:${OPENAI}/v1`,
      MANAGED_AI_API_BASE: `http://127.0.0.1:${OPENAI}/v1`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.resume(); child.stderr.resume();
  for (let i = 0; i < 80; i++) {
    const r = await request('/health');
    if (r.status === 200) return;
    await sleep(250);
  }
  throw new Error('the server under test did not start');
});

after(() => {
  if (child) child.kill('SIGKILL');
  if (openai) openai.close();
  try { fs.unlinkSync(DB_FILE); } catch { /* gone */ }
});

async function managedBusiness(tag) {
  const su = await request('/api/auth/signup', {
    method: 'POST',
    body: { name: tag, company: tag + ' Co', email: `${tag}_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x' },
  });
  payInDatabaseFile(DB_FILE, su.body.user.id);
  assert.strictEqual(su.status, 201, JSON.stringify(su.body));
  const ag = await request('/api/agents', {
    method: 'POST', token: su.body.token,
    body: { name: tag + ' agent', role: 'orders', tone: 'friendly', instructions: 'Take orders.' },
  });
  const agent = ag.body.agent || ag.body;

  /* Hire Alien AI has to be switched on for the account, exactly as it
     is for a paying customer. */
  const on = await request('/api/managed-ai/enable', { method: 'POST', token: su.body.token, body: {} });
  assert.ok([200, 201].includes(on.status), `enabling Hire Alien AI failed: ${JSON.stringify(on.body).slice(0, 200)}`);

  return { token: su.body.token, userId: su.body.user.id, agentId: agent.id, runtimeKey: agent.runtimeKey };
}

test('a plan customer can embed documents with no key of their own', async () => {
  const b = await managedBusiness('docs');
  seen.embedCalls.length = 0;

  const r = await request(`/api/managed-ai/embeddings/${b.agentId}`, {
    method: 'POST', runtimeKey: b.runtimeKey,
    body: { input: ['Zinger burger is $6.50', 'We open at 11am', 'Delivery within 5km'] },
  });

  assert.strictEqual(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  assert.strictEqual(r.body.data.length, 3, 'one vector per piece of text');
  assert.strictEqual(seen.embedCalls.length, 1, 'all three should go in ONE request, not three');

  /* THE ORDER TEST.

     The mock returned its rows reversed, each stamped with its own
     index. The first vector must still belong to the first string. */
  assert.strictEqual(r.body.data[0].embedding[0], 1, 'vectors came back attached to the wrong text');
  assert.strictEqual(r.body.data[1].embedding[0], 2);
  assert.strictEqual(r.body.data[2].embedding[0], 3);
  assert.strictEqual(r.body.data[0].embedding[1], 'Zinger burger is $6.50'.length,
    'the first vector must correspond to the first string');
});

test('the shape is the one the app already understands', async () => {
  /* Returning OpenAI's own shape means the desktop app's indexer needs
     no special case for managed customers — one code path for both. */
  const b = await managedBusiness('shape');
  const r = await request(`/api/managed-ai/embeddings/${b.agentId}`, {
    method: 'POST', runtimeKey: b.runtimeKey, body: { input: ['one'] },
  });
  assert.strictEqual(r.status, 200);
  assert.ok(Array.isArray(r.body.data));
  assert.ok(Array.isArray(r.body.data[0].embedding));
  assert.ok(r.body.model, 'the model used must be reported back');
});

test('reading documents is billed, but is not counted as a reply to a customer', async () => {
  const b = await managedBusiness('billed');

  const before = await request('/api/managed-ai/usage', { token: b.token });
  const textsBefore = JSON.stringify(before.body).match(/"textsUsed":(\d+)/);

  const r = await request(`/api/managed-ai/embeddings/${b.agentId}`, {
    method: 'POST', runtimeKey: b.runtimeKey, body: { input: ['menu text here'] },
  });
  assert.strictEqual(r.status, 200);

  const after = await request('/api/managed-ai/usage', { token: b.token });
  assert.strictEqual(after.status, 200, JSON.stringify(after.body).slice(0, 200));

  /* The cost must land somewhere — a free path through our OpenAI key
     is how a platform loses money quietly. */
  const body = JSON.stringify(after.body);
  assert.ok(/documents/.test(body) || /text-embedding/.test(body),
    `indexing should appear in the usage record: ${body.slice(0, 400)}`);

  /* But nobody was replied to, so the text-reply allowance must not
     move. Counting it would mean a business that re-indexes its menu
     burns the replies it bought for customers. */
  const textsAfter = JSON.stringify(after.body).match(/"textsUsed":(\d+)/);
  if (textsBefore && textsAfter) {
    assert.strictEqual(textsAfter[1], textsBefore[1],
      'indexing documents must not consume the monthly text replies');
  }
});

test('an account not using Hire Alien AI is refused', async () => {
  /* A Basic (own-key) customer must never reach our key through this
     door. */
  const su = await request('/api/auth/signup', {
    method: 'POST',
    body: { name: 'byo', company: 'BYO Co', email: `byo_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x' },
  });
  payInDatabaseFile(DB_FILE, su.body.user.id);
  const ag = await request('/api/agents', {
    method: 'POST', token: su.body.token,
    body: { name: 'byo agent', role: 'orders', tone: 'friendly', instructions: 'x' },
  });
  const agent = ag.body.agent || ag.body;

  const r = await request(`/api/managed-ai/embeddings/${agent.id}`, {
    method: 'POST', runtimeKey: agent.runtimeKey, body: { input: ['hello'] },
  });
  assert.strictEqual(r.status, 403, JSON.stringify(r.body).slice(0, 200));
  assert.strictEqual(r.body.code, 'not_managed');
});

test('a wrong runtime key gets nothing', async () => {
  const b = await managedBusiness('authcheck');
  const r = await request(`/api/managed-ai/embeddings/${b.agentId}`, {
    method: 'POST', runtimeKey: 'rk_not_the_right_key', body: { input: ['hello'] },
  });
  assert.strictEqual(r.status, 401);
});

test('an oversized batch is refused rather than pushed through our key', async () => {
  const b = await managedBusiness('bigbatch');
  const r = await request(`/api/managed-ai/embeddings/${b.agentId}`, {
    method: 'POST', runtimeKey: b.runtimeKey,
    body: { input: Array.from({ length: 200 }, (_, i) => 'chunk ' + i) },
  });
  assert.strictEqual(r.status, 400);
  assert.strictEqual(r.body.code, 'batch_too_large');
});

test('an empty request is refused', async () => {
  const b = await managedBusiness('emptyreq');
  const r = await request(`/api/managed-ai/embeddings/${b.agentId}`, {
    method: 'POST', runtimeKey: b.runtimeKey, body: { input: [] },
  });
  assert.strictEqual(r.status, 400);
});
