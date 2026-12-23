/* =====================================================================
   the-website-chat-answers-or-says-why.test.js
   ---------------------------------------------------------------------
   "The message is received but no reply goes back."

   Reported three times now, and each time the delivery machinery was
   repaired: the parked request, the queued question, the stale
   timestamp. The photographs settle what is left, and it is not
   delivery at all:

     - the visitor's "hello" IS in the owner's CRM;
     - the widget shows "Something went wrong. Please try again.";
     - the app says "Connect your AI in the Connect AI tab first".

   The question arrived. The employee read it. Then it had nothing to
   compose an answer WITH, because no AI is connected to that computer.
   There was never going to be a reply.

   Everything after that point is the product being dishonest about it:

     1. The app's own runtime answers 502. The collector throws on the
        status alone without reading the body, so the only thing that
        travels back is "the agent replied 502" — the one piece of
        information that helps nobody.

     2. The website route turns any failure into HTTP 504, and the
        widget turns any failure into "Something went wrong. Please try
        again." A stranger on a shop's website is told to retry
        something that cannot work, however many times they try.

     3. Nothing is written to the owner's integration log. Every other
        channel records the outcome of every message; the website — the
        one channel an owner tests first — records nothing. So the
        dashboard shows a healthy connection and no cause anywhere,
        which is exactly how three releases went into the wrong half of
        the problem.

   An AI that cannot answer is a real situation and will happen again:
   an expired key, a provider outage, an account with no credit. The
   product's job in that moment is to tell the visitor something true,
   keep what they typed, and tell the owner precisely what is wrong.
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
let aiMock = null;
const DB_FILE = path.join(os.tmpdir(), `answers-why-${process.pid}.json`);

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

/* The platform's own model, for anything that does not reach the
   owner's computer. It is never the thing under test here. */
function startAi() {
  aiMock = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'platform answer' } }],
        usage: { prompt_tokens: 10, completion_tokens: 4 },
      }));
    });
  });
  return new Promise(r => aiMock.listen(AI_PORT, '127.0.0.1', r));
}

before(async () => {
  PORT = await freePort();
  AI_PORT = await freePort();
  BASE = `http://127.0.0.1:${PORT}`;
  await startAi();

  child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT),
      DB_FILE,
      NODE_ENV: 'production',
      JWT_SECRET: 'answers-secret-0123456789abcdefgh',
      ENCRYPTION_KEY: '0123456789abcdef'.repeat(4),
      ADMIN_KEY: 'answers-admin-key-long-enough-for-this',
      CHANNEL_SECRET_KEY: 'ccvault_' + 'v'.repeat(40),
      PUBLIC_BACKEND_URL: BASE,
      MANAGED_AI_ENABLED: 'true',
      MANAGED_AI_BASE_URL: `http://127.0.0.1:${AI_PORT}/v1`,
      MANAGED_AI_KEY: 'sk-platform',
      AGENT_POLL_HOLD_MS: '1500',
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
  if (aiMock) aiMock.close();
  try { fs.unlinkSync(DB_FILE); } catch { /* gone */ }
});

async function shopWithAWebsite(tag) {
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
    body: { name: `${tag} agent`, role: 'orders', tone: 'friendly', instructions: 'Answer from the menu.' },
  });
  const agent = ag.body.agent || ag.body;
  const b = { token: su.body.token, agentId: agent.id, runtimeKey: agent.runtimeKey };

  const conn = await request(`/api/channels/website/connect/${b.agentId}`, {
    method: 'POST', token: b.token,
    body: { secrets: { domain: 'the-shop-site.example' } },
  });
  assert.ok([200, 201].includes(conn.status), `connecting the website failed: ${conn.text.slice(0, 200)}`);

  const s = await request(`/api/channels/website/session/${b.agentId}`, {
    method: 'POST', body: {}, headers: { Origin: 'https://the-shop-site.example' },
  });
  assert.strictEqual(s.status, 200, `no session: ${s.text.slice(0, 200)}`);
  b.session = s.body.session;
  return b;
}

/* An app on a network that will not hold a request open: it
   heartbeats, and it collects with short requests. Exactly what the
   shipped app now does when its long polls keep failing. */
