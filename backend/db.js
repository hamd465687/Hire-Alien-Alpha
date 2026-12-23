/* =====================================================================
   db.js
   A real, server-side, persistent database for the platform.

   This uses a JSON file on disk (data/db.json) rather than a hosted
   database like Postgres, so the whole backend runs with zero external
   services and zero setup beyond `npm install`. Every account, agent,
   and support ticket survives server restarts.

   Writes go through a simple in-process queue so concurrent requests
   can't corrupt the file. Every function that mutates data is async
   and genuinely awaits that write completing before returning — this
   was a real bug I found and fixed: an earlier version queued the
   write but returned immediately, so a caller that immediately read
   the data back (e.g. a webhook handler followed right away by a
   status check) could see stale, pre-write data. Now every mutation
   is read-your-own-writes consistent, verified with a live test that
   reproduced the race and confirmed it's gone.

   For real scale, swap this module for a real database client (e.g.
   'pg' for Postgres) — every function below keeps the same signature
   (just already async), so nothing else in the backend needs to change.
===================================================================== */

const fs = require('fs');
const crypto = require('crypto');
const plan = require('./plan');
const path = require('path');
/* Who decides whether an AI employee is up. One decision, read by the
   admin panel here and by the owner's own page in routes/connections —
   they used to work it out separately and disagree. agent-link does
   not require this file, so there is no cycle: it is handed whatever
   database it should read. */
const agentLink = require('./agent-link');

const DB_PATH = process.env.DB_FILE || path.join(__dirname, 'data', 'db.json');

function ensureDb() {
  if (!fs.existsSync(path.dirname(DB_PATH))) {
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  }
  if (!fs.existsSync(DB_PATH)) {
    fs.writeFileSync(DB_PATH, JSON.stringify({ users: [], agents: [], tickets: [], processedCheckoutSessions: [] }, null, 2));
  }
}

/* =====================================================================
   THE PARSED DATABASE, HELD ONCE INSTEAD OF RE-READ PER CALL
   ---------------------------------------------------------------------
   WHAT THIS FIXES, IN THE OWNER'S WORDS: "when I call, sometimes it
   picks up and is silent."

   Telnyx allows 2000ms for a reply to a call webhook, retries once, and
   then gives up — and a call it gave up on has been answered already,
   so the caller hears nothing. Answering a call touches the database
   five times before it can reply, and this function used to re-read and
   re-parse the ENTIRE database file on every one of those touches.

   Measured against a 7MB database (a few months for one busy shop):
   ten simultaneous calls took 2890ms in total. These operations are
   synchronous, so callers do not overlap, they queue — and the callers
   at the back of that queue were past Telnyx's window and heard
   silence. At lunchtime, which is when a pizza shop gets ten calls at
   once. That was a measured failure, not a theory.

   So the parsed object is kept, and re-read only when the file has
   actually changed.

   HOW STALENESS IS AVOIDED, which is the only thing that matters here:
   the cache is validated against the file's modification time and size
   on every access. `statSync` costs microseconds and does not grow with
   the file, while parsing does. If anything changes the file — another
   process, a restore from backup, an editor — the next read sees a
   different mtime or size and re-parses. The test suite depends on this
   working: it runs the server as a separate process while the test
   process reads and writes the same file.

   WHY SHARING THE OBJECT IS SAFE HERE: callers already treat the result
   as something to mutate and then hand to writeDb, and writeDb is given
   that same object. A caller that mutates without writing is the one
   risk, so writeDb refreshes the cache stamp from what it actually
   wrote, and any outside change is caught by the stat above.
===================================================================== */
let cache = { mtimeMs: -1, size: -1, data: null };

function applyDefaults(data) {
  if (!data.tickets) data.tickets = []; // safe default for db.json files created before support tickets existed
  if (!data.processedCheckoutSessions) data.processedCheckoutSessions = []; // safe default for older db.json files
  return data;
}

function readDb() {
  ensureDb();

  let st = null;
  try { st = fs.statSync(DB_PATH); } catch { /* fall through to a full read */ }

  if (st && cache.data && cache.mtimeMs === st.mtimeMs && cache.size === st.size) {
    return cache.data;
  }

  const data = applyDefaults(JSON.parse(fs.readFileSync(DB_PATH, 'utf-8')));
  if (st) cache = { mtimeMs: st.mtimeMs, size: st.size, data };
  return data;
}

/* Called after a write lands, so the next read does not re-parse the
   file we just produced ourselves. */
function stampCache(data) {
  try {
    const st = fs.statSync(DB_PATH);
    cache = { mtimeMs: st.mtimeMs, size: st.size, data };
  } catch {
    /* If the file cannot be stat'ed, drop the cache rather than trust
       it — a wrong cache is worse than a slow read. */
    cache = { mtimeMs: -1, size: -1, data: null };
  }
}

/* Used by tests, and by anything that has reason to distrust the cache. */
function _invalidateCache() {
  cache = { mtimeMs: -1, size: -1, data: null };
}

let writeQueue = Promise.resolve();
let lastWriteError = null;

/* Writes are serialised through a promise queue and made atomic via
   write-to-temp-then-rename, so a crash mid-write can never leave a
   half-written database on disk.

   The `.catch()` here is not decorative — it fixes a real failure mode.
   Without it, a single failed write (disk full, permissions, EIO)
   leaves `writeQueue` holding a REJECTED promise, and because
   `rejected.then(fn)` never runs `fn`, every subsequent write in the
   process would be silently skipped forever. The catch keeps the chain
   alive so one bad write can't poison the rest of the server's life. */
function writeDb(data) {
  writeQueue = writeQueue.then(() => {
    const tmpPath = DB_PATH + '.tmp';
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2));
    fs.renameSync(tmpPath, DB_PATH); // atomic on POSIX filesystems
    lastWriteError = null;
    /* The file on disk is now exactly this object, so record its stamp.
       Without this the next read would re-parse a file we just wrote. */
    stampCache(data);
  }).catch((err) => {
    lastWriteError = err;
    /* The write failed, so what is on disk is no longer known to match
       the object in hand. Drop the cache and let the next read find out
       the truth from the file. */
    _invalidateCache();
    console.error('[db] WRITE FAILED — data may be stale on disk:', err.message);
    // Swallow so the queue stays usable; callers can check getLastWriteError().
  });
  return writeQueue;
}

/* Lets the health endpoint report honestly that persistence is broken,
   rather than the server looking healthy while silently losing data. */
function getLastWriteError() {
  return lastWriteError ? lastWriteError.message : null;
}

/* Waits for every queued write to finish. Used on graceful shutdown so
   we never kill the process with a write still in flight. */
function flushWrites() {
  return writeQueue;
}

/* ---------- Users ---------- */
function findUserByEmail(email) {
  return readDb().users.find(u => u.email === email.toLowerCase());
}

function findUserById(id) {
  return readDb().users.find(u => u.id === id);
}

async function createUser({ name, company, email, passwordHash, businessType }) {
  const db = readDb();
  const user = {
    businessType: businessType || null,
    id: 'usr_' + Math.random().toString(36).slice(2, 10),
    name,
    company,
    email: email.toLowerCase(),
    passwordHash,
    paidSeats: 0, // AI employee seats actively paid for (see plan.js for the price)
    createdAt: new Date().toISOString(),
  };
  db.users.push(user);
  await writeDb(db);
  return user;
}

/* =====================================================================
   THERE IS NO FREE TRIAL
   ---------------------------------------------------------------------
   A business buys a plan, and then its AI employees work. Before that
   they do not. There is no window, no free first employee and no
   countdown.

   WHY THIS IS A CONSTANT AND NOT A SETTING

   It used to be FREE_TRIAL_DAYS, defaulting to fifteen, with a comment
   warning whoever changed it to change the website copy too "or the
   site promises something the code refuses". That warning was the
   problem: the promise and the code were two places that had to be
   kept in step by hand, and the only thing keeping them in step was a
   comment.

   Leaving the variable in place with a default of zero would have been
   the smaller edit and the worse one. A trial that can be switched on
   by typing a number into Render is a trial that WILL be switched on
   one day, by somebody who does not know that the pricing page, the
   billing page, the dashboard, the terms and the refund policy have
   all had the word removed from them. The code would start giving away
   something nothing on the site mentions.

   So it is gone, not configurable. Turning it back on means changing
   this file deliberately, which is the point where someone will see
   this comment and the list of pages above.

   The fields below stay, reporting nothing, because a great deal of
   this codebase asks about them and a missing key reads as `undefined`
   — which is falsy, and would work by luck rather than by intent.
===================================================================== */
function getBillingStatus(user) {
  void user;
  return {
    trialActive: false,
    trialDaysLeft: 0,
    /* False, so wording that distinguished "your trial ended" from
       "there was never a trial" picks the second — nothing has been
       taken away from anybody, because there was nothing to take. */
    trialEverExisted: false,
    freeSeats: 0,
    paidSeats: user && user.paidSeats ? user.paidSeats : 0,
    totalAllowedAgents: (user && user.paidSeats) || 0,
  };
}

async function addPaidSeat(userId, quantity = 1) {
  const db = readDb();
  const user = db.users.find(u => u.id === userId);
  if (!user) return null;
  user.paidSeats = (user.paidSeats || 0) + quantity;
  await writeDb(db);
  return user;
}

/* Takes a seat away when a subscription ends.
   Without this, cancelling did nothing at all: the customer kept every
   AI employee running for free, permanently. A subscription business
   that never revokes access on cancellation simply leaks revenue.

   Seats never go below zero, and the free trial seat is untouched —
   that is granted by trial dates, not by paid seats. Which specific
   agents stop is decided by getAgentLicense(), which keeps the oldest
   ones running. */
async function removePaidSeat(userId, quantity = 1) {
  const data = readDb();
  const user = data.users.find(u => u.id === userId);
  if (!user) return null;
  const before = user.paidSeats || 0;
  user.paidSeats = Math.max(0, before - Math.max(1, quantity));
  await writeDb(data);
  console.log(`[db] Paid seats for ${userId}: ${before} -> ${user.paidSeats}`);
  return user;
}


/* ---------- Agents ---------- */
function getAgentsForUser(userId) {
  return readDb().agents.filter(a => a.ownerId === userId);
}

function getAgentById(agentId, userId) {
  return readDb().agents.find(a => a.id === agentId && a.ownerId === userId);
}

async function createAgent(userId, agentData) {
  const db = readDb();
  const existingCount = db.agents.filter(a => a.ownerId === userId).length;
  const port = 8787 + existingCount; // each agent gets its own port so multiple
                                      // Runtimes can run on the same machine at once

  let runtimeUrl = (agentData.runtimeUrl || '').trim();
  const isGenericDefault = !runtimeUrl || /^https?:\/\/localhost:8787\/?$/i.test(runtimeUrl);
  if (isGenericDefault) runtimeUrl = `http://localhost:${port}`;

  const provider = agentData.provider || 'openai-compatible';

  const agent = {
    id: 'agt_' + Math.random().toString(36).slice(2, 10),
    ownerId: userId,
    status: 'paused',
    createdAt: new Date().toISOString(),
    runtimeKey: 'rk_' + Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 12),
    stats: { totalMessages: 0, totalResponseMs: 0, daily: {} }, // daily: { 'YYYY-MM-DD': { messages, responseMs } }
    ...agentData,
    port,
    runtimeUrl,
    provider,
  };
  db.agents.push(agent);
  await writeDb(db);
  return agent;
}

async function updateAgent(agentId, userId, updates) {
  const db = readDb();
  const idx = db.agents.findIndex(a => a.id === agentId && a.ownerId === userId);
  if (idx === -1) return null;
  db.agents[idx] = { ...db.agents[idx], ...updates };
  await writeDb(db);
  return db.agents[idx];
}

async function deleteAgent(agentId, userId) {
  const db = readDb();
  const before = db.agents.length;
  db.agents = db.agents.filter(a => !(a.id === agentId && a.ownerId === userId));
  await writeDb(db);
  return db.agents.length < before;
}

/* ---------- Runtime-facing (machine auth via runtimeKey, not user JWT) ---------- */
function getAgentByRuntimeKey(agentId, runtimeKey) {
  return readDb().agents.find(a => a.id === agentId && a.runtimeKey === runtimeKey);
}

// Any agent lookup without requiring ownership — used by the public voice/WhatsApp
// webhooks, where the caller is Twilio, not a logged-in user or the Runtime itself.
function getAgentByIdPublic(agentId) {
  return readDb().agents.find(a => a.id === agentId);
}

/* Records one answered message.

   PRIVACY BOUNDARY — this is the only thing an agent ever tells this
   server, and it is deliberately COUNTS ONLY. What the customer asked,
   what the AI replied, and what was captured from the conversation all
   stay on the business's own computer. This function has no parameter
   through which that content could arrive, which is a stronger
   guarantee than a promise not to send it. */
async function recordAgentUsage(agentId, runtimeKey, { responseMs, captured, needsHuman, lowConfidence } = {}) {
  const db = readDb();
  const agent = db.agents.find(a => a.id === agentId && a.runtimeKey === runtimeKey);
  if (!agent) return null;

  if (!agent.stats) agent.stats = { totalMessages: 0, totalResponseMs: 0, daily: {} };
  if (agent.stats.totalCaptured === undefined) agent.stats.totalCaptured = 0;
  if (agent.stats.totalFlagged === undefined) agent.stats.totalFlagged = 0;

  const today = new Date().toISOString().slice(0, 10);
  if (!agent.stats.daily[today]) {
    agent.stats.daily[today] = { messages: 0, responseMs: 0, captured: 0, flagged: 0, lowConfidence: 0 };
  }
  const day = agent.stats.daily[today];
  // Older records predate these fields.
  if (day.captured === undefined) day.captured = 0;
  if (day.flagged === undefined) day.flagged = 0;
  if (day.lowConfidence === undefined) day.lowConfidence = 0;

  agent.stats.totalMessages += 1;
  agent.stats.totalResponseMs += (responseMs || 0);
  day.messages += 1;
  day.responseMs += (responseMs || 0);

  if (captured)      { agent.stats.totalCaptured += 1; day.captured += 1; }
  if (needsHuman)    { agent.stats.totalFlagged += 1;  day.flagged += 1; }
  if (lowConfidence) { day.lowConfidence += 1; }

  agent.lastActiveAt = new Date().toISOString();
  agent.runtimeOnline = true;
  agent.lastHeartbeatAt = new Date().toISOString();

  // Trim to the last 30 days so the file cannot grow without limit.
  const keys = Object.keys(agent.stats.daily).sort();
  if (keys.length > 30) keys.slice(0, keys.length - 30).forEach(k => delete agent.stats.daily[k]);

  await writeDb(db);
  return agent.stats;
}

/* The website asks for an agent to start or stop; the app picks the
   request up next time it checks in. Deliberately a REQUEST rather
   than a command: nothing outside can reach into someone's computer,
   the computer only ever asks "is there anything for me?". */
async function setDesiredState(agentId, ownerId, desired) {
  const db = readDb();
  const agent = db.agents.find(a => a.id === agentId && a.ownerId === ownerId);
  if (!agent) return null;
  agent.desiredState = desired === 'running' ? 'running' : 'stopped';
  agent.desiredStateAt = new Date().toISOString();
  await writeDb(db);
  return agent;
}

/* Called by the app when it checks in, so the dashboard can show
   whether an agent is genuinely alive rather than just assumed. */
async function recordHeartbeat(agentId, runtimeKey, { running, aiReady, aiReason } = {}) {
  const db = readDb();
  const agent = db.agents.find(a => a.id === agentId && a.runtimeKey === runtimeKey);
  if (!agent) return null;
  agent.runtimeOnline = !!running;
  agent.lastHeartbeatAt = new Date().toISOString();

  /* WHETHER IT HAS ANYTHING TO ANSWER WITH.

     Running and able to answer are two different things, and only the
     computer itself can know the second: the key lives there. An
     employee that is running with no AI was reported to its owner as
     "connected — messages will be answered", and the first person to
     discover otherwise was a stranger on their website.

     Left alone when the app says nothing. An older app reports no
     opinion, and no opinion is not "it has none" — accusing every
     business that has not updated of a fault it does not have would
     be worse than the silence this replaces. */
  if (typeof aiReady === 'boolean') {
    agent.aiReady = aiReady;
    agent.aiReason = aiReady ? null : (String(aiReason || '').slice(0, 300) || null);
    agent.aiReadyAt = new Date().toISOString();
  }

  await writeDb(db);
  return agent;
}

function getAgentStats(agentId, userId) {
  const agent = readDb().agents.find(a => a.id === agentId && a.ownerId === userId);
  if (!agent) return null;
  return {
    totalMessages: agent.stats?.totalMessages || 0,
    totalResponseMs: agent.stats?.totalResponseMs || 0,
    daily: agent.stats?.daily || {},
    lastActiveAt: agent.lastActiveAt || null,
    status: agent.status,
  };
}

