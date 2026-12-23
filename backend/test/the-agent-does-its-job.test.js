/* =====================================================================
   the-agent-does-its-job.test.js — an employee, not an answering
   machine
   ---------------------------------------------------------------------
   THE OWNER, in their own words:

     "On the call the agent says I can't reach the business right now
      because the system isn't connected, and says to confirm the
      personal information for a callback to confirm the order. It's the
      agent's job to place the order. The priority of any message by the
      agent on any channel, voice or chat, is to successfully do its job
      for its role — for an order taker, successfully place the order
      and confirm it in the system with the notification; the same for a
      complaint taker — and update the business system accordingly,
      truly, in real."

   Two separate things were wrong, and I had written both.

   ONE — THE WORDS. When a single document lookup failed, the agent was
   instructed, in so many words, to apologise, take a message and
   promise a call back. One lookup failing is narrow; that instruction
   turned it into the end of the conversation. It also handed the caller
   an internal detail — "their computer is not connected" — which means
   nothing to them and sounds as though the business is broken.

   TWO — AND THE DEED, WHICH IS WORSE. An order taken while the owner's
   laptop was shut was saved on this platform and pushed to a computer
   that was not listening. The push answered "offline" and that was the
   end of it: nothing ever delivered it. The caller was told out loud
   that their order was placed, the platform had it, and the business
   did not. The owner's Orders screen was simply missing a customer.

   So the job must be done, and what was done must arrive.
===================================================================== */
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

/* Its own database, set before anything reads the setting — db.js
   resolves the path once, at require time. */
const OWN_DB = path.join(os.tmpdir(), `does-its-job-${process.pid}.json`);
process.env.DB_FILE = OWN_DB;

const db = require('../db');
const agentLink = require('../agent-link');
const tools = require('../voice/tools');

after(() => {
  try { fs.unlinkSync(OWN_DB); } catch { /* never created */ }
  try { agentLink.stopSweeper(); } catch { /* not started */ }
});

/* =====================================================================
   1. THE WORDS
===================================================================== */
test('A FAILED LOOKUP NEVER BECOMES "I cannot reach the business"', async () => {
  const AGENT = { id: 'ag_job_1', name: 'Maria', company: "Joe's Pizza", role: 'orders' };
  const CALL = { call_id: 'call_job_1', caller_number: '+14155551212',
    business_id: 'biz_1', agent_id: 'ag_job_1' };

  /* No link, no reachable address: the lookup cannot succeed. This is
     the exact situation the owner was in. */
  const out = await tools.runTool({
    name: 'get_business_info',
    args: { question: 'Do you deliver to Oak Street?' },
    call: CALL, agent: AGENT, conn: null, db,
  }).catch(err => ({ error: String(err && err.message) }));

  const said = JSON.stringify(out);

  /* THE OLD SENTENCES, BY NAME.
     ------------------------------------------------------------------
     An earlier version of this test banned the words "system" and
     "computer" from the instruction altogether — and failed on the
     instruction that FORBIDS the agent from saying them. Banning a
     word wherever it appears cannot tell an order from a prohibition.
     So what is checked is the instruction that was actually wrong. */
  assert.ok(!/cannot be reached right now/i.test(said),
    `the agent is still told to say the business cannot be reached: ${said}`);
  assert.ok(!/their computer is not connected/i.test(said),
    'The agent is told to explain an internal detail to a customer. They do not know what a '
    + 'computer has to do with ordering a pizza, and it sounds as though the business is '
    + `broken. It was told: ${said}`);
  assert.ok(!/offer to take a message/i.test(said),
    `the agent is told to take a message instead of doing its job: ${said}`);
  assert.ok(!/say someone will call them back/i.test(said),
    'The agent is told to promise a call back because ONE detail could not be looked up. '
    + 'That turns an employee into an answering machine, and it is the owner\'s report word '
    + `for word. It was told: ${said}`);

  /* And told plainly not to go anywhere near the machinery. */
  assert.match(said, /Do NOT mention systems/,
    'nothing forbids the agent from explaining our plumbing to a customer, and left to '
    + 'itself that is exactly what a model does when a tool fails');
  assert.match(said, /Do NOT offer a call back/,
    'the call back must be forbidden explicitly; it is the single most likely thing for a '
    + 'model to improvise here');

  /* And told, positively, to carry on. A prohibition on its own leaves
     a model to invent its own way out, which is how this started. */
  assert.match(said, /CARRY ON WITH THE JOB|carry on with the job/,
    'the agent is told what NOT to say and not what to do, so it will improvise — and what '
    + 'it improvises is an apology and a call back');
  assert.match(said, /reference/i,
    'the agent must still give the caller their reference, which is the proof to them that '
    + 'the job was done');
  assert.match(said, /[Nn]ever invent a price/,
    'carrying on must not mean guessing: the one thing it could not look up is still the one '
    + 'thing it must not make up');
});