async function anAppThatCannotHoldALineOpen(b, { answerWith = 'A Margherita is $11.50.' } = {}) {
  await request(`/api/runtime/${b.agentId}/heartbeat`, {
    method: 'POST', runtimeKey: b.runtimeKey, body: { running: true },
  });

  let stopped = false;
  const done = (async () => {
    while (!stopped) {
      const got = await request(`/api/runtime/${b.agentId}/pull?nowait=1`, { runtimeKey: b.runtimeKey })
        .catch(() => null);
      if (got && got.status === 200 && got.body && got.body.id) {
        await request(`/api/runtime/${b.agentId}/reply`, {
          method: 'POST', runtimeKey: b.runtimeKey,
          body: { id: got.body.id, reply: answerWith },
        }).catch(() => {});
      }
      await sleep(120);
    }
  })();

  return { stop: async () => { stopped = true; await done; } };
}


/* An app that collects work and answers it however the test says —
   including failing the way an app with no AI connected fails. */
async function anAppWhose(b, answer) {
  await request(`/api/runtime/${b.agentId}/heartbeat`, {
    method: 'POST', runtimeKey: b.runtimeKey, body: { running: true },
  });

  let stopped = false;
  const seen = [];
  const done = (async () => {
    while (!stopped) {
      const got = await request(`/api/runtime/${b.agentId}/pull?nowait=1`, { runtimeKey: b.runtimeKey })
        .catch(() => null);
      if (got && got.status === 200 && got.body && got.body.id) {
        seen.push(got.body);
        const out = answer(got.body) || {};
        await request(`/api/runtime/${b.agentId}/reply`, {
          method: 'POST', runtimeKey: b.runtimeKey,
          body: { id: got.body.id, reply: out.reply || '', error: out.error || null },
        }).catch(() => {});
      }
      await sleep(120);
    }
  })();

  return { seen, stop: async () => { stopped = true; await done; } };
}

function aVisitorSays(b, text) {
  return request(`/api/channels/website/message/${b.agentId}`, {
    method: 'POST',
    headers: { Origin: 'https://the-shop-site.example' },
    body: { message: text, session: b.session },
  });
}

/* =====================================================================
   1. THE REPORTED FAULT
   ---------------------------------------------------------------------
   The app is running, collecting and filing the message. Its AI is not
   configured, so its own runtime answers 502 — exactly what the owner
   photographed.
===================================================================== */
test('A VISITOR WHOSE MESSAGE CANNOT BE ANSWERED IS TOLD SOMETHING TRUE', async () => {
  const b = await shopWithAWebsite('cannot');
  const app = await anAppWhose(b, () => ({
    error: 'Could not get a response from your configured AI endpoint.',
  }));

  try {
    const res = await aVisitorSays(b, 'hello');

    assert.ok(app.seen.length >= 1,
      'the question never reached the app at all — that is a different fault from this one');

    assert.ok(res.status < 500,
      `The visitor's message was answered with HTTP ${res.status}, which the widget shows as `
      + '"Something went wrong. Please try again." They are being told to retry something that '
      + 'cannot work. What they typed was kept — say that instead.');

    const said = String((res.body && (res.body.reply || res.body.error)) || '');
    assert.ok(!/something went wrong/i.test(said) && said.length > 20,
      `the visitor must be given a real sentence rather than an apology: "${said}"`);
    assert.match(said, /message|passed on|get back|back to you|soon|shortly/i,
      `and it must say what happens to what they typed: "${said}"`);
  } finally {
    await app.stop();
  }
});

