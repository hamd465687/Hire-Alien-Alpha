/* =====================================================================
   public-url.js — what address the outside world reaches us on
   ---------------------------------------------------------------------
   Several things need our own public address: the config handed to an
   AI employee, the redirect a provider returns a customer to, and the
   webhook address a provider delivers messages to.

   PUBLIC_BACKEND_URL is the setting for it, and it is the right answer
   when it is set. But it is one more thing for the owner to get right,
   and when it is missing the failures are indirect and badly worded.
   One owner pasted a Fiwano key, pressed Connect, and was told to set
   META_APP_ID — because Fiwano reported itself unavailable for want of
   a delivery address, the page fell back to the direct Meta route, and
   that route complained about the credential IT was missing. Three
   correct messages adding up to a wrong one.

   So the address is DERIVED from the request when the setting is
   absent. That is not a guess: the browser or provider reached us on
   that host a moment ago, which is better evidence than a value typed
   into a dashboard weeks earlier. Render and every other proxy put the
   original host and scheme in x-forwarded-host and x-forwarded-proto.

   The setting still wins when present, because an operator who has set
   it deliberately — a custom domain, say — means it.
===================================================================== */

/* The configured value, or '' if it is unusable. Trimmed, because a
   value pasted into a dashboard arrives with spaces and newlines more
   often than not, and an untrimmed one fails in ways that look like a
   wrong key rather than a stray space. */
function configuredBase() {
  const v = String(process.env.PUBLIC_BACKEND_URL || '').trim().replace(/\/+$/, '');
  return /^https?:\/\/[^\s]+$/i.test(v) ? v : '';
}

/* Our public address, derived from the request if it is not set.
   Returns '' only when there is genuinely nothing to go on. */
function publicBase(req) {
  const configured = configuredBase();
  if (configured) return configured;
  if (!req) return '';

  /* A proxy may send a list; the first entry is the original client. */
  const first = (v) => String(v || '').split(',')[0].trim();

  const host = first(req.headers && req.headers['x-forwarded-host'])
    || first(req.get && req.get('host'))
    || first(req.headers && req.headers.host);
  if (!host) return '';

  /* A host with no dot is a local name and cannot be reached by a
     provider, so it is no use as a webhook address. It is still
     returned, because it is correct for local testing — the caller
     decides whether reachability matters. */
  const proto = first(req.headers && req.headers['x-forwarded-proto'])
    || (req.secure ? 'https' : null)
    || first(req.protocol)
    || 'https';

  return `${proto}://${host}`;
}

/* True when the address we would hand a provider is one it can
   actually reach. A provider cannot deliver to localhost.

   A CONFIGURED ADDRESS IS ALWAYS TRUSTED, even a loopback one. An
   operator who typed it means it, and local end-to-end testing depends
   on being able to point a stand-in provider at 127.0.0.1. Refusing
   those broke every Fiwano test the moment this check was added, which
   is exactly the warning it needed. Only a DERIVED address is policed,
   because that is the case where we are guessing on the owner's behalf
   and a wrong guess is a channel that connects and then never
   delivers. */
