/* =====================================================================
   FIRST-RUN CHECK
   Dependencies are not shipped in the zip: they are ~30 MB of
   platform-specific binaries, and a copy built on Linux will not run on
   Windows. They must be installed on the machine that runs the server.

   Without this check the very first thing a new user sees is a Node
   stack trace about a missing module, which tells them nothing about
   what to do. This turns that into one sentence and one command.
===================================================================== */
try {
  require.resolve('express');
} catch {
  const path = require('path');
  console.error(`
  ------------------------------------------------------------------
   The dependencies are not installed yet.

   This is normal on a fresh copy. Run this once, in this folder:

       npm install

   Then start the server again:

       node server.js

   You are in: ${__dirname}
  ------------------------------------------------------------------
`);
  process.exit(1);
}

/* =====================================================================
   server.js — the real backend API
===================================================================== */

require('dotenv').config();

/* Before anything else: is the code actually all here?

   A deploy failed with "Cannot find module './roles'" and a caret
   pointing at someone else's line. True, and useless. The cause was a
   partial upload, not a bug — and nothing in that message could have
   told anyone. This says which files are missing and what to do. */
if (!require('./preflight').runOrExit(require('path').join(__dirname, '..'))) {
  process.exit(1);
}
const express = require('express');
const fs = require('fs');
const path = require('path');
const db = require('./db');
/* Calls that are in progress right now. Checked before the database on
   the audio upgrade, so answering the carrier fast cannot race the
   socket. See voice/live-calls.js. */
const liveCalls = require('./voice/live-calls');
/* The open link to each business's own computer. Required at module
   level because the call handler and the WebSocket setup both use it,
   and a require inside one of them left the other throwing. */
const agentLink = require('./agent-link');
const mailer = require('./mailer');
const signing = require('./license-signing');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');

const PLACEHOLDER_SECRET = 'change-this-to-a-long-random-string';

if (!process.env.JWT_SECRET) {
  console.error('\n[backend] Missing JWT_SECRET.\nCopy .env.example to .env first: cp .env.example .env\n');
  process.exit(1);
}
if (process.env.JWT_SECRET === PLACEHOLDER_SECRET) {
  console.error(
    '\n[backend] JWT_SECRET is still the placeholder value from .env.example.\n' +
    'This would let anyone forge login sessions. Set it to a long random string\n' +
    '(e.g. `openssl rand -hex 32`) before running this for real.\n'
  );
  process.exit(1);
}
if (process.env.JWT_SECRET.length < 16) {
  console.error('\n[backend] JWT_SECRET is too short to be secure. Use at least 16 random characters.\n');
  process.exit(1);
}

const app = express();
app.set('trust proxy', 1);
/* Helmet's default Content Security Policy blocks inline <script> and
   <style>. That is a sensible default for an API, but this server now
   also serves the website — whose pages legitimately use inline
   scripts. With the default policy every inline script was refused,
   which silently broke the signup form: the handler never attached, so
   the browser fell back to a plain GET submit and put the user's
   PASSWORD in the address bar.

   So: keep every other Helmet protection (clickjacking, MIME sniffing,
   referrer policy and the rest) and configure only the CSP to permit
   the inline scripts and styles the site actually uses. Connections
   are still restricted to this origin, and object/embed remain fully
   blocked. */
/* =====================================================================
   IS THIS DEPLOYMENT SERVING OVER HTTPS?
   ---------------------------------------------------------------------
   Decided once, here, because two things depend on it and they must not
   disagree: the Content-Security-Policy below, and the redirect further
   down. Meta's data security requirements call for encrypting all User
   Data in transit and for redirecting or blocking unencrypted
   connections.

   On by default when this looks like a real deployment — production AND
   a public address that is already https. Not on a developer's machine,
   where there is no certificate to redirect to. FORCE_HTTPS overrides
   in either direction; 'false' is the escape hatch while a certificate
   is still being issued.
===================================================================== */
const publicIsHttps = /^https:/i.test(
  process.env.PUBLIC_SITE_URL || process.env.PUBLIC_BACKEND_URL || '');
const httpsByDefault = process.env.NODE_ENV === 'production' && publicIsHttps;
const forceHttps = process.env.FORCE_HTTPS === 'true'
  || (process.env.FORCE_HTTPS !== 'false' && httpsByDefault);
const upgradeInsecure = forceHttps;

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      /* =====================================================================
         PADDLE'S OWN ADDRESSES

         Paddle Billing takes the payment inside an overlay drawn by
         Paddle.js, which is served from its CDN and opens an iframe on
         its own host. With scripts limited to 'self' the browser
         blocked all of it and put nothing on screen to say so — the
         customer pressed Pay and the page just sat there, the same
         shape as the script-src-attr fault that once stopped the
         wizard's Create button.

         Paddle publishes no list of addresses for a policy, so these
         are the hosts Paddle.js is known to use, named exactly rather
         than wildcarded where that is possible. The sandbox hosts are
         allowed too, because a deployment testing in sandbox needs
         them and the policy is one fixed piece of text.
      ===================================================================== */
      scriptSrc: ["'self'", "'unsafe-inline'", 'https://cdn.paddle.com'],
      /* The payment form itself. frame-src falls back to default-src,
         which is 'self', so without this the overlay opens empty. */
      frameSrc: ["'self'", 'https://buy.paddle.com', 'https://sandbox-buy.paddle.com'],
      // script-src-attr is a SEPARATE directive that Helmet defaults to
      // 'none'. It governs inline event handlers such as onclick="...",
      // which the site uses in several places. Leaving it at the default
      // silently stopped the wizard's Create button from doing anything.
      scriptSrcAttr: ["'unsafe-inline'"],
      /* Paddle.js injects its overlay's stylesheet from its CDN. Without
         it the form opens at the default iframe size and looks broken
         rather than blocked. */
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com',
        'https://cdn.paddle.com', 'https://sandbox-cdn.paddle.com'],
      fontSrc: ["'self'", 'data:', 'https://fonts.gstatic.com'],
      imgSrc: ["'self'", 'data:', 'https:'],
      /* Paddle.js talks to its own API and checkout service from the
         page. Named by suffix because Paddle uses several hosts here
         (api, checkout-service, and their sandbox twins) and a missing
         one fails silently mid-payment. */
      connectSrc: ["'self'", 'https://*.paddle.com'],
      objectSrc: ["'none'"],
      frameAncestors: ["'self'"],
      /* Helmet turns on upgrade-insecure-requests by default, which
         rewrites every subresource to https. On a real HTTPS site that
         is exactly right. But before your SSL certificate is issued —
         the window between pointing your domain here and AutoSSL
         finishing — it makes the site load with NO stylesheet and NO
         JavaScript, which looks like a catastrophic failure rather
         than "wait ten minutes for the certificate".

         So it is applied only once HTTPS is actually in use. Set
         FORCE_HTTPS=true to switch it on regardless. */
      /* Matches the redirect decision below rather than reading the raw
         variable, so the policy and the redirect cannot disagree. */
      ...(upgradeInsecure ? {} : { upgradeInsecureRequests: null }),
    },
  },
  crossOriginEmbedderPolicy: false,
}));

