/* =====================================================================
   website-widget-on-a-real-site.test.js
   ---------------------------------------------------------------------
   THE OWNER'S REPORT: "For website connection the code snippet doesn't
   work — I paste it in Bolt where I created my website and it doesn't
   work."

   WHY EVERY EXISTING TEST PASSED WHILE THIS WAS BROKEN

   The website chat had plenty of tests. They called the API directly
   with a hand-written Origin header, through the endpoint
   /api/channels/website/connect/:agentId.

   **The dashboard does not use that endpoint.** The website card
   connects through /api/agents/:id/connections + /configure, which
   wrote a connection record, handed the owner a snippet, and never
   created the CHANNEL BINDING that the public widget endpoint reads to
   decide whether the chat is switched on. So the widget loaded on the
   customer's page, asked for a session, and was told "this chat is not
   switched on" — on every domain, for every customer, however perfectly
   the code had been pasted.

   Both halves worked in isolation. Nothing exercised the half a
   customer actually uses. That is the same shape of fault as a mock
   easier to satisfy than the real thing, and it has cost this project
   several releases.

   SO THIS TEST USES A REAL BROWSER ON A REAL FOREIGN ORIGIN.
   The platform runs on one port; the customer's website is served from
   another, on a hostname mapped through the browser's own resolver so
   the Origin header is a genuine domain rather than something a test
   wrote. The widget is loaded by pasting the snippet the dashboard
   actually produced, and it is driven the way a visitor drives it.

   Four installs are covered, because they fail in different ways:
     1. the snippet in plain HTML, on the connected domain
     2. the snippet inserted by a framework (React/Vite/Bolt), where
        document.currentScript is null
     3. a page on a domain that is NOT on the list — which must refuse
        clearly and tell the owner, not fail silently
     4. window.HIREALIEN_CONFIG, for a builder that strips attributes
===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { spawn } = require('child_process');

/* The fixture business pays us: there is no free trial, so an account
   created seconds ago is covered by nothing until it is. */
const { payInDatabaseFile } = require('./helpers/paying-business');


const PORT = 4866;      // the platform
const SITE = 4867;      // the customer's own website
const AI = 4868;        // stand-in model
const DB_FILE = path.join(os.tmpdir(), `widget-real-${process.pid}.json`);
/* THE BUSINESS'S OWN COMPUTER, genuinely running in this test.
   -------------------------------------------------------------------
   THE OWNER'S REQUEST: "the website chat bubble must appear correctly
   on the website, and whenever a visitor sends a message, the AI agent
   must respond accurately. This time, the complete integration must be
   verified rather than simply assuming that the connection is
   successful."

   Fair, and it was not being verified. There were two tests, each
   missing the other's half:

     - THIS file drove a real browser against a real server, and had no
       agent attached — so a visitor's message correctly came back 503
       "this AI employee is not online", and the test accepted that as
       proof the install worked. It proved the plumbing and never once
       saw an answer.

     - every-channel-real-customer.test.js attached a real runtime with
       real documents and got the menu price back — over plain HTTP,
       with no browser, so it never exercised the thing that was
       actually broken in production (the origin policy).

   Neither could catch a fault in the other's half, which is how a
   widget that could not work on any customer's website passed both.
   This file now runs the agent too, so one test covers the whole
   journey: browser, bubble, origin check, signed session, the open link
   to the owner's computer, their own documents, and the answer coming
   back to the page. */
const AGENT_PORT = 4869;
const KNOWLEDGE = path.join(os.tmpdir(), `widget-knowledge-${process.pid}`);
const AGENT_DATA = path.join(os.tmpdir(), `widget-agent-${process.pid}`);
let runtime, collector;

/* Real domains, resolved to this machine by the browser itself. The
   Origin header the server sees is then a genuine domain, which is the
   whole thing under test. */
const SHOP = 'joepizza.com';
const PREVIEW = 'sparkly-pizza-a1b2.bolt.host';   // what a site builder hands you
const SOMEONE_ELSE = 'not-joepizza.com';

let child, aiMock, siteMock, browser;
let token, agentId, connectionId, snippet;
const serverLog = [];

const sleep = ms => new Promise(r => setTimeout(r, ms));

let chromium = null;
try { ({ chromium } = require('playwright')); } catch { /* not installed */ }
const when = chromium ? test : (name) => test(name, { skip: 'playwright is not installed' }, () => {});

function api(pathname, { method = 'GET', body, headers = {} } = {}) {
  return new Promise((resolve) => {
    let data = null;
    const h = { ...headers, ...(token ? { Authorization: 'Bearer ' + token } : {}) };
    if (body !== undefined) {
      data = JSON.stringify(body);
      h['Content-Type'] = 'application/json';
      h['Content-Length'] = Buffer.byteLength(data);
    }
    const r = http.request({ host: '127.0.0.1', port: PORT, path: pathname, method, headers: h }, (res) => {
      let b = ''; res.on('data', d => b += d);
      res.on('end', () => { let p; try { p = JSON.parse(b); } catch { p = b; } resolve({ status: res.statusCode, body: p, text: b }); });
    });
    r.on('error', e => resolve({ status: 0, body: { error: e.message } }));
    if (data) r.write(data);
    r.end();
  });
}

