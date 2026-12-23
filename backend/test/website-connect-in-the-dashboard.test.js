/* =====================================================================
   website-connect-in-the-dashboard.test.js — the button that refuses
   the address you just typed
   ---------------------------------------------------------------------
   THE OWNER, in their own words:

     "I click on connect and then pasted my bolt url in it then click on
      copy code below it — in red line it says please fill in [that bolt
      url] — and then I close. After that it remains on finishing setup."

   That red line is real and it names their own address back at them.
   Here is why.

   The dialog is shared by every channel and every panel. Its one
   button is bound ONCE, at page load, with addEventListener — and
   each panel that reuses the button sets `.onclick` as well. Setting
   `.onclick` does not replace a listener added with addEventListener,
   so BOTH run on every click.

   On the install panel that means pressing "Copy code" also runs the
   connect form's validation. That validation looks at every input
   inside the fields area — which on this panel is the "add another
   website" box, normally empty — and reports the missing one by
   reading the element just before it. The element just before it is
   the list of addresses already allowed. So:

       "Please fill in: my-site.bolt.host"

   The owner's own address, in red, telling them to fill in the thing
   they just filled in.

   AND IT IS WORSE THAN A WRONG MESSAGE. If anything IS typed in that
   box, the same stray handler runs the whole connect flow again and
   opens a SECOND website connection, which has no address configured
   and never finishes. The card the owner is looking at stays on
   "Finishing setup" for ever, because the one they are watching is not
   the one being set up.

   Only a browser can show this, so this test drives the real page.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const os = require('os');
const fs = require('fs');
const pathMod = require('path');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch { /* skipped below */ }
const when = chromium ? test : (name) => test(name, { skip: 'playwright is not installed' }, () => {});

/* =====================================================================
   A FREE PORT, CHOSEN FRESH, NOT A NUMBER WRITTEN DOWN
   ---------------------------------------------------------------------
   This file used to open its server on a fixed port, 4479. That is fine
   until the same port is still held by something else — the previous
   run's server a moment from dying, or a second copy of the suite. Then
   one of two things happens, and both lie:

     - our new server cannot bind, exits, and the first page.goto comes
       back ERR_CONNECTION_REFUSED, which reads like the dashboard being
       broken; or, worse,
     - /health is answered by the OTHER server, so the start-up check
       passes and the whole test then runs against a different database.

   So the port is now picked at the moment it is needed, by asking the
   operating system for one that is free, and the addresses are built
   from that. Nothing is written down and nothing can collide.
   ===================================================================== */
const net = require('net');

/* The fixture business pays us: there is no free trial, so an account
   created seconds ago is covered by nothing until it is. */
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

let PORT = 0;
let BASE = '';

let server = null;
let tmpDir = null;
/* Named, so the fixture can write a plan into the same database the
   spawned server reads. */
let DB_FILE = null;

async function api(path, opts = {}) {
  const r = await fetch(BASE + path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  const t = await r.text();
  let j = null; try { j = JSON.parse(t); } catch { /* html */ }
  return { status: r.status, body: j, text: t };
}

async function startPlatform() {
  tmpDir = fs.mkdtempSync(pathMod.join(os.tmpdir(), 'connect-ui-'));
  DB_FILE = pathMod.join(tmpDir, 'db.json');
  PORT = await freePort();
  BASE = `http://127.0.0.1:${PORT}`;
  server = spawn(process.execPath, ['server.js'], {
    cwd: pathMod.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT),
      PUBLIC_BACKEND_URL: BASE,
      JWT_SECRET: 'connect-ui-secret-0123456789abcdef',
      ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      ADMIN_API_KEY: 'connect-ui-admin',
      DB_FILE: DB_FILE,
      NODE_ENV: 'production',
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 80; i += 1) {
    await new Promise(r => setTimeout(r, 250));
    /* A server that has already exited will never answer, and waiting
       twenty seconds to discover that only hides the reason. */
    if (server.exitCode !== null) return false;
    try {
      const r = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(900) });
      /* Answered — but by us? If our own process has died, the answer
         came from somebody else's server on the same port, and every
         test after this would be reading a stranger's database. */
      if (r.ok) return server.exitCode === null;
    } catch { /* not yet */ }
  }
  return false;
}

