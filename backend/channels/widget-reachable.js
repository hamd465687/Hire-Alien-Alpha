/* =====================================================================
   channels/widget-reachable.js — can a customer's website actually
   load our widget file?
   ---------------------------------------------------------------------
   THE OWNER'S REPORT, twice now: "the chat bubble does not appear."

   Not "it appears and errors" — it does not appear at all. That is a
   different fault from every one fixed before it, and it has exactly
   one cause: the browser could not load the script.

   `<script src="https://…/hirealien.js">` is the whole install. If that
   request fails, a page shows NOTHING. No bubble, no error on screen,
   nothing in the dashboard, and the only trace anywhere is one line in
   a browser console the owner has no reason to open. Reproduced in a
   real browser: a page whose snippet pointed at an address that would
   not load rendered no bubble and reported nothing, while the same page
   with a reachable address worked first time.

   WHAT MAKES IT UNREACHABLE is almost never the widget. It is the
   ADDRESS in the snippet, and there are several ordinary ways for that
   to be wrong on a live deployment:

     - PUBLIC_BACKEND_URL points somewhere else, or at a host whose
       certificate is not ready yet;
     - the platform is on a free hosting tier and was ASLEEP, so the
       request took the best part of a minute and the browser gave up;
     - the snippet was issued on one host and the site is on another.

   Every one of those is invisible from the dashboard, and every one
   produces the identical symptom.

   SO THE ADDRESS IS CHECKED BEFORE IT IS HANDED OVER. We fetch our own
   widget from the exact address the snippet will contain, and tell the
   owner what happened. It is the same request their visitor's browser
   will make, from outside, so it catches all three causes above.

   WHAT THIS DELIBERATELY DOES NOT DO: refuse. An owner may be setting
   up before DNS has propagated, and a snippet they cannot copy is
   worse than one with a warning on it. So the snippet is always
   issued, and the verdict travels beside it.
===================================================================== */

const CHECK_TIMEOUT_MS = Number(process.env.WIDGET_CHECK_TIMEOUT_MS) > 0
  ? Number(process.env.WIDGET_CHECK_TIMEOUT_MS)
  : 6000;

/* Enough of the file to prove it is OUR widget and not a hosting
   provider's "site not found" page, which also answers 200. */
const SIGNATURE = 'hirealien';

/**
 * @param {string} base  the absolute address the snippet will use
 * @returns {Promise<{ok:boolean, url:string, status?:number,
 *   code?:string, error?:string, fix?:string}>}
 */
