/* =====================================================================
   agent-efficiency.test.js — talking like an employee, not a chatbot
   ---------------------------------------------------------------------
   THE OWNER'S INSTRUCTION: "keep conversations short, relevant and
   purposeful without unnecessary explanations, repetitive statements,
   filler words or irrelevant questions. During voice calls the AI must
   communicate like an intelligent, experienced professional employee
   rather than wasting callers' time." And, separately: "remove
   unnecessary call-transfer behaviour — the AI should handle its
   responsibilities and close the job without announcing that it will
   transfer the call to someone else."

   WHY THE TRANSFER PROBLEM WAS A TOOLS PROBLEM, NOT A WORDING PROBLEM

   The transfer tool was handed to every role on every call, whatever
   the business had configured, and its own description told the model
   to use it "when you cannot help" and to say so first. A model holding
   a tool reaches for it; "cannot help" is a judgement it makes far
   earlier than a person would. So callers were told they were being put
   through to somebody who, on most of these businesses, does not exist.

   Telling a model not to use a tool it can see is far weaker than not
   giving it the tool. So the tool is now withheld unless the business
   has both switched transferring on AND given a number — and that is
   what most of this file tests.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const voiceTools = require('../voice/tools');
const efficiency = require('../voice/efficiency');

const AGENT = { id: 'agt_1', name: 'Sam', company: 'Tony\'s Pizza', role: 'orders', tone: 'friendly' };
const CALL = { call_id: 'call_eff_1' };

function connection(settings) {
  return { id: 'pcon_1', settings: settings || {} };
}

/* =====================================================================
   1. THE DOCTRINE REACHES BOTH MEDIUMS
===================================================================== */
test('the phone prompt carries the pace rules, not just the job', () => {
  const p = voiceTools.buildInstructions(AGENT, connection(), CALL);

  /* Named rules rather than a word count, because "be concise" is an
     adjective a model already believes it is obeying. Each of these is
     a specific sentence pattern it can check itself against. */
  assert.match(p, /HOW YOU TALK/,
    'the phone prompt has no section about pace at all — a correct, slow employee still wastes '
    + 'the caller\'s time, which is what the owner reported');
  assert.match(p, /FIRST sentence/,
    'nothing tells it to work out the intent from the first sentence');
  assert.match(p, /filler/i, 'nothing names filler as something to omit');
  assert.match(p, /do not narrate/i,
    '"let me check that for you" is a sentence the caller sits through for nothing');
  assert.match(p, /One or two sentences per turn/,
    'nothing bounds how long a single turn may be, which is what makes calls drag');
});

test('the pace rules come BEFORE the job brief, because they frame it', () => {
  const p = voiceTools.buildInstructions(AGENT, connection(), CALL);
  const pace = p.indexOf('HOW YOU TALK');
  const job = p.indexOf('YOUR JOB ON THIS CALL');
  assert.ok(pace > -1 && job > -1, 'both sections must exist');
  assert.ok(pace < job,
    'the job brief is read inside the frame of how to talk, so the pace rules must come first');
});

test('EVERY RULE SURVIVES — a rule quietly dropped is a rule nobody notices', () => {
  const p = voiceTools.buildInstructions(AGENT, connection(), CALL);
  const brief = efficiency.buildEfficiencyBrief('phone');

  for (const id of efficiency.ruleIds()) {
    const rule = efficiency.RULES.find(r => r.id === id);
    const text = rule.phone || rule.both;
    /* The first clause of each rule, which is enough to identify it
       and short enough not to break on a wording tweak. */
    const probe = text.split(/[.:]/)[0].slice(0, 60);
    assert.ok(brief.includes(probe), `rule "${id}" is missing from the brief`);
    assert.ok(p.includes(probe), `rule "${id}" never reaches the phone prompt`);
  }
  assert.ok(efficiency.ruleIds().length >= 14,
    `only ${efficiency.ruleIds().length} rules — this doctrine has been thinned out`);
});

test('ONE DOCTRINE IN TWO PACKAGES, BYTE FOR BYTE', () => {
  /* The platform bridges phone calls; the business's own computer
     answers messages. They cannot require each other, so the file is
     duplicated — and a business whose AI is brisk on the phone and
     waffly on WhatsApp is one employee behaving like two.

     Skipped rather than failed where the app is absent: a server-only
     package legitimately has no desktop-app folder. */
  const mine = path.join(__dirname, '..', 'voice', 'efficiency.js');
  const theirs = path.join(__dirname, '..', '..', 'desktop-app', 'runtime-core', 'roles', 'efficiency.js');
  if (!fs.existsSync(theirs)) return;   // server-only package

  assert.strictEqual(
    fs.readFileSync(mine, 'utf-8'),
    fs.readFileSync(theirs, 'utf-8'),
    'the two copies of the conversation doctrine have drifted apart, so the same employee now '
    + 'behaves differently on the phone and in writing');
});