function stopPlatform() {
  try { if (server) server.kill('SIGKILL'); } catch { /* gone */ }
  try { if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* gone */ }
}

/** A signed-in owner with one AI employee, as the dashboard expects. */

/* =====================================================================
   WAIT FOR THE PAGE TO BE FINISHED, NOT FOR A NUMBER OF MILLISECONDS
   ---------------------------------------------------------------------
   This file used a flat `waitForTimeout(1200)` after pressing a button
   that fires a request. On a quiet machine that is plenty. Running
   inside the whole suite — several servers, a browser and a hundred
   other tests competing for the same cores — it is sometimes not, and
   the test then reads a status line and a connection count while the
   request behind them is still in flight.

   It failed about one run in three that way, and an intermittent
   failure is worse than a steady one: it trains everybody to re-run
   until it is green, which is how a real fault eventually gets waved
   through.

   So it waits for the page to GO QUIET — no requests outstanding, and
   the status line unchanged across two reads — with a deadline far
   longer than the old sleep. On a fast machine it returns sooner than
   1200ms; on a loaded one it waits as long as it needs.
===================================================================== */
async function settled(page, { selector = '#dm-status', ms = 15000 } = {}) {
  try {
    await page.waitForLoadState('networkidle', { timeout: ms });
  } catch { /* a page that never goes idle still gets the check below */ }

  const until = Date.now() + ms;
  let last = null;
  let stable = 0;
  while (Date.now() < until) {
    const now = await page.locator(selector).textContent().catch(() => null);
    stable = (now === last) ? stable + 1 : 0;
    last = now;
    if (stable >= 2) return;
    await page.waitForTimeout(200);
  }
}

async function anOwnerWithAnAgent() {
  const email = `connect${Date.now()}@example.com`;
  let r = await api('/api/auth/signup', { method: 'POST',
    body: JSON.stringify({ email, password: 'Str0ng-Passw0rd!', name: 'Tony', company: "Tony's" }) });
  assert.ok(r.status < 300, `signup failed: ${r.status} ${r.text.slice(0, 200)}`);

  /* A business that pays us. This test connects a website from the
     dashboard exactly as an owner does; an AI employee whose business
     has no plan cannot connect a channel at all. */
  payInDatabaseFile(DB_FILE, r.body.user.id);
  const token = r.body.token;

  const r2user = r.body.user || { id: 'u', email, name: 'Tony' };

  r = await api('/api/agents', { method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({ name: 'Rosa', role: 'support' }) });
  const agentId = r.body && (r.body.id || (r.body.agent && r.body.agent.id));
  assert.ok(agentId, `could not create an agent: ${r.text.slice(0, 200)}`);
  return { token, agentId, email, user: r2user };
}

