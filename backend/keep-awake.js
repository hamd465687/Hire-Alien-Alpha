/* =====================================================================
   keep-awake.js — so the first call of the day is answered
   ---------------------------------------------------------------------
   THE PROBLEM, FROM TWO PIECES OF VENDOR DOCUMENTATION THAT DO NOT
   AGREE WITH EACH OTHER:

     Render: "Render spins down a Free web service that goes 15 minutes
     without receiving any inbound traffic." Waking one takes about a
     minute.

     Telnyx: waits 2000ms for a reply to a call webhook, retries once,
     then gives up.

   Two seconds against a one-minute wake-up. A customer who rings after
   a quiet quarter of an hour is answered by the carrier and connected
   to nothing, and the owner hears exactly what they reported:
   "sometimes it picks up and nobody speaks." The "sometimes" is whether
   the server happened to be awake.

   Meta is more forgiving — it retries webhooks over a longer period, so
   a chat message usually survives a cold start and simply arrives late
   — but a phone call cannot be retried later. There is no second chance
   on a call.

   So the server keeps itself awake by making a request to its own
   public address. That request arrives back through the host's load
   balancer as ordinary inbound traffic, which is what resets the
   idle timer. Pinging ourselves on localhost would NOT work: it never
   leaves the instance, so the platform never sees traffic.

   WHAT THIS COSTS, SAID PLAINLY: a free instance that never sleeps uses
   its free hours continuously. One always-on service fits inside a
   month's allowance with very little to spare, and a second one will
   not. That is a deliberate trade — a phone line that does not answer
   is worth less than the hours saved — and it can be switched off with
   KEEP_AWAKE=false.
===================================================================== */

/* Comfortably inside the 15-minute idle window, with room for a missed
   ping or two without the service dropping off. */
const DEFAULT_INTERVAL_MS = 10 * 60 * 1000;

/* The ping must never be the slow thing holding a shutdown open. */
const PING_TIMEOUT_MS = 20000;

let timer = null;
let stats = { pings: 0, failures: 0, lastOk: null, lastError: null };

function enabled() {
  /* On unless explicitly switched off. A deployment that has a public
     address is one that something is expected to reach. */
  return String(process.env.KEEP_AWAKE || 'true').toLowerCase() !== 'false';
}

/* The health endpoint is the right target: it is cheap, it needs no
   authentication, and it does not touch the database. */
function target(publicUrl) {
  return `${String(publicUrl).replace(/\/+$/, '')}/health`;
}

async function pingOnce({ publicUrl, fetchImpl = fetch, log = console } = {}) {
  const url = target(publicUrl);
  try {
    const r = await fetchImpl(url, {
      method: 'GET',
      headers: { 'User-Agent': 'hirealien-keep-awake' },
      signal: AbortSignal.timeout(PING_TIMEOUT_MS),
    });
    stats.pings++;
    /* ANY reply means the request reached the platform, which is the
       whole point — the idle timer is reset by traffic arriving, not by
       the traffic being successful. */
    stats.lastOk = new Date().toISOString();
    stats.lastError = null;
    return { ok: true, status: r.status };
  } catch (err) {
    stats.pings++;
    stats.failures++;
    stats.lastError = err.message;
    /* Logged quietly. A failed ping is not an outage, and a noisy
       warning every ten minutes would bury the logs that matter. */
    if (stats.failures <= 3 || stats.failures % 30 === 0) {
      log.warn(`[keep-awake] could not reach ${url}: ${err.message}`);
    }
    return { ok: false, error: err.message };
  }
}

function start({ publicUrl = process.env.PUBLIC_BACKEND_URL, intervalMs = DEFAULT_INTERVAL_MS,
  fetchImpl = fetch, log = console } = {}) {
  if (timer) return { started: false, reason: 'already running' };

  if (!enabled()) {
    return { started: false, reason: 'KEEP_AWAKE is false' };
  }
  if (!publicUrl) {
    /* Nothing to ping. Said out loud, because on a free plan this is
       the difference between a phone line that answers and one that
       does not. */
    log.log('[keep-awake] off: PUBLIC_BACKEND_URL is not set, so this server cannot reach itself. '
      + 'On a free plan it will sleep after 15 minutes, and the first call after that will not be answered '
      + '— carriers wait about two seconds and a sleeping service takes about a minute to wake.');
    return { started: false, reason: 'no PUBLIC_BACKEND_URL' };
  }
  /* A local address never leaves the machine, so it cannot keep a
     hosted instance awake, and pinging it would only waste cycles. */
  if (/^https?:\/\/(localhost|127\.|0\.0\.0\.0|\[::1\])/i.test(publicUrl)) {
    return { started: false, reason: 'local address' };
  }

  timer = setInterval(() => { pingOnce({ publicUrl, fetchImpl, log }); }, intervalMs);
  /* Must not hold the process open: a server that will not shut down is
     worse than one that sleeps. */
  if (timer.unref) timer.unref();

  log.log(`[keep-awake] on: this server will touch its own address every ${Math.round(intervalMs / 60000)} minutes `
    + 'so it does not fall asleep between calls. Set KEEP_AWAKE=false to turn this off.');
  return { started: true, intervalMs, url: target(publicUrl) };
}

function stop() {
  if (timer) { clearInterval(timer); timer = null; return true; }
  return false;
}

function snapshot() { return { running: !!timer, ...stats }; }
function _reset() { stop(); stats = { pings: 0, failures: 0, lastOk: null, lastError: null }; }

module.exports = { start, stop, pingOnce, snapshot, enabled, target, DEFAULT_INTERVAL_MS, _reset };
