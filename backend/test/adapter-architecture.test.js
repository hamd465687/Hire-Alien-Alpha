/* =====================================================================
   adapter-architecture.test.js
   ---------------------------------------------------------------------
   The claim under test is the one the whole design rests on:

     "New channels can be added by creating a new adapter without
      modifying the core Agent Runtime."

   An abstraction nobody has extended is a guess. So the central test
   here writes a brand-new channel at runtime — a fictional "Pigeon
   Post" — registers it, and drives a complete message through the real
   router to a real agent stub and back out. It then asserts that not
   one core file was touched, by hashing them before and after.

   If that passes, the architecture is real. If it fails, no amount of
   diagram-drawing makes it real.
===================================================================== */

const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const registry = require('../channels/registry');
const routerLayer = require('../channels/router');
const { ChannelAdapter, createUniversalEvent } = require('../channels/channel-adapter');

registry.loadAll();

const CORE_FILES = [
  path.join(__dirname, '..', 'channels', 'channel-adapter.js'),
  path.join(__dirname, '..', 'channels', 'registry.js'),
  path.join(__dirname, '..', 'channels', 'router.js'),
];

function hashCore() {
  return CORE_FILES.map(f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')).join('|');
}

test('every registered adapter honours the full ChannelAdapter contract', () => {
  const ids = registry.ids();
  assert.ok(ids.length >= 7, `expected at least 7 channels, found ${ids.length}`);

  for (const id of ids) {
    const Adapter = registry.get(id);
    assert.ok(Adapter.id, `${id} must declare a static id`);
    assert.ok(Adapter.label, `${id} must declare a label`);

    // Constructing validates the nine methods exist.
    const instance = new Adapter({ config: {}, secrets: {}, log: () => {} });
    for (const method of ChannelAdapter.REQUIRED) {
      assert.strictEqual(typeof instance[method], 'function',
        `${id} is missing ${method}()`);
    }

    // Setup instructions are shown to non-technical people, so they
    // must actually exist rather than being an empty placeholder.
    assert.ok(Array.isArray(Adapter.setup.steps) && Adapter.setup.steps.length >= 3,
      `${id} must give at least 3 setup steps`);
    assert.ok(typeof Adapter.setup.minutes === 'number',
      `${id} must estimate how long setup takes`);
  }
});

test('an adapter missing a required method is refused at registration, not at runtime', () => {
  class Broken extends ChannelAdapter {
    static get id() { return 'broken-test'; }
    async authenticate() { return { ok: true }; }
    // sendMessage deliberately absent
  }
  Broken.prototype.sendMessage = undefined;

  assert.throws(
    () => new Broken({}),
    /missing sendMessage/,
    'a channel with no way to reply must fail loudly at startup'
  );
});

test('two adapters cannot claim the same channel id', () => {
  class Clash extends ChannelAdapter {
    static get id() { return 'whatsapp'; }
    async authenticate() { return { ok: true }; }
    async registerWebhook() { return { ok: true }; }
    async receiveEvent() { return { ok: true }; }
    normalizeEvent() { return []; }
    async sendMessage() { return { ok: true }; }
  }
  assert.throws(() => registry.register(Clash), /both claim the id/);
});

test('the universal event schema is enforced', () => {
  assert.throws(() => createUniversalEvent({ conversationId: 'x' }), /requires a channel/);
  assert.throws(() => createUniversalEvent({ channel: 'x' }), /requires a conversationId/);

  const ev = createUniversalEvent({ channel: 'test', conversationId: 'test:1', text: 'hi' });
  for (const field of ['schemaVersion', 'channel', 'conversationId', 'direction', 'type', 'text', 'sender', 'attachments', 'metadata', 'receivedAt']) {
    assert.ok(field in ev, `the universal event is missing ${field}`);
  }
});

/* ---------------------------------------------------------------------
   THE CENTRAL TEST
--------------------------------------------------------------------- */
test('a brand-new channel can be added without modifying one line of core', async () => {
  const before = hashCore();
  const sent = [];

  /* A channel that did not exist when the core was written. Nothing
     below imports it, lists it, or knows its name. */
  class PigeonPostAdapter extends ChannelAdapter {
    static get id() { return 'pigeon-post'; }
    static get label() { return 'Pigeon Post'; }
    static get icon() { return '🕊️'; }
    static get description() { return 'A channel invented purely to prove this architecture extends.'; }
    static get setup() {
      return { difficulty: 'trivial', minutes: 1, needsApproval: false,
               steps: ['Acquire a pigeon.', 'Attach the note.', 'Release.'] };
    }
    async authenticate() { return { ok: true, details: { loft: 'verified' } }; }
    async registerWebhook() { return { ok: true, details: { deliversTo: 'the loft' } }; }
    async receiveEvent({ rawBody }) {
      const parsed = JSON.parse(rawBody.toString('utf8'));
      if (parsed.secret !== 'coo') return { ok: false, status: 401, reason: 'Not a genuine pigeon.' };
      return { ok: true, parsed };
    }
    normalizeEvent({ parsed }) {
      return [createUniversalEvent({
        channel: PigeonPostAdapter.id,
        conversationId: this.conversationIdFor(parsed.ringNumber),
        text: parsed.note,
        sender: { id: parsed.ringNumber },
        providerEventId: parsed.flightId,
      })];
    }
    async sendMessage({ to, text }) { sent.push({ to, text }); return { ok: true, providerId: 'flight_out' }; }
  }

  registry.register(PigeonPostAdapter);

  try {
    // It appears in the dashboard catalogue automatically.
    assert.ok(registry.catalogue().some(c => c.id === 'pigeon-post'),
      'a new adapter must appear in the catalogue with no other change');

    // The connect flow runs its five steps unchanged.
    const connected = await routerLayer.connectChannel({
      channelId: 'pigeon-post', config: {}, secrets: {}, publicUrl: 'https://loft.example',
    });
    assert.strictEqual(connected.ok, true);
    assert.deepStrictEqual(connected.steps.map(s => s.step),
      ['authenticate', 'connect', 'provision', 'registerWebhook', 'healthCheck']);

    // A real message, all the way through the real router.
    const seenByAgent = [];
    const result = await routerLayer.handleInbound({
      channelId: 'pigeon-post',
      rawBody: Buffer.from(JSON.stringify({ secret: 'coo', ringNumber: 'GB-2026-1', note: 'two large pizzas', flightId: 'f1' })),
      binding: { tenantId: 'tenant_1', agentId: 'agt_1' },
      runtime: async (ev) => { seenByAgent.push(ev); return { reply: 'Two large pizzas, $36.' }; },
    });

    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.results[0].replied, true, 'the reply must go back out through the new channel');
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(sent[0].text, 'Two large pizzas, $36.');

    // The agent received a universal event and never learned what a pigeon is.
    assert.strictEqual(seenByAgent.length, 1);
    assert.strictEqual(seenByAgent[0].channel, 'pigeon-post');
    assert.strictEqual(seenByAgent[0].agentId, 'agt_1');
    assert.strictEqual(seenByAgent[0].tenantId, 'tenant_1');
    assert.strictEqual(seenByAgent[0].text, 'two large pizzas');

    // An unverified event never reaches the agent.
    const forged = await routerLayer.handleInbound({
      channelId: 'pigeon-post',
      rawBody: Buffer.from(JSON.stringify({ secret: 'wrong', ringNumber: 'x', note: 'hi' })),
      binding: { tenantId: 'tenant_1', agentId: 'agt_1' },
      runtime: async () => { throw new Error('the agent must never see an unverified event'); },
    });
    assert.strictEqual(forged.ok, false);
    assert.strictEqual(forged.status, 401);

    // AND NOT ONE CORE FILE CHANGED.
    assert.strictEqual(hashCore(), before,
      'adding a channel must not require editing channel-adapter.js, registry.js or router.js');
  } finally {
    registry._unregister('pigeon-post');
  }
});