/* =====================================================================
   2. AND THE DEED — THE ORDER ARRIVES, EVEN IF THE LAPTOP IS SHUT
===================================================================== */
test('AN ORDER TAKEN WHILE THE COMPUTER IS OFF IS STILL DELIVERED TO IT', async () => {
  const owner = await db.createUser({
    email: `job${Date.now()}@example.com`, passwordHash: 'x', name: 'Joe', company: "Joe's",
  });
  const agent = await db.createAgent(owner.id, { name: 'Maria', role: 'orders' });

  const CALL = { call_id: `call_off_${Date.now()}`, caller_number: '+14155551212',
    business_id: owner.id, agent_id: agent.id };
  await db.saveCallRecord(CALL);

  assert.strictEqual(agentLink.isOnline(agent.id), false,
    'this test is about a computer that is NOT listening; something has it online');

  /* The caller orders. The agent does its job. */
  const out = await tools.runTool({
    name: 'create_order',
    args: { items: '2 margherita, 1 garlic bread', name: 'Dana',
      phone: '+14155551212', address: '14 Oak Street' },
    call: CALL, agent: { id: agent.id, name: 'Maria', role: 'orders' }, conn: null, db,
  });

  assert.ok(out && (out.recorded || out.reference),
    `the order was not recorded at all: ${JSON.stringify(out)}`);
  const reference = out.reference;
  assert.ok(reference, 'the caller must be given a reference, or they have nothing to quote');

  /* THE PLATFORM HAS IT. */
  const saved = await db.getCallRecord(CALL.call_id);
  assert.ok(saved && saved.order_id === reference,
    `the platform's own copy does not carry the order: ${JSON.stringify(saved)}`);

  /* AND IT IS WAITING FOR THE BUSINESS'S COMPUTER, rather than gone. */
  const waiting = db.pendingAgentDeliveries(agent.id);
  const record = waiting.find(w => w.kind === 'record');
  assert.ok(record,
    'The order was taken, the caller was told it was placed, and NOTHING is waiting to be '
    + 'delivered to the business. Their computer was not listening, the push answered '
    + '"offline", and that was the end of it. The owner\'s Orders screen will never show '
    + `this customer. Waiting: ${JSON.stringify(waiting)}`);
  assert.strictEqual(record.payload.reference, reference,
    'what is waiting does not carry the reference the caller was read out');
  assert.match(JSON.stringify(record.payload.details), /Oak Street/,
    'what is waiting does not carry what the customer actually ordered');
});

test('and it is handed over the moment the computer comes back', async () => {
  const owner = await db.createUser({
    email: `job2${Date.now()}@example.com`, passwordHash: 'x', name: 'Joe', company: "Joe's",
  });
  const agent = await db.createAgent(owner.id, { name: 'Maria', role: 'orders' });

  await db.queueAgentDelivery(agent.id, {
    kind: 'record',
    payload: { kind: 'order', reference: 'ORD-WAITING', details: { items: '1 calzone' },
      source: 'AI_PHONE' },
  });

  /* The app opens its line and asks for work, exactly as it does on
     starting up. */
  /* The app opens its line, takes the work, and ACKNOWLEDGES it —
     which is what tells the platform it is safe to forget. */
  const collected = [];
  const poll = (async () => {
    for (let i = 0; i < 6 && !collected.length; i += 1) {
      const work = await agentLink.waitForWork(agent.id, { machineId: 'laptop-1' });
      if (!work) continue;
      collected.push(work);
      agentLink.deliverReply(agent.id, { id: work.id, reply: 'ok' });
    }
  })();

  /* Give the poll a moment to register as online, then flush. */
  await new Promise(r => setTimeout(r, 150));
  const sent = await agentLink.flushPending(db, agent.id);
  await Promise.race([poll, new Promise(r => setTimeout(r, 2000))]);

  assert.ok(sent >= 1,
    'the computer came back and nothing was handed over, so the order stays on the platform '
    + 'for ever and the business never sees it');
  assert.ok(collected.some(w => w.kind === 'record'
    && w.payload && w.payload.reference === 'ORD-WAITING'),
  `the order was not what arrived: ${JSON.stringify(collected)}`);

  /* And it is not delivered twice, which would double an order. */
  const left = db.pendingAgentDeliveries(agent.id);
  assert.strictEqual(left.length, 0,
    `the handover was not cleared, so this order will arrive again: ${JSON.stringify(left)}`);
});

