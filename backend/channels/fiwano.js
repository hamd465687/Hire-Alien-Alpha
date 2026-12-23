/* =====================================================================
   fiwano.js — WhatsApp, Instagram and Messenger without your own Meta app
   ---------------------------------------------------------------------
   WHY THIS EXISTS, AND WHAT IT DOES NOT REPLACE

   Going live on Meta directly needs Business Verification, App Review
   for Advanced Access, a Data Use Checkup, a Data Protection Assessment
   and — for WhatsApp — Tech Provider status. That is weeks of waiting on
   other people before the first customer can be onboarded.

   Fiwano is a verified Meta Tech Provider that holds its own approved
   Meta app, so a business connects its own WhatsApp, Instagram or
   Messenger account through Fiwano's consent flow and messages arrive
   here immediately. No Meta app of ours, no App Review, no verification.

   THIS IS ADDED ALONGSIDE THE DIRECT META PATH, NOT INSTEAD OF IT, and
   that is deliberate rather than indecisive. Routing every customer's
   channels through one third party's single Meta app means that if that
   app is ever restricted — for anything any customer on their platform
   does — every one of OUR customers loses WhatsApp, Instagram and
   Messenger at the same moment, with no way for us to fix it. Keeping
   the direct route working is the difference between a bad afternoon
   and losing the product.

   EVERYTHING BELOW FOLLOWS FIWANO'S PUBLISHED CONTRACT EXACTLY.
   Base URL, header name, paths, field names, the signature scheme and
   the response deadline are all taken from their OpenAPI document and
   documentation rather than inferred:

     base            https://fiwano.com/api/v1
     auth            X-API-Key: mip_live_...      (no CORS; server only)
     send            POST /messages/send
                       { channel_id, recipient, text }
     connect         POST /channels/setup-url
                       { channel_type, redirect_uri }
                     POST /channels/exchange-code
                       { code, webhook_url, webhook_secret, webhook_events }
     whitelist       POST /redirects
     list            GET  /channels, GET /subscriptions
     webhook sig     X-Webhook-Signature: sha256=<hex>
                     HMAC-SHA256 over the RAW BODY ONLY, keyed with the
                     channel's webhook_secret, compared in constant time
     deadline        2xx within 5 seconds, then 7 retries over ~12 min
     dedupe          on data.message_id
===================================================================== */

const crypto = require('crypto');

/* Overridable so tests can point at a faithful mock. */
function apiBase() {
  return (process.env.FIWANO_API_BASE || 'https://fiwano.com/api/v1').replace(/\/+$/, '');
}