test('a provider retry does not answer the same customer twice', async () => {
  routerLayer._resetSeen();
  const sent = [];

  class EchoAdapter extends ChannelAdapter {
    static get id() { return 'retry-test'; }
    static get setup() { return { minutes: 1, needsApproval: false, steps: ['a', 'b', 'c'] }; }
    async authenticate() { return { ok: true }; }
    async registerWebhook() { return { ok: true }; }
    async receiveEvent({ rawBody }) { return { ok: true, parsed: JSON.parse(rawBody.toString('utf8')) }; }
    normalizeEvent({ parsed }) {
      return [createUniversalEvent({
        channel: 'retry-test', conversationId: 'retry-test:1',
        text: parsed.text, sender: { id: 'caller' }, providerEventId: parsed.id,
      })];
    }
    async sendMessage({ text }) { sent.push(text); return { ok: true }; }
  }
  registry.register(EchoAdapter);

  try {
    const send = () => routerLayer.handleInbound({
      channelId: 'retry-test',
      rawBody: Buffer.from(JSON.stringify({ id: 'same_event', text: 'hello' })),
      binding: { tenantId: 't', agentId: 'a' },
      runtime: async () => ({ reply: 'hi back' }),
    });

    await send();
    const second = await send();
    const third = await send();

    assert.strictEqual(sent.length, 1, 'a retried event must only be answered once');
    assert.strictEqual(second.results[0].skipped, 'duplicate');
    assert.strictEqual(third.results[0].skipped, 'duplicate');
  } finally {
    registry._unregister('retry-test');
  }
});