/* The customer's website. Three pages, one per way of installing. */
function startSite() {
  siteMock = http.createServer((q, s) => {
    const page = (q.url || '/').split('?')[0];
    const src = (snippet.match(/src="([^"]+)"/) || [])[1] || '';
    const agent = (snippet.match(/data-agent-id="([^"]+)"/) || [])[1] || '';
    s.writeHead(200, { 'Content-Type': 'text/html' });

    if (page === '/framework') {
      /* What a React / Vite / Next / Bolt app does with a third-party
         snippet: build the tag in an effect and append it after mount.
         document.currentScript is null for a script inserted this way,
         which is what used to leave the widget unconfigured and
         silent. */
      return s.end(`<!doctype html><html><head><meta charset="utf-8"><title>Joe Pizza</title></head>
<body><div id="root"><h1>Joe Pizza</h1></div>
<script type="module">
  const el = document.createElement('script');
  el.src = ${JSON.stringify(src)};
  el.setAttribute('data-agent-id', ${JSON.stringify(agent)});
  el.defer = true;
  document.body.appendChild(el);

  /* AND THEN THE APP CARRIES ON LOADING ITS OWN CODE.
     ----------------------------------------------------------------
     This line is the whole reason this page exists. A bundled app does
     not stop after a third-party snippet: it keeps appending its own
     chunks, lazy routes and other vendors' tags. So by the time our
     script runs, the LAST script tag on the page is not ours.

     The widget used to identify itself as "the last script tag", which
     on a plain HTML page is right and in an app like this is a
     framework module with no agent id on it — so the widget concluded
     it was unconfigured and drew nothing, silently. Without this line
     the test passes against that bug. */
  const later = document.createElement('script');
  later.type = 'module';
  later.textContent = 'window.__appChunkLoaded = true;';
  document.body.appendChild(later);
</script></body></html>`);
    }

    if (page === '/as-module') {
      /* OUR FILE LOADED AS A MODULE, with the app's own code after it.
         ----------------------------------------------------------------
         A bundler is entitled to turn the tags in index.html into
         modules, and some do. `document.currentScript` is specified as
         null inside a module — so a widget that identifies itself as
         "the script being parsed, or else the last script tag" picks a
         tag belonging to the app, finds no agent id on it, and draws
         nothing. In silence.

         This is the one install where that genuinely happens, which is
         why it has a page of its own. */
      return s.end(`<!doctype html><html><head><meta charset="utf-8"><title>Joe Pizza</title></head>
<body><h1>Joe Pizza</h1>
<script type="module" src="${src}" data-agent-id="${agent}"></script>
<script type="module">window.__appChunkLoaded = true;</script>
</body></html>`);
    }

    if (page === '/config-object') {
      /* A builder that strips unknown attributes from tags. The agent
         id arrives in a global instead. */
      return s.end(`<!doctype html><html><head><meta charset="utf-8"><title>Joe Pizza</title>
<script>window.HIREALIEN_CONFIG = { agentId: ${JSON.stringify(agent)}, apiBase: ${JSON.stringify(new URL(src).origin)} };</script>
</head><body><h1>Joe Pizza</h1>
<script src="${src}" defer></script></body></html>`);
    }

    /* The plain paste, exactly as the dashboard gives it. */
    s.end(`<!doctype html><html><head><meta charset="utf-8"><title>Joe Pizza</title></head>
<body><h1>Joe Pizza</h1>
${snippet}
</body></html>`);
  });
  return new Promise(r => siteMock.listen(SITE, '127.0.0.1', r));
}

function startAi() {
  aiMock = http.createServer((q, s) => {
    let b = ''; q.on('data', d => b += d);
    q.on('end', () => {
      /* =====================================================================
         A STAND-IN THAT ANSWERS FROM WHAT IT WAS GIVEN
         ---------------------------------------------------------------------
         It used to return one fixed sentence whatever it was asked, and
         that made the end-to-end test below meaningless: the sentence
         came back whether or not the owner's documents had reached the
         model, so "the visitor got an answer" proved only that something
         replied.

         It now reads the price OUT OF THE SYSTEM PROMPT it is sent. If
         the menu on the owner's computer did not travel the whole chain
         — browser, platform, held link, their disk, retrieval — there is
         no price in the prompt and nothing to quote, and the test fails.
         That is the difference between testing the plumbing and testing
         that water comes out.

         Deliberately NOT a smarter stub. It does one thing: prove the
         documents arrived.
      ===================================================================== */
      let prompt = '';
      try {
        const sent = JSON.parse(b || '{}');
        prompt = (sent.messages || []).map(m => m.content || '').join('\n');
      } catch { /* answered generically below */ }

      const price = (prompt.match(/Margherita \$([\d.]+)/i) || [])[1];
      const content = price
        ? `A margherita is $${price}.`
        : 'I do not have the menu to hand.';

      s.writeHead(200, { 'Content-Type': 'application/json' });
      s.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content } }],
        usage: { prompt_tokens: 12, completion_tokens: 7 },
      }));
    });
  });
  return new Promise(r => aiMock.listen(AI, '127.0.0.1', r));
}

