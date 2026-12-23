/* =====================================================================
   agent-link.js — how a message reaches an AI employee behind a router
   ---------------------------------------------------------------------
   THE PROBLEM THIS EXISTS TO SOLVE

   A business connected WhatsApp. The dashboard said Connected. Meta
   genuinely delivered every message to this server. Then nothing
   happened, and the owner messaged their own number over and over
   wondering what was broken.

   The agent runs on the owner's own computer — that is the whole
   privacy promise, and it is not negotiable. So to answer a message,
   this server had to reach INTO their machine:

       forwardToAgent() -> fetch(agent.runtimeUrl + '/chat')

   and runtimeUrl is http://localhost:8787 unless the owner has clicked
   "open to the internet" and kept a tunnel running. A laptop behind a
   home router is not reachable from the internet, so every single
   inbound message failed with "This AI employee has not been opened to
   the internet yet" — logged here, where no customer would ever see it.

   Asking a non-technical business owner to run a tunnel so that
   WhatsApp works is not a product. And it is the wrong direction
   anyway: a shop's computer should never accept connections from the
   internet.

   WHAT THIS DOES INSTEAD

   The desktop app dials OUT to us and keeps the line open, exactly the
   way it already dials out for its heartbeat. When a message arrives,
   we send it DOWN that existing line and read the reply back.

       Meta -> this server -> (open socket) -> the shop's computer
                                            -> their agent, their
                                               documents, their key
                           <- reply --------

   Nothing listens on the shop's machine. No port is opened, no tunnel
   is needed, no router is touched. The computer makes one outbound
   connection, like a mail client.

   WHY NOT JUST POLL

   The app already polls every 20 seconds for its heartbeat. A customer
   on WhatsApp will not wait 20 seconds, and polling fast enough to feel
   instant means thousands of empty requests per shop per hour. A held
   connection costs nothing while idle and delivers in milliseconds.

   WHAT IS DELIBERATELY NOT HERE

   No message content is stored. This module routes and forgets: the
   request goes down, the reply comes back, nothing is written. The
   conversation record belongs to the business's own computer.
===================================================================== */

const crypto = require('crypto');

/* agentId -> { ws, machineId, connectedAt, lastSeenAt, inflight } */
const links = new Map();

/* Replies are matched to requests by id, because one agent may be
   answering several customers at once and a WebSocket has no notion of
   request and response. */
const REQUEST_TIMEOUT_MS = Number(process.env.AGENT_LINK_TIMEOUT_MS || 45000);

/* A reply that nobody is waiting for any more is dropped rather than
   held: without this, a slow agent would accumulate dead callbacks for
   as long as the process lived. */
function settle(entry, id, fn) {
  const pending = entry.inflight.get(id);
  if (!pending) return false;
  entry.inflight.delete(id);
  clearTimeout(pending.timer);
  fn(pending);
  return true;
}

/**
 * Registers an open connection from a desktop app.
 *
 * One link per agent. A second connection for the same agent REPLACES
 * the first — a laptop that slept and woke, or an app that was
 * restarted, must not leave a dead socket in the map that we then try
 * to deliver down.
 */
function register(agentId, ws, { machineId = null } = {}) {
  const existing = links.get(agentId);
  if (existing && existing.ws !== ws) {
    /* Everything the old socket was waiting on is abandoned, not left
       to time out one by one: the computer behind it is gone. */
    for (const [id] of existing.inflight) {
      settle(existing, id, p => p.reject(new Error('The AI employee reconnected while this message was in flight.')));
    }
    try { existing.ws.close(1000, 'replaced by a newer connection'); } catch { /* already gone */ }
  }

  const entry = {
    ws,
    machineId,
    connectedAt: new Date().toISOString(),
    lastSeenAt: Date.now(),
    inflight: new Map(),
  };
  links.set(agentId, entry);

  ws.on('message', (data) => {
    entry.lastSeenAt = Date.now();
    let msg;
    try { msg = JSON.parse(String(data)); } catch { return; }

    if (msg.type === 'pong' || msg.type === 'hello') return;

    if (msg.type === 'reply' && msg.id) {
      settle(entry, msg.id, (p) => {
        if (msg.error) p.reject(new Error(String(msg.error).slice(0, 300)));
        else p.resolve({ reply: msg.reply, extracted: msg.extracted || null });
      });
    }
  });

  const drop = () => {
    /* Only remove OUR entry. If a newer connection has already
       replaced it, deleting here would unregister a live link. */
    if (links.get(agentId) === entry) links.delete(agentId);
    for (const [id] of entry.inflight) {
      settle(entry, id, p => p.reject(new Error('The AI employee went offline while answering.')));
    }
  };
  ws.on('close', drop);
  ws.on('error', drop);

  return entry;
}