/* ---------- Support tickets ---------- */
async function createSupportTicket({ name, email, subject, message, userId }) {
  const db = readDb();
  const ticket = {
    id: 'tkt_' + Math.random().toString(36).slice(2, 10),
    name,
    email,
    subject,
    message,
    userId: userId || null,
    status: 'open',
    createdAt: new Date().toISOString(),
  };
  db.tickets.push(ticket);
  await writeDb(db);
  return ticket;
}

function getAllSupportTickets() {
  return readDb().tickets.slice().sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

/* ---------- Stripe webhook idempotency ---------- */
// A Checkout Session's payment can get confirmed twice — once when the
// business's browser calls /confirm-checkout right after the Stripe
// redirect, and again when Stripe's webhook fires server-side (the
// real source of truth, since a closed browser tab would skip the
// first path entirely). Tracking which session IDs have already been
// acted on stops that from ever adding two seats for one payment.
/* =====================================================================
   PENDING PLAN ORDERS — so a return journey can be verified safely
   ---------------------------------------------------------------------
   When someone leaves for Safepay's payment page we write down which
   user is buying which plan, against the order and tracker Safepay
   gave us. On the way back, the confirm route looks the tracker up
   HERE rather than believing the browser.

   Without this, confirming would mean trusting a tracker posted by
   whoever asked — and someone could present another customer's
   tracker, or their own $89 tracker while claiming the $499 plan.
===================================================================== */
async function rememberPendingPlanOrder({ userId, planId, orderId, tracker, amountCents, agentId }) {
  const data = readDb();
  if (!Array.isArray(data.pendingPlanOrders)) data.pendingPlanOrders = [];
  data.pendingPlanOrders.push({
    userId, planId, orderId, tracker: tracker || null, amountCents: amountCents || null,
    /* WHICH AI employee this plan is being bought for. A plan belongs
       to an employee, and this is where that survives the trip out to
       the payment page and back. */
    agentId: agentId || null,
    createdAt: new Date().toISOString(),
  });
  /* Abandoned checkouts are normal and must not accumulate forever. */
  if (data.pendingPlanOrders.length > 2000) {
    data.pendingPlanOrders = data.pendingPlanOrders.slice(-2000);
  }
  await writeDb(data);
  return true;
}

/** The pending order for a tracker, or the user's most recent one. */
function findPendingPlanOrder({ tracker, orderId, userId }) {
  const list = readDb().pendingPlanOrders || [];
  if (tracker) {
    const hit = list.filter(o => o.tracker === tracker).pop();
    if (hit) return hit;
  }
  if (orderId) {
    const hit = list.filter(o => o.orderId === orderId).pop();
    if (hit) return hit;
  }
  /* Falling back to the newest order for this user covers a redirect
     that lost its query string, which some payment pages do. It is
     still safe: it can only ever grant what THIS user started. */
  if (userId) {
    const mine = list.filter(o => o.userId === userId);
    if (mine.length) return mine[mine.length - 1];
  }
  return null;
}

function hasProcessedCheckoutSession(sessionId) {
  return readDb().processedCheckoutSessions.includes(sessionId);
}

async function markCheckoutSessionProcessed(sessionId) {
  const db = readDb();
  if (!db.processedCheckoutSessions.includes(sessionId)) {
    db.processedCheckoutSessions.push(sessionId);
    // Keep this list from growing forever — only the most recent few
    // thousand sessions are ever worth checking against.
    if (db.processedCheckoutSessions.length > 5000) {
      db.processedCheckoutSessions = db.processedCheckoutSessions.slice(-5000);
    }
    await writeDb(db);
  }
}

/* ---------- Password reset ----------
   The raw token is NEVER stored. Only a SHA-256 hash of it lives in the
   database, exactly like a password — so a stolen database dump cannot
   be used to hijack accounts by replaying reset links. The raw token
   exists only in the email we send and in the user's URL. */
const RESET_TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour

function hashResetToken(rawToken) {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

async function createPasswordResetToken(userId) {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const db = readDb();
  if (!db.passwordResets) db.passwordResets = [];
  // Invalidate any earlier outstanding tokens for this user, so an old
  // link in an old inbox stops working the moment a new one is issued.
  db.passwordResets = db.passwordResets.filter(r => r.userId !== userId);
  db.passwordResets.push({
    userId,
    tokenHash: hashResetToken(rawToken),
    expiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MS).toISOString(),
    usedAt: null,
  });
  await writeDb(db);
  return rawToken;
}

/* Returns the userId if the token is valid, otherwise null. Rejects
   tokens that are unknown, expired, or already used — a reset link
   works exactly once. */
/* =====================================================================
   ACCOUNT SETTINGS
   A business owner must be able to correct their own details and change
   their own password without emailing support.
===================================================================== */
async function updateUserProfile(userId, { name, company }) {
  const data = readDb();
  const u = data.users.find(x => x.id === userId);
  if (!u) return null;
  if (typeof name === 'string' && name.trim()) u.name = name.trim().slice(0, 120);
  if (typeof company === 'string' && company.trim()) u.company = company.trim().slice(0, 160);
  u.updatedAt = new Date().toISOString();
  await writeDb(data);
  return u;
}

/* The hash is written here rather than in the route, so nothing outside
   this file ever holds a password hash. */
async function setUserPasswordHash(userId, passwordHash) {
  const data = readDb();
  const u = data.users.find(x => x.id === userId);
  if (!u) return false;
  u.passwordHash = passwordHash;
  u.passwordChangedAt = new Date().toISOString();
  await writeDb(data);
  return true;
}

function verifyPasswordResetToken(rawToken) {
  if (!rawToken || typeof rawToken !== 'string') return null;
  const db = readDb();
  const rec = (db.passwordResets || []).find(r => r.tokenHash === hashResetToken(rawToken));
  if (!rec) return null;
  if (rec.usedAt) return null;
  if (new Date(rec.expiresAt).getTime() < Date.now()) return null;
  return rec.userId;
}

async function consumePasswordResetToken(rawToken, newPasswordHash) {
  const db = readDb();
  const tokenHash = hashResetToken(rawToken);
  const rec = (db.passwordResets || []).find(r => r.tokenHash === tokenHash);
  if (!rec || rec.usedAt || new Date(rec.expiresAt).getTime() < Date.now()) return false;
  const user = db.users.find(u => u.id === rec.userId);
  if (!user) return false;
  user.passwordHash = newPasswordHash;
  rec.usedAt = new Date().toISOString();
  await writeDb(db);
  return true;
}

/* ---------- Licensing ----------
   Decides whether a specific agent is currently paid for.

   The rule is deliberately deterministic and fair: an account's agents
   are ordered by creation date, and the first N (where N is the number
   of seats they hold, free trial seat included) are licensed. So if
   someone holds 3 seats but has 5 agents, their 3 OLDEST agents keep
   running and the 2 newest stop. Nobody loses their longest-standing
   employee because of a billing lapse, and the same agents are chosen
   every time rather than at random. */
function getAgentLicense(agentId) {
  const data = readDb();
  const agent = data.agents.find(a => a.id === agentId);
  if (!agent) {
    return { status: 'unknown', licensed: false, reason: 'This agent no longer exists on the account.' };
  }
  const user = data.users.find(u => u.id === agent.ownerId);
  if (!user) {
    return { status: 'unknown', licensed: false, reason: 'The owning account no longer exists.' };
  }

  /* The platform owner's decision comes FIRST and overrides billing.
     Someone can be fully paid up and still suspended for a chargeback
     or abuse — and checking billing first would license them. */
  if (agent.approval === 'suspended') {
    return {
      status: 'suspended',
      licensed: false,
      reason: agent.approvalReason
        ? `This AI employee has been switched off: ${agent.approvalReason}`
        : 'This AI employee has been switched off by Hire Alien. Contact support.',
      contactSupport: true,
    };
  }
  if (user.approval === 'suspended') {
    return {
      status: 'suspended',
      licensed: false,
      reason: user.approvalReason
        ? `This account has been switched off: ${user.approvalReason}`
        : 'This account has been switched off. Contact support.',
      contactSupport: true,
    };
  }

  const billing = getBillingStatus(user);
  const owned = data.agents
    .filter(a => a.ownerId === user.id)
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  const position = owned.findIndex(a => a.id === agentId); // 0-based, oldest first

  /* =====================================================================
     A PLAN BOUGHT FOR AN EMPLOYEE LICENSES THAT EMPLOYEE.

     Licensing used to hand out SEATS from a pool on the account and
     give them to the oldest employees. Once a plan belongs to an AI
     employee, seats and plans are the same idea written twice — the
     fault this project keeps paying for — and the two disagreed in the
     way that costs most: a business bought a plan for its newest
     employee, the seat went to the oldest one, and the employee they
     had just paid for stayed switched off.

     So an employee holding a current plan of its own is licensed by
     that plan. The seat pool stays underneath it, untouched, because
     every business that existed before this has its employees covered
     that way and must go on running.
  ===================================================================== */
  /* =====================================================================
     THE BUSINESS'S PLAN COVERS THE BUSINESS'S EMPLOYEES — ALL OF THEM.

     This used to hand out seats from a pool, oldest employee first, and
     separately honour a plan an employee held of its own. Two answers
     to one question, plus inheritance to settle the argument between
     them, and the argument was settled differently in three files.

     Now: the business has a plan, or it does not. If it does, every
     employee it owns is switched on, and they share the plan's minutes
     and replies between them. Making a second employee does not need a
     second purchase — it splits the allowance already bought, which is
     what the owner wants and what the pricing page says.
  ===================================================================== */
  const allowance = accountAllowance(user.id);
  const licensed = allowance.active;

  let reason;
  if (licensed) {
    reason = `Covered by your ${allowance.plan.name} plan, shared with your other AI employees.`;
  } else {
    /* One sentence for everybody now. There is no trial to have ended,
       so nothing here says anything was taken away — it says what to
       do, which is the only part a person can act on. */
    reason = `Choose a plan (from ${plan.priceLabelMonthly()}) on your billing page to switch your AI employees on.`;
  }

  /* =====================================================================
     MANAGED AI CREDIT — an empty balance stops the agent too.

     A business can be fully paid up on their seat and still have no AI
     credit left. Before this, the agent stayed "active" and every
     single conversation failed at the moment a customer was waiting:
     the shop looked open and answered nobody. Refusing at the licence
     check instead means the app shows a clear reason and the owner is
     told to top up, rather than discovering it from a complaint.

     Only applies to Hire Alien AI. A business using their own key has no
     balance with us and must never be blocked on one.
  ===================================================================== */
  let creditBlock = null;
  let creditWarning = null;

  if (licensed) {
    const ai = getAiSettings(user.id);

    /* PLAN CUSTOMERS HAVE AN ALLOWANCE, NOT A PREPAID BALANCE.

       This read getAiBalance() for everyone. A customer who pays $250
       for Standard never buys credit, so their balance is zero — and
       every one of them was told "Your AI credit has run out. Top up on
       your dashboard." Their agent never ran at all. They paid and got
       nothing, and the message sent them to buy something that is not
       for sale any more.

       Plan customers are checked against the plan's monthly allowance,
       which resets each month. Only the older prepaid customers are
       checked against a balance. */
    /* The business's allowance, which is now the only one there is.
       When it runs out it runs out for all of them, because they were
       all spending from it — that is the shared pool working, not a
       bug, and the message says so. */
    const allow = allowance;
    if (allow.active && allow.plan.aiIncluded) {
      const ONE_CONVERSATION_MICROS = 500;
      const LOW_WARNING_MICROS = Math.round(allow.aiCreditMicros * 0.08);
      if (allow.aiLeftMicros < ONE_CONVERSATION_MICROS) {
        return {
          status: 'ai_limit_reached',
          licensed: false,
          reason: "Your AI has reached this month's limit for your plan — the limit is shared by all "
            + "your AI employees. It starts again next month, or upgrade your plan to carry on now.",
          seatPaid: true,
          needsUpgrade: true,
          trialActive: billing.trialActive,
          trialDaysLeft: billing.trialDaysLeft,
          seatsHeld: billing.totalAllowedAgents,
          agentsOwned: owned.length,
          position: position + 1,
          checkedAt: new Date().toISOString(),
        };
      }
      if (allow.aiLeftMicros < LOW_WARNING_MICROS) {
        creditWarning = "Your AI is close to this month's limit for your plan. Upgrade if you expect a busy week.";
      }
    } else if (ai && ai.managedAiEnabled) {
      const balance = getAiBalance(user.id);
      if (balance !== null && balance !== undefined) {
        /* Enough for roughly one more conversation. Below that the next
           customer gets nothing, so stopping here is honest. */
        const ONE_CONVERSATION_MICROS = 500;
        const LOW_WARNING_MICROS = 250000;   // about $0.25, ~580 conversations

        if (balance < ONE_CONVERSATION_MICROS) {
          creditBlock = 'Your AI credit has run out. Top up on your dashboard and this AI employee starts again straight away.';
        } else if (balance < LOW_WARNING_MICROS) {
          creditWarning = `Your AI credit is running low ($${(balance / 1e6).toFixed(2)} left). Top up so your AI employee keeps answering.`;
        }
      }
    }
  }

  if (creditBlock) {
    return {
      status: 'no_credit',
      licensed: false,
      reason: creditBlock,
      seatPaid: true,          // so the app says "top up", not "subscribe"
      needsCredit: true,
      trialActive: billing.trialActive,
      trialDaysLeft: billing.trialDaysLeft,
      seatsHeld: billing.totalAllowedAgents,
      agentsOwned: owned.length,
      position: position + 1,
      checkedAt: new Date().toISOString(),
    };
  }

  return {
    status: licensed ? 'active' : 'expired',
    licensed,
    reason,
    /* Shown but not blocking — a warning the owner can act on before a
       customer ever notices. */
    creditWarning,
    trialActive: billing.trialActive,
    trialDaysLeft: billing.trialDaysLeft,
    seatsHeld: billing.totalAllowedAgents,
    agentsOwned: owned.length,
    position: position + 1,
    checkedAt: new Date().toISOString(),
  };
}

/* Stores the WhatsApp credentials a customer connected through Meta's
   Embedded Signup. The access token arrives already encrypted — this
   layer never sees it in plain text. */
async function saveWhatsappConnection(agentId, ownerId, conn) {
  const data = readDb();
  const agent = data.agents.find(a => a.id === agentId && a.ownerId === ownerId);
  if (!agent) return null;
  agent.whatsapp = {
    encryptedToken: conn.encryptedToken,
    verifyToken: conn.verifyToken || (agent.whatsapp && agent.whatsapp.verifyToken) || require('crypto').randomBytes(16).toString('hex'),
    wabaId: conn.wabaId,
    phoneNumberId: conn.phoneNumberId,
    displayNumber: conn.displayNumber || null,
    verifiedName: conn.name || null,
    connectedAt: new Date().toISOString(),
  };
  await writeDb(data);
  return agent.whatsapp;
}

async function clearWhatsappConnection(agentId, ownerId) {
  const data = readDb();
  const agent = data.agents.find(a => a.id === agentId && a.ownerId === ownerId);
  if (!agent) return null;
  delete agent.whatsapp;
  await writeDb(data);
  return true;
}

/* Used by the desktop app when it checks in, so the credentials reach
   the machine that actually runs the agent. */
/* Remembers where Meta was last told to deliver, and the verify token
   the agent will answer the challenge with. */
async function saveWhatsappRouting(agentId, runtimeKey, callbackUrl) {
  const data = readDb();
  const agent = data.agents.find(a => a.id === agentId && a.runtimeKey === runtimeKey);
  if (!agent || !agent.whatsapp) return null;
  agent.whatsapp.routedTo = callbackUrl;
  agent.whatsapp.routedAt = new Date().toISOString();
  await writeDb(data);
  return agent.whatsapp;
}

/* The verify token is generated here, once, when WhatsApp is first
   connected — so the app and Meta agree on it without the business
   ever having to invent or copy one. */
async function ensureWhatsappVerifyToken(agentId, ownerId) {
  const data = readDb();
  const agent = data.agents.find(a => a.id === agentId && a.ownerId === ownerId);
  if (!agent || !agent.whatsapp) return null;
  if (!agent.whatsapp.verifyToken) {
    agent.whatsapp.verifyToken = require('crypto').randomBytes(16).toString('hex');
    await writeDb(data);
  }
  return agent.whatsapp.verifyToken;
}

function getWhatsappConnectionByRuntimeKey(agentId, runtimeKey) {
  const agent = readDb().agents.find(a => a.id === agentId && a.runtimeKey === runtimeKey);
  return agent ? (agent.whatsapp || null) : null;
}

/* Stores one end-of-day report. Counts only — the same boundary as
   everything else that leaves a business's computer. Kept for 60 days
   so the dashboard can show a real trend without the file growing
   without limit. */
async function saveDailyReport(agentId, runtimeKey, report) {
  const data = readDb();
  const agent = data.agents.find(a => a.id === agentId && a.runtimeKey === runtimeKey);
  if (!agent) return null;
  if (!agent.dailyReports) agent.dailyReports = {};

  agent.dailyReports[report.date] = {
    conversations: Number(report.conversations) || 0,
    captured: Number(report.captured) || 0,
    flaggedForHuman: Number(report.flaggedForHuman) || 0,
    lowConfidence: Number(report.lowConfidence) || 0,
    avgResponseMs: Number(report.avgResponseMs) || 0,
    busiestHour: report.busiestHour === null || report.busiestHour === undefined ? null : Number(report.busiestHour),
    receivedAt: new Date().toISOString(),
  };

  const days = Object.keys(agent.dailyReports).sort();
  if (days.length > 60) days.slice(0, days.length - 60).forEach(d => delete agent.dailyReports[d]);

  await writeDb(data);
  return agent.dailyReports[report.date];
}

function getDailyReports(agentId, userId) {
  const agent = readDb().agents.find(a => a.id === agentId && a.ownerId === userId);
  if (!agent) return null;
  const reports = agent.dailyReports || {};
  return Object.keys(reports).sort().map(date => ({ date, ...reports[date] }));
}

/* =====================================================================
   INTEGRATION EVENT LOG
   A record of what each channel connection actually did, so a failed
   connection can be diagnosed instead of guessed at.

   Deliberately records WHAT HAPPENED, never WHAT WAS SAID. No message
   body, no caller audio, no captured data, and no credential ever
   reaches this log — a debugging trail that leaked conversations would
   undo the entire privacy model.
===================================================================== */
const MAX_EVENTS_PER_AGENT = 200;

async function logIntegrationEvent(agentId, event) {
  const data = readDb();
  const agent = data.agents.find(a => a.id === agentId);
  if (!agent) return null;
  if (!agent.integrationEvents) agent.integrationEvents = [];

  /* Anything that looks like a secret is stripped before storage
     rather than trusted not to be passed in. */
  const scrub = (s) => String(s == null ? '' : s)
    .replace(/EAA[A-Za-z0-9_-]{10,}/g, '[token]')
    .replace(/sk-[A-Za-z0-9_-]{10,}/g, '[key]')
    .replace(/AC[0-9a-fA-F]{32}/g, '[sid]')
    .slice(0, 300);

  agent.integrationEvents.unshift({
    at: new Date().toISOString(),
    channel: String(event.channel || 'unknown').slice(0, 24),
    provider: String(event.provider || '').slice(0, 24),
    type: String(event.type || '').slice(0, 48),
    ok: !!event.ok,
    detail: scrub(event.detail),
    providerEventId: event.providerEventId ? String(event.providerEventId).slice(0, 64) : null,
    durationMs: Number(event.durationMs) || null,
    /* ADDRESSES THE OWNER CAN ALLOW, AS DATA RATHER THAN AS PROSE.
       ----------------------------------------------------------------
       A refused website address is a decision the owner can take in one
       click, so the dashboard needs the address itself — not a sentence
       it has to pick apart. The first attempt put markers in `detail`
       and they were silently cut off, because detail is trimmed to 300
       characters and they were at the end. Data belongs in a field. */
    allow: Array.isArray(event.allow)
      ? event.allow.filter(Boolean).map(a => ({
        domain: String(a.domain || '').slice(0, 253),
        label: String(a.label || '').slice(0, 80),
      })).slice(0, 3)
      : null,
  });

  if (agent.integrationEvents.length > MAX_EVENTS_PER_AGENT) {
    agent.integrationEvents.length = MAX_EVENTS_PER_AGENT;
  }
  await writeDb(data);
  return agent.integrationEvents[0];
}

/* =====================================================================
   WORK THE OWNER'S COMPUTER HAS NOT COLLECTED YET
   ---------------------------------------------------------------------
   THE OWNER'S INSTRUCTION: whatever the agent is for, its job is to
   COMPLETE the job — place the order, file the complaint — and update
   the business's own system with it. Not to take a message.

   An order taken by phone was saved here and pushed to the owner's app
   over the open link. If that link was down — laptop shut, wifi gone,
   app not started yet — the push was dropped on the spot and NOTHING
   ever delivered it. The order existed on this platform and did not
   exist in the business. The owner's Orders screen was simply missing
   a customer who had been told, out loud, that their order was placed.

   So anything that must reach the business is kept here until the
   computer collects it. Bounded, because this is a delivery queue and
   not an archive: the platform's own copy of the record is the
   authority, and this is only the handover.
===================================================================== */
const MAX_PENDING_PER_AGENT = 200;

async function queueAgentDelivery(agentId, work) {
  const data = readDb();
  const agent = data.agents.find(a => a.id === agentId);
  if (!agent) return null;
  if (!agent.pendingDeliveries) agent.pendingDeliveries = [];

  const item = {
    id: 'del_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
    at: new Date().toISOString(),
    kind: String(work.kind || '').slice(0, 40),
    payload: work.payload || {},
  };
  agent.pendingDeliveries.push(item);
  if (agent.pendingDeliveries.length > MAX_PENDING_PER_AGENT) {
    agent.pendingDeliveries.splice(0, agent.pendingDeliveries.length - MAX_PENDING_PER_AGENT);
  }
  await writeDb(data);
  return item;
}

/** Everything waiting, oldest first. Read-only: nothing is removed
 *  until the computer confirms it has taken it. */
/* WHEN THIS APP LAST MANAGED TO COLLECT WORK.

   "Not connected" covered two completely different situations with one
   sentence, and they need opposite actions:

     - the app is not running          -> press Start
     - the app is running and reaching
       us, but its collection never
       completes                        -> something on the network is
                                           cutting the held request,
                                           and pressing Start forever
                                           will not help

   An owner given the first message for the second problem restarts a
   working employee over and over. So the moment of a successful
   collection is written down, and the page can tell them apart.

   Written at most once every five minutes. A poll lands every
   twenty-five seconds per agent, and a database write that often, per
   agent, would be a real cost for a note. */
const COLLECTED_NOTE_EVERY_MS = 5 * 60 * 1000;

async function noteAgentCollected(agentId) {
  const data = readDb();
  const agent = data.agents.find(a => a.id === agentId);
  if (!agent) return null;
  const last = agent.lastCollectedAt ? Date.parse(agent.lastCollectedAt) : 0;
  if (Number.isFinite(last) && Date.now() - last < COLLECTED_NOTE_EVERY_MS) return agent.lastCollectedAt;
  agent.lastCollectedAt = new Date().toISOString();
  await writeDb(data);
  return agent.lastCollectedAt;
}

function pendingAgentDeliveries(agentId) {
  const data = readDb();
  const agent = data.agents.find(a => a.id === agentId);
  return (agent && agent.pendingDeliveries) ? agent.pendingDeliveries.slice() : [];
}

/** Collected. Removed only once it has actually been handed over, so a
 *  computer that drops off mid-handover gets it again rather than
 *  losing it. */
async function clearAgentDelivery(agentId, id) {
  const data = readDb();
  const agent = data.agents.find(a => a.id === agentId);
  if (!agent || !agent.pendingDeliveries) return false;
  const before = agent.pendingDeliveries.length;
  agent.pendingDeliveries = agent.pendingDeliveries.filter(d => d.id !== id);
  if (agent.pendingDeliveries.length === before) return false;
  await writeDb(data);
  return true;
}

function getIntegrationEvents(agentId, userId, limit = 50) {
  const agent = readDb().agents.find(a => a.id === agentId && a.ownerId === userId);
  if (!agent) return null;
  return (agent.integrationEvents || []).slice(0, Math.min(limit, MAX_EVENTS_PER_AGENT));
}

/* The state of every channel for one agent, in the shape the dashboard
   needs. Derived from what is actually stored rather than a flag
   somebody remembered to update. */
function getChannelStates(agentId, userId) {
  const agent = readDb().agents.find(a => a.id === agentId && a.ownerId === userId);
  if (!agent) return null;

  const wa = agent.whatsapp;
  const events = agent.integrationEvents || [];
  const lastWaFailure = events.find(e => e.channel === 'whatsapp' && !e.ok);
  const lastWaSuccess = events.find(e => e.channel === 'whatsapp' && e.ok);

  let whatsappStatus = 'not_connected';
  if (wa && wa.routedTo) whatsappStatus = 'connected';
  else if (wa) whatsappStatus = 'connecting';
  // A failure more recent than the last success means it needs attention.
  if (wa && lastWaFailure && (!lastWaSuccess || lastWaFailure.at > lastWaSuccess.at)) {
    whatsappStatus = /token|auth|expired|oauth/i.test(lastWaFailure.detail || '')
      ? 'needs_reauth' : 'error';
  }

  const tw = agent.twilioConnectSid || agent.twilio;
  const phoneStatus = agent.phoneNumber ? 'connected' : (tw ? 'connecting' : 'not_connected');

  return {
    whatsapp: {
      status: whatsappStatus,
      number: wa?.displayNumber || null,
      business: wa?.verifiedName || null,
      routedTo: wa?.routedTo || null,
      connectedAt: wa?.connectedAt || null,
      lastError: whatsappStatus === 'error' || whatsappStatus === 'needs_reauth' ? lastWaFailure?.detail : null,
    },
    phone: {
      status: phoneStatus,
      number: agent.phoneNumber || null,
      provider: tw ? 'twilio' : null,
    },
    website: {
      /* A local address is NOT a working website connection — the
         snippet on a customer's site cannot reach localhost. Only a
         public address counts, otherwise this card claims "Connected"
         for an agent that has never run. */
      status: /^https?:\/\/(?!localhost|127\.0\.0\.1)/.test(agent.runtimeUrl || '')
        ? 'connected' : 'not_connected',
      snippetReady: !!agent.runtimeUrl,
    },
  };
}

/* =====================================================================
   MOVING A CHANNEL BETWEEN AGENTS
   A business with several AI employees needs to decide which one
   answers which number. Moving is atomic: the channel is detached from
   the old agent and attached to the new one in a single write, so a
   crash in between cannot leave the same WhatsApp number answered by
   two agents — or by none.
===================================================================== */
async function moveChannelToAgent(channel, fromAgentId, toAgentId, userId) {
  const data = readDb();
  const from = data.agents.find(a => a.id === fromAgentId && a.ownerId === userId);
  const to = data.agents.find(a => a.id === toAgentId && a.ownerId === userId);
  if (!from || !to) return { ok: false, error: 'Agent not found.' };
  if (from.id === to.id) return { ok: false, error: 'That channel is already on this AI employee.' };

  if (channel === 'whatsapp') {
    if (!from.whatsapp) return { ok: false, error: 'That AI employee has no WhatsApp connection.' };
    if (to.whatsapp) return { ok: false, error: `${to.name} already has WhatsApp connected. Disconnect it there first.` };
    to.whatsapp = from.whatsapp;
    delete from.whatsapp;
    /* The routing must be re-established: Meta is currently pointing at
       the OLD agent's computer address. Clearing it makes the dashboard
       show "Connecting" until the new agent registers, which is the
       truth rather than a stale "Connected". */
    delete to.whatsapp.routedTo;
    delete to.whatsapp.routedAt;
  } else if (channel === 'phone') {
    if (!from.phoneNumber) return { ok: false, error: 'That AI employee has no phone number.' };
    if (to.phoneNumber) return { ok: false, error: `${to.name} already has a phone number.` };
    to.phoneNumber = from.phoneNumber;
    to.twilioConnectSid = from.twilioConnectSid;
    delete from.phoneNumber;
  } else {
    return { ok: false, error: 'Unknown channel.' };
  }

  await writeDb(data);
  return { ok: true, from: from.name, to: to.name };
}

/* Business hours. Outside them the AI employee still answers, but says
   the business is closed and takes a message rather than promising
   something nobody will action until Monday. */
async function setBusinessHours(agentId, userId, hours) {
  const data = readDb();
  const agent = data.agents.find(a => a.id === agentId && a.ownerId === userId);
  if (!agent) return null;

  if (!hours || hours.enabled === false) {
    agent.businessHours = { enabled: false };
    await writeDb(data);
    return agent.businessHours;
  }

  const clean = {};
  const DAYS = ['mon','tue','wed','thu','fri','sat','sun'];
  for (const d of DAYS) {
    const v = hours.days?.[d];
    if (!v || v.closed) { clean[d] = { closed: true }; continue; }
    // Reject anything that is not a real HH:MM — a malformed time here
    // would silently make an agent think it is always closed.
    const ok = (t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(t || ''));
    if (!ok(v.open) || !ok(v.close)) { clean[d] = { closed: true }; continue; }
    clean[d] = { closed: false, open: v.open, close: v.close };
  }
  agent.businessHours = {
    enabled: true,
    timezone: String(hours.timezone || 'local').slice(0, 64),
    days: clean,
    closedMessage: String(hours.closedMessage || '').slice(0, 300),
  };
  await writeDb(data);
  return agent.businessHours;
}

/* =====================================================================
   CHANNEL BINDINGS — tenant → agent → channel
   Credentials are encrypted at rest with the same AES-256-GCM scheme
   used for WhatsApp tokens. They are decrypted only at the moment an
   adapter needs them and never returned to a browser.
===================================================================== */
const CH_ALGO = 'aes-256-gcm';

/* =====================================================================
   THE KEY THAT PROTECTS EVERY CUSTOMER'S META TOKENS
   ---------------------------------------------------------------------
   Meta's data security requirements state that it "generally expects
   that all User Data and/or Device User Data stored at rest is
   encrypted", and that credentials should live in a token vault. This
   is that vault: every channel's access tokens are sealed with
   AES-256-GCM before they touch the disk.

   THE FAULT THAT WAS HERE. The key was derived from whichever secret
   the deployment happened to have, falling back to an empty string:

       sha256('channel-vault:' + '')

   That is a fixed, published value. Anyone who can read the database
   file — a leaked backup, a shared disk, a misconfigured host — could
   derive it in one line and decrypt every business's Meta tokens, then
   read and send messages as any of those businesses. The encryption
   would have looked completely normal while protecting nothing.

   It now FAILS CLOSED. With no secret configured, nothing is encrypted
   and nothing is stored, because storing a customer's token under a
   key the whole world can compute is worse than refusing the
   connection: the refusal is visible and fixable, the false safety is
   neither.
===================================================================== */
const MIN_VAULT_SECRET = 24;

function vaultSecret() {
  return process.env.CHANNEL_SECRET_KEY
    || process.env.WHATSAPP_TOKEN_KEY
    || process.env.JWT_SECRET
    || '';
}

/* Reported by the health endpoint and the admin panel, so a deployment
   that cannot protect tokens says so somewhere a person looks rather
   than only at the moment a connection is attempted. */
function vaultStatus() {
  const raw = vaultSecret();
  const dedicated = !!(process.env.CHANNEL_SECRET_KEY || process.env.WHATSAPP_TOKEN_KEY);
  if (!raw) {
    return {
      ok: false,
      reason: 'No CHANNEL_SECRET_KEY (or JWT_SECRET) is set, so customer access tokens cannot be '
        + 'encrypted. Channel connections are refused rather than stored unprotected.',
    };
  }
  if (raw.length < MIN_VAULT_SECRET) {
    return {
      ok: false,
      reason: `The secret protecting customer access tokens is only ${raw.length} characters. `
        + `It must be at least ${MIN_VAULT_SECRET}.`,
    };
  }
  return {
    ok: true,
    dedicated,
    /* Sharing one secret between session signing and the token vault
       means rotating it to sign people out also makes every stored
       token unreadable, and every business has to reconnect. Worth
       saying before that happens rather than after. */
    note: dedicated ? null
      : 'Customer tokens are encrypted with JWT_SECRET because CHANNEL_SECRET_KEY is not set. '
        + 'Set a separate CHANNEL_SECRET_KEY so that rotating your login secret does not force '
        + 'every business to reconnect their channels.',
    /* THE EXACT THING TO DO, not just the reason to do it.
       The note explained the risk and left the owner to work out the
       command, the place and whether it was safe to do now. It is safe
       to do now: a token written under the old secret is still readable
       afterwards (see decryptChannelSecrets) and is re-encrypted under
       the new key the next time its binding is saved. */
    fix: dedicated ? null
      : 'Add CHANNEL_SECRET_KEY to your hosting environment with a fresh random value — '
        + 'generate one with: openssl rand -hex 32 — then redeploy. Already-connected channels '
        + 'keep working: they are read with the old secret and re-encrypted under the new key by '
        + 'themselves. Once set, do not change it again.',
    where: dedicated ? null
      : 'Render → your service → Environment → Add Environment Variable',
  };
}

function channelKey() {
  const raw = vaultSecret();
  if (!raw || raw.length < MIN_VAULT_SECRET) {
    /* Thrown, not defaulted. Every caller treats a throw as "this
       channel cannot be connected", which is the correct outcome. */
    const err = new Error(
      'Customer access tokens cannot be encrypted because this deployment has no '
      + 'CHANNEL_SECRET_KEY (or JWT_SECRET) of at least ' + MIN_VAULT_SECRET + ' characters. '
      + 'Set one in your hosting environment — generate it with: openssl rand -hex 32');
    err.code = 'vault_unconfigured';
    throw err;
  }
  return require('crypto').createHash('sha256').update('channel-vault:' + raw).digest();
}

function encryptSecrets(obj) {
  const iv = require('crypto').randomBytes(12);
  const cipher = require('crypto').createCipheriv(CH_ALGO, channelKey(), iv);
  const enc = Buffer.concat([cipher.update(JSON.stringify(obj || {}), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv.toString('base64'), tag.toString('base64'), enc.toString('base64')].join('.');
}

/* =====================================================================
   ADDING A DEDICATED VAULT KEY MUST NOT ORPHAN WHAT IS ALREADY STORED
   ---------------------------------------------------------------------
   The admin panel advises setting a separate CHANNEL_SECRET_KEY, so
   that rotating the login secret does not make every stored customer
   token unreadable. Good advice — with a trap in it.

   The encryption key is derived from the FIRST of CHANNEL_SECRET_KEY,
   WHATSAPP_TOKEN_KEY, JWT_SECRET that is set. So a deployment that has
   been running on JWT_SECRET, and then follows the advice and adds a
   CHANNEL_SECRET_KEY, changes the key out from under everything already
   encrypted. Every connected channel's token becomes unreadable in the
   same instant — and because an unreadable blob returns {} rather than
   throwing, it fails SILENTLY: the channels still look connected and
   simply stop working.

   Doing the recommended thing would have broken the product.

   So a decrypt tries the key in use and then the OTHER candidates. A
   token written under the old secret is still readable after a
   dedicated key is introduced, and it is re-encrypted under the new key
   the next time that binding is saved. Nothing is weakened: each
   candidate still has to produce a valid GCM tag, which a wrong key
   cannot.
===================================================================== */
function vaultKeyCandidates() {
  const raws = [
    process.env.CHANNEL_SECRET_KEY,
    process.env.WHATSAPP_TOKEN_KEY,
    process.env.JWT_SECRET,
  ].filter(v => v && String(v).length >= MIN_VAULT_SECRET);

  const seen = new Set();
  const keys = [];
  for (const raw of raws) {
    if (seen.has(raw)) continue;
    seen.add(raw);
    keys.push(require('crypto').createHash('sha256').update('channel-vault:' + raw).digest());
  }
  return keys;
}

function decryptChannelSecrets(binding) {
  if (!binding || !binding.encryptedSecrets) return {};
  const [iv, tag, data] = String(binding.encryptedSecrets).split('.');
  if (!iv || !tag || !data) return {};

  for (const key of vaultKeyCandidates()) {
    try {
      const d = require('crypto').createDecipheriv(CH_ALGO, key, Buffer.from(iv, 'base64'));
      d.setAuthTag(Buffer.from(tag, 'base64'));
      const out = Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
      return JSON.parse(out);
    } catch {
      // Wrong key, or a damaged blob. Try the next candidate.
    }
  }

  /* A tampered or genuinely unreadable blob yields nothing rather than
     throwing, so one damaged binding cannot take down every channel. */
  return {};
}

async function saveChannelBinding(agentId, ownerId, channelId, { secrets, details }) {
  const data = readDb();
  const agent = data.agents.find(a => a.id === agentId && a.ownerId === ownerId);
  if (!agent) return null;
  if (!agent.channels) agent.channels = {};
  agent.channels[channelId] = {
    channelId,
    tenantId: ownerId,
    encryptedSecrets: encryptSecrets(secrets),
    /* The website's own domain, stored in the clear.

       It was only inside the encrypted secrets, which the public widget
       path cannot read — so the origin check had nothing to compare
       against and silently allowed every site. A domain name is not a
       secret; it is printed on the shop window. Keeping it readable is
       what lets us refuse a stranger's page. */
    domain: (details && details.domain) || (secrets && secrets.domain) || null,
    /* EVERY domain this chat may appear on, not just one.
       -----------------------------------------------------------------
       Almost nobody builds a website on the domain it finally lives on:
       a site builder previews on a generated host, a deploy gets a
       *.netlify.app address first, a shop has a staging site. With one
       domain allowed, the widget loaded on all of those and was refused,
       and nothing told the owner why.

       `domain` above is kept as it was so nothing that reads it breaks;
       this is the full list, and website-session.js reads both. */
    domains: (details && Array.isArray(details.domains) && details.domains.length)
      ? details.domains
      : [(details && details.domain) || (secrets && secrets.domain) || null].filter(Boolean),
    details: details || {},
    connectedAt: new Date().toISOString(),
    lastHealth: { ok: true, checkedAt: new Date().toISOString() },
  };
  await writeDb(data);
  return agent.channels[channelId];
}

/* =====================================================================
   WHEN A CUSTOMER REVOKES THE APP IN THEIR META SETTINGS
   ---------------------------------------------------------------------
   Meta's deauthorize callback tells us only the Meta user id of the
   person who removed the app. Every channel that person connected has
   stopped working at that instant, whatever our records say.

   The channels are NOT deleted. The business may have months of
   conversation history attached, and throwing that away because someone
   clicked Remove in Facebook would be its own fault. They are marked as
   needing reconnection, which is what the dashboard then shows instead
   of a confident, wrong "Connected".
===================================================================== */
async function markMetaChannelsRevoked(metaUserId) {
  if (!metaUserId) return [];
  const data = readDb();
  const affected = [];

  for (const agent of data.agents || []) {
    for (const [channelId, binding] of Object.entries(agent.channels || {})) {
      if (!binding || !binding.details) continue;
      if (String(binding.details.metaUserId || '') !== String(metaUserId)) continue;

      binding.details.revokedAt = new Date().toISOString();
      binding.details.needsReconnect = true;
      binding.lastHealth = {
        ok: false,
        checkedAt: new Date().toISOString(),
        error: 'The person who connected this channel removed the app in their Meta settings.',
      };
      affected.push({ agentId: agent.id, channel: channelId });
    }
  }

  if (affected.length) await writeDb(data);
  return affected;
}

/* =====================================================================
   A DATA DELETION REQUEST FROM META
   ---------------------------------------------------------------------
   Required by Meta before it will review the app, and a legal
   obligation besides. What is removed is the data belonging to the
   person who asked: the channels they connected, and the conversations
   that came through them.

   The request itself is recorded so the status page can answer
   honestly, which is the whole point of the confirmation code Meta
   shows them.
===================================================================== */
async function deleteMetaUserData(metaUserId, confirmationCode) {
  const data = readDb();
  if (!data.deletionRequests) data.deletionRequests = [];

  let channelsDisconnected = 0;
  let conversationsRemoved = 0;
  const touchedAgents = new Set();

  for (const agent of data.agents || []) {
    for (const [channelId, binding] of Object.entries(agent.channels || {})) {
      if (!binding || !binding.details) continue;
      if (String(binding.details.metaUserId || '') !== String(metaUserId)) continue;

      delete agent.channels[channelId];
      channelsDisconnected++;
      touchedAgents.add(agent.id);

      /* The conversations that arrived through that channel go with it:
         they are the messages of the person who asked to be forgotten. */
      if (Array.isArray(data.conversations)) {
        const before = data.conversations.length;
        data.conversations = data.conversations.filter(
          c => !(c.agentId === agent.id && c.channel === channelId));
        conversationsRemoved += before - data.conversations.length;
      }
    }
  }

  /* Recorded whether or not anything was found. A person who asks about
     data we never held still deserves a straight answer. */
  data.deletionRequests = data.deletionRequests.filter(r => r.confirmationCode !== confirmationCode);
  data.deletionRequests.push({
    confirmationCode,
    /* The Meta user id is kept only as a one-way hash: retaining the
       plain identifier of someone who asked to be deleted would defeat
       the request. The hash is enough to recognise a repeat. */
    subject: crypto.createHash('sha256').update('meta:' + String(metaUserId)).digest('hex').slice(0, 32),
    status: 'completed',
    requestedAt: new Date().toISOString(),
    completedAt: new Date().toISOString(),
    channelsDisconnected,
    conversationsRemoved,
  });

  /* Bounded, like everything else that accumulates forever. */
  if (data.deletionRequests.length > 5000) {
    data.deletionRequests = data.deletionRequests.slice(-4000);
  }

  await writeDb(data);
  return { channelsDisconnected, conversationsRemoved, agents: [...touchedAgents] };
}

function getDeletionRequest(confirmationCode) {
  if (!confirmationCode) return null;
  const list = readDb().deletionRequests || [];
  return list.find(r => r.confirmationCode === confirmationCode) || null;
}

/* =====================================================================
   DELETING A BUSINESS AND EVERYTHING THAT BELONGED TO IT
   ---------------------------------------------------------------------
   Meta's Data Protection Assessment asks how Platform Data is deleted,
   and the GDPR requires erasure on request. Both need this to remove
   everything, not merely to hide the account.

   Each place a business's data can hide is cleared explicitly rather
   than relying on a cascade, because there is no cascade in a JSON
   file: anything not named here would simply stay. That includes their
   agents' Meta access tokens, which are the most sensitive thing we
   hold on anyone's behalf.

   WHAT IS KEPT, DELIBERATELY: a dated note that an account was deleted,
   with no identifying detail beyond a one-way hash of the email. It is
   how we can answer "did you delete my data?" months later without
   retaining the person who asked. Nothing in it can be used to
   reconstruct the account.
===================================================================== */
async function deleteAccountAndData(userId) {
  const data = readDb();
  const user = (data.users || []).find(u => u.id === userId);
  if (!user) return { agents: 0, channels: 0, found: false };

  const agents = (data.agents || []).filter(a => a.ownerId === userId);
  let channels = 0;
  for (const a of agents) channels += Object.keys(a.channels || {}).length;

  /* The agents themselves, with their channel bindings, integration
     events and encrypted tokens. */
  data.agents = (data.agents || []).filter(a => a.ownerId !== userId);

  /* Voice: connections and call records, which carry caller numbers. */
  if (data.voice) {
    if (Array.isArray(data.voice.connections)) {
      data.voice.connections = data.voice.connections.filter(c => c.business_id !== userId);
    }
    if (Array.isArray(data.voice.calls)) {
      data.voice.calls = data.voice.calls.filter(c => c.business_id !== userId);
    }
  }

  /* Anything else keyed by the business. Each is named on purpose: a
     list left out here is data that survives a deletion request. */
  for (const key of ['connections', 'conversations', 'tickets', 'aiSettings', 'phoneConnections']) {
    if (Array.isArray(data[key])) {
      data[key] = data[key].filter(row => {
        const owner = row.business_id || row.ownerId || row.userId || row.tenantId;
        return owner !== userId;
      });
    } else if (data[key] && typeof data[key] === 'object') {
      delete data[key][userId];
    }
  }

  /* And the account. */
  data.users = (data.users || []).filter(u => u.id !== userId);

  if (!Array.isArray(data.deletedAccounts)) data.deletedAccounts = [];
  data.deletedAccounts.push({
    at: new Date().toISOString(),
    /* A hash, not the address. Keeping the email of someone who asked
       to be erased would defeat the request. */
    subject: crypto.createHash('sha256').update('account:' + String(user.email || userId)).digest('hex').slice(0, 32),
    agents: agents.length,
    channels,
  });
  if (data.deletedAccounts.length > 5000) data.deletedAccounts = data.deletedAccounts.slice(-4000);

  await writeDb(data);
  return { agents: agents.length, channels, found: true };
}

/* =====================================================================
   THE ADMIN AUDIT TRAIL
   ---------------------------------------------------------------------
   Behind the admin key sit two actions that can end a business: the
   backup, which hands over every account and every Meta token in one
   file, and the restore, which replaces all of them. Nothing recorded
   that either had ever happened.

   If that key ever leaks, this log is the difference between knowing
   what was taken and when, and having no idea at all.

   WHAT IS DELIBERATELY NOT STORED: the raw network address. It is
   personal data, and a truncated hash answers the only question this
   log needs to answer — whether two entries came from the same place —
   without keeping an identifier for every visit.
===================================================================== */
const MAX_ADMIN_ACTIONS = 2000;

async function recordAdminAction(entry) {
  const data = readDb();
  if (!Array.isArray(data.adminActions)) data.adminActions = [];

  data.adminActions.push({
    at: new Date().toISOString(),
    action: String(entry.action || 'unknown').slice(0, 120),
    ok: entry.ok !== false,
    status: Number(entry.status) || null,
    ms: Number(entry.ms) || null,
    origin: entry.origin || null,
    userAgent: entry.userAgent || null,
  });

  /* Bounded, like every other list here. The newest are the ones worth
     keeping, so the oldest go first. */
  if (data.adminActions.length > MAX_ADMIN_ACTIONS) {
    data.adminActions = data.adminActions.slice(-MAX_ADMIN_ACTIONS);
  }

  await writeDb(data);
  return true;
}

function listAdminActions({ limit = 100 } = {}) {
  const all = readDb().adminActions || [];
  return all.slice(-Math.max(1, Math.min(limit, MAX_ADMIN_ACTIONS))).reverse();
}

/* =====================================================================
   FIWANO — FINDING THE AGENT, AND REMEMBERING A CONNECTION IN PROGRESS
   ---------------------------------------------------------------------
   A Fiwano webhook identifies the channel by Fiwano's own channel id
   and nothing else, so that is what has to be matched. It is kept in
   the binding's details, in the clear, because this lookup runs on
   every inbound message and decrypting every business's secrets to
   find one channel would be absurd. A channel id is an account
   identifier, not a credential.
===================================================================== */
function findAgentByFiwanoChannel(fiwanoChannelId) {
  if (!fiwanoChannelId) return null;
  const wanted = String(fiwanoChannelId);
  const data = readDb();

  for (const agent of data.agents || []) {
    for (const [channelId, binding] of Object.entries(agent.channels || {})) {
      const d = (binding && binding.details) || {};
      if (String(d.fiwanoChannelId || '') === wanted) {
        return { agentId: agent.id, channelId, binding };
      }
    }
  }
  return null;
}

/* The customer leaves to Meta's consent screen and comes back to one
   fixed address carrying only a code, so which agent they were
   connecting has to survive the round trip. Short-lived on purpose:
   Fiwano's code expires in five minutes, so a session outliving that
   is of no use to anyone except someone guessing. */
const FIWANO_SESSION_TTL_MS = 15 * 60 * 1000;

async function rememberFiwanoSession(sessionId, { agentId, ownerId, channelId, expiresAt }) {
  if (!sessionId) return null;
  const data = readDb();
  if (!Array.isArray(data.fiwanoSessions)) data.fiwanoSessions = [];

  const now = Date.now();
  data.fiwanoSessions = data.fiwanoSessions
    .filter(s => new Date(s.expiresAt || 0).getTime() > now)
    .slice(-200);

  data.fiwanoSessions.push({
    sessionId: String(sessionId),
    agentId, ownerId, channelId,
    expiresAt: expiresAt || new Date(now + FIWANO_SESSION_TTL_MS).toISOString(),
  });

  await writeDb(data);
  return true;
}

function findFiwanoSession(sessionId) {
  if (!sessionId) return null;
  const list = readDb().fiwanoSessions || [];
  const row = list.find(s => s.sessionId === String(sessionId));
  if (!row) return null;
  if (new Date(row.expiresAt || 0).getTime() <= Date.now()) return null;
  return row;
}

/* Used once and then gone, so a code cannot be replayed. */
async function consumeFiwanoSession(sessionId) {
  const data = readDb();
  if (!Array.isArray(data.fiwanoSessions)) return false;
  const before = data.fiwanoSessions.length;
  data.fiwanoSessions = data.fiwanoSessions.filter(s => s.sessionId !== String(sessionId));
  if (data.fiwanoSessions.length === before) return false;
  await writeDb(data);
  return true;
}

/* =====================================================================
   EVERY AGENT CONNECTED TO ONE CHANNEL, FOR A BACKGROUND SWEEP
   ---------------------------------------------------------------------
   A maintenance job runs with no logged-in user, so every accessor
   above it — all of which take an ownerId — is unusable. The
   alternative is a job that reaches into readDb() and decrypts
   secrets itself, which puts the vault key in a second place and makes
   a key rotation break something nobody is looking at.

   So this is purpose-built and narrow: one channel, the agent and
   owner ids needed to save it back, and the decrypted secrets.
   Decryption stays in this file, where the key candidates are.

   Added for Instagram Login, whose tokens expire after sixty days and
   cannot be refreshed afterwards — see
   channels/instagram-token-renewal.js.
===================================================================== */
function agentsWithChannel(channelId) {
  const data = readDb();
  const out = [];
  for (const agent of data.agents || []) {
    const binding = agent.channels && agent.channels[channelId];
    if (!binding) continue;
    out.push({
      agentId: agent.id,
      ownerId: agent.ownerId,
      binding,
      secrets: decryptChannelSecrets(binding),
    });
  }
  return out;
}

function getChannelBindings(agentId, ownerId) {
  const agent = readDb().agents.find(a => a.id === agentId && a.ownerId === ownerId);
  return agent ? (agent.channels || {}) : null;
}

/* Used by the webhook route, where there is no logged-in user — the
   provider is calling. Tenant isolation is preserved because the
   binding itself carries the tenant id. */
/* =====================================================================
   FIND THE AGENT FROM A META ACCOUNT ID
   ---------------------------------------------------------------------
   Meta does NOT put an agent id in its webhooks. For Messenger and
   Instagram there is one callback URL for the whole app, and every
   delivery says only which Page or Instagram account it belongs to:

     { "entry": [ { "id": "<page or ig id>", "messaging": [...] } ] }

   So the only way to know whose agent it is, is to look up that id.
   Nothing did this, which meant real Messenger and Instagram messages
   had nowhere to go — our webhook needed the agent in the URL, and
   Meta will never put it there.
===================================================================== */
function findAgentByMetaAccountId(channelId, externalId) {
  if (!externalId) return null;
  const wanted = String(externalId);
  const data = readDb();
  for (const agent of data.agents || []) {
    const binding = agent.channels && agent.channels[channelId];
    if (!binding) continue;
    const d = binding.details || {};
    /* phoneNumberId was missing, and for WhatsApp it is the id Meta
       actually puts on the message: the webhook carries
       value.metadata.phone_number_id, not the WABA id. A binding that
       stored only its phone number id was therefore unroutable. */
    const ids = [d.accountId, d.externalAccountId, d.pageId, d.resourceId, d.igId, d.wabaId, d.phoneNumberId]
      .filter(Boolean).map(String);
    if (ids.includes(wanted)) return { agentId: agent.id, binding };
  }
  /* Also look in the connection records, which the OAuth path writes. */
  for (const conn of data.connections || []) {
    if (conn.channel !== channelId) continue;
    const ids = [conn.external_account_id, conn.external_resource_id].filter(Boolean).map(String);
    if (ids.includes(wanted)) {
      const agent = (data.agents || []).find(a => a.id === conn.agent_id);
      const binding = agent && agent.channels ? agent.channels[channelId] : null;
      if (agent) return { agentId: agent.id, binding: binding || null };
    }
  }
  return null;
}

function getChannelBindingPublic(agentId, channelId) {
  const agent = readDb().agents.find(a => a.id === agentId);
  return agent?.channels?.[channelId] || null;
}

/* =====================================================================
   A WEBSITE THAT IS SET UP IN ONE STORE AND NOT THE OTHER
   ---------------------------------------------------------------------
   THE OWNER'S REPORT: the chat bubble says "this chat is not switched
   on for this site", on a website they had added in the dashboard.

   A business that set its website up on an older release has a
   CONNECTION RECORD carrying the domains it typed, a snippet it was
   given, and no BINDING — and the binding is the copy the public widget
   reads. Setting the domains again now creates it (see
   setWebsiteDomains), but that requires the owner to know to go and do
   it, on a screen that was telling them everything was fine.

   This repairs it the moment the widget asks, from the owner's OWN
   connection record and nothing else. So a business in that state is
   fixed by someone loading a page with the chat on it, which is what
   they were already trying to do.

   WHY THIS IS SAFE WITHOUT A LOGGED-IN OWNER. It invents nothing. The
   domains come from the connection record the owner filled in, so the
   allow-list the widget is then checked against is exactly the one they
   configured — a stranger's website is refused before and after. It
   also only ever acts when a non-disconnected website connection
   already exists, so it cannot switch on a channel nobody set up, and
   it cannot revive one that was deliberately disconnected.
===================================================================== */
async function repairWebsiteBinding(agentId) {
  const data = readDb();
  const agent = data.agents.find(a => a.id === agentId);
  if (!agent) return null;
  if (agent.channels && agent.channels.website) return agent.channels.website;

  const conn = _connRoot(data).find(c => c.agent_id === agentId
    && c.channel === 'website'
    && c.status !== conns.STATUS.DISCONNECTED);
  if (!conn) return null;

  const meta = conn.metadata || {};
  const domains = [
    ...(Array.isArray(meta.domains) ? meta.domains : []),
    meta.domain,
    conn.external_account_id,
    conn.display_identifier,
  ].map(d => String(d || '').trim().toLowerCase()).filter(Boolean);

  const clean = [...new Set(domains)];
  /* No domain anywhere means the owner never finished setting it up,
     and switching the chat on for every website in the world is not a
     repair. */
  if (!clean.length) return null;

  if (!agent.channels) agent.channels = {};
  agent.channels.website = {
    channelId: 'website',
    tenantId: agent.ownerId,
    encryptedSecrets: encryptSecrets({ domain: clean[0] }),
    domain: clean[0],
    domains: clean,
    details: { domain: clean[0], domains: clean, ...(meta.snippet ? { snippet: meta.snippet } : {}) },
    connectedAt: conn.connected_at || new Date().toISOString(),
    lastHealth: { ok: true, checkedAt: new Date().toISOString() },
    repairedAt: new Date().toISOString(),
  };
  await writeDb(data);
  console.warn(`[website] ${agentId} had a website connection with no binding — the chat would `
    + `have refused every visitor. Rebuilt it from the connection record (${clean.join(', ')}).`);
  return agent.channels.website;
}

/* =====================================================================
   THE SNIPPET IS ON A REAL PAGE
   ---------------------------------------------------------------------
   The widget asks for a session the moment it loads, which is the only
   moment we can learn that the owner pasted the code correctly. Before
   this, a website connection stayed "Configuring" until somebody
   actually chatted — so an owner who had installed it perfectly had no
   way to tell, and an owner who had installed it wrongly got exactly
   the same silence.

   Takes no ownerId: the widget is served to a stranger's browser and
   there is no logged-in user on the request. It can only ever set these
   two fields on a binding that already exists, which is why that is
   safe.
===================================================================== */
async function markWebsiteInstalled(agentId, domain) {
  const data = readDb();
  const agent = data.agents.find(a => a.id === agentId);
  const binding = agent && agent.channels && agent.channels.website;
  if (!binding) return null;

  const first = !binding.installedAt;
  binding.installedAt = binding.installedAt || new Date().toISOString();
  binding.lastSeenOn = domain || binding.lastSeenOn || null;

  /* =====================================================================
     THE CARD HAS TO SAY SO, AND IT WAS READING THE OTHER STORE
     ---------------------------------------------------------------------
     THE OWNER'S REPORT: "on the Hire Alien website the website channel
     code does not show connected" — it sat on "Finishing setup…".

     It sat there forever, and it would have done so on a perfectly
     installed widget, because of the two-stores problem that keeps
     producing faults in this product:

       - the BINDING is what the public widget endpoint reads to decide
         whether the chat may answer. This function marks it installed.
       - the CONNECTION RECORD is what the dashboard card reads. The
         website setup leaves it on `configuring`, meaning "we have given
         you a snippet, we have not seen it anywhere yet".

     Nothing ever advanced the second one. The widget could load, be
     issued a session and answer customers all day while the dashboard
     went on telling the owner their setup was unfinished — which is
     indistinguishable from a setup that genuinely failed, so the
     reasonable thing for an owner to do is tear it out and paste it
     again.

     Verified before the change by loading the widget from the connected
     domain against a real server and then reading the card: status
     `configuring`.

     Advanced here rather than in the route because this is the one
     function that learns the snippet is on a real page, and both stores
     should learn it at the same moment.

     NO ownerId IS AVAILABLE HERE and that is correct: the caller is a
     stranger's browser on the business's website. It is safe because
     the only thing this can do is move a website connection that
     already exists, for this agent, from configuring to connected —
     and it does it only when the origin check has already passed. */
  const conn = _connRoot(data).find(c => c.agent_id === agentId
    && c.channel === 'website'
    && c.status !== conns.STATUS.DISCONNECTED);
  let connAdvanced = false;
  if (conn && conn.status !== conns.STATUS.CONNECTED) {
    conns.transition(conn, conns.STATUS.CONNECTED, {
      metadata: { ...(conn.metadata || {}), installed: true, installedOn: domain || null },
    });
    connAdvanced = true;
  }

  /* The early return is AFTER the connection check on purpose. It used
     to come first, so an agent whose binding was already marked
     installed — every reload after the very first — skipped the write
     entirely. A card left on "Finishing setup" by an older release
     would then never be corrected, because the one code path that could
     fix it returned before doing anything. */
  /* Reported so the caller can tell "already right" from "nothing I
     could do", and stop retrying only in the first case. Returning the
     binding alone could not express that, which is what let a stuck
     card survive. */
  const connectionConnected = !!conn && conn.status === conns.STATUS.CONNECTED;
  /* A COPY, not the stored binding with an extra field bolted on. This
     value describes the OTHER store and has no business being written
     into this one — and the stored object is what gets persisted. */
  const report = { ...binding, connectionConnected };

  if (!first && binding.lastSeenOn === domain && !connAdvanced) return report;

  await writeDb(data);
  return report;
}

/* The owner adding or removing a domain later — a preview address, a
   staging site, the real domain once it is live. */
async function setWebsiteDomains(agentId, ownerId, domains) {
  const data = readDb();
  const agent = data.agents.find(a => a.id === agentId && a.ownerId === ownerId);
  if (!agent) return null;

  const clean = [...new Set((domains || []).map(d => String(d || '').trim().toLowerCase()).filter(Boolean))];

  /* =====================================================================
     IT HAS TO CREATE THE BINDING, NOT GIVE UP WHEN THERE ISN'T ONE
     ---------------------------------------------------------------------
     THE OWNER'S REPORT: "in the channels section, in the website
     channel, I pasted the URL and clicked Add this website, and still it
     doesn't show connected — it says Finishing setup" — and the chat
     bubble said "this chat is not switched on for this site".

     Both of those came from the line that used to be here:

         if (!binding) return null;

     The BINDING is the copy the public widget reads to decide whether
     the chat may answer at all. The CONNECTION RECORD is what the
     dashboard card reads. Adding a website wrote the connection record,
     called this, and this quietly did nothing because there was no
     binding yet — then the route answered 200 with the new domain
     listed, so the owner was told it had worked.

     A business reaches that state by having set the website up on an
     older release, before the binding was written at setup time. The
     only path that could have repaired it was the one that bails out
     here, so it could never recover: adding the domain again reported
     success every time and changed nothing.

     Reproduced before the change by removing the binding from an
     account, adding a website through the real endpoint — 200, domains
     listed — and then asking for a widget session: 403, "This chat is
     not switched on."

     So a missing binding is now CREATED from the same domains. The
     owner's intent is unambiguous: they typed a website into the
     website channel and pressed a button called Add this website.
  ===================================================================== */
  if (!agent.channels) agent.channels = {};
  if (!agent.channels.website) {
    agent.channels.website = {
      channelId: 'website',
      tenantId: ownerId,
      encryptedSecrets: encryptSecrets({ domain: clean[0] || null }),
      details: {},
      connectedAt: new Date().toISOString(),
      lastHealth: { ok: true, checkedAt: new Date().toISOString() },
    };
  }

  const binding = agent.channels.website;
  binding.domains = clean;
  /* Kept in step so anything still reading the single field agrees with
     the list rather than contradicting it. */
  binding.domain = clean[0] || null;
  /* A binding that was disconnected and is now being given a website
     again is being switched back on, which is what the owner is asking
     for by adding one. */
  binding.disconnected = false;
  await writeDb(data);
  return binding;
}

async function saveChannelHealth(agentId, ownerId, channelId, health) {
  const data = readDb();
  const agent = data.agents.find(a => a.id === agentId && a.ownerId === ownerId);
  if (!agent?.channels?.[channelId]) return null;
  agent.channels[channelId].lastHealth = { ok: !!health.ok, error: health.error || null, checkedAt: new Date().toISOString() };
  await writeDb(data);
  return agent.channels[channelId].lastHealth;
}

async function removeChannelBinding(agentId, ownerId, channelId) {
  const data = readDb();
  const agent = data.agents.find(a => a.id === agentId && a.ownerId === ownerId);
  if (!agent) return false;
  if (agent.channels) delete agent.channels[channelId];
  await writeDb(data);
  return true;
}

/* =====================================================================
   CHANNEL CONNECTIONS STORE
   The workspace is always derived from the authenticated session and
   never taken from the request body — the specification is explicit
   about this, and it is the difference between multi-tenant and
   multi-tenant-shaped.
===================================================================== */
const conns = require('./channels/connections');

function _connRoot(data) {
  if (!data.channelConnections) data.channelConnections = [];
  return data.channelConnections;
}

async function createConnection({ workspaceId, agentId, channel, provider }) {
  const data = readDb();
  // The agent must genuinely belong to this workspace.
  const agent = data.agents.find(a => a.id === agentId && a.ownerId === workspaceId);
  if (!agent) return null;

  const list = _connRoot(data);
  /* One live connection per channel per agent. Reusing an existing
     record rather than stacking duplicates means a retried connect
     does not leave orphans holding stale webhooks. */
  const existing = list.find(c => c.agent_id === agentId && c.channel === channel
    && c.status !== conns.STATUS.DISCONNECTED);
  if (existing) {
    conns.transition(existing, conns.STATUS.CONNECTING);
    await writeDb(data);
    return existing;
  }

  const conn = conns.newConnection({ workspaceId, agentId, channel, provider });
  list.push(conn);
  await writeDb(data);
  return conn;
}

/* Every connection, for the background health check — which runs with
   no session and must see across all workspaces. */
function allConnections() {
  return _connRoot(readDb());
}

function getConnection(connectionId, workspaceId) {
  const list = _connRoot(readDb());
  const c = list.find(x => x.id === connectionId);
  if (!c) return null;
  // Ownership is checked here, not by the caller.
  if (workspaceId && c.workspace_id !== workspaceId) return null;
  return c;
}

function listConnections(agentId, workspaceId) {
  const list = _connRoot(readDb());
  return list.filter(c => c.agent_id === agentId && c.workspace_id === workspaceId);
}

/* Used by webhooks, where there is no session — the provider is
   calling. Isolation holds because the lookup is by the provider's own
   resource id, which only that provider's account can produce. */
function findConnectionByExternal(channel, { accountId, resourceId }) {
  const list = _connRoot(readDb());
  return list.find(c =>
    c.channel === channel &&
    c.status === conns.STATUS.CONNECTED &&
    ((accountId && c.external_account_id === accountId) ||
     (resourceId && c.external_resource_id === resourceId))
  ) || null;
}

async function updateConnection(connectionId, workspaceId, status, patch = {}) {
  const data = readDb();
  const c = _connRoot(data).find(x => x.id === connectionId
    && (!workspaceId || x.workspace_id === workspaceId));
  if (!c) return null;
  conns.transition(c, status, patch);
  await writeDb(data);
  return c;
}

async function setConnectionCredentials(connectionId, creds) {
  const data = readDb();
  const c = _connRoot(data).find(x => x.id === connectionId);
  if (!c) return null;
  conns.setCredentials(c, creds);
  await writeDb(data);
  return c;
}

/* Webhook idempotency, which the specification marks mandatory.
   Returns true if this event has been seen before. */
async function recordWebhookEvent(provider, externalEventId) {
  if (!externalEventId) return false;
  const data = readDb();
  if (!data.webhookEvents) data.webhookEvents = {};
  const key = conns.eventKey(provider, externalEventId);
  if (data.webhookEvents[key]) return true;

  data.webhookEvents[key] = Date.now();
  const keys = Object.keys(data.webhookEvents);
  if (keys.length > 5000) {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    for (const k of keys) if (data.webhookEvents[k] < cutoff) delete data.webhookEvents[k];
  }
  await writeDb(data);
  return false;
}

/* =====================================================================
   ADMIN CONTROL
   An agent may be approved or suspended by the platform owner,
   independently of billing. Billing answers "have they paid"; this
   answers "should this be running at all" — a chargeback, abuse, or a
   trial being gamed.

   Suspension never deletes. The customer's documents are on their own
   machine; only the licence is withdrawn.
===================================================================== */
async function setAgentApproval(agentId, approval, reason) {
  const data = readDb();
  const agent = data.agents.find(a => a.id === agentId);
  if (!agent) return null;
  agent.approval = approval;
  agent.approvalReason = reason || null;
  agent.approvalChangedAt = new Date().toISOString();
  /* Suspending must actually stop it. Without this the app keeps the
     agent running until someone restarts it. */
  if (approval === 'suspended') agent.desiredState = 'stopped';
  /* Switching it back ON must actually let it run again. Approving left
     desiredState at "stopped", so the app dutifully kept it stopped and
     the owner saw an approved agent that would not start. */
  if (approval === 'approved' && agent.desiredState === 'stopped') agent.desiredState = null;
  await writeDb(data);
  return agent;
}

async function setAccountApproval(userId, approval, reason) {
  const data = readDb();
  const user = data.users.find(u => u.id === userId);
  if (!user) return null;
  user.approval = approval;
  user.approvalReason = reason || null;
  let n = 0;
  for (const a of data.agents.filter(x => x.ownerId === userId)) {
    a.approval = approval;
    a.approvalReason = reason || null;
    a.approvalChangedAt = new Date().toISOString();
    if (approval === 'suspended') a.desiredState = 'stopped';
    n++;
  }
  await writeDb(data);
  return n;
}

/* An agent is licensed only if BOTH billing and the owner agree. */
function isAgentApproved(agent) {
  return agent && agent.approval !== 'suspended';
}

/* Everything the control panel shows. Counts and account facts only —
   there is no conversation content on this server to expose. */
/* =====================================================================
   THE PER-BUSINESS ADMIN VIEW
   Each agent's status is computed by calling getAgentLicense — the same
   function that answers the app. A separate calculation here could
   disagree with what the customer is actually experiencing, which is
   the worst possible thing for a screen you make decisions from.
===================================================================== */
function listBusinessesForAdmin() {
  const data = readDb();
  return data.users
    .slice()
    .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))
    .map(u => {
      const billing = getBillingStatus(u);
      const agents = data.agents.filter(a => a.ownerId === u.id);
      const verdicts = agents.map(a => getAgentLicense(a.id));
      return {
        id: u.id,
        company: u.company || u.name || '(no name)',
        email: u.email,
        businessType: u.businessType || null,
        createdAt: u.createdAt,
        suspended: u.approval === 'suspended',
        trialActive: billing.trialActive,
        trialDaysLeft: billing.trialDaysLeft,
        seatsPaid: billing.paidSeats ?? 0,
        seatsAllowed: billing.totalAllowedAgents,
        agentsOwned: agents.length,
        agentsActive: verdicts.filter(v => v.licensed).length,
        agentsLocked: verdicts.filter(v => !v.licensed).length,
      };
    });
}

function getBusinessForAdmin(businessId) {
  const data = readDb();
  const u = data.users.find(x => x.id === businessId);
  if (!u) return null;

  const billing = getBillingStatus(u);
  const agents = data.agents
    .filter(a => a.ownerId === u.id)
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));

  return {
    business: {
      id: u.id,
      company: u.company || u.name,
      email: u.email,
      businessType: u.businessType || null,
      createdAt: u.createdAt,
      suspended: u.approval === 'suspended',
      suspendReason: u.approvalReason || null,
    },
    billing: {
      trialActive: billing.trialActive,
      trialDaysLeft: billing.trialDaysLeft,
      seatsPaid: billing.paidSeats ?? 0,
      seatsAllowed: billing.totalAllowedAgents,
      subscriptionStatus: u.subscription?.status || 'none',
      seatHistory: (u.seatChanges || []).slice(-10),
    },
    agents: agents.map((a, i) => {
      const v = getAgentLicense(a.id);
      return {
        id: a.id,
        name: a.name,
        role: a.role,
        createdAt: a.createdAt,
        position: i + 1,
        running: a.status === 'running',
        lastSeen: a.lastHeartbeatAt || null,
        suspendedByAdmin: a.approval === 'suspended',
        licensed: v.licensed,
        licenceStatus: v.status,
        licenceReason: v.reason,
        channels: Object.keys(a.channels || {}),
        totalMessages: a.stats?.totalMessages || 0,
      };
    }),
  };
}

