/* =====================================================================
   instagram-login.js — connecting Instagram without a Facebook Page
   ---------------------------------------------------------------------
   THE OWNER'S INSTRUCTION: "Currently, users are required to connect
   their Instagram account to a Facebook Page first and then proceed
   through the Meta embedded signup/connection flow. I want to remove
   this dependency and implement Meta's official Instagram Login API
   (Instagram OAuth 2.0) so users can connect their Instagram Business
   or Creator accounts directly."

   WHY THE OLD ROUTE HURT, IN THIS PRODUCT'S OWN WORDS

   The error message this replaces is thirteen lines long and had to be,
   because the Facebook-Page route fails in three different ways that
   look identical from outside:

     - no Page came back at all
     - a Page came back with no Instagram attached
     - the Instagram account really is still personal

   One owner was told repeatedly to switch their account to
   Professional. It already was. The actual problem was a link between
   two Meta products, in a settings screen on a third.

   Instagram Login removes the whole class: the person signs in to
   INSTAGRAM, on instagram.com, approves two permissions, and comes
   back connected. No Page, no Facebook Login, no linking.

   WHAT THIS IS NOT

   It is not a password form. We never see, send or store Instagram
   credentials — the sign-in happens on Instagram's own page and we
   receive an authorisation code. Anything else would be both against
   Meta's terms and the sort of thing this product exists to avoid.

   THE FLOW, AS META DOCUMENTS IT
     1. send them to  https://www.instagram.com/oauth/authorize
     2. POST the code to  https://api.instagram.com/oauth/access_token
        -> a SHORT-LIVED token
     3. GET  https://graph.instagram.com/access_token
        (grant_type=ig_exchange_token)  -> a LONG-LIVED token, 60 days
     4. subscribe to webhooks on  /{ig-id}/subscribed_apps
     5. before 60 days are up, GET  /refresh_access_token

   Step 5 is not optional and is the step a careless implementation
   leaves out: a token that is never refreshed expires after 60 days
   and CANNOT be refreshed afterwards. The business would simply stop
   receiving Instagram messages two months after connecting, with
   nothing in the product to say why. See renewTokens() below.

   EXISTING CONNECTIONS ARE UNTOUCHED

   A connection made the old way has no `loginMethod`, keeps its Page
   token, and keeps going through graph.facebook.com exactly as before.
   Nothing migrates and nothing is re-authorised. The two live side by
   side, and which one a connection uses is written on the connection
   itself rather than inferred.
===================================================================== */

/* Instagram's own API hosts. Separate from graph.facebook.com: a token
   from this flow is not a Facebook token and does not work there. */
const AUTHORIZE_URL = 'https://www.instagram.com/oauth/authorize';
const TOKEN_URL = 'https://api.instagram.com/oauth/access_token';
/* The host and version both come from channels/meta-graph.js, which is
   the one place either is defined. A version written here as well
   would be a second place to find when Meta retires one — the exact
   fault that file exists to end. */
const metaGraph = require('./meta-graph');
const GRAPH = () => metaGraph.instagramGraphBase();
const V = () => metaGraph.instagramGraphVersion();

/* =====================================================================
   THE TWO PERMISSIONS, AND NOT ONE MORE
   ---------------------------------------------------------------------
   instagram_business_basic          who they are, so the connection
                                     can be shown with their handle
   instagram_business_manage_messages  read and reply to DMs

   Content publishing and comment management are deliberately NOT
   requested. An AI employee that answers direct messages has no
   business holding permission to post to somebody's feed, and every
   extra permission is one more thing App Review will ask about and one
   more thing for an owner to be uneasy about on the consent screen.

   The old short names (`business_basic`, `business_manage_messages`)
   were deprecated by Meta in January 2025.
===================================================================== */
const SCOPES = ['instagram_business_basic', 'instagram_business_manage_messages'];

/* What a connection made this way subscribes to. `messages` is the
   field that carries a DM. */
const WEBHOOK_FIELDS = ['messages', 'messaging_postbacks'];

function appId() { return process.env.INSTAGRAM_APP_ID || ''; }
function appSecret() { return process.env.INSTAGRAM_APP_SECRET || ''; }

