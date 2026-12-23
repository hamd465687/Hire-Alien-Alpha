/* =====================================================================
   employee-knows-its-own-figures.test.js
   ---------------------------------------------------------------------
   THE OWNER'S REPORT, for at least the third time: "in the talk to your
   employee conversation when asked like how many calls handled today or
   when asked about other updates the agent reply back that it has not
   access i repeat many times the agent must have 100 percent access to
   it's own stats 100 percent ... similarly when asked how many chats
   come in through meta and how many of them are closed successfully the
   agent should look back into its stats and reply back with the correct
   answer, same for all other questions like this."

   WHY IT KEPT COMING BACK, AND IT IS NOT THE PROMPT WORDING

   Two separate causes, and previous rounds only ever addressed the
   second one.

   1. A KEYWORD GATE DECIDED WHETHER THE FIGURES EXISTED AT ALL.

      looksLikeBossQuestion() required one phrase from a list of ways to
      ask AND one word from a list of things to ask about. That list
      held "order, lead, booking, call, message, conversation, customer,
      capture, today, this week, so far".

      It does not hold "chats". It does not hold "meta", "WhatsApp",
      "Instagram", "closed", "completed", "successfully" or "updates".
      So the owner's own example question — "how many chats come in
      through meta and how many of them are closed successfully" —
      failed the gate and was never answered from the records at all.

      A gate built from a word list cannot cover the ways a person
      actually asks. There will always be a next word.

   2. THE FIGURE THE OWNER ASKED FOR WAS NOT IN THE BRIEFING EITHER.

      Having failed the gate, the question went to the model with the
      manager briefing. That briefing carried per-channel CONVERSATION
      COUNTS and nothing else per channel — no completed, no pending,
      no breakdown of what came of them. So "how many of them are
      closed successfully" had no answer in front of the model, and a
      model with no figure says it does not have access. It was telling
      the truth. The access really was missing.

   WHAT THIS PROVES, with the real runtime and a real CRM file:
     - the owner's exact questions all reach the records;
     - every per-channel and per-outcome figure is in the briefing,
       correct, and labelled so it can be read off;
     - "Meta" is understood as WhatsApp, Instagram and Messenger
       together, because that is what the owner means by it;
     - the deterministic answer names the number actually asked for,
       not a canned summary that happens to contain it;
     - nothing can make the employee claim it has no access to its own
       figures.
===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');

const APP = path.join(__dirname, '..', '..', 'desktop-app', 'runtime-core');
const { createRuntimeInstance } = require(path.join(APP, 'server-core'));

const RUNTIME_PORT = 4991;
const AI_PORT = 4992;
const DATA_DIR = path.join(os.tmpdir(), `emp-figures-${process.pid}`);
const KNOWLEDGE = path.join(DATA_DIR, 'knowledge');
const AGENT_ID = 'agt_figures';

let aiMock, runtime;
/* Every system prompt the runtime actually sent, so the test reads what
   the model read rather than a tidied-up version of it. */
const promptsSent = [];

function startAiMock() {
  aiMock = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      if (/\/chat\/completions$/.test(req.url)) {
        try {
          const parsed = JSON.parse(body);
          const sys = (parsed.messages || []).find(m => m.role === 'system');
          if (sys) promptsSent.push(sys.content);
        } catch { /* a malformed body is its own failure elsewhere */ }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
          choices: [{ message: { role: 'assistant', content: 'Noted.' } }],
          usage: { prompt_tokens: 10, completion_tokens: 2 },
        }));
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
  });
  return new Promise(r => aiMock.listen(AI_PORT, '127.0.0.1', r));
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const now = () => new Date().toISOString();

/* =====================================================================
   A DAY'S WORK, WITH EVERY FIGURE KNOWN IN ADVANCE
   ---------------------------------------------------------------------
   Written straight into the CRM file before the runtime starts, which
   is how a real day of work looks to it after a restart.

        phone      4 calls   | 3 with an outcome, 1 of those completed
        instagram  3 chats   | 2 with an outcome, 1 of those completed
        whatsapp   2 chats   | 1 with an outcome, completed
        messenger  1 chat    | nothing came of it
        website    2 chats   | 1 with an outcome, still pending

   So: 12 conversations. Meta (WhatsApp + Instagram + Messenger) = 6
   chats, of which 2 are completed. Those are the numbers the owner
   asked for by name.
===================================================================== */
const EXPECTED = {
  conversations: 12,
  calls: 4,
  callSeconds: 95 + 130 + 60 + 45,
  meta: { conversations: 6, completed: 2, pending: 1 },
  instagram: { conversations: 3, completed: 1, pending: 1 },
  whatsapp: { conversations: 2, completed: 1, pending: 0 },
  messenger: { conversations: 1, completed: 0, pending: 0 },
  website: { conversations: 2, completed: 0, pending: 1 },
  phone: { conversations: 4, completed: 1, pending: 2 },
};