function reachableFromOutside(base) {
  if (!base) return false;
  if (configuredBase() && base === configuredBase()) return true;
  const host = base.replace(/^https?:\/\//i, '').split('/')[0].split(':')[0];
  if (!host.includes('.')) return false;                     // "localhost", a container name
  if (/^127\.|^10\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\./.test(host)) return false;
  if (/^(localhost|0\.0\.0\.0)$/i.test(host)) return false;
  return true;
}

module.exports = { publicBase, configuredBase, reachableFromOutside };

/* =====================================================================
   THE CANONICAL ADDRESS — the one that does NOT redirect
   ---------------------------------------------------------------------
   This exists because of a real, total failure. Fiwano's event log:

       Fiwano could not deliver to your webhook URL
       https://hirealien.com/api/channels/fiwano/webhook
       HTTP 307 — Dropped after 8 attempts

   Every customer message was lost. The site's canonical address is
   www.hirealien.com, and the host redirects the bare domain to it with
   a 307. Fiwano does not follow redirects — few webhook senders do,
   and they are right not to: following a redirect on a signed POST
   means re-sending the body and the signature somewhere new.

   The bare domain was handed over because the address is derived from
   the request, and the owner happened to be browsing the bare domain
   when they pressed Connect. Deriving it was the right call — it
   removed a setting nobody could get right — but deriving a host that
   redirects is worse than useless, because everything looks connected
   and nothing is ever delivered.

   So before an address is given to a provider, it is TESTED: if it
   answers with a redirect, the redirect's own target is used instead.
   One hop, because a chain of them is a misconfiguration we should
   report rather than chase.
===================================================================== */

/* Cached per-origin, because this runs on a connect and a status check
   and the answer does not change between them. Short-lived so a
   corrected DNS or host setting is picked up without a restart. */
const canonicalCache = new Map();
const CANONICAL_TTL_MS = 10 * 60 * 1000;

async function canonicalBase(req, { fetchImpl = fetch, timeoutMs = 4000 } = {}) {
  const start = publicBase(req);
  if (!start) return { base: '', checked: false };

  const hit = canonicalCache.get(start);
  if (hit && Date.now() - hit.at < CANONICAL_TTL_MS) return hit.value;

  let value = { base: start, checked: true, redirected: false };
  try {
    /* /health is public, cheap, and exempt from the HTTPS redirect, so
       a 3xx here means the HOST is redirecting, not our own app. */
    const res = await fetchImpl(`${start}/health`, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (location) {
        const target = new URL(location, start);
        const resolved = `${target.protocol}//${target.host}`;
        if (resolved !== start) {
          value = {
            base: resolved,
            checked: true,
            redirected: true,
            from: start,
            status: res.status,
          };
        }
      } else {
        /* A redirect with nowhere to go. Report it rather than guess. */
        value = { base: start, checked: true, redirected: true, unresolvable: true, status: res.status };
      }
    }
  } catch (err) {
    /* Unreachable from here is not the same as wrong — a host may
       refuse a request from its own container. The derived address is
       kept and the caller is told the check did not complete, so
       nothing is rejected on the strength of a failed probe. */
    value = { base: start, checked: false, error: err.message };
  }

  canonicalCache.set(start, { at: Date.now(), value });
  return value;
}

function _clearCanonicalCache() { canonicalCache.clear(); }

module.exports.canonicalBase = canonicalBase;
module.exports._clearCanonicalCache = _clearCanonicalCache;

/* =====================================================================
   DOES AN ADDRESS WE GAVE A CARRIER ACTUALLY REACH US?
   ---------------------------------------------------------------------
   Telnyx fetches call instructions from the voice URL on its TeXML
   application. If it does not get HTTP 200 with a valid <Response>
   document, the caller hears Telnyx's own announcement — "We are
   sorry. An application error has occurred. Goodbye!" — and the call
   ends. That is what an owner reported hearing, and it is also what
   Fiwano hit as HTTP 307: a site that answers on www while the bare
   domain redirects to it.

   The distinction that matters, and the reason this is a separate
   check: a 3xx means the request NEVER REACHED OUR APP. A 401 or 403
   means it did and was refused for want of a carrier signature, which
   is exactly right for an unsigned probe. So a refusal is a PASS here
   and a redirect is a FAIL — the opposite of what a naive "is it 200"
   check would conclude.
===================================================================== */
async function probeNoRedirect(url, { fetchImpl = fetch, timeoutMs = 5000, method = 'POST' } = {}) {
  try {
    const res = await fetchImpl(url, {
      method,
      redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: method === 'POST' ? 'CallSid=probe&From=%2B10000000000&To=%2B10000000001' : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.status >= 300 && res.status < 400) {
      return {
        ok: false,
        reason: 'redirect',
        status: res.status,
        location: res.headers.get('location') || null,
      };
    }

    /* Anything our own app answered — including a refusal for a
       missing signature — proves the address reaches us. */
    return { ok: true, status: res.status, reachedApp: true };
  } catch (err) {
    return { ok: false, reason: 'unreachable', error: err.message };
  }
}

module.exports.probeNoRedirect = probeNoRedirect;

/* =====================================================================
   WHERE TO SEND A CUSTOMER BACK TO — NOT THE SAME QUESTION
   ---------------------------------------------------------------------
   THE OWNER'S REPORT: "when billing is done successfully the
   transaction, it signs out and asks you to log in again."

   Exactly what happens, and the cause is one line above: publicBase()
   prefers PUBLIC_BACKEND_URL over the host the request arrived on. For
   a WEBHOOK that is right — a provider needs the canonical,
   non-redirecting address, whatever the browser happened to be using.

   For sending a CUSTOMER BACK it is wrong, and badly so. The session
   lives in the browser, under the ORIGIN it was created on, because
   that is how browser storage works: it is per-origin, and
   https://hirealien.com and https://www.hirealien.com and
   https://something.onrender.com are three different origins holding
   three different, separate stores.

   So a customer who signs in on one origin, pays, and is returned by
   the payment provider to a DIFFERENT origin arrives at a page with no
   session in it. Nothing logged them out. They were handed to a place
   their login was never kept. The dashboard finds no session, does the
   only correct thing it can, and sends them to log in — and from the
   outside that is indistinguishable from being signed out by the
   payment.

   There was a second, worse version of this: with neither variable set,
   the base came out as the empty string and the provider was given the
   RELATIVE address "/dashboard.html?welcome=1", which a provider
   resolves against ITS OWN host. The customer is returned to the
   payment provider's domain.

   So: a return address is built from the REQUEST — the browser that is
   starting the payment, which is by definition the origin holding the
   session — and the configured value is only a fallback for when there
   is no host to read. It is never relative.
===================================================================== */
function browserReturnBase(req) {
  const first = (v) => String(v || '').split(',')[0].trim();

  const host = (req && (
    first(req.headers && req.headers['x-forwarded-host'])
    || first(req.get && req.get('host'))
    || first(req.headers && req.headers.host)
  )) || '';

  if (host) {
    const proto = first(req.headers && req.headers['x-forwarded-proto'])
      || (req.secure ? 'https' : null)
      || first(req.protocol)
      || 'https';
    return `${proto}://${host}`;
  }

  /* No host to read: a configured address is better than nothing, and
     an absolute one is the only kind a payment provider can use. */
  const configured = String(process.env.PUBLIC_SITE_URL || process.env.PUBLIC_BACKEND_URL || '')
    .trim().replace(/\/+$/, '');
  return /^https?:\/\/[^\s]+$/i.test(configured) ? configured : '';
}

module.exports.browserReturnBase = browserReturnBase;
