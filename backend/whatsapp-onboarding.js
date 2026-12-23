/* =====================================================================
   whatsapp-onboarding.js
   Meta Embedded Signup — the one-button path for business customers.

   WHY THIS EXISTS
   Connecting WhatsApp manually takes six steps through Meta's developer
   console, including finding "System Users" and generating a permanent
   token. Almost no restaurant or dental practice will finish that. Meta
   built Embedded Signup precisely for this: the customer clicks one
   button, logs into Facebook, and Meta creates the WhatsApp account,
   the phone number and the token, then hands the token to us.

   THE HONEST TRADE-OFF
   This flow only works in a browser on a registered domain, so it runs
   on the website rather than inside the desktop app. That means the
   WhatsApp access token passes through, and is stored on, this server —
   encrypted at rest. It is a Meta credential, not conversation content:
   customer messages still go directly between Meta and the business's
   own computer and are never visible here. But it IS a real change from
   "nothing leaves your computer", and it is written down plainly rather
   than buried.
===================================================================== */

const crypto = require('crypto');

/* Tokens are encrypted before they touch the database, so a stolen
   copy of db.json is not a set of working WhatsApp credentials. The key
   is derived from JWT_SECRET, which the server already refuses to start
   without. */
function encryptionKey() {
  const secret = process.env.WHATSAPP_TOKEN_KEY || process.env.JWT_SECRET || '';
  if (!secret) return null;
  return crypto.createHash('sha256').update(String(secret)).digest();
}

function encryptToken(plain) {
  const key = encryptionKey();
  if (!key) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv.toString('base64'), tag.toString('base64'), enc.toString('base64')].join('.');
}