test('the written side gets the doctrine too, in its own wording', () => {
  const p = path.join(__dirname, '..', '..', 'desktop-app', 'runtime-core', 'roles', 'conduct.js');
  if (!fs.existsSync(p)) return;        // server-only package

  const conduct = require(p);
  const section = conduct.buildConductSection('orders', 'conv_1');

  assert.match(section, /HOW YOU WRITE/,
    'the chat conduct never applies the pace rules, so messages stay padded');
  assert.match(section, /FINISH IT/,
    'nothing stops it offering to pass the customer to somebody else');
  /* Written for the medium: a caller cannot skim, a reader can. */
  assert.ok(!/One or two sentences per turn/.test(section),
    'the phone wording has leaked into the chat conduct — they are different mediums');
});

/* =====================================================================
   2. TRANSFERRING: THE TOOL IS WITHHELD, NOT JUST DISCOURAGED
===================================================================== */
test('NO TRANSFER TOOL unless the business really set transferring up', () => {
  const names = (conn) => voiceTools.buildToolsFor(AGENT, conn).map(t => t.name);

  assert.ok(!names(undefined).includes('transfer_to_human'),
    'a call with no connection at all must not be given a transfer tool');
  assert.ok(!names(connection()).includes('transfer_to_human'),
    'transferring is off by default, so the tool must not exist — a model that can see it '
    + 'reaches for it the moment a question gets hard, and says so first');
  assert.ok(!names(connection({ transferEnabled: true })).includes('transfer_to_human'),
    'transferring switched on with NO NUMBER is a call sent nowhere: from the caller\'s side, '
    + 'being promised a person and then cut off');
  assert.ok(!names(connection({ transferNumber: '+14155550000' })).includes('transfer_to_human'),
    'a number alone is not consent to transfer');

  assert.ok(
    names(connection({ transferEnabled: true, transferNumber: '+14155550000' }))
      .includes('transfer_to_human'),
    'a business that switched transferring on AND gave a number must still be able to transfer');
});

test('the other tools are untouched by any of this', () => {
  /* The fix must not quietly remove the employee's ability to do its
     actual job. */
  const names = voiceTools.buildToolsFor(AGENT, connection()).map(t => t.name);
  assert.ok(names.includes('get_business_info'),
    'looking facts up is how it avoids inventing prices');
  assert.ok(names.length >= 2, `only ${names.length} tool(s) left: ${names.join(', ')}`);
});

test('with no transfer possible, the prompt says so and closes the loop', () => {
  const p = voiceTools.buildInstructions(AGENT, connection(), CALL);

  assert.match(p, /never say or imply that you will/i,
    'it must be told not to promise a transfer it cannot make');
  assert.match(p, /take their name and number/i,
    'and given the thing to do instead, or "I cannot transfer you" is a dead end');
  /* The old wording, matched precisely. A loose /offer to put them
     through/ matches the NEGATED instruction too ("Do not offer to put
     them through to anybody"), so it would have failed on the fix and
     passed on the bug — which is worse than no test. */
  assert.ok(!/\bsay you will check and offer to put them through/i.test(p),
    'the old instruction — "if the answer is not there, offer to put them through" — is still in '
    + 'the prompt, so a missing price still produces a transfer announcement');
  assert.match(p, /Do not offer to put them through to anybody/,
    'and the replacement must be explicit, because a model fills an absence with its defaults');
});

test('with transfer possible, it is ONLY on the caller\'s own request', () => {
  const p = voiceTools.buildInstructions(
    AGENT, connection({ transferEnabled: true, transferNumber: '+14155550000' }), CALL);

  assert.match(p, /ONLY if the caller themselves asks/i,
    'the caller must be the one who decides, not the model');
  assert.match(p, /[Nn]ever offer it/,
    'it must not volunteer a transfer');
  assert.ok(!/or you cannot help/i.test(p),
    '"or you cannot help" is back in the prompt — a model decides it cannot help far too early, '
    + 'and that is exactly what produced the unnecessary transfer announcements');
});

test('the tool\'s own description does not invite it either', () => {
  /* A model reads the tool description as instructions. This one used
     to say "use this when you cannot help... tell them you are
     connecting them before you call this", which is precisely the
     behaviour being removed. */
  const def = voiceTools.TOOL_LIBRARY.transfer_to_human.def;
  assert.match(def.description, /ONLY when the caller explicitly asks/,
    'the description must restrict it to an explicit request');
  assert.ok(!/cannot help|are upset/i.test(def.description),
    'the description still tells the model to transfer when it judges it cannot help');
  assert.ok(!/[Tt]ell them you are connecting them/.test(def.description),
    'the description still tells it to announce the transfer');
});