/** Is this deployment set up for Instagram Login at all? */
function configured() {
  return !!(appId() && appSecret());
}

/* The one thing an operator needs to be told when it is not. Named
   precisely, because INSTAGRAM_APP_ID and META_APP_ID are different
   credentials from different parts of Meta's dashboard and being told
   the wrong one costs an afternoon. */
function whatIsMissing() {
  const missing = [];
  if (!appId()) missing.push('INSTAGRAM_APP_ID');
  if (!appSecret()) missing.push('INSTAGRAM_APP_SECRET');
  if (!missing.length) return null;
  return `${missing.join(' and ')} ${missing.length === 1 ? 'is' : 'are'} not set on this server. `
    + 'These come from the Instagram app in Meta\'s App Dashboard (App settings -> Basic, '
    + 'under "Instagram app ID" and "Instagram app secret") and are NOT the same as '
    + 'META_APP_ID and META_APP_SECRET.';
}

/**
 * Where to send the person to sign in to Instagram.
 *
 * `state` is our own signed value, exactly as the Facebook flow uses —
 * it is what makes the callback safe, because the callback is public by
 * necessity and there is no session to rely on.
 */
function authorizeUrl({ redirectUri, state }) {
  if (!configured()) return null;
  const u = new URL(AUTHORIZE_URL);
  u.searchParams.set('client_id', appId());
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', SCOPES.join(','));
  if (state) u.searchParams.set('state', state);
  /* THIS IS THE WHOLE POINT, AND IT IS ONE PARAMETER.
     `enable_fb_login` defaults to TRUE, which puts a "continue with
     Facebook" choice on the screen — and anyone who takes it is back
     in the Page-linked flow this exists to remove, with a token that
     does not work on graph.instagram.com. Turned off explicitly so
     the only way through is Instagram's own sign-in. */
  u.searchParams.set('enable_fb_login', '0');
  return u.toString();
}

async function postForm(url, body, { timeoutMs = 20000 } = {}) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    throw new Error(data.error_message || data.error?.message
      || data.error_description || `Instagram replied ${r.status}.`);
  }
  return data;
}

async function getJson(url, { timeoutMs = 20000 } = {}) {
  const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    throw new Error(data.error?.message || data.error_message || `Instagram replied ${r.status}.`);
  }
  return data;
}

/**
 * The authorisation code, for a short-lived token.
 *
 * Meta's documentation is explicit that the code arrives with a
 * trailing "#_" which must be removed before use — and a code sent
 * with it attached is rejected as invalid, which reads like the whole
 * flow is broken rather than like one stray character.
 */
