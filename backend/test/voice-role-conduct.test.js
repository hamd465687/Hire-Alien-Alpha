/* =====================================================================
   voice-role-conduct.test.js
   ---------------------------------------------------------------------
   "The working and conversations of the AI agent for all roles need to
    be very smart and genius, either voice or chat, with customers on
    every channel."

   THE GAP

   On WhatsApp an Order Taker knew it was an order taker: what to
   collect, that it must take a name and a number, what counts as
   finished, and how to close properly without repeating itself. That
   came from the app's roles/conduct.js.

   On the PHONE the same business's AI employee got a generic
   receptionist prompt with none of it. It did not know its own job. So
   the same employee was competent in writing and vague out loud —
   pleasant for two minutes and then hanging up with no name, no phone
   number, and never having said the order was confirmed.

   WHY THERE ARE TWO FILES AND NOT ONE

   The chat conduct ships inside the desktop app; the voice conduct
   ships inside the server. Neither package contains the other, so one
   cannot require the other. Duplication is forced by the packaging —
   and duplication without a test is how two halves of one idea quietly
   stop agreeing.

   So this file reads BOTH and fails if they disagree about what a role
   is, what it must collect, or what its references look like. It skips
   where the app is not installed, and the full package always has it.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

/* =====================================================================
   A DATABASE OF ITS OWN
   ---------------------------------------------------------------------
   One test below genuinely runs recordAction, which genuinely writes to
   a database — deliberately, because a test that only re-derives the
   reference formula proves nothing about what recordAction does.

   db.js resolves its path ONCE at require time from DB_FILE, so this
   has to be set before the require that reaches it.

   Without it the write lands in backend/data/db.json, inside the
   project. Nothing ships it — the packaging script excludes that folder
   — but it leaves a database in the working tree, and the packaging
   guard in shipped-files.test.js then passes or fails depending on
   whether it happened to run before or after this file. A guard whose
   result depends on test ORDER is worse than no guard, because it
   teaches everyone to ignore it.
===================================================================== */
const os = require('os');
const OWN_DB = path.join(os.tmpdir(), `role-conduct-${process.pid}.json`);
process.env.DB_FILE = OWN_DB;

const APP_CONDUCT = path.join(__dirname, '..', '..', 'desktop-app', 'runtime-core', 'roles', 'conduct.js');
const hasApp = fs.existsSync(APP_CONDUCT);
const when = hasApp ? test : (name) => test(name, { skip: 'desktop-app is not in this copy' }, () => {});

const voice = require('../voice/role-brief');

/* =====================================================================
   1. THE PHONE AGENT KNOWS ITS JOB AT ALL
===================================================================== */
test('every role gets a job, required details and a closing on the phone', () => {
  const { ROLES } = voice;

  for (const key of Object.keys(ROLES)) {
    const brief = voice.buildRoleBrief(key, 'call_1');

    assert.match(brief, /YOUR JOB ON THIS CALL/,
      `${key} is not told what its job is on a call`);
    assert.match(brief, /HOW TO FINISH THE/,
      `${key} is never told what finishing looks like, so it chats and hangs up`);
    /* THESE TWO RULES MOVED, AND ARE ASSERTED WHERE THEY LIVE NOW.
       ----------------------------------------------------------------
       "Never repeat yourself" and "one question at a time" used to be
       written at the bottom of every role brief. They are not
       role-specific — they are true of every conversation on every
       channel — and they are now in the conversation doctrine
       (voice/efficiency.js), which the assembled prompt places ABOVE
       the role brief.

       Asserted against the ASSEMBLED PROMPT rather than the brief,
       because that is what the model is actually given. Testing the
       brief alone would have failed on a change that improved the
       product, which is the wrong way round. */
    const assembled = require('../voice/tools').buildInstructions(
      { id: 'agt_1', name: 'Sam', company: 'Test Co', role: key },
      { id: 'pcon_1', settings: {} },
      { call_id: 'call_1' });

    assert.match(assembled, /[Nn]ever say the same thing twice/,
      `${key} is not told to stop repeating itself`);
    assert.match(assembled, /One question at a time/i,
      `${key} may ask several questions in one breath, which cannot be answered out loud`);

    /* A reference read down a phone line gets written down by hand. */
    const ref = voice.referenceFor(key, 'call_1');
    assert.ok(!/[01IO]/.test(ref.split('-')[1]),
      `${ref} contains characters that are misheard out loud (0/O, 1/I)`);
    assert.match(brief, /letter by letter/i,
      `${key} is not told to read the reference slowly, and a caller is writing it down`);
  }
});