function apiKey() {
  /* Trimmed, and unwrapped. A value pasted into a hosting dashboard
     arrives with spaces, a newline, or surrounding quotes more often
     than not, and every one of those fails looking like a wrong key
     rather than a stray character. */
  return String(process.env.FIWANO_API_KEY || '')
    .trim()
    .replace(/^["']|["']$/g, '')
    .trim();
}

function isConfigured() {
  return !!apiKey();
}

/* WHAT KEY IS ACTUALLY IN USE, safe to show the owner.
   -------------------------------------------------------------------
   "Paste the key" is useless advice to somebody who has pasted it.
   What they need to know is whether the server can see it, and whether
   it is the one they think. This gives the shape without the secret:
   the prefix, the length, and the last four characters — enough to
   confirm a match against the dashboard they copied it from, and
   enough to catch the common failures, which are a half-copied value
   and a key saved without redeploying.

   The key itself is never returned anywhere. */
function keyFingerprint() {
  const k = apiKey();
  if (!k) return { present: false };
  const prefix = (k.match(/^([a-z]+_[a-z]+_)/i) || [])[1] || k.slice(0, 4);
  return {
    present: true,
    prefix,
    length: k.length,
    endsWith: k.length >= 4 ? k.slice(-4) : null,
    /* A value pasted with a quote or a newline around it is a real and
       invisible cause of a refused key. */
    /* Tested against the TRIMMED raw value: quotes usually sit inside
       the stray whitespace, so testing the raw string missed them. */
    looksWrapped: /^["']|["']$/.test(String(process.env.FIWANO_API_KEY || '').trim()),
    hadSurroundingSpace: (process.env.FIWANO_API_KEY || '') !== k,
  };
}

/* Fiwano's channel_type values. Note "facebook", not "messenger" — our
   own channel is called messenger, and mapping it wrongly would produce
   a setup URL for the wrong product with no obvious error. */
const CHANNEL_TYPE = {
  whatsapp: 'whatsapp',
  instagram: 'instagram',
  messenger: 'facebook',
};

/* And back again, for an incoming webhook. */
const OUR_CHANNEL = {
  whatsapp: 'whatsapp',
  instagram: 'instagram',
  facebook: 'messenger',
};

/* Nothing here may hang: a customer is waiting on a page, or a message
   is waiting on a reply. */
const TIMEOUT_MS = 20000;

async function call(path, { method = 'GET', body } = {}) {
  if (!isConfigured()) {
    const err = new Error(
      'Fiwano is not set up on this deployment. Add FIWANO_API_KEY in your hosting '
      + 'environment, then redeploy — a key saved without a redeploy is not picked up.');
    err.code = 'fiwano_unconfigured';
    throw err;
  }

  let res;
  try {
    res = await fetch(`${apiBase()}${path}`, {
      method,
      headers: {
        'X-API-Key': apiKey(),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    const e = new Error(`Could not reach Fiwano: ${err.message}`);
    e.code = 'fiwano_unreachable';
    throw e;
  }

  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    /* THE TWO REFUSALS THAT ARE ABOUT THE ACCOUNT, NOT THE REQUEST, and
       which would otherwise read as a mysterious failure to the owner.

       402 — no active subscription.
       409 with code no_free_slot — every channel slot of that type is
       already used. This one matters more than it looks: Fiwano's plans
       include a fixed number of channel slots, so onboarding the Nth
       business needs the Nth slot. A plan that fits three customers
       stops the fourth from connecting at all. */
    if (res.status === 402) {
      const e = new Error(
        'Fiwano says this account has no active subscription, so no channel can be connected. '
        + 'Check the plan on fiwano.com.');
      e.code = 'fiwano_no_subscription';
      e.status = 402;
      throw e;
    }
    const detailCode = data && data.detail && data.detail.code;
    if (res.status === 409 && detailCode === 'no_free_slot') {
      const e = new Error(
        'Every Fiwano channel slot of this type is already in use, so this business cannot be '
        + 'connected until you add more slots to your Fiwano plan.');
      e.code = 'fiwano_no_free_slot';
      e.status = 409;
      throw e;
    }

    const detail = (data && (data.error || data.message
      || (data.detail && (data.detail.message || data.detail)))) || `HTTP ${res.status}`;
    const e = new Error(`Fiwano refused that: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);
    e.code = 'fiwano_error';
    e.status = res.status;
    throw e;
  }

  return data;
}

/* ---------------------------------------------------------------------
   CONNECTING A BUSINESS'S OWN ACCOUNT
--------------------------------------------------------------------- */

/* Fiwano only issues a setup URL for a redirect address that has been
   whitelisted first, so this is idempotent: it adds ours if it is not
   already there. Doing it on demand means a change of domain does not
   need anyone to remember this step. */
/* WHITELISTING OUR RETURN ADDRESS.
   ---------------------------------------------------------------------
   Their spec, verbatim:

     POST /redirects   body { uri_pattern }   -> 201 { id, uri_pattern }
     GET  /redirects                          -> { redirects: [
                                                    { id, uri_pattern,
                                                      created_at } ] }

   This sent { redirect_uri } and read back r.redirect_uri, neither of
   which exists. Fiwano answered with a validation error naming the
   field it wanted — "uri_pattern: Field required" — and connecting
   failed for a live, paid account.

   The field names here are now taken from their published schema and
   held in place by a conformance test, because this was the third
   field-name guess in this file to reach a customer. Guessing a
   vendor's field names is not a small mistake: it fails only in
   production, where their API is the one answering. */
async function ensureRedirect(redirectUri) {
  /* Their spec requires HTTPS for a redirect pattern, and says to
     prefer an exact URI. Checked here so the reason is ours and plain,
     rather than arriving as a validation error about a field name. */
  const loopback = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i.test(redirectUri);
  if (!/^https:\/\//i.test(redirectUri) && !loopback) {
    /* Loopback is exempt, and only loopback. A real Fiwano would
       refuse http either way, but a loopback address can only ever be
       a local test against a stand-in — and refusing it would make
       every end-to-end test of this integration impossible, which is
       how the rest of this file's bugs stayed hidden. */
    const e = new Error(
      `Fiwano only accepts an HTTPS return address, and this deployment's is ${redirectUri}. `
      + 'Deploy behind HTTPS, or set PUBLIC_BACKEND_URL to the https:// address of this site.');
    e.code = 'fiwano_redirect_not_https';
    throw e;
  }
  if (redirectUri.length > 500) {
    const e = new Error('The return address is longer than the 500 characters Fiwano allows.');
    e.code = 'fiwano_redirect_too_long';
    throw e;
  }

  /* Already whitelisted? An exact match counts, and so does a wildcard
     pattern that covers us — their spec allows wildcards in the path,
     the query, or as a whole left-most hostname label, so an operator
     may have registered one by hand. Re-adding an address that is
     already covered is harmless but noisy. */
  const existing = await call('/redirects').catch(() => null);
  const list = (existing && existing.redirects) || [];
  if (Array.isArray(list) && list.some(r => redirectCovers(r && r.uri_pattern, redirectUri))) {
    return { ok: true, added: false };
  }

  const created = await call('/redirects', {
    method: 'POST',
    body: { uri_pattern: redirectUri },
  });
  return { ok: true, added: true, id: (created && created.id) || null };
}

/* Does a registered pattern cover the address we will actually return
   to? Exact first, then their documented wildcard forms. */
function redirectCovers(pattern, uri) {
  if (!pattern || !uri) return false;
  if (pattern === uri) return true;
  if (!pattern.includes('*')) return false;

  /* Translate their wildcard into a regular expression, escaping
     everything else so a dot in a hostname cannot match any character. */
  const rx = new RegExp('^' + pattern
    .split('*')
    .map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('[^/]*' /* a wildcard does not cross a path separator */)
    + '$');
  if (rx.test(uri)) return true;

  /* A trailing /* is commonly meant to cover everything beneath it,
     which the per-segment rule above would not match. */
  if (pattern.endsWith('/*')) {
    const prefix = pattern.slice(0, -1);
    return uri.startsWith(prefix);
  }
  return false;
}

async function setupUrl({ channelId, redirectUri, redirectPattern }) {
  const channel_type = CHANNEL_TYPE[channelId];
  if (!channel_type) throw new Error(`Fiwano does not carry the "${channelId}" channel.`);

  /* WHITELIST A PATTERN, NOT EVERY SINGLE RETURN ADDRESS.
     The return address now carries a one-time ?state= nonce, so
     registering it exactly would add a new entry to their redirect
     list on every connection — unbounded growth, and certain to hit a
     limit eventually. Their spec allows a wildcard in the query, so
     one pattern covers every flow.

     If they refuse the pattern, the exact address is registered
     instead: that still works, and a refused pattern must not stop a
     business connecting. */
  const pattern = redirectPattern || redirectUri;
  try {
    await ensureRedirect(pattern);
  } catch (err) {
    if (pattern === redirectUri) throw err;
    console.warn(`[fiwano] the redirect pattern ${pattern} was refused (${err.message}); `
      + 'registering the exact address for this connection instead.');
    await ensureRedirect(redirectUri);
  }

  const out = await call('/channels/setup-url', {
    method: 'POST',
    body: { channel_type, redirect_uri: redirectUri },
  });

  if (!out || !out.setup_url) throw new Error('Fiwano did not return a setup address.');
  return { setupUrl: out.setup_url, sessionId: out.session_id, expiresAt: out.expires_at };
}

/* The code is one-time and expires after five minutes, so this is
   called the moment the customer comes back. */
async function exchangeCode({ code, webhookUrl, webhookSecret, events }) {
  /* Their schema: webhook_url max 500, webhook_secret max 64. A secret
     over the limit is refused, and because it is returned only on this
     call a refused exchange loses it for good. */
  if (webhookUrl && String(webhookUrl).length > 500) {
    throw new Error('The webhook address is longer than the 500 characters Fiwano allows.');
  }
  if (webhookSecret && String(webhookSecret).length > 64) {
    throw new Error('The webhook secret is longer than the 64 characters Fiwano allows.');
  }

  const out = await call('/channels/exchange-code', {
    method: 'POST',
    body: {
      code,
      ...(webhookUrl ? { webhook_url: webhookUrl } : {}),
      ...(webhookSecret ? { webhook_secret: webhookSecret } : {}),
      /* Only what we act on. Delivery receipts and echoes would be
         answered 200 and ignored, which is pointless traffic on a free
         instance. */
      webhook_events: events || ['message.received'],
    },
  });

  if (!out || !out.channel_id) throw new Error('Fiwano did not return a channel id.');

  /* RECONNECTING AN ACCOUNT THEY ALREADY HOLD.
     ------------------------------------------------------------------
     Their documentation: "If the Meta account is already one of your
     channels, the existing channel_id is returned. In that case, the
     secret is kept and webhook_secret is null."

     So on a reconnect they go on signing with the OLD secret. Storing
     the new one we just generated would mean every webhook from that
     channel failed verification — the customer writes in, the message
     is discarded as unproven, and nobody answers. Silent and total,
     and it would hit on any reconnection, which is exactly what an
     owner does while getting set up.

     The documented remedy is PATCH, which is atomic and returns the
     secret only on the call that changes it. So our secret is forced
     into effect rather than assumed. */
  let effectiveSecret = out.webhook_secret || null;

  if (!effectiveSecret && webhookSecret) {
    try {
      const patched = await call(`/channels/${encodeURIComponent(out.channel_id)}`, {
        method: 'PATCH',
        body: {
          webhook_url: webhookUrl,
          webhook_secret: webhookSecret,
          webhook_events: events || ['message.received'],
        },
      });
      effectiveSecret = (patched && patched.webhook_secret) || webhookSecret;
    } catch (err) {
      /* Worth being loud about: the channel exists and will receive
         messages, but we would not be able to prove they are real. */
      const e = new Error(
        'This Meta account is already connected in Fiwano, and the webhook secret could not be '
        + `reset (${err.message}). Messages would arrive unverifiable. Disconnect the channel `
        + 'inside Fiwano, then press Connect again.');
      e.code = 'fiwano_secret_not_reset';
      throw e;
    }
  }

  return {
    channelId: out.channel_id,
    channelType: out.channel_type,
    /* Returned ONLY on the call that set it, and never again — so if it
       is not stored now it cannot be recovered, and every webhook from
       this channel would be unverifiable. */
    webhookSecret: effectiveSecret || webhookSecret || null,
    reconnected: !out.webhook_secret,
  };
}

async function listChannels() {
  const out = await call('/channels');
  const rows = (out && (out.channels || out.data)) || [];

  /* NORMALISED HERE, ONCE.
     Their fields are snake_case (channel_id, channel_type). Handing
     those straight to the rest of the code invites exactly the fault
     this caused when written: a reader looking for channelId finds
     undefined, matches nothing, and reports every healthy channel as
     disconnected — which reads like the business revoked permission. */
  return rows.map(r => ({
    /* THEIR FIELD HERE IS `id`, NOT `channel_id`.
       Their schema uses channel_id on exchange-code's response but
       plain `id` on ChannelOut from GET /channels. Reading only
       channel_id matched nothing, so every healthy channel was
       reported as "no longer connected at Fiwano" — which would have
       sent an owner reconnecting, costing a paid slot to fix nothing.
       Both names are accepted, because the two endpoints really do
       differ. */
    channelId: r.id || r.channel_id || r.channelId || null,
    channel: OUR_CHANNEL[r.channel_type] || r.channel_type || null,
    fiwanoChannelType: r.channel_type || null,
    name: r.name || r.display_name || null,
    identifier: r.identifier || r.phone_number || r.username || null,
    status: r.status || null,
    raw: r,
  }));
}

async function subscription() {
  return call('/subscriptions');
}

/* =====================================================================
   READING THEIR SUBSCRIPTION REPLY — against the published schema
   ---------------------------------------------------------------------
   This exists because a guess at the shape blocked a paying customer.

   An owner bought the $12 Starter plan and was told "your plan has no
   free channel slots". It had slots. The reply was being read as if
   available_slots were a flat map of channel to a number:

       Object.values(slots).reduce((a, b) => a + (Number(b) || 0), 0)

   It is not. Their OpenAPI spec defines available_slots as
   channel type -> { total, starter, pro }, so each value is an OBJECT.
   Number({...}) is NaN, the `|| 0` turned every channel into zero, and
   the sum came out zero — "no slots" on a plan that had them. The same
   guess invented a `plan` field that does not exist either, which is
   why the message read "(current plan)".

   The lesson is in the structure below, not just the arithmetic: this
   parser reports whether it UNDERSTOOD the reply, and the caller must
   not block a connection on a reply it did not understand. Fiwano
   itself returns 409 no_free_slot when a slot is genuinely missing,
   and that answer is authoritative. Ours never should have been.

   From their schema (GET /subscriptions -> SubscriptionsResponse):
     subscriptions[]   { id, status, source, tier, expires_at,
                         auto_renew, assigned_channels }
     total             integer
     active_total      integer   — active subscriptions
     available_slots   { <channel_type>: { total, starter, pro } }
                       described as FREE active slots, not used counts
===================================================================== */
function summariseSubscription(raw) {
  const out = {
    understood: false,
    tier: null,
    status: null,
    activeTotal: null,
    freeByChannel: {},     // our channel name -> free slots
    totalFree: null,
    expiresAt: null,
  };
  if (!raw || typeof raw !== 'object') return out;

  const subs = Array.isArray(raw.subscriptions) ? raw.subscriptions : [];

  /* The subscription that can actually carry a channel. */
  const active = subs.find(s => String(s.status || '').toLowerCase() === 'active') || subs[0] || null;
  if (active) {
    out.tier = active.tier || null;
    out.status = active.status || null;
    out.expiresAt = active.expires_at || null;
  }
  if (typeof raw.active_total === 'number') out.activeTotal = raw.active_total;

  /* available_slots: channel type -> { total, starter, pro }. `total`
     is the free active slots for that channel type. A plain number is
     accepted too, in case they ever simplify it. */
  const slots = raw.available_slots;
  if (slots && typeof slots === 'object' && !Array.isArray(slots)) {
    let sum = 0;
    let readAny = false;

    for (const [theirType, value] of Object.entries(slots)) {
      const ours = OUR_CHANNEL[theirType] || theirType;
      let free = null;

      if (typeof value === 'number') {
        free = value;
      } else if (value && typeof value === 'object') {
        /* `total` is the one to use. The per-tier numbers break it down
           and would double-count if added to it. */
        if (typeof value.total === 'number') free = value.total;
        else {
          const tiers = ['starter', 'pro'].map(t => value[t]).filter(v => typeof v === 'number');
          if (tiers.length) free = tiers.reduce((a, b) => a + b, 0);
        }
      }

      if (typeof free === 'number' && Number.isFinite(free)) {
        out.freeByChannel[ours] = free;
        sum += free;
        readAny = true;
      }
    }

    if (readAny) {
      out.totalFree = sum;
      out.understood = true;
    }
  }

  /* A reply with subscriptions but no readable slot numbers is still
     partly understood — enough to name the tier, not enough to judge
     capacity. understood stays false so nothing blocks on it. */
  return out;
}

/* Re-point an existing channel's webhook, using their documented
   PATCH. This is what repairs a channel that was given an address
   which turned out to redirect — without disconnecting and
   reconnecting, which on a slot-based plan costs money. */
async function setWebhook(channelId, { webhookUrl, webhookSecret, events }) {
  const body = { webhook_url: webhookUrl };
  if (webhookSecret) body.webhook_secret = webhookSecret;
  if (events) body.webhook_events = events;

  const out = await call(`/channels/${encodeURIComponent(channelId)}`, { method: 'PATCH', body });
  return {
    ok: true,
    webhookUrl: (out && out.webhook_url) || webhookUrl,
    /* Returned only on the call that changed it. */
    webhookSecret: (out && out.webhook_secret) || null,
  };
}

async function disconnect(channelId) {
  return call(`/channels/${encodeURIComponent(channelId)}`, { method: 'DELETE' });
}

/* ---------------------------------------------------------------------
   SENDING THE REPLY
--------------------------------------------------------------------- */
async function sendText({ channelId, recipient, text }) {
  /* Their schema: recipient max 100 characters, text at least 1. A
     blank reply would be refused as a validation error that reads like
     a fault in the connection rather than an empty answer. */
  const to = String(recipient == null ? '' : recipient).trim().replace(/^\+/, '');
  const body = String(text == null ? '' : text);
  if (!to) {
    const e = new Error('There was no recipient to reply to.');
    e.code = 'fiwano_no_recipient';
    throw e;
  }
  if (to.length > 100) {
    const e = new Error('That recipient id is longer than Fiwano accepts.');
    e.code = 'fiwano_recipient_too_long';
    throw e;
  }
  if (!body.trim()) {
    const e = new Error('Your AI produced an empty answer, so there was nothing to send.');
    e.code = 'fiwano_empty_text';
    throw e;
  }

  const out = await call('/messages/send', {
    method: 'POST',
    body: {
      channel_id: channelId,
      /* Their contract: a phone number WITHOUT a plus for WhatsApp, an
         IGSID for Instagram, a PSID for Messenger — which is exactly
         what the webhook gave us in data.from, so it is passed straight
         back rather than reformatted. Stripping a leading + is the one
         correction, because a stored number often carries one. */
      recipient: to,
      text: body,
    },
  });

  /* A 200 with success:false is still a failure, and treating it as
     delivered is how a reply gets lost silently. */
  if (!out || out.success !== true) {
    const why = (out && (out.error || out.error_code)) || 'Fiwano did not confirm the send.';
    const e = new Error(String(why));
    e.code = 'fiwano_send_refused';
    throw e;
  }

  return { ok: true, providerId: out.message_id || null, status: out.status || 'sent' };
}

/* ---------------------------------------------------------------------
   RECEIVING — AND PROVING IT CAME FROM FIWANO
--------------------------------------------------------------------- */

/**
 * Verifies X-Webhook-Signature against the RAW body.
 *
 * The raw bytes matter. Parsing the JSON and re-serialising it changes
 * spacing and key order, so the digest never matches and every genuine
 * webhook is rejected — a failure that looks exactly like a wrong
 * secret. This is the same trap the Meta webhook has.
 */
function verifySignature({ rawBody, header, secret }) {
  if (!secret) return { ok: false, reason: 'no webhook secret is stored for this channel' };
  if (!header) return { ok: false, reason: 'the request carried no X-Webhook-Signature' };

  const prefix = 'sha256=';
  const value = String(header);
  if (!value.startsWith(prefix)) return { ok: false, reason: 'the signature is not in the sha256=<hex> form' };

  const received = Buffer.from(value.slice(prefix.length), 'utf-8');
  const expected = Buffer.from(
    crypto.createHmac('sha256', secret)
      .update(Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody)))
      .digest('hex'),
    'utf-8');

  if (received.length !== expected.length) return { ok: false, reason: 'the signature did not match' };
  if (!crypto.timingSafeEqual(received, expected)) return { ok: false, reason: 'the signature did not match' };
  return { ok: true };
}

/**
 * Turns a Fiwano webhook into the same shape every other channel
 * produces, so one delivery path serves all of them and a Fiwano
 * message gets the same documents, the same CRM record and the same
 * reply logic as a direct Meta one.
 */
function parseInbound(payload) {
  if (!payload || payload.event !== 'message.received') return null;

  const d = payload.data || {};
  const channel = OUR_CHANNEL[String(payload.channel_type || '').toLowerCase()];
  if (!channel) return null;

  /* Only text is answered. An image or a document arrives as its own
     type with no text, and replying to it as though it were a question
     would produce nonsense. */
  const text = typeof d.text === 'string' ? d.text : '';
  if (!text.trim()) return null;

  return {
    channel,
    fiwanoChannelId: payload.channel_id,
    /* The idempotency key their documentation names. A slow reply is
       retried up to seven times, so the same message WILL arrive more
       than once and must only be answered once. */
    messageId: d.message_id || null,
    text,
    sender: {
      id: d.from || null,
      handle: d.from || null,
      /* Always null on Instagram and Messenger, by their contract. */
      name: d.from_name || null,
    },
    conversationId: `${channel}:${d.from || 'unknown'}`,
    at: payload.timestamp || new Date().toISOString(),
  };
}

module.exports = {
  isConfigured,
  keyFingerprint,
  summariseSubscription,
  apiBase,
  CHANNEL_TYPE,
  OUR_CHANNEL,
  ensureRedirect,
  setupUrl,
  exchangeCode,
  listChannels,
  setWebhook,
  subscription,
  disconnect,
  sendText,
  verifySignature,
  parseInbound,
};

/* =====================================================================
   WHY META REFUSED TO DELIVER A REPLY
   ---------------------------------------------------------------------
   This exists because of a real, and badly mishandled, case. A
   customer messaged a business, the AI answered, the reply was sent —
   and Fiwano's log showed:

       Meta API: (#131031) Business Account locked:
       Business account has been locked.

   The product's own activity log said only "the reply could not be
   delivered", repeating Meta's sentence back. An owner reading that
   has no idea whether it is their fault, our fault, something to wait
   out, or something to appeal. It is in fact a restriction on their
   Meta account that no amount of retrying or reconnecting will fix,
   and the only way forward is to look at Account Quality and appeal.

   Nothing here is guessed: each code is Meta's own, and each note says
   what the owner can actually do. A code we do not recognise is passed
   through verbatim rather than dressed up as something we understood.
===================================================================== */
const META_SEND_ERRORS = {
  131031: {
    what: 'Meta has locked this business\'s WhatsApp account, so it cannot send anything.',
    why: 'Either an enforcement action — spam reports, blocks, prohibited content, a misleading '
       + 'business identity — or Meta being unable to verify the business\'s details.',
    fix: 'This cannot be fixed by retrying or reconnecting. In Meta Business Suite open '
       + 'Account Quality for this WhatsApp account: if a violation is listed, use "Request '
       + 'review" and explain how customers opted in. If nothing is listed, check that the '
       + 'business name, address and category match everywhere, then open a case with Meta '
       + 'support. Appeals usually take one to two days.',
    terminal: true,
  },
  131047: {
    what: 'Meta would not deliver the reply because too long has passed since the customer wrote in.',
    why: 'A business may reply freely for 24 hours after a customer\'s message (up to 7 days if '
       + 'they arrived from a click-to-message advert). After that only an approved template '
       + 'may be sent.',
    fix: 'Nothing is broken. The customer can message again to reopen the window.',
    terminal: true,
  },
  131026: {
    what: 'Meta could not deliver the message to that number.',
    why: 'The number may not have WhatsApp, may be unable to receive this kind of message, or '
       + 'may have been entered wrongly.',
    fix: 'Check the number. If the customer did write in from it, they may have since blocked '
       + 'the business.',
    terminal: true,
  },
  131042: {
    what: 'Meta refused the message because of a billing problem on the business\'s account.',
    why: 'Meta charges per conversation and needs a working payment method.',
    fix: 'Add or fix the payment method in Meta Business Suite under Billing & payments.',
    terminal: true,
  },
  133010: {
    what: 'This WhatsApp number is not registered for sending.',
    why: 'The number was added but never finished registration with Meta.',
    fix: 'Finish the number\'s setup in WhatsApp Manager, then press Connect again.',
    terminal: true,
  },
  368: {
    what: 'Meta has temporarily blocked this account for a policy reason.',
    why: 'Usually repeated reports or blocks from the people being messaged.',
    fix: 'Check Account Quality in Meta Business Suite. A temporary block lifts on its own, but '
       + 'the cause will bring it back.',
    terminal: false,
  },
  131051: {
    what: 'Meta would not accept this kind of message on this channel.',
    why: 'The message type is not supported here.',
    fix: 'If this keeps happening, tell me what the AI was trying to send.',
    terminal: true,
  },
  10: {
    what: 'Meta refused the reply because this app is not the one handling these conversations.',
    why: 'On Instagram and Messenger the account must have Fiwano as its Default routing app. If '
       + 'another app has "Take control of conversations" on — or somebody is working the chats '
       + 'in Meta Business Suite, the Page inbox or Meta AI — messages arrive but replies fail.',
    fix: 'In Meta Business Suite, open this account\'s messaging settings and make Fiwano the '
       + 'default routing app.',
    terminal: true,
  },
};

/* Turns Fiwano's message.failed payload into something an owner can
   act on. Their shape: data.error is always present; data.errors is an
   array of Meta details with code and title, present only when Meta
   caused the failure. */
function explainSendFailure({ error, errors } = {}) {
  const first = Array.isArray(errors) && errors.length ? errors[0] : null;
  const code = first && (first.code !== undefined ? Number(first.code) : null);
  const known = code !== null && META_SEND_ERRORS[code];

  if (known) {
    return {
      code,
      title: first.title || known.what,
      what: known.what,
      why: known.why,
      fix: known.fix,
      terminal: known.terminal,
      fromMeta: true,
    };
  }

  /* Unknown, or not Meta's. Passed through rather than paraphrased —
     inventing an explanation is how an owner ends up chasing the wrong
     thing. */
  return {
    code: code !== null ? code : null,
    title: (first && first.title) || error || 'The reply could not be delivered.',
    what: (first && (first.message || first.title)) || error || 'The reply could not be delivered.',
    why: null,
    fix: code !== null
      ? `This is Meta error ${code}. Searching that code with "WhatsApp Cloud API" finds Meta's `
        + 'own description of it.'
      : null,
    terminal: true,
    fromMeta: !!first,
  };
}

/* Fiwano's delivery-status events, normalised. Returns null for
   anything that is not a terminal failure, because a "sent" or "read"
   notice needs no action and logging every one would bury the ones
   that do. */
function parseStatus(payload) {
  if (!payload || payload.event !== 'message.failed') return null;
  const d = payload.data || {};
  return {
    event: payload.event,
    channel: OUR_CHANNEL[String(payload.channel_type || '').toLowerCase()] || payload.channel_type,
    fiwanoChannelId: payload.channel_id,
    messageId: d.message_id || null,
    recipient: d.recipient || null,
    explanation: explainSendFailure(d),
    at: payload.timestamp || new Date().toISOString(),
  };
}

module.exports.explainSendFailure = explainSendFailure;
module.exports.parseStatus = parseStatus;
module.exports.META_SEND_ERRORS = META_SEND_ERRORS;
