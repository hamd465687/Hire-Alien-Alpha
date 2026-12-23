/* =====================================================================
   website-widget.test.js
   The widget endpoint is the only part of the platform a stranger can
   reach without logging in, so these are the tests that matter most.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-long-enough-for-widget-sessions';
const ws = require('../channels/website-session');

test('a domain matches itself, www and its subdomains — and nothing else', () => {
  assert.strictEqual(ws.originAllowed('https://joepizza.com', 'joepizza.com'), true);
  assert.strictEqual(ws.originAllowed('https://www.joepizza.com', 'joepizza.com'), true);
  assert.strictEqual(ws.originAllowed('https://shop.joepizza.com', 'joepizza.com'), true);
  assert.strictEqual(ws.originAllowed('http://joepizza.com:3000', 'joepizza.com'), true);
  assert.strictEqual(ws.originAllowed('https://joepizza.com', 'https://www.joepizza.com/'), true);

  /* THE ONE THAT MATTERS. A simple endsWith() would let
     notjoepizza.com through, and anyone could register a lookalike and
     spend another business's AI credit. The check is on a dot
     boundary. */
  assert.strictEqual(ws.originAllowed('https://notjoepizza.com', 'joepizza.com'), false);
  assert.strictEqual(ws.originAllowed('https://evil-site.com', 'joepizza.com'), false);
  assert.strictEqual(ws.originAllowed('https://joepizza.com.evil.com', 'joepizza.com'), false);
  assert.strictEqual(ws.originAllowed('', 'joepizza.com'), false);
  assert.strictEqual(ws.originAllowed('https://joepizza.com', ''), false);
});

test('a session is bound to one agent and cannot be replayed at another', () => {
  const joe = ws.issueSession('agt_joe');
  assert.ok(ws.readSession(joe, 'agt_joe'), 'its own agent must accept it');
  assert.strictEqual(ws.readSession(joe, 'agt_ahmed'), null,
    "one business's session must never address another's agent");
});

test('a forged or tampered session is refused', () => {
  assert.strictEqual(ws.readSession('made.up', 'agt_joe'), null);
  assert.strictEqual(ws.readSession('', 'agt_joe'), null);
  assert.strictEqual(ws.readSession(null, 'agt_joe'), null);

  // Change the payload, keep the signature.
  const real = ws.issueSession('agt_joe');
  const [body, sig] = real.split('.');
  const tampered = Buffer.from(JSON.stringify({ a: 'agt_ahmed', v: 'v_x', t: Date.now() })).toString('base64url');
  assert.strictEqual(ws.readSession(`${tampered}.${sig}`, 'agt_ahmed'), null,
    'a swapped payload must not verify');
});

test('an expired session is refused', () => {
  const crypto = require('crypto');
  const old = Date.now() - (ws.SESSION_MAX_AGE_MS + 60_000);
  const body = Buffer.from(JSON.stringify({ a: 'agt_joe', v: 'v_x', t: old })).toString('base64url');
  const sig = crypto.createHmac('sha256', process.env.JWT_SECRET + ':widget-session').update(body).digest('base64url');
  assert.strictEqual(ws.readSession(`${body}.${sig}`, 'agt_joe'), null,
    'a correctly signed but old session must still be refused');
});

test('every visitor gets their own session', () => {
  const a = ws.readSession(ws.issueSession('agt_joe'), 'agt_joe');
  const b = ws.readSession(ws.issueSession('agt_joe'), 'agt_joe');
  assert.notStrictEqual(a.visitorId, b.visitorId,
    'two visitors sharing a visitor id would share a conversation');
});

test('a flood is stopped, per visitor and per business', () => {
  ws._resetLimits();
  let blocked = 0;
  for (let i = 0; i < ws.LIMITS.visitor.max + 5; i++) {
    if (!ws.checkRate('agt_joe', 'v_1').allowed) blocked++;
  }
  assert.ok(blocked >= 5, 'one visitor sending too fast must be slowed');

  /* A different visitor is unaffected — one abuser must not take the
     chat down for everybody else. */
  ws._resetLimits();
  for (let i = 0; i < ws.LIMITS.visitor.max + 5; i++) ws.checkRate('agt_joe', 'v_1');
  assert.strictEqual(ws.checkRate('agt_joe', 'v_2').allowed, true);

  // And the per-business ceiling catches a distributed flood.
  ws._resetLimits();
  let agentBlocked = false;
  for (let i = 0; i < ws.LIMITS.agent.max + 10; i++) {
    const r = ws.checkRate('agt_joe', 'v_' + i);
    if (!r.allowed && r.scope === 'agent') agentBlocked = true;
  }
  assert.ok(agentBlocked, 'many visitors at once must still hit a ceiling');
  ws._resetLimits();
});
