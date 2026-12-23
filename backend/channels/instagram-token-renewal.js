/* =====================================================================
   instagram-token-renewal.js — the step that makes it last
   ---------------------------------------------------------------------
   An Instagram Login token is good for SIXTY DAYS. Meta's own
   documentation is blunt about what happens next: a token that is not
   refreshed within those sixty days expires AND CANNOT BE REFRESHED.
   The only way back is for the business to connect again.

   So without this file the feature works beautifully, demos
   beautifully, and then — two months after a business connects —
   Instagram messages simply stop arriving. No error, no email, nothing
   in the product that says why, and the owner has long since forgotten
   they connected anything. That is the single worst failure shape this
   product has, and it is the one an implementation that stops at "it
   works" always ships.

   HOW OFTEN, AND WHY NOT MORE

   Refreshed once a token is past thirty days old, which leaves a full
   month of further chances before it could ever lapse. Meta requires
   the token to be at least twenty-four hours old before it can be
   refreshed at all, so refreshing eagerly would simply fail; and a
   refresh resets the clock to sixty days, so doing it monthly means a
   business is never within a month of losing their channel.

   Checked every six hours. A server that is restarted daily still
   refreshes; a server left running for a year does roughly fourteen
   hundred harmless checks and about twelve real refreshes per account.

   ONE FAILURE IS NOT A PROBLEM; THIRTY DAYS OF FAILURES IS

   A refresh that fails is retried on the next sweep, silently, because
   Meta being briefly unreachable is not news. What IS news is a token
   now inside ten days of expiry with refreshes still failing: that is
   a channel about to go dead, and the owner is told while they can
   still do something about it.
===================================================================== */
const db = require('../db');
const ig = require('./instagram-login');

const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;      // six hours
const REFRESH_AFTER_DAYS = 30;                   // half of the sixty
const WARN_WITHIN_DAYS = 10;                     // tell the owner
const DAY = 24 * 60 * 60 * 1000;

function daysUntil(iso) {
  const t = new Date(iso || 0).getTime();
  if (!Number.isFinite(t) || !t) return null;
  return (t - Date.now()) / DAY;
}

/**
 * Every Instagram binding made with Instagram Login.
 *
 * Read straight from the database rather than through a per-agent
 * accessor: this runs with no logged-in user, and a sweep that needs a
 * session is a sweep that never runs.
 */
function instagramLoginBindings() {
  return db.agentsWithChannel('instagram')
    /* A Page-connected account is not ours to renew: its token is a
       Facebook Page token, which does not expire the same way and
       would be refused by this endpoint. */
    .filter(row => row.secrets && row.secrets.loginMethod === 'instagram');
}

/**
 * One pass. Returns what it did, so a test can assert on it and the
 * log can be honest about nothing having happened.
 */
async function runRenewalSweep({ now = Date.now(), fetchImpl } = {}) {
  const result = { checked: 0, refreshed: [], failed: [], warned: [] };
  const previousFetch = globalThis.fetch;
  if (fetchImpl) globalThis.fetch = fetchImpl;

  try {
    for (const { agentId, ownerId, binding, secrets } of instagramLoginBindings()) {
      result.checked += 1;

      const token = secrets.igUserToken || secrets.accessToken;
      if (!token) continue;

      const details = binding.details || {};
      const expiresAt = details.tokenExpiresAt || secrets.tokenExpiresAt || null;
      const left = daysUntil(expiresAt);

      /* WHEN WE DO NOT KNOW, WE REFRESH.
         A binding written before the expiry was recorded has no date.
         Doing nothing would leave exactly those connections to die
         quietly, which is the fault this file exists to prevent — and
         a refresh costs one request. */
      const ageDays = details.tokenRefreshedAt || binding.connectedAt
        ? (now - new Date(details.tokenRefreshedAt || binding.connectedAt).getTime()) / DAY
        : null;

      const dueByExpiry = left !== null && left <= (60 - REFRESH_AFTER_DAYS);
      const dueByAge = ageDays !== null && ageDays >= REFRESH_AFTER_DAYS;
      const unknown = left === null && ageDays === null;

      /* Meta refuses a token less than a day old. Trying anyway would
         log a failure for a connection made ten minutes ago. */
      const tooYoung = ageDays !== null && ageDays < 1;

      if (tooYoung || !(dueByExpiry || dueByAge || unknown)) continue;

      try {
        const fresh = await ig.refreshToken(token);
        await db.saveChannelBinding(agentId, ownerId, 'instagram', {
          secrets: { ...secrets, igUserToken: fresh.token, accessToken: fresh.token },
          details: {
            ...details,
            tokenExpiresAt: fresh.expiresAt || details.tokenExpiresAt || null,
            tokenRefreshedAt: new Date(now).toISOString(),
            tokenRefreshFailures: 0,
          },
        });
        result.refreshed.push({ agentId, expiresAt: fresh.expiresAt });
      } catch (err) {
        const failures = Number(details.tokenRefreshFailures || 0) + 1;
        await db.saveChannelBinding(agentId, ownerId, 'instagram', {
          secrets,
          details: {
            ...details,
            tokenRefreshFailures: failures,
            tokenRefreshLastError: err.message,
          },
        }).catch(() => { /* a write failure must not stop the sweep */ });
        result.failed.push({ agentId, reason: err.message, failures });

        /* THE ONE THING WORTH SAYING OUT LOUD. A single failure is
           weather. A token inside ten days of expiry that will not
           refresh is a channel about to stop working, and the owner
           can still fix it by connecting again — but only if they
           know. */
        if (left !== null && left <= WARN_WITHIN_DAYS) {
          await db.logIntegrationEvent(agentId, {
            channel: 'instagram', provider: 'instagram', type: 'token_expiring', ok: false,
            detail: `Instagram will stop delivering messages in about ${Math.max(0, Math.round(left))} `
              + 'day(s): the permission could not be renewed automatically. Press Connect '
              + `Instagram again to put it right. (Instagram said: ${err.message})`,
          }).catch(() => {});
          result.warned.push({ agentId, daysLeft: Math.round(left) });
        }
      }
    }
  } finally {
    if (fetchImpl) globalThis.fetch = previousFetch;
  }

  return result;
}

let timer = null;

function startInstagramTokenRenewal() {
  if (timer) return;
  if (!ig.configured()) return;    // nothing to renew on this deployment

  const tick = async () => {
    try {
      const r = await runRenewalSweep();
      if (r.refreshed.length || r.failed.length) {
        console.log(`[instagram] ${r.refreshed.length} token(s) renewed, ${r.failed.length} failed, `
          + `${r.checked} account(s) checked.`);
        for (const f of r.failed) {
          console.warn(`[instagram] could not renew ${f.agentId} (attempt ${f.failures}): ${f.reason}`);
        }
      }
    } catch (err) {
      console.error('[instagram] token renewal sweep failed:', err.message);
    }
  };

  /* Two minutes after boot. A deployment that happens to land on the
     day a token is due must not wait six hours for the first check. */
  setTimeout(tick, 2 * 60 * 1000);
  timer = setInterval(tick, CHECK_EVERY_MS);
  if (timer.unref) timer.unref();
  console.log('[instagram] Instagram Login tokens will be renewed automatically (checked every 6 hours).');
}

function stopInstagramTokenRenewal() {
  if (timer) { clearInterval(timer); timer = null; }
}

module.exports = {
  runRenewalSweep, startInstagramTokenRenewal, stopInstagramTokenRenewal,
  instagramLoginBindings, REFRESH_AFTER_DAYS, WARN_WITHIN_DAYS, CHECK_EVERY_MS,
};
