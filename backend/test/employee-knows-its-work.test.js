/* =====================================================================
   employee-knows-its-work.test.js — "it says it does not have access"
   ---------------------------------------------------------------------
   THE OWNER'S REPORT: "When the Boss asks an AI employee how many calls
   it has made or what tasks it has completed, it must retrieve the
   actual information from the database and answer accurately instead of
   claiming it does not have access."

   THREE SEPARATE CAUSES, and only the first one was obvious.

   1. NO HISTORY, ONLY COUNTS. The employee knew how many calls it had
      taken and nothing about any of them. So "who called?" — the
      question that always follows "how many?" — was answered honestly
      with "I don't know", and to an owner looking at those very records
      on the next screen of the same app, that is indistinguishable from
      having no access at all.

   2. TWO DEFINITIONS OF "COMPLETED". The employee counted a job as
      finished if it had a reference or had said it was done. The
      Activity screen the owner is LOOKING AT while they ask counts a
      task as completed only once a person marked it so. Both were
      honestly counted and they disagreed, which is worse than not
      knowing — the owner cannot tell which number to trust.

   3. NO PERMISSION TO CLAIM THE FIGURES. The prompt said "if you are
      asked something you cannot know, say you do not know" and then
      handed over a block of statistics without ever saying they were
      the employee's OWN. A model that is unsure whether it may claim
      something hedges, because hedging is the safe answer. So it
      hedged, about its own work.

   WHAT IS TESTED HERE is the prompt the model is actually given, pulled
   out of a real runtime through a stand-in AI that records what it was
   asked. Not a copy of the prompt-building logic — the real thing.
===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');

const APP = path.join(__dirname, '..', '..', 'desktop-app');
const hasApp = fs.existsSync(path.join(APP, 'runtime-core', 'server-core.js'));
const when = hasApp ? test : (name) => test(name, { skip: 'desktop-app is not in this copy' }, () => {});

const RUNTIME_PORT = 4943;
const AI_PORT = 4942;
const DATA_DIR = path.join(os.tmpdir(), `knows-work-${process.pid}`);
const KNOWLEDGE = path.join(DATA_DIR, 'knowledge');

let aiMock, runtime;
/* Every system prompt the employee was given, so the test can read what
   it actually knew rather than what we hope it knew. */
const prompts = [];

function startAiMock() {
  aiMock = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => body += d);
    req.on('end', () => {
      if (/\/chat\/completions$/.test(req.url)) {
        try { prompts.push(JSON.parse(body)); } catch { /* raw */ }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
          choices: [{ message: { role: 'assistant', content: 'Two calls today.' } }],
          usage: { prompt_tokens: 40, completion_tokens: 8 },
        }));
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
  });
  return new Promise(r => aiMock.listen(AI_PORT, '127.0.0.1', r));
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

before(async () => {
  if (!hasApp) return;
  fs.mkdirSync(KNOWLEDGE, { recursive: true });
  fs.writeFileSync(path.join(KNOWLEDGE, 'menu.txt'), 'Margherita $11.50\n');
  await startAiMock();

  const { createRuntimeInstance } = require(path.join(APP, 'runtime-core', 'server-core.js'));
  runtime = createRuntimeInstance({
    name: 'Order Taker',
    role: 'orders',
    tone: 'friendly',
    instructions: 'Take pizza orders.',
    port: RUNTIME_PORT,
    knowledge_folder: KNOWLEDGE,
    data_dir: DATA_DIR,
    privacy_key: 'knows-work-privacy-key',
    agent_id: 'agt_knowswork',
    ai_endpoint: {
      provider: 'openai-compatible',
      base_url: `http://127.0.0.1:${AI_PORT}/v1`,
      api_key: 'sk-test',
      model: 'gpt-4o-mini',
    },
  }, () => {});
  await runtime.start();
  await sleep(500);
});

after(async () => {
  try { if (runtime && runtime.stop) await runtime.stop(); } catch { /* already down */ }
  if (aiMock) aiMock.close();
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch { /* gone */ }
});

function post(pathname, body) {
  return new Promise((resolve) => {
    const data = JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port: RUNTIME_PORT, path: pathname, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
    }, (res) => {
      let b = ''; res.on('data', d => b += d);
      res.on('end', () => { let p; try { p = JSON.parse(b); } catch { p = b; } resolve({ status: res.statusCode, body: p }); });
    });
    req.on('error', e => resolve({ status: 0, body: { error: e.message } }));
    req.write(data); req.end();
  });
}

/* Two calls and a message, pushed in exactly the way the platform
   pushes them during real calls. */
