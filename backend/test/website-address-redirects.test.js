/* =====================================================================
   website-address-redirects.test.js — the bubble appears and cannot
   speak
   ---------------------------------------------------------------------
   THE OWNER'S REPORT, after the snippet was pasted: the website card
   never leaves "Finishing setup", and a message in the bubble answers
   "Could not reach us just now. Please check your connection."

   That sentence is shown for ONE thing: the browser refused to make
   the request at all. Not a 4xx, not a 5xx — those have their own
   messages. The request never happened.

   AND THERE IS A WAY FOR THAT TO HAPPEN THAT EVERY CHECK WE HAVE WOULD
   MISS. A browser sends a preflight before a cross-origin POST that
   carries JSON, and **a preflight that is answered with a redirect
   fails.** Not follows — fails. Meanwhile a `<script src=...>` follows
   redirects perfectly happily.

   So on a deployment whose address redirects — a bare domain that
   sends you to its www one is the ordinary case, and this platform is
   deployed behind exactly that — every single symptom follows:

     - hirealien.js loads (a script GET follows the redirect)
     - the bubble appears, correctly
     - the session POST is preflighted, the preflight is redirected,
       and the browser refuses: "could not reach us"
     - so no session is ever granted, so the card never learns the
       widget is live, so it sits on "Finishing setup" for ever
     - and the reachability check added last release fetches the file
       with redirects followed, finds it perfectly fine, and reports
       that everything is in order

   Every one of those is in the owner's report, including the last.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const http = require('http');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch { /* reported below */ }
const when = chromium ? test : (name) => test(name, { skip: 'playwright is not installed' }, () => {});

const { checkWidgetReachable } = require('../channels/widget-reachable');

/* A host that redirects everything to another one, the way a bare
   domain redirects to its www. */
function redirector(toBase) {
  const server = http.createServer((q, res) => {
    res.writeHead(301, { Location: toBase + q.url });
    res.end();
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise(d => server.close(d)),
  })));
}

/* The real thing, at the address the redirect points to. */
function realPlatform() {
  const server = http.createServer((q, res) => {
    const path = (q.url || '').split('?')[0];

    if (path === '/hirealien.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript',
        'Access-Control-Allow-Origin': '*' });
      return res.end('window.__hirealienWidget = true; /* hirealien */');
    }

    /* Exactly the policy the platform uses for the widget's two
       paths. */
    if (path.startsWith('/api/channels/website/')) {
      res.setHeader('Access-Control-Allow-Origin', q.headers.origin || '*');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Vary', 'Origin');
      if (q.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, reply: 'We close at eleven.' }));
    }

    res.writeHead(404);
    res.end();
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise(d => server.close(d)),
  })));
}

/* The customer's own website, on a different origin, with nothing on
   it but the snippet's address. */
function customerSite(apiBase) {
  const page = `<!doctype html><html><head><meta charset="utf-8"><title>Shop</title></head>
<body><h1>Shop</h1><script>
window.API_BASE = ${JSON.stringify(apiBase)};
window.talk = async function () {
  try {
    const r = await fetch(window.API_BASE + '/api/channels/website/session/agt_1', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ page: location.href }),
    });
    return { ok: true, status: r.status };
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
};
</script></body></html>`;
  const server = http.createServer((q, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(page);
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({
    url: `http://127.0.0.1:${server.address().port}/`,
    close: () => new Promise(d => server.close(d)),
  })));
}