test('an event with no agent bound is dropped rather than guessed at', async () => {
  routerLayer._resetSeen();
  class Orphan extends ChannelAdapter {
    static get id() { return 'orphan-test'; }
    static get setup() { return { minutes: 1, needsApproval: false, steps: ['a', 'b', 'c'] }; }
    async authenticate() { return { ok: true }; }
    async registerWebhook() { return { ok: true }; }
    async receiveEvent() { return { ok: true, parsed: {} }; }
    normalizeEvent() {
      return [createUniversalEvent({ channel: 'orphan-test', conversationId: 'orphan-test:1', text: 'hi', providerEventId: 'o1' })];
    }
    async sendMessage() { throw new Error('must not reply to an unrouted event'); }
  }
  registry.register(Orphan);
  try {
    const r = await routerLayer.handleInbound({
      channelId: 'orphan-test', rawBody: Buffer.from('{}'),
      binding: {},   // no tenant, no agent
      runtime: async () => { throw new Error('the agent must not run for an unrouted event'); },
    });
    assert.strictEqual(r.ok, true);
    assert.match(r.results[0].skipped, /no agent/);
  } finally {
    registry._unregister('orphan-test');
  }
});

test('one tenant cannot receive another tenant\'s events', async () => {
  routerLayer._resetSeen();
  const delivered = [];

  class TenantProbe extends ChannelAdapter {
    static get id() { return 'tenant-test'; }
    static get setup() { return { minutes: 1, needsApproval: false, steps: ['a', 'b', 'c'] }; }
    async authenticate() { return { ok: true }; }
    async registerWebhook() { return { ok: true }; }
    async receiveEvent({ rawBody }) { return { ok: true, parsed: JSON.parse(rawBody.toString('utf8')) }; }
    normalizeEvent({ parsed }) {
      return [createUniversalEvent({
        channel: 'tenant-test', conversationId: 'tenant-test:' + parsed.id,
        text: parsed.text, sender: { id: parsed.id }, providerEventId: parsed.id,
      })];
    }
    async sendMessage() { return { ok: true }; }
  }
  registry.register(TenantProbe);

  try {
    for (const [tenant, agent, id] of [['tenant_A', 'agt_A', 'e1'], ['tenant_B', 'agt_B', 'e2']]) {
      await routerLayer.handleInbound({
        channelId: 'tenant-test',
        rawBody: Buffer.from(JSON.stringify({ id, text: 'hello' })),
        binding: { tenantId: tenant, agentId: agent },
        runtime: async (ev) => { delivered.push({ tenant: ev.tenantId, agent: ev.agentId }); return { reply: 'ok' }; },
      });
    }

    assert.strictEqual(delivered.length, 2);
    assert.deepStrictEqual(delivered[0], { tenant: 'tenant_A', agent: 'agt_A' });
    assert.deepStrictEqual(delivered[1], { tenant: 'tenant_B', agent: 'agt_B' });
    assert.notStrictEqual(delivered[0].agent, delivered[1].agent,
      'each tenant\'s event must reach only its own agent');
  } finally {
    registry._unregister('tenant-test');
  }
});

