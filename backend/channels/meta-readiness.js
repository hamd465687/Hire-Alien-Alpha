/* =====================================================================
   meta-readiness.js — why a message from your other account never came
   ---------------------------------------------------------------------
   THE FAULT THIS EXISTS TO EXPLAIN

   The owner connected Instagram, WhatsApp and Messenger, saw
   "Connected", messaged the business from a second personal account,
   and nothing ever came back. Repeatedly, and for good reason: the
   message never reached this server at all. Meta did not send it.

   From Meta's own Messenger Platform webhooks documentation:

     "Standard Access delivers notifications only from people with a
      role on your app, such as admins, developers and testers."

   Receiving notifications from ORDINARY CUSTOMERS requires Advanced
   Access, which requires App Review. Until then, Meta will deliver a
   message only if the person who sent it is an admin, developer or
   tester on the Meta app.

   A second personal account is none of those. So Meta dropped it
   silently, the server logged nothing — because nothing arrived — and
   the dashboard honestly reported a healthy connection. No amount of
   fixing on this side could ever have produced a reply. That is worth
   stating plainly rather than quietly, because days were spent looking
   for a bug on the wrong side of the wire.

   WHAT THIS MODULE DOES

   Checks, against the real Graph API, everything that CAN be checked
   before the owner wastes another test:

     1. Is the stored token still valid, and when does it expire?
     2. Does it actually carry the permissions messaging needs?
     3. Is the app subscribed to the "messages" webhook field at the
        APP level, with our callback address?
     4. Is the Page or account subscribed to this app, with "messages"
        among its fields?

   And it always states the role requirement, because that is the one
   thing no API call can confirm and the one thing most likely to be
   wrong.

   Everything is returned in the owner's language, not Meta's. Each
   finding says what is wrong and what to do about it.
===================================================================== */

const GRAPH = () => process.env.META_GRAPH_BASE || 'https://graph.facebook.com';
/* See channels/meta-graph.js — one definition for every Meta call. */
const { graphVersion } = require('./meta-graph');
const V = graphVersion();

/* Nothing here may hang. This runs while someone waits on a page, and
   an unbounded fetch would turn a diagnosis into a spinner. */
const TIMEOUT_MS = 12000;

/* The permissions each channel genuinely needs in order to receive a
   message and send a reply. Checked against what the token actually
   carries, which is the only thing that counts — a permission added in
   the dashboard but never re-authorised is not on the token. */
const NEEDED_SCOPES = {
  messenger: ['pages_messaging'],
  instagram: ['instagram_manage_messages'],
  whatsapp: ['whatsapp_business_messaging'],
};

const LEVEL = { BLOCKER: 'blocker', WARNING: 'warning', OK: 'ok' };

function finding(level, title, detail, fix) {
  return { level, title, detail, fix: fix || null };
}

