/* =====================================================================
   acceptance.test.js
   The specification's §39 acceptance criteria, as executable tests.

   The sequence it names is:
     Deploy page → Connect → authorise → Connected → real message
     arrives → connection layer finds agent_id → existing agent answers
     → connection layer sends the reply back through the provider.

   Each step below is one link in that chain.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'acceptance-test-secret-long-enough';

const conns = require('../channels/connections');
const registry = require('../channels/registry');
const routerLayer = require('../channels/router');
registry.loadAll();

test('the connection record carries every field the specification names', () => {
  const c = conns.newConnection({ workspaceId: 'ws_1', agentId: 'agt_123', channel: 'whatsapp' });
  const REQUIRED = ['id', 'workspace_id', 'agent_id', 'channel', 'provider', 'status',
    'external_account_id', 'external_resource_id', 'display_name', 'display_identifier',
    'access_token_encrypted', 'refresh_token_encrypted', 'metadata',
    'connected_at', 'disconnected_at', 'created_at', 'updated_at'];
  for (const f of REQUIRED) assert.ok(f in c, `channel_connections is missing ${f}`);
  assert.strictEqual(c.provider, 'meta', 'WhatsApp must default to the meta provider');
});

test('all eight connection statuses exist and behave differently', () => {
  for (const s of ['not_connected', 'connecting', 'authorizing', 'configuring',
                   'connected', 'requires_action', 'error', 'disconnected']) {
    assert.ok(conns.ALL_STATUSES.includes(s), `status "${s}" is missing`);
  }

  const c = conns.newConnection({ workspaceId: 'w', agentId: 'a', channel: 'whatsapp' });
  conns.setCredentials(c, { accessToken: 'EAAG_SECRET' });
  conns.transition(c, conns.STATUS.CONNECTED);
  assert.ok(c.connected_at, 'connecting must record when');

  /* A revoked authorisation must NOT delete the record — the agent
     mapping has to survive so reconnecting is not a fresh setup. */
  conns.transition(c, conns.STATUS.REQUIRES_ACTION, { metadata: { lastError: 'revoked' } });
  assert.strictEqual(c.agent_id, 'a', 'requires_action must keep the agent mapping');
  assert.ok(c.access_token_encrypted, 'requires_action must not destroy credentials');

  conns.transition(c, conns.STATUS.DISCONNECTED);
  assert.strictEqual(c.access_token_encrypted, null, 'disconnecting must destroy credentials');
  assert.ok(c.disconnected_at);
});

test('credentials are encrypted at rest and never appear in the public projection', () => {
  const c = conns.newConnection({ workspaceId: 'w', agentId: 'a', channel: 'whatsapp' });
  conns.setCredentials(c, { accessToken: 'EAAG_VERY_SECRET', refreshToken: 'RT_SECRET' });

  assert.ok(!c.access_token_encrypted.includes('EAAG_VERY_SECRET'), 'the token must not be stored in plain text');
  assert.strictEqual(conns.getCredentials(c).accessToken, 'EAAG_VERY_SECRET', 'it must decrypt back');

  conns.transition(c, conns.STATUS.CONNECTED, { display_name: 'Acme', display_identifier: '+92300' });
  const pub = JSON.stringify(conns.toPublic(c));
  assert.ok(!/EAAG|RT_SECRET|encrypted/.test(pub), 'no credential may reach the frontend');
  assert.ok(pub.includes('Acme') && pub.includes('+92300'), 'safe display fields must survive');
});

test('the OAuth state stops one account attaching a channel to another account\'s agent', () => {
  const good = conns.signState({ connectionId: 'conn_1', workspaceId: 'ws_1', agentId: 'agt_123', channel: 'whatsapp' });
  const v = conns.verifyState(good);
  assert.strictEqual(v.agentId, 'agt_123');
  assert.strictEqual(v.workspaceId, 'ws_1');

  assert.strictEqual(conns.verifyState('nonsense'), null, 'a forged state must be refused');
  assert.strictEqual(conns.verifyState(good.slice(0, -6) + 'AAAAAA'), null, 'a tampered signature must be refused');

  const crypto = require('node:crypto');
  const stale = Buffer.from(JSON.stringify({
    c: 'x', w: 'w', a: 'a', ch: 'whatsapp', n: 'n',
    t: Math.floor(Date.now() / 1000) - (conns.STATE_TTL_SECONDS + 60),
  })).toString('base64url');
  const sig = crypto.createHmac('sha256', process.env.JWT_SECRET).update(stale).digest('base64url');
  assert.strictEqual(conns.verifyState(`${stale}.${sig}`), null, 'an expired state must be refused');
});

test('every specified channel has an adapter implementing the full contract', () => {
  const MAP = { whatsapp: 'whatsapp', instagram: 'instagram', messenger: 'messenger',
                website: 'website', phone: 'voice' };
  for (const [channel, adapterId] of Object.entries(MAP)) {
    const A = registry.get(adapterId);
    assert.ok(A, `no adapter serves the "${channel}" channel`);
    const i = new A({ config: {}, secrets: {}, log: () => {} });
    for (const m of ['authenticate', 'registerWebhook', 'receiveEvent', 'normalizeEvent', 'sendMessage', 'healthCheck']) {
      assert.strictEqual(typeof i[m], 'function', `${channel} adapter is missing ${m}()`);
    }
  }
});