test('the roles that must be fulfilled take a name and a number', () => {
  for (const key of ['orders', 'complaint', 'appointment', 'receptionist', 'hr', 'custom']) {
    const brief = voice.buildRoleBrief(key, 'c');
    assert.match(brief, /you must also have/i,
      `${key} never insists on the details the business cannot act without`);
    assert.match(brief, /their (full )?name/i, `${key} does not ask for a name on the phone`);
    assert.match(brief, /phone number|email/i, `${key} does not take a way to reach them back`);
    assert.match(brief, /Read a phone number back/i,
      `${key} does not check the number it heard, and one wrong digit means nobody can call back`);
  }

  /* And the one where demanding them would be obstructive. */
  const support = voice.buildRoleBrief('support', 'c');
  assert.match(support, /Do not ask for contact details for a question you can simply answer/i,
    'customer support would interrogate someone asking what time the shop closes');
  assert.match(support, /nothing to track/i,
    'customer support reads out a reference number for a question it just answered, which '
    + 'sounds like a call centre rather than someone who knows the business');
});

/* =====================================================================
   2. THE TWO HALVES MUST AGREE — THIS IS THE POINT OF THE FILE
===================================================================== */
when('voice and chat agree on what every role is', () => {
  const chat = require(APP_CONDUCT);

  const chatKeys = Object.keys(chat.COMPLETION).sort();
  const voiceKeys = Object.keys(voice.ROLES).sort();

  assert.deepEqual(voiceKeys, chatKeys,
    'the phone and the chat side offer different sets of roles. A business choosing a role on '
    + 'the website would get it on one channel and not the other.');

  for (const key of chatKeys) {
    const c = chat.COMPLETION[key];
    const v = voice.ROLES[key];

    assert.equal(v.thing, c.thing,
      `${key} is called "${v.thing}" on the phone and "${c.thing}" in chat — the same employee `
      + 'describing its own work two different ways to the same customer');

    assert.equal(v.prefix, c.prefix,
      `${key} issues ${v.prefix}- references on the phone and ${c.prefix}- in chat, so a `
      + 'customer who phones and then messages quotes two different numbers for one job');
  }
});

when('voice and chat require the same details before finishing', () => {
  const chat = require(APP_CONDUCT);

  for (const key of Object.keys(chat.COMPLETION)) {
    const c = chat.COMPLETION[key];
    const v = voice.ROLES[key];

    assert.equal(v.needs.length, c.needs.length,
      `${key} needs ${c.needs.length} things before it is done in chat but ${v.needs.length} on `
      + 'the phone. The CRM record from one channel would be missing what the other always has.');

    /* Compared loosely on purpose: the wording differs because one is
       read and one is spoken. What must not differ is WHICH details. */
    for (const need of c.needs) {
      const wantsName = /name/i.test(need);
      const wantsReach = /phone|email/i.test(need);
      const wantsAddress = /address/i.test(need);
      const voiceText = v.needs.join(' | ');

      if (wantsName) {
        assert.match(voiceText, /name/i, `${key} takes a name in chat but not on the phone`);
      }
      if (wantsReach) {
        assert.match(voiceText, /phone|email/i,
          `${key} takes a way to reach the customer in chat but not on the phone`);
      }
      if (wantsAddress) {
        assert.match(voiceText, /address/i,
          `${key} takes a delivery address in chat but not on the phone`);
      }
    }

    /* The support exception has to exist on both sides or it exists on
       neither. */
    const chatException = !!c.closeWhen;
    const voiceException = !!v.closeWhen;
    assert.equal(voiceException, chatException,
      `${key} closes conditionally on one channel and unconditionally on the other`);
  }
});