/* =====================================================================
   2. AND THE OWNER IS TOLD WHAT IS ACTUALLY WRONG
===================================================================== */
test('AND THE OWNER\'S LOG NAMES THE REAL REASON, NOT A STATUS CODE', async () => {
  const b = await shopWithAWebsite('logged');
  const app = await anAppWhose(b, () => ({
    error: 'Could not get a response from your configured AI endpoint.',
  }));

  try {
    await aVisitorSays(b, 'are you open?');
    await sleep(400);

    const hist = await request(`/api/agents/${b.agentId}/integration-events`, { token: b.token });
    const events = (hist.body && (hist.body.events || hist.body)) || [];
    const failures = events.filter(e => e && e.ok === false);

    assert.ok(failures.length >= 1,
      'Nothing at all was written to the owner\'s connection history when a website message '
      + 'could not be answered. The dashboard shows a healthy connection, the chat shows an '
      + 'apology, and there is no cause anywhere on screen.');

    const detail = failures.map(e => e.detail || '').join(' | ');
    assert.match(detail, /\bAI\b/i,
      `the reason recorded must name what was wrong, not a status code: "${detail}"`);
    assert.ok(!/replied 502/i.test(detail),
      `"the agent replied 502" is the one thing that helps nobody: "${detail}"`);
  } finally {
    await app.stop();
  }
});

/* =====================================================================
   3. AND A WORKING EMPLOYEE STILL ANSWERS NORMALLY
   ---------------------------------------------------------------------
   The fix must not become "always reassure the visitor". When the AI
   works, its own words go back, unchanged.
===================================================================== */
test('AND WHEN THE AI WORKS, ITS OWN ANSWER GOES BACK UNCHANGED', async () => {
  const b = await shopWithAWebsite('works');
  const app = await anAppWhose(b, () => ({ reply: 'We are open until six today.' }));

  try {
    const res = await aVisitorSays(b, 'what time do you close?');
    assert.strictEqual(res.status, 200, `a working employee must answer 200: ${res.text.slice(0, 200)}`);
    assert.strictEqual(res.body.reply, 'We are open until six today.',
      'and the visitor must get the employee\'s own words, not a stand-in');
  } finally {
    await app.stop();
  }
});

/* =====================================================================
   4. AND THE WIDGET SHOWS WHAT THE SERVER SAID
   ---------------------------------------------------------------------
   The server can say exactly the right thing and the widget can still
   print an apology over the top of it. Every failure became one
   sentence chosen in the browser, with the body never read.
===================================================================== */
test('AND THE WIDGET PREFERS THE SERVER\'S OWN WORDS TO ITS CANNED APOLOGY', () => {
  for (const f of ['widget/widget.js', 'website/hirealien.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');

    /* The branch that runs when the request was not ok. It must read
       the body for a message before falling back to its own words. */
    const i = src.indexOf('if (!res.ok)');
    assert.ok(i > -1, `${f} has no failure branch to check`);
    /* ONLY the failure branch. Taking a fixed number of characters
       swept up the SUCCESS branch below it, which of course reads the
       body — so the check passed while the failure branch ignored it
       completely. A test fooled by the code next door is worse than no
       test, and this one was, twice. */
    const branch = src.slice(i, src.indexOf('} else {', i));
    assert.ok(branch.length > 20 && branch.length < 1200,
      `${f}: could not isolate the failure branch (${branch.length} chars)`);

    assert.match(branch, /await res\.json\(\)/,
      `${f} prints its own apology without reading the body at all, so a server that explains `
      + 'exactly what happened is never heard.');
    assert.match(branch, /\.(error|reply)\b/,
      `${f} reads the body but not the message in it`);
  }
});

/* =====================================================================
   5. AND THE REASON SURVIVES THE TRIP OUT OF THE APP
   ---------------------------------------------------------------------
   The owner's log can only name the real reason if the real reason
   reaches it. The collector in the app throws on the status code alone
   and never reads the body, so "Could not get a response from your
   configured AI endpoint" — the one useful sentence, produced
   correctly by the app's own runtime — was replaced by "the agent
   replied 502" one line later, inside the owner's own computer.
===================================================================== */
test('AND THE APP SENDS BACK WHAT WENT WRONG, NOT THE STATUS CODE', () => {
  const src = fs.readFileSync(
    path.join(__dirname, '..', '..', 'desktop-app', 'runtime-core', 'message-collector.js'), 'utf8');

  const i = src.indexOf('if (!r.ok)');
  assert.ok(i > -1, 'the collector no longer checks the local reply at all');
  /* The statement itself, not its neighbourhood: the line AFTER it
     reads the body on the happy path, and a window that included it
     passed while the failure path threw the status code away. */
  const stmt = src.slice(i, src.indexOf('\n', src.indexOf('throw', i)));

  assert.ok(/await r\.(json|text)\(\)|detailOf|bodyText/.test(stmt),
    'The collector still throws on the status code without reading the body, so the only thing '
    + 'that travels back to the owner is "the agent replied 502". The app knew exactly what was '
    + 'wrong and threw the sentence away.');
});

