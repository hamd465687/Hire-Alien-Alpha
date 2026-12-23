/* Plan limits, checked the way a customer meets them.

   Text replies used to be advertised as unlimited. They are metered now,
   and the two ways this goes wrong are both expensive:

     - not enforcing it: we pay for every reply past the allowance
     - enforcing it after the model call: we pay AND the customer gets
       nothing, which is the worst of both

   So the allowance is checked before the model is called, and counted
   after the reply exists. */
const test = require('node:test');
const assert = require('node:assert');
const plans = require('../plans');

test('the four plans are priced and portioned exactly as sold', () => {
  const expected = {
    basic:    { price: 8900,  minutes: 3500,  texts: 5000,  ai: false },
    standard: { price: 16000, minutes: 3500,  texts: 6000,  ai: true },
    pro:      { price: 29900, minutes: 7500,  texts: 11000, ai: true },
    max:      { price: 49900, minutes: 11000, texts: 16000, ai: true },
  };
  for (const [id, want] of Object.entries(expected)) {
    const p = plans.getPlan(id);
    assert.ok(p, `${id} is missing`);
    assert.strictEqual(p.priceCents, want.price, `${id} price`);
    assert.strictEqual(p.minutes, want.minutes, `${id} minutes`);
    assert.strictEqual(p.textReplies, want.texts, `${id} text replies`);
    assert.strictEqual(p.aiIncluded, want.ai, `${id} AI included`);
    assert.strictEqual(p.phone, true, `${id} must include a phone number`);
  }
  assert.strictEqual(plans.PLANS.length, 4, 'exactly four plans');
});

test('every plan tells the customer its voice and text allowance', () => {
  for (const p of plans.PLANS) {
    const shown = plans.publicView(p).features.join(' ');
    assert.match(shown, new RegExp(p.minutes.toLocaleString() + ' voice minutes'), `${p.id} voice`);
    assert.match(shown, new RegExp(p.textReplies.toLocaleString() + ' text replies'), `${p.id} texts`);
  }
});

test('nothing on a plan is advertised as unlimited any more', () => {
  for (const p of plans.PLANS) {
    const shown = JSON.stringify(plans.publicView(p));
    assert.ok(!/unlimited/i.test(shown), `${p.id} still says unlimited`);
  }
});

test('our AI budget is never visible to a customer', () => {
  for (const p of plans.PLANS) {
    const shown = JSON.stringify(plans.publicView(p));
    /* The key is what matters. Checking for the bare number produced
       false alarms, because a budget like 45 can appear inside an
       unrelated figure. */
    assert.ok(!/aiCredit/i.test(shown), `${p.id} leaks the internal budget`);
  }
});

test('Basic is the only plan on the customer\'s own key, and it is OpenAI only', () => {
  assert.strictEqual(plans.getPlan('basic').aiIncluded, false);
  for (const id of ['standard', 'pro', 'max']) {
    assert.strictEqual(plans.getPlan(id).aiIncluded, true, id);
  }
  const app = require('fs').readFileSync(
    require('path').join(__dirname, '..', '..', 'desktop-app', 'renderer', 'index.html'), 'utf8');
  assert.ok(!/data-provider="anthropic"/.test(app), 'Claude must not be offered: Basic is OpenAI only');
  assert.ok(/data-provider="openai-compatible"/.test(app), 'OpenAI must still be offered');
});

