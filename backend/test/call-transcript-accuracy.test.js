/* =====================================================================
   call-transcript-accuracy.test.js — "that is not what I said"
   ---------------------------------------------------------------------
   THE OWNER'S REPORT: the conversations saved against each task card
   are "frequently inaccurate — not what I spoke and not what the agent
   spoke".

   READING THE SAVED RECORDS BACK, THE WORDS WERE MOSTLY RIGHT AND THE
   ORDER WAS WRONG. That reads far worse than a mis-heard word: a reply
   appears above the question it answers, so the AI looks as though it
   answered something nobody asked, or as though the caller said
   something they did not.

   THE CAUSE IS TWO CLOCKS TREATED AS ONE, and it is not a bug in the
   API:

     - what the CALLER said is transcribed by a separate speech model.
       The text arrives when that model finishes — hundreds of
       milliseconds after they stopped speaking, and routinely AFTER the
       AI has already begun, and often finished, replying.
     - what the AI said is known when it finishes speaking.

   The record was written in the order the TEXT ARRIVED, so a quick
   reply overtook the question that prompted it. The faster and shorter
   the conversation — exactly what the rest of this release is trying to
   produce — the more often it happens.

   THE FIX: a turn's PLACE is taken at the moment it happens, in real
   time, and its WORDS are filled in whenever they arrive.

   WHAT THIS FILE PROVES
     1. The bridge stamps every turn with its real position.
     2. A transcript that arrives late is still filed in the right place.
     3. One line is never written twice, however many event names it
        arrives under.
     4. A line that could not be transcribed is kept and marked, not
        silently dropped.
     5. The full transcriber is used, not the mini one that mis-hears
        names and digits on phone audio.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const APP = path.join(__dirname, '..', '..', 'desktop-app');
const hasApp = fs.existsSync(path.join(APP, 'runtime-core', 'crm.js'));
const when = hasApp ? test : (name) => test(name, { skip: 'desktop-app is not in this copy' }, () => {});

function freshCrm() {
  const { Crm } = require(path.join(APP, 'runtime-core', 'crm.js'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ha-tx-'));
  return new Crm({ agentId: 'ag_tx', dataDir: dir, onChange: () => {}, log: () => {} });
}

const BRIDGE = fs.readFileSync(path.join(__dirname, '..', 'voice', 'realtime-bridge.js'), 'utf-8');

/* =====================================================================
   1. THE PLATFORM STAMPS EVERY TURN WITH WHERE IT BELONGS
===================================================================== */
test('the bridge takes a turn\'s place when it HAPPENS, not when its text arrives', () => {
  /* The caller's turn ends at input_audio_buffer.committed, which fires
     in real time. The AI's begins at response.created. Both must
     reserve a place before any text exists. */
  assert.match(BRIDGE, /case 'input_audio_buffer\.committed'/,
    'nothing marks the end of the caller\'s turn in real time, so their words can only be filed '
    + 'by the time their transcript happened to arrive — which is after the AI has replied');
  assert.match(BRIDGE, /reserveTurn\('customer', msg\.item_id\)/,
    'the caller\'s place must be reserved against the item the transcript will name');
  assert.match(BRIDGE, /reserveTurn\('agent', msg\.response\.id\)/,
    'the AI\'s place must be reserved when its reply begins');

  /* And the place must travel with the turn, because the network is
     one more thing that can reorder them.

     THIS ASSERTION USED TO READ THE SOURCE for the exact expression
     `seq: slot ? slot.seq`, and it failed the moment that expression
     was improved — the improvement being that a turn with no
     reservation is no longer filed at the end of the call. The test was
     describing one spelling of the code rather than anything the
     product does, so it reported a fault where there was none and said
     nothing about the fault that had just been fixed.

     What matters is that `seq` is emitted at all. How it is calculated
     is proved properly, by driving the real bridge over a real socket,
     in test/call-listens-and-records.test.js — which also covers the
     missing-reservation case this file never could. */
  assert.match(BRIDGE, /onTurn\(\{[\s\S]{0,400}?\bseq,/,
    'the sequence number must be sent with the turn, or the app can only use arrival order');
});

test('the platform sends the sequence on to the business\'s own app', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf-8');
  const from = server.indexOf('onTurn:');
  assert.ok(from > -1, 'the turn handler must exist');
  const handler = server.slice(from, from + 1400);

  assert.match(handler, /seq, at, notTranscribed/,
    'the sequence is computed and then not sent, so the app still files turns by arrival');
});

/* =====================================================================
   2. A LATE TRANSCRIPT IS STILL FILED IN THE RIGHT PLACE
===================================================================== */
when('A REPLY THAT ARRIVES FIRST DOES NOT JUMP ABOVE ITS QUESTION', () => {
  const crm = freshCrm();

  /* Exactly the real sequence of events. The caller spoke first (seq 1)
     and the AI replied (seq 2) — but the AI's transcript is known
     immediately and the caller's arrives afterwards, so they are
     delivered in the WRONG order on purpose. */
  crm.touch({
    channel: 'phone', callId: 'tx_1', from: '+15550101', live: true,
    turn: { who: 'agent', text: 'Two margheritas to Oak Street. Your name?', seq: 2 },
  });
  crm.touch({
    channel: 'phone', callId: 'tx_1', from: '+15550101', live: true,
    turn: { who: 'customer', text: 'Two margheritas to 14 Oak Street please', seq: 1 },
  });

  const r = crm.find('call:tx_1');
  assert.ok(r, 'the call must have a record');
  assert.strictEqual(r.transcript.length, 2, 'both lines must be kept');

  assert.strictEqual(r.transcript[0].who, 'customer',
    'the AI\'s reply is filed above the question it answered, which is exactly what made the '
    + 'saved conversations read as though neither party said what they said');
  assert.match(r.transcript[0].text, /Two margheritas to 14 Oak Street/);
  assert.strictEqual(r.transcript[1].who, 'agent');
});

when('a long call stays in order however the transcripts arrive', () => {
  const crm = freshCrm();

  /* Ten turns, delivered in a deliberately scrambled order. */
  const spoken = [
    { seq: 1, who: 'customer', text: 'Hi, do you deliver to Oakland?' },
    { seq: 2, who: 'agent', text: 'We do. What would you like?' },
    { seq: 3, who: 'customer', text: 'A large pepperoni' },
    { seq: 4, who: 'agent', text: 'One large pepperoni. Your name?' },
    { seq: 5, who: 'customer', text: 'Dana' },
    { seq: 6, who: 'agent', text: 'And a number for you, Dana?' },
    { seq: 7, who: 'customer', text: 'Four one five, five five five, nine nine two one' },
    { seq: 8, who: 'agent', text: 'Got it. Your reference is ORD-AB12X.' },
    { seq: 9, who: 'customer', text: 'Thanks' },
    { seq: 10, who: 'agent', text: 'Thank you, goodbye.' },
  ];

  for (const i of [3, 0, 1, 2, 6, 4, 5, 9, 7, 8]) {
    crm.touch({ channel: 'phone', callId: 'tx_2', live: true, turn: spoken[i] });
  }

  const r = crm.find('call:tx_2');
  assert.strictEqual(r.transcript.length, 10, 'every line must be kept');

  const order = r.transcript.map(t => t.seq);
  assert.deepStrictEqual(order, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    `the conversation is saved out of order (${order.join(',')}), so an owner reading it back `
    + 'sees answers above their questions');

  /* And it reads as a conversation: speakers alternate. */
  assert.deepStrictEqual(
    r.transcript.map(t => t.who),
    ['customer', 'agent', 'customer', 'agent', 'customer', 'agent', 'customer', 'agent', 'customer', 'agent'],
    'the saved conversation does not alternate between the two parties');
});

when('a turn with no sequence still lands at the end, as it always did', () => {
  /* An older platform, or a channel that has no sequence to give.
     Appending is correct there and must keep working. */
  const crm = freshCrm();
  crm.touch({ channel: 'whatsapp', from: '+15550102', turn: { who: 'customer', text: 'first' } });
  crm.touch({ channel: 'whatsapp', from: '+15550102', turn: { who: 'agent', text: 'second' } });

  const r = crm.find('whatsapp:+15550102');
  assert.deepStrictEqual(r.transcript.map(t => t.text), ['first', 'second'],
    'messages with no sequence must keep their arrival order');
});

/* =====================================================================
   3. ONE LINE, ONE ENTRY
===================================================================== */
when('the same line delivered twice is written once', () => {
  /* A retried push, or the platform seeing one line under both the old
     and the new event name. A doubled line reads as the AI repeating
     itself, which is the thing the owner complains about most. */
  const crm = freshCrm();
  const turn = { who: 'agent', text: 'Your reference is ORD-AB12X.', seq: 4 };

  crm.touch({ channel: 'phone', callId: 'tx_3', live: true, turn });
  crm.touch({ channel: 'phone', callId: 'tx_3', live: true, turn });

  const r = crm.find('call:tx_3');
  assert.strictEqual(r.transcript.length, 1,
    'the same turn was written twice, so the record shows the AI saying it twice');
});

when('the same words said twice in a real conversation are both kept', () => {
  /* The de-duplication must not swallow a genuine repetition — "yes"
     is said many times in a call, and losing one changes the meaning. */
  const crm = freshCrm();
  crm.touch({ channel: 'phone', callId: 'tx_4', live: true, turn: { who: 'customer', text: 'Yes', seq: 3 } });
  crm.touch({ channel: 'phone', callId: 'tx_4', live: true, turn: { who: 'customer', text: 'Yes', seq: 7 } });

  const r = crm.find('call:tx_4');
  assert.strictEqual(r.transcript.length, 2,
    'a genuine second "yes" was discarded as a duplicate, which changes what the caller agreed to');
});

test('the bridge itself refuses to emit one line twice', () => {
  assert.match(BRIDGE, /turnsEmitted/,
    'nothing stops the bridge sending the same line under two event names');
  assert.match(BRIDGE, /const fingerprint = /,
    'de-duplication must be by content and position, not by a flag that one event sets');
});

/* =====================================================================
   4. A LINE THAT COULD NOT BE HEARD IS KEPT AND MARKED
===================================================================== */
test('a failed transcription is recorded, not silently dropped', () => {
  /* The caller spoke, the model heard them and answered, and the words
     were never written down — so the record showed the AI replying to
     nothing. A gap you can see is worth far more than a gap you
     cannot. */
  assert.match(BRIDGE, /case 'conversation\.item\.input_audio_transcription\.failed'/,
    'a failed transcription is ignored, so the saved conversation shows the AI answering a '
    + 'question that is not there');
  assert.match(BRIDGE, /could not be transcribed/,
    'the gap must be stated in the record rather than left blank');
});

when('the marked line is kept in its place in the conversation', () => {
  const crm = freshCrm();
  crm.touch({ channel: 'phone', callId: 'tx_5', live: true, turn: { who: 'customer', text: 'Hello?', seq: 1 } });
  crm.touch({
    channel: 'phone', callId: 'tx_5', live: true,
    turn: { who: 'customer', text: '(this line could not be transcribed)', seq: 2, notTranscribed: true },
  });
  crm.touch({ channel: 'phone', callId: 'tx_5', live: true, turn: { who: 'agent', text: 'Of course.', seq: 3 } });

  const r = crm.find('call:tx_5');
  assert.strictEqual(r.transcript.length, 3, 'the unheard line must be kept');
  assert.strictEqual(r.transcript[1].notTranscribed, true,
    'it must be marked, so the owner can see that something was said here');
});

/* =====================================================================
   5. THE TRANSCRIBER ITSELF
===================================================================== */
test('the FULL transcriber is used, not the mini one', () => {
  /* A phone line is the hardest audio there is: 8 kHz, one byte a
     sample, compressed, often a speakerphone in a noisy room. The mini
     transcriber is the one that mis-hears names, street addresses and
     digits — and on a callback number that is the difference between a
     record the business can act on and one it cannot. */
  /* Asked of the module that decides it, rather than matched against
     one spelling of one line in the bridge. The bridge used to keep its
     own copy of this name, which is exactly how the platform came to
     hold six disagreeing answers about which models it uses. */
  /* NAMED BY PROPERTY, NOT BY MODEL NAME.
     ---------------------------------------------------------------
     This asserted the exact string 'gpt-4o-transcribe', and so it
     failed the moment the transcriber was upgraded — reporting a fault
     for an improvement, which is noise where a test's value is its
     silence. The point was never that one name; it was that the cheap
     transcriber is not used, because the mini model is the one that
     mis-hears names and digits on phone audio.

     OpenAI has since marked the whole gpt-4o-transcribe family
     deprecated, so pinning that name would have held the product on a
     model with a shutdown date. */
  const stt = require('../ai/models').sttModel();
  assert.ok(stt, 'no transcriber is configured at all');
  assert.ok(!/mini/.test(stt),
    `the transcriber is "${stt}", a mini model — it mis-hears exactly the things a business `
    + 'needs: names, addresses and phone numbers');
  assert.ok(!/whisper/.test(stt),
    `the transcriber is "${stt}"; whisper-1 is deprecated and worse on phone audio`);

  assert.ok(!/gpt-4o-mini-transcribe/.test(BRIDGE),
    'the mini transcriber is still named somewhere in the bridge');

  /* One place, so the two session shapes cannot disagree about which
     transcriber is in use. */
  const uses = (BRIDGE.match(/transcription\(hearing\)/g) || []).length;
  assert.ok(uses >= 2,
    'both session shapes must take the transcriber from the one helper, or a deployment on the '
    + 'older API shape quietly keeps the worse one');
});

test('the transcriber is told the language, so it does not guess', () => {
  /* Guessing on a short or noisy first word is where mis-hearings
     start on a phone line. */
  /* Asked of the helper that builds it, rather than matched against
     one spelling. The config gained keyword hints in this release, so a
     literal match on the old one-line form broke while the behaviour
     it checked was unchanged. */
  const bridge = require('../voice/realtime-bridge.js');
  const ga = bridge.sessionUpdateGA({ instructions: 'x', voice: 'marin', tools: [] });
  const t = ga.session.audio.input.transcription;
  assert.ok(t, 'the GA session shape configures no transcriber');
  assert.strictEqual(t.language, 'en',
    'the language must be stated, or the transcriber guesses on a short or noisy first word');

  const beta = bridge.sessionUpdateBeta({ instructions: 'x', voice: 'marin', tools: [] });
  assert.strictEqual(beta.session.input_audio_transcription.language, 'en',
    'and the older session shape must agree, or a deployment on it quietly loses this');
});

/* =====================================================================
   6. BOTH HALVES OF ONE REPLY SURVIVE THE TRIP INTO THE RECORD
   ---------------------------------------------------------------------
   The platform now gives every piece of ONE spoken reply the SAME
   sequence number, deliberately: a reply delivered as two audio items
   must not be filed at two different points in the call.

   That made a dedupe rule on this side wrong. It matched a turn by
   sequence number and speaker alone, which was correct while one number
   meant one line — and which, the moment two lines legitimately shared
   a number, threw the second away as a duplicate. The owner would read
   a reply that stops mid-thought.

   This is the cross-package half of the fix. The platform's half is in
   test/call-listens-and-records.test.js; neither file can catch this on
   its own, because the bridge emitted both lines correctly and the CRM
   discarded one of them.
===================================================================== */
when('both halves of a reply that shares one sequence number are kept', () => {
  const crm = freshCrm();

  crm.touch({
    channel: 'phone', callId: 'tx_6', live: true,
    turn: { who: 'customer', text: 'Do you deliver to 94110?', seq: 1 },
  });
  /* One reply, two audio items, one sequence number. */
  crm.touch({
    channel: 'phone', callId: 'tx_6', live: true,
    turn: { who: 'agent', text: 'Let me check that for you.', seq: 2 },
  });
  crm.touch({
    channel: 'phone', callId: 'tx_6', live: true,
    turn: { who: 'agent', text: 'Yes, we deliver to that ZIP code.', seq: 2 },
  });

  const r = crm.find('call:tx_6');
  assert.strictEqual(r.transcript.length, 3,
    'the second half of the reply was dropped as a duplicate, so the owner reads a reply '
    + 'that stops mid-thought');
  assert.deepStrictEqual(r.transcript.map(t => t.who), ['customer', 'agent', 'agent']);
  assert.strictEqual(r.transcript[1].text, 'Let me check that for you.');
  assert.strictEqual(r.transcript[2].text, 'Yes, we deliver to that ZIP code.',
    'the two halves must stay in the order they were spoken');
});

when('a genuinely duplicated delivery is still recorded only once', () => {
  const crm = freshCrm();
  const turn = { who: 'agent', text: 'We close at nine.', seq: 4 };

  crm.touch({ channel: 'phone', callId: 'tx_7', live: true, turn });
  /* The same push arriving twice — a retry, or the platform seeing one
     line under both the old and the new event name. */
  crm.touch({ channel: 'phone', callId: 'tx_7', live: true, turn: { ...turn } });

  const r = crm.find('call:tx_7');
  assert.strictEqual(r.transcript.length, 1,
    'including the text in the match must not stop a true duplicate being dropped');
});