async function setBusinessSeats(businessId, seats, reason) {
  const data = readDb();
  const u = data.users.find(x => x.id === businessId);
  if (!u) return null;

  const before = u.paidSeats ?? 0;
  u.paidSeats = seats;
  /* Kept so a change can be explained later. An unexplained seat count
     is an argument waiting to happen. */
  u.seatChanges = (u.seatChanges || []).concat([{
    at: new Date().toISOString(), from: before, to: seats, reason,
  }]).slice(-50);

  await writeDb(data);
  return { id: u.id, seats };
}

/* =====================================================================
   PLANS — what each business is on, and what it has used this month
===================================================================== */
const plans = require('./plans');

function currentPeriod() {
  // YYYY-MM. Allowances reset when this changes.
  return new Date().toISOString().slice(0, 7);
}

/** The business's plan record, or null if they have not chosen one. */
function getUserPlan(userId) {
  const u = readDb().users.find(x => x.id === userId);
  return u && u.plan ? u.plan : null;
}

/**
 * Puts a business on a plan. Called by the payment webhook only — never
 * from the browser, or anyone could post { plan: "grand" } for free.
 */
/* ONE SPELLING FOR A PLAN RECORD.

   planExpiresAt() reads `renewedAt || since`. A plan record written
   with any other field names for its dates expires at the epoch, so it
   is never current and the holder silently falls back to the trial.
   That is how the first draft of per-employee billing failed: the same
   idea written twice, in two spellings, which is this project's oldest
   fault class. An account plan and an employee plan are the same idea,
   so they are built here, once. */
