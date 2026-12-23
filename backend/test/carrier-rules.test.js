/* =====================================================================
   carrier-rules.test.js
   The point of these is to stop anyone reintroducing a universal *72.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const carriers = require('../voice/carrier-rules');

const AI = '+14155557890';

test('each carrier family gets its own code — there is no universal one', () => {
  const code = (carrier, lineType) => {
    const rule = carriers.findRule({ carrier, lineType });
    const ins = carriers.buildInstructions(rule, AI);
    return ins && ins.dialCode;
  };

  /* Verizon kept the North American star codes. */
  assert.strictEqual(code('Verizon', 'mobile'), '*724155557890');

  /* AT&T wireless is GSM — *72 does NOT work there, and telling a
     customer to dial it fails silently. */
  assert.strictEqual(code('AT&T', 'mobile'), '*21*4155557890#');

  /* T-Mobile uses the double-star variant. */
  assert.strictEqual(code('T-Mobile', 'mobile'), '**21*4155557890#');

  // The three biggest US carriers, three different codes.
  const three = new Set([code('Verizon', 'mobile'), code('AT&T', 'mobile'), code('T-Mobile', 'mobile')]);
  assert.strictEqual(three.size, 3, 'the three major carriers must not share one code');
});

test('the same brand can need different codes for different products', () => {
  /* This is the trap. "AT&T" alone is not enough information: their
     wireless product is GSM and their landline product is NANP. */
  const wireless = carriers.findRule({ carrier: 'AT&T', lineType: 'mobile' });
  const landline = carriers.findRule({ carrier: 'AT&T', lineType: 'landline' });

  assert.strictEqual(wireless.activationTemplate, '*21*{NUMBER10}#');
  assert.strictEqual(landline.activationTemplate, '*72{NUMBER10}');
  assert.notStrictEqual(wireless.activationTemplate, landline.activationTemplate);
});

test('an ambiguous carrier is refused, never guessed', () => {
  /* AT&T with an unknown line type could be either product. Returning
     one of them would be wrong about half the time, and wrong here
     means the customer's calls silently never arrive. */
  assert.strictEqual(carriers.findRule({ carrier: 'AT&T', lineType: 'unknown' }), null);

  // An unknown carrier gets nothing at all.
  assert.strictEqual(carriers.findRule({ carrier: 'Some Regional Telco', lineType: 'mobile' }), null);
  assert.strictEqual(carriers.findRule({ carrier: null, lineType: 'mobile' }), null);

  // And no rule means no instruction — not a default one.
  assert.strictEqual(carriers.buildInstructions(null, AI), null);
});

test('VoIP systems get portal steps, not a dial code', () => {
  /* Telling a RingCentral customer to dial a star code on their desk
     phone does nothing — forwarding lives in the admin dashboard. */
  const rule = carriers.findRule({ carrier: 'RingCentral', lineType: 'voip' });
  const ins = carriers.buildInstructions(rule, AI);

  assert.strictEqual(ins.method, carriers.METHOD.WEB_PORTAL);
  assert.ok(!ins.dialCode, 'a VoIP system must not be given a dial code');
  assert.ok(ins.steps.length >= 3);
  assert.match(ins.steps.join(' '), /\(415\) 555-7890/, 'the AI number must appear in the steps');
});

test('every rule carries its source and a date', () => {
  /* A rule without provenance is a rumour, and carriers change their
     products. The admin screen flags anything stale. */
  for (const rule of carriers.RULES) {
    assert.ok(rule.lastVerifiedAt, `${rule.id} has no verification date`);
    assert.ok(rule.confidence, `${rule.id} has no confidence level`);
    if (rule.sourceType !== 'generic') {
      assert.ok(rule.sourceUrl, `${rule.id} has no source`);
    }
  }
});

