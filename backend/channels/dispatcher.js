/* =====================================================================
   dispatcher.js — getting the reply out, reliably
   ---------------------------------------------------------------------
   Receiving a message is the easy half. Delivering the answer is where
   things actually break: a provider rate-limits you, a token expires
   mid-conversation, a network blips. Without this layer each of those
   is a customer who got no reply and a business that never finds out.

   FOUR THINGS THIS DOES
     1. Queues per connection, so one busy tenant cannot starve another
        and so a provider's per-account rate limit is respected rather
        than hammered.
     2. Retries with exponential backoff and jitter. Jitter matters: a
        provider outage that recovers would otherwise get every queued
        message from every tenant in the same millisecond.
     3. Honours Retry-After. A provider telling you exactly when to come
        back is information worth using rather than guessing over.
     4. Refreshes an expired token once and retries — an expired token
        is a routine event, not a failure worth losing a message over.

   WHAT IT DELIBERATELY DOES NOT DO
   Retry forever. A message with no chance of succeeding — malformed,
   or outside a provider's 24-hour window — fails immediately and
   loudly. Retrying it would hide a real problem behind a queue that
   never drains.
===================================================================== */

const DEFAULTS = {
  maxAttempts: 5,
  baseDelayMs: 500,
  maxDelayMs: 30000,
  concurrencyPerConnection: 1,   // ordered delivery per conversation
  queueLimit: 500,
};

/* Errors it is pointless to retry. Recognised by message because
   providers rarely give machine-readable codes for these. */
const PERMANENT = [
  /24 hour|re-?engagement|outside.*window/i,   // messaging window closed
  /invalid recipient|not a valid|blocked|unsubscribed/i,
  /malformed|invalid parameter|bad request/i,
  /policy|not allowed|forbidden by/i,
];

function isPermanent(err) {
  const m = String(err && err.message || err);
  return PERMANENT.some(p => p.test(m));
}

function isRateLimit(err) {
  const m = String(err && err.message || err);
  return /rate.?limit|too many requests|429|throttl/i.test(m);
}

function isAuthExpiry(err) {
  const m = String(err && err.message || err);
  return /expired|invalid.?token|oauth|unauthori[sz]ed|401/i.test(m);
}

/* Backoff with full jitter. Full rather than partial because the point
   is to spread a thundering herd, and partial jitter still leaves a
   pronounced spike at the start of each window. */
function backoffMs(attempt, opts, retryAfterSeconds) {
  if (retryAfterSeconds) return Math.min(retryAfterSeconds * 1000, opts.maxDelayMs * 4);
  const ceiling = Math.min(opts.baseDelayMs * Math.pow(2, attempt - 1), opts.maxDelayMs);
  return Math.floor(Math.random() * ceiling);
}

function parseRetryAfter(err) {
  const m = String(err && err.message || err).match(/retry[- ]after[:\s]+(\d+)/i);
  return m ? Number(m[1]) : null;
}

class Dispatcher {
  constructor(opts = {}) {
    this.opts = { ...DEFAULTS, ...opts };
    this.queues = new Map();     // connectionId -> { items, running }
    this.stats = { sent: 0, failed: 0, retried: 0, dropped: 0, rateLimited: 0, refreshed: 0 };
    this.onAudit = opts.onAudit || (() => {});
    this.sleep = opts.sleep || ((ms) => new Promise(r => setTimeout(r, ms)));
  }

  /**
   * Queues one outbound message.
   *
   * @param {string} connectionId  tenant+agent+channel; the unit a
   *                               provider rate-limits
   * @param {function} send        async () => result. Throws to signal
   *                               failure.
   * @param {object} meta          for the audit trail — never content
   * @param {function} refresh     optional async () => newSecrets
   */
  enqueue(connectionId, send, meta = {}, refresh = null) {
    if (!this.queues.has(connectionId)) {
      this.queues.set(connectionId, { items: [], running: 0 });
    }
    const q = this.queues.get(connectionId);

    /* A queue that grows without limit turns a provider outage into an
       out-of-memory crash. Shedding the OLDEST is deliberate: in a
       conversation the newest message is the one still worth
       answering. */
    if (q.items.length >= this.opts.queueLimit) {
      const dropped = q.items.shift();
      this.stats.dropped++;
      this.onAudit({ ...dropped.meta, event: 'dropped', reason: 'queue full' });
      if (dropped.reject) dropped.reject(new Error('Queue full — the oldest message was dropped.'));
    }

    return new Promise((resolve, reject) => {
      q.items.push({ send, meta, refresh, resolve, reject, attempt: 0 });
      this._drain(connectionId);
    });
  }