function newPlanRecord(p, previous, reference) {
  return {
    id: p.id,
    status: 'active',
    since: previous && previous.id === p.id ? previous.since : new Date().toISOString(),
    renewedAt: new Date().toISOString(),
    reference: reference || null,
  };
}

async function setUserPlan(userId, planId, { reference, boughtFromAgentId = null } = {}) {
  const p = plans.getPlan(planId);
  if (!p) throw new Error('Unknown plan: ' + planId);
  const data = readDb();
  const u = data.users.find(x => x.id === userId);
  if (!u) return null;

  u.plan = newPlanRecord(p, u.plan, reference);
  /* A plan is ONE AI employee's worth of service, so it grants one
     seat. Keeping paidSeats in step means the existing licence check —
     already tested — decides whether the agent runs. */
  u.paidSeats = Math.max(u.paidSeats || 0, 1);

  /* Which employee's card the owner was standing at when they bought.
     It decides nothing — the plan covers the whole business — but it
     answers "what did I buy this for?" months later. */
  if (boughtFromAgentId) u.plan.boughtFromAgentId = boughtFromAgentId;

  u.planHistory = (u.planHistory || []).concat([{
    at: new Date().toISOString(), plan: p.id, reference: reference || null,
    boughtFromAgentId: boughtFromAgentId || null,
  }]).slice(-50);

  await writeDb(data);
  return u.plan;
}