/* =====================================================================
   THE SAME LINE, WITHOUT A WEBSOCKET LIBRARY
   ---------------------------------------------------------------------
   The desktop app ships with no WebSocket client, and the copy already
   installed on a customer's computer cannot be given one without them
   downloading a new build. A fix that only works after everybody
   reinstalls is not a fix for the person waiting today.

   So the same idea is offered over plain HTTP, which the app already
   uses for its heartbeat: it asks for the next message and we simply
   do not answer until there is one. One held request per agent instead
   of one held socket. Identical from the outside — ask() does not know
   or care which a given agent is using.
===================================================================== */
const POLL_HOLD_MS = Number(process.env.AGENT_POLL_HOLD_MS || 25000);

/** Finds or creates the polling entry for an agent. */
/* A place to leave work, WITHOUT claiming the app is holding a line
   open. pollingEntry sets polling: true, which is the truth when a
   request really is parked and a lie when we are only queueing for an
   app we know is up by its heartbeat. Saying it anyway would make
   isOnline report a parked request that does not exist, and every
   other part of this file reads that. */
function queueOnlyEntry(agentId) {
  const existing = links.get(agentId);
  if (existing) return existing;
  const entry = {
    ws: null,
    polling: false,
    machineId: null,
    connectedAt: new Date().toISOString(),
    /* NOW, because the entry is being created NOW.

       This was 0 — the first of January 1970 — which made every
       brand-new entry thirty-five years stale the instant it existed.
       The sweeper below removes anything unseen for ninety seconds
       and runs every twenty-five, so on its next tick it rejected the
       question waiting here and deleted the entry.

       If the app collected the question before that tick, which it
       usually did, the question reached the owner's CRM and the
       ANSWER came back to an entry that no longer existed. That is
       exactly what was reported: "the message is recorded by the CRM
       in the app and no reply goes back to the customer".

       polling: false above is the honest part — no request really is
       parked. The timestamp was simply wrong. */
    lastSeenAt: Date.now(),
    inflight: new Map(),
    queue: [],
    waiter: null,
  };
  links.set(agentId, entry);
  return entry;
}

function pollingEntry(agentId) {
  let entry = links.get(agentId);
  if (entry && entry.ws) return entry;        // a real socket wins
  if (!entry) {
    entry = {
      ws: null,
      polling: true,
      machineId: null,
      connectedAt: new Date().toISOString(),
      lastSeenAt: Date.now(),
      inflight: new Map(),
      queue: [],        // requests waiting to be collected
      waiter: null,     // a held GET, waiting for one
    };
    links.set(agentId, entry);
  }
  return entry;
}

/**
 * A held request from the app, asking for the next message.
 *
 * Resolves with the message to deliver, or null when nothing arrived
 * in time — the app then simply asks again, so "nothing happened" costs
 * one empty response rather than a reconnect.
 */
/* THE APP IS HERE. SAY SO BEFORE ANYTHING ELSE LOOKS.
   ---------------------------------------------------------------------
   This used to be the first three lines of waitForWork, and nothing
   else could reach it. That mattered because of the order the pull
   route did two things:

       agentLink.flushPending(db, agentId)     // hand over the queue
       const work = await agentLink.waitForWork(agentId)

   flushPending stops at the first item if the agent is not online —
   and "online" is the flag set on the line below it. So on the first
   pull after any gap the flush ran while the app still counted as
   absent, found it absent, and handed over nothing.

   The gap is the only time there is anything in the queue. The one
   moment the flush exists for was the one moment it did nothing: an
   order taken on the phone while the laptop was shut sat there, and
   the owner found no record of the call.

   So registering is its own function, and the route calls it first. */
function notePolling(agentId, machineId = null) {
  const entry = pollingEntry(agentId);
  entry.lastSeenAt = Date.now();
  entry.polling = true;
  if (machineId) entry.machineId = String(machineId).slice(0, 128);
  return entry;
}

/* Whatever is already waiting, without holding the line open. */
function takeQueued(agentId) {
  const entry = links.get(agentId);
  if (!entry || !entry.queue.length) return null;
  return entry.queue.shift();
}