async function exchangeCode({ code, redirectUri }) {
  const clean = String(code || '').replace(/#_$/, '');
  if (!clean) throw new Error('Instagram sent no authorisation code back.');

  const data = await postForm(TOKEN_URL, {
    client_id: appId(),
    client_secret: appSecret(),
    grant_type: 'authorization_code',
    redirect_uri: redirectUri,
    code: clean,
  });

  /* The response is a `data` array, not a flat object — a shape the
     rest of Meta's API does not use, and reading it as flat yields
     undefined with no error at all. */
  const first = Array.isArray(data.data) ? data.data[0] : data;
  if (!first || !first.access_token) {
    throw new Error('Instagram accepted the sign-in but returned no access token.');
  }
  return {
    token: first.access_token,
    userId: first.user_id ? String(first.user_id) : null,
    permissions: first.permissions || null,
  };
}

/**
 * A short-lived token, for one that lasts 60 days.
 *
 * Done server-side, which Meta requires: it needs the app secret, and
 * an app secret in a browser is an app secret in everybody's hands.
 */
async function toLongLivedToken(shortToken) {
  const u = new URL(`${GRAPH()}/access_token`);
  u.searchParams.set('grant_type', 'ig_exchange_token');
  u.searchParams.set('client_secret', appSecret());
  u.searchParams.set('access_token', shortToken);
  const data = await getJson(u.toString());
  if (!data.access_token) throw new Error('Instagram did not return a long-lived token.');
  return {
    token: data.access_token,
    expiresInSeconds: Number(data.expires_in) || null,
    expiresAt: data.expires_in
      ? new Date(Date.now() + Number(data.expires_in) * 1000).toISOString()
      : null,
  };
}

/** Extends a long-lived token by another 60 days. */
async function refreshToken(token) {
  const u = new URL(`${GRAPH()}/refresh_access_token`);
  u.searchParams.set('grant_type', 'ig_refresh_token');
  u.searchParams.set('access_token', token);
  const data = await getJson(u.toString());
  if (!data.access_token) throw new Error('Instagram did not return a refreshed token.');
  return {
    token: data.access_token,
    expiresInSeconds: Number(data.expires_in) || null,
    expiresAt: data.expires_in
      ? new Date(Date.now() + Number(data.expires_in) * 1000).toISOString()
      : null,
  };
}

/** Who they are, so the connection can be shown with their handle. */
async function profile(token) {
  const u = new URL(`${GRAPH()}/${V()}/me`);
  u.searchParams.set('fields', 'user_id,username,name,account_type,profile_picture_url');
  u.searchParams.set('access_token', token);
  const data = await getJson(u.toString());
  return {
    /* `user_id` is the Instagram-scoped id used for messaging; `id` is
       the app-scoped one. Both come back and they are not the same
       number — sending to the wrong one fails with "No profile can be
       found", which reads as though the CUSTOMER does not exist. */
    igId: data.user_id ? String(data.user_id) : (data.id ? String(data.id) : null),
    username: data.username || null,
    name: data.name || null,
    accountType: data.account_type || null,
  };
}

/**
 * Subscribes this app to the account's message events.
 *
 * Without it the credentials work perfectly for SENDING and nothing
 * ever arrives — a connection that tests green and answers nobody,
 * which is the worst failure shape in this product because it looks
 * like success.
 */
async function subscribeToMessages({ igId, token }) {
  const u = new URL(`${GRAPH()}/${V()}/${encodeURIComponent(igId || 'me')}/subscribed_apps`);
  const r = await fetch(u.toString(), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ subscribed_fields: WEBHOOK_FIELDS.join(',') }).toString(),
    signal: AbortSignal.timeout(20000),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    throw new Error(data.error?.message || `Instagram replied ${r.status} when subscribing to messages.`);
  }
  return { ok: true, fields: WEBHOOK_FIELDS };
}

/* =====================================================================
   TURNING META'S ERRORS INTO SOMETHING TO GO AND DO
   ---------------------------------------------------------------------
   The Page route needed thirteen lines of explanation because three
   different problems looked the same. This route has far fewer failure
   modes, and each one has a single cause — so each gets one sentence
   and the thing to do about it.
===================================================================== */
function explainFailure(raw) {
  const m = String(raw || '');
  if (/redirect[_ ]uri/i.test(m)) {
    return 'Instagram refused the address we sent people back to. In the App Dashboard, under '
      + 'the Instagram product\'s Business Login settings, the OAuth redirect URI must match '
      + 'ours exactly — including https and no trailing slash.';
  }
  if (/invalid[_ ]client|client[_ ]id/i.test(m)) {
    return 'Instagram did not recognise this app. Check INSTAGRAM_APP_ID is the Instagram app '
      + 'id (App settings -> Basic -> "Instagram app ID") and not the Facebook app id.';
  }
  if (/invalid[_ ]grant|authorization code|expired/i.test(m)) {
    return 'That sign-in had already been used or had expired — an Instagram code is good for '
      + 'one hour and one use. Press Connect Instagram again.';
  }
  if (/scope|permission/i.test(m)) {
    return 'Instagram did not grant permission to read and reply to messages. On the approval '
      + 'screen, both permissions have to be left switched on, or the AI can see the account '
      + 'and not the messages.';
  }
  if (/professional|business|creator|account type/i.test(m)) {
    return 'Instagram will only connect a Professional account — a Business or Creator one. In '
      + 'Instagram: Settings -> Account type and tools -> Switch to professional account. It is '
      + 'free, reversible, and no Facebook Page is needed.';
  }
  return m;
}

module.exports = {
  configured, whatIsMissing, authorizeUrl,
  exchangeCode, toLongLivedToken, refreshToken,
  profile, subscribeToMessages, explainFailure,
  SCOPES, WEBHOOK_FIELDS, AUTHORIZE_URL, TOKEN_URL, GRAPH, V,
};