async function lapseUserPlan(userId, reason) {
  const data = readDb();
  const u = data.users.find(x => x.id === userId);
  if (!u || !u.plan) return null;
  u.plan.status = 'lapsed';
  u.plan.lapsedAt = new Date().toISOString();
  u.plan.lapseReason = reason || null;
  u.paidSeats = 0;
  await writeDb(data);
  return u.plan;
}

/* =====================================================================
   AN EMPLOYEE COMES OFF ITS PLAN

   The mirror of setAgentPlan. When a business cancels at the payment
   provider, the provider stops collecting the money — so the employee
   has to stop working, or the product is being given away to anybody
   who cancels.

   The record is kept rather than deleted: it says what they were on
   and when it stopped, which is what makes a billing question
   answerable months later.
===================================================================== */
async function lapseAgentPlan(agentId, reason) {
  const data = readDb();
  const agent = data.agents.find(a => a.id === agentId);
  if (!agent || !agent.plan) return null;
  agent.plan.status = 'lapsed';
  agent.plan.lapsedAt = new Date().toISOString();
  agent.plan.lapseReason = reason || null;
  await writeDb(data);
  return agent.plan;
}

/* ---- usage, tracked per business per month ---- */
function _usageBucket(u) {
  const period = currentPeriod();
  if (!u.usage || u.usage.period !== period) {
    // A new month: allowances start again.
    u.usage = { period, minutesUsed: 0, aiCostMicros: 0, conversations: 0, textReplies: 0, agents: {} };
  }
  // Records written before per-agent tracking existed.
  if (!u.usage.agents) u.usage.agents = {};
  return u.usage;
}