before(async () => {
  if (!chromium) return;
  await startAi();

  child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT), DB_FILE, NODE_ENV: 'production',
      JWT_SECRET: 'widgetrealsecret_'.repeat(2),
      PUBLIC_BACKEND_URL: `http://127.0.0.1:${PORT}`,
      MANAGED_AI_ENABLED: 'true',
      MANAGED_AI_KEY: 'sk-widget-real',
      MANAGED_AI_BASE_URL: `http://127.0.0.1:${AI}/v1`,
      /* =====================================================================
         THE ONE SETTING WHOSE ABSENCE MADE THIS WHOLE FILE PASS A BROKEN WIDGET
         ---------------------------------------------------------------------
         THE OWNER'S REPORT: "the chat says 'Could not reach us now,
         please check your connection' — and the widget's script loads
         fine."

         This file drives a real Chromium against a real server on real
         domains, and it still could not catch that. The reason is this
         line, which was missing.

         ALLOWED_ORIGIN is what a deployed platform sets, to stop any
         other website calling the API with a customer's session. Unset,
         the server accepts every origin — so the widget's cross-origin
         POST sailed through here and was refused on every real
         customer's website, where the variable IS set. The test was not
         wrong about anything it asserted; it was running a
         configuration no deployment uses.

         That is the same failure as a mock that is easier to satisfy
         than the real thing, arrived at through an environment variable
         instead of a stand-in. Every test from here on runs with the
         production origin policy in force.
      ===================================================================== */
      ALLOWED_ORIGIN: 'https://www.hirealien.com',
      /* The connection card is re-confirmed at most this often. Shortened
         here so the self-healing test below exercises the re-check
         instead of waiting a real minute for it. */
      WEBSITE_RECONFIRM_MS: '250',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', d => serverLog.push(String(d)));
  child.stderr.on('data', d => serverLog.push(String(d)));

  for (let i = 0; i < 80; i++) {
    const h = await api('/health');
    if (h.status === 200) break;
    await sleep(250);
  }

  const su = await api('/api/auth/signup', {
    method: 'POST',
    body: { name: 'Joe', company: 'Joe Pizza', email: `joe_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x' },
  });
  payInDatabaseFile(DB_FILE, su.body.user.id);
  token = su.body.token;
  const ag = await api('/api/agents', { method: 'POST', body: { name: 'Helper', role: 'support' } });
  agentId = (ag.body.agent || {}).id;
  await api('/api/managed-ai/enable', { method: 'POST', body: {} });

  /* EXACTLY the path the dashboard's website card takes. */
  const started = await api(`/api/agents/${agentId}/connections`, {
    method: 'POST', body: { channel: 'website' },
  });
  connectionId = started.body.connectionId;
  const cfg = await api(`/api/agents/${agentId}/connections/${connectionId}/configure`, {
    method: 'POST', body: { domain: SHOP },
  });
  snippet = cfg.body.snippet || '';

  /* ---- The owner's computer, with their own menu on it ------------- */
  fs.mkdirSync(KNOWLEDGE, { recursive: true });
  fs.writeFileSync(path.join(KNOWLEDGE, 'menu.txt'),
    'Margherita $11.50\nQuattro Formaggi $15.00\nWe open at nine every morning.\n');

  const { createRuntimeInstance } = require('../../desktop-app/runtime-core/server-core');
  const { createCollector } = require('../../desktop-app/runtime-core/message-collector');
  const runtimeKey = (ag.body.agent || {}).runtimeKey;

  runtime = createRuntimeInstance({
    name: 'Helper', role: 'support', tone: 'friendly',
    instructions: 'Answer from the menu.',
    port: AGENT_PORT, knowledge_folder: KNOWLEDGE, data_dir: AGENT_DATA,
    privacy_key: 'widget-real-privacy',
    agent_id: agentId, runtime_key: runtimeKey,
    ai_endpoint: {
      provider: 'openai-compatible',
      base_url: `http://127.0.0.1:${AI}/v1`,
      api_key: 'sk-owner', model: 'gpt-6.1-sol',
    },
  }, () => {});
  await runtime.start();

  /* The link the app holds OPEN to the platform. The platform cannot
     reach into a home network, so this is the only route a website
     message takes to the owner's documents. */
  collector = createCollector(agentId, {
    getAgent: () => ({
      config: {
        platform_api_base: `http://127.0.0.1:${PORT}/api`,
        runtime_key: runtimeKey, port: AGENT_PORT,
      },
      running: true, revoked: false,
    }),
    log: () => {},
  }).start();

  await startSite();

  /* The browser resolves our test domains to this machine, so the
     Origin the server sees is a real domain rather than a header a test
     wrote. */
  browser = await chromium.launch({
    args: [`--host-resolver-rules=MAP ${SHOP} 127.0.0.1, MAP ${PREVIEW} 127.0.0.1, MAP ${SOMEONE_ELSE} 127.0.0.1`],
  });
});

after(async () => {
  if (browser) await browser.close();
  try { if (collector && collector.stop) collector.stop(); } catch { /* down */ }
  try { if (runtime && runtime.stop) await runtime.stop(); } catch { /* down */ }
  try { fs.rmSync(KNOWLEDGE, { recursive: true, force: true }); } catch { /* gone */ }
  try { fs.rmSync(AGENT_DATA, { recursive: true, force: true }); } catch { /* gone */ }
  if (siteMock) siteMock.close();
  if (aiMock) aiMock.close();
  if (child) child.kill('SIGKILL');
  try { fs.unlinkSync(DB_FILE); } catch { /* gone */ }
});

/**
 * Loads one of the customer's pages in a real browser and reports what
 * happened: whether the bubble was drawn, what the widget asked the
 * server, and what it printed.
 */