when('a reference is the same string on both channels', () => {
  const chat = require(APP_CONDUCT);

  /* A customer who orders on WhatsApp and then rings about it must
     quote one number, and the owner must find one record. The two
     sides derive it independently, so this is the only thing that
     proves they derive it the SAME way. */
  for (const key of Object.keys(chat.COMPLETION)) {
    assert.equal(
      voice.referenceFor(key, 'conversation-42'),
      chat.referenceFor(key, 'conversation-42'),
      `${key} produces a different reference on the phone than in chat for the same `
      + 'conversation, so one job would appear under two numbers');
  }
});

/* =====================================================================
   3. THE REFERENCE SPOKEN IS THE REFERENCE SAVED
===================================================================== */
test('the reference read to the caller is the one the record is saved under', () => {
  const tools = require('../voice/tools');

  const brief = tools.buildInstructions(
    { name: 'Tony', company: "Tony's Pizza", role: 'orders' },
    {},
    { call_id: 'call_abc' });

  const spoken = (brief.match(/reference[^:]*:\s*(\S+)/) || [])[1];
  assert.ok(spoken, 'the agent is never given a reference to read out');

  /* recordAction used to mint its own random reference, so the caller
     wrote down one number and the owner's record carried another. */
  assert.equal(spoken, voice.referenceForKind('order', 'call_abc'),
    'the reference the caller is read is not the one an order is saved under, so quoting it '
    + 'finds nothing');
});

test('actually recording an order on a call saves it under the spoken reference', async () => {
  const tools = require('../voice/tools');

  /* Drives the real tool, because comparing two derivations of the
     same formula proves nothing about what recordAction does — it had
     its own random one, and a test that never ran it could not see
     that. */
  const call = { call_id: 'call_live', agent_id: 'ag_1', business_id: 'biz_1' };

  const brief = tools.buildInstructions(
    { name: 'Tony', company: "Tony's Pizza", role: 'orders' }, {}, call);
  const spoken = (brief.match(/reference[^:]*:\s*(\S+)/) || [])[1];

  const result = await tools.runTool({
    name: 'create_order',
    args: { items: [{ name: 'Large pepperoni', quantity: 2 }], customerName: 'Sara' },
    call,
    agent: { id: 'ag_1', name: 'Tony', role: 'orders' },
    conn: {},
  });

  assert.ok(result && result.reference,
    'recording an order returned no reference at all: ' + JSON.stringify(result));
  assert.equal(result.reference, spoken,
    `the caller was read ${spoken} and the order was saved as ${result.reference}. The customer `
    + 'quotes a number the owner cannot find.');

  /* And it must be written onto the call, so a second attempt returns
     the same one rather than a new number. */
  assert.equal(call.order_id, spoken,
    'the reference was not recorded against the call');
});

test('recording the same call twice cannot produce two references', () => {
  assert.equal(
    voice.referenceForKind('order', 'call_same'),
    voice.referenceForKind('order', 'call_same'),
    'the reference is not stable for a call, so a retry would produce a second number');

  assert.notEqual(
    voice.referenceForKind('order', 'call_one'),
    voice.referenceForKind('order', 'call_two'),
    'two different calls share a reference');
});

test('the order of the phone prompt is not contradicted by a second greeting', () => {
  const tools = require('../voice/tools');
  const brief = tools.buildInstructions(
    { name: 'Tony', company: "Tony's Pizza", role: 'orders' }, {}, { call_id: 'c' });

  /* The prompt gives exact opening words further up. A trailing
     "start by greeting them and asking how you can help" contradicted
     it, and two greeting instructions is how a model invents a third. */
  assert.ok(!/Start by greeting them/i.test(brief),
    'the prompt still ends with a second, vaguer greeting instruction that contradicts the '
    + 'exact opening words given earlier');
  assert.match(brief, /Your first words are/,
    'the exact opening words are gone, so every call starts differently');
});
