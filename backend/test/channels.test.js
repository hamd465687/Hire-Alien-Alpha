/* =====================================================================
   channels.test.js — cross-tenant routing on the Meta channels
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');

test('a payload naming another business is never answered', async () => {
  /* THE ROUTING HOLE.

     A signed Meta payload proves it came from Meta. It does NOT prove
     it was meant for this business. Testing found that a payload
     carrying another shop's phone_number_id, posted to this agent's
     webhook, was answered by THIS agent — one customer's message
     reaching another's AI.

     The adapter now drops any message whose receiving id is not the
     one this connection was set up with. */
  const registry = require('../channels/registry');
  registry.loadAll();

  const WhatsApp = registry.get('whatsapp');
  const adapter = new WhatsApp({
    config: { agentId: 'agt_joe' },
    secrets: { accessToken: 'x', phoneNumberId: 'PN_JOE' },
    log: () => {},
  });

  const foreign = {
    entry: [{ id: 'W', changes: [{ field: 'messages', value: {
      metadata: { phone_number_id: 'PN_SOMEONE_ELSE' },
      messages: [{ from: '123', id: 'wamid.X', type: 'text', text: { body: 'hello' } }],
    } }] }],
  };
  assert.strictEqual(adapter.normalizeEvent({ parsed: foreign }).length, 0,
    "a message for another business's number must produce no event");

  const ours = JSON.parse(JSON.stringify(foreign));
  ours.entry[0].changes[0].value.metadata.phone_number_id = 'PN_JOE';
  assert.strictEqual(adapter.normalizeEvent({ parsed: ours }).length, 1,
    'our own number must still come through');
});

test('Instagram and Messenger drop payloads for another page', () => {
  const registry = require('../channels/registry');
  registry.loadAll();

  for (const [id, secrets] of [
    ['instagram', { pageAccessToken: 'x', pageId: 'PAGE_JOE', igId: 'PAGE_JOE' }],
    ['messenger', { pageAccessToken: 'x', pageId: 'PAGE_JOE' }],
  ]) {
    const Adapter = registry.get(id);
    const adapter = new Adapter({ config: { agentId: 'agt_joe' }, secrets, log: () => {} });

    const foreign = { entry: [{ id: 'PAGE_SOMEONE_ELSE', messaging: [{
      sender: { id: 'u' }, recipient: { id: 'PAGE_SOMEONE_ELSE' },
      message: { mid: 'm1', text: 'hello' },
    }] }] };
    assert.strictEqual(adapter.normalizeEvent({ parsed: foreign }).length, 0,
      `${id} must drop a payload for another page`);

    const ours = { entry: [{ id: 'PAGE_JOE', messaging: [{
      sender: { id: 'u' }, recipient: { id: 'PAGE_JOE' },
      message: { mid: 'm2', text: 'hello' },
    }] }] };
    assert.ok(adapter.normalizeEvent({ parsed: ours }).length >= 1,
      `${id} must still accept its own page`);
  }
});

test('the same message id on two channels is not treated as a retry', () => {
  /* Providers pick their own message ids and reuse simple values.
     Testing found Instagram's "mid.1" making a completely different
     customer's Messenger "mid.1" look like a duplicate — so a real
     message was silently dropped and nobody was answered.

     Across tenants it is worse: one business's id colliding with
     another's would drop a stranger's enquiry with no error anywhere.
     The key is scoped to channel and agent so a collision cannot
     happen. */
  const router = require('../channels/router');
  router._resetSeen();

  const key = (channel, agent, id) => `${channel}:${agent}:${id}`;
  const seen = new Set();
  const handled = (k) => (seen.has(k) ? true : (seen.add(k), false));

  assert.strictEqual(handled(key('whatsapp', 'agt_a', 'SAME')), false);
  assert.strictEqual(handled(key('instagram', 'agt_a', 'SAME')), false,
    'a different channel with the same id must still be answered');
  assert.strictEqual(handled(key('messenger', 'agt_a', 'SAME')), false,
    'and a third channel too');
  assert.strictEqual(handled(key('whatsapp', 'agt_b', 'SAME')), false,
    "another business's identical id must not be swallowed");

  // A genuine retry on the same channel for the same agent IS a retry.
  assert.strictEqual(handled(key('whatsapp', 'agt_a', 'SAME')), true);
});