/* =====================================================================
   6. AND THE OWNER IS TOLD BEFORE A CUSTOMER EVER ARRIVES
   ---------------------------------------------------------------------
   Everything above makes the failure honest once it happens. This is
   about not letting it happen in silence.

   The owner's channels page had exactly two things to say: connected,
   or not connected. An employee that is running, reaching us and
   collecting work — and has no AI on that computer to compose an
   answer with — is reported as "connected: messages arriving on your
   channels will be answered". That sentence is false, and the first
   person to find out is a stranger on their website.

   The app knows. It is the only thing that does: the key lives on that
   computer. So it says so on its heartbeat, and the page says so to
   the owner, before a customer is turned away rather than after.
===================================================================== */
test('AN EMPLOYEE RUNNING WITH NO AI IS NOT REPORTED AS READY TO ANSWER', async () => {
  const b = await shopWithAWebsite('noai');

  /* The app, running, with nothing to answer with. */
  await request(`/api/runtime/${b.agentId}/heartbeat`, {
    method: 'POST', runtimeKey: b.runtimeKey,
    body: { running: true, aiReady: false, aiReason: 'No AI is connected on this computer.' },
  });

  const st = await request(`/api/agents/${b.agentId}/connections`, { token: b.token });
  const ai = (st.body && st.body.aiEmployee) || {};

  assert.strictEqual(ai.canAnswer, false,
    'The channels page tells the owner their AI employee is connected and that messages will '
    + 'be answered, while that employee has no AI on it at all and can answer nobody. The app '
    + 'knows — it is the only thing that can know — and nothing was asking it.');

  assert.match(String(ai.cannotAnswerReason || ''), /\bAI\b/i,
    'and the page has to say what is missing, or the owner is back to guessing');
});

/* =====================================================================
   7. AND AN EMPLOYEE THAT CAN ANSWER IS NOT NAGGED
   ---------------------------------------------------------------------
   A warning that is also shown to people with nothing wrong is a
   warning everybody learns to scroll past.
===================================================================== */
test('AND AN EMPLOYEE WITH AN AI IS LEFT ALONE', async () => {
  const b = await shopWithAWebsite('hasai');

  await request(`/api/runtime/${b.agentId}/heartbeat`, {
    method: 'POST', runtimeKey: b.runtimeKey, body: { running: true, aiReady: true },
  });

  const st = await request(`/api/agents/${b.agentId}/connections`, { token: b.token });
  const ai = (st.body && st.body.aiEmployee) || {};
  assert.notStrictEqual(ai.canAnswer, false,
    'an employee that reports a working AI must not be warned about');
  assert.ok(!ai.cannotAnswerReason, 'and must carry no warning text');
});

/* =====================================================================
   8. AND AN OLDER APP IS NOT ACCUSED OF ANYTHING
   ---------------------------------------------------------------------
   An app that predates this says nothing about its AI. Silence is not
   "no AI connected" — it is no information, and claiming a fault on no
   information is how a working business gets sent to support.
===================================================================== */
test('AND AN APP THAT SAYS NOTHING ABOUT ITS AI IS NOT ACCUSED OF HAVING NONE', async () => {
  const b = await shopWithAWebsite('older');

  await request(`/api/runtime/${b.agentId}/heartbeat`, {
    method: 'POST', runtimeKey: b.runtimeKey, body: { running: true },
  });

  const st = await request(`/api/agents/${b.agentId}/connections`, { token: b.token });
  const ai = (st.body && st.body.aiEmployee) || {};
  assert.notStrictEqual(ai.canAnswer, false,
    'An older app reports nothing about its AI, and that was read as "it has none". Every '
    + 'business that had not updated would have been shown a fault it did not have.');
});