async function getJson(url, { token } = {}) {
  try {
    const r = await fetch(url, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = await r.json().catch(() => ({}));
    return { ok: r.ok, status: r.status, body };
  } catch (err) {
    return { ok: false, status: 0, body: {}, error: err.message };
  }
}

/* ---------------------------------------------------------------------
   1 & 2 — IS THE TOKEN ALIVE, AND DOES IT CARRY WHAT WE NEED?

   debug_token is the honest source for this. It reports validity, the
   expiry, the app the token belongs to, and the scopes actually granted
   — which is how a token that looks fine but cannot receive messages
   gets caught.
--------------------------------------------------------------------- */
async function checkToken({ channelId, accessToken, appId, appSecret }) {
  const out = [];
  if (!accessToken) {
    out.push(finding(LEVEL.BLOCKER,
      'This channel has no saved access token',
      'Nothing can be sent or received without one.',
      'Disconnect the channel here and connect it again.'));
    return out;
  }
  if (!appId || !appSecret) {
    out.push(finding(LEVEL.WARNING,
      'The token cannot be inspected',
      'This deployment has no Meta app id and secret set, so the token\'s validity and permissions '
      + 'cannot be confirmed.',
      'Set META_APP_ID and META_APP_SECRET on the server.'));
    return out;
  }

  const appToken = `${appId}|${appSecret}`;
  const r = await getJson(
    `${GRAPH()}/${V}/debug_token?input_token=${encodeURIComponent(accessToken)}`
    + `&access_token=${encodeURIComponent(appToken)}`);

  if (!r.ok) {
    const msg = (r.body && r.body.error && r.body.error.message) || r.error || `HTTP ${r.status}`;
    out.push(finding(LEVEL.WARNING,
      'Meta would not tell us about this token',
      msg,
      'If this says the app id or secret is wrong, correct META_APP_ID and META_APP_SECRET.'));
    return out;
  }

  const d = (r.body && r.body.data) || {};

  if (d.is_valid === false) {
    out.push(finding(LEVEL.BLOCKER,
      'The saved token is no longer valid',
      d.error && d.error.message
        ? `Meta says: ${d.error.message}`
        : 'Meta has rejected it. Tokens are invalidated when a password changes, when access is '
          + 'revoked, or when the person who granted it loses access to the Page.',
      'Reconnect this channel to store a fresh token.'));
    return out;
  }

  /* VALIDITY IS ONLY CLAIMED WHEN META EXPLICITLY SAYS SO.

     Treating "not reported as invalid" as valid is how a check ends up
     reassuring someone about a token that does not work. If the answer
     does not contain a clear yes, this says so rather than guessing. */
  if (d.is_valid !== true) {
    out.push(finding(LEVEL.WARNING,
      'Meta did not confirm the token is valid',
      'The reply did not contain a clear answer either way, so this cannot be treated as working.',
      'Run the check again. If it keeps saying this, reconnect the channel.'));
    return out;
  }

  out.push(finding(LEVEL.OK, 'The access token is valid', 'Meta accepts it.'));

  /* An expiry is not a fault, but an expiry that has nearly arrived is
     about to become one, and silently. */
  if (d.expires_at && Number(d.expires_at) > 0) {
    const when = new Date(Number(d.expires_at) * 1000);
    const days = Math.round((when - Date.now()) / 86400000);
    if (days <= 0) {
      out.push(finding(LEVEL.BLOCKER,
        'The token has expired',
        `It expired on ${when.toDateString()}.`,
        'Reconnect this channel.'));
    } else if (days <= 14) {
      out.push(finding(LEVEL.WARNING,
        `The token expires in ${days} day${days === 1 ? '' : 's'}`,
        `It stops working on ${when.toDateString()}, and replies will stop arriving with no other warning.`,
        'Reconnect this channel to get a long-lived token.'));
    }
  } else {
    out.push(finding(LEVEL.OK, 'The token does not expire', 'It will keep working.'));
  }

  /* The scopes actually on the token. A permission granted in the app
     dashboard but never re-authorised does not appear here, and that is
     precisely the case that looks fine and does not work. */
  const scopes = Array.isArray(d.scopes) ? d.scopes : [];
  const needed = NEEDED_SCOPES[channelId] || [];
  const missing = needed.filter(s => !scopes.includes(s));
  if (missing.length) {
    out.push(finding(LEVEL.BLOCKER,
      `The token is missing ${missing.join(' and ')}`,
      `Without ${missing.length === 1 ? 'that permission' : 'those permissions'} Meta will not let this `
      + 'app read or reply to messages on this account, however the connection looks here.',
      'Disconnect and reconnect the channel, and accept every permission the Meta screen asks for.'));
  } else if (needed.length) {
    out.push(finding(LEVEL.OK,
      'The token carries the messaging permissions',
      needed.join(', ') + ' — all present.'));
  }

  return out;
}

/* ---------------------------------------------------------------------
   3 — IS THE APP ITSELF SUBSCRIBED TO MESSAGE WEBHOOKS?

   Separate from the Page subscription, and routinely missed. Without an
   app-level subscription carrying the "messages" field and a callback
   address, Meta has nowhere to deliver to and never calls us.
--------------------------------------------------------------------- */
async function checkAppSubscription({ channelId, appId, appSecret, expectedCallback }) {
  const out = [];
  if (!appId || !appSecret) return out;

  const appToken = `${appId}|${appSecret}`;
  const r = await getJson(`${GRAPH()}/${V}/${appId}/subscriptions?access_token=${encodeURIComponent(appToken)}`);
  if (!r.ok) {
    const msg = (r.body && r.body.error && r.body.error.message) || r.error || `HTTP ${r.status}`;
    out.push(finding(LEVEL.WARNING,
      'The app\'s webhook settings could not be read',
      msg,
      null));
    return out;
  }

  /* Which Meta "object" carries this channel's messages. */
  const objectFor = { messenger: 'page', instagram: 'instagram', whatsapp: 'whatsapp_business_account' };
  const wanted = objectFor[channelId];
  const rows = Array.isArray(r.body && r.body.data) ? r.body.data : [];
  const row = rows.find(x => String(x.object) === wanted);

  if (!row) {
    out.push(finding(LEVEL.BLOCKER,
      `The Meta app is not subscribed to ${wanted} webhooks`,
      'Meta has no address to deliver this channel\'s messages to, so none are sent and nothing '
      + 'arrives here. This is set on the app itself, not on the Page.',
      `In the Meta app dashboard open Webhooks, choose "${wanted}", and subscribe with the callback `
      + `address ${expectedCallback || 'for this server'}.`));
    return out;
  }

  const fields = (row.fields || []).map(f => (typeof f === 'string' ? f : f.name));
  if (!fields.includes('messages')) {
    out.push(finding(LEVEL.BLOCKER,
      'The app is subscribed, but not to the "messages" field',
      `It is subscribed to: ${fields.join(', ') || 'nothing'}. Customer messages are delivered on the `
      + '"messages" field, so without it nothing arrives.',
      'In the Meta app dashboard open Webhooks and tick "messages" for this object.'));
  } else {
    out.push(finding(LEVEL.OK,
      `The app receives ${wanted} "messages" webhooks`,
      'Subscribed at the app level.'));
  }

  /* A callback pointing somewhere else — an old deployment, a tunnel
     that has since closed — looks identical to a broken integration. */
  if (expectedCallback && row.callback_url && !String(row.callback_url).startsWith(expectedCallback.split('/api/')[0])) {
    out.push(finding(LEVEL.WARNING,
      'Meta is delivering to a different address',
      `Meta sends this channel's messages to ${row.callback_url}, which is not this server. `
      + 'Messages are arriving somewhere else.',
      `Change the callback address in the Meta app dashboard to ${expectedCallback}.`));
  }

  if (row.active === false) {
    out.push(finding(LEVEL.BLOCKER,
      'The app\'s webhook subscription is switched off',
      'Meta will not deliver anything while it is inactive.',
      'Switch the subscription back on in the Meta app dashboard.'));
  }

  return out;
}

/* ---------------------------------------------------------------------
   4 — IS THIS PAGE OR ACCOUNT SUBSCRIBED TO THIS APP?

   The per-account half. We do this during connection, but a Page can be
   unsubscribed afterwards — by another tool, or by someone removing the
   app in Meta's settings — and the result is silence with a healthy
   looking connection here.
--------------------------------------------------------------------- */
async function checkAccountSubscription({ channelId, secrets }) {
  const out = [];
  const token = secrets.pageAccessToken || secrets.accessToken;
  const id = secrets.pageId || secrets.igId || secrets.wabaId;
  if (!token || !id) return out;

  const r = await getJson(`${GRAPH()}/${V}/${id}/subscribed_apps`, { token });
  if (!r.ok) {
    const msg = (r.body && r.body.error && r.body.error.message) || r.error || `HTTP ${r.status}`;
    out.push(finding(LEVEL.WARNING,
      'Could not confirm this account is subscribed',
      msg, null));
    return out;
  }

  const rows = Array.isArray(r.body && r.body.data) ? r.body.data : [];
  if (!rows.length) {
    out.push(finding(LEVEL.BLOCKER,
      'This account is not subscribed to the app any more',
      'The connection here looks healthy, but Meta is no longer forwarding this account\'s messages '
      + 'to this app. It usually means the app was removed from the account\'s settings in Meta.',
      'Disconnect this channel here and connect it again.'));
    return out;
  }

  const fields = rows.flatMap(x => (x.subscribed_fields || []).map(f => (typeof f === 'string' ? f : f.name)));
  if (fields.length && !fields.includes('messages')) {
    out.push(finding(LEVEL.BLOCKER,
      'This account is subscribed, but not for messages',
      `Subscribed fields: ${fields.join(', ')}.`,
      'Disconnect and reconnect this channel.'));
  } else {
    out.push(finding(LEVEL.OK, 'This account forwards its messages to the app', 'Subscribed.'));
  }

  return out;
}

/* ---------------------------------------------------------------------
   THE ONE THAT CANNOT BE DETECTED, AND MATTERS MOST
--------------------------------------------------------------------- */
function accessLevelNotice(channelId) {
  const extra = channelId === 'instagram'
    ? ' For Instagram the account must also be a professional account, connected to a Facebook Page, '
      + 'with "Allow Access to Messages" switched on under Settings, Messages and story replies, '
      + 'Message controls, Connected Tools.'
    : '';

  return finding(LEVEL.WARNING,
    'Can the account you are testing from actually reach you?',
    'Before App Review, a Meta app has Standard Access, and Meta states that Standard Access '
    + '"delivers notifications only from people with a role on your app, such as admins, developers '
    + 'and testers". Messaging from an ordinary second account therefore produces NO webhook at all: '
    + 'nothing reaches this server, nothing appears in the log, and the connection still looks '
    + 'healthy. Receiving messages from real customers needs Advanced Access, which needs App Review.'
    + extra,
    'To test now: add that account as a Tester in the Meta app dashboard under App Roles, accept the '
    + 'invitation from that account, then message again. To serve real customers: request Advanced '
    + 'Access for the messaging permission and submit the app for review.');
}

/* ---------------------------------------------------------------------
   THE WHOLE CHECK
--------------------------------------------------------------------- */
async function check({ channelId, secrets = {}, appId, appSecret, publicBackendUrl }) {
  const expectedCallback = publicBackendUrl
    ? `${String(publicBackendUrl).replace(/\/+$/, '')}/api/channels/meta/webhook`
    : null;

  const accessToken = secrets.pageAccessToken || secrets.accessToken;

  /* Run in parallel: three independent Graph reads, and a page waiting. */
  const [tok, app, acct] = await Promise.all([
    checkToken({ channelId, accessToken, appId, appSecret }),
    checkAppSubscription({ channelId, appId, appSecret, expectedCallback }),
    checkAccountSubscription({ channelId, secrets }),
  ]);

  const findings = [...tok, ...app, ...acct, accessLevelNotice(channelId)];

  const blockers = findings.filter(f => f.level === LEVEL.BLOCKER);
  return {
    channelId,
    /* "ready" means nothing we can check is wrong. It deliberately does
       NOT promise a message will arrive, because the access-level
       requirement above cannot be checked from here. */
    ready: blockers.length === 0,
    blockers: blockers.length,
    findings,
    callbackUrl: expectedCallback,
  };
}

module.exports = { check, LEVEL, NEEDED_SCOPES, _internals: { checkToken, checkAppSubscription, checkAccountSubscription, accessLevelNotice } };
