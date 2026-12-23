/* =====================================================================
   call-gets-the-details-right.test.js — the order is right, or it is
   not an order
   ---------------------------------------------------------------------
   THE OWNER'S REPORT: "when a caller says 'small', the agent sometimes
   interprets it as 'medium'. Similarly, when callers dictate phone
   numbers the agent frequently captures incorrect digits and repeats
   the wrong numbers during confirmation."

   These two are the failures that cost a business real money, and they
   need different answers.

   SUBSTITUTION is a model filling in the plausible value — the middle
   size, the usual quantity. Useful when writing prose, ruinous here,
   because the result is confidently wrong and reads as though the
   caller said it. The only defence is instructions that forbid it by
   name, which is what this file checks for.

   DICTATED DIGITS get two answers. The first is not to have them
   dictated: we already know the number the caller is ringing from, and
   a real employee asks "is this the best number for you?" rather than
   making someone read out ten digits. The second is that a wrong
   number is often DETECTABLE — a dropped or doubled digit stops it
   being a possible US number — and a tool that can tell must refuse
   rather than write it into the owner's CRM.

   This file contains no path to the desktop app, so it runs on a
   server-only deployment.
===================================================================== */
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

/* =====================================================================
   A DATABASE OF ITS OWN, SET BEFORE ANYTHING READS THE SETTING
   ---------------------------------------------------------------------
   The tools below genuinely record an order, which means they genuinely
   write to a database. db.js resolves its path ONCE, at require time,
   from DB_FILE — so this has to be set before the first require that
   reaches it, which is why it is at the top of the file rather than in
   a before() hook.

   Without it the writes land in backend/data/db.json, inside the
   project, where the packaging guard in shipped-files.test.js correctly
   refuses to let a database sit: it would be swept into the deploy zip
   and could overwrite a live server's accounts on deploy.

   Written here from experience — this test did exactly that on its
   first full run, and the guard caught it. That is the guard working,
   and the fix belongs in the test rather than in the guard.
===================================================================== */
const OWN_DB = path.join(os.tmpdir(), `details-right-${process.pid}.json`);
process.env.DB_FILE = OWN_DB;

const tools = require('../voice/tools');

after(() => {
  try { fs.unlinkSync(OWN_DB); } catch { /* never created */ }
});

const AGENT = { id: 'ag_1', name: 'Maria', company: 'Joe\'s Pizza', role: 'orders' };
const CALL = { call_id: 'call_1', caller_number: '+14155551212', business_id: 'biz_1', agent_id: 'ag_1' };

/* ---------------------------------------------------------------------
   1. THE AGENT MUST NOT INVENT A VALUE
--------------------------------------------------------------------- */
test('the agent is told never to substitute a word the caller did not say', () => {
  const brief = tools.buildInstructions(AGENT, null, CALL);

  assert.match(brief, /NEVER substitute a word they did not say/,
    'Nothing forbids substitution, which is the "small became medium" fault. "Be accurate" '
    + 'does not work on a model — it already believes it is accurate. The pattern has to be '
    + 'named and forbidden.');
  assert.match(brief, /size/i, 'a size is the specific thing being substituted');
  assert.match(brief, /was that small or large/i,
    'it must be told to ASK and to name both options, not merely to be careful');
  assert.match(brief, /middle option/i,
    'the pull is specifically toward the likely or middle value, and that is worth naming');
  assert.match(brief, /THEIR word for it/i,
    'a confirmation paraphrased into the agent\'s own words hides the very error it is meant '
    + 'to catch');
});

/* ---------------------------------------------------------------------
   2. THE BEST FIX FOR DICTATED DIGITS IS NOT DICTATING THEM
--------------------------------------------------------------------- */
test('the agent offers the number the caller is already ringing from', () => {
  const brief = tools.buildInstructions(AGENT, null, CALL);

  /* Written as grouped digits, because the model reads its
     instructions aloud fairly literally and nobody says
     "plus one four one five". */
  assert.match(brief, /415 555 1212/,
    'the caller\'s own number must be in the brief, grouped the way it is spoken');
  assert.match(brief, /OFFER THAT FIRST/,
    'knowing the number is no use unless the agent is told to offer it — this one sentence '
    + 'removes most dictated numbers, and every digit not dictated is a digit not misheard');
  assert.match(brief, /read it back in three groups/i,
    'a number that IS dictated has to be read back before it is recorded');
});

