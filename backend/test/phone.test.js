/* =====================================================================
   phone.test.js — the voice channel
   §27 asks specifically that Ahmed's call reaches Ahmed's data and
   never Pizza House's. That is the last test here, and the one that
   matters most.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');

const voice = require('../voice/connection');
const tools = require('../voice/tools');
const { sessionUpdateGA, sessionUpdateBeta } = require('../voice/realtime-bridge');

test('a phone number is recognised and normalised per country', () => {
  assert.strictEqual(voice.countryOf('0300-1234567'), 'PK');
  assert.strictEqual(voice.countryOf('+14155550111'), 'US');
  assert.strictEqual(voice.countryOf('+971501234567'), 'AE');
  assert.strictEqual(voice.countryOf('+447700900000'), 'GB');

  // A local Pakistani number becomes E.164, which every provider wants.
  assert.strictEqual(voice.normalise('0300-1234567'), '+923001234567');
  assert.strictEqual(voice.normalise('+14155550111'), '+14155550111');
});

test('Pakistan is not claimed to have purchasable numbers until verified', () => {
  /* The specification says not to claim provider support without
     verifying it. This asserts we have not quietly flipped it on. */
  assert.strictEqual(voice.COUNTRIES.PK.numbersPurchasable, false,
    'do not claim Pakistani numbers are purchasable until it is checked against a live account');

  const options = voice.availableMethods('0300-1234567');
  const methods = options.methods.map(m => m.method);
  assert.ok(!methods.includes(voice.METHODS.PROVISIONED),
    'Pakistan must not be offered a number we may not be able to sell');
  assert.ok(methods.includes(voice.METHODS.FORWARDING),
    'forwarding works everywhere and must always be offered');

  const forwarding = options.methods.find(m => m.method === voice.METHODS.FORWARDING);
  assert.match(forwarding.note || '', /charge/i,
    'the forwarding cost must be stated where the customer chooses, not hidden');
});

test('a US business is offered a number as well as forwarding', () => {
  const methods = voice.availableMethods('+14155550111').methods.map(m => m.method);
  assert.ok(methods.includes(voice.METHODS.PROVISIONED));
  assert.ok(methods.includes(voice.METHODS.FORWARDING));
});