function record(over) {
  return {
    id: 'rec_' + Math.random().toString(36).slice(2, 10),
    channel: 'website',
    from: null,
    callId: null,
    kind: 'enquiry',
    customer: { name: null, phone: null, email: null },
    intent: null,
    status: 'in_progress',
    priority: 'normal',
    action: 'Read it',
    reference: null,
    details: {},
    notes: [],
    transcript: [{ who: 'customer', text: 'hello', at: now() }],
    live: false,
    createdAt: now(),
    lastSeenAt: now(),
    ...over,
  };
}

function seedADaysWork() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const rows = [];

  const callLengths = [95, 130, 60, 45];
  callLengths.forEach((secs, i) => {
    rows.push(record({
      id: `rec_call_${i}`,
      key: `call:call_${i}`,
      channel: 'phone',
      callId: `call_${i}`,
      from: `+1415555010${i}`,
      customer: { name: null, phone: `+1415555010${i}`, email: null },
      callSeconds: secs,
      kind: i < 3 ? 'order' : 'enquiry',
      /* Three of the four produced an order the kitchen can act on. */
      reference: i < 3 ? `ORD-70${i}` : null,
      details: i < 3 ? { items: ['margherita'] } : {},
      ...(i === 0 ? { completedAt: now(), completedBy: 'the business', status: 'done' } : {}),
    }));
  });

  const chats = [
    { channel: 'instagram', outcome: true, completed: true },
    { channel: 'instagram', outcome: true, completed: false },
    { channel: 'instagram', outcome: false, completed: false },
    { channel: 'whatsapp', outcome: true, completed: true },
    { channel: 'whatsapp', outcome: false, completed: false },
    { channel: 'messenger', outcome: false, completed: false },
    { channel: 'website', outcome: true, completed: false },
    { channel: 'website', outcome: false, completed: false },
  ];
  chats.forEach((c, i) => {
    rows.push(record({
      id: `rec_chat_${i}`,
      key: `${c.channel}:+9230012345${i}`,
      channel: c.channel,
      from: `+9230012345${i}`,
      customer: { name: null, phone: `+9230012345${i}`, email: null },
      kind: c.outcome ? 'order' : 'enquiry',
      reference: c.outcome ? `ORD-80${i}` : null,
      details: c.outcome ? { items: ['pepperoni'] } : {},
      ...(c.completed ? { completedAt: now(), completedBy: 'the business', status: 'done' } : {}),
    }));
  });

  fs.writeFileSync(path.join(DATA_DIR, `crm-${AGENT_ID}.json`),
    JSON.stringify({ version: 1, records: rows }, null, 2), 'utf-8');
}

before(async () => {
  fs.mkdirSync(KNOWLEDGE, { recursive: true });
  fs.writeFileSync(path.join(KNOWLEDGE, 'menu.txt'), 'Margherita 11.50\n');
  seedADaysWork();
  await startAiMock();
  runtime = createRuntimeInstance({
    name: 'Maria',
    company: "Joe's Pizza",
    role: 'orders',
    tone: 'friendly',
    instructions: 'Take pizza orders.',
    port: RUNTIME_PORT,
    knowledge_folder: KNOWLEDGE,
    data_dir: DATA_DIR,
    privacy_key: 'emp-figures-key',
    agent_id: AGENT_ID,
    ai_endpoint: {
      provider: 'openai-compatible',
      base_url: `http://127.0.0.1:${AI_PORT}/v1`,
      api_key: 'sk-test',
      model: 'gpt-6.1-sol',
    },
  }, () => {});
  await runtime.start();
  await sleep(600);
});

after(async () => {
  try { if (runtime && runtime.stop) await runtime.stop(); } catch { /* already down */ }
  if (aiMock) aiMock.close();
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch { /* gone */ }
});

/* =====================================================================
   1. THE OWNER'S OWN QUESTIONS REACH THE RECORDS
===================================================================== */
const THE_OWNERS_QUESTIONS = [
  'how many calls did the agent answer today',
  'how many calls handled today',
  'how many chats come in through meta and how many of them are closed successfully',
  'how many chats came through instagram today',
  'how many whatsapp messages did you get today',
  'how many of them are closed successfully',
  'how many website chats this week',
  'any updates',
  'what updates do you have for me',
  'how many orders are still pending',
  'how many did you complete today',
  'how long were you on the phone today',
  'give me my numbers',
  'how are we doing today',
  /* The short follow-ups an owner actually types, where the ONLY thing
     naming the subject is the channel or the word "chats". Added after
     mutation showed that deleting the channel words from the word list
     broke nothing: every question above happened to carry a second
     qualifying word, so the channels themselves were never the thing
     being tested. */
  'what about instagram',
  'anything on whatsapp',
  'how are the chats looking',
  'and meta?',
];

