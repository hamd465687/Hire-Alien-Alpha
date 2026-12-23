/* =====================================================================
   net-check.js — is the address we hand to Meta actually reachable?
   ---------------------------------------------------------------------
   WHY THIS EXISTS

   A customer clicked "Continue as ..." on Meta's own dialog and landed
   on:

       This site can't provide a secure connection
       hirealien.com uses an unsupported protocol
       ERR_SSL_VERSION_OR_CIPHER_MISMATCH

   Nothing in this codebase was wrong. Meta did exactly what it was
   told: it sent the browser to the redirect_uri we gave it, which is
   built from PUBLIC_BACKEND_URL. That address had no working TLS
   certificate, so the browser refused the connection before a single
   byte of our application ran.

   The usual cause is not an outage. It is that the certificate covers
   one hostname and PUBLIC_BACKEND_URL names the other — a certificate
   issued for www.example.com while PUBLIC_BACKEND_URL says
   https://example.com, or the reverse. The owner browses the hostname
   that works, so the site looks fine, and only the OAuth return — the
   one request that uses the configured hostname rather than whatever
   is in the address bar — ever hits the broken one.

   Previously the only way to find that out was to click Connect and
   read a browser error that names no setting and no cause. So:

     - probe() actually opens a TLS connection and says what happened
     - the apex/www counterpart is probed too, because when one fails
       and the other works, that IS the answer and we can print it
     - the result is cached, because this must be cheap enough to run
       before every authorisation without adding a round trip to a
       customer's click

   This checks reachability and TLS only. It deliberately does not
   verify that the far end is this same deployment: behind a proxy or a
   staging alias it legitimately may not be, and refusing to connect
   over that would be worse than the problem.
===================================================================== */

const https = require('https');
const http = require('http');

const TIMEOUT_MS = 6000;
const CACHE_MS = 5 * 60 * 1000;      // long enough to be free, short enough to notice a fix
const cache = new Map();             // url -> { at, result }

/** The other half of an apex/www pair, or null when there isn't one. */
function counterpartOf(urlString) {
  let u;
  try { u = new URL(urlString); } catch { return null; }
  const host = u.hostname;

  if (host.startsWith('www.')) {
    u.hostname = host.slice(4);
  } else if (host.split('.').length === 2) {
    /* Only an apex gets a www counterpart. Adding one to
       api.example.com would invent a hostname that was never meant to
       exist and report its absence as a problem. */
    u.hostname = 'www.' + host;
  } else {
    return null;
  }
  return u.origin;
}

/* Node's TLS and DNS errors are precise but unreadable. Each one here
   maps to the single thing the owner has to go and change. */
function explain(err, host) {
  const code = err.code || '';
  const msg = String(err.message || '');

  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return {
      kind: 'dns',
      summary: `The name ${host} does not resolve.`,
      fix: `Nothing is published at ${host}. Either the DNS record was never added, or it has not propagated yet. `
         + 'Check the DNS records at your domain registrar against what your host tells you to add.',
    };
  }
  if (code === 'ECONNREFUSED') {
    return {
      kind: 'refused',
      summary: `${host} resolves, but refused the connection on port 443.`,
      fix: `Something owns the name ${host} but is not serving HTTPS on it. `
         + 'This is usually a DNS record pointing at the wrong place — a parked page, an old server, or a registrar forwarding service.',
    };
  }
  if (code === 'ERR_TLS_CERT_ALTNAME_INVALID' || /altname|Hostname\/IP does not match/i.test(msg)) {
    return {
      kind: 'tls-wrong-name',
      summary: `${host} serves HTTPS, but its certificate is for a different hostname.`,
      fix: `The certificate presented for ${host} does not cover ${host}. This is the exact cause of `
         + '"ERR_SSL_VERSION_OR_CIPHER_MISMATCH" in a browser. Add this hostname to your host as a custom domain '
         + 'and wait for the certificate to be issued, or set PUBLIC_BACKEND_URL to the hostname that already has one.',
    };
  }
  if (code === 'CERT_HAS_EXPIRED') {
    return {
      kind: 'tls-expired',
      summary: `The certificate for ${host} has expired.`,
      fix: 'Renew or re-issue the certificate with your host.',
    };
  }
  if (code === 'EPROTO' || code === 'ERR_SSL_WRONG_VERSION_NUMBER'
      || /SSL routines|wrong version number|unsupported protocol|handshake/i.test(msg)) {
    return {
      kind: 'tls-handshake',
      summary: `${host} would not complete an HTTPS handshake.`,
      fix: `This is what a browser reports as "ERR_SSL_VERSION_OR_CIPHER_MISMATCH". `
         + `Almost always it means no certificate has been issued for ${host} yet. `
         + 'If your host lists this domain as pending, the DNS record it asked for is missing or wrong. '
         + 'Until it is issued, every Meta authorisation will fail at the return step, because Meta sends the browser to this exact address.',
    };
  }
  if (code === 'ETIMEDOUT' || code === 'ABORT_ERR' || /timeout|aborted/i.test(msg)) {
    return {
      kind: 'timeout',
      summary: `${host} did not answer within ${TIMEOUT_MS / 1000} seconds.`,
      fix: 'The server may be asleep. On a free hosting tier the first request after idling can take up to a minute — '
         + 'open the address in a browser, wait for it to load, then run this check again.',
    };
  }
  if (code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' || code === 'SELF_SIGNED_CERT_IN_CHAIN'
      || code === 'DEPTH_ZERO_SELF_SIGNED_CERT') {
    return {
      kind: 'tls-untrusted',
      summary: `${host} serves a certificate browsers will not trust.`,
      fix: 'It is self-signed or missing an intermediate certificate. Re-issue it through your host rather than uploading your own.',
    };
  }
  return {
    kind: 'error',
    summary: `Could not reach ${host}: ${msg}`,
    fix: 'Open the address in a browser. Whatever the browser says is what Meta will hit.',
  };
}