when('CONNECTING A WEBSITE FROM THE DASHBOARD, EXACTLY AS THE OWNER DOES IT', async () => {
  assert.ok(await startPlatform(), 'the platform never started');
  const browser = await chromium.launch();
  try {
    const { token, agentId, user } = await anOwnerWithAnAgent();
    const ctx = await browser.newContext();
    const page = await ctx.newPage();

    const consoleErrors = [];
    page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    page.on('pageerror', e => consoleErrors.push('pageerror: ' + e.message));

    /* "status 401" on its own names no address, and an error you cannot
       place is an error nobody fixes. Every refused request is recorded
       with its method and URL so the message below says WHICH one. */
    const refusedRequests = [];
    page.on('response', r => {
      if (r.status() >= 400) refusedRequests.push(`${r.request().method()} ${r.url()} -> ${r.status()}`);
    });

    /* Signed in, on the channels screen for this employee. */
    await page.goto(`${BASE}/deploy-agent.html`, { waitUntil: 'domcontentloaded' });
    /* Signed in exactly as logging in leaves the browser: the page
       checks for BOTH the token and the stored account, and bounces to
       the login screen without either. */
    await page.evaluate(({ t, u }) => {
      localStorage.setItem('hirealien_token', t);
      localStorage.setItem('hirealien_user', JSON.stringify(u));
    }, { t: token, u: user });
    await page.goto(`${BASE}/deploy-agent.html?id=${agentId}`, { waitUntil: 'networkidle' });

    /* Connect → Website. */
    const websiteConnect = page.locator('button', { hasText: /connect/i });
    await websiteConnect.first().waitFor({ state: 'visible', timeout: 15000 });
    await page.evaluate(() => {
      const open = window.open || null;
      if (typeof window.openWebsite === 'function') return window.openWebsite();
      /* The page exposes its opener as `open(channel)` in module scope;
         clicking the card's button is what a person does. */
      const cards = Array.from(document.querySelectorAll('[data-channel="website"], .dep-card'));
      for (const c of cards) {
        if (/website/i.test(c.textContent || '')) {
          const b = c.querySelector('button');
          if (b) { b.click(); return; }
        }
      }
      return open;
    });

    await page.locator('#dm-fields input').first().waitFor({ state: 'visible', timeout: 10000 });

    /* The address, typed in. */
    const SITE = 'my-site.bolt.host';
    await page.fill('#dm-fields input', SITE);
    await page.click('#dm-go');

    /* The install panel appears, with the code to copy. */
    await page.locator('#dm-snippet').waitFor({ state: 'visible', timeout: 20000 });
    const snippet = await page.locator('#dm-snippet').textContent();
    assert.match(snippet, /hirealien\.js/, `the snippet does not look like an install: ${snippet}`);

    /* AND NOW THE BUTTON SAYS "COPY CODE". The owner presses it. */
    const copyBtn = page.locator('#dm-go');
    assert.match(await copyBtn.textContent(), /copy/i,
      'the button on the install panel should offer to copy the code');

    const connectionsBefore = (await api(`/api/agents/${agentId}/connections`,
      { headers: { Authorization: `Bearer ${token}` } })).body;
    const countBefore = (connectionsBefore.connections || connectionsBefore || []).length;

    await copyBtn.click();
    await settled(page);

    /* 1 — NO RED LINE NAMING THE OWNER'S OWN ADDRESS BACK AT THEM. */
    const status = (await page.locator('#dm-status').textContent()) || '';
    const statusClass = (await page.locator('#dm-status').getAttribute('class')) || '';

    assert.ok(!/please fill in/i.test(status),
      `Pressing "Copy code" told the owner to fill in something. It said: "${status}" — and `
      + 'what it names is the address they have already added, read out of the list sitting '
      + 'above the box. The connect form\'s validation is running on the install panel, '
      + 'because the button carries two handlers at once.');
    assert.ok(!/\bbad\b/.test(statusClass),
      `copying the code put the dialog into an error state: "${status}"`);

    /* 2 — AND NO SECOND, EMPTY CONNECTION OPENED BEHIND IT. */
    const connectionsAfter = (await api(`/api/agents/${agentId}/connections`,
      { headers: { Authorization: `Bearer ${token}` } })).body;
    const after = (connectionsAfter.connections || connectionsAfter || []);
    assert.strictEqual(after.length, countBefore,
      `Pressing "Copy code" opened another website connection (${countBefore} before, `
      + `${after.length} after). The new one has no address configured and never finishes, `
      + 'and the card the owner is watching stays on "Finishing setup" for ever because the '
      + 'one being set up is not the one they are looking at.');

    /* 3 — the code really was copied, which is what the button is for. */
    const copied = await page.evaluate(async () => {
      try { return await navigator.clipboard.readText(); } catch { return null; }
    }).catch(() => null);
    if (copied !== null) {
      assert.match(copied, /hirealien\.js/,
        'the button did not copy the install code, which is its entire job');
    }

    assert.deepStrictEqual(consoleErrors.filter(e => !/favicon/i.test(e)), [],
      `the page reported errors while connecting: ${consoleErrors.join(' | ')}`
      + `\n  refused requests: ${refusedRequests.length ? refusedRequests.join('\n                    ') : 'none'}`);

    await ctx.close();
  } finally {
    await browser.close();
    stopPlatform();
  }
});