test('a delivery is only forgotten once it has actually been taken', async () => {
  /* A computer that drops off mid-handover must get the order again
     rather than lose it. */
  const owner = await db.createUser({
    email: `job3${Date.now()}@example.com`, passwordHash: 'x', name: 'Joe', company: "Joe's",
  });
  const agent = await db.createAgent(owner.id, { name: 'Maria', role: 'orders' });

  await db.queueAgentDelivery(agent.id, {
    kind: 'record', payload: { kind: 'order', reference: 'ORD-STUCK', details: {} },
  });

  /* Nobody is listening, so nothing can be handed over. */
  const sent = await agentLink.flushPending(db, agent.id);
  assert.strictEqual(sent, 0, 'something was "delivered" to a computer that is not there');

  const left = db.pendingAgentDeliveries(agent.id);
  assert.strictEqual(left.length, 1,
    'the order was dropped from the queue without ever being delivered, which is the fault '
    + 'this whole queue exists to prevent');
});

/* =====================================================================
   3. AND THE PLATFORM SIDE RECORDS IT AS DONE
===================================================================== */
test('the order is written into the business record with a reference, not left as a message',
  async () => {
    const owner = await db.createUser({
      email: `job4${Date.now()}@example.com`, passwordHash: 'x', name: 'Joe', company: "Joe's",
    });
    const agent = await db.createAgent(owner.id, { name: 'Maria', role: 'orders' });
    const CALL = { call_id: `call_done_${Date.now()}`, caller_number: '+14155559999',
      business_id: owner.id, agent_id: agent.id };
    await db.saveCallRecord(CALL);

    const out = await tools.runTool({
      name: 'create_order',
      args: { items: '1 quattro formaggi', name: 'Sam', phone: '+14155559999' },
      call: CALL, agent: { id: agent.id, name: 'Maria', role: 'orders' }, conn: null, db,
    });

    const events = db.getIntegrationEvents(agent.id, owner.id, 20) || [];
    const created = events.find(e => /order_created/.test(e.type || ''));
    assert.ok(created,
      'nothing in the business\'s own record says an order was taken, so there is no trail '
      + `at all: ${JSON.stringify(events.slice(0, 3))}`);
    assert.match(created.detail || '', new RegExp(out.reference),
      'the event does not name the reference the caller was given');
  });

/* =====================================================================
   4. AND THE SAME PRIORITY ON EVERY CHANNEL
   ---------------------------------------------------------------------
   THE OWNER: "the priority of any message by the agent on ANY channel,
   any conversation, either voice or chat, is to successfully do its job
   for its role."

   The phone brief now says this first. A chat had no equivalent, so the
   same employee was told to finish the job out loud and left to infer
   it in writing — and what a model infers when it meets an obstacle is
   an apology and an offer to pass the message on.
===================================================================== */
test('THE JOB COMES FIRST ON A CALL', () => {
  const { buildRoleBrief } = require('../voice/role-brief');

  for (const role of ['orders', 'complaint', 'appointment']) {
    const brief = buildRoleBrief(role, 'call_x');
    assert.match(brief, /IS THE POINT OF THE CALL/,
      `the ${role} brief never says that finishing the job is the point, so a model meeting `
      + 'any obstacle improvises its way out — and what it improvises is a call back');
    assert.match(brief, /not a message service/i,
      `the ${role} brief does not rule out behaving like a message service`);
    assert.match(brief, /do not promise that\s*\n?\s*someone will call back|someone will call back/i,
      `the ${role} brief does not forbid the promise the owner actually heard`);
    assert.match(brief, /Never\s*\n?\s*mention systems, computers or connections/i,
      `the ${role} brief lets the agent explain our plumbing to a customer`);
  }
});