/* Once a certificate is in place, send visitors to it. Kept separate
   from the CSP above so the redirect and the upgrade can be reasoned
   about independently. */
/* =====================================================================
   UNENCRYPTED CONNECTIONS ARE REDIRECTED, AND THAT IS NOW THE DEFAULT
   ---------------------------------------------------------------------
   Meta's data security requirements are explicit: encrypt all User Data
   in transit, and "require encrypted connections, redirect or block
   unencrypted ones".

   This used to be off unless FORCE_HTTPS=true was set by hand, and the
   manual told the owner to add it later — so the default state of a
   live deployment carrying customers' Meta tokens was to answer plain
   http. Anyone on the same network could read a session token in
   transit.

   It is now on by default whenever this looks like a real deployment:
   NODE_ENV=production AND the configured public address is https. Both
   conditions matter — a local machine must not redirect (there is no
   certificate to redirect to), and neither must a deployment whose
   owner has deliberately configured an http address.

   FORCE_HTTPS still wins either way: 'true' switches it on regardless,
   'false' switches it off, which is the escape hatch if a certificate
   is mid-issue and the redirect would otherwise send visitors to a
   certificate warning.
===================================================================== */
if (forceHttps) {
  app.use((req, res, next) => {
    /* The health check must answer on either scheme, or a platform that
       probes over http marks the service unhealthy and restarts it in a
       loop. */
    if (req.path === '/health') return next();
    if (req.secure || req.get('x-forwarded-proto') === 'https') return next();

    /* A REQUEST THAT ARRIVED ON LOOPBACK IS NOT A PUBLIC VISITOR.

       Redirecting it would send the caller to https://127.0.0.1, where
       there is no certificate and nothing listening — so the redirect
       cannot protect anything and does break things. Real traffic
       reaches this process through the platform's proxy, which sets
       x-forwarded-proto and is handled above.

       This also matters for the test suite, which drives the real
       server over loopback: without this, every test would follow a
       redirect to an address that does not exist. The first run after
       turning the redirect on produced thirty-two failures for exactly
       that reason. */
    const host = String(req.get('host') || '').toLowerCase();
    if (/^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:\d+)?$/.test(host)) return next();

    res.redirect(308, `https://${req.get('host')}${req.originalUrl}`);
  });
}