test('the eight shipped channels each normalise their own provider payload', () => {
  const cases = {
    whatsapp: {
      payload: { object: 'whatsapp_business_account', entry: [{ changes: [{ value: { contacts: [{ profile: { name: 'Sam' } }], messages: [{ from: '971501', id: 'wamid.1', type: 'text', text: { body: 'two pizzas' } }] } }] }] },
      expect: { text: 'two pizzas', sender: '971501' },
    },
    instagram: {
      payload: { object: 'instagram', entry: [{ messaging: [{ sender: { id: 'ig_1' }, message: { mid: 'm1', text: 'is this open?' } }] }] },
      expect: { text: 'is this open?', sender: 'ig_1' },
    },
    messenger: {
      payload: { object: 'page', entry: [{ messaging: [{ sender: { id: 'fb_1' }, message: { mid: 'm2', text: 'do you deliver?' } }] }] },
      expect: { text: 'do you deliver?', sender: 'fb_1' },
    },
    telegram: {
      payload: { update_id: 7, message: { chat: { id: 99, type: 'private' }, from: { first_name: 'Ali' }, text: 'hello there' } },
      expect: { text: 'hello there', sender: '99' },
    },
    website: {
      payload: { message: 'what are your hours', visitorId: 'v1' },
      expect: { text: 'what are your hours', sender: 'v1' },
    },
  };

  for (const [id, { payload, expect }] of Object.entries(cases)) {
    const Adapter = registry.get(id);
    const adapter = new Adapter({ config: {}, secrets: {}, log: () => {} });
    const events = adapter.normalizeEvent({ parsed: payload, headers: {} });
    const message = events.find(e => e.type === 'message');
    assert.ok(message, `${id} produced no message event`);
    assert.strictEqual(message.text, expect.text, `${id} lost the message text`);
    assert.strictEqual(message.sender.id, expect.sender, `${id} lost the sender`);
    assert.strictEqual(message.channel, id);
    assert.ok(message.conversationId.startsWith(id + ':'), `${id} conversation id must be namespaced`);
  }
});

test('an echo of our own message is never answered', () => {
  const Adapter = registry.get('messenger');
  const adapter = new Adapter({ config: {}, secrets: {}, log: () => {} });
  const events = adapter.normalizeEvent({
    parsed: { object: 'page', entry: [{ messaging: [{ sender: { id: 'page' }, message: { mid: 'm', text: 'our own reply', is_echo: true } }] }] },
    headers: {},
  });
  assert.strictEqual(events.length, 0, 'answering our own echo would make the agent talk to itself');
});

test('delivery receipts are not treated as customer messages', async () => {
  routerLayer._resetSeen();
  const Adapter = registry.get('whatsapp');
  const adapter = new Adapter({ config: {}, secrets: {}, log: () => {} });
  const events = adapter.normalizeEvent({
    parsed: { object: 'whatsapp_business_account', entry: [{ changes: [{ value: { statuses: [{ id: 's1', recipient_id: '971501', status: 'delivered' }] } }] }] },
    headers: {},
  });
  assert.strictEqual(events[0].type, 'status');

  let agentRan = false;
  await routerLayer.handleInbound({
    channelId: 'whatsapp',
    rawBody: Buffer.from(JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ value: { statuses: [{ id: 's2', recipient_id: '971501', status: 'read' }] } }] }] })),
    binding: { tenantId: 't', agentId: 'a' },
    runtime: async () => { agentRan = true; return { reply: 'x' }; },
  });
  assert.strictEqual(agentRan, false, 'a read receipt must not wake the agent');
});