/* =====================================================================
   1. THE FAULT ITSELF, IN A REAL BROWSER
===================================================================== */
when('A SNIPPET POINTING AT A REDIRECTING ADDRESS CANNOT SPEAK, IN A REAL BROWSER',
  async () => {
    const real = await realPlatform();
    const redirect = await redirector(real.base);
    const site = await customerSite(redirect.base);
    const browser = await chromium.launch();

    try {
      const page = await (await browser.newContext()).newPage();
      await page.goto(site.url, { waitUntil: 'load' });

      /* The script loads perfectly well through the redirect — which is
         why the bubble appears and everything looks installed. */
      const scriptLoaded = await page.evaluate(async (base) => {
        try {
          await new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = base + '/hirealien.js';
            s.onload = resolve; s.onerror = reject;
            document.head.appendChild(s);
          });
          return !!window.__hirealienWidget;
        } catch { return false; }
      }, redirect.base);

      assert.strictEqual(scriptLoaded, true,
        'the widget file did not load through the redirect, so this test is not reproducing '
        + 'the reported situation');

      /* And the conversation cannot start, because the preflight is
         redirected and a redirected preflight FAILS. */
      const spoke = await page.evaluate(() => window.talk());
      assert.strictEqual(spoke.ok, false,
        'the preflight through a redirect succeeded, so this browser does not reproduce the '
        + 'fault and the test proves nothing');

      /* The same address, without the redirect, works — proving it is
         the redirect and nothing else. */
      const direct = await customerSite(real.base);
      try {
        const p2 = await (await browser.newContext()).newPage();
        await p2.goto(direct.url, { waitUntil: 'load' });
        const ok = await p2.evaluate(() => window.talk());
        assert.strictEqual(ok.ok, true,
          `the direct address failed too, so the redirect is not the cause: ${ok.error}`);
      } finally {
        await direct.close();
      }
    } finally {
      await browser.close();
      await site.close();
      await redirect.close();
      await real.close();
    }
  });

/* =====================================================================
   2. AND THE CHECK WE GIVE THE OWNER MUST SEE IT
   ---------------------------------------------------------------------
   The reachability check added last release fetches the widget file
   with redirects followed — which is what a script tag does, so it
   found everything in order while the chat could not say a word. A
   check that passes while the thing it checks is broken is worse than
   no check: it sends the owner looking somewhere else.
===================================================================== */
test('THE ADDRESS CHECK CATCHES A REDIRECT INSTEAD OF FOLLOWING IT', async () => {
  const real = await realPlatform();
  const redirect = await redirector(real.base);
  try {
    const verdict = await checkWidgetReachable(redirect.base);

    assert.strictEqual(verdict.ok, false,
      'The address in the snippet redirects. The widget file loads through it, so this check '
      + 'reported everything was fine — while every message the chat tries to send is refused '
      + 'by the browser before it leaves the page. The owner is told their install is good '
      + 'and sent looking somewhere else.');
    assert.strictEqual(verdict.code, 'redirects');
    assert.match(verdict.error, /redirect/i);
    assert.match(verdict.fix, /PUBLIC_BACKEND_URL/,
      'the owner must be told which setting to change');
    assert.ok(verdict.finalUrl && verdict.finalUrl.startsWith(real.base),
      `the check should name the address it ends up at, so the owner can paste that one: `
      + JSON.stringify(verdict));
  } finally {
    await redirect.close();
    await real.close();
  }
});

test('and an address that does not redirect still passes', async () => {
  const real = await realPlatform();
  try {
    const verdict = await checkWidgetReachable(real.base);
    assert.strictEqual(verdict.ok, true,
      `a direct address was reported as broken: ${JSON.stringify(verdict)}`);
  } finally {
    await real.close();
  }
});

