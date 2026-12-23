/* =====================================================================
   a-wrong-connection-can-be-undone.test.js
   ---------------------------------------------------------------------
   THE OWNER'S REPORT: "channels, once connected, can't be disconnected
   — if for instance a user connects the wrong account the user is
   unable to disconnect and connect the correct one. Also update the
   Fiwano slots accordingly, automatically."

   Three separate faults produced that one experience, and each is
   enough on its own to trap somebody:

     1. The Disconnect button was drawn only on the branch where the
        channel reports itself CONNECTED. Connecting the wrong Facebook
        Page is exactly the case that does not land there — it finishes
        as requires_action, or error — and those states offered only
        "Reconnect" and "Try again", which run the same flow against
        the same wrong account. The owner was locked to their first
        mistake.

     2. Disconnecting a channel that had BOTH a connection record and a
        channel binding removed only the connection. The binding stayed,
        so the channel went on receiving and answering after the screen
        said it was disconnected.

     3. No Meta adapter had a disconnect() at all, so Fiwano was never
        told. It went on holding the slot for ever. On a small Fiwano
        plan, two wrong connections leave a business unable to connect
        the right one, with nothing on screen explaining why.

   A thing that cannot be undone is not a connection, it is a
   commitment, and nobody meant to make one.
   ===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const os = require('os');
const fs = require('fs');

const DB_FILE = path.join(os.tmpdir(), `undo-connection-${process.pid}.json`);
process.env.DB_FILE = DB_FILE;
process.env.CHANNEL_SECRET_KEY = 'ccvault_' + 'v'.repeat(40);

const db = require('../db');

let owner = null;
let agent = null;

before(async () => {
  owner = await db.createUser({
    name: 'Imran', company: 'Imran Electronics',
    email: `imran_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x',
  });
  agent = await db.createAgent(owner.id, {
    name: 'Shop assistant', role: 'support', tone: 'friendly', instructions: 'Help.',
  });
});

after(() => { try { fs.unlinkSync(DB_FILE); } catch { /* gone */ } });

/* =====================================================================
   1. THE BUTTON IS THERE IN THE STATES WHERE PEOPLE ACTUALLY NEED IT
   ---------------------------------------------------------------------
   Read from the page itself. The fault was not in the handler — that
   worked — but in which cards got a button at all, so that is what
   has to be asserted.
===================================================================== */
test('DISCONNECT IS OFFERED ON A CHANNEL THAT DID NOT FINISH CONNECTING', () => {
  const page = fs.readFileSync(
    path.join(__dirname, '..', '..', 'website', 'deploy-agent.html'), 'utf8');

  const fn = page.slice(page.indexOf('function card(c, meta)'));
  const body = fn.slice(0, fn.indexOf('\nfunction '));

  assert.match(body, /data-disconnect/,
    'the channel card must offer a way to disconnect');

  /* The live branch always had one. The question is whether anything
     outside it does — which is where a wrongly connected account
     lands. */
  const liveBranch = body.slice(body.indexOf('if (live)'), body.indexOf('} else if (c.status === \'has_number\')'));
  const rest = body.replace(liveBranch, '');
  assert.match(rest, /data-disconnect/,
    'A channel that connected to the WRONG account does not report itself connected — it sits '
    + 'in requires_action or error. Those cards offered only Reconnect and Try again, which run '
    + 'the same flow against the same wrong account. There must be a way out that is not the '
    + 'way back in.');
});

/* =====================================================================
   2. DISCONNECTING REMOVES THE BINDING TOO
   ---------------------------------------------------------------------
   Asserted against the route, because the failure is a record left
   behind rather than an error returned: the call succeeds, the screen
   updates, and the channel keeps answering.
===================================================================== */
test('DISCONNECTING REMOVES THE CHANNEL BINDING, NOT JUST THE CONNECTION RECORD', () => {
  const src = fs.readFileSync(
    path.join(__dirname, '..', 'routes', 'connections.js'), 'utf8');

  const del = src.slice(src.indexOf("router.delete('/:agentId/connections/:connectionId'"));
  const body = del.slice(0, del.indexOf('\nrouter.'));

  const marksDisconnected = body.indexOf('updateConnection');
  const removesBinding = body.indexOf('removeChannelBinding(agentId, req.userId, connection.channel)');

  assert.ok(removesBinding > -1,
    'A channel with both a connection record and a binding was only half disconnected. The '
    + 'binding kept receiving and answering while the screen said the channel was off.');
  assert.ok(removesBinding < marksDisconnected,
    'the binding must go before the connection is marked disconnected, so nothing can arrive '
    + 'in the gap between the two writes');
});