test('a withheld caller id does not put the word "null" in the brief', () => {
  /* The guard exists because the alternative was a line reading "the
     number they are calling from is null", which the model would have
     said out loud to somebody. */
  for (const number of [null, undefined, '', 'unknown', '+1', 'anonymous']) {
    const brief = tools.buildInstructions(AGENT, null, { ...CALL, caller_number: number });
    assert.ok(!/\bnull\b|\bundefined\b/.test(brief),
      `caller_number ${JSON.stringify(number)} leaked into the spoken brief`);
    assert.match(brief, /has not been passed to you/,
      'with no number it must say so, and must not claim to have one');
  }
});

/* ---------------------------------------------------------------------
   3. A NUMBER THAT CANNOT BE RIGHT IS NOT RECORDED
--------------------------------------------------------------------- */
const recordable = {
  call: CALL, agent: AGENT, conn: null,
};

test('a number of the wrong length is refused, with instructions to re-check it', async () => {
  for (const bad of ['415555121', '41555512123', '5551212', '1']) {
    const out = await tools.runTool({
      name: 'create_lead',
      args: { name: 'Sam', phone: bad },
      ...recordable,
    });
    assert.strictEqual(out.ok, false, `"${bad}" should be reported as not ok`);
    assert.strictEqual(out.error, 'phone_number_wrong_length', `"${bad}" should be refused`);
    assert.match(out.message, /ten/,
      'the model has to be told what is wrong, in the call, or it cannot act on it');
    assert.match(out.message, /[Dd]o not guess/,
      'A model asked to "fix" a number will pad it to ten digits. That is worse than refusing, '
      + 'because the result looks right. It must be told not to.');
    assert.match(out.message, /read it back/i, 'and told what to do instead');
  }
});

test('a number that breaks the US numbering rules is refused', async () => {
  /* An area code and an exchange cannot begin with 0 or 1. A
     transcriber dropping the first digit of a group produces exactly
     this, so it is a mis-hearing we can see. */
  for (const bad of ['0155551212', '1155551212', '4150551212', '4151551212']) {
    const out = await tools.runTool({
      name: 'create_lead', args: { name: 'Sam', phone: bad }, ...recordable,
    });
    assert.strictEqual(out.error, 'phone_number_implausible', `"${bad}" should be refused`);
    assert.match(out.message, /zero or a one/, 'and should say what rule it breaks');
  }
});

test('a good number is accepted, in whatever shape it was spoken', async () => {
  const shapes = [
    '4155551212',
    '415 555 1212',
    '(415) 555-1212',
    '+1 415 555 1212',
    '1-415-555-1212',
    '415.555.1212',
  ];
  for (const good of shapes) {
    const out = await tools.runTool({
      name: 'create_lead', args: { name: 'Sam', phone: good }, ...recordable,
    });
    assert.ok(!out.error, `"${good}" should be accepted but was refused: ${out.error}`);
  }
});

test('no number at all is fine — the check must not invent a requirement', async () => {
  /* Plenty of calls end without one, and a tool that refused to record
     anything without a phone number would lose the record entirely. */
  for (const empty of [undefined, null, '']) {
    const out = await tools.runTool({
      name: 'create_lead', args: { name: 'Sam', phone: empty }, ...recordable,
    });
    assert.ok(!out.error, `an absent number should not be an error, got ${out.error}`);
  }
});

/* ---------------------------------------------------------------------
   4. AND AN ORDER CAN FINALLY CARRY ONE
--------------------------------------------------------------------- */
test('an order can record a callback number, which it previously could not', () => {
  const built = tools.buildToolsFor(AGENT, null);
  const order = built.find(t => t.name === 'create_order');
  assert.ok(order, 'an order taker must have an order tool');

  assert.ok(order.parameters.properties.phone,
    'The order role\'s brief requires "a phone number the business can reach them on" and this '
    + 'tool had no field for one. The model collected a number and had nowhere to put it, so '
    + 'the owner got a delivery order they could not call back about.');
  assert.match(order.parameters.properties.phone.description, /DIGITS ONLY/,
    'the field should say what shape it wants, since the model is reading this');
});