test('the same models are used everywhere', () => {
  const p = require('path');
  const managed = require('fs').readFileSync(p.join(__dirname, '..', 'routes', 'managed-ai.js'), 'utf8');
  const voice = require('fs').readFileSync(p.join(__dirname, '..', 'voice', 'realtime-bridge.js'), 'utf8');
  const runtime = require('fs').readFileSync(
    p.join(__dirname, '..', '..', 'desktop-app', 'runtime-core', 'server-core.js'), 'utf8');

  /* =====================================================================
     ASKED OF THE CODE, NOT READ OUT OF IT
     ---------------------------------------------------------------------
     This used to assert the literal text
     `brain: process.env.MANAGED_AI_MODEL || 'gpt-5-mini'` in
     routes/managed-ai.js. Two things were wrong with that.

     First, it pinned the test to one spelling of one line, so it failed
     the moment the model moved — reporting a fault for a deliberate
     upgrade, which is noise where a test's whole value is its silence.

     Second, and worse, it was checking the wrong file. The answer to
     "which model does this platform use?" had been written out
     separately in SIX places and they did not agree: conversations ran
     on one model while every price, quote and admin check was
     calculated for another. This test read one of the six and was
     satisfied. It could never have caught that, because each line was
     correct where it stood.

     The name now lives in ai/models.js alone, and this asks that module
     — and then checks that nothing else has started keeping its own
     copy again, which is the fault worth guarding.
  ===================================================================== */
  const aiModels = require('../ai/models');
  const pricing = require('../ai/pricing');

  const brain = aiModels.brainModel();
  assert.ok(brain, 'no thinking model is configured at all');

  /* Every candidate must be PRICED, or its usage is recorded as free:
     the lookup returns nothing, the caller skips recording the cost,
     and the platform pays OpenAI while businesses are charged nothing.
     Silent, and in the most expensive possible direction. */
  for (const m of aiModels.brainCandidates()) {
    const row = pricing.SEED_PRICING.find(r => r.provider === 'openai' && r.model === m);
    assert.ok(row, `"${m}" can be used as the thinking model but has no price, so every `
      + 'conversation on it would be billed to the business as free');
    assert.ok(row.inputPer1k > 0 && row.outputPer1k > 0, `"${m}" is priced at zero`);
  }

  /* And the five files that used to carry their own default must now
     ask. A literal fallback here is the fault returning. */
  for (const f of ['routes/managed-ai.js', 'routes/admin.js', 'routes/billing.js', 'db.js']) {
    const src = require('fs').readFileSync(p.join(__dirname, '..', f), 'utf8');
    assert.ok(!/MANAGED_AI_MODEL\s*\|\|\s*'[^']+'/.test(src),
      `${f} has gone back to naming its own default model. With MANAGED_AI_MODEL unset — the `
      + 'normal case — it will disagree with the model actually in use, and every price, quote '
      + 'or report it produces will be right about a model the platform is not using.');
  }
  /* THE FULL TRANSCRIBER, NOT THE MINI ONE, AND DELIBERATELY SO.

     A phone line is the hardest audio there is — 8 kHz, compressed,
     often a speakerphone in a noisy room — and the mini transcriber is
     the one that mis-hears names, addresses and digits. On a callback
     number or an order that is the difference between a record the
     business can act on and one it cannot, and the transcript IS the
     product for an owner reading their CRM. It costs more per minute of
     audio; that is the trade, made on purpose. */
  /* Checked by PROPERTY rather than by name. Pinning 'gpt-4o-transcribe'
     here would have held the product on a model OpenAI has since marked
     deprecated, and would report a fault for an upgrade. What matters is
     that the cheap transcriber is never used: the mini one mis-hears
     names and digits on phone audio, and the transcript is what the
     owner reads in their CRM. */
  const stt = aiModels.sttModel();
  assert.ok(stt, 'no transcriber is configured');
  assert.ok(!/mini/.test(stt), `speech-to-text is "${stt}", a mini model`);
  assert.ok(!/whisper/.test(stt), `speech-to-text is "${stt}", which is deprecated`);
  /* And the fallback, for an account that cannot use the current one,
     must not be a mini model either — a quiet downgrade to a worse
     transcriber is how a quality regression survives a release. */
  const fallback = aiModels.sttFallbackModel();
  assert.ok(fallback && !/mini/.test(fallback),
    `the transcriber fallback is "${fallback}", which would quietly make every transcript worse`);
  assert.ok(!/gpt-4o-mini-transcribe/.test(voice),
    'the voice bridge must not fall back to the mini transcriber either — the two must agree');
  assert.strictEqual(aiModels.ttsModel(), 'gpt-4o-mini-tts', 'text-to-speech must be GPT-4o-mini');
  assert.ok(!/'gpt-4o-mini'/.test(managed), 'no stray hardcoded model');
  assert.ok(!/whisper-1/.test(voice), 'the old whisper model must be gone');
  assert.ok(!/claude-sonnet/.test(runtime), 'the own-key runtime must default to OpenAI');
});

test('the text allowance is checked BEFORE the model is called', () => {
  const src = require('fs').readFileSync(
    require('path').join(__dirname, '..', 'routes', 'managed-ai.js'), 'utf8');
  const guard = src.indexOf('plan_text_limit');
  const call = src.indexOf('await callOpenAI');
  assert.ok(guard > -1, 'the text limit is not enforced at all');
  if (call > -1) {
    assert.ok(guard < call, 'the limit must be checked before we spend money on a model call');
  }
  assert.ok(/recordTextReply\(businessId, agent\.id, 1\)/.test(src), 'each reply must be counted');
});

/* Twilio refuses anything but wss in production, and refuses wss against
   a plain-http server. The scheme has to follow the address. */
test('the media stream URL uses the right scheme for the address', () => {
  const src = require('fs').readFileSync(
    require('path').join(__dirname, '..', 'routes', 'phone.js'), 'utf8');
  assert.match(src, /const scheme = \/\^http:/, 'the scheme must be derived, not hardcoded');
  assert.ok(!/return `wss:\/\/\$\{base\}/.test(src), 'wss must not be hardcoded');
});

/* THE POP-UP THAT WAS ALWAYS BLOCKED.

   A browser only permits a pop-up during the synchronous handling of a
   real click. The connect flow opened one AFTER awaiting a network
   request, so Chrome blocked it even when the customer had allowed
   pop-ups for the site — and the page told them to allow pop-ups, which
   could never help. */
test('the authorisation window is opened during the click, not after the request', () => {
  const src = require('fs').readFileSync(
    require('path').join(__dirname, '..', '..', 'website', 'deploy-agent.html'), 'utf8');

  const openedEarly = src.indexOf("authWindow = window.open('', 'authorise'");
  /* The POST, not the GET the page makes on load — there are two calls
     to the same path and matching the wrong one made this test lie. */
  const awaited = src.indexOf("connections`, { method: 'POST', body })");
  assert.ok(openedEarly > -1, 'the window must be opened up front');
  assert.ok(openedEarly < awaited, 'it must be opened BEFORE the await, while the click is still live');

  assert.ok(/window\.location\.href = r\.authorizationUrl/.test(src),
    'there must be a same-tab fallback for browsers that refuse pop-ups outright');
  assert.ok(!/browser blocked the pop-up/.test(src),
    'the dead-end "allow pop-ups" message must be gone — it was never the cause');
});

/* After connecting, the customer must land back on their channels, and
   get there by themselves when there is no pop-up to close. */
test('the callback returns the customer to their channels', () => {
  const src = require('fs').readFileSync(
    require('path').join(__dirname, '..', 'routes', 'oauth.js'), 'utf8');
  assert.ok(/deploy-agent\.html\?id=/.test(src), 'the back link must point at the channels page');
  assert.ok(/window\.location\.href = backTo/.test(src),
    'in the same tab there is no opener to close, so it must navigate back itself');
});