/* =====================================================================
   3. AND FIWANO IS TOLD, SO THE SLOT COMES BACK
   ---------------------------------------------------------------------
   The part the owner asked for by name. Exercised for real: the
   adapter is given a Fiwano channel id and the HTTP call it makes is
   intercepted, so this fails if the request is not made or is made
   against the wrong thing.
===================================================================== */
test('DISCONNECTING A FIWANO CHANNEL DELETES IT AT FIWANO, FREEING THE SLOT', async () => {
  const WhatsApp = require('../channels/adapters/whatsapp');

  const calls = [];
  const realFetch = global.fetch;
  global.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), method: (opts.method || 'GET').toUpperCase() });
    return {
      ok: true, status: 200,
      json: async () => ({ success: true }),
      text: async () => '{"success":true}',
      headers: { get: () => 'application/json' },
    };
  };

  /* Fiwano's client refuses to call without a key, and a test that
     passed because no call was attempted would prove nothing. */
  const hadKey = process.env.FIWANO_API_KEY;
  process.env.FIWANO_API_KEY = 'fw_test_key_for_disconnect';

  try {
    const adapter = new WhatsApp({
      config: { agentId: agent.id, tenantId: owner.id },
      secrets: { fiwanoChannelId: 'chan_wrong_account_123' },
      log: () => {},
    });

    assert.strictEqual(typeof adapter.disconnect, 'function',
      'No Meta adapter had a disconnect() at all, so the route that removes a channel had '
      + 'nothing to call and Fiwano was never told. The slot was held for ever.');

    const out = await adapter.disconnect();
    assert.strictEqual(out.released, true, 'it should report that the slot was released');

    const deleted = calls.find(c => c.method === 'DELETE' && c.url.includes('chan_wrong_account_123'));
    assert.ok(deleted,
      'Fiwano frees the slot when the channel is deleted, so disconnecting must delete it. '
      + `Calls made: ${JSON.stringify(calls)}`);
  } finally {
    global.fetch = realFetch;
    if (hadKey === undefined) delete process.env.FIWANO_API_KEY;
    else process.env.FIWANO_API_KEY = hadKey;
  }
});

/* =====================================================================
   4. AND A CHANNEL THAT NEVER WENT THROUGH FIWANO IS NOT SENT THERE
   ---------------------------------------------------------------------
   The mirror of the test above. A directly connected channel has no
   Fiwano channel id, and calling Fiwano about one would at best fail
   and at worst delete something belonging to another connection.
===================================================================== */
test('AND A DIRECTLY CONNECTED CHANNEL MAKES NO CALL TO FIWANO', async () => {
  const WhatsApp = require('../channels/adapters/whatsapp');

  const calls = [];
  const realFetch = global.fetch;
  global.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), method: (opts.method || 'GET').toUpperCase() });
    return { ok: true, status: 200, json: async () => ({}), text: async () => '{}', headers: { get: () => 'application/json' } };
  };

  try {
    const adapter = new WhatsApp({
      config: { agentId: agent.id, tenantId: owner.id },
      secrets: { pageAccessToken: 'direct-token', phoneNumberId: '123' },
      log: () => {},
    });
    const out = await adapter.disconnect();
    assert.strictEqual(out.released, false, 'there was no Fiwano slot to release');
    assert.deepStrictEqual(calls, [],
      'a channel connected directly to Meta has no Fiwano channel of its own, and must not '
      + 'cause a delete at Fiwano');
  } finally {
    global.fetch = realFetch;
  }
});

/* =====================================================================
   5. AND AN UNREACHABLE PROVIDER DOES NOT TRAP THE OWNER AGAIN
   ---------------------------------------------------------------------
   The whole report was about being stuck. A fix that makes
   disconnection depend on a third party being up would hand the owner
   a new way to be stuck, on a worse day.
===================================================================== */
test('AND A FIWANO THAT CANNOT BE REACHED DOES NOT BLOCK DISCONNECTING', () => {
  const src = fs.readFileSync(
    path.join(__dirname, '..', 'routes', 'connections.js'), 'utf8');
  const del = src.slice(src.indexOf("router.delete('/:agentId/connections/:connectionId'"));
  const body = del.slice(0, del.indexOf('\nrouter.'));

  /* Both branches — the binding-only one and the connection one —
     must wrap the provider call. The binding branch had no call at
     all before this, so it had no guard either. */
  const tries = (body.match(/try\s*{/g) || []).length;
  assert.ok(tries >= 2,
    'each path that talks to the provider must survive it being down: being unable to '
    + 'disconnect is the fault being fixed, and an unreachable Fiwano must not recreate it');

  assert.match(body, /Disconnected here anyway|Disconnected locally anyway/,
    'and it should say in the log that it went ahead, so the owner knows a slot may still '
    + 'need tidying up at Fiwano');
});