function waitForWork(agentId, { machineId = null } = {}) {
  const entry = notePolling(agentId, machineId);

  /* Anything queued while the app was away goes out immediately. */
  if (entry.queue.length) return Promise.resolve(entry.queue.shift());

  /* Only one held request per agent. A second replaces the first,
     because two holders would each take half the messages and neither
     would be reliable. */
  if (entry.waiter) {
    const old = entry.waiter;
    entry.waiter = null;
    clearTimeout(old.timer);
    old.resolve(null);
  }

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (entry.waiter && entry.waiter.timer === timer) entry.waiter = null;
      resolve(null);
    }, POLL_HOLD_MS);

    entry.waiter = { resolve, timer };
  });
}

/** The app hands back an answer it collected earlier. */
function deliverReply(agentId, { id, reply, extracted, error }) {
  const entry = links.get(agentId);
  if (!entry) return false;
  entry.lastSeenAt = Date.now();
  return settle(entry, id, (p) => {
    if (error) p.reject(new Error(String(error).slice(0, 300)));
    else p.resolve({ reply, extracted: extracted || null });
  });
}

/** Is this agent's computer connected right now? */
function isOnline(agentId) {
  const e = links.get(agentId);
  if (!e) return false;
  if (e.ws) return e.ws.readyState === 1;
  /* A polling agent counts as online while its last request is recent.
     Two hold-windows of slack, so one dropped request does not make a
     working shop look offline mid-conversation. */
  return !!e.polling && (Date.now() - e.lastSeenAt) < (POLL_HOLD_MS * 2 + 10000);
}

/* =====================================================================
   IS THIS EMPLOYEE UP? — ONE DECISION, FOR EVERY SCREEN THAT ASKS
   ---------------------------------------------------------------------
   isOnline above answers a narrower question: is a request parked on
   THIS server process right now, ready to be handed work this instant.
   That is the right question for delivery and the wrong one for a
   person, and the difference is what the owner was shown.

   An owner pressed Start, the app said the employee was running, and
   the website said in red "Your AI employee is not connected — nobody
   is being answered." Both were reading a real signal. Whether the
   employee is up was written down TWICE:

     - a HEARTBEAT, posted by the app every twenty seconds with whether
       the employee is running, which lands in the database; and
     - the HELD REQUEST above, which lives in one process's memory.

   The admin panel read the first. The owner's own page read only the
   second. So anything that drops the held request without stopping the
   app — this server restarting, a deploy, a proxy that will not hold a
   request open for twenty-five seconds, a second web instance
   answering the browser while the first holds the poll — put the two
   into disagreement, and the owner was shown the frightening half.
   Then they restarted a working employee, removed it, added it back,
   and nothing helped, because nothing was wrong.

   Saying "connected" on the heartbeat alone is not a white lie, and
   that matters: work for an app that is up but not currently parked is
   QUEUED and handed over on its next collection — see deliver() and
   flushPending() below — so the banner's promise, that messages
   arriving will be answered, holds.

   Both readings are evidence of the same fact, so both are read here,
   in one place, and every screen asks this function.

   A heartbeat is evidence that EXPIRES. A computer that is shut, an
   app that is closed, broadband that drops — none of them send
   anything to say so; the heartbeats simply stop. So a stale one must
   never keep the banner green, which is the whole reason the banner
   exists. One minute of slack on a twenty-second heartbeat is two
   missed beats: enough that a slow moment does not frighten anybody,
   short enough that a shop which has genuinely gone quiet is reported
   while the owner can still do something about it.
   ===================================================================== */
const HEARTBEAT_GOOD_FOR_MS = 60000;

function isUp(agentId, db) {
  /* A parked request is the strongest evidence there is: it is the app
     holding the line open, on this very process. */
  if (isOnline(agentId)) return true;

  if (!db || typeof db.getAgentByIdPublic !== 'function') return false;

  let agent = null;
  try { agent = db.getAgentByIdPublic(agentId); } catch { return false; }
  if (!agent || !agent.lastHeartbeatAt) return false;

  /* The app says, in so many words, whether the owner has pressed
     Start — recordHeartbeat writes it as runtimeOnline. An app that is
     open with the employee stopped is a running app and a stopped
     employee, and the owner needs to be told the second thing. Older
     apps did not send this at all, and for those the field is absent
     rather than false, so an arriving heartbeat is itself the
     evidence; only an explicit "not running" counts against it. */
  if (agent.runtimeOnline === false) return false;

  const age = Date.now() - Date.parse(agent.lastHeartbeatAt);
  return Number.isFinite(age) && age >= 0 && age < HEARTBEAT_GOOD_FOR_MS;
}

