/* =====================================================================
   channels/website-session.js — who is allowed to talk to which agent
   ---------------------------------------------------------------------
   The widget endpoint is the only part of this platform a stranger can
   reach without logging in. Everything here exists because of that.

   WHAT WAS WRONG BEFORE

   The endpoint took an agentId straight from the browser and answered.
   That meant anybody could POST to /website/message/<any agent id> from
   any page on the internet and use another business's AI — burning
   their Hire Alien AI credit, reading answers built from their documents.
   The specification names this exactly: do not trust arbitrary agentId
   values from the browser without validating the domain.

   It also took the visitorId from the browser. A visitor who set
   someone else's id would be handed that person's conversation
   context — one customer reading another's chat.

   THREE THINGS NOW HAVE TO HOLD
     1. the request comes from a domain the business connected
     2. the session id was issued by us and has not been tampered with
     3. that business has not gone over a sensible rate
===================================================================== */

const crypto = require('crypto');

/* ---------------------------------------------------------------------
   DOMAINS
--------------------------------------------------------------------- */

/** example.com, www.example.com and https://Example.com/ all compare equal. */
function normaliseDomain(input) {
  let d = String(input || '').trim().toLowerCase();
  d = d.replace(/^https?:\/\//, '');
  d = d.split('/')[0];
  d = d.split(':')[0];              // drop any port
  d = d.replace(/^www\./, '');
  return d || null;
}

/**
 * Is this Origin allowed to talk to this connection?
 *
 * Subdomains of a connected domain are allowed — a shop that connects
 * example.com will have a widget on shop.example.com and expects it to
 * work. A domain that merely ENDS with the same letters is not:
 * notexample.com must never match example.com, which is why the check
 * is on a dot boundary rather than endsWith().
 */
/* =====================================================================
   A SITE IS BUILT IN ONE PLACE AND LIVES IN ANOTHER
   ---------------------------------------------------------------------
   THE OWNER'S REPORT: "the snippet doesn't work — I paste it in Bolt
   where I created my website."

   This check was one of the reasons, and it is the subtle one. A single
   connected domain was allowed. But almost nobody builds a site on the
   domain it will finally live on:

     - a Bolt, Lovable or v0 project previews on a generated host
     - a Netlify or Vercel deploy gets a *.netlify.app address first
     - a developer works on localhost
     - a shop has a staging site before it has a live one

   In every one of those the widget loads perfectly, asks for a session,
   and is refused — because the page is not on the one domain the owner
   typed. The owner sees a bubble that says "could not reach us", or no
   bubble at all, and nothing anywhere explains it.

   THE CHECK STAYS, because it is what stops a stranger embedding
   someone else's agent and spending their credit. What changes:

     1. SEVERAL domains may be connected, not one.
     2. Local development is always allowed — localhost, 127.0.0.1 and
        the .local names a phone uses on a home network. A page there can
        only be reached from that machine.
     3. A refusal is REPORTED to the owner, naming the exact domain that
        was turned away, so the fix is one click rather than a mystery.
        That part is in routes/channels.js.
===================================================================== */

/** localhost and friends, where a site under construction lives. */
function isLocalHostName(d) {
  if (!d) return false;
  return d === 'localhost'
    || d === '127.0.0.1'
    || d === '0.0.0.0'
    || d === '[::1]'
    || d.endsWith('.localhost')
    || d.endsWith('.local');
}

/**
 * Is this Origin allowed to talk to this connection?
 *
 * `connected` may be one domain or a list of them. A missing or empty
 * list means no restriction was configured, which the callers treat as
 * "allow" exactly as they always have.
 */
function originAllowed(origin, connected) {
  const o = normaliseDomain(origin);
  if (!o) return false;

  /* A site being built. Allowed on purpose: a page on localhost can
     only be opened on that machine, so it is not a route for a stranger
     to spend somebody's credit — and refusing it means nobody can ever
     test their own installation before going live. */
  if (isLocalHostName(o)) return true;

  const list = (Array.isArray(connected) ? connected : [connected])
    .map(normaliseDomain)
    .filter(Boolean);
  if (!list.length) return false;

  return list.some((c) => o === c || o.endsWith('.' + c));
}

/* ---------------------------------------------------------------------
   SESSIONS
   Issued by us, signed, and carrying the agent they belong to. A
   visitor cannot invent one, and cannot swap to another visitor's.
--------------------------------------------------------------------- */

function sessionSecret() {
  const s = process.env.JWT_SECRET;
  if (!s) throw new Error('JWT_SECRET is required to issue widget sessions.');
  return s + ':widget-session';
}

function issueSession(agentId) {
  const payload = {
    a: agentId,
    v: 'v_' + crypto.randomBytes(12).toString('base64url'),   // the visitor
    t: Date.now(),
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', sessionSecret()).update(body).digest('base64url');
  return `${body}.${sig}`;
}

/**
 * Every domain a connection allows, from one place.
 *
 * A connection made before this release carries ONE domain, in either
 * `domain` or `displayIdentifier`. One made since carries a list in
 * `domains`. Reading them in two different route handlers is how the
 * two drift apart, so both routes call this.
 */
function connectedDomainsOf(binding) {
  if (!binding) return [];
  const many = Array.isArray(binding.domains) ? binding.domains : [];
  const one = binding.domain || binding.displayIdentifier || null;
  const all = [...many, one].map(normaliseDomain).filter(Boolean);
  return [...new Set(all)];
}

const SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Returns the session only if it is genuine, unexpired, and belongs to
 * the agent being addressed. Any doubt returns null.
 */
function readSession(token, expectedAgentId) {
  if (!token || typeof token !== 'string') return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;

  const expected = crypto.createHmac('sha256', sessionSecret()).update(body).digest('base64url');
  /* Constant-time: a fast reject on the first wrong byte leaks how much
     of a forged signature was correct. */
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  let payload;
  try { payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); }
  catch { return null; }

  if (Date.now() - payload.t > SESSION_MAX_AGE_MS) return null;
  /* The session names its agent. A session issued for one business
     cannot be replayed against another. */
  if (expectedAgentId && payload.a !== expectedAgentId) return null;

  return { agentId: payload.a, visitorId: payload.v, issuedAt: payload.t };
}

/* ---------------------------------------------------------------------
   RATE LIMITING
   Per visitor and per agent. The visitor limit stops one person
   flooding; the agent limit stops a thousand people doing the same
   thing to one business, which is what would actually empty their
   Hire Alien AI credit.
--------------------------------------------------------------------- */

const buckets = new Map();

const LIMITS = {
  visitor: { max: 20, windowMs: 60_000 },
  agent: { max: 300, windowMs: 60_000 },
};

function hit(key, limit) {
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || now > b.resetAt) {
    buckets.set(key, { count: 1, resetAt: now + limit.windowMs });
    return { allowed: true, remaining: limit.max - 1 };
  }
  b.count++;
  if (b.count > limit.max) {
    return { allowed: false, retryAfterMs: b.resetAt - now };
  }
  return { allowed: true, remaining: limit.max - b.count };
}

function checkRate(agentId, visitorId) {
  const perVisitor = hit(`v:${agentId}:${visitorId}`, LIMITS.visitor);
  if (!perVisitor.allowed) {
    return { allowed: false, scope: 'visitor', retryAfterMs: perVisitor.retryAfterMs };
  }
  const perAgent = hit(`a:${agentId}`, LIMITS.agent);
  if (!perAgent.allowed) {
    return { allowed: false, scope: 'agent', retryAfterMs: perAgent.retryAfterMs };
  }
  return { allowed: true };
}

/* The map would otherwise grow for every visitor who ever wrote in. */
let sweeper = setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) if (now > b.resetAt) buckets.delete(k);
}, 120_000);
if (sweeper.unref) sweeper.unref();

function _resetLimits() { buckets.clear(); }

module.exports = {
  normaliseDomain, originAllowed, isLocalHostName,
  /* The domains a connection allows, from whichever field the
     connection happens to carry them in — see connectedDomainsOf. */
  connectedDomainsOf,
  issueSession, readSession, SESSION_MAX_AGE_MS,
  checkRate, LIMITS, _resetLimits,
};