/* =====================================================================
   THE WIDGET'S TWO ENDPOINTS, CLEARED FOR CORS BEFORE ANYTHING ELSE
   ---------------------------------------------------------------------
   THE OWNER'S REPORT: "the chat says 'Could not reach us now, please
   check your connection' — and the widget's script itself loads fine."

   Both halves of that sentence were true, and together they are the
   diagnosis. This is the fault, and it was invisible in every test
   because it only exists when the platform is configured for
   production.

   A `<script src>` tag is not a cross-origin AJAX request. The browser
   fetches it with no preflight and no origin check, so the widget
   file downloaded perfectly onto any customer's website — which is
   exactly why the owner concluded the snippet was fine.

   The widget then POSTs for a session with Content-Type:
   application/json. That is NOT a simple request, so the browser first
   sends an OPTIONS preflight and refuses to make the real call unless
   the answer names the page's own origin.

   The preflight was answered by the general CORS middleware that used
   to stand here — `cors({ origin: ALLOWED_ORIGIN })`. That is the
   dashboard's policy and it is correct for the dashboard: ALLOWED_ORIGIN
   is https://www.hirealien.com, and nothing else may call the API with a
   customer's session cookie. The `cors` package answers a preflight
   ITSELF and ends the request there, so it replied to a shop's website
   with:

       Access-Control-Allow-Origin: https://www.hirealien.com

   The browser compared that with the shop's own origin, refused the
   request, and `fetch` rejected with "Failed to fetch" — which the
   widget could only report as "Could not reach us". Measured in a real
   Chromium against a real server with ALLOWED_ORIGIN set:

       Access to fetch at '.../api/channels/website/session/...' from
       origin 'http://shop.example.com:4222' has been blocked by CORS
       policy: ... has a value 'https://www.hirealien.com' that is not
       equal to the supplied origin.

   So the widget worked on localhost, worked in every test, and could
   never work on a single customer's website. There WAS a correct policy
   for these two paths further down this file — it was simply mounted
   after this one, and a preflight never reached it.

   It is now mounted FIRST, for those two paths only.

   WHY OPENING THESE TWO IS SAFE, AND WHY IT IS NOT A HOLE:
     - Neither reads a cookie or a session; `credentials` is never
       allowed, so a browser will not attach one.
     - Both check the Origin against the domains the business connected
       before doing anything, and the browser sets Origin itself — page
       script cannot forge it.
     - The message endpoint additionally requires a session this server
       signed and issued for that agent.
   CORS is what lets a customer's own website talk to us at all; the
   domain list is what decides who may. Those are different jobs, and
   conflating them is what broke this.
===================================================================== */
const WIDGET_PUBLIC_PATHS = ['/api/channels/website/session', '/api/channels/website/message'];
app.use(WIDGET_PUBLIC_PATHS, (req, res, next) => {
  const origin = req.get('origin');
  /* Echo the asking origin rather than '*': a wildcard would be fine
     here today (no credentials are used) but would silently become a
     real hole the day anybody adds them. `Vary` keeps a proxy or CDN
     from serving one shop's header to another shop. */
  res.set('Access-Control-Allow-Origin', origin || '*');
  res.set('Access-Control-Allow-Headers', 'Content-Type');
  res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.set('Access-Control-Max-Age', '600');
  res.set('Vary', 'Origin');
  /* Answered here and not passed on. The preflight carries no body and
     no session; everything that decides whether this chat may answer
     happens on the POST that follows. */
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

const allowedOrigin = process.env.ALLOWED_ORIGIN;
if (!allowedOrigin) {
  console.warn('[backend] ALLOWED_ORIGIN is not set — accepting requests from any origin. Set this in .env before deploying publicly.');
}
/* ONE ORIGIN POLICY PER PATH, NEVER TWO.
   -------------------------------------------------------------------
   Mounting the widget's policy above was not enough on its own, and the
   browser said so very precisely. The preflight then passed, and the
   POST that followed it failed with the SAME complaint — because this
   middleware also runs on that POST and calls setHeader(), which
   REPLACES the header the widget policy had just set. One request, two
   policies, and the second one wins.

   So the dashboard policy is skipped outright for those two paths. They
   are handled completely above, and nothing downstream rewrites them.
   Every other path on this server is unaffected and still answers only
   ALLOWED_ORIGIN. */
const dashboardCors = cors(allowedOrigin ? { origin: allowedOrigin } : {});
app.use((req, res, next) => {
  if (WIDGET_PUBLIC_PATHS.some(p => req.path === p || req.path.startsWith(p + '/'))) return next();
  return dashboardCors(req, res, next);
});

// The Stripe webhook needs the raw, unparsed request body to verify
// its signature. Mounting a path-scoped raw parser here, before the
// general express.json() below, means only this one path gets
// bytes-exact content — once a body's been parsed by one parser,
// Express's body-parsing middleware skips re-parsing it further down
// the chain, so the router mounted normally later still works
// correctly for this route and every other billing route alike.
app.use('/api/billing/webhook', express.raw({ type: 'application/json' }));
/* Lemon Squeezy signs the RAW bytes too — if express.json() parsed and
   re-serialised the body first, the signature would never match. */
app.use('/api/billing/lemonsqueezy/webhook', express.raw({ type: 'application/json' }));
/* Paddle signs the RAW bytes with the timestamp prefixed. If
   express.json() parsed and re-serialised this first, every signature
   would fail — the most common Paddle integration bug there is. */
app.use('/api/billing/paddle/webhook', express.raw({ type: 'application/json' }));
/* Safepay signs the RAW body with HMAC-SHA512. Parsing and
   re-serialising it first would break every signature. */
app.use('/api/billing/safepay/webhook', express.raw({ type: 'application/json' }));

/* Every channel webhook needs the RAW bytes: Meta, Telegram, Shopify
   and WooCommerce all sign the body, and re-serialising the JSON
   would break every signature. One line covers all channels — adding
   a channel needs no change here. */
app.use('/api/channels/:channelId/webhook/:agentId', express.raw({ type: '*/*' }));

/* FIWANO SIGNS THE RAW BODY, so the raw bytes must survive.
   Their scheme is HMAC-SHA256 over the request body exactly as sent.
   Once express.json() has parsed and re-serialised it the spacing and
   key order differ, the digest never matches, and every genuine
   webhook is rejected — which looks identical to a wrong secret.
   Registered before the global parser so this one path wins. */
app.use('/api/channels/fiwano/webhook', express.raw({ type: '*/*', limit: '2mb' }));

/* A menu photo is several MB as a data URL. The global limit stays at
   200kb — a small limit is protection against someone posting huge
   bodies to exhaust memory — and only the one route that reads photos
   gets more. Registered BEFORE the global parser so it wins there. */
app.use('/api/managed-ai/vision', express.json({ limit: '12mb' }));

/* A DATABASE RESTORE IS THE WHOLE DATABASE, AND THAT IS NOT 200KB.

   The restore route exists because a free hosting plan rebuilds the
   filesystem on every deploy and takes the database with it, so the
   owner has to be able to put yesterday's copy back. A real backup is
   megabytes — the measured example was 7MB — and under the global
   200kb limit every genuine restore would have been refused as too
   large, which was only invisible because the test database is tiny.

   Mounted before the global parser so this limit wins, with its own
   error handler: left to the default one, a corrupt or half-downloaded
   backup answered "Something went wrong on our end. Please try again."
   — blaming the server, suggesting the one thing that will not help,
   and saying nothing about whether the data was touched. */
app.use('/api/admin/restore', express.json({ limit: '64mb' }));
app.use('/api/admin/restore', (err, req, res, next) => {
  if (!err) return next();
  const tooBig = err.type === 'entity.too.large' || /too large/i.test(err.message || '');
  res.status(tooBig ? 413 : 400).json({
    error: tooBig
      ? 'That backup is larger than this server will accept in one request (64MB). '
        + 'Nothing has been changed.'
      : 'That file could not be read as a backup. It is usually a download that did not finish, '
        + 'or the wrong file. Nothing has been changed — download a fresh backup and try that.',
    detail: err.message,
  });
});
/* KEEP THE RAW BYTES OF CARRIER WEBHOOKS.

   Telnyx signs the raw body with Ed25519. Once express.json() has parsed
   and re-serialised it, the bytes differ — key order and spacing change —
   and every signature check fails even though the webhook was genuine.

   So the raw buffer is kept on the request as it is parsed. Twilio does
   not need this (it signs the URL and the sorted form fields), but
   keeping it costs nothing and means a carrier swap does not silently
   break verification again. */
const keepRaw = (req, _res, buf) => { if (buf && buf.length) req.rawBody = Buffer.from(buf); };

app.use(express.json({ limit: '200kb', verify: keepRaw }));
app.use(express.urlencoded({ extended: false, limit: '200kb', verify: keepRaw })); // carriers post form-encoded webhook bodies

/* =====================================================================
   A MALFORMED BODY IS THE CALLER'S FAULT, NOT OURS
   ---------------------------------------------------------------------
   Left to the general handler, a request with broken JSON answered:

       500  {"error":"Something went wrong on our end. Please try again."}

   Three things wrong with that. It tells the caller to try again, when
   the same body will fail identically every time. It blames this server
   for a request it could not parse. And it logs a SERVER error for
   ordinary client noise, so anything watching for 5xx — a monitor, an
   alert — is drowned in events that mean nothing is wrong here.

   A body that is too large is answered separately, because "shorten it"
   and "fix your JSON" are different instructions.

   Placed immediately after the parsers so it sees their errors and
   nothing else. Found by a smoke test of the real surface rather than
   by a unit test, because every unit test sends well-formed JSON.
===================================================================== */
app.use((err, req, res, next) => {
  if (!err || !err.type) return next(err);

  if (err.type === 'entity.too.large') {
    return res.status(413).json({
      error: 'That request is too large for this endpoint.',
      code: 'body_too_large',
    });
  }
  if (err.type === 'entity.parse.failed' || err.type === 'charset.unsupported'
    || err.type === 'encoding.unsupported') {
    return res.status(400).json({
      error: 'That request body could not be read. It is not valid JSON.',
      code: 'malformed_body',
    });
  }
  return next(err);
});

app.use(rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === 'test' ? 100000 : 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please slow down and try again shortly.' },
}));

/* Login and signup are limited far more tightly than everything else,
   because they are what a password-guessing attack hammers.

   The automated test suite creates many accounts in a few seconds and
   would trip this legitimately — so the limit is lifted ONLY when
   NODE_ENV is exactly 'test'. This can never weaken a real deployment:
   production never sets that value, and if it somehow did, the server
   would already be running in test mode in every other respect. */
const IS_TEST = process.env.NODE_ENV === 'test';
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: IS_TEST ? 100000 : 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts. Please wait a few minutes and try again.' },
});
if (IS_TEST) console.warn('[backend] NODE_ENV=test — auth rate limiting relaxed for the test suite.');
app.use('/api/auth/login', authLimiter);
app.use('/api/auth/signup', authLimiter);

app.use('/api/auth', require('./routes/auth'));
app.use('/api/agents', require('./routes/agents'));
app.use('/api/plans', require('./routes/plans'));
/* The dashboard's notification bell and its activity graph. */
app.use('/api/dashboard', require('./routes/dashboard'));
app.use('/api/billing', require('./routes/billing'));
/* =====================================================================
   THE WIDGET FILE MUST BE LOADABLE FROM ANY SITE
   ---------------------------------------------------------------------
   Helmet sets Cross-Origin-Resource-Policy: same-origin on everything,
   which is the right default and completely fatal here: the browser
   refuses to load a same-origin resource onto another origin, so the
   widget script never executed on a single customer's website. The page
   showed no widget, no error the owner could see, and nothing in our
   logs — the request succeeded and the browser discarded it.

   Only the widget file is opened up, and only to be READ. It contains
   no secrets: the agent id is public, and every request it makes is
   checked against the connected domain and a signed session on the
   server side. Loosening this one file is what makes an embeddable
   widget possible at all.
===================================================================== */
app.get(['/hirealien.js', '/widget.js'], (req, res, next) => {
  res.set('Cross-Origin-Resource-Policy', 'cross-origin');
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Cache-Control', 'public, max-age=300');   // short: fixes reach sites quickly
  next();
});