/* =====================================================================
   3. AND THE SNIPPET THE OWNER IS GIVEN USES AN ADDRESS THAT WORKS
   ---------------------------------------------------------------------
   Telling the owner their address redirects is necessary and is not
   enough. They pasted the code and watched it fail; the useful thing
   is a snippet that works while they fix the setting.

   The address is resolved through redirects elsewhere already, by
   asking this platform's own /health — but a container cannot always
   reach its own public address, and when that probe fails the raw
   setting is used. That is the path this fell down, so the correction
   is made from the outside-in check, which makes the same request a
   visitor's browser makes.
===================================================================== */
test('THE SNIPPET IS BUILT FROM THE ADDRESS THE REDIRECT ENDS AT', async () => {
  const fs = require('fs');
  const path = require('path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'connections.js'), 'utf-8');

  /* The snippet must be built AFTER the check that can correct the
     address — it was built and STORED before it, so the owner was
     handed one address and the saved copy kept another. */
  const checkAt = src.indexOf('checkWidgetReachable');
  const builtAt = src.indexOf('const snippet = buildSnippet(');
  const storedAt = src.indexOf('metadata: { domain: host, domains: hosts, snippet');

  assert.ok(checkAt > 0 && builtAt > 0 && storedAt > 0,
    'the configure route no longer looks like itself; this test needs rewriting');
  assert.ok(checkAt < builtAt,
    'the snippet is built before the check that can correct its address, so the correction '
    + 'cannot reach it');
  assert.ok(builtAt < storedAt,
    'the snippet is stored before it is built from the settled address — the dashboard would '
    + 'return one address and the saved copy keep another, which is how this product has '
    + 'been bitten before');

  assert.match(src, /widget\.code === 'redirects'/,
    'a redirecting address is no longer corrected at all');
  assert.match(src, /widget_address_corrected/,
    'the correction is silent — the owner has no record of why their snippet differs from '
    + 'the setting they typed');
});

test('and the correction only happens when the corrected address really works', async () => {
  /* Swapping in an address that is also broken would turn one fault
     into two and hide the first. */
  const fs = require('fs');
  const path = require('path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'connections.js'), 'utf-8');
  const block = src.slice(src.indexOf("widget.code === 'redirects'"));
  assert.match(block.slice(0, 1200), /recheck && recheck\.ok/,
    'the redirect target is used without being checked, so a broken address could replace a '
    + 'broken address');
});

/* =====================================================================
   4. THE ROUTE ITSELF, DRIVEN WITH A REDIRECTING ADDRESS
   ---------------------------------------------------------------------
   The two tests above read the source, and that was not enough: a
   mutation that disabled the correction entirely left them both
   passing, because the text they look for was still there in a branch
   that could never run. A source check can say the code exists. Only
   driving it can say it works.

   This starts the real platform with its public address set to one
   that redirects, asks for an install snippet exactly as the dashboard
   does, and reads the address out of the snippet it is given.
===================================================================== */
test('THE SNIPPET HANDED OVER POINTS AT AN ADDRESS A BROWSER CAN POST TO', async () => {
  const { spawn } = require('child_process');
  const pathMod = require('path');

  const real = await realPlatform();   // stands in for the deployed host

  /* A host that redirects everything EXCEPT the health probe — which
     is the shape that defeated the resolver already in place: it looks
     for a redirect on /health, finds none, and keeps the bare address.
     A container that simply cannot reach its own public address lands
     in the same place. */
  const redirect = await (async () => {
    const server = http.createServer((q, res) => {
      if ((q.url || '').startsWith('/health')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end('{"ok":true}');
      }
      res.writeHead(301, { Location: real.base + q.url });
      res.end();
    });
    return new Promise(r => server.listen(0, '127.0.0.1', () => r({
      base: `http://127.0.0.1:${server.address().port}`,
      close: () => new Promise(d => server.close(d)),
    })));
  })();

  const PORT = 4473;
  const os = require('os');
  const fs = require('fs');
  const tmpDir = fs.mkdtempSync(pathMod.join(os.tmpdir(), 'redirect-test-'));
  const dbFile = pathMod.join(tmpDir, 'db.json');
  const server = spawn(process.execPath, ['server.js'], {
    cwd: pathMod.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT),
      PUBLIC_BACKEND_URL: redirect.base,
      JWT_SECRET: 'redirect-test-secret-0123456789abcd',
      ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      ADMIN_API_KEY: 'redirect-test-admin',
      NODE_ENV: 'production',
      /* ITS OWN DATABASE, IN A TEMPORARY FOLDER.
         Without this the spawned server writes backend/data/db.json
         into the project — and the packaging tests, rightly, fail the
         build for a database sitting where a release would pick it up.
         A test that leaves its own mess behind is a test that breaks
         the build for everyone else. */
      DB_FILE: dbFile,
    },
    stdio: 'ignore',
  });

  const api = async (p, opts = {}) => {
    const r = await fetch(`http://127.0.0.1:${PORT}${p}`, {
      ...opts,
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    });
    const t = await r.text();
    let j = null; try { j = JSON.parse(t); } catch { /* html */ }
    return { status: r.status, body: j, text: t };
  };

  try {
    /* Wait for it to come up. */
    let up = false;
    for (let i = 0; i < 80 && !up; i += 1) {
      await new Promise(r => setTimeout(r, 250));
      try {
        const r = await fetch(`http://127.0.0.1:${PORT}/health`, { signal: AbortSignal.timeout(900) });
        up = r.ok;
      } catch { /* not yet */ }
    }
    assert.ok(up, 'the platform never started, so nothing here can be asserted');

    const email = `redir${Date.now()}@example.com`;
    let r = await api('/api/auth/signup', { method: 'POST',
      body: JSON.stringify({ email, password: 'Str0ng-Passw0rd!', name: 'Tony',
        company: "Tony's" }) });
    assert.ok(r.status < 300, `signup failed: ${r.status} ${r.text.slice(0, 200)}`);

    /* A business that pays us. This test is about the address a
       snippet points at, not about billing — but an AI employee whose
       business has no plan cannot connect a channel at all, so there
       would be no snippet to check. */
    require('./helpers/paying-business').payInDatabaseFile(dbFile, r.body.user.id);

    const auth = { Authorization: `Bearer ${r.body.token}` };

    r = await api('/api/agents', { method: 'POST', headers: auth,
      body: JSON.stringify({ name: 'Rosa', role: 'support' }) });
    const agentId = r.body && (r.body.id || (r.body.agent && r.body.agent.id));
    assert.ok(agentId, `could not create an agent: ${r.status} ${r.text.slice(0, 200)}`);

    r = await api(`/api/agents/${agentId}/connections`, { method: 'POST', headers: auth,
      body: JSON.stringify({ channel: 'website' }) });
    const connectionId = r.body && (r.body.connectionId || r.body.id);
    assert.ok(connectionId, `could not open a website connection: ${r.text.slice(0, 200)}`);

    r = await api(`/api/agents/${agentId}/connections/${connectionId}/configure`, {
      method: 'POST', headers: auth, body: JSON.stringify({ domain: 'shop.example.com' }),
    });
    const snippet = r.body && r.body.snippet;
    assert.ok(snippet, `no snippet was issued: ${r.status} ${r.text.slice(0, 300)}`);

    const src = (snippet.match(/src="([^"]+)"/) || [])[1] || '';
    assert.ok(!src.startsWith(redirect.base),
      'The snippet points at an address that redirects. The widget will load through it and '
      + 'the bubble will appear, and then a browser will refuse to send a single message — '
      + '"could not reach us just now" — and the card will sit on "Finishing setup" for '
      + `ever. Snippet address: ${src}`);
    assert.ok(src.startsWith(real.base),
      `the snippet should use the address the redirect ends at. Got: ${src}`);

    /* And the owner is told, so the setting itself can be fixed. */
    const events = await api(`/api/agents/${agentId}/integration-events`, { headers: auth });
    const text = JSON.stringify(events.body || {});
    assert.match(text, /widget_address_corrected|redirect/i,
      'the snippet was corrected silently, so the owner has no idea why it differs from the '
      + 'address they configured, and no reason to fix the setting');
  } finally {
    try { server.kill('SIGKILL'); } catch { /* gone */ }
    await redirect.close();
    await real.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* gone */ }
  }
});
