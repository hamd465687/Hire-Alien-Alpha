/* =====================================================================
   a-queued-question-survives-long-enough-to-be-answered.test.js
   ---------------------------------------------------------------------
   "For the website connection it works, it connects, but the message
    that came from the customer is recorded by the CRM in the app and
    no reply goes back from the agent to the customer on that website
    chat."

   Which is a precise and very useful description: the question reached
   the owner's computer — it is in their CRM — and the answer never
   came back to the visitor.

   WHAT WAS WRONG

   When a question arrives for an app that is up but has no request
   parked here at that instant, the question is put in a queue and the
   promise that the visitor is waiting on is held open. That was the
   previous release's fix and it is right.

   The queue entry it created looked like this:

       { polling: false, lastSeenAt: 0, queue: [], inflight: Map }

   lastSeenAt: 0 is the first of January 1970. A sweeper runs every
   twenty-five seconds and removes any link not seen for ninety, so a
   brand-new entry was already thirty-five years stale the moment it
   was created. On its next tick the sweeper rejected every question
   waiting on that entry — "The AI employee went offline while
   answering" — and deleted the entry outright.

   If the app collected the question before that tick, which it
   usually did, the question reached the CRM exactly as the owner saw.
   The ANSWER then came back to an entry that no longer existed, so
   there was nothing left to give it to, and the visitor had already
   been told nobody was available.

   polling: false was the honest part — no request really is parked.
   lastSeenAt: 0 was simply wrong: the entry had just been made.
   ===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');

const agentLink = require(path.join(__dirname, '..', 'agent-link.js'));

/* The smallest database the link needs to decide an app is up: one
   agent that heartbeat a moment ago and says it is running. */
function dbWithAnAppThatIsUp(agentId) {
  return {
    getAgentByIdPublic(id) {
      if (id !== agentId) return null;
      return { id, lastHeartbeatAt: new Date().toISOString(), runtimeOnline: true };
    },
  };
}

/* =====================================================================
   1. THE ENTRY IS NOT BORN STALE
===================================================================== */
test('A QUESTION QUEUED FOR AN APP THAT IS UP IS NOT IMMEDIATELY STALE', async () => {
  const agentId = 'agt_queued_fresh';
  const db = dbWithAnAppThatIsUp(agentId);

  /* Deliberately not awaited: the visitor is waiting, and the question
     sits in the queue until the app collects it. */
  const asking = agentLink.ask(agentId, {
    text: 'how much is a margherita?',
    channel: 'website',
    conversationId: 'website:v1',
  }, { db, timeoutMs: 2000 });
  asking.catch(() => { /* this test is about the link, not the answer */ });

  const link = agentLink.snapshot().find(l => l.agentId === agentId);
  assert.ok(link, 'the question was accepted but no link was created to hold it');

  assert.ok(link.secondsSinceSeen < 60,
    `The link holding this question was created already ${link.secondsSinceSeen} seconds old. `
    + 'The sweeper removes anything not seen for ninety seconds and runs every twenty-five, so '
    + 'an entry born stale is destroyed on the next tick: the waiting question is rejected and '
    + 'the queue is thrown away. If the app collected the question first — which it usually '
    + 'did — the question reached the CRM and the ANSWER came back to an entry that no longer '
    + 'existed. That is exactly what the owner saw: the message recorded, no reply.');

  assert.strictEqual(link.queued, 1,
    'the question should be waiting in the queue for the app to collect');

  await asking.catch(() => {});
});

/* =====================================================================
   2. AND THE ANSWER STILL REACHES THE VISITOR
   ---------------------------------------------------------------------
   The whole round trip, through the queue: the question waits, the app
   collects it the way a short-polling app does, answers, and the
   visitor's promise resolves with that answer.
===================================================================== */
test('AND AN ANSWER COLLECTED FROM THE QUEUE REACHES THE VISITOR', async () => {
  const agentId = 'agt_round_trip';
  const db = dbWithAnAppThatIsUp(agentId);

  const asking = agentLink.ask(agentId, {
    text: 'are you open on sunday?',
    channel: 'website',
    conversationId: 'website:v2',
  }, { db, timeoutMs: 8000 });

  /* The app comes and collects, exactly as a nowait pull does. */
  const work = agentLink.takeQueued(agentId);
  assert.ok(work, 'the app had nothing to collect, so the question never reached the queue');
  assert.strictEqual(work.type, 'chat', `the app was handed a "${work.type}"`);
  assert.match(String(work.message), /sunday/i, 'the app was handed the wrong question');

  /* And answers it. */
  const delivered = agentLink.deliverReply(agentId, { id: work.id, reply: 'We are closed on Sunday.' });
  assert.strictEqual(delivered, true,
    'The answer was handed back and there was nothing waiting to receive it. This is the '
    + 'second half of what the owner reported: the question got through, the reply did not.');

  const out = await asking;
  assert.match(String(out.reply), /closed on Sunday/i,
    'the visitor did not get the answer the app gave');
});

/* =====================================================================
   3. AND A SWEEP DOES NOT DESTROY A QUESTION THAT IS STILL WAITING
   ---------------------------------------------------------------------
   The sweeper exists to let go of computers that have gone away
   without saying so, and it should keep doing that. What it must not
   do is tidy away a question that arrived a moment ago.
===================================================================== */
test('AND A SWEEP LEAVES A QUESTION THAT HAS ONLY JUST ARRIVED ALONE', async () => {
  const agentId = 'agt_sweep_safe';
  const db = dbWithAnAppThatIsUp(agentId);

  const asking = agentLink.ask(agentId, {
    text: 'do you deliver?',
    channel: 'website',
    conversationId: 'website:v3',
  }, { db, timeoutMs: 8000 });
  let rejected = null;
  asking.catch(err => { rejected = err; });

  /* Run the sweep the way the interval does. */
  agentLink.sweepOnce();
  await new Promise(r => setTimeout(r, 30));

  assert.strictEqual(rejected, null,
    `A sweep immediately after the question arrived threw it away: "${rejected && rejected.message}". `
    + 'The sweeper is for computers that have gone quiet, not for work that is seconds old.');

  const work = agentLink.takeQueued(agentId);
  assert.ok(work, 'the sweep removed the queued question even though nothing had gone wrong');
  agentLink.deliverReply(agentId, { id: work.id, reply: 'Free within 3 miles.' });
  const out = await asking;
  assert.match(String(out.reply), /3 miles/);
});