test('the same check guards every tool that takes a number', async () => {
  /* Applied once, before the switch, so a tool added later cannot
     quietly skip it. */
  for (const name of ['create_lead', 'create_appointment', 'create_complaint', 'create_order']) {
    const out = await tools.runTool({
      name,
      args: {
        phone: '12345',
        name: 'Sam', customerName: 'Sam', about: 'x',
        preferredDate: 'Tuesday', items: [{ name: 'pizza', quantity: 1 }],
      },
      ...recordable,
    });
    assert.strictEqual(out.error, 'phone_number_wrong_length',
      `${name} recorded a five-digit phone number`);
  }
});

/* =====================================================================
   5. THE CALLER IS NOT ASKED TO SIT THROUGH A LOOKUP
   ---------------------------------------------------------------------
   THE OWNER'S REPORT: "when a call is answered by the AI agent, the
   conversation does not feel like a real-time interaction. The
   conversation needs to feel natural, dynamic and alive."

   A large part of that was a number rather than a subtlety. Looking
   something up sends a question to the business's own computer, and
   until it answers the agent has nothing to say — so the caller hears
   silence. The deadline for that was the same 45 seconds used for
   WhatsApp, where nobody is holding a phone to their ear.

   Four seconds of silence on a call is already wrong; fifteen is a
   hang-up. The 45-second deadline was therefore never reached by a real
   caller — they left first, and the call was recorded as a hang-up
   rather than as the timeout it actually was.
===================================================================== */
const agentLink = require('../agent-link');

test('a document lookup on a live call has a phone-length deadline, not a chat one', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'voice', 'tools.js'), 'utf8');
  const lookup = src.slice(src.indexOf('function askTheAgent'));

  assert.match(lookup, /timeoutMs/,
    'The lookup does not set its own deadline, so it inherits the chat one — 45 seconds of '
    + 'silence on a live phone call, which no caller stays for.');

  const chosen = (lookup.match(/:\s*(\d{4,5})\s*,?\s*\n\s*\}\);/) || [])[1]
    || (lookup.match(/VOICE_LOOKUP_TIMEOUT_MS\)\s*\n\s*:\s*(\d+)/) || [])[1];
  assert.ok(chosen, 'could not find the deadline the lookup uses');
  assert.ok(Number(chosen) <= 10000,
    `the lookup waits ${chosen}ms before saying anything; a caller hangs up long before that`);
  assert.ok(Number(chosen) >= 3000,
    `${chosen}ms is too short for a laptop to search its own documents, so lookups would `
    + 'always fail and the agent would never answer from the menu');
});

test('the link honours a short deadline and clamps a nonsensical one', () => {
  /* Clamped rather than trusted: zero would reject before the question
     left the building, and something absurd would defeat the point of
     having a budget. */
  assert.strictEqual(typeof agentLink.ask, 'function');
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'agent-link.js'), 'utf8');
  /* MATCHED ON WHAT IT TAKES, NOT ON HOW THE LINE IS SPELLED.

     This used to require the signature to read exactly
     "{ timeoutMs } = {}". Adding a second option to ask() — the
     database, so it can tell an app that is up from one that merely
     has a request parked — broke this test while breaking nothing at
     all in the product. A test that fails when a function gains an
     argument is testing the typing, not the contract. */
  assert.match(src, /function ask\(agentId, event, \{[^}]*\btimeoutMs\b[^}]*\} = \{\}\)/,
    'ask() must accept a per-channel deadline — the right budget is a property of the channel');
  assert.match(src, /Math\.min\(Math\.max\(Number\(timeoutMs\), 1000\), REQUEST_TIMEOUT_MS\)/,
    'and must clamp it, so a zero cannot reject instantly and a huge value cannot defeat it');
});