async function visit(host, page = '/') {
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  const consoleLines = [];
  const calls = [];
  p.on('console', m => consoleLines.push(`${m.type()}: ${m.text()}`));
  p.on('pageerror', e => consoleLines.push('pageerror: ' + e.message));
  p.on('response', r => {
    if (/\/api\/channels\/website\//.test(r.url())) calls.push({ status: r.status(), url: r.url() });
  });
  /* A REQUEST THAT NEVER COMPLETED LEAVES NO RESPONSE TO LISTEN FOR.
     ----------------------------------------------------------------
     Only `response` was watched, so a request the browser refused to
     make — a blocked preflight, the exact fault behind "Could not reach
     us just now" — recorded nothing at all. The call list simply came
     back shorter, and every assertion about it was written as "find the
     session call", which then read as a missing call rather than a
     blocked one. Recorded with status 0, which is what the page sees. */
  p.on('requestfailed', r => {
    if (/\/api\/channels\/website\//.test(r.url())) {
      calls.push({ status: 0, url: r.url(), failure: (r.failure() || {}).errorText || 'blocked' });
    }
  });

  await p.goto(`http://${host}:${SITE}${page}`, { waitUntil: 'networkidle' });
  await sleep(900);

  const state = await p.evaluate(() => ({
    started: !!window.__hirealienLoaded,
    /* The widget lives in a CLOSED shadow root, so the host element is
       all a page (or a test) can see from outside — which is the point
       of the closed root. Its presence is what "the bubble appeared"
       means. */
    hostPresent: !!document.querySelector('div[data-hirealien]'),
    api: !!(window.HIREALIEN && window.HIREALIEN.send),
  }));

  return { ctx, page: p, consoleLines, calls, state };
}

/* =====================================================================
   1. THE PLAIN PASTE, ON THE CONNECTED DOMAIN
===================================================================== */
when('THE BUBBLE APPEARS AND REACHES US on a real site, cross-origin', async () => {
  const v = await visit(SHOP, '/');

  assert.ok(v.state.started,
    `the widget never started. Console:\n  ${v.consoleLines.join('\n  ')}`);
  assert.ok(v.state.hostPresent,
    'no chat bubble was added to the page — this is the owner\'s report, exactly');
  assert.ok(v.state.api, 'the public HIREALIEN api must exist so a site can open the chat itself');

  /* The install is checked as soon as the bubble is drawn, so a wrong
     install is visible while the owner is still looking at the page. */
  const session = v.calls.find(c => /\/session\//.test(c.url));
  assert.ok(session, 'the widget never asked for a session, so nothing verifies the install');
  assert.strictEqual(session.status, 200,
    `the session was refused (${session.status}) on the very domain the owner connected`);

  /* And a real message gets a real answer, through the widget's own
     code, from a foreign origin. */
  await v.page.evaluate(() => window.HIREALIEN.send('What time do you open?'));
  await sleep(1200);

  const msg = v.calls.find(c => /\/message\//.test(c.url));
  assert.ok(msg, 'the message never reached the platform');
  /* WHAT "ACCEPTED" MEANS HERE, AND WHY IT IS NOT A FULL REPLY.
     -----------------------------------------------------------------
     A website message is answered by the AI employee running on the
     BUSINESS'S OWN COMPUTER — that is the whole privacy design, and no
     such computer is attached in this harness. So the platform
     correctly answers 503 "this AI employee is not online".

     That is a different state from the faults this file exists for. The
     install is proved by the message being ACCEPTED: not 401 (session
     refused), not 403 (origin refused), not 404 (unknown agent). The
     reply itself travels the same route as every other channel's and is
     tested end to end, with a real runtime attached, in
     every-channel-real-customer.test.js. */
  const refusals = [401, 403, 404];
  assert.ok(!refusals.includes(msg.status),
    `the visitor's message was refused with ${msg.status} — the install, not the employee, is `
    + 'what this test is about');

  assert.deepStrictEqual(v.consoleLines.filter(l => /Hire Alien/.test(l)), [],
    `the widget complained on a correct install: ${v.consoleLines.join(' | ')}`);

  await v.ctx.close();
});

/* =====================================================================
   1b. "COULD NOT REACH US, PLEASE CHECK YOUR CONNECTION"
   ---------------------------------------------------------------------
   The owner's exact words, and the message the widget shows for one
   specific thing: `fetch` REJECTED. Not a refusal with a reason — the
   request never completed at all. On a correct install from a connected
   domain there is only one thing that does that, and it is CORS.

   The server sets ALLOWED_ORIGIN to lock the dashboard API to our own
   domain, which is right. The widget's two endpoints have to be
   exempt, because they are called from the customer's website by
   design. Getting that exemption mounted in the wrong place — after
   the general policy, where a preflight never reaches it — produced
   precisely this report: the script tag loaded (no preflight on a
   script tag), and the first POST was blocked.

   So this asserts on the browser's own verdict rather than on our
   server's status codes. A CORS failure is invisible in a status code:
   the browser does not hand the page one.
===================================================================== */
when('the widget\'s requests are not blocked by the platform\'s own origin policy', async () => {
  const v = await visit(SHOP, '/');

  const blocked = v.consoleLines.filter(l => /blocked by CORS|Access-Control-Allow-Origin/i.test(l));
  assert.deepStrictEqual(blocked, [],
    'The browser blocked the widget\'s request. This is "Could not reach us just now, please '
    + 'check your connection" as the visitor sees it: fetch rejects, so the widget cannot even '
    + 'read a reason. Check that the widget\'s CORS policy is mounted BEFORE the general '
    + `cors(ALLOWED_ORIGIN) middleware in server.js.\n  ${v.consoleLines.join('\n  ')}`);

  const failed = v.calls.filter(c => /\/api\/channels\/website\//.test(c.url) && c.status === 0);
  assert.deepStrictEqual(failed.map(c => c.url), [],
    'a widget request never completed at all, which from the page is indistinguishable from '
    + 'the platform being down');

  /* And the dashboard API must still be locked down — the exemption is
     for two public endpoints, not an opening of the whole API. */
  const probe = await v.page.evaluate(async (port) => {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/agents`, {
        method: 'GET', headers: { 'Content-Type': 'application/json' },
      });
      return { ok: true, status: r.status };
    } catch (e) {
      return { ok: false, error: String(e.message || e) };
    }
  }, PORT);
  assert.strictEqual(probe.ok, false,
    'The dashboard API answered a request from a customer\'s website. The widget exemption has '
    + 'been applied too widely: only /api/channels/website/session and /message may be called '
    + 'cross-origin.');

  await v.ctx.close();
});

/* =====================================================================
   2. INSERTED BY A FRAMEWORK — THE BOLT CASE
===================================================================== */
when('IT WORKS WHEN A FRAMEWORK INSERTS THE TAG (document.currentScript is null)', async () => {
  /* A React/Vite/Next/Bolt app appends the tag after mount. The widget
     used to look at the LAST script tag on the page instead, which in a
     bundled app is one of the framework's own modules, carrying no
     agent id — so it decided it had not been configured and drew
     nothing, in silence. */
  const v = await visit(SHOP, '/framework');

  assert.ok(v.state.started,
    `the widget did not start when inserted the way a framework inserts it. Console:\n  ${v.consoleLines.join('\n  ')}`);
  assert.ok(v.state.hostPresent, 'no bubble on a framework-rendered page');

  const session = v.calls.find(c => /\/session\//.test(c.url));
  assert.ok(session && session.status === 200,
    `the session was not issued: ${JSON.stringify(session)}`);

  await v.ctx.close();
});

when('IT WORKS WHEN OUR FILE IS LOADED AS A MODULE (currentScript is null)', async () => {
  /* The install where "the last script tag" is provably the wrong
     answer: inside a module, document.currentScript is null by
     specification, and a bundler may turn the tags in index.html into
     modules. The widget finds itself by looking for the snippet's own
     data-agent-id instead. */
  const v = await visit(SHOP, '/as-module');

  assert.ok(v.state.started,
    `the widget did not start when loaded as a module. Console:\n  ${v.consoleLines.join('\n  ')}`);
  assert.ok(v.state.hostPresent, 'no bubble when our file is loaded as a module');

  const session = v.calls.find(c => /\/session\//.test(c.url));
  assert.ok(session && session.status === 200,
    `the session was not issued: ${JSON.stringify(session)}`);

  await v.ctx.close();
});

/* =====================================================================
   3. A BUILDER THAT STRIPS ATTRIBUTES
===================================================================== */
when('a config object works where attributes are stripped', async () => {
  const v = await visit(SHOP, '/config-object');

  assert.ok(v.state.started,
    `window.HIREALIEN_CONFIG did not start the widget. Console:\n  ${v.consoleLines.join('\n  ')}`);
  assert.ok(v.state.hostPresent, 'no bubble when configured by object');

  await v.ctx.close();
});

/* =====================================================================
   4. A DOMAIN THAT IS NOT ON THE LIST
===================================================================== */
when('AN UNLISTED DOMAIN IS REFUSED, AND THE OWNER IS TOLD WHY', async () => {
  /* The refusal itself is correct and must stay — it is what stops a
     stranger embedding somebody else's agent and spending their credit.
     What was wrong is that it happened in total silence: the visitor was
     told "check your connection" and the owner was told nothing at all,
     anywhere. */
  const v = await visit(SOMEONE_ELSE, '/');

  const session = v.calls.find(c => /\/session\//.test(c.url));
  assert.ok(session, 'the widget must still ask, so the refusal is discoverable');
  assert.strictEqual(session.status, 403,
    'a site that is not on the list must not be answered');

  const said = v.consoleLines.join('\n');
  assert.match(said, /not on your connection's allowed list/i,
    `the console must say what is wrong, because that is where somebody who just pasted a `
    + `snippet looks. It said:\n${said}`);
  assert.match(said, new RegExp(SOMEONE_ELSE.replace('.', '\\.')),
    'the message must name the domain that was refused, or there is nothing to copy into the dashboard');

  /* AND THE OWNER SEES IT IN THEIR DASHBOARD, which is the half that
     turns this from a mystery into a one-click fix. */
  const events = await api(`/api/agents/${agentId}/integration-events`);
  const refusal = (events.body.events || []).find(e => e.type === 'domain_not_allowed');
  assert.ok(refusal,
    'the refusal was never recorded against the connection, so the owner has no way to learn '
    + 'that their site was turned away');
  assert.match(String(refusal.detail), new RegExp(SOMEONE_ELSE.replace('.', '\\.')),
    'the recorded event must name the domain so the owner knows what to add');

  await v.ctx.close();
});

/* =====================================================================
   5. ADDING THE PREVIEW DOMAIN FIXES IT, WITHOUT RECONNECTING
===================================================================== */
when('adding a site builder\'s preview domain makes it work immediately', async () => {
  /* The practical answer to the owner's report. Before this the only
     way to add a domain was to disconnect and start again. */
  const before = await visit(PREVIEW, '/');
  const firstSession = before.calls.find(c => /\/session\//.test(c.url));
  assert.strictEqual(firstSession && firstSession.status, 403,
    'a preview domain nobody has allowed yet must be refused to begin with');
  await before.ctx.close();

  const added = await api(`/api/agents/${agentId}/connections/${connectionId}/domains`, {
    method: 'POST', body: { domain: PREVIEW },
  });
  assert.strictEqual(added.status, 200, `adding a domain failed: ${JSON.stringify(added.body)}`);
  assert.ok(added.body.domains.includes(PREVIEW), 'the new domain must be on the list');
  assert.ok(added.body.domains.includes(SHOP),
    'adding one must not drop the domain that was already working');

  const after = await visit(PREVIEW, '/');
  const session = after.calls.find(c => /\/session\//.test(c.url));
  assert.strictEqual(session && session.status, 200,
    'the preview domain still does not work after being added');

  await after.page.evaluate(() => window.HIREALIEN.send('What time do you open?'));
  await sleep(1200);
  const msg = after.calls.find(c => /\/message\//.test(c.url));
  assert.ok(msg, 'the message never reached the platform from the newly added domain');
  assert.ok(![401, 403, 404].includes(msg.status),
    `a message from the newly added domain was refused for the install: ${JSON.stringify(msg)}`);

  await after.ctx.close();
});

/* =====================================================================
   6. THE SNIPPET ITSELF
===================================================================== */
when('the snippet the owner is given has an ABSOLUTE address', async () => {
  /* With PUBLIC_BACKEND_URL unset this used to come out as
     src="/hirealien.js" — a relative address, which the browser
     resolves against the CUSTOMER'S OWN SITE. Their site answers 404
     and nothing appears, with no error anywhere. */
  assert.match(snippet, /src="https?:\/\/[^"]+\/hirealien\.js"/,
    `the snippet's address must be absolute, or it loads from the customer's own domain: ${snippet}`);
  assert.match(snippet, /data-agent-id="agt_/, 'it must carry the agent id');
  assert.match(snippet, /defer/, 'defer keeps it from blocking the page it is pasted into');
});

when('the website connection turns itself Connected once the bubble is live', async () => {
  /* An owner who pasted the code correctly used to have no way to tell:
     the card stayed "Finishing setup…" until somebody actually chatted,
     so a correct install and a broken one looked identical. */
  const events = await api(`/api/agents/${agentId}/integration-events`);
  const loaded = (events.body.events || []).find(e => e.type === 'widget_loaded');
  assert.ok(loaded,
    'nothing records that the bubble was seen on a real page, so the owner cannot tell whether '
    + 'their paste worked');
  assert.match(String(loaded.detail), /live on/i, 'and it must say so in plain words');

  /* =====================================================================
     AND THE CARD ITSELF, WHICH IS THE THING THE OWNER ACTUALLY READS
     ---------------------------------------------------------------------
     THE OWNER'S REPORT: "on the Hire Alien website the website channel
     code does not show connected."

     The assertions above were the whole of this test, and they passed
     throughout — because an entry in the activity log is not the card.
     The card reads the CONNECTION RECORD, which the website setup leaves
     on `configuring`, and nothing advanced it. So the widget could load,
     be issued a session, and answer customers all day while the
     dashboard went on saying the setup was unfinished.

     Proved by mutation: with the fix removed, this test still passed.
     It was testing the half of the mechanism that worked.

     There are two stores here and a fault in either is invisible from
     the other, so both are now asserted.
  ===================================================================== */
  const conns = await api(`/api/agents/${agentId}/connections`);
  const website = (conns.body.connections || []).find(c => c.channel === 'website');
  assert.ok(website, 'the website connection is missing from the status list entirely');
  assert.strictEqual(website.status, 'connected',
    `The website card still says "${website.status}". The owner sees "Finishing setup…" on a `
    + 'widget that is live and answering, which is indistinguishable from a setup that failed — '
    + 'so the reasonable thing for them to do is tear the snippet out and paste it again.');

  /* =====================================================================
     AND IT MUST BE WRITTEN DOWN, NOT MERELY TRUE IN MEMORY
     ---------------------------------------------------------------------
     The assertion above reads the API, which reads the server's cached
     copy of the database. That makes it blind to a specific and easy
     mistake: advancing the record in memory and never saving it.

     Found by mutation. Putting back an early return that skipped the
     save — while leaving the in-memory change in place — broke no test
     at all, because the API went on reporting the cached value. The
     card would have looked right for as long as the server stayed up
     and reverted to "Finishing setup…" on the next restart, which is
     the hardest kind of fault to be told about: it comes back after a
     deploy and looks like a new one.

     This reads the file on disk, which is what survives a restart.
  ===================================================================== */
  const onDisk = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
  const savedConn = (onDisk.channelConnections || []).find(c => c.channel === 'website');
  assert.ok(savedConn, 'the website connection is not in the saved database at all');
  assert.strictEqual(savedConn.status, 'connected',
    'The card is only correct in memory — the change was never saved, so the owner\'s card '
    + 'reverts to "Finishing setup…" the next time the server restarts.');
});

/* =====================================================================
   AND A CARD LEFT STUCK BY AN EARLIER RELEASE HEALS ITSELF
   ---------------------------------------------------------------------
   This matters for every business already using the product. Their
   binding is marked installed, so the first version of the fix skipped
   them: a once-per-process guard returned before reaching the code that
   advances the card, and the card they are looking at today would have
   stayed wrong forever.

   The guard is now set only once the card has actually been observed
   correct, so a stuck one is retried on the next page view and then
   left alone.
===================================================================== */
when('a website card left on "Finishing setup" by an older release corrects itself', async () => {
  /* Put the card back into the stuck state, exactly as an existing
     deployment's database holds it. */
  const before = await api(`/api/agents/${agentId}/connections`);
  const entry = (before.body.connections || []).find(c => c.channel === 'website');
  assert.ok(entry && entry.id, 'this test needs the connection record');

  const raw = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
  const stored = (raw.channelConnections || []).find(c => c.id === entry.id);
  assert.ok(stored, 'the connection record should be in the database');
  stored.status = 'configuring';
  fs.writeFileSync(DB_FILE, JSON.stringify(raw, null, 2));

  /* The server re-checks a confirmed card once a minute rather than
     caching the answer forever, so this waits past that window. The
     wait is the behaviour under test: without it the test proves only
     that a freshly started process heals a card, which is the easy
     case and the one a deploy already covers. */
  await sleep(600);
  const v = await visit(SHOP, '/');
  assert.ok(v.state.started, 'the widget should still load');
  await sleep(500);

  const after = await api(`/api/agents/${agentId}/connections`);
  const healed = (after.body.connections || []).find(c => c.channel === 'website');
  assert.strictEqual(healed.status, 'connected',
    'A card stuck by an earlier release was not corrected by a page view, so every business '
    + 'already using the website chat would go on being told their setup is unfinished.');

  /* AND THE REPAIR MUST BE SAVED, not just true in this server's memory.
     ------------------------------------------------------------------
     This is the assertion that catches the specific mistake of
     advancing the record and then taking an early return that skips
     the save. On a FIRST page view the save happens anyway for other
     reasons, so the fault is invisible there — it only shows on the
     repair path, which is this test. Proved by mutation: without this
     line, removing the save broke nothing. */
  const healedOnDisk = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
  const savedHealed = (healedOnDisk.channelConnections || []).find(c => c.channel === 'website');
  assert.strictEqual(savedHealed.status, 'connected',
    'The repair was never written to disk, so the card reverts to "Finishing setup…" at the '
    + 'next restart — and comes back looking like a brand new fault after a deploy.');

  await v.ctx.close();
});

/* =====================================================================
   THE WHOLE JOURNEY, IN ONE TEST
   ---------------------------------------------------------------------
   THE OWNER'S REQUEST: "the website chat bubble must appear correctly
   on the website, and whenever a visitor sends a message, the AI agent
   must respond accurately, intelligently and without errors... the
   complete integration must be verified rather than simply assuming
   that the connection is successful."

   This is the test that was missing, and its absence is why a widget
   that could not work on any real website passed everything. The two
   existing tests each covered one half and accepted the other half's
   failure as normal: this file got a 503 and called the install proved,
   while the end-to-end test used plain HTTP and never met the origin
   policy that was actually broken.

   So this drives every link in the chain at once, with nothing stubbed
   between the visitor and the owner's documents:

     a real browser, on a real domain, cross-origin
       -> the snippet, loaded as a page would load it
         -> the bubble drawn into a closed shadow root
           -> a signed session, past the origin check
             -> the message endpoint, past the production CORS policy
               -> the open link to the owner's computer
                 -> their own menu file, read from disk
                   -> and the price back on the page

   WHAT IT DOES NOT CLAIM. The bubble's shadow root is CLOSED, on
   purpose, so no page script — including this test — can read the
   rendered text out of it. The answer is therefore checked where it
   genuinely arrives in the browser: the response to the widget's own
   fetch, observed by the browser itself. Pretending to read the
   rendered bubble would mean weakening the shadow root for a test,
   which would be a worse product for a better-looking assertion.
===================================================================== */
when('A VISITOR ASKS A QUESTION AND GETS THE BUSINESS\'S OWN ANSWER', async () => {
  const v = await visit(SHOP, '/');

  assert.ok(v.state.started, `the widget never started: ${v.consoleLines.join(' | ')}`);
  assert.ok(v.state.hostPresent, 'the chat bubble was not added to the page');

  /* The answer, captured from the browser's own view of the response —
     see the note above on the closed shadow root. */
  const answers = [];
  v.page.on('response', async (r) => {
    if (!/\/api\/channels\/website\/message\//.test(r.url())) return;
    try { answers.push({ status: r.status(), body: await r.text() }); } catch { /* gone */ }
  });

  await v.page.evaluate(() => window.HIREALIEN.send('How much is a margherita?'));

  /* The real route is browser -> platform -> held link -> the owner's
     computer -> back. Slower than a local call and worth waiting for. */
  for (let i = 0; i < 60 && !answers.length; i++) await sleep(250);

  assert.ok(answers.length,
    `the visitor's message never came back at all. Console: ${v.consoleLines.join(' | ')}`);

  const got = answers[answers.length - 1];
  assert.strictEqual(got.status, 200,
    `the visitor got HTTP ${got.status} instead of an answer: ${got.body}`);

  let parsed = null;
  try { parsed = JSON.parse(got.body); } catch { /* checked below */ }
  assert.ok(parsed && parsed.reply,
    `the reply field is missing from the answer: ${got.body}`);

  /* AND IT MUST BE THE BUSINESS'S OWN ANSWER, not a generic one. The
     price exists only in a file on the owner's computer, so this one
     assertion covers the entire chain being connected: a stubbed or
     short-circuited route cannot produce it. */
  assert.match(String(parsed.reply), /11\.50/,
    `The visitor was answered, but not from the business's own menu — so the message reached `
    + `something that was not the owner's documents. Got: ${parsed.reply}`);

  /* Nothing may have complained on the way through. */
  const complaints = v.consoleLines.filter(l => /Hire Alien|blocked by CORS/.test(l));
  assert.deepStrictEqual(complaints, [],
    `the widget complained during a working conversation: ${complaints.join(' | ')}`);

  await v.ctx.close();
});

/* =====================================================================
   AND IS THERE ACTUALLY A BUBBLE ON THE SCREEN?
   ---------------------------------------------------------------------
   Everything above proves the chain carries a question to the owner's
   documents and an answer back. None of it proves there is anything
   TO CLICK, and that is the fault reported twice:

       "the chat bubble still does not appear nor does it work"

   The test above says so itself: the shadow root is closed, so no page
   script can read what was rendered, and it would not weaken the root
   for a better-looking assertion. That was right — but it left the
   owner's actual symptom unproven, and the gap was filled by reasoning
   rather than by looking.

   It can be filled by looking, without changing the widget at all. The
   browser's own inspector protocol sees the rendered tree, closed
   shadow roots included, because it is the browser reporting on itself
   rather than a script reaching in. So this asks it:

     - is the launcher button really laid out, with a real size, at
       real screen coordinates a thumb could hit?
     - when it is clicked AT THOSE COORDINATES, as a person clicks,
       does the panel open with a message box?
     - when the question is TYPED on the keyboard, does the answer
       appear painted in the panel?

   Nothing is stubbed and nothing is relaxed. A widget that loads but
   renders nothing, renders at zero size, renders off-screen, or paints
   no reply fails here and passes everything else.
===================================================================== */
when('THE BUBBLE IS REALLY ON THE SCREEN, AND THE ANSWER IS PAINTED IN IT', async () => {
  const v = await visit(SHOP, '/');
  const cdp = await v.ctx.newCDPSession(v.page);
  await cdp.send('DOM.enable');

  /* The rendered tree as the browser itself sees it. */
  const everyNode = async () => {
    const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
    const out = [];
    (function walk(n) {
      out.push(n);
      for (const key of ['children', 'shadowRoots', 'contentDocument']) {
        const val = n[key];
        if (Array.isArray(val)) val.forEach(walk);
        else if (val && typeof val === 'object') walk(val);
      }
    })(root);
    return out;
  };
  const attrOf = (node, name) => {
    const a = node.attributes || [];
    for (let i = 0; i < a.length; i += 2) if (a[i] === name) return a[i + 1];
    return null;
  };
  const byClass = (nodes, tag, cls) => nodes.find(n => n.nodeName === tag
    && String(attrOf(n, 'class') || '').split(/\s+/).includes(cls));
  const boxOf = async (nodeId) => {
    const { model } = await cdp.send('DOM.getBoxModel', { nodeId });
    const q = model.content;
    return { x: (q[0] + q[4]) / 2, y: (q[1] + q[5]) / 2, w: model.width, h: model.height };
  };

  let nodes = await everyNode();
  const launcher = byClass(nodes, 'BUTTON', 'launcher');
  assert.ok(launcher,
    'THE CHAT BUBBLE IS NOT ON THE PAGE. The widget loaded and the host element is there, '
    + 'but nothing was rendered to click — the exact fault reported by the owner. '
    + `Console: ${v.consoleLines.join(' | ')}`);

  const lb = await boxOf(launcher.nodeId);
  assert.ok(lb.w >= 40 && lb.h >= 40,
    `the bubble rendered at ${Math.round(lb.w)}x${Math.round(lb.h)}px, which is not a `
    + 'target anyone can click. A visitor would report that it does not appear.');

  const view = v.page.viewportSize() || { width: 1280, height: 720 };
  assert.ok(lb.x > 0 && lb.y > 0 && lb.x < view.width && lb.y < view.height,
    `the bubble rendered off-screen at ${Math.round(lb.x)},${Math.round(lb.y)} in a `
    + `${view.width}x${view.height} window, so nobody can reach it`);

  /* Clicked where it is, not through its JavaScript. */
  await v.page.mouse.click(lb.x, lb.y);
  await sleep(700);

  nodes = await everyNode();
  const input = nodes.find(n => n.nodeName === 'INPUT');
  assert.ok(input, 'clicking the bubble opened no panel with a message box in it');
  const ib = await boxOf(input.nodeId);
  assert.ok(ib.w > 60 && ib.h > 10,
    `the message box rendered at ${Math.round(ib.w)}x${Math.round(ib.h)}px — unusable`);

  /* Typed on the keyboard, like a customer. The question matches the
     one the AI stand-in above answers from the prompt it is given: it
     repeats the price it can find in the owner's menu, and nothing
     else. So a price arriving on screen cannot have been invented
     anywhere along the way. */
  const question = 'How much is a margherita?';
  await v.page.mouse.click(ib.x, ib.y);
  await v.page.keyboard.type(question, { delay: 10 });
  await v.page.keyboard.press('Enter');

  let painted = '';
  for (let i = 0; i < 80 && !painted; i++) {
    nodes = await everyNode();
    const msgs = byClass(nodes, 'DIV', 'msgs');
    if (msgs) {
      const { outerHTML } = await cdp.send('DOM.getOuterHTML', { nodeId: msgs.nodeId });
      const text = outerHTML.replace(/<[^>]*>/g, ' ').replace(/&[a-z]+;/g, ' ')
        .replace(/\s+/g, ' ').trim();
      const after = text.split(question).slice(1).join(' ').trim();
      if (after.length > 8) painted = after;
    }
    if (!painted) await sleep(250);
  }

  assert.ok(painted,
    'the customer typed a question into a bubble that was really on the screen, and nothing '
    + 'was ever painted back into it');
  assert.ok(!/not switched on|could not reach|check your connection/i.test(painted),
    `the bubble painted an error instead of an answer: ${painted.slice(0, 200)}`);

  /* The price lives only in a file on the owner's computer, so seeing
     it ON THE SCREEN proves the whole chain AND the rendering. */
  assert.match(painted, /11\.50/,
    `the bubble painted a reply, but not the business's own price — so what reached the `
    + `screen did not come from the owner's documents. On screen: ${painted.slice(0, 200)}`);

  await v.ctx.close();
});
