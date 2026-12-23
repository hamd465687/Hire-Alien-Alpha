/* =====================================================================
   widget-address-is-checked.test.js — "the chat bubble does not appear"
   ---------------------------------------------------------------------
   THE OWNER'S REPORT, twice: the bubble does not appear at all.

   That is a different fault from every one fixed before it. "It appears
   and says it cannot reach us" is a server problem. "It does not
   appear" has exactly one cause: THE BROWSER COULD NOT LOAD THE SCRIPT.

   The entire install is one `<script src="https://…/hirealien.js">`. If
   that request fails, the customer's page shows nothing, says nothing,
   and reports nothing to the dashboard. The only trace anywhere is a
   line in a browser console the owner has no reason to open.
   Reproduced in a real browser: with an address that would not load,
   the page rendered no bubble and surfaced one failed request; with a
   reachable address the same page worked first time.

   The widget code was not at fault either time. The ADDRESS was, and
   there are several ordinary ways for it to be wrong on a live
   deployment — PUBLIC_BACKEND_URL pointing elsewhere, a certificate not
   yet live, a free hosting tier asleep so the request takes a minute,
   or the snippet issued on one host while the site is on another.

   So the address is now checked before the owner is given it: we make
   the same request their visitor's browser will make. This file proves
   the check catches each way it can fail, and — just as important —
   that it does not cry wolf when everything is fine.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const http = require('http');

const { checkWidgetReachable } = require('../channels/widget-reachable');

/* A stand-in for whatever is answering at the snippet's address. */
function serverThat(handler) {
  const server = http.createServer(handler);
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise(d => server.close(d)),
  })));
}

test('a working address passes', async () => {
  const s = await serverThat((q, res) => {
    res.writeHead(200, { 'Content-Type': 'application/javascript' });
    res.end('(function(){ /* hirealien widget */ })();');
  });
  try {
    const v = await checkWidgetReachable(s.base);
    assert.strictEqual(v.ok, true, `a healthy address was reported as broken: ${v.error}`);
    assert.match(v.url, /\/hirealien\.js$/, 'it must check the exact file the snippet names');
  } finally { await s.close(); }
});

test('a 404 is caught — the address is reachable but is not us', async () => {
  const s = await serverThat((q, res) => { res.writeHead(404); res.end('not found'); });
  try {
    const v = await checkWidgetReachable(s.base);
    assert.strictEqual(v.ok, false);
    assert.strictEqual(v.code, 'bad_status');
    assert.match(v.error, /404/, 'the owner should be told what came back');
    assert.match(v.fix, /PUBLIC_BACKEND_URL/,
      'and what to change — a verdict with no action is just a worry');
  } finally { await s.close(); }
});

test('a page that is not the widget is caught, even though it answers 200', async () => {
  /* THE ONE THAT WOULD HAVE BEEN MISSED BY A STATUS CHECK ALONE.
     A parked domain, a site builder's placeholder and a misconfigured
     proxy all answer 200 with HTML. A browser asked to run HTML as a
     script does nothing at all — which looks exactly like the fault
     being diagnosed. */
  const s = await serverThat((q, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<!doctype html><html><body>This domain is parked.</body></html>');
  });
  try {
    const v = await checkWidgetReachable(s.base);
    assert.strictEqual(v.ok, false,
      'Something that is not the widget answered 200 and was accepted. A browser downloads '
      + 'that, finds it is not a script, and no bubble appears — the exact reported fault.');
    assert.strictEqual(v.code, 'not_the_widget');
    assert.match(v.fix, /your own website/i,
      'this almost always means the address points at the customer\'s own site');
  } finally { await s.close(); }
});

test('a host that is asleep is caught and named as such', async () => {
  /* A free hosting plan sleeps after a quiet spell and takes the best
     part of a minute to wake. A visitor's browser gives up long before
     that, so no bubble appears — intermittently, which is the hardest
     kind of fault to report. */
  const s = await serverThat(() => { /* never answers */ });
  const prev = process.env.WIDGET_CHECK_TIMEOUT_MS;
  process.env.WIDGET_CHECK_TIMEOUT_MS = '600';
  try {
    delete require.cache[require.resolve('../channels/widget-reachable')];
    const { checkWidgetReachable: check } = require('../channels/widget-reachable');
    const v = await check(s.base);
    assert.strictEqual(v.ok, false);
    assert.strictEqual(v.code, 'too_slow');
    assert.match(v.error, /gives up|no chat bubble/i,
      'it must say what the visitor experiences, not just that a timer expired');
    assert.match(v.fix, /sleep/i, 'and name the usual cause');
  } finally {
    if (prev === undefined) delete process.env.WIDGET_CHECK_TIMEOUT_MS;
    else process.env.WIDGET_CHECK_TIMEOUT_MS = prev;
    delete require.cache[require.resolve('../channels/widget-reachable')];
    await s.close();
  }
});