async function makeADaysWork() {
  await post('/voice-turn', {
    callId: 'kw_1', from: '+14155550111', who: 'customer', seq: 1,
    text: 'Hi, I would like two margheritas for delivery to 14 Oak Street',
  });
  await post('/voice-turn', {
    callId: 'kw_1', from: '+14155550111', who: 'agent', seq: 2,
    text: 'Two margheritas to 14 Oak Street. Can I take your name?',
  });
  await post('/record', {
    kind: 'order', reference: 'ORD-AB12X', callId: 'kw_1', source: 'AI_PHONE',
    details: { name: 'Dana', phone: '+14155550111', items: '2 margherita', task_complete: true },
  });
  await post('/voice-call-ended', { callId: 'kw_1', seconds: 95 });

  await post('/voice-turn', {
    callId: 'kw_2', from: '+14155550222', who: 'customer', seq: 1,
    text: 'What time do you close?',
  });
  await post('/voice-call-ended', { callId: 'kw_2', seconds: 20 });
}

when('the employee is handed its real figures, counted from the records', async () => {
  await makeADaysWork();

  const brief = runtime.getBriefing();
  assert.ok(brief, 'there must be a briefing at all');

  assert.strictEqual(brief.today.calls, 2,
    `the employee thinks it took ${brief.today.calls} calls today, not 2 — so it cannot answer `
    + 'the question the owner actually asks');
  assert.strictEqual(brief.today.callSeconds, 115,
    'the time spent on the phone does not add up, so "how long were you on calls" is unanswerable');
});

when('COMPLETED MEANS WHAT THE APP MEANS BY IT, not a second definition', async () => {
  /* The two numbers must come from the same place, or the employee
     contradicts the screen the owner is reading. */
  const { Crm, activityStateOf, hasOutcome, ACTIVITY } = require(path.join(APP, 'runtime-core', 'crm.js'));
  assert.ok(typeof activityStateOf === 'function' && typeof hasOutcome === 'function',
    'the app must export its own definitions of pending and completed');

  const brief = runtime.getBriefing();
  assert.strictEqual(typeof brief.today.completed, 'number',
    'the employee must know how many tasks were marked completed, or "what did you complete '
    + 'today" has no answer');
  assert.strictEqual(typeof brief.today.pending, 'number',
    'and how many are still waiting for someone');

  /* The order was captured with a reference, so it is an activity; no
     person has marked it done, so it is PENDING — exactly what the
     owner's Activity screen shows. The question "what have you
     completed" must therefore answer zero, not one. */
  assert.strictEqual(brief.today.pending, 1,
    `the order should be pending, like it is on the owner's screen (got ${brief.today.pending})`);
  assert.strictEqual(brief.today.completed, 0,
    'nothing has been marked complete by a person, so the employee must not claim it has');

  /* And the "nothing came of it" call is counted as exactly that,
     rather than inflating either figure. */
  assert.strictEqual(brief.today.noOutcome, 1,
    'the closing-time question produced nothing to act on and must be counted on its own');

  void Crm; void ACTIVITY;
});

when('the employee knows WHO called and what they wanted, not just how many', async () => {
  const brief = runtime.getBriefing();
  assert.ok(Array.isArray(brief.recentToday),
    'the employee must have the jobs themselves, or "who called?" is unanswerable');
  assert.ok(brief.recentToday.length >= 2,
    `expected both of today's calls in the history, got ${brief.recentToday.length}`);

  const theOrder = brief.recentToday.find(j => j.reference === 'ORD-AB12X');
  assert.ok(theOrder, 'the order taken on the call must be findable by the reference read out');
  assert.strictEqual(theOrder.channel, 'phone');
  assert.strictEqual(theOrder.state, 'pending',
    'its state must match what the owner sees on the Activity screen');
  assert.ok(theOrder.who && /Dana|4155550111/.test(theOrder.who),
    `the employee must know who it was: got "${theOrder.who}"`);
  assert.ok(theOrder.callSeconds > 0, 'and how long that call took');
});

when('ALL OF IT REACHES THE MODEL, in the prompt it is actually given', async () => {
  /* The figures existing is not the same as the model being told them.
     This drives the real question path and reads what the model was
     handed. */
  prompts.length = 0;
  /* Returns the reply itself, which on the stand-in AI is a fixed
     sentence. What matters is not the answer but what the model was
     given to answer FROM, read out of the recorded prompt below. */
  const answer = await runtime.askAboutWork('how many calls did you pick up today?');
  assert.ok(answer, `asking about work failed: ${JSON.stringify(answer)}`);

  assert.ok(prompts.length, 'the model was never called, so nothing can be asserted about it');
  const system = prompts[prompts.length - 1].messages.find(m => m.role === 'system').content;

  assert.match(system, /Phone calls answered: 2/,
    'the number of calls is not in the prompt the model was given');
  assert.match(system, /Tasks marked completed: 0/,
    'the completed-task figure is not in the prompt, so the model must guess or deflect');
  assert.match(system, /Tasks still pending/,
    'the pending figure is not in the prompt');
  assert.match(system, /ORD-AB12X/,
    'the job history is not in the prompt, so "who called?" cannot be answered');
  assert.match(system, /14 Oak Street|wanted:/,
    'what the caller actually wanted is not in the prompt');
});