/**
 * Sends a message to the agent and waits for its reply.
 *
 * Rejects rather than hanging. A customer on WhatsApp waiting on a
 * socket that will never answer is worse than a logged failure, because
 * the failure can be retried and the silence cannot be noticed.
 */
/* =====================================================================
   HOW LONG A CALLER WILL SIT IN SILENCE
   ---------------------------------------------------------------------
   THE OWNER'S REPORT: "when a call is answered by the AI agent, the
   conversation does not feel like a real-time interaction. The
   conversation needs to feel natural, dynamic and alive."

   This is the number behind a large part of that, and it was 45
   seconds.

   Looking something up — a price, the opening hours — sends a question
   down this link to the business's own computer, because that is where
   their documents are. Until the answer comes back the agent has
   nothing to say, and the caller hears NOTHING. The deadline was the
   same 45 seconds used for WhatsApp, where a customer is not holding a
   phone to their ear and a slow reply is merely slow.

   On a call, four seconds of silence is already wrong and fifteen is a
   hang-up. Nobody waits 45. So the phone path now sets its own, much
   shorter deadline and, when it expires, the agent gets an answer it
   can SAY — see askTheAgent in voice/tools.js. Something honest and
   immediate beats a perfect answer nobody stayed for.

   Kept as a parameter rather than a second constant, because the right
   budget is a property of the CHANNEL and only the caller knows which
   channel it is on.
===================================================================== */
function ask(agentId, event, { timeoutMs, db } = {}) {
  /* UP IS THE TEST, NOT PARKED.
     -------------------------------------------------------------------
     This used to demand a request parked HERE, at this instant. That is
     a much narrower thing than the employee being up, and the gap
     between the two reached customers:

       - the owner's channels page said "connected", because the banner
         reads a recent heartbeat as well as a parked request;
       - and every visitor who typed on their website was told "we are
         not available right now", because this line read only the
         parked request.

     Both sentences are this server talking, and they contradicted each
     other. The windows where no request is parked are ordinary ones —
     the moment after a hold expires and before the next request lands,
     the half-minute after this server redeploys, and permanently on a
     network that will not hold a request open for twenty-five seconds.

     A question for an app that is up is queued like any other work and
     collected on its next request. The promise below already waits for
     the answer and already gives up on a deadline, so nothing is held
     open for ever. */
  const parked = isOnline(agentId);
  if (!parked && !isUp(agentId, db)) {
    const err = new Error('This AI employee is not connected right now.');
    err.code = 'agent_offline';
    return Promise.reject(err);
  }
  const entry = parked ? links.get(agentId) : queueOnlyEntry(agentId);

  const id = crypto.randomBytes(9).toString('base64url');
  const work = {
    type: 'chat',
    id,
    message: event.text,
    channel: event.channel,
    conversationId: event.conversationId,
    /* WHO THE CUSTOMER IS, SO THE CRM RECORD HAS A CONTACT.

       Adapters put this on `sender` — the field name the universal
       event actually uses. Reading only `customer` meant every CRM
       record came through with no name and no handle, identified by a
       conversation id, so the owner could see that someone had ordered
       and not who. */
    customer: event.sender || event.customer || null,
    /* =====================================================================
       NOT EVERY QUESTION WE SEND IS A CUSTOMER TALKING
       ---------------------------------------------------------------------
       THE OWNER'S REPORT: "the CRM displays unnecessary and irrelevant
       cards, such as random incoming-call addresses or other unrelated
       information alongside the actual card representing a call made to
       the AI agent."

       This flag is the cause of those cards, by its absence.

       During a phone call the agent looks things up — a price, the
       opening hours — with get_business_info, and that lookup travels
       this same route to the business's own computer, because that is
       where their documents are. It arrives at the app's /chat endpoint,
       which is also where a WhatsApp message arrives, and /chat opens a
       CRM record for everything it is given.

       So one phone call produced TWO cards: the real one, keyed to the
       call, and a second one keyed to the conversation id — containing
       the AGENT'S OWN QUESTION filed as though the customer had asked
       it, and the answer from the documents filed as the reply. Not
       what anybody said, next to the card that was. It inflated the
       message counts the same way.

       An internal lookup is not a conversation. It is marked as one
       thing it is not, so the app can tell.
    ===================================================================== */
    internal: event.internal === true,

    /* ASK FOR THE DOCUMENTS, NOT FOR A SENTENCE ABOUT THEM.
       ----------------------------------------------------------------
       A lookup during a phone call used to make the owner's computer
       run its own language model to compose a reply, while the caller
       listened to silence. The voice model is the one that has to
       speak, and it is already instructed to answer from the
       documents — it needs the sections, not a paraphrase. One local
       search instead of a search plus a model call.

       An app that predates this flag ignores it and answers the old
       way, which is the previous behaviour rather than a failure. */
    documents_only: event.documentsOnly === true,
  };

  /* Clamped rather than trusted: a caller's budget may be short, but a
     zero or a negative one would reject before the question had left
     the building, and something absurdly long would defeat the point of
     having a budget at all. */
  const deadline = Number(timeoutMs) > 0
    ? Math.min(Math.max(Number(timeoutMs), 1000), REQUEST_TIMEOUT_MS)
    : REQUEST_TIMEOUT_MS;

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      entry.inflight.delete(id);
      const err = new Error('The AI employee did not answer in time.');
      err.code = 'agent_timeout';
      reject(err);
    }, deadline);

    entry.inflight.set(id, { resolve, reject, timer });

    if (entry.ws) {
      try {
        entry.ws.send(JSON.stringify(work));
      } catch (err) {
        settle(entry, id, p => p.reject(new Error('Could not reach the AI employee: ' + err.message)));
      }
      return;
    }

    /* Polling: hand it to the held request if one is waiting, and
       otherwise queue it so a message that arrives in the gap between
       two polls is delivered rather than dropped. */
    if (entry.waiter) {
      const w = entry.waiter;
      entry.waiter = null;
      clearTimeout(w.timer);
      w.resolve(work);
    } else {
      /* Bounded, so a computer that stops collecting cannot grow this
         without limit. The oldest goes: a customer who messaged a
         minute ago has usually given up, and the newest enquiry is the
         one still worth answering. */
      entry.queue.push(work);
      if (entry.queue.length > 50) entry.queue.shift();
    }
  });
}