test('EVERY ONE OF THE OWNER\'S QUESTIONS IS RECOGNISED AS BEING ABOUT ITS OWN WORK', () => {
  const missed = THE_OWNERS_QUESTIONS.filter(q => !runtime.looksLikeBossQuestion(q));
  assert.deepStrictEqual(missed, [],
    'These questions were not recognised as being about the employee\'s own work, so they were '
    + 'never answered from the records. The gate is a list of words, and the owner\'s own '
    + `example question is not on it: ${missed.join(' | ')}`);
});

test('and a real customer question is still NOT treated as the boss asking', () => {
  /* The other direction. If this gate opens for everything, a customer
     asking "how much is a large pizza" gets a report on today's takings
     instead of a price. */
  const customerQuestions = [
    'how much is a large pepperoni',
    'can i order two pizzas',
    'do you deliver to shadman',
    "what's the price of the quattro formaggi",
    'is there a vegetarian option',
    'how much does delivery cost',
  ];
  const wrong = customerQuestions.filter(q => runtime.looksLikeBossQuestion(q));
  assert.deepStrictEqual(wrong, [],
    `a customer asking these would be read a report of the day's figures: ${wrong.join(' | ')}`);
});

/* =====================================================================
   2. THE ANSWER NAMES THE NUMBER THAT WAS ASKED FOR
===================================================================== */
test('"HOW MANY CHATS CAME IN THROUGH META, AND HOW MANY CLOSED SUCCESSFULLY"', () => {
  const reply = runtime.answerBusinessQuestion(
    'how many chats come in through meta and how many of them are closed successfully');

  assert.match(reply, /\b6\b/,
    `The owner's own example question. Meta means WhatsApp, Instagram and Messenger together: `
    + `${EXPECTED.meta.conversations} chats. The reply does not contain that number: "${reply}"`);
  assert.match(reply, /\b2\b/,
    `Two of those six were marked completed, and the owner asked for exactly that. "${reply}"`);
  assert.match(reply, /meta|whatsapp|instagram|messenger/i,
    `the reply does not say which channels it counted, so the owner cannot check it: "${reply}"`);
});

test('"HOW MANY CALLS DID YOU ANSWER TODAY"', () => {
  const reply = runtime.answerBusinessQuestion('how many calls did the agent answer today');
  assert.match(reply, /\b4\b/, `four calls were answered today and the reply says: "${reply}"`);
});

test('one channel on its own', () => {
  const ig = runtime.answerBusinessQuestion('how many chats came through instagram today');
  assert.match(ig, /\b3\b/, `three Instagram chats; got: "${ig}"`);
  assert.ok(!/\b12\b/.test(ig),
    `asked about Instagram and told the total for every channel instead: "${ig}"`);

  const wa = runtime.answerBusinessQuestion('how many whatsapp messages did you get today');
  assert.match(wa, /\b2\b/, `two WhatsApp conversations; got: "${wa}"`);

  const web = runtime.answerBusinessQuestion('how many website chats today');
  assert.match(web, /\b2\b/, `two website chats; got: "${web}"`);
});

test('time on the phone', () => {
  const reply = runtime.answerBusinessQuestion('how long were you on the phone today');
  /* 330 seconds — five and a half minutes. Either wording is right; a
     figure that is neither is not. */
  assert.match(reply, /\b(5|6|330)\b/,
    `four calls totalling ${EXPECTED.callSeconds} seconds. Got: "${reply}"`);
});

test('and an unrecognised question still gets the full picture, never a refusal', () => {
  /* The important half of the design: when the specific metric is not
     one this function knows, it must fall back to everything it has.
     An employee that says "I cannot answer that" about its own work is
     the entire complaint. */
  const reply = runtime.answerBusinessQuestion('how did the shift go then');
  assert.ok(reply && reply.length > 20, `an empty answer: "${reply}"`);
  assert.ok(!/do not have|don't have|no access|not able to|cannot tell|unable/i.test(reply),
    `the records path itself produced a refusal: "${reply}"`);
  assert.match(reply, /\b12\b|\b4\b/,
    `the fallback does not carry the day's figures at all: "${reply}"`);
});