/** One request. Resolves; never rejects. */
function once(urlString) {
  return new Promise((resolve) => {
    let u;
    try { u = new URL(urlString); } catch {
      return resolve({ ok: false, kind: 'malformed', summary: `"${urlString}" is not a valid address.`,
        fix: 'It must look like https://yourdomain.com — scheme included, no trailing path.' });
    }

    const lib = u.protocol === 'http:' ? http : https;
    const started = Date.now();
    let settled = false;
    const done = (r) => { if (!settled) { settled = true; resolve(r); } };

    const req = lib.request({
      protocol: u.protocol,
      hostname: u.hostname,
      port: u.port || (u.protocol === 'http:' ? 80 : 443),
      path: '/health',
      method: 'GET',
      /* servername matters: without it a shared edge may hand back a
         default certificate and the mismatch we are hunting for would
         never show up. */
      servername: u.hostname,
      headers: { 'User-Agent': 'HireAlien-SetupCheck/1', Accept: '*/*' },
      timeout: TIMEOUT_MS,
    }, (res) => {
      res.resume();
      /* Any HTTP answer at all means TLS succeeded, which is the thing
         Meta needs. A 404 from a host that is serving the website but
         not the API is still a working certificate. */
      done({
        ok: true,
        kind: 'reachable',
        status: res.statusCode,
        ms: Date.now() - started,
        certificate: u.protocol === 'https:' ? 'valid' : 'none (http)',
        summary: `${u.hostname} answered with HTTP ${res.statusCode} over ${u.protocol.replace(':', '')}.`,
      });
    });

    req.on('timeout', () => { req.destroy(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' })); });
    req.on('error', (err) => done({ ok: false, ...explain(err, u.hostname), code: err.code || null }));
    req.end();
  });
}

/**
 * Probes an address and, when it fails, its apex/www counterpart.
 *
 * @param {string} urlString      e.g. https://hirealien.com
 * @param {{fresh?:boolean}} opts fresh skips the cache
 */
async function probe(urlString, { fresh = false } = {}) {
  if (!urlString) {
    return { ok: false, kind: 'unset', summary: 'PUBLIC_BACKEND_URL is not set.',
      fix: 'Set PUBLIC_BACKEND_URL to the address your customers type, e.g. https://yourdomain.com, then redeploy.' };
  }

  const key = String(urlString).replace(/\/$/, '');
  const hit = cache.get(key);
  if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.result;

  const result = await once(key);
  result.url = key;

  /* THE DIAGNOSIS THAT ACTUALLY SOLVES IT.

     When the configured hostname fails TLS and its counterpart works,
     the certificate simply covers the other name. Saying so, with the
     exact value to paste, turns a browser error nobody can act on into
     one setting to change. */
  if (!result.ok && /^tls|refused|dns/.test(result.kind)) {
    const other = counterpartOf(key);
    if (other) {
      const alt = await once(other);
      if (alt.ok) {
        result.workingAlternative = other;
        result.fix = `${other} works but ${key} does not — the certificate covers only that hostname. `
          + `Set PUBLIC_BACKEND_URL to ${other} and redeploy, then change the Meta redirect URIs to `
          + `${other}/api/oauth/meta/whatsapp/callback (and the instagram and messenger ones) to match. `
          + `Alternatively add ${new URL(key).hostname} to your host as a custom domain and wait for its certificate.`;
        result.summary = `${new URL(key).hostname} has no usable certificate, but ${new URL(other).hostname} does.`;
      }
    }
  }

  cache.set(key, { at: Date.now(), result });
  return result;
}

/** Forgets what we know, so a fix can be confirmed straight away. */
function clearCache() { cache.clear(); }

module.exports = { probe, clearCache, counterpartOf, TIMEOUT_MS };