test('setup instructions tell the customer exactly what to dial', () => {
  const conn = voice.newConnection({
    businessId: 'b1', agentId: 'a1', phoneNumber: '0300-1234567', method: voice.METHODS.FORWARDING,
  });
  conn.forward_to = '+14155550111';
  const ins = voice.setupInstructions(conn);

  assert.match(ins.steps[0], /\*\*21\*\+14155550111#/, 'the actual code to dial must appear');
  assert.strictEqual(ins.turnOffCode, '##21#', 'they must be told how to undo it');
  assert.ok(ins.costWarning, 'the cost warning must travel with the instructions');
});

test('tools are scoped to the agent role', () => {
  const named = (role) => tools.buildToolsFor({ role }).map(t => t.name);

  /* A receptionist creating orders, or an order agent booking dental
     appointments, is the wrong action at the wrong moment. */
  assert.ok(!named('receptionist').includes('create_order'),
    'a receptionist must not be able to create orders');
  assert.ok(named('orders').includes('create_order'));
  assert.ok(!named('orders').includes('create_appointment'),
    'an order agent must not book appointments');
  assert.ok(named('appointments').includes('create_appointment'));
  assert.ok(named('complaints').includes('create_complaint'));

  // Every agent can look things up, whatever its job.
  for (const role of ['orders', 'receptionist', 'leads', 'complaints', 'custom']) {
    assert.ok(named(role).includes('get_business_info'), `${role} must be able to look things up`);
  }

  /* =====================================================================
     TRANSFERRING IS NO LONGER A THING EVERY ROLE CAN DO
     ---------------------------------------------------------------------
     This test used to require the opposite: that every role could
     "fetch a person". That requirement is what produced the fault the
     owner reported — "remove unnecessary call-transfer behaviour; the AI
     should handle its responsibilities and close the job without
     announcing that it will transfer the call to someone else."

     Handing the tool to every role meant the model could always see it,
     and a model that can see a tool reaches for it the moment a question
     gets hard — announcing it first, because its description said to. On
     most of these businesses there is nobody on the other end of a
     transfer, so the caller was promised a person who was never going to
     pick up.

     The tool now depends on the CONNECTION, not the role: a business
     that switched transferring on and gave a number can transfer, and
     nobody else can. The full set of cases is in
     test/agent-efficiency.test.js; this checks the two that matter to
     role scoping.
  ===================================================================== */
  for (const role of ['orders', 'receptionist', 'leads', 'complaints', 'custom']) {
    assert.ok(!named(role).includes('transfer_to_human'),
      `${role} was given a transfer tool with no connection configured — that is what made the `
      + 'AI announce transfers to a person who does not exist');
  }

  const configured = tools
    .buildToolsFor({ role: 'orders' }, { settings: { transferEnabled: true, transferNumber: '+14155550000' } })
    .map(t => t.name);
  assert.ok(configured.includes('transfer_to_human'),
    'a business that set transferring up properly must still be able to transfer');
});

test('call instructions forbid inventing business facts', () => {
  const i = tools.buildInstructions({ name: 'Sarah', company: 'Ahmed Burger Shop', role: 'orders' },
    { settings: { transferEnabled: true } });

  assert.match(i, /NEVER INVENT/, 'the model must be told not to make up prices');
  assert.match(i, /get_business_info/, 'and told what to use instead');
  assert.match(i, /No lists/, 'phone calls have no visible formatting');

  const noTransfer = tools.buildInstructions({ name: 'S', role: 'orders' }, { settings: { transferEnabled: false } });
  assert.match(noTransfer, /cannot transfer/,
    'if transfer is not set up the model must know, or it promises something impossible');
});

test('the realtime session is sent in the current GA shape', () => {
  const ga = sessionUpdateGA({ instructions: 'x', voice: 'alloy', tools: [] });

  /* The GA API rejects the flat string form every older tutorial uses,
     and returns "expected an object, but got a string instead". */
  assert.strictEqual(typeof ga.session.audio.input.format, 'object');
  assert.ok(ga.session.audio.input.format.type);
  assert.ok(ga.session.audio.output.voice);

  // The beta fallback is still the old flat shape, on purpose.
  const beta = sessionUpdateBeta({ instructions: 'x', voice: 'alloy', tools: [] });
  assert.strictEqual(typeof beta.session.input_audio_format, 'string');
});

test('a call record carries every field the specification lists', () => {
  const c = voice.newCallRecord({
    businessId: 'b1', agentId: 'a1', connectionId: 'pcon_1',
    callerNumber: '+923009999999', calledNumber: '+14155550111', providerCallId: 'CA1',
  });

  for (const f of ['call_id', 'business_id', 'agent_id', 'phone_connection_id',
    'caller_number', 'called_number', 'provider_call_id', 'start_time', 'end_time',
    'duration_seconds', 'status', 'transfer_status', 'summary',
    'order_id', 'lead_id', 'appointment_id', 'complaint_id',
    'provider_cost_micros', 'customer_charge_micros', 'error_code']) {
    assert.ok(f in c, `a call record is missing ${f}`);
  }
  assert.strictEqual(c.status, voice.CALL_STATUS.RINGING);
});

test('a call belongs to exactly one business, decided by the number dialled', () => {
  /* §21 and §27: Ahmed's call must never reach Pizza House's data.

     The binding is the called number, which only the carrier can set —
     never a field in the request body, which anyone could send. */
  const ahmed = voice.newConnection({
    businessId: 'ahmed', agentId: 'agt_ahmed', phoneNumber: '+923001111111', method: 'forwarding',
  });
  const pizza = voice.newConnection({
    businessId: 'pizza', agentId: 'agt_pizza', phoneNumber: '+923002222222', method: 'forwarding',
  });

  assert.notStrictEqual(ahmed.business_id, pizza.business_id);
  assert.notStrictEqual(ahmed.phone_number, pizza.phone_number);
  assert.notStrictEqual(ahmed.id, pizza.id);

  const ahmedCall = voice.newCallRecord({
    businessId: ahmed.business_id, agentId: ahmed.agent_id, connectionId: ahmed.id,
    calledNumber: ahmed.phone_number, providerCallId: 'CA_a',
  });
  assert.strictEqual(ahmedCall.business_id, 'ahmed');
  assert.strictEqual(ahmedCall.agent_id, 'agt_ahmed');
  assert.notStrictEqual(ahmedCall.business_id, pizza.business_id);
});

test('recording and transcription are off unless deliberately switched on', () => {
  const c = voice.newConnection({
    businessId: 'b', agentId: 'a', phoneNumber: '+14155550111', method: 'provisioned',
  });
  /* §13: recording is not legal everywhere, so it is never a default. */
  assert.strictEqual(c.settings.recordingEnabled, false);
  assert.strictEqual(c.settings.transcriptionEnabled, false);
  assert.strictEqual(c.settings.transferEnabled, false);
});

test('a US number is recognised however a person types it', () => {
  /* A US business writing "(764) 884-7383" — the most natural format —
     was falling through to no country and being normalised to
     +7648847383, which is not a real number anywhere. The connection
     would then fail with nothing to explain why. */
  for (const typed of [
    '+17648847383', '17648847383', '7648847383', '(764) 884-7383',
    '764-884-7383', '764.884.7383', '+1 764 884 7383', '1-764-884-7383',
  ]) {
    assert.strictEqual(voice.countryOf(typed), 'US', `${typed} should be US`);
    assert.strictEqual(voice.normalise(typed), '+17648847383', `${typed} normalised wrongly`);
  }
});

test('local formats work for every supported country', () => {
  const cases = [
    ['0300-1234567', 'PK', '+923001234567'],
    ['0501234567', 'AE', '+971501234567'],
    ['07700900123', 'GB', '+447700900123'],
  ];
  for (const [typed, country, e164] of cases) {
    assert.strictEqual(voice.countryOf(typed), country, `${typed} country`);
    assert.strictEqual(voice.normalise(typed), e164, `${typed} normalised`);
  }
});

test('US forwarding uses *72, not the GSM code', () => {
  /* US carriers use *72 / *73. The GSM **21*# codes used in Pakistan,
     the UAE and the UK do not work on most US networks, so telling a US
     customer to dial them is an instruction that fails silently. */
  const conn = voice.newConnection({
    businessId: 'b', agentId: 'a', phoneNumber: '(764) 884-7383', method: 'forwarding',
  });
  conn.forward_to = '+14155550100';
  const ins = voice.setupInstructions(conn);

  assert.match(ins.steps[0], /\*72/, 'US forwarding must use *72');
  assert.strictEqual(ins.turnOffCode, '*73', 'and *73 to switch it off');
  assert.ok(!ins.steps[0].includes('**21*'), 'the GSM code must not appear for a US number');

  // And the GSM countries keep theirs.
  const pk = voice.newConnection({ businessId: 'b', agentId: 'a', phoneNumber: '03001234567', method: 'forwarding' });
  pk.forward_to = '+14155550100';
  assert.match(voice.setupInstructions(pk).steps[0], /\*\*21\*/);
  assert.strictEqual(voice.setupInstructions(pk).turnOffCode, '##21#');
});