/* =====================================================================
   3. AND THE MODEL'S OWN BRIEFING HOLDS EVERY FIGURE
   ---------------------------------------------------------------------
   The deterministic path above answers the questions it recognises. The
   model answers everything else, and it can only answer what is in
   front of it. Previous rounds proved the CONVERSATION counts were
   there; the owner asked for closures per channel, which were not.
===================================================================== */
test('THE BRIEFING CARRIES EVERY CHANNEL BROKEN DOWN BY OUTCOME', async () => {
  promptsSent.length = 0;
  await runtime.askAboutWork('what happened on each channel today?');
  await sleep(100);

  assert.ok(promptsSent.length, 'the runtime sent no system prompt at all');
  const prompt = promptsSent[promptsSent.length - 1];

  for (const [channel, want] of Object.entries(EXPECTED)) {
    if (channel === 'conversations' || channel === 'calls' || channel === 'callSeconds') continue;
    /* One line per channel holding all three figures, so the model
       reads them off together rather than assembling them from three
       places and getting it wrong. */
    const line = prompt.split('\n').find(l => new RegExp(`\\b${channel}\\b`, 'i').test(l)
      && /\bin\b/.test(l) && /completed/i.test(l));
    assert.ok(line,
      `The briefing has no line giving ${channel} broken down by outcome. The owner asked how `
      + 'many chats came in on a channel and how many closed successfully; with no such line '
      + 'the model has no figure and says it has no access — which is true.');
    assert.ok(new RegExp(`\\b${want.conversations}\\b`).test(line),
      `the ${channel} line does not hold the right number in (${want.conversations}): "${line}"`);
    assert.ok(new RegExp(`\\b${want.completed}\\b`).test(line),
      `the ${channel} line does not hold the right number completed (${want.completed}): "${line}"`);
  }
});

test('and it says in so many words that Meta means those three channels', async () => {
  promptsSent.length = 0;
  await runtime.askAboutWork('how many meta chats today?');
  await sleep(100);
  const prompt = promptsSent[promptsSent.length - 1];

  const metaLine = prompt.split('\n').find(l => /meta/i.test(l));
  assert.ok(metaLine,
    'The briefing never mentions "Meta". The owner uses that word for WhatsApp, Instagram and '
    + 'Messenger together, and a model that has never been told so either guesses or refuses.');
  assert.match(metaLine, /whatsapp/i, `"Meta" is not spelled out: "${metaLine}"`);
  assert.match(metaLine, /instagram/i, `"Meta" is not spelled out: "${metaLine}"`);
  assert.match(metaLine, /messenger/i, `"Meta" is not spelled out: "${metaLine}"`);
});

test('the briefing forbids claiming no access to its OWN figures', async () => {
  promptsSent.length = 0;
  await runtime.askAboutWork('anything to report?');
  await sleep(100);
  const prompt = promptsSent[promptsSent.length - 1];

  assert.match(prompt, /never|not/i, 'the briefing has no instruction section at all');
  assert.ok(/no access|don.t have access|do not have access|cannot see|no permission|not keeping a record/i.test(prompt),
    'The briefing never names the exact sentences the owner keeps being given — "I don\'t have '
    + 'access", "I\'m not keeping a record". A rule about hedging in general has not stopped '
    + 'those particular sentences three releases running, so they are ruled out by name.');
});

test('every window the owner asks about is in the briefing, zeros included', async () => {
  promptsSent.length = 0;
  await runtime.askAboutWork('how was yesterday compared with today?');
  await sleep(100);
  const prompt = promptsSent[promptsSent.length - 1];

  /* Each window is a LABELLED BLOCK with figures under it, not merely
     the word appearing somewhere in the prompt. Found by mutation:
     deleting the whole "Yesterday" block broke nothing, because the
     word "yesterday" occurs elsewhere in the instructions — so the
     test was passing on prose while the figures were gone. */
  const windows = {
    'TODAY (since midnight)': 12,
    Yesterday: 0,
    'Over the last 7 days': 12,
    'Over the last 30 days': 12,
    'Since this employee was first set up': 12,
  };
  for (const [label, conversations] of Object.entries(windows)) {
    const at = prompt.indexOf(`- ${label}:`);
    assert.ok(at >= 0,
      `the briefing has no block headed "- ${label}:", so that question cannot be answered `
      + 'from figures and the model either guesses or says it has no access');
    const block = prompt.slice(at, at + 1200);
    assert.match(block, new RegExp(`Conversations: ${conversations}\\b`),
      `the "${label}" block does not report ${conversations} conversations. Its figures are `
      + `either missing or counted over the wrong window.`);
  }
});