/* =====================================================================
   HANDING THE COMPUTER SOMETHING TO FILE, WITH NO ANSWER EXPECTED
   ---------------------------------------------------------------------
   WHY THIS EXISTS: phone calls never reached the business's CRM.

   The server used to deliver a call's transcript and any order taken on
   it by fetching the agent's OWN address — the inbound arrangement that
   cannot work through a home router, and the exact fault that was found
   and fixed for WhatsApp. A comment claimed the app "pulls anything it
   missed on its next heartbeat"; nothing did. So a customer could order
   a pizza by phone and the owner would find no record of it.

   A push travels the same outbound link every message uses. It differs
   from `ask` in that there is nothing to compose: the computer files it
   and acknowledges.

   It NEVER REJECTS. A phone call is in progress while this runs, and a
   laptop that is closed, slow or mid-reboot must not become an error on
   somebody's call. The server's own copy is already saved; this is the
   business getting theirs.
===================================================================== */
/* =====================================================================
   WORK THAT MUST ARRIVE, WHETHER OR NOT THE COMPUTER IS ON
   ---------------------------------------------------------------------
   THE OWNER'S INSTRUCTION: the agent's job is to COMPLETE the job — to
   place the order, to file the complaint — and to update the business's
   own system with it.

   `push` below is correct for what it is: a best-effort delivery to a
   computer that is listening right now. It answers "offline" and stops,
   which is right for a line of a transcript. It was also being used for
   the ORDER — and an order taken while the laptop was shut was pushed
   into nothing. The platform had it; the business did not. A customer
   was told out loud that their order was placed, and it never appeared
   on the owner's screen.

   So anything that must arrive goes through here instead: tried now,
   and kept until the computer collects it if that fails. The handover
   is only removed once the app has actually taken it, so a computer
   that drops off mid-collection gets it again rather than losing it.
===================================================================== */
async function deliver(db, agentId, kind, payload) {
  if (isOnline(agentId)) {
    const sent = await push(agentId, kind, payload);
    if (sent && sent.ok) return { ok: true, delivered: 'now' };
  }
  try {
    await db.queueAgentDelivery(agentId, { kind, payload });
    return { ok: true, delivered: 'queued' };
  } catch (err) {
    return { ok: false, reason: (err && err.message) || 'could not queue' };
  }
}