/* The same counters, kept per agent as well as per business.

   The business total is what the plan's allowance is measured against.
   The per-agent split is what tells an owner WHICH AI employee is using
   the minutes, and tells the platform owner which agent to look at when
   a bill looks wrong. Without it a business with two agents sees one
   number and cannot act on it. */
function _agentBucket(bucket, agentId) {
  if (!agentId) return null;
  if (!bucket.agents[agentId]) {
    bucket.agents[agentId] = { minutesUsed: 0, aiCostMicros: 0, conversations: 0, textReplies: 0 };
  }
  return bucket.agents[agentId];
}

/* =====================================================================
   COUNT A CALL'S MINUTES EXACTLY ONCE
   ---------------------------------------------------------------------
   THE BUG THIS FIXES: minutes were counted in ONE place — the carrier's
   "call completed" webhook. That webhook only arrives if a Status
   Callback URL is configured on the TeXML Application, and for a number
   attached by hand it usually is not. So real calls were answered,
   billed by the carrier, and counted as ZERO minutes here. A business
   on a 500-minute plan could talk all month and their dashboard would
   read nothing at all.

   The live call knows its own duration the moment it ends, with no
   webhook involved, so that is now the authoritative source. The
   webhook still counts too, for a call that somehow never reached the
   audio bridge.

   TWO SOURCES MEANS A CALL COULD BE COUNTED TWICE, which would bill a
   business double. So counting is keyed on the call itself: the flag
   and the usage bucket are written in the SAME read-modify-write, so
   there is no window in which one landed and the other did not.
===================================================================== */
async function recordCallMinutesOnce({ callId, providerCallId, userId, seconds, agentId }) {
  const data = readDb();
  const v = _voiceRoot(data);

  const call = v.calls.find(c =>
    (callId && c.call_id === callId)
    || (providerCallId && c.provider_call_id === providerCallId));

  /* Already counted — a redelivered webhook, or the webhook arriving
     after the bridge already counted the same call. */
  if (call && call.minutes_counted) return { counted: false, reason: 'already_counted' };

  const u = data.users.find(x => x.id === userId);
  if (!u) return { counted: false, reason: 'no_such_business' };

  const b = _usageBucket(u);
  const per = _agentBucket(b, agentId);

  /* Billed in whole minutes, rounded UP, the way every phone carrier
     bills. A 61-second call is two minutes; saying otherwise would make
     our count disagree with the carrier's invoice. A call of zero
     seconds counts as nothing rather than as a minute. */
  const secs = Math.max(0, Number(seconds) || 0);
  const mins = secs > 0 ? Math.ceil(secs / 60) : 0;

  b.minutesUsed += mins;
  if (per) per.minutesUsed += mins;

  /* The flag goes on in the same write as the count, so a crash
     between them cannot leave a call counted but unmarked — which
     would count it again on the next webhook. */
  if (call) {
    call.minutes_counted = true;
    call.minutes_counted_at = new Date().toISOString();
  }

  await writeDb(data);
  return { counted: true, minutes: mins, minutesUsed: b.minutesUsed };
}

async function recordCallMinutes(userId, seconds, agentId) {
  const data = readDb();
  const u = data.users.find(x => x.id === userId);
  if (!u) return null;
  const b = _usageBucket(u);
  const per = _agentBucket(b, agentId);
  /* Billed in whole minutes, rounded UP, the way every phone carrier
     bills. A 61-second call is two minutes; saying otherwise would make
     our count disagree with the Twilio invoice. */
  const mins = Math.ceil(Math.max(0, Number(seconds) || 0) / 60);
  b.minutesUsed += mins;
  if (per) per.minutesUsed += mins;
  await writeDb(data);
  return b;
}

async function recordAiCost(userId, micros, agentId) {
  const data = readDb();
  const u = data.users.find(x => x.id === userId);
  if (!u) return null;
  const b = _usageBucket(u);
  const per = _agentBucket(b, agentId);
  const cost = Math.max(0, Math.round(Number(micros) || 0));
  b.aiCostMicros += cost;
  b.conversations += 1;
  if (per) { per.aiCostMicros += cost; per.conversations += 1; }
  await writeDb(data);
  return b;
}

/* One text reply sent to a customer.

   Counted at the moment the reply goes out, not when the message
   arrives: a customer who writes three times and gets one answer has
   used one reply, which is what we pay for and what they were sold. */
async function recordTextReply(userId, agentId, count = 1) {
  const data = readDb();
  const u = data.users.find(x => x.id === userId);
  if (!u) return null;
  const b = _usageBucket(u);
  const per = _agentBucket(b, agentId);
  const n = Math.max(0, Math.round(Number(count) || 0));
  b.textReplies = (b.textReplies || 0) + n;
  if (per) per.textReplies = (per.textReplies || 0) + n;
  await writeDb(data);
  return b;
}

/** What one agent has used this month. */
function getAgentUsage(userId, agentId) {
  const use = getPlanUsage(userId);
  const empty = { minutesUsed: 0, aiCostMicros: 0, conversations: 0, textReplies: 0 };
  if (!use || !use.agents) return empty;
  return { ...empty, ...(use.agents[agentId] || {}) };
}

/* Named getPlanUsage, not getUsage.

   It was getUsage, and db.js already HAD a getUsage — the AI ledger's,
   declared further down. In JavaScript the later function declaration
   silently replaces the earlier one, so every call here got the ledger's
   version: a list of records with no minutesUsed and no aiCostMicros.
   The result was NaN in the owner's panel and "AI paused" for a
   customer who had not used any. No error anywhere. */
function getPlanUsage(userId) {
  const u = readDb().users.find(x => x.id === userId);
  if (!u) return null;
  const period = currentPeriod();
  if (!u.usage || u.usage.period !== period) {
    return { period, minutesUsed: 0, aiCostMicros: 0, conversations: 0 };
  }
  return { ...u.usage };
}

/**
 * Can this business use this much more? Answers for both minutes and
 * AI, from the plan's allowance.
 */
/* A plan covers 31 days from its last payment.

   Plan checkouts are one-off card payments, not an automatic monthly
   subscription. Without an end date a business paid once and kept its
   AI forever. Now an unpaid plan lapses, the agent stops, and the owner
   renews from the billing page. The extra day is grace for a payment
   made a little late. */
const PLAN_DAYS = 31;
function planExpiresAt(rec) {
  const from = new Date(rec.renewedAt || rec.since || 0).getTime();
  return from + PLAN_DAYS * 24 * 60 * 60 * 1000;
}
/* =====================================================================
   RENEWAL REMINDERS — who to tell, and what they have already been told
===================================================================== */

/** Every business that has ever had a plan. */
function listUsersWithPlans() {
  const data = readDb();
  return (data.users || [])
    .filter(u => u.plan && u.plan.id && u.email)
    .map(u => ({ id: u.id, email: u.email, name: u.name, company: u.company }));
}

/* A reminder must go out ONCE and never again. Keyed by stage plus the
   period it belongs to, so next month is a fresh set.

   Kept to the last 12 markers per business: enough to cover a year of
   three-stage reminders without the record growing forever. */
function wasRenewalNoticeSent(userId, marker) {
  const data = readDb();
  const u = data.users.find(x => x.id === userId);
  return !!(u && Array.isArray(u.renewalNotices) && u.renewalNotices.includes(marker));
}

async function recordRenewalNotice(userId, marker) {
  const data = readDb();
  const u = data.users.find(x => x.id === userId);
  if (!u) return false;
  if (!Array.isArray(u.renewalNotices)) u.renewalNotices = [];
  if (u.renewalNotices.includes(marker)) return false;
  u.renewalNotices.push(marker);
  if (u.renewalNotices.length > 12) u.renewalNotices = u.renewalNotices.slice(-12);
  await writeDb(data);
  return true;
}

function planIsCurrent(rec) {
  return !!(rec && rec.status === 'active' && Date.now() < planExpiresAt(rec));
}