  async _drain(connectionId) {
    const q = this.queues.get(connectionId);
    if (!q || q.running >= this.opts.concurrencyPerConnection) return;
    const job = q.items.shift();
    if (!job) return;

    q.running++;
    try {
      await this._attempt(connectionId, job);
    } finally {
      q.running--;
      if (q.items.length) this._drain(connectionId);
      else if (q.running === 0) this.queues.delete(connectionId);
    }
  }

  async _attempt(connectionId, job) {
    let refreshedOnce = false;

    while (job.attempt < this.opts.maxAttempts) {
      job.attempt++;
      try {
        const result = await job.send();
        this.stats.sent++;
        this.onAudit({ ...job.meta, event: 'sent', attempt: job.attempt });
        job.resolve(result);
        return;
      } catch (err) {
        // No point retrying something that can never succeed.
        if (isPermanent(err)) {
          this.stats.failed++;
          this.onAudit({ ...job.meta, event: 'failed', attempt: job.attempt, reason: 'permanent', detail: err.message });
          job.reject(err);
          return;
        }

        /* An expired token is routine. Refresh once and try again —
           but only once, or a broken refresh becomes an infinite
           loop that looks like a hang. */
        if (isAuthExpiry(err) && job.refresh && !refreshedOnce) {
          refreshedOnce = true;
          try {
            await job.refresh();
            this.stats.refreshed++;
            this.onAudit({ ...job.meta, event: 'token_refreshed', attempt: job.attempt });
            continue;   // retry immediately with the new token
          } catch (refreshErr) {
            this.stats.failed++;
            this.onAudit({ ...job.meta, event: 'failed', reason: 'token refresh failed', detail: refreshErr.message });
            job.reject(new Error('The connection needs reauthorising: ' + refreshErr.message));
            return;
          }
        }

        if (job.attempt >= this.opts.maxAttempts) {
          this.stats.failed++;
          this.onAudit({ ...job.meta, event: 'failed', attempt: job.attempt, reason: 'gave up', detail: err.message });
          job.reject(err);
          return;
        }

        const retryAfter = parseRetryAfter(err);
        if (isRateLimit(err)) {
          this.stats.rateLimited++;
          this.onAudit({ ...job.meta, event: 'rate_limited', attempt: job.attempt, retryAfter });
        }
        this.stats.retried++;
        await this.sleep(backoffMs(job.attempt, this.opts, retryAfter));
      }
    }
  }

  pending() {
    let n = 0;
    for (const q of this.queues.values()) n += q.items.length + q.running;
    return n;
  }

  snapshot() {
    return { ...this.stats, pending: this.pending(), queues: this.queues.size };
  }
}

/* =====================================================================
   IDEMPOTENCY
   Providers retry. Without this, one provider retry means one customer
   answered twice — which reads as a bug to them and a double order to
   the business.
===================================================================== */
class IdempotencyStore {
  constructor({ max = 5000, ttlMs = 6 * 60 * 60 * 1000 } = {}) {
    this.max = max;
    this.ttlMs = ttlMs;
    this.seen = new Map();
  }

  /** True if this is a repeat. Records it if not. */
  check(key) {
    if (!key) return false;
    const now = Date.now();
    const at = this.seen.get(key);
    if (at !== undefined && now - at < this.ttlMs) return true;

    this.seen.set(key, now);
    if (this.seen.size > this.max) {
      for (const [k, t] of this.seen) {
        if (now - t > this.ttlMs) this.seen.delete(k);
        if (this.seen.size <= this.max * 0.8) break;
      }
      while (this.seen.size > this.max) this.seen.delete(this.seen.keys().next().value);
    }
    return false;
  }

  size() { return this.seen.size; }
  clear() { this.seen.clear(); }
}

module.exports = { Dispatcher, IdempotencyStore, isPermanent, isRateLimit, isAuthExpiry, backoffMs, parseRetryAfter };