/** Hands over everything waiting for this agent, oldest first, and
 *  forgets each one only once it has been taken. */
async function flushPending(db, agentId) {
  let sent = 0;
  let waiting;
  try { waiting = db.pendingAgentDeliveries(agentId); } catch { return 0; }
  for (const item of waiting) {
    if (!isOnline(agentId)) break;
    const r = await push(agentId, item.kind, item.payload);
    if (!r || !r.ok) break;
    try { await db.clearAgentDelivery(agentId, item.id); } catch { /* retried later */ }
    sent += 1;
  }
  return sent;
}

function push(agentId, kind, payload) {
  if (!isOnline(agentId)) return Promise.resolve({ ok: false, reason: 'offline' });

  const entry = links.get(agentId);
  const id = crypto.randomBytes(9).toString('base64url');
  const work = { type: 'push', id, kind, payload };

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      entry.inflight.delete(id);
      resolve({ ok: false, reason: 'timeout' });
    }, REQUEST_TIMEOUT_MS);

    entry.inflight.set(id, {
      resolve: () => resolve({ ok: true }),
      /* A failure to file is not a failure of the call. */
      reject: (err) => resolve({ ok: false, reason: (err && err.message) || 'failed' }),
      timer,
    });

    if (entry.ws) {
      try {
        entry.ws.send(JSON.stringify(work));
      } catch (err) {
        settle(entry, id, p => p.reject(new Error(err.message)));
      }
      return;
    }

    if (entry.waiter) {
      const w = entry.waiter;
      entry.waiter = null;
      clearTimeout(w.timer);
      w.resolve(work);
    } else {
      entry.queue.push(work);
      if (entry.queue.length > 50) entry.queue.shift();
    }
  });
}

/* Keeps the line open through anything that drops idle connections —
   and, more usefully, notices a computer that has gone without telling
   us, which a TCP socket can take many minutes to work out by itself. */
const PING_MS = 25000;
const STALE_MS = 90000;
let sweeper = null;

/* The sweep, as one callable step.

   It used to exist only inside a twenty-five second interval, which
   meant the only way to test it was to wait twenty-five seconds — so
   nobody did, and it quietly destroyed every queued question for a
   whole release. */
function sweepOnce() {
  {
    for (const [agentId, entry] of links) {
      if (Date.now() - entry.lastSeenAt > STALE_MS) {
        if (entry.ws) { try { entry.ws.terminate(); } catch { /* already gone */ } }
        /* A held request belonging to a computer that has gone quiet is
           released, or the app would sit on a promise nobody will ever
           resolve. */
        if (entry.waiter) { clearTimeout(entry.waiter.timer); entry.waiter.resolve(null); entry.waiter = null; }
        for (const [id] of entry.inflight) {
          settle(entry, id, pp => pp.reject(new Error('The AI employee went offline while answering.')));
        }
        links.delete(agentId);
        continue;
      }
      /* Only a socket needs keeping warm. A polling agent proves it is
         alive by asking again, and has no socket to ping. */
      if (entry.ws) {
        try { entry.ws.send(JSON.stringify({ type: 'ping' })); } catch { /* the close handler deals with it */ }
      }
    }
  }
}

function startSweeper() {
  if (sweeper) return;
  sweeper = setInterval(sweepOnce, PING_MS);
  /* Must not hold the process open — this runs for the life of the
     server, and an unref'd timer lets tests exit. */
  if (sweeper.unref) sweeper.unref();
}

function stopSweeper() {
  if (sweeper) { clearInterval(sweeper); sweeper = null; }
}

/** For the admin panel: which agents are reachable, without any content. */
function snapshot() {
  return [...links.entries()].map(([agentId, e]) => ({
    agentId,
    machineId: e.machineId,
    connectedAt: e.connectedAt,
    secondsSinceSeen: Math.round((Date.now() - e.lastSeenAt) / 1000),
    inflight: e.inflight.size,
    transport: e.ws ? 'socket' : 'polling',
    queued: e.queue ? e.queue.length : 0,
  }));
}

module.exports = {
  register, isOnline, isUp, HEARTBEAT_GOOD_FOR_MS, notePolling, takeQueued, ask, push, snapshot,
  startSweeper, stopSweeper, sweepOnce,
  waitForWork, deliverReply,
  /* Delivery that survives a closed laptop — see the note above. */
  deliver, flushPending,
  REQUEST_TIMEOUT_MS, POLL_HOLD_MS,
};