/* The CORS policy for the widget's two endpoints USED TO BE HERE, and
   being here is what broke it: the general cors() above had already
   answered and ended the preflight, so this never ran for the request
   that needed it. It now sits above that middleware, which is the only
   place it can work. Deliberately not duplicated here — two copies of
   an origin policy is how this went wrong once already. */

/* Mounted BEFORE the general channels router so its own paths are not
   swallowed by /:channelId routes there. */
app.use('/api/channels/fiwano', require('./routes/fiwano'));
app.use('/api/channels', require('./routes/channels'));
/* The generic connection API from the specification. Mounted on
   /api/agents so the paths read exactly as specified:
   POST /api/agents/:agentId/connections */
app.use('/api/agents', require('./routes/connections'));
/* OAuth callbacks. Public by necessity — the provider redirects a
   browser here with no session. Safety rests entirely on the signed
   state parameter. */
app.use('/api/oauth', require('./routes/oauth'));
/* The two callbacks Meta requires before it will review the app: it
   tells us when a customer revokes access, and when someone asks for
   their data to be deleted. Without these, App Review is refused — and
   App Review is the only way real customers can message a business.
   See routes/meta-compliance.js. */
app.use('/api/meta', require('./routes/meta-compliance'));

/* The owner's control panel. Behind a single strict key — see
   routes/admin.js for why the comparison is constant-time. */
app.use('/api/admin', require('./routes/admin'));

/* Hire Alien AI — the metered proxy. Off unless MANAGED_AI_ENABLED=true,
   so no existing BYO customer is affected by its presence. */
app.use('/api/managed-ai', require('./routes/managed-ai'));

/* Phone: the owner's connection wizard, and the provider webhooks that
   deliver real calls. */
app.use('/api/phone', require('./routes/phone'));

/* Watches for connections whose authorisation has been revoked. Without
   this a business finds out only when a customer complains. */
const { HealthMonitor } = require('./channels/health-monitor');
const healthMonitor = new HealthMonitor({
  db: require('./db'),
  log: (m, level) => console[level === 'warn' ? 'warn' : 'log']('[health] ' + m),
});
healthMonitor.start();
app.use('/api/runtime', require('./routes/runtime'));
app.use('/api/voice', require('./routes/voice'));
app.use('/api/whatsapp', require('./routes/whatsapp'));
app.use('/api/support', require('./routes/support'));

app.get('/api/health', (req, res) => res.json({ status: 'ok' }));

/* Reports which installers have actually been built and placed for
   download. The download buttons used to link straight at fixed
   filenames, so before any installer was built they led to a 404 — a
   customer clicking "Download for Windows" got a browser error page
   with no explanation. Now the page asks first and says something
   useful when a build is missing. */
app.get('/api/downloads/status', (req, res) => {
  const dir = path.join(__dirname, '..', 'website', 'downloads');
  const check = (file) => {
    const full = path.join(dir, file);
    try {
      const st = fs.statSync(full);
      // A stub or accidentally-empty file is worse than none: it would
      // download and then fail to run. Treat anything implausibly small
      // as not built.
      if (!st.isFile() || st.size < 1024 * 1024) return null;
      return { file, sizeMb: Math.round(st.size / 1024 / 1024), builtAt: st.mtime.toISOString() };
    } catch { return null; }
  };
  /* A portable zip is offered as well as an installer, because it can
     be built on any machine — an .exe installer needs Windows (or wine)
     to produce. The zip contains the real HireAlien.exe: the customer
     unzips and double-clicks it. No commands, no install step. */
  /* AN EXTERNALLY HOSTED INSTALLER.

     The app is about 103 MB. GitHub REFUSES any file over 100 MB, so
     the installer physically cannot live in the repository — and even
     under the limit, a binary in git makes every clone and every deploy
     drag it along.

     So it is hosted as a GitHub Release asset (free, up to 2 GB, and
     not part of the repo) and its address goes in APP_DOWNLOAD_URL.
     When that is set it wins, because a real download beats a local
     file that was never committed. */
  const externalUrl = (process.env.APP_DOWNLOAD_URL || '').trim();
  if (externalUrl) {
    return res.json({
      windows: {
        file: externalUrl,
        external: true,
        sizeMb: Number(process.env.APP_DOWNLOAD_SIZE_MB) || null,
        builtAt: process.env.APP_DOWNLOAD_BUILT_AT || null,
      },
      windowsPortable: null, mac: null, linux: null,
    });
  }

  res.json({
    windows: check('HireAlien-Setup.exe'),
    windowsPortable: check('HireAlien-Windows.zip'),
    mac: check('HireAlien.dmg'),
    linux: check('HireAlien.AppImage'),
  });
});

/* The Web SDK runs on OTHER people's websites, so it must be fetchable
   cross-origin. Only this one file is opened up — the rest of the site
   keeps its normal origin policy. */
app.get('/hirealien.js', (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.type('application/javascript');
  res.sendFile(path.join(__dirname, '..', 'website', 'hirealien.js'));
});

/* A THIRD origin policy for the message endpoint used to sit here.
   It was dead code: this line is BELOW the router that serves that
   path, so the request was answered long before reaching it. Anyone
   reading the file would reasonably have believed the endpoint was open
   cross-origin — it looks exactly as though it is — which is part of
   why the real cause took a browser to find. The one policy that works
   is mounted near the top of this file. */

/* ---------- Serve the website itself ----------
   Opening the pages with file:// works in some browsers and quietly
   fails in others — local storage gets blocked, navigation between
   pages is restricted, and calls to this API hit CORS rules that don't
   apply to real websites. Serving the site from this same server means
   the whole thing runs on a normal http:// address, exactly as it will
   in production. Just open http://localhost:4000 and everything works.

   Mounted AFTER the /api routes so it can never shadow them. */