test('AND ON A CHAT, which is the same employee', () => {
  const { buildConductSection } = require('../../desktop-app/runtime-core/roles/conduct');

  for (const role of ['orders', 'complaint', 'support']) {
    const brief = buildConductSection(role, 'conv_x');
    assert.match(brief, /IS THE POINT OF THIS CONVERSATION/,
      `a ${role} chat never says that finishing the job is the point`);
    assert.match(brief, /not a message service/i,
      `a ${role} chat does not rule out behaving like a message service`);
    assert.match(brief, /Never mention systems, computers or connections/i,
      `a ${role} chat lets the agent explain our plumbing to a customer`);
  }
});

/* =====================================================================
   5. AND IT READS THE DOCUMENTS BEFORE IT ANSWERS
   ---------------------------------------------------------------------
   THE OWNER'S REPORT: "the AI agent does not read the documents — when
   on a call I asked what pizza do you have, it does not answer
   properly. The priority is that whenever any query comes, the agent
   first has to look into the documents."

   The instruction that was there said: never invent anything, always
   look prices up. That is a prohibition on lying, and a model does not
   experience "what pizza do you have?" as lying. It knows what pizzas
   are. So it answers warmly and generally — "we have a range of classic
   pizzas" — without calling the lookup at all, and without believing it
   has broken any rule it was given.

   A prohibition is not an instruction to look something up.
===================================================================== */
test('THE AGENT IS TOLD TO LOOK IT UP FIRST, not merely not to lie', () => {
  const AGENT = { id: 'ag_docs', name: 'Maria', company: "Joe's Pizza", role: 'orders' };
  const CALL = { call_id: 'call_docs', caller_number: '+14155551212',
    business_id: 'biz', agent_id: 'ag_docs' };
  const brief = tools.buildInstructions(AGENT, null, CALL);

  assert.match(brief, /LOOK IT UP BEFORE YOU ANSWER/,
    'nothing tells the agent that looking it up is the FIRST thing it does');
  assert.match(brief, /THIS IS YOUR FIRST STEP, EVERY TIME/,
    'the lookup is offered as good practice rather than required, so a model that feels '
    + 'confident will skip it');

  /* The question the owner actually asked has to be in there by name.
     "Always look up prices" does not read as covering "what do you
     have?", and that is the gap the owner fell into. */
  assert.match(brief, /what is on the menu/i,
    'the brief never names a "what do you have?" question, which is the one the owner asked '
    + 'and the one most likely to be answered from the model\'s own head');
  assert.match(brief, /what kinds do you do/i,
    'the same question in its other common wording is not covered');

  assert.match(brief, /THAT IS NOT\s*\n?\s*WHAT YOU WERE ASKED/,
    'nothing addresses the actual reason a model skips the lookup: it genuinely knows what '
    + 'pizzas are, so answering feels like knowledge rather than invention');
  assert.match(brief, /never describe what\s*\n?\s*a business "typically" offers/,
    'the generic-sounding answer is the failure mode and must be named');

  /* And the old deferral must not have survived inside this section. */
  assert.ok(!/take their number, and tell them the business will\s*\n?\s*confirm it/.test(brief),
    'a failed lookup still ends with taking a number instead of finishing the job');
});

test('and the lookup is offered to every role, on every call', () => {
  for (const role of ['orders', 'complaint', 'appointment', 'support', 'custom']) {
    const toolsFor = tools.buildToolsFor({ id: 'a', name: 'M', role }, null);
    const names = toolsFor.map(t => t.name);
    assert.ok(names.includes('get_business_info'),
      `a ${role} agent is not given the document lookup at all, so it cannot read the `
      + `documents however it is instructed. It has: ${names.join(', ')}`);
  }
});

test('AND THE CHAT SIDE ANSWERS FROM THE DOCUMENTS TOO, not from what it knows', () => {
  /* The same employee. On a chat the documents are fetched for every
     message, so the looking-up is done — what was missing is the
     instruction to prefer them over what the model already knows. */
  const path = require('path');
  const fs = require('fs');
  const core = fs.readFileSync(
    path.join(__dirname, '..', '..', 'desktop-app', 'runtime-core', 'server-core.js'), 'utf-8');

  assert.match(core, /You were asked what THIS business has/,
    'a chat never tells the agent that general knowledge is not an answer');
  assert.match(core, /never describe what such a `\s*\n?\s*\+ `business "typically" offers|typically" offers/,
    'the generic-sounding answer is not ruled out on the chat side');
  assert.ok(!/offer to connect them with a human — do not make up policy/.test(core),
    'a chat still offers to fetch a person whenever the documents fall short, which stops '
    + 'the order being taken over one missing detail');
});