when('AND THE WEBSITE IS REALLY CONNECTED IN THE BACKEND, not just on screen', async () => {
  /* "it must show connected and should be connected in backend means in
     real". So this asks the platform, not the page: is the chat
     actually switched on for that address? */
  assert.ok(await startPlatform(), 'the platform never started');
  const browser = await chromium.launch();
  try {
    const { token, agentId } = await anOwnerWithAnAgent();
    const auth = { Authorization: `Bearer ${token}` };

    let r = await api(`/api/agents/${agentId}/connections`, { method: 'POST', headers: auth,
      body: JSON.stringify({ channel: 'website' }) });
    const connectionId = r.body.connectionId || r.body.id;

    r = await api(`/api/agents/${agentId}/connections/${connectionId}/configure`, {
      method: 'POST', headers: auth, body: JSON.stringify({ domain: 'my-site.bolt.host' }) });
    assert.ok(r.body && r.body.snippet, `no snippet: ${r.text.slice(0, 200)}`);

    /* THE TEST THAT MATTERS: a visitor's browser asks for a session
       from that address, and is given one. Nothing about the dashboard
       is involved. */
    const session = await fetch(`${BASE}/api/channels/website/session/${agentId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://my-site.bolt.host' },
      body: JSON.stringify({ page: 'https://my-site.bolt.host/' }),
    });
    const text = await session.text();
    assert.strictEqual(session.status, 200,
      'The address was configured in the dashboard and the chat is still not switched on for '
      + `it. A visitor is refused: ${session.status} ${text.slice(0, 200)}`);
  } finally {
    await browser.close();
    stopPlatform();
  }
});

/* =====================================================================
   AND THE INVARIANT ITSELF
   ---------------------------------------------------------------------
   The fault was not really "a wrong message on one panel". It was that
   the shared button could carry two handlers at once, because one was
   attached with addEventListener and the others with `.onclick`. Any
   new panel added later would do it again.

   So the rule is pinned: the button's behaviour is set in exactly one
   place.
===================================================================== */
test('the shared dialog button is only ever given one handler', () => {
  const fs = require('fs');
  const path = require('path');
  const page = fs.readFileSync(
    path.join(__dirname, '..', '..', 'website', 'deploy-agent.html'), 'utf-8');

  assert.ok(!/dm-go'\)\.onclick\s*=/.test(page),
    'a panel sets the shared button\'s onclick directly. That does not replace a listener '
    + 'added with addEventListener, so the button ends up doing two things at once — which '
    + 'is how pressing "Copy code" came to tell the owner to fill in their own address, and '
    + 'how it opened a second, empty website connection behind the one they were watching.');

  assert.ok(!/getElementById\('dm-go'\)\.addEventListener/.test(page),
    'the button is being given a permanent listener again; it must be set through setButton '
    + 'so that swapping panels swaps the behaviour with it');

  assert.match(page, /function setButton\(/,
    'the one place that decides what the button does has been removed');

  /* And the label and the behaviour are set together, so a panel can
     never show one thing and do another. */
  const calls = page.match(/setButton\([^)]*/g) || [];
  assert.ok(calls.length >= 3,
    `only ${calls.length} panel(s) go through setButton; the others will drift`);
});

/* =====================================================================
   THE SITE BUILDER'S SANDBOX ADDRESS
   ---------------------------------------------------------------------
   THE OWNER'S REPORT, quoting our own log:

     "The chat bubble loaded on
      zp1v56uxy8rdx5ypatb0ockcb9tr6a-oci3--5173--0df13572.local-
      credentialless.webcontainer-api.io, but that website is not on
      this connection's list (ai-agent-chat-websit-l773.bolt.host)."

   The refusal is correct — that address is not on the list, and the
   list is what stops a stranger embedding somebody else's agent. The
   advice that followed it was not: "add it to this connection". A site
   builder generates a new sandbox address every session, so by the time
   the owner has read the message the address has changed.

   What is stable is the family. So the refusal now names it and the
   dashboard offers the two decisions worth making, in one click each —
   made by the owner, visible in their allowed list, removable.
===================================================================== */
const PREVIEW = 'zp1v56uxy8rdx5ypatb0ockcb9tr6a-oci3--5173--0df13572'
  + '.local-credentialless.webcontainer-api.io';

when('A REFUSED BUILDER PREVIEW BECOMES ONE CLICK, AND THEN THE CHAT WORKS', async () => {
  assert.ok(await startPlatform(), 'the platform never started');
  const browser = await chromium.launch();
  try {
    const { token, agentId, user } = await anOwnerWithAnAgent();
    const auth = { Authorization: `Bearer ${token}` };

    /* The owner connected their published Bolt address, as they did. */
    let r = await api(`/api/agents/${agentId}/connections`, { method: 'POST', headers: auth,
      body: JSON.stringify({ channel: 'website' }) });
    const connectionId = r.body.connectionId || r.body.id;
    await api(`/api/agents/${agentId}/connections/${connectionId}/configure`, {
      method: 'POST', headers: auth,
      body: JSON.stringify({ domain: 'ai-agent-chat-websit-l773.bolt.host' }) });

    /* The bubble loads in the builder's sandbox and asks for a session. */
    const refused = await fetch(`${BASE}/api/channels/website/session/${agentId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: `https://${PREVIEW}` },
      body: JSON.stringify({ page: `https://${PREVIEW}/` }),
    });
    assert.strictEqual(refused.status, 403,
      'this test needs the refusal it is about; the address was allowed outright');
    const refusedBody = await refused.json();
    assert.strictEqual(refusedBody.previewFamily, 'webcontainer-api.io',
      'the refusal does not name the family, so neither the console nor the dashboard can '
      + `offer the only useful fix: ${JSON.stringify(refusedBody)}`);

    /* The owner opens the dashboard and looks at what happened. */
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${BASE}/deploy-agent.html`, { waitUntil: 'domcontentloaded' });
    await page.evaluate(({ t, u }) => {
      localStorage.setItem('hirealien_token', t);
      localStorage.setItem('hirealien_user', JSON.stringify(u));
    }, { t: token, u: user });
    await page.goto(`${BASE}/deploy-agent.html?id=${agentId}`, { waitUntil: 'networkidle' });

    const allowFamily = page.locator('[data-allow="webcontainer-api.io"]');
    await allowFamily.waitFor({ state: 'visible', timeout: 15000 });

    /* And the raw markers are not shown to them. */
    const shown = await page.locator('#dep-log-list').textContent();
    assert.ok(!/\[allow/.test(shown),
      `the owner is shown the machine markers meant for the buttons: ${shown.slice(0, 200)}`);

    await allowFamily.click();
    await settled(page);

    /* THE TEST THAT MATTERS: the same sandbox address can now chat. */
    const after = await fetch(`${BASE}/api/channels/website/session/${agentId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: `https://${PREVIEW}` },
      body: JSON.stringify({ page: `https://${PREVIEW}/` }),
    });
    assert.strictEqual(after.status, 200,
      'the owner allowed their builder\'s previews and the chat is still refused there, so '
      + `the button does nothing: ${(await after.text()).slice(0, 200)}`);

    /* A DIFFERENT session address works too, which is the whole point:
       the next time they open their project the name will have
       changed. */
    const tomorrow = 'aa99zz11kk22-oci3--5173--77ff0011.local-credentialless.webcontainer-api.io';
    const next = await fetch(`${BASE}/api/channels/website/session/${agentId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: `https://${tomorrow}` },
      body: JSON.stringify({ page: `https://${tomorrow}/` }),
    });
    assert.strictEqual(next.status, 200,
      'tomorrow\'s sandbox address is refused again, so the owner is back to chasing a name '
      + 'that changes every session — which is the fault, not the symptom');

    /* And it did not quietly open the door to everybody. */
    const stranger = await fetch(`${BASE}/api/channels/website/session/${agentId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://not-your-site.example.com' },
      body: JSON.stringify({ page: 'https://not-your-site.example.com/' }),
    });
    assert.strictEqual(stranger.status, 403,
      'allowing a builder\'s previews allowed an unrelated website as well, which would let '
      + "a stranger embed this agent and spend the owner's credit");
  } finally {
    await browser.close();
    stopPlatform();
  }
});

test('and an ordinary domain is not mistaken for a builder preview', () => {
  const { previewFamilyOf, adviceFor } = require('../channels/preview-hosts');
  for (const real of ['tonyspizza.com', 'shop.tonyspizza.co.uk', 'example.org']) {
    assert.strictEqual(previewFamilyOf(real), null,
      `${real} was treated as a throwaway preview address`);
    assert.strictEqual(adviceFor(real), null);
  }
  /* And the owner's own two addresses are each recognised. */
  assert.strictEqual(previewFamilyOf(PREVIEW).suffix, 'webcontainer-api.io');
  assert.strictEqual(previewFamilyOf('ai-agent-chat-websit-l773.bolt.host').suffix, 'bolt.host');
});
/* =====================================================================
   A PAGE ON ITS WAY TO THE LOGIN SCREEN ASKS FOR NOTHING
   ---------------------------------------------------------------------
   The sign-in guard sends a signed-out visitor to login.html by setting
   location.href. That only STARTS a navigation: the script below it
   carried on and fired three authorised requests with no authorisation
   to send. The server refused all three, correctly — but the visitor
   got a flash of console errors on the way out, and sometimes a script
   error from a half-drawn page writing into an element that had gone.

   This is also the fault that made this file's first test fail about
   one run in six for months. It was reported every time the refusals
   came back before the browser finished leaving, and it was re-run
   rather than read.

   So: open the page with nothing in storage, and assert that NOT ONE
   /api/ request leaves it.
   ===================================================================== */
when('A SIGNED-OUT VISITOR MAKES NO REFUSED REQUESTS ON THEIR WAY OUT', async () => {
  assert.ok(await startPlatform(), 'the platform never started');
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();

    const apiCalls = [];
    const consoleErrors = [];
    page.on('request', r => { if (/\/api\//.test(r.url())) apiCalls.push(`${r.method()} ${r.url()}`); });
    page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    page.on('pageerror', e => consoleErrors.push('pageerror: ' + e.message));

    /* BOTH WAYS IN, because the page starts work in two places and they
       are reached by different addresses:

         with ?id=   -> init() loads that employee's connections
         without     -> the page first asks which employees exist

       A test that only used one of these would pass with the other
       still firing refused requests. That is not a guess: written with
       the ?id= form alone, this test sailed through a deliberate undo
       of half the fix. */
    /* And every other page behind the sign-in, because the fault was
       never about this one page: it is about what requireAuth() does
       and does not stop. Four more pages had it. */
    const PAGES = [
      `${BASE}/deploy-agent.html?id=agt_whatever`,
      `${BASE}/deploy-agent.html`,
      `${BASE}/deploy.html?id=agt_whatever`,
      `${BASE}/deploy.html`,
      `${BASE}/billing.html`,
      `${BASE}/settings.html`,
      `${BASE}/dashboard.html`,
      `${BASE}/analytics.html?id=agt_whatever`,
      `${BASE}/manage.html?id=agt_whatever`,
    ];

    for (const where of PAGES) {
      apiCalls.length = 0;
      consoleErrors.length = 0;

      /* Nothing in storage: exactly what a stranger, or somebody whose
         session has run out, arrives with. */
      await ctx.clearCookies();
      await page.goto(where, { waitUntil: 'domcontentloaded' });

      /* Give anything that was going to fire the time to fire. The old
         page used this window to send its doomed requests. */
      await page.waitForTimeout(1500);

      assert.deepStrictEqual(apiCalls, [],
        `Opening ${where} with no sign-in, the page on its way to the login screen asked the `
        + 'server for things it could not be given. Setting location.href only starts a '
        + 'navigation; the script below it keeps running, so these went out with no sign-in '
        + 'and were refused:\n  ' + apiCalls.join('\n  '));

      assert.deepStrictEqual(consoleErrors.filter(e => !/favicon/i.test(e)), [],
        `a visitor being sent to the login screen from ${where} saw errors: ${consoleErrors.join(' | ')}`);

      /* And they really are being sent to the login screen. */
      await page.waitForURL(/login\.html/, { timeout: 10000 });
    }

    await ctx.close();
  } finally {
    await browser.close();
    stopPlatform();
  }
});