/* =====================================================================
   HOW TO REPORT A SECURITY PROBLEM — security.txt (RFC 9116)
   ---------------------------------------------------------------------
   Meta's data security requirements for developers say to "accept
   vulnerability reports through your own Vulnerability Disclosure
   Program". Meta's Data Protection Assessment asks higher-sensitivity
   apps how people can report vulnerabilities in their app.

   Without a published route, a researcher who finds a hole in a product
   holding other businesses' Meta tokens has nowhere to send it, and the
   realistic alternatives are selling it or posting it.

   RFC 9116 is the standard answer and it is a flat file. Contact and
   Expires are its only required fields; Expires exists so a stale file
   is visibly stale, and the RFC says it should be less than a year out.
   It is generated rather than committed so the date cannot rot, and so
   the address follows SUPPORT_EMAIL rather than being wrong in two
   places.
===================================================================== */
function securityTxt() {
  /* The official address, so a deployment that sets neither variable
     still publishes somewhere real rather than a guess. */
  const contact = process.env.SECURITY_CONTACT_EMAIL
    || process.env.SUPPORT_EMAIL
    || 'support@hirealien.com';
  const site = (process.env.PUBLIC_SITE_URL || process.env.PUBLIC_BACKEND_URL || '')
    .replace(/\/+$/, '');

  /* Six months out: comfortably inside the RFC's one-year ceiling, and
     a reminder to review it twice a year. */
  const expires = new Date(Date.now() + 182 * 86400000).toISOString().replace(/\.\d{3}Z$/, 'Z');

  return [
    '# Hire Alien — how to report a security problem.',
    '#',
    '# We hold other businesses\' Meta access tokens and their customers\'',
    '# conversations. If you have found a way to reach either, please tell',
    '# us before telling anyone else, and we will work with you.',
    '',
    `Contact: mailto:${contact}`,
    `Expires: ${expires}`,
    'Preferred-Languages: en',
    ...(site ? [`Canonical: ${site}/.well-known/security.txt`] : []),
    ...(site ? [`Policy: ${site}/security.html`] : []),
    '',
  ].join('\n');
}

/* Both the RFC's required location and the legacy one, because an older
   scanner looks in the root. */
for (const p of ['/.well-known/security.txt', '/security.txt']) {
  app.get(p, (req, res) => {
    res.type('text/plain; charset=utf-8');
    /* Worth caching: it is a static courtesy, not account data. */
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(securityTxt());
  });
}

const WEBSITE_DIR = path.join(__dirname, '..', 'website');
if (fs.existsSync(WEBSITE_DIR)) {
  app.use(express.static(WEBSITE_DIR, { extensions: ['html'] }));
}

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));

app.use((err, req, res, next) => {
  console.error('[backend] Unhandled error:', err);
  res.status(500).json({ error: 'Something went wrong on our end. Please try again.' });
});

/* A real health endpoint. Deliberately reports UNHEALTHY if the last
   database write failed — a server that answers "ok" while silently
   losing data is worse than one that admits it's broken, because your
   load balancer keeps sending it traffic. */
app.get('/health', (req, res) => {
  const writeError = db.getLastWriteError();
  const healthy = !writeError;
  res.status(healthy ? 200 : 503).json({
    status: healthy ? 'ok' : 'degraded',
    uptimeSeconds: Math.round(process.uptime()),
    database: writeError ? { writable: false, lastError: writeError } : { writable: true },
    email: mailer.isConfigured() ? 'configured' : 'not configured',
    billing: process.env.SAFEPAY_API_KEY ? 'safepay'
      : process.env.PADDLE_CLIENT_TOKEN ? 'paddle'
      : process.env.STRIPE_SECRET_KEY ? 'stripe'
      : 'not configured',
    timestamp: new Date().toISOString(),
  });
});