when('IT IS TOLD THE RECORDS ARE ITS OWN, which is what stopped it deflecting', async () => {
  /* The cause that was easiest to miss. Everything it needed was
     already in the prompt; what was missing was permission to treat it
     as its own knowledge, next to an instruction to say "I don't know"
     when unsure. */
  prompts.length = 0;
  await runtime.askAboutWork('what tasks have you completed today?');
  const system = prompts[prompts.length - 1].messages.find(m => m.role === 'system').content;

  assert.match(system, /YOUR OWN RECORD OF YOUR OWN WORK/i,
    'the model is never told the figures are its own, so it hedges about its own work');

  /* =====================================================================
     THE REFUSALS ARE RULED OUT BY SHAPE, NOT BY ONE SENTENCE
     ---------------------------------------------------------------------
     This used to require the literal line "never tell the owner you do
     not have access", and that exact wording is what proved
     insufficient: the owner later reported the employee saying it "does
     not have permission to maintain records" — a claim about PERMISSION
     and record-KEEPING, which a rule about ACCESS never covered.

     A model will find the one phrasing a rule did not name. So the
     prompt now forbids the shape, and this checks for that instead of
     for a sentence.
  ===================================================================== */
  assert.match(system, /permission to keep, maintain or access records/i,
    'the prompt does not rule out "I do not have permission to maintain records", which is '
    + 'what the owner was actually told');
  assert.match(system, /no access to your call history/i,
    'nor the claim that it cannot see its own call history');
  assert.match(system, /cannot track, log or remember/i,
    'nor the claim that it cannot keep a record in the first place');

  assert.match(system, /call\s+history/i,
    'call history must be named, because that is what it claimed it could not see');
});

/* =====================================================================
   AND THE SHORTCUT THAT NEVER REACHED ANY OF IT
   ---------------------------------------------------------------------
   THE OWNER'S REPORT: asked how many calls it had answered today, the
   employee said it was "not keeping a record on this computer" and told
   them to turn on the permission in the app.

   Everything above was already working — the figures were counted, the
   history was built, the prompt carried both. None of it was ever
   reached. "How many calls did you answer today" is recognised as a
   question about the employee's own work and answered DIRECTLY from the
   records, without going near the model, because a fact should not be
   paraphrased by an AI. That shortcut read from the optional ledger — a
   separate file, off by default — and when it found nothing there it
   said so.

   And the permission it named DOES NOT EXIST. There is no such switch
   anywhere in the app: `ledger_enabled` is read in two places and set
   in none. The owner was sent to look for a control that was never
   built, to fix a problem they did not have.
===================================================================== */
when('THE OWNER ASKS HOW MANY CALLS, AND IS TOLD — from the records, not the model',
  async () => {
    await makeADaysWork();

    const reply = String(runtime.answerBusinessQuestion('how many calls did you answer today?'));

    assert.ok(!/permission/i.test(reply),
      'The employee answered a question about its own work with a claim about permissions. '
      + `It said: "${reply}"`);
    assert.ok(!/not keeping a record/i.test(reply),
      `The employee says it keeps no record while the records are on the screen beside it: `
      + `"${reply}"`);
    assert.ok(!/turn on|switch on/i.test(reply),
      'The employee told the owner to turn something on. There is no such control in the '
      + `app — it is a dead end the owner cannot act on: "${reply}"`);

    assert.match(reply, /\b2\b/,
      `the employee took two calls today and did not say so: "${reply}"`);
    assert.match(reply, /call/i, `the answer does not mention calls at all: "${reply}"`);
  });

when('and the figures it gives match the ones on the owner\'s own screen', async () => {
  /* An employee whose numbers disagree with the screen beside it is
     worse than one that says nothing, because the owner cannot tell
     which to trust. */
  await makeADaysWork();

  const screen = runtime.getBriefing().today;
  const reply = String(runtime.answerBusinessQuestion('how many calls today?'));

  assert.match(reply, new RegExp(`\\b${screen.calls}\\b`),
    `the Activity screen says ${screen.calls} calls and the employee said: "${reply}"`);
});

when('a quiet day is reported as a quiet day, not as a missing record', async () => {
  /* The old answer was indistinguishable from "I have no access". */
  const reply = String(runtime.answerBusinessQuestion('how many calls this month?'));
  assert.ok(!/permission|not keeping a record/i.test(reply), reply);
  assert.ok(reply.length > 5, `an empty answer tells the owner nothing: "${reply}"`);
});

when('the dead permission flag is gone from the answer path entirely', () => {
  /* Read the source, because the string is the thing being removed and
     a behaviour test can only prove it did not appear this time. */
  const fs = require('fs');
  const path = require('path');
  const core = fs.readFileSync(
    path.join(__dirname, '..', '..', 'desktop-app', 'runtime-core', 'server-core.js'), 'utf-8');

  assert.ok(!/you have not given me permission to save one on this computer/.test(core),
    'the answer that sends the owner looking for a control that does not exist is still here');
});