async function checkWidgetReachable(base) {
  const url = `${String(base || '').replace(/\/+$/, '')}/hirealien.js`;

  if (!/^https?:\/\//i.test(url)) {
    return {
      ok: false,
      url,
      code: 'no_address',
      error: 'There is no public address to serve the chat widget from.',
      fix: 'Set PUBLIC_BACKEND_URL to your https address in Render and redeploy.',
    };
  }

  /* =====================================================================
     AN INSECURE ADDRESS ON A SECURE SITE IS REFUSED BEFORE IT IS SENT
     ---------------------------------------------------------------------
     A page served over https is not allowed to request an http address.
     The browser blocks it as mixed content and the request rejects —
     which the chat reports as "could not reach us just now", the same
     sentence it shows for a broken connection. Nothing reaches this
     platform, so nothing here can notice.

     Almost every site builder's preview is served over https, so this
     is fatal on the customer's own site while the owner's own http
     test works perfectly. Worth naming precisely, because the symptom
     points nowhere near the cause. Local addresses are exempt: a
     browser treats localhost as secure.
  ===================================================================== */
  const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(url);
  if (/^http:\/\//i.test(url) && !isLocal) {
    return {
      ok: false,
      url,
      code: 'insecure',
      secureUrl: url.replace(/^http:/i, 'https:'),
      error: `Your chat widget is served from ${url}, which is not a secure address. A `
        + 'website served over https is not allowed to talk to one, so the browser blocks '
        + 'the chat before it sends anything and the bubble says it cannot reach us.',
      fix: 'Set PUBLIC_BACKEND_URL to the https address of this platform and redeploy.',
    };
  }

  /* =====================================================================
     DOES THIS ADDRESS REDIRECT? ASK BEFORE FOLLOWING.
     ---------------------------------------------------------------------
     This followed redirects, because that is what a browser does with a
     `<script src=...>` — and so it reported a redirecting address as
     perfectly healthy while the chat on that site could not say a word.

     A browser does NOT treat the two the same. Before a cross-origin
     POST carrying JSON it sends a preflight, and **a preflight answered
     with a redirect fails**. Not follows — fails. So on an address that
     redirects, the widget file loads, the bubble appears, and every
     message is refused by the browser before it leaves the page. The
     owner sees "could not reach us just now", the card never leaves
     "Finishing setup", and the check told them everything was fine.

     A bare domain redirecting to its www one is the ordinary case, and
     this platform is deployed behind exactly that. So the redirect is
     now caught, and the address it ends at is named — that is the one
     that belongs in the snippet.
  ===================================================================== */
  try {
    const firstHop = await fetch(url, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    if (firstHop.status >= 300 && firstHop.status < 400) {
      const to = firstHop.headers.get('location') || '';
      const finalUrl = (() => {
        try { return new URL(to, url).toString(); } catch { return to; }
      })();
      const finalBase = finalUrl.replace(/\/hirealien\.js$/, '');
      return {
        ok: false,
        url,
        status: firstHop.status,
        code: 'redirects',
        finalUrl,
        finalBase,
        error: `${url} answers with a redirect (${firstHop.status}) to ${finalUrl}. The chat `
          + 'widget itself loads through a redirect, so the bubble appears — but a browser '
          + 'refuses to send a message through one, so the chat cannot say a word and your '
          + 'website card never finishes connecting.',
        fix: `Set PUBLIC_BACKEND_URL to ${finalBase} — the address it ends up at — and `
          + 'redeploy. That is the one that belongs in the snippet.',
      };
    }
  } catch (err) {
    /* Fall through to the ordinary attempt below, which reports the
       failure properly. */
  }

  let res;
  try {
    res = await fetch(url, {
      /* A GET rather than a HEAD: some hosts answer HEAD differently
         from GET, and the browser will be doing a GET. Testing the
         thing that is not the thing is how this product has been
         caught before. */
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
  } catch (err) {
    const timedOut = /abort|timeout/i.test(String(err && err.name) + String(err && err.message));
    return {
      ok: false,
      url,
      code: timedOut ? 'too_slow' : 'unreachable',
      error: timedOut
        ? `Your chat widget took longer than ${Math.round(CHECK_TIMEOUT_MS / 1000)} seconds to `
          + 'load from this address, which is long enough that a visitor\'s browser gives up '
          + 'and no chat bubble appears.'
        : `Your chat widget could not be loaded from ${url} (${err.message}).`,
      fix: timedOut
        ? 'This is usually a free hosting plan putting the service to sleep. Check that '
          + 'PUBLIC_BACKEND_URL is set — it is what keeps the service awake — or move to a '
          + 'plan that does not sleep.'
        : 'Check that PUBLIC_BACKEND_URL is your real public https address and that the '
          + 'certificate for it is live.',
    };
  }

  if (!res.ok) {
    return {
      ok: false,
      url,
      status: res.status,
      code: 'bad_status',
      error: `Your chat widget answered ${res.status} at ${url}, so a visitor's browser gets `
        + 'nothing and no chat bubble appears.',
      fix: res.status === 404
        ? 'The address is reachable but is not serving the widget. Check that PUBLIC_BACKEND_URL '
          + 'points at this platform rather than at your own website.'
        : 'Check that PUBLIC_BACKEND_URL points at this platform and that it is deployed.',
    };
  }

  /* 200 from something that is not us. A parked domain, a site
     builder's placeholder and a misconfigured proxy all answer 200
     with HTML, and a browser asked to run HTML as a script does
     nothing at all — which looks exactly like the fault being
     diagnosed. */
  const body = await res.text().catch(() => '');
  if (!body.toLowerCase().includes(SIGNATURE)) {
    return {
      ok: false,
      url,
      status: res.status,
      code: 'not_the_widget',
      error: `${url} answered, but what came back is not the chat widget — so a visitor's `
        + 'browser downloads it, finds it is not a script it can run, and no bubble appears.',
      fix: 'PUBLIC_BACKEND_URL is almost certainly pointing at your own website rather than at '
        + 'this platform. Set it to the address this dashboard is served from.',
    };
  }

  return { ok: true, url, status: res.status, bytes: body.length };
}

module.exports = { checkWidgetReachable, CHECK_TIMEOUT_MS };