function planAllowance(userId) {
  const rec = getUserPlan(userId);
  let p = planIsCurrent(rec) ? plans.getPlan(rec.id) : null;
  const use = getPlanUsage(userId) || { minutesUsed: 0, aiCostMicros: 0, textReplies: 0 };

  /* THE TRIAL USED TO BE AN ALLOWANCE TOO.

     It had to be: without it, an account that had not yet paid got
     {active:false, plan:null}, the heartbeat told the desktop app
     managedAi:false, and the app's document indexer had no AI endpoint
     to embed with — so the AI employee told its owner it could not
     read documents that were sitting in plain view in its own list.

     That reasoning has not gone away, it has simply moved: a business
     with no plan now has no managed AI, no indexing and no working
     employee, which is exactly what "you have to buy a plan" means.
     The app says so plainly rather than appearing broken. */
  const trialing = false;

  if (!p) return { active: false, plan: null, trialing: false };
  const textsUsed = use.textReplies || 0;
  return {
    active: true,
    plan: p,
    /* Said explicitly so a caller can word things differently for a
       trial — "your trial includes the AI" reads very differently from
       "your plan includes the AI" when the trial is about to end. */
    trialing,
    minutesLeft: Math.max(0, p.minutes - use.minutesUsed),
    minutesUsed: use.minutesUsed,
    /* Text replies are metered the same way minutes are. They used to be
       advertised as unlimited, which is not something we can honour
       against someone bulk-messaging: every reply costs us a model call. */
    textsUsed,
    textsIncluded: p.textReplies,
    textsLeft: Math.max(0, p.textReplies - textsUsed),
    aiCreditMicros: p.aiCreditUsd * plans.MICROS_PER_DOLLAR,
    aiUsedMicros: use.aiCostMicros,
    aiLeftMicros: Math.max(0, p.aiCreditUsd * plans.MICROS_PER_DOLLAR - use.aiCostMicros),
  };
}

/* =====================================================================
   AN ALLOWANCE BELONGS TO AN AI EMPLOYEE, NOT TO AN ACCOUNT
   ---------------------------------------------------------------------
   THE OWNER'S REPORT: "the billing should be separate for each AI
   employee created. Right now a plan is bought, you can create as many
   agents as you want, the usage is calculated overall and deducted
   from that billing package. This is not good."

   The counters were already kept per employee — a business could see
   which of its AI employees was spending the minutes. What was pooled
   was the ALLOWANCE: one plan's minutes, texts and AI credit measured
   against the sum of everything every employee had done.

   Two things follow, and both are wrong. A busy employee silently eats
   a quiet one's allowance, and the quiet one stops answering customers
   for a reason that has nothing to do with it. And a business pays for
   one plan and runs several employees on it, which is not what either
   side agreed to.

   An AI employee is the thing being hired, so an AI employee is the
   thing with a plan.

   CARRYING THE BUSINESSES THAT ALREADY EXIST

   Every employee created before this carries no plan of its own. If
   that meant "not covered", every paying customer would stop answering
   the moment this shipped — an upgrade that switches off a paying
   customer is not an upgrade. So an employee with no plan of its own
   is carried by the account's plan, and says so with `inherited: true`,
   which is what lets the billing page offer to give it one rather than
   leaving it ambiguous.
   ===================================================================== */
async function setAgentPlan(agentId, planId, { reference } = {}) {
  const data = readDb();
  const agent = data.agents.find(a => a.id === agentId);
  if (!agent) return null;
  const p = plans.getPlan(planId);
  if (!p) throw new Error('Unknown plan: ' + planId);
  agent.plan = newPlanRecord(p, agent.plan, reference);
  await writeDb(data);
  return agent.plan;
}

function getAgentPlan(agentId) {
  const agent = readDb().agents.find(a => a.id === agentId);
  return (agent && agent.plan) || null;
}

/* =====================================================================
   ONE PLAN, ONE BUSINESS, SHARED BY EVERY AI EMPLOYEE
   ---------------------------------------------------------------------
   THE PLAN BELONGS TO THE BUSINESS. A business that buys Pro may create
   as many AI employees as it wants, and all of them draw from the one
   allowance: six minutes answered by the sales agent plus seven by the
   support agent is thirteen minutes off the month, not six off one
   budget and seven off another.

   WHAT THIS REPLACES, AND WHY IT IS SIMPLER RATHER THAN LOOSER

   Until now there were two ways to be covered — a plan of the
   employee's own, and a "seat" from a pool on the account — and a
   third, inheritance, to reconcile them. Three mechanisms for one
   question. They disagreed often enough that most of the comments in
   this file are about which one won.

   All three are gone. There is one question now: does the business
   have a current plan (or a live trial)? If it does, every employee it
   owns is covered by it and spends from the same pot.

   This cannot be gamed by making more employees, because making more
   employees no longer buys more allowance — it divides the same one.
   The limit that matters is usage, and usage is counted once, for the
   business, which is how the customer was always told it works.

   WHAT IS KEPT PER EMPLOYEE

   The BREAKDOWN, under `share`: what this particular employee used of
   the shared pool. Nothing is decided by it — it is there so the owner
   can see which employee is spending the month, which is a question
   worth answering and was the one good reason for the old split.
===================================================================== */
/* Who owns this AI employee. Small, but the plan guard needs it to ask
   a question about the whole business from an employee's id. */
function getAgentOwnerId(agentId) {
  const data = readDb();
  const a = (data.agents || []).find(x => x.id === agentId);
  return a ? a.ownerId : null;
}

/* How many of a business's AI employees are holding a phone number.
   `exceptAgentId` is left out of the count so an employee that already
   has one is not refused its own number when something re-checks.

   A number is a monthly bill from the carrier whether or not it is ever
   called, which is why this is counted rather than estimated. */
function agentsWithPhoneNumbers(userId, exceptAgentId = null) {
  if (!userId) return 0;
  const data = readDb();
  return (data.agents || []).filter(a =>
    a.ownerId === userId && a.id !== exceptAgentId && !!a.phoneNumber).length;
}

function agentAllowance(agentId) {
  const data = readDb();
  const agent = data.agents.find(a => a.id === agentId);
  if (!agent) return { active: false, plan: null, trialing: false, inherited: false, shared: true };

  return accountAllowance(agent.ownerId, agentId);
}

/**
 * The business's one allowance. Pass an agentId only to have this
 * employee's share of it reported alongside; it never changes the
 * answer.
 */
function accountAllowance(userId, agentId = null) {
  const data = readDb();
  const user = data.users.find(u => u.id === userId);
  const idle = { active: false, plan: null, trialing: false, inherited: false, shared: true };
  if (!user) return idle;

  const billing = getBillingStatus(user);
  const accountPlan = getUserPlan(userId);

  /* A paid plan first, then the trial. The trial covers the business,
     not one employee — the same rule as the plan, because a trial that
     worked differently from the thing it is a trial OF taught people
     the wrong shape of the product. */
  let p = null;
  /* Always false now. Kept so that every caller reading `trialing` —
     and there are many, on the site and in the app — goes on reading a
     boolean rather than undefined. */
  const trialing = false;
  if (planIsCurrent(accountPlan)) {
    p = plans.getPlan(accountPlan.id);
  } else {
    /* =================================================================
       CUSTOMERS WHO ALREADY BOUGHT UNDER THE OLD RULE.

       The shipped version put the plan on the EMPLOYEE. Those records
       exist in the live database right now, and if "the business has
       no plan" were read literally, every one of those customers would
       be switched off by this change — an upgrade that cancels paying
       customers is not an upgrade.

       So a plan held by any of the business's employees is honoured as
       the business's plan. The best one wins, because a business that
       bought two under the old rule paid for two and should not be
       dropped to the smaller. Nothing writes plans here any more; this
       only reads what is already there, and quietly disappears as
       those subscriptions renew onto the account.
    ================================================================= */
    const legacy = (data.agents || [])
      .filter(a => a.ownerId === userId && planIsCurrent(a.plan))
      .map(a => plans.getPlan(a.plan.id))
      .filter(Boolean)
      .sort((x, y) => (y.minutes || 0) - (x.minutes || 0))[0];
    /* No plan on the account, and none on any employee, is the end of
       it. This is where the free trial used to step in. */
    if (legacy) p = legacy;
  }
  if (!p) return idle;

  /* THE WHOLE BUSINESS'S USAGE. Every employee's minutes, replies and
     AI spend are already added up here as they happen; this is the
     number the plan is measured against. */
  const use = getPlanUsage(userId) || {};
  const minutesUsed = use.minutesUsed || 0;
  const textsUsed = use.textReplies || 0;
  const aiUsedMicros = use.aiCostMicros || 0;

  const out = {
    active: true,
    plan: p,
    trialing,
    /* Nothing is inherited any more — there is one plan and it is the
       business's. Kept false so older callers reading it still work. */
    inherited: false,
    shared: true,
    minutesLeft: Math.max(0, p.minutes - minutesUsed),
    minutesUsed,
    textsUsed,
    textsIncluded: p.textReplies,
    textsLeft: Math.max(0, p.textReplies - textsUsed),
    aiCreditMicros: p.aiCreditUsd * plans.MICROS_PER_DOLLAR,
    aiUsedMicros,
    aiLeftMicros: Math.max(0, p.aiCreditUsd * plans.MICROS_PER_DOLLAR - aiUsedMicros),
    employees: (data.agents || []).filter(a => a.ownerId === userId).length,
  };

  if (agentId) {
    const mine = getAgentUsage(userId, agentId);
    out.share = {
      minutesUsed: mine.minutesUsed || 0,
      textsUsed: mine.textReplies || 0,
      aiUsedMicros: mine.aiCostMicros || 0,
      conversations: mine.conversations || 0,
    };
  }

  return out;
}

function adminSnapshot() {
  const data = readDb();
  const now = Date.now();

  const agents = data.agents.map(a => {
    const owner = data.users.find(u => u.id === a.ownerId);
    /* The same decision the owner's own page uses, so the two screens
       cannot disagree about one employee. This used to be its own
       copy of the arithmetic here — a heartbeat inside a minute — and
       the owner's page used a different signal entirely, which is how
       a running employee came to be reported as not connected on one
       screen and running on the other. */
    const online = agentLink.isUp(a.id, module.exports);
    return {
      id: a.id,
      name: a.name,
      role: a.role,
      createdAt: a.createdAt,
      approval: a.approval || 'approved',
      approvalReason: a.approvalReason || null,
      online: !!online,
      lastSeen: a.lastHeartbeatAt || null,
      channels: Object.keys(a.channels || {}).filter(k => a.channels[k]?.status === 'connected'),
      conversations: a.stats?.totalMessages || 0,
      owner: owner ? {
        id: owner.id,
        name: owner.name,
        company: owner.company,
        email: owner.email,
        approval: owner.approval || 'approved',
        paidSeats: owner.paidSeats || 0,
        createdAt: owner.createdAt,
      } : null,
    };
  });

  const paying = data.users.filter(u => (u.paidSeats || 0) > 0);
  return {
    totals: {
      accounts: data.users.length,
      payingAccounts: paying.length,
      seatsSold: data.users.reduce((n, u) => n + (u.paidSeats || 0), 0),
      agents: agents.length,
      online: agents.filter(a => a.online).length,
      suspended: agents.filter(a => a.approval === 'suspended').length,
      unpaid: agents.filter(a => !a.owner || a.owner.paidSeats === 0).length,
    },
    agents: agents.sort((x, y) => (y.createdAt || '').localeCompare(x.createdAt || '')),
    generatedAt: new Date().toISOString(),
  };
}

/* =====================================================================
   SUBSCRIPTION RECORD
   Extends the existing billing rather than adding a parallel system:
   paidSeats already gates access everywhere, so this records the
   subscription's lifecycle and lets addPaidSeat/removePaidSeat keep
   doing what they already do.

   Fields follow what Safepay actually returns.
===================================================================== */
async function saveSubscription(userId, patch) {
  const data = readDb();
  const user = data.users.find(u => u.id === userId);
  if (!user) return null;

  const now = new Date().toISOString();
  const existing = user.subscription || { createdAt: now };
  user.subscription = {
    ...existing,
    provider: patch.provider || existing.provider || null,
    status: patch.status || existing.status || 'pending',
    subscriptionId: patch.subscriptionId || existing.subscriptionId || null,
    customerId: patch.customerId || existing.customerId || null,
    planId: patch.planId || existing.planId || null,
    lastPaymentStatus: patch.lastPaymentStatus || existing.lastPaymentStatus || null,
    // Whether a paid seat is currently held for this subscription.
    // false must survive, so an explicit check rather than || .
    seatGranted: patch.seatGranted !== undefined ? patch.seatGranted : (existing.seatGranted || false),
    currentPeriodStart: patch.currentPeriodStart || existing.currentPeriodStart || null,
    nextBillingDate: patch.nextBillingDate || existing.nextBillingDate || null,
    cancelledAt: patch.cancelledAt || existing.cancelledAt || null,
    createdAt: existing.createdAt || now,
    updatedAt: now,
  };
  // Kept alongside for the webhook lookup that runs without a session.
  if (patch.customerId) user.safepayCustomerId = patch.customerId;
  await writeDb(data);
  return user.subscription;
}

function getSubscription(userId) {
  const user = readDb().users.find(u => u.id === userId);
  return user ? (user.subscription || null) : null;
}

/* Matches a recurring charge arriving months later back to an account.
   The subscription id is the durable key — metadata can be absent on
   later charges, but the subscription id never changes. */
function findUserBySubscription({ subscriptionId, customerId }) {
  if (!subscriptionId && !customerId) return null;
  const user = readDb().users.find(u =>
    (subscriptionId && u.subscription?.subscriptionId === subscriptionId) ||
    (customerId && (u.safepayCustomerId === customerId || u.subscription?.customerId === customerId))
  );
  return user ? user.id : null;
}

/* =====================================================================
   MANAGED AI — storage
   Two append-only logs, and a settings record per business. No balance
   column anywhere: it is always derived. See billing/credit-ledger.js
   for why.

   Every read here takes a businessId and filters on it. Tenant
   isolation is enforced in this layer rather than left to callers,
   because a caller that forgets is a caller that leaks another
   business's spending.
===================================================================== */
const ledger = require('./billing/credit-ledger');
const aiPricing = require('./ai/pricing');

function _aiRoot(data) {
  if (!data.ai) data.ai = { transactions: [], usage: [], settings: {}, pricing: null };
  if (!data.ai.transactions) data.ai.transactions = [];
  if (!data.ai.usage) data.ai.usage = [];
  if (!data.ai.settings) data.ai.settings = {};
  return data.ai;
}

/* --- credit transactions --- */
async function appendCreditTransaction(businessId, { type, amountMicros, referenceId, description, metadata }) {
  const data = readDb();
  const ai = _aiRoot(data);
  const txn = ledger.newTransaction({ businessId, type, amountMicros, referenceId, description, metadata });

  /* A repeated reference means a retried payment or a retried billing
     call. Appending it again would charge or credit twice. */
  if (referenceId && ai.transactions.some(t => t.reference_id === referenceId && t.type === type)) {
    return { duplicate: true, transaction: ai.transactions.find(t => t.reference_id === referenceId) };
  }

  ai.transactions.push(txn);
  await writeDb(data);
  return { duplicate: false, transaction: txn };
}

function getCreditTransactions(businessId, { limit = 200 } = {}) {
  const ai = _aiRoot(readDb());
  return ai.transactions
    .filter(t => t.business_id === businessId)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, limit);
}

/** The balance, always derived from the log. */
function getAiBalance(businessId) {
  const ai = _aiRoot(readDb());
  return ledger.balanceOf(ai.transactions.filter(t => t.business_id === businessId));
}

function getAiSummary(businessId) {
  const ai = _aiRoot(readDb());
  return ledger.summarise(ai.transactions.filter(t => t.business_id === businessId));
}

/* --- usage --- */
async function appendUsage(record) {
  const data = readDb();
  const ai = _aiRoot(data);
  /* The request id is unique. A retried proxy call must not bill
     twice. */
  if (ai.usage.some(u => u.request_id === record.request_id)) {
    return { duplicate: true };
  }
  ai.usage.push(ledger.newUsageRecord(record));
  await writeDb(data);
  return { duplicate: false };
}

function getUsage(businessId, { since, limit = 500 } = {}) {
  const ai = _aiRoot(readDb());
  return ai.usage
    .filter(u => u.business_id === businessId)
    .filter(u => !since || u.created_at >= since)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, limit);
}

function getSpentThisMonth(businessId) {
  const start = new Date();
  start.setUTCDate(1); start.setUTCHours(0, 0, 0, 0);
  const ai = _aiRoot(readDb());
  return ai.usage
    .filter(u => u.business_id === businessId && u.created_at >= start.toISOString())
    .reduce((n, u) => n + u.customer_charge_micros, 0);
}

/* --- per-business Hire Alien AI settings --- */
function getAiSettings(businessId) {
  const ai = _aiRoot(readDb());
  const s = ai.settings[businessId] || {};
  return {
    managedAiEnabled: !!s.managedAiEnabled,
    paused: !!s.paused,
    autoRechargeEnabled: !!s.autoRechargeEnabled,
    rechargeThresholdMicros: s.rechargeThresholdMicros || aiPricing.toMicros(5),
    rechargeAmountMicros: s.rechargeAmountMicros || aiPricing.toMicros(20),
    minimumBalanceMicros: s.minimumBalanceMicros || 0,
    monthlyLimitMicros: s.monthlyLimitMicros || 0,
    /* One source of truth; this used to name its own default and so
       could disagree with the model actually in use. */
    model: s.model || require('./ai/models').brainModel(),
    pausedReason: s.pausedReason || null,
  };
}