const PORT = process.env.PORT || 4000;
/* =====================================================================
   THE MEDIA STREAM
   Twilio opens a WebSocket to carry live call audio. It attaches to the
   HTTP server, not to express, because express does not speak
   WebSocket — this is why the upgrade is handled here rather than as a
   route.

   Render supports persistent WebSocket connections. Shared hosting does
   not, which is one of the reasons the platform moved.
===================================================================== */
function attachMediaStream(httpServer) {
  let WebSocketServer;
  try { ({ WebSocketServer } = require('ws')); }
  catch { console.warn('[voice] ws is not installed — live phone calls are unavailable.'); return; }

  const wss = new WebSocketServer({ noServer: true });

  /* THE LINK TO A BUSINESS'S OWN COMPUTER.

     Separate server, same HTTP port: the desktop app dials out to us
     and holds the line open, so an inbound WhatsApp message can be
     handed to an agent sitting behind a home router. See
     agent-link.js for why this direction is the only one that works. */
  const agentWss = new WebSocketServer({ noServer: true });
  agentLink.startSweeper();

  httpServer.on('upgrade', (req, socket, head) => {
    const agentMatch = String(req.url || '').match(/^\/api\/runtime\/([\w-]+)\/link(?:\?|$)/);
    if (agentMatch) {
      const agentId = agentMatch[1];

      /* The same runtime key the heartbeat already uses. It exists only
         on the machine that imported the config file, so possession of
         it is what proves this is that computer.

         Taken from a header where possible. A query string is accepted
         because some WebSocket clients cannot set headers on the
         handshake — it is no weaker (both are inside TLS) but it does
         end up in access logs, so the header is preferred. */
      let key = req.headers['x-runtime-key'];
      let machineId = req.headers['x-machine-id'] || null;
      if (!key) {
        try {
          const q = new URL(req.url, 'http://localhost').searchParams;
          key = q.get('key');
          machineId = machineId || q.get('machine');
        } catch { /* handled by the refusal below */ }
      }

      const agent = db.getAgentByIdPublic(agentId);
      if (!agent || !key || String(agent.runtimeKey) !== String(key)) {
        /* 401 before the upgrade, so the app is told plainly rather
           than reconnecting forever against a key that will never
           work. */
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      /* A suspended or unpaid agent must not be able to answer
         customers, and the link is the one place that is cheap to
         enforce for every channel at once. */
      const licence = db.getAgentLicense(agentId);
      if (licence && licence.licensed === false) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      agentWss.handleUpgrade(req, socket, head, (ws) => {
        agentLink.register(agentId, ws, { machineId: machineId ? String(machineId).slice(0, 128) : null });
        console.log(`[link] ${agentId} is connected and can receive messages.`);
        try { ws.send(JSON.stringify({ type: 'hello', ok: true })); } catch { /* closed already */ }
      });
      return;
    }

    const m = String(req.url || '').match(/^\/api\/phone\/media\/([\w-]+)/);
    if (!m) { socket.destroy(); return; }
    const callId = m[1];

    /* The call must already exist. The carrier created it moments ago
       via the /incoming webhook, so an upgrade for an unknown call id is
       not the carrier — it is someone guessing.

       MEMORY IS CHECKED FIRST, AND THAT ORDER IS THE WHOLE POINT.
       /incoming now answers the carrier before persisting the call,
       because Telnyx gives us 2000ms and a database write is not free.
       This socket arrives milliseconds after that answer, so the record
       may not be on disk yet. Looking only in the database would reject
       the carrier's own audio connection and leave the caller in
       silence — the fault we were removing. */
    const call = liveCalls.get(callId) || db.getCallRecord(callId);
    if (!call) { socket.destroy(); return; }

    wss.handleUpgrade(req, socket, head, (ws) => handleCallAudio(ws, call));
  });

  console.log('[voice] Live call audio ready at /api/phone/media/:callId');
  console.log('[link] AI employees can connect at /api/runtime/:agentId/link');
}

async function handleCallAudio(ws, call) {
  const { bridgeCall } = require('./voice/realtime-bridge');
  const voiceTools = require('./voice/tools');
  const voiceHearing = require('./voice/hearing');
  const voiceChoice = require('./voice/voice-choice');

  /* =====================================================================
     EVERY WAY A CALL CAN DIE HERE MUST BE WRITTEN DOWN WHERE THE OWNER
     CAN READ IT.
     ---------------------------------------------------------------------
     All of the failures below sound identical on the phone: the call is
     answered, then silence, then it drops. They used to be logged to
     the SERVER console only — which the business owner cannot see and
     would not know to look at. So the owner's report was always the
     same four words, "it picks up and hangs up", for half a dozen
     unrelated causes, and there was no way to tell them apart.

     Each one now lands in the agent's own integration log, which is
     what "Why no answer?" on the website reads. Best effort and never
     awaited into the failure path: if writing the reason itself fails,
     the call still ends cleanly rather than throwing in a socket
     handler.
  ===================================================================== */
  async function dropCall(type, detail) {
    console.warn(`[voice ${call.call_id}] ${detail}`);
    try {
      await db.logIntegrationEvent(call.agent_id, {
        channel: 'phone',
        provider: (process.env.VOICE_PROVIDER || 'telnyx').toLowerCase(),
        type,
        ok: false,
        detail,
        providerEventId: call.call_id,
      });
    } catch { /* the call must still end tidily */ }
    try { ws.close(); } catch {}
  }

  const agent = db.getAgentByIdPublic(call.agent_id);
  const conn = db.getPhoneConnection(call.phone_connection_id);

  /* A CALL THAT DIES HERE MUST SAY WHY.

     This used to be `if (!agent || !conn) { ws.close(); return; }` with
     no log at all — so the carrier connected, the socket closed, the
     caller heard silence, and there was nothing anywhere to explain it.
     That is the single worst shape a fault can have in this product,
     and it is the shape the owner kept reporting.

     The audio socket arrives milliseconds after we answer the carrier,
     and on a FIRST call the connection record is still being written —
     so this also looks in the in-progress call itself rather than
     insisting the database has caught up. */
  if (!agent || !conn) {
    await dropCall('call_not_bridged',
      'The call was answered but could not be connected to the AI employee: '
      + `${!agent ? 'this agent was not found' : ''}`
      + `${!agent && !conn ? ' and ' : ''}`
      + `${!conn ? 'the phone number is not attached to this agent' : ''}.`);
    return;
  }

  /* Which AI pays for this call. A BYO customer uses their own key and
     is never charged managed usage; a managed customer uses ours and
     the ledger is debited when the call ends. */
  const settings = db.getAiSettings(call.business_id);
  const managed = settings.managedAiEnabled;
  const apiKey = managed ? process.env.MANAGED_AI_KEY : (agent.aiKeyForVoice || null);

  if (!apiKey) {
    await dropCall('call_no_ai_key',
      managed
        ? 'The call could not be answered because the platform has no AI key set '
          + '(MANAGED_AI_KEY is missing on the server).'
        : 'The call could not be answered because this business supplies its own AI key '
          + 'and none is saved for voice.');
    return;
  }

  if (managed) {
    /* =====================================================================
       WHO IS ALLOWED TO SPEND — AND THE BUG THAT MADE EVERY REAL CALL
       GO SILENT.

       There are two separate pots of AI money in this product:

         1. The ALLOWANCE included in a plan. A paying customer's plan
            includes a monthly AI budget; it is tracked against what
            they have used and they never see a dollar figure.

         2. PREPAID CREDIT in the ledger, which a pay-as-you-go customer
            buys and which is debited per request.

       This check used to look ONLY at the ledger. A customer on a plan
       has never bought prepaid credit, so their ledger balance is zero
       — and every single one of them was refused with "Not enough AI
       credit left". The call was answered, this socket closed
       immediately, and THE CALLER HEARD SILENCE.

       It affected every customer on a plan, which is every real
       customer, and it was invisible to every earlier test because the
       phone tests stopped at the /incoming webhook — which does not
       check credit — and never opened the audio socket where this runs.

       The text path has always had this right: if the plan includes AI,
       the plan's allowance governs and the ledger is bypassed entirely.
       Voice now does the same thing, deliberately mirroring
       routes/managed-ai.js so the two cannot drift apart again.
    ===================================================================== */
    /* The allowance of the EMPLOYEE taking this call. */
    const allowance = call.agent_id
      ? db.agentAllowance(call.agent_id)
      : db.planAllowance(call.business_id);
    const onPlan = allowance.active && allowance.plan.aiIncluded;

    if (onPlan) {
      /* The plan's own AI budget. Minutes are metered separately, so
         this is about the cost of the model, not the call length. */
      if (allowance.aiLeftMicros <= 0) {
        await dropCall('call_allowance_spent',
          'The call could not be answered because this month\'s AI allowance on the plan '
          + 'is used up. It starts again next month, or the plan can be upgraded.');
        return;
      }
    } else {
      /* Pay-as-you-go: the prepaid ledger really is the right pot. */
      const ledger = require('./billing/credit-ledger');
      const verdict = ledger.canSpend({
        balanceMicros: db.getAiBalance(call.business_id),
        estimatedChargeMicros: 50000,        // about 5 cents, a short call
        settings,
        spentThisMonthMicros: db.getSpentThisMonth(call.business_id),
      });
      if (!verdict.allowed) {
        /* Refuse before answering rather than mid-sentence. A caller cut
           off halfway through an order is worse than one told politely at
           the start. */
        await dropCall('call_no_credit',
          'The call could not be answered because there is not enough AI credit left: '
          + verdict.reason);
        return;
      }
    }
  }

  /* The connection decides whether a transfer tool exists at all. A
     model that can see transfer_to_human reaches for it the moment a
     question gets hard — and tells the caller so first. */
  const tools = voiceTools.buildToolsFor(agent, conn);

  bridgeCall({
    twilioWs: ws,
    apiKey,
    /* Which dialect to speak back. Telnyx and Twilio disagree on the
       shape of an audio frame, and sending Twilio's to Telnyx is what
       left callers listening to silence. */
    carrier: (process.env.VOICE_PROVIDER || 'telnyx').toLowerCase(),
    /* The call is passed so the reference read out to the caller is
       derived from this call and stays the same for its whole length. */
    instructions: voiceTools.buildInstructions(agent, conn, call),
    /* =====================================================================
       THE VOICE THE OWNER CHOSE WHEN THEY HIRED THIS EMPLOYEE
       ---------------------------------------------------------------------
       THE OWNER'S REQUEST: a Male/Female choice at creation, "saved in
       the agent's configuration and consistently applied to all
       subsequent calls handled by that agent."

       This read `agent.voice || 'marin'`, and `agent.voice` was never
       set by anything — no form wrote it and no route accepted it — so
       every AI employee on the platform, for every business, answered
       the phone in the same voice.

       Resolved through voice/voice-choice.js, which also means an agent
       created BEFORE this feature keeps the voice it has always had:
       the female choice maps to `marin`, which was the hardcoded
       default. Nobody's phone voice changes under them.
    ===================================================================== */
    voice: voiceChoice.voiceForAgent(agent),
    tools,
    /* WHAT THE TRANSCRIBER SHOULD EXPECT TO HEAR.
       ----------------------------------------------------------------
       The business's own name and the vocabulary of this employee's
       job, so the written record in their CRM stops mangling the terms
       that matter — see voice/hearing.js. Built per call because it
       depends on the agent; cheap, and a call is not a hot loop.

       Nothing from the business's documents is used or available here:
       those stay on their own computer, which is the point. */
    hearing: {
      keywords: voiceHearing.keywordsFor({ agent }),
      prompt: voiceHearing.transcriptionPromptFor({ agent }),
    },
    onToolCall: (name, args) => voiceTools.runTool({ name, args, call, agent, conn }),
    /* Each line of the call, pushed to the business's own machine while
       the call is still going, so their CRM record grows live.

       Never awaited and never allowed to throw: a slow or offline laptop
       must not stall a phone call that a customer is on. */
    onTurn: ({ who, text, seq, at, notTranscribed }) => {
      /* OVER THE OPEN LINK, WHICH IS WHY PHONE CALLS NOW REACH THE CRM.

         This used to fetch the agent's own address and give up when it
         was missing or local — which it is for every normal customer,
         because their app connects outbound to us. So no line of any
         phone call ever reached the business's CRM. A customer could
         order a pizza by phone and the owner would find no record of
         the conversation at all.

         Never awaited: a slow or closed laptop must not stall a call
         that a customer is on. */
      /* `seq` and `at` are the turn's place in the call, decided when it
         was spoken rather than when its text arrived. The caller's words
         come from a separate transcriber and land after the AI has often
         already replied, so without this the record reads with answers
         above their questions. */
      const payload = {
        callId: call.call_id, from: call.caller_number, who, text, live: true,
        seq, at, notTranscribed,
      };

      if (agentLink.isOnline(call.agent_id)) {
        agentLink.push(call.agent_id, 'voice_turn', payload)
          .catch(() => { /* push never rejects, but belt and braces */ });
        return;
      }

      /* The old route, for an install that really is reachable. */
      const url = agent.runtimeUrl;
      if (!url || /localhost|127\.0\.0\.1/.test(url)) return;
      fetch(url.replace(/\/$/, '') + '/voice-turn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(4000),
      }).catch(() => { /* the server's copy of the call is saved regardless */ });
    },

    onEnd: async (usage) => {
      call.status = 'COMPLETED';
      call.end_time = new Date().toISOString();
      call.duration_seconds = usage.seconds;
      call.input_tokens = usage.inputTokens;
      call.output_tokens = usage.outputTokens;

      if (managed) {
        const pricing = require('./ai/pricing');
        const price = db.getAiPricing('openai', settings.model);
        if (price) {
          const charged = pricing.priceRequest({ pricing: price, usage });
          call.provider_cost_micros = charged.actualCostMicros;
          call.customer_charge_micros = charged.customerChargeMicros;
          await db.appendUsage({
            businessId: call.business_id,
            agentId: call.agent_id,
            channel: 'phone',
            requestId: call.call_id,          // one charge per call, ever
            provider: 'openai',
            model: settings.model,
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
            actualCostMicros: charged.actualCostMicros,
            customerChargeMicros: charged.customerChargeMicros,
          });
          /* Every call's REAL cost goes against the business, so the
             owner's admin panel shows what calls cost in AI — usually
             the biggest AI cost there is. This was missing: calls showed
             as $0 and the owner would have under-paid OpenAI. */
          await db.recordAiCost(call.business_id, charged.actualCostMicros, call.agent_id);

          /* Only old prepaid-credit customers have a balance to debit.
             Plan customers do not; debiting one would push a balance
             they never bought below zero. */
          const allow = call.agent_id
            ? db.agentAllowance(call.agent_id)
            : db.planAllowance(call.business_id);
          if (!(allow.active && allow.plan.aiIncluded)) {
            await db.appendCreditTransaction(call.business_id, {
              type: 'AI_USAGE',
              amountMicros: charged.customerChargeMicros,
              referenceId: call.call_id,
              description: `Phone call, ${usage.seconds}s`,
            });
          }
        }
      }
      await db.saveCallRecord(call);

      /* COUNT THE MINUTES. THIS IS WHERE THEY ARE ACTUALLY KNOWN.
         ----------------------------------------------------------------
         Minutes used to be counted only from the carrier's "call
         completed" webhook, which needs a Status Callback URL set on the
         carrier side and is usually not set at all. So real calls were
         counted as zero and a business's minute usage never moved.

         The call that just ended knows its own length, so this is the
         honest source and it needs nothing configured. The webhook path
         still counts, for a call that never reached this bridge, and
         both go through the same once-only write so a business is never
         billed twice for one call.

         Saved AFTER the call record above, so the record exists for the
         flag to be written onto. */
      try {
        const counted = await db.recordCallMinutesOnce({
          callId: call.call_id,
          providerCallId: call.provider_call_id,
          userId: agent.ownerId,
          seconds: usage.seconds,
          agentId: call.agent_id,
        });
        if (counted.counted) {
          await db.logIntegrationEvent(call.agent_id, {
            channel: 'phone',
            provider: (process.env.VOICE_PROVIDER || 'telnyx').toLowerCase(),
            type: 'minutes_counted',
            ok: true,
            detail: `${counted.minutes} minute(s) for a ${usage.seconds}s call. `
              + `${counted.minutesUsed} used this month.`,
            providerEventId: call.call_id,
            durationMs: usage.seconds * 1000,
          }).catch(() => {});
        }
      } catch (err) {
        /* A call that cannot be counted must still end tidily. The
           owner sees the failure rather than a silently free call. */
        console.error('[voice] could not count minutes:', err.message);
        await db.logIntegrationEvent(call.agent_id, {
          channel: 'phone', provider: 'telnyx', type: 'minutes_not_counted', ok: false,
          detail: 'This call could not be counted against the plan: ' + err.message,
          providerEventId: call.call_id,
        }).catch(() => {});
      }

      /* Tell the business's own machine the call is over, and how long
         it lasted. Without this the app knows every line that was
         spoken but not that the call ended, so it cannot answer its
         owner asking how many calls it took today. */
      try {
        if (agentLink.isOnline(call.agent_id)) {
          agentLink.push(call.agent_id, 'voice_call_ended', {
            callId: call.call_id,
            from: call.caller_number,
            seconds: usage.seconds,
            endedAt: call.end_time,
            reason: usage.reason || null,
          }).catch(() => {});
        }
      } catch { /* never let reporting break the end of a call */ }

      /* THE DIAGNOSTIC THAT WAS MISSING ENTIRELY.

         A call that died before the AI ever spoke was saved as a
         COMPLETED call of two or three seconds, indistinguishable in
         the records from a caller who changed their mind. The reason
         the bridge gave was never stored anywhere.

         It is stored now, and a call that ended in a failure is marked
         as one, so "Why no answer?" can say what actually happened. */
      if (CALL_FAILURE_REASONS.test(String(usage.reason || ''))) {
        call.status = 'FAILED';
        call.failure_reason = usage.reason;
        try { await db.saveCallRecord(call); } catch {}
        await db.logIntegrationEvent(call.agent_id, {
          channel: 'phone',
          provider: (process.env.VOICE_PROVIDER || 'telnyx').toLowerCase(),
          type: 'call_ended_early',
          ok: false,
          detail: `The call was answered but the AI never took it over (${usage.reason}), `
            + `so the caller heard silence for ${usage.seconds}s and the line dropped.`,
          providerEventId: call.call_id,
          durationMs: usage.seconds * 1000,
        }).catch(() => {});
      }
    },
    /* The bridge's own log. Anything it calls an error is a reason a
       caller heard silence, so it is written where the owner can read
       it — this is how "OpenAI refused the voice connection" reaches
       the business instead of dying in a server console they have no
       access to. Fire and forget: a log write must never delay audio. */
    log: (m, level) => {
      console[level === 'error' ? 'error' : 'log'](`[voice ${call.call_id}] ${m}`);
      if (level !== 'error') return;
      db.logIntegrationEvent(call.agent_id, {
        channel: 'phone',
        provider: (process.env.VOICE_PROVIDER || 'telnyx').toLowerCase(),
        type: 'call_voice_model_failed',
        ok: false,
        detail: m,
        providerEventId: call.call_id,
      }).catch(() => {});
    },
  });
}