test('nothing claims VERIFIED without a real call behind it', () => {
  /* VERIFIED means we have placed an actual call through that carrier.
     Documentation alone is DOCUMENTED. Marking a rule VERIFIED because
     a support page said so would be exactly the false confidence this
     system exists to avoid. */
  const claimed = carriers.RULES.filter(r => r.confidence === carriers.CONFIDENCE.VERIFIED);
  assert.strictEqual(claimed.length, 0,
    'mark a rule VERIFIED only after a real test call through that carrier');
});

test('the picker offers a real choice when we cannot detect', () => {
  const options = carriers.pickerOptions();
  assert.ok(options.length >= 10, 'the list must cover the major providers');
  const labels = options.map(o => o.label).join(' ');
  for (const must of ['Verizon', 'AT&T', 'T-Mobile', 'Xfinity', 'RingCentral']) {
    assert.match(labels, new RegExp(must.replace('&', '&')), `${must} must be offered`);
  }
});

test('a stale rule is flagged rather than trusted', () => {
  const old = { lastVerifiedAt: '2020-01-01' };
  const fresh = { lastVerifiedAt: new Date().toISOString().slice(0, 10) };
  assert.strictEqual(carriers.isStale(old), true);
  assert.strictEqual(carriers.isStale(fresh), false);
  assert.strictEqual(carriers.isStale({}), true, 'no date at all is stale by definition');
});

/* =====================================================================
   The parts of the acceptance suite (spec §24) that can run without a
   live carrier account. Test 15 — a real external PSTN call — cannot,
   and is documented in docs/US-TELEPHONY-RESEARCH.md rather than faked.
===================================================================== */
const voice = require('../voice/connection');

test('§24.2 an invalid number is rejected before anything is provisioned', () => {
  assert.strictEqual(voice.countryOf('123'), null);
  assert.throws(() => voice.newConnection({ businessId: 'b', phoneNumber: '', method: 'forwarding' }));
});

test('§24.3 an unknown provider produces no instruction at all', () => {
  const rule = carriers.findRule({ carrier: 'Tiny Regional Telco', lineType: 'mobile' });
  assert.strictEqual(rule, null);
  assert.strictEqual(carriers.buildInstructions(rule, AI), null,
    'no rule must mean no instruction — never a default one');
});

test('§24.11/12 two businesses can never share a connection', () => {
  const ahmed = voice.newConnection({
    businessId: 'ahmed', agentId: 'agt_a', phoneNumber: '+14155550001', method: 'forwarding',
  });
  const pizza = voice.newConnection({
    businessId: 'pizza', agentId: 'agt_p', phoneNumber: '+14155550002', method: 'forwarding',
  });
  assert.notStrictEqual(ahmed.id, pizza.id);
  assert.notStrictEqual(ahmed.business_id, pizza.business_id);
  assert.notStrictEqual(ahmed.phone_number, pizza.phone_number);

  const call = voice.newCallRecord({
    businessId: ahmed.business_id, agentId: ahmed.agent_id,
    connectionId: ahmed.id, calledNumber: ahmed.phone_number, providerCallId: 'CA_a',
  });
  assert.strictEqual(call.business_id, 'ahmed');
  assert.notStrictEqual(call.business_id, pizza.business_id);
});

test('§13 recording stays off unless deliberately switched on', () => {
  const c = voice.newConnection({
    businessId: 'b', agentId: 'a', phoneNumber: '+14155550001', method: 'forwarding',
  });
  assert.strictEqual(c.settings.recordingEnabled, false);
  assert.strictEqual(c.settings.transcriptionEnabled, false);
});

test('the AI number appears correctly in a portal instruction', () => {
  /* A VoIP customer types the number into a web form, so it has to be
     readable — not E.164 with a plus. */
  const rule = carriers.findRule({ carrier: 'Google Voice', lineType: 'voip' });
  const ins = carriers.buildInstructions(rule, '+14155557890');
  assert.match(ins.steps.join(' '), /\(415\) 555-7890/);
  assert.ok(!ins.dialCode);
});