async function setAiSettings(businessId, patch) {
  const data = readDb();
  const ai = _aiRoot(data);
  ai.settings[businessId] = { ...(ai.settings[businessId] || {}), ...patch };
  await writeDb(data);
  return getAiSettings(businessId);
}

/* --- pricing, admin-editable --- */
/* =====================================================================
   A MODEL WITH NO PRICE IS BILLED AS FREE, WHICH IS WORSE THAN AN ERROR
   ---------------------------------------------------------------------
   The stored table is seeded on first run and then wins, so that an
   admin's correction to a rate is never overwritten by a deploy. That
   is right, and it had a consequence nobody had met yet: a deployment
   seeded months ago has a table containing only the models that existed
   then. Move the AI employees onto a better model — which is what this
   release does — and the lookup finds nothing, returns null, and every
   caller skips recording the cost. The platform goes on paying OpenAI
   while the businesses are charged nothing, and nothing anywhere says
   so. Silent, and in the most expensive possible direction.

   So a model MISSING from the stored table now falls back to the
   shipped rate rather than to nothing. An admin edit still wins,
   because a row they have edited is present and is found first. This
   only ever supplies a price where there was none.
===================================================================== */
function getAiPricing(provider, model) {
  const ai = _aiRoot(readDb());
  const table = ai.pricing || aiPricing.SEED_PRICING;
  const stored = table.find(p => p.provider === provider && p.model === model);
  if (stored) return stored;

  const shipped = aiPricing.SEED_PRICING.find(p => p.provider === provider && p.model === model);
  if (shipped) {
    console.warn(`[pricing] "${model}" is not in the stored price table, so the rate shipped `
      + 'with this release is being used. Add it on the admin pricing screen to set your own.');
    return shipped;
  }

  /* Genuinely unknown. Said out loud, because the caller is about to
     record no cost at all for real spending. */
  console.error(`[pricing] No rate is known for ${provider}/${model}, so its cost CANNOT be `
    + 'recorded and this usage is effectively free. Add it on the admin pricing screen.');
  return null;
}

function getAllAiPricing() {
  const ai = _aiRoot(readDb());
  return ai.pricing || aiPricing.SEED_PRICING;
}

async function setAiPricing(rows) {
  const data = readDb();
  const ai = _aiRoot(data);
  ai.pricing = rows;
  await writeDb(data);
  return ai.pricing;
}

/* Everything the admin dashboard needs, across all businesses. */
function aiPlatformSnapshot() {
  const data = readDb();
  const ai = _aiRoot(data);
  const byBusiness = {};

  for (const u of ai.usage) {
    const b = byBusiness[u.business_id] || (byBusiness[u.business_id] = { usage: [], txns: [] });
    b.usage.push(u);
  }
  for (const t of ai.transactions) {
    const b = byBusiness[t.business_id] || (byBusiness[t.business_id] = { usage: [], txns: [] });
    b.txns.push(t);
  }

  const businesses = Object.entries(byBusiness).map(([id, v]) => {
    const user = data.users.find(u => u.id === id);
    const prof = ledger.profitability(v.usage);
    return {
      businessId: id,
      company: user ? user.company : null,
      email: user ? user.email : null,
      balanceMicros: ledger.balanceOf(v.txns),
      ...ledger.summarise(v.txns),
      ...prof,
      settings: getAiSettings(id),
    };
  });

  const totals = ledger.profitability(ai.usage);
  const purchased = ai.transactions
    .filter(t => t.type === 'AI_TOPUP' || t.type === 'AUTO_RECHARGE')
    .reduce((n, t) => n + t.amount_micros, 0);

  return {
    totals: {
      ...totals,
      creditsPurchasedMicros: purchased,
      unusedCreditsMicros: purchased - totals.aiRevenueMicros,
      managedBusinesses: businesses.filter(b => b.settings.managedAiEnabled).length,
    },
    businesses: businesses.sort((a, b) => b.aiRevenueMicros - a.aiRevenueMicros),
  };
}

/* =====================================================================
   PHONE CONNECTIONS AND CALL RECORDS
   Every read is filtered by business here, not by the caller. A caller
   that forgets is a caller that shows one business another's calls.
===================================================================== */
const voiceConn = require('./voice/connection');


/* =====================================================================
   NOTIFICATIONS — the bell in the dashboard
   ---------------------------------------------------------------------
   THE OWNER'S REQUEST: "there is no notifications alarm-type icon in
   which notifications from the admin or other regarding account come
   into."

   There was nowhere at all to tell a business anything. Everything the
   platform knew — a plan nearly used up, a channel that had stopped
   working, a payment received, a message from the platform's operator —
   either lived on a page they had to think to visit, or was known only
   to the server.

   WHAT THIS IS NOT. It is not a message log and it is not a second
   inbox for customer conversations. One row per thing a BUSINESS OWNER
   would want to be interrupted for, which is a deliberately short list:
   money, a channel that has stopped, and anything the operator sends
   them by hand.

   PRIVACY. A notification belongs to one business and is read with
   their own session, exactly like their agents. Nothing here holds
   conversation content.
===================================================================== */
const MAX_NOTIFICATIONS_PER_USER = 60;

function _notifyRoot(data) {
  if (!data.notifications) data.notifications = {};
  return data.notifications;
}

/**
 * Adds a notification for one business.
 *
 * `key` makes a notification IDEMPOTENT: sending "your minutes are 90%
 * used" on every page load would be a bell that cries wolf, so a repeat
 * of the same key updates the existing row instead of adding another.
 * That is what lets the server raise these from ordinary code paths
 * without having to remember what it has already said.
 */
async function addNotification(userId, { title, body, kind = 'info', key = null, href = null, from = 'system' }) {
  if (!userId || !title) return null;
  const data = readDb();
  const root = _notifyRoot(data);
  if (!root[userId]) root[userId] = [];
  const list = root[userId];

  const now = new Date().toISOString();

  if (key) {
    const existing = list.find(n => n.key === key);
    if (existing) {
      /* Only the wording and the time move. `read` is deliberately NOT
         reset: an owner who has read "90% of your minutes are used"
         does not need it to reappear unread every ten minutes. */
      existing.title = title;
      existing.body = body || existing.body;
      existing.at = now;
      await writeDb(data);
      return existing;
    }
  }

  const row = {
    id: 'ntf_' + require('crypto').randomBytes(8).toString('base64url'),
    title: String(title).slice(0, 160),
    body: body ? String(body).slice(0, 800) : null,
    kind: ['info', 'warning', 'success', 'admin'].includes(kind) ? kind : 'info',
    key: key || null,
    href: href ? String(href).slice(0, 300) : null,
    from,
    at: now,
    read: false,
  };
  list.unshift(row);
  if (list.length > MAX_NOTIFICATIONS_PER_USER) list.length = MAX_NOTIFICATIONS_PER_USER;
  await writeDb(data);
  return row;
}

function listNotifications(userId, { limit = 30 } = {}) {
  const list = _notifyRoot(readDb())[userId] || [];
  return list.slice(0, limit);
}

function countUnreadNotifications(userId) {
  return (_notifyRoot(readDb())[userId] || []).filter(n => !n.read).length;
}

async function markNotificationsRead(userId, ids) {
  const data = readDb();
  const list = _notifyRoot(data)[userId] || [];
  let changed = 0;
  for (const n of list) {
    if (n.read) continue;
    if (ids && ids.length && !ids.includes(n.id)) continue;
    n.read = true;
    changed += 1;
  }
  if (changed) await writeDb(data);
  return changed;
}

/* Every business at once — how the platform's operator announces
   something, which is the "notifications from the admin" half of the
   request. */
async function broadcastNotification({ title, body, kind = 'admin', href = null }) {
  const data = readDb();
  const ids = data.users.map(u => u.id);
  let sent = 0;
  for (const id of ids) {
    const root = _notifyRoot(data);
    if (!root[id]) root[id] = [];
    root[id].unshift({
      id: 'ntf_' + require('crypto').randomBytes(8).toString('base64url'),
      title: String(title).slice(0, 160),
      body: body ? String(body).slice(0, 800) : null,
      kind,
      key: null,
      href: href ? String(href).slice(0, 300) : null,
      from: 'admin',
      at: new Date().toISOString(),
      read: false,
    });
    if (root[id].length > MAX_NOTIFICATIONS_PER_USER) root[id].length = MAX_NOTIFICATIONS_PER_USER;
    sent += 1;
  }
  await writeDb(data);
  return sent;
}

function _voiceRoot(data) {
  if (!data.voice) data.voice = { connections: [], calls: [] };
  if (!data.voice.connections) data.voice.connections = [];
  if (!data.voice.calls) data.voice.calls = [];
  return data.voice;
}

async function savePhoneConnection(conn) {
  const data = readDb();
  const v = _voiceRoot(data);
  const i = v.connections.findIndex(c => c.id === conn.id);
  conn.updated_at = new Date().toISOString();
  if (i >= 0) v.connections[i] = conn; else v.connections.push(conn);
  await writeDb(data);
  return conn;
}

function getPhoneConnection(id, businessId) {
  const c = _voiceRoot(readDb()).connections.find(x => x.id === id);
  if (!c) return null;
  if (businessId && c.business_id !== businessId) return null;   // isolation
  return c;
}

function listPhoneConnections(businessId) {
  return _voiceRoot(readDb()).connections
    .filter(c => c.business_id === businessId && c.status !== 'disconnected');
}

/* THE ROUTING LOOKUP. A call arrives for a number; whose is it?

   Matched on the number the provider says was DIALLED, which only that
   provider can set. This is what stops one business's call reaching
   another's agent, and it is why the lookup is by called_number rather
   than by anything the request body could claim. */
function findConnectionByNumber(calledNumber) {
  if (!calledNumber) return null;
  const wanted = String(calledNumber).replace(/[^\d]/g, '');
  return _voiceRoot(readDb()).connections.find(c => {
    /* Deliberately NOT "active only".

       A connection becomes active when its first real call arrives —
       that call is the verification. Matching only active connections
       meant the verifying call was refused, so the connection could
       never become active. A closed loop: the customer follows the
       instructions perfectly, calls their own number, and hears
       "this number is not set up".

       Disconnected is the only status that must never receive a call. */
    if (c.status === 'disconnected') return false;
    const own = String(c.phone_number || '').replace(/[^\d]/g, '');
    const fwd = String(c.forward_to || '').replace(/[^\d]/g, '');
    return own === wanted || fwd === wanted;
  }) || null;
}

async function saveCallRecord(call) {
  const data = readDb();
  const v = _voiceRoot(data);
  const i = v.calls.findIndex(c => c.call_id === call.call_id);
  if (i >= 0) v.calls[i] = call; else v.calls.push(call);
  /* Bounded. Call records accumulate forever otherwise, and the JSON
     file is read whole on every request. */
  if (v.calls.length > 20000) v.calls = v.calls.slice(-15000);
  await writeDb(data);
  return call;
}

/* A redelivered webhook must not create a second call — or a second
   order. Looked up by the provider's own call id. */
function findCallByProviderId(providerCallId) {
  if (!providerCallId) return null;
  return _voiceRoot(readDb()).calls.find(c => c.provider_call_id === providerCallId) || null;
}

function getCallRecord(callId, businessId) {
  const c = _voiceRoot(readDb()).calls.find(x => x.call_id === callId);
  if (!c) return null;
  if (businessId && c.business_id !== businessId) return null;
  return c;
}

function listCalls(businessId, { limit = 100, since } = {}) {
  return _voiceRoot(readDb()).calls
    .filter(c => c.business_id === businessId)
    .filter(c => !since || c.start_time >= since)
    .sort((a, b) => b.start_time.localeCompare(a.start_time))
    .slice(0, limit);
}

function callStats(businessId) {
  const today = new Date(); today.setUTCHours(0, 0, 0, 0);
  const monthStart = new Date(); monthStart.setUTCDate(1); monthStart.setUTCHours(0, 0, 0, 0);
  const calls = _voiceRoot(readDb()).calls.filter(c => c.business_id === businessId);

  const todayCalls = calls.filter(c => c.start_time >= today.toISOString());
  const monthCalls = calls.filter(c => c.start_time >= monthStart.toISOString());

  return {
    callsToday: todayCalls.length,
    callsThisMonth: monthCalls.length,
    minutesThisMonth: Math.round(monthCalls.reduce((n, c) => n + (c.duration_seconds || 0), 0) / 60),
    transfers: monthCalls.filter(c => c.transfer_status === 'completed').length,
    failed: monthCalls.filter(c => c.status === 'FAILED' || c.status === 'ERROR').length,
    orders: monthCalls.filter(c => c.order_id).length,
    leads: monthCalls.filter(c => c.lead_id).length,
    appointments: monthCalls.filter(c => c.appointment_id).length,
    complaints: monthCalls.filter(c => c.complaint_id).length,
  };
}

module.exports = {
  /* Exposed so tests can prove the cache cannot serve stale data, and
     so anything with reason to distrust it can start again. */
  _invalidateCache,
  findUserByEmail,
  findUserById,
  createUser,
  getBillingStatus,
  appendCreditTransaction,
  getCreditTransactions,
  getAiBalance,
  getAiSummary,
  appendUsage,
  getUsage,
  getSpentThisMonth,
  getAiSettings,
  setAiSettings,
  getAiPricing,
  getAllAiPricing,
  setAiPricing,
  aiPlatformSnapshot,
  saveSubscription,
  getSubscription,
  findUserBySubscription,
  addPaidSeat,
  removePaidSeat,
  getAgentsForUser,
  getAgentById,
  createAgent,
  updateAgent,
  deleteAgent,
  getAgentByRuntimeKey,
  getAgentByIdPublic,
  recordAgentUsage,
  setDesiredState,
  recordHeartbeat,
  saveDailyReport,
  getDailyReports,
  saveWhatsappConnection,
  clearWhatsappConnection,
  getWhatsappConnectionByRuntimeKey,
  saveWhatsappRouting,
  logIntegrationEvent,
  queueAgentDelivery,
  noteAgentCollected,
  pendingAgentDeliveries,
  clearAgentDelivery,
  getIntegrationEvents,
  getChannelStates,
  savePhoneConnection,
  getPhoneConnection,
  listPhoneConnections,
  findConnectionByNumber,
  saveCallRecord,
  findCallByProviderId,
  getCallRecord,
  addNotification,
  listNotifications,
  countUnreadNotifications,
  markNotificationsRead,
  broadcastNotification,
  listCalls,
  callStats,
  setAgentApproval,
  setAccountApproval,
  isAgentApproved,
  adminSnapshot,
  getUserPlan, setUserPlan, lapseUserPlan,
  setAgentPlan, getAgentPlan, agentAllowance, accountAllowance, lapseAgentPlan,
  getAgentOwnerId, agentsWithPhoneNumbers,
  recordCallMinutes, recordCallMinutesOnce, recordAiCost, recordTextReply, getPlanUsage, getAgentUsage, planAllowance, currentPeriod,
  planIsCurrent, planExpiresAt,
  listUsersWithPlans, wasRenewalNoticeSent, recordRenewalNotice,
  listBusinessesForAdmin,
  getBusinessForAdmin,
  setBusinessSeats,
  createConnection,
  getConnection,
  allConnections,
  listConnections,
  findConnectionByExternal,
  updateConnection,
  setConnectionCredentials,
  recordWebhookEvent,
  saveChannelBinding,
  markWebsiteInstalled,
  setWebsiteDomains,
  /* Repairs a website set up on an older release, where the connection
     record exists and the binding the widget reads does not. */
  repairWebsiteBinding,
  /* Meta compliance: revocation and the right to be forgotten. */
  markMetaChannelsRevoked,
  /* Fiwano: the provider route that needs no Meta app of our own. */
  findAgentByFiwanoChannel,
  rememberFiwanoSession,
  findFiwanoSession,
  consumeFiwanoSession,
  /* Whether customer tokens can be protected at all. */
  vaultStatus,
  /* Erasure, for the GDPR and Meta's data-deletion obligation. */
  deleteAccountAndData,
  /* The admin audit trail. */
  recordAdminAction,
  listAdminActions,
  deleteMetaUserData,
  getDeletionRequest,
  getChannelBindings,
  getChannelBindingPublic, findAgentByMetaAccountId,
  saveChannelHealth,
  removeChannelBinding,
  decryptChannelSecrets,
  agentsWithChannel,
  moveChannelToAgent,
  setBusinessHours,
  ensureWhatsappVerifyToken,
  getAgentStats,
  createSupportTicket,
  getAllSupportTickets,
  hasProcessedCheckoutSession,
  markCheckoutSessionProcessed,
  rememberPendingPlanOrder, findPendingPlanOrder,
  getAgentLicense,
  createPasswordResetToken,
  verifyPasswordResetToken, updateUserProfile, setUserPasswordHash,
  consumePasswordResetToken,
  getLastWriteError,
  flushWrites,
};