/* Which end reasons mean the caller was let down, as opposed to simply
   having finished the call. Kept beside handleCallAudio because the two
   must agree on the names the bridge uses. */
const CALL_FAILURE_REASONS = /^(model_error|model_closed|model_unavailable|model_rejected|socket_error)/;

const server = app.listen(PORT, () => {
  console.log(`\n[backend] Hire Alien API running on http://localhost:${PORT}`);

  /* Tell customers before their plan runs out.

     Plan payments are one-off — Safepay does not recharge the card — so
     without this a business's AI employee stops answering mid-week and
     they find out from a customer complaint. Three notices: a week out,
     two days out, and on the day it pauses. */
  try {
    require('./renewals').startRenewalReminders();
  } catch (err) {
    console.error('[renewals] could not start:', err.message);
  }

  /* RENEW INSTAGRAM PERMISSION BEFORE IT LAPSES.

     An Instagram Login token lasts sixty days and, once expired,
     CANNOT be refreshed — the business has to connect again. Without
     this, Instagram messages stop arriving exactly two months after a
     business connects, with nothing in the product to say why and the
     owner having long forgotten they connected anything. See
     channels/instagram-token-renewal.js. */
  try {
    require('./channels/instagram-token-renewal').startInstagramTokenRenewal();
  } catch (err) {
    console.error('[instagram] token renewal could not start:', err.message);
  }

  /* STAY AWAKE, OR THE FIRST CALL AFTER A QUIET SPELL IS NOT ANSWERED.

     A free instance sleeps after 15 minutes without traffic and takes
     about a minute to wake. A carrier waits about two seconds for an
     answer to a call webhook. A chat message survives that, because
     Meta retries; a phone call does not get a second chance. See
     keep-awake.js. */
  try {
    require('./keep-awake').start();
  } catch (err) {
    console.error('[keep-awake] could not start:', err.message);
  }
  /* The ACTUAL path, not a hardcoded guess. This printed ./data/db.json
     regardless of DB_FILE, so an operator debugging "where did my
     accounts go" was being told the wrong place to look. */
  console.log(`[backend] Database file: ${process.env.DB_FILE || './data/db.json'}`);

  /* WILL THIS DEPLOYMENT LOSE EVERYTHING ON THE NEXT DEPLOY?

     The owner reported their phone number disappearing after each
     deploy. The number was the visible part; the database goes with it,
     and that means every account. Said loudly at startup, because this
     went unnoticed precisely because nothing said it.
     See storage-check.js. */
  try {
    require('./storage-check').report();
  } catch (err) {
    console.error('[storage] could not check where the database lives:', err.message);
  }
  /* Says which provider is actually in use. The old message named
     Stripe, which this platform does not use — it would send an
     operator hunting for a key that is not part of the setup. */
  const billingProvider = process.env.SAFEPAY_API_KEY ? `Safepay (${process.env.SAFEPAY_ENVIRONMENT || 'sandbox'})`
    : process.env.PADDLE_CLIENT_TOKEN ? 'Paddle'
    : process.env.STRIPE_SECRET_KEY ? 'Stripe'
    : 'NOT configured — nobody can subscribe. See COMPLETE-MANUAL.md, Part C.';
  console.log(`[backend] Billing: ${billingProvider}`);
  console.log(`[backend] Hire Alien AI: ${process.env.MANAGED_AI_ENABLED === 'true' && process.env.MANAGED_AI_KEY ? 'ON' : 'off (BYO keys only)'}`);
  console.log(`[backend] Phone answering: ${process.env.PLATFORM_VOICE_NUMBER ? 'ready on ' + process.env.PLATFORM_VOICE_NUMBER : 'off (set PLATFORM_VOICE_NUMBER)'}`);
  console.log(`[backend] Twilio webhook signature verification: ${process.env.TWILIO_AUTH_TOKEN ? 'ON' : 'OFF (set TWILIO_AUTH_TOKEN in .env to enable)'}`);
  console.log(`[backend] Transactional email: ${mailer.isConfigured() ? 'configured' : 'NOT configured — password reset links will be printed to this console instead'}`);
  console.log(`[backend] Licence signing: ${signing.isConfigured() ? 'ON (Ed25519)' : 'OFF — verdicts are UNSIGNED and apps will not trust them. Run: npm run generate-license-keys'}`);
  console.log(`[backend] Health check: http://localhost:${PORT}/health`);
  console.log(`\n  >>> OPEN YOUR WEBSITE HERE:  http://localhost:${PORT}  <<<\n`);
});

// Live call audio rides on the same HTTP server.
attachMediaStream(server);

/* Graceful shutdown. Without this, a deploy or Ctrl+C kills the process
   instantly — dropping in-flight requests and, worse, potentially
   terminating mid-write. Here we stop accepting new connections, let
   existing requests finish, flush every queued database write to disk,
   and only then exit. */
let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[backend] ${signal} received — shutting down gracefully...`);

  const forceExit = setTimeout(() => {
    console.error('[backend] Shutdown took too long — forcing exit.');
    process.exit(1);
  }, 10000);
  forceExit.unref();

  server.close(async () => {
    try {
      await db.flushWrites();
      console.log('[backend] All database writes flushed. Goodbye.');
      process.exit(0);
    } catch (err) {
      console.error('[backend] Error flushing writes on shutdown:', err.message);
      process.exit(1);
    }
  });
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

/* Never let an unhandled rejection silently corrupt state. Log it
   loudly so it shows up in whatever monitoring you attach. */
process.on('unhandledRejection', (reason) => {
  console.error('[backend] UNHANDLED PROMISE REJECTION:', reason);
});