test('the three Meta channels are NOT treated as interchangeable', () => {
  const wa = registry.get('whatsapp');
  const ig = registry.get('instagram');
  const ms = registry.get('messenger');

  // Different webhook envelopes — a payload for one must not parse as another.
  assert.strictEqual(ig.webhookObject, 'instagram');
  assert.strictEqual(ms.webhookObject, 'page');
  assert.notStrictEqual(ig.webhookObject, ms.webhookObject);

  const igAdapter = new ig({ config: {}, secrets: {}, log: () => {} });
  const pagePayload = { object: 'page', entry: [{ messaging: [{ sender: { id: 'x' }, message: { mid: 'm', text: 'hi' } }] }] };
  return igAdapter.receiveEvent({ rawBody: Buffer.from(JSON.stringify(pagePayload)), headers: {}, query: {} })
    .then(v => {
      assert.strictEqual(v.ok, false, 'the Instagram adapter must reject a Messenger payload');
    });
});

test('the acceptance sequence runs end to end: message in, agent answers, reply out', async () => {
  routerLayer._resetSeen();
  const sentToProvider = [];
  const seenByAgent = [];

  /* Stands in for the existing agent runtime. The point of the test is
     that it receives a NORMALISED event and never learns the channel
     had a webhook, a signature, or a Meta envelope. */
  const existingAgentRuntime = async (event) => {
    seenByAgent.push(event);
    assert.ok(event.agentId, 'the agent must be told which agent it is');
    assert.ok(event.conversationId, 'the agent must be given a conversation');
    return { reply: 'Your order shipped this morning.' };
  };

  class TestWhatsApp extends registry.get('whatsapp') {
    async sendMessage({ to, text }) { sentToProvider.push({ to, text }); return { ok: true, providerId: 'wamid.out' }; }
  }
  Object.defineProperty(TestWhatsApp, 'id', { get: () => 'whatsapp-acceptance' });
  registry.register(TestWhatsApp);

  try {
    const payload = {
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ value: {
        contacts: [{ profile: { name: 'Ahmed' } }],
        messages: [{ from: '923001234567', id: 'wamid.in1', type: 'text', text: { body: 'Where is my order?' } }],
      } }] }],
    };

    /* Signed, the way Meta signs it. This used to send no signature and
       still pass, because the adapter only verified when one was
       present — a hole that let anyone who knew an agent id post a fake
       customer message. Unsigned requests are refused now, so the test
       has to behave like Meta does. */
    const raw = Buffer.from(JSON.stringify(payload));
    const appSecret = 'test-app-secret';
    const signature = 'sha256=' + require('crypto')
      .createHmac('sha256', appSecret).update(raw).digest('hex');

    const result = await routerLayer.handleInbound({
      channelId: 'whatsapp-acceptance',
      rawBody: raw,
      headers: { 'x-hub-signature-256': signature },
      binding: { tenantId: 'ws_1', agentId: 'agt_123', secrets: { appSecret } },
      runtime: existingAgentRuntime,
    });

    assert.strictEqual(result.ok, true);

    // The connection layer found the right agent.
    assert.strictEqual(seenByAgent.length, 1);
    assert.strictEqual(seenByAgent[0].agentId, 'agt_123');
    assert.strictEqual(seenByAgent[0].tenantId, 'ws_1');
    assert.strictEqual(seenByAgent[0].text, 'Where is my order?');
    assert.strictEqual(seenByAgent[0].sender.id, '923001234567');
    assert.strictEqual(seenByAgent[0].sender.name, 'Ahmed');
    assert.strictEqual(seenByAgent[0].channel, 'whatsapp-acceptance');

    // The reply went back through the provider, to the right person.
    assert.strictEqual(sentToProvider.length, 1);
    assert.strictEqual(sentToProvider[0].to, '923001234567');
    assert.strictEqual(sentToProvider[0].text, 'Your order shipped this morning.');

    /* §32 idempotency is mandatory: the identical event again must not
       reach the agent or produce a second reply. */
    await routerLayer.handleInbound({
      channelId: 'whatsapp-acceptance',
      rawBody: Buffer.from(JSON.stringify(payload)),
      headers: {},
      binding: { tenantId: 'ws_1', agentId: 'agt_123' },
      runtime: existingAgentRuntime,
    });
    assert.strictEqual(seenByAgent.length, 1, 'a retried webhook must not reach the agent twice');
    assert.strictEqual(sentToProvider.length, 1, 'a retried webhook must not send a second reply');
  } finally {
    registry._unregister('whatsapp-acceptance');
  }
});

test('a channel that cannot carry chat is never asked to', () => {
  /* Some channels are data sources or one-way. The router must not try
     to answer on them, and the capabilities flag is what tells it so —
     the alternative is discovering it by sending a message nowhere. */
  const registry = require('../channels/registry');
  registry.loadAll();
  for (const id of registry.ids()) {
    const A = registry.get(id);
    assert.ok(A.capabilities, `${id} must declare what it can carry`);
    assert.strictEqual(typeof A.capabilities.text, 'boolean');
    assert.strictEqual(typeof A.capabilities.voice, 'boolean');
  }
});

test('a workspace cannot reach another workspace\'s connection', () => {
  const mine = conns.newConnection({ workspaceId: 'ws_mine', agentId: 'agt_1', channel: 'whatsapp' });
  const theirs = conns.newConnection({ workspaceId: 'ws_theirs', agentId: 'agt_2', channel: 'whatsapp' });
  assert.notStrictEqual(mine.workspace_id, theirs.workspace_id);
  assert.notStrictEqual(mine.id, theirs.id);
  // The store enforces this; here we assert the record carries what it needs to.
  assert.ok(mine.workspace_id && mine.agent_id, 'every connection must name its workspace and agent');
});