test('an address that does not resolve at all is caught', async () => {
  const v = await checkWidgetReachable('http://127.0.0.1:1');
  assert.strictEqual(v.ok, false);
  assert.ok(['unreachable', 'too_slow'].includes(v.code), `unexpected code ${v.code}`);
  assert.match(v.fix, /PUBLIC_BACKEND_URL/);
});

test('no address at all is caught before anything is sent', async () => {
  for (const bad of ['', null, undefined, '/hirealien.js', 'www.hirealien.com']) {
    const v = await checkWidgetReachable(bad);
    assert.strictEqual(v.ok, false, `${JSON.stringify(bad)} should not pass`);
    assert.strictEqual(v.code, 'no_address');
  }
});

/* ---------------------------------------------------------------------
   AND THE OWNER IS ACTUALLY SHOWN IT
--------------------------------------------------------------------- */
test('the dashboard shows the verdict where the code is copied', () => {
  const fs = require('fs');
  const path = require('path');
  const page = fs.readFileSync(
    path.join(__dirname, '..', '..', 'website', 'deploy-agent.html'), 'utf8');

  assert.match(page, /widgetCheckBanner/,
    'the verdict is computed on the server and never shown, which helps nobody');
  /* EVERY call site, not merely one of them.
     ------------------------------------------------------------------
     This assertion originally matched a single call and so proved
     nothing: the dashboard reaches the snippet screen by two different
     routes — adding a website now, and reopening one already added —
     and a mutation that stripped the verdict from the first route left
     the test passing, because the second route still carried it. An
     owner arriving by the stripped route would have seen the code with
     no warning on it at all, which is the whole fault this is meant to
     prevent. So every call is checked. */
  const calls = page.match(/\n\s*showSnippet\([^;]*\);/g) || [];
  assert.ok(calls.length >= 2,
    `expected the two routes to the snippet screen, found ${calls.length}`);
  for (const call of calls) {
    assert.match(call, /widgetCheck/,
      'One route to the snippet screen does not pass the verdict:\n'
      + `${call.trim()}\nAn owner arriving that way is handed the code with no warning on it.`);
  }
  assert.match(page, /This code will not work yet/,
    'a failed check must say plainly that the code will not work, not hint at it');
});

test('the configure route returns the verdict with the snippet', () => {
  const fs = require('fs');
  const path = require('path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'connections.js'), 'utf8');
  assert.match(src, /checkWidgetReachable/,
    'the snippet is handed over without anyone checking the address in it');
  assert.match(src, /widgetCheck: widget/,
    'the check runs but its answer is not returned to the dashboard');

  /* And it must never block: an owner setting up before their DNS has
     propagated still needs their code. */
  assert.ok(!/if \(!widget\.ok\) return res\.status/.test(src),
    'a failed check must not refuse to issue the snippet — a snippet they cannot copy is '
    + 'worse than one with a warning on it');
});

/* =====================================================================
   AN INSECURE ADDRESS IS CAUGHT, BECAUSE A SECURE SITE REFUSES IT
   ---------------------------------------------------------------------
   A page served over https may not request an http address: the
   browser blocks it as mixed content and the request rejects. The chat
   reports that as "could not reach us just now" — the same sentence it
   shows for a broken connection — and nothing reaches this platform,
   so nothing here can notice.

   Almost every site builder's preview is served over https, so this is
   fatal on the customer's own site while the owner's own http test
   works perfectly. The symptom points nowhere near the cause, which is
   exactly why it is named.
===================================================================== */
test('AN http ADDRESS IS REPORTED, BECAUSE AN https SITE CANNOT USE IT', async () => {
  const v = await checkWidgetReachable('http://platform.example.com');
  assert.strictEqual(v.ok, false,
    'an insecure address was passed as healthy; every secure website using this snippet '
    + 'would show "could not reach us" and nothing would reach the platform to explain why');
  assert.strictEqual(v.code, 'insecure');
  assert.match(v.error, /secure/i);
  assert.match(v.fix, /PUBLIC_BACKEND_URL/);
  assert.strictEqual(v.secureUrl, 'https://platform.example.com/hirealien.js');
});

test('but a local address is still fine, because browsers treat it as secure', async () => {
  /* Refusing these would break every owner testing on their own
     machine before going live — and a browser does not block them. */
  const s = await serverThat((q, res) => {
    res.writeHead(200, { 'Content-Type': 'application/javascript' });
    res.end('/* hirealien */');
  });
  try {
    const v = await checkWidgetReachable(s.base);     // http://127.0.0.1:port
    assert.strictEqual(v.ok, true,
      `a local test address was rejected: ${JSON.stringify(v)}`);
  } finally { await s.close(); }
});