function decryptToken(packed) {
  const key = encryptionKey();
  if (!key || !packed) return null;
  try {
    const [ivB, tagB, dataB] = String(packed).split('.');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(dataB, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

function isConfigured() {
  return !!(process.env.META_APP_ID && process.env.META_APP_SECRET && process.env.META_CONFIG_ID);
}

/* The Graph address and version come from the one shared definition, so
   a version retirement is a single environment variable rather than
   eleven hardcoded strings across the codebase.
   See channels/meta-graph.js. */
const { graphBase, graphVersion } = require('./channels/meta-graph');

/* Step 1 of the exchange: Meta's popup gives the browser a short-lived
   authorization CODE (never a token — a code is useless to anyone who
   intercepts it without our app secret). We swap it here, server-side,
   where the secret lives. */
async function exchangeCodeForToken(code) {
  const url = new URL(`${graphBase()}/${graphVersion()}/oauth/access_token`);
  url.searchParams.set('client_id', process.env.META_APP_ID);
  url.searchParams.set('client_secret', process.env.META_APP_SECRET);
  url.searchParams.set('code', code);

  const res = await fetch(url.toString(), { signal: AbortSignal.timeout(15000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error(data.error?.message || `Meta refused the code exchange (${res.status}).`);
  }
  return data.access_token;
}

/* Subscribes our app to the customer's WhatsApp Business Account, so
   Meta starts delivering their messages. Without this the token works
   for sending but nothing ever arrives. */
/* Embedded Signup v4 REQUIRES a subscription to account_update.

   Meta's v4 implementation guide states it plainly: this webhook fires
   whenever a customer completes the flow and carries the business
   information you need. Without it, a customer can finish signup
   successfully and we would never learn their account was ready —
   the connection would sit looking broken for no visible reason.

   Subscribed alongside `messages` rather than separately, because a
   partial subscription is worse than none: it works in testing and
   fails on the events you did not think to try. */
const REQUIRED_WABA_FIELDS = [
  'messages',
  'account_update',
  'message_template_status_update',
  'phone_number_quality_update',
];

async function subscribeToWaba(wabaId, token, override) {
  /* If an override callback is supplied, Meta will deliver that
     business's messages STRAIGHT TO THAT ADDRESS instead of to this
     server. That is what keeps the privacy promise intact once
     WhatsApp is connected through Embedded Signup: without it, every
     customer message would land here first, and this server would be
     reading conversations it has no business seeing.

     Meta verifies the address with a GET challenge before accepting
     it, which the agent's runtime answers itself. */
  const opts = {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(20000),
  };
  if (override && override.callbackUrl && override.verifyToken) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify({
      override_callback_uri: override.callbackUrl,
      verify_token: override.verifyToken,
      /* v4 requires account_update. Sent with the override so the
         subscription is complete in one call — a second call to add
         fields can fail independently and leave a half-subscribed
         account that looks connected and never delivers. */
      subscribed_fields: REQUIRED_WABA_FIELDS,
    });
  } else {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify({ subscribed_fields: REQUIRED_WABA_FIELDS });
  }

  const res = await fetch(`${graphBase()}/${graphVersion()}/${wabaId}/subscribed_apps`, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data.error?.message || `Could not subscribe to the WhatsApp account (${res.status}).`;
    if (override && /callback|verify|url/i.test(msg)) {
      throw new Error(msg + ' — Meta could not reach the agent. Make sure it is running with Go Live switched on.');
    }
    throw new Error(msg);
  }
  return true;
}

/* Points a connected WhatsApp account at a specific agent's public
   address. Called whenever that address changes — a tunnel gets a new
   URL each time it opens, so this has to be refreshed rather than set
   once. */
async function routeWabaToAgent({ wabaId, token, callbackUrl, verifyToken }) {
  if (!wabaId || !token || !callbackUrl || !verifyToken) {
    throw new Error('Missing details for routing WhatsApp to this agent.');
  }
  await subscribeToWaba(wabaId, token, { callbackUrl, verifyToken });
  return { routedTo: callbackUrl };
}

/* Reads back where Meta is currently delivering, so the dashboard can
   show the truth rather than what we hope is true. */
async function getWabaRouting(wabaId, token) {
  const res = await fetch(`${graphBase()}/${graphVersion()}/${wabaId}/subscribed_apps`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, error: data.error?.message || `Meta replied ${res.status}.` };
  const entry = (data.data || [])[0] || {};
  return { ok: true, overrideCallbackUri: entry.override_callback_uri || null };
}

/* Registers the phone number for Cloud API use. Meta requires this
   before the number can send anything. */
async function registerPhoneNumber(phoneNumberId, token, pin = '000000') {
  const res = await fetch(`${graphBase()}/${graphVersion()}/${phoneNumberId}/register`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', pin }),
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json().catch(() => ({}));
  // Already-registered is a success from our point of view.
  if (!res.ok && !/already/i.test(data.error?.message || '')) {
    throw new Error(data.error?.message || `Could not register the number (${res.status}).`);
  }
  return true;
}

/* Reads back the number's details so the dashboard can show the
   business which number it just connected. */
async function describeNumber(phoneNumberId, token) {
  const res = await fetch(
    `${graphBase()}/${graphVersion()}/${phoneNumberId}?fields=display_phone_number,verified_name,quality_rating`,
    { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return {};
  return { displayNumber: data.display_phone_number, name: data.verified_name, quality: data.quality_rating };
}

/* The whole flow, in the order Meta requires it. */
async function completeOnboarding({ code, wabaId, phoneNumberId }) {
  if (!isConfigured()) throw new Error('WhatsApp onboarding is not configured on this server.');
  if (!code) throw new Error('Meta did not return an authorization code.');
  if (!wabaId || !phoneNumberId) throw new Error('Meta did not return the WhatsApp account details.');

  const token = await exchangeCodeForToken(code);

  /* Deliberately NOT subscribing to webhooks here.

     Subscribing without an override tells Meta to deliver that
     business's messages to THIS server. Even as a temporary state
     that is wrong: it would mean real customer conversations arriving
     here in the window before the agent comes online, which is exactly
     what this product promises never happens.

     The subscription is made later, by /whatsapp-route, once the agent
     has a public address — and it is made WITH that address, so Meta
     delivers straight to the business's own computer and never here. */
  await registerPhoneNumber(phoneNumberId, token);
  const details = await describeNumber(phoneNumberId, token);

  return { token, wabaId, phoneNumberId, ...details };
}

module.exports = {
  isConfigured, completeOnboarding, exchangeCodeForToken,
  subscribeToWaba, registerPhoneNumber, describeNumber,
  routeWabaToAgent, getWabaRouting,
  encryptToken, decryptToken,
};
