/* =====================================================================
   Shared base for Instagram DMs and Facebook Messenger.
   Both run on Meta's Messenger Platform with the same webhook shape and
   the same send endpoint — only the `object` field and the permissions
   differ. Writing this twice would mean fixing every bug twice.

   Filename starts with an underscore so the registry's directory scan
   skips it: it is a base, not a channel.
===================================================================== */
const crypto = require('crypto');
const { ChannelAdapter, createUniversalEvent } = require('../channel-adapter');

const GRAPH = () => process.env.META_GRAPH_BASE || 'https://graph.facebook.com';
/* One shared definition, overridable with META_GRAPH_VERSION, so a
   Graph version retirement is one env var and not eleven edits.
   See channels/meta-graph.js. */
const { graphVersion } = require('../meta-graph');
const V = graphVersion();

class MetaMessagingAdapter extends ChannelAdapter {
  /* Subclasses set these. */
  static get webhookObject() { throw new Error('subclass must set webhookObject'); }

  /* =====================================================================
     TWO WAYS TO BE CONNECTED, AND THE CONNECTION SAYS WHICH
     ---------------------------------------------------------------------
     An Instagram account connected with Instagram Login holds an
     INSTAGRAM user token, which works on graph.instagram.com and
     nowhere else. One connected through a Facebook Page holds a PAGE
     token, which works on graph.facebook.com and nowhere else. The
     same request to the wrong host fails with "Invalid OAuth access
     token", which reads as though the account were disconnected.

     Which one is written on the connection — `loginMethod` — rather
     than guessed from the shape of a token. A guess here would work
     for a year and then break for one customer, which is the worst
     kind of cleverness.

     An existing connection has no loginMethod, so everything below
     returns exactly what it always did and nothing is migrated.
  ===================================================================== */
  get viaInstagramLogin() {
    return !!(this.secrets && this.secrets.loginMethod === 'instagram');
  }

  /** The API host this connection's token actually works on. */
  graphBase() {
    /* Both hosts come from channels/meta-graph.js, which is the one
       place either is defined — see the note at the top of that file
       about eleven copies of a version string. */
    return this.viaInstagramLogin
      ? require('../meta-graph').instagramGraphBase()
      : GRAPH();
  }

  graphVersionForThis() {
    return this.viaInstagramLogin
      ? require('../meta-graph').instagramGraphVersion()
      : V;
  }

  /** The credential, whichever flow put it there. */
  token() {
    const s = this.secrets || {};
    return this.viaInstagramLogin
      ? (s.igUserToken || s.accessToken)
      : s.pageAccessToken;
  }

  /** The account a reply is sent from. */
  sendingAccountId() {
    const s = this.secrets || {};
    return this.viaInstagramLogin ? (s.igId || s.pageId) : s.pageId;
  }

  async authenticateDirectly() {
    const token = this.token();
    const accountId = this.sendingAccountId();
    if (!token || !accountId) return { ok: false, error: 'This channel has not been connected yet.' };
    try {
      /* An Instagram Login token asks /me — the token IS the account,
         and asking for an id it does not own is refused. A Page token
         names its Page, as before. */
      const target = this.viaInstagramLogin ? 'me' : accountId;
      const fields = this.viaInstagramLogin ? 'user_id,username,name' : 'name,username';
      const r = await fetch(`${this.graphBase()}/${this.graphVersionForThis()}/${target}?fields=${fields}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(15000),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        const m = data.error?.message || `Meta replied ${r.status}.`;
        return { ok: false, error: /expired|OAuth/i.test(m) ? m + ' — press Connect again to renew.' : m };
      }
      return { ok: true, details: { account: data.name, handle: data.username || null } };
    } catch (err) {
      return { ok: false, error: 'Could not reach Meta: ' + err.message };
    }
  }

  async provision() {
    return { ok: true, provisioned: [], details: { note: 'Meta linked the account during sign-in.' } };
  }

  /* Subscribes our app to the Page's message events. Without this the
     credentials work for sending but nothing ever arrives. */
  async registerWebhook() {
    const token = this.token();
    const accountId = this.sendingAccountId();
    if (!token || !accountId) return { ok: false, error: 'Missing account details.' };
    try {
      /* message_reactions is a Page field; the Instagram Login product
         does not offer it, and asking for a field a product does not
         have makes the whole subscription fail — so the account is
         subscribed to nothing and every message is silently dropped. */
      const form = new URLSearchParams({
        subscribed_fields: this.viaInstagramLogin
          ? 'messages,messaging_postbacks'
          : 'messages,messaging_postbacks,message_reactions',
      });
      const r = await fetch(`${this.graphBase()}/${this.graphVersionForThis()}/${accountId}/subscribed_apps`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
        signal: AbortSignal.timeout(20000),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) return { ok: false, error: data.error?.message || `Meta replied ${r.status}.` };
      return { ok: true, details: { subscribed: 'messages' } };
    } catch (err) {
      return { ok: false, error: 'Could not reach Meta: ' + err.message };
    }
  }

  async receiveEvent({ rawBody, headers = {}, query = {} }) {
    if (query['hub.mode'] === 'subscribe') {
      if (query['hub.verify_token'] && query['hub.verify_token'] === this.secrets.verifyToken) {
        return { ok: true, challengeResponse: String(query['hub.challenge'] ?? '') };
      }
      return { ok: false, status: 403, reason: 'Verify token did not match.' };
    }
    const secret = this.secrets.appSecret || process.env.META_APP_SECRET;
    const sig = headers['x-hub-signature-256'];

    /* AN UNSIGNED MESSAGE MUST NOT BE ACCEPTED.

       This verified only "if (secret && sig)", so a request with no
       signature header skipped the check entirely. Anyone who learned an
       agent id could post a fake customer message and the AI would
       answer it.

       The one legitimate exception is the app-level Meta webhook, which
       already verified the signature against the whole body before
       splitting it into single entries — re-checking a re-serialised
       fragment would always fail. It says so explicitly. */
    const preVerified = headers['x-signature-verified'] === 'platform';
    if (!preVerified && !sig) {
      return { ok: false, status: 401, reason: 'Unsigned request refused.' };
    }
    if (!preVerified && !secret) {
      return { ok: false, status: 503, reason: 'META_APP_SECRET is not set, so signatures cannot be checked.' };
    }
    if (!preVerified && secret && sig) {
      const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody));
      const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');
      const a = Buffer.from(expected), b = Buffer.from(String(sig));
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return { ok: false, status: 401, reason: 'Signature did not match.' };
      }
    }
    try {
      const parsed = JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody));
      if (parsed.object !== this.constructor.webhookObject) {
        return { ok: false, status: 400, reason: `Not a ${this.constructor.label} payload.` };
      }
      return { ok: true, parsed };
    } catch {
      return { ok: false, status: 400, reason: 'Malformed body.' };
    }
  }

  normalizeEvent({ parsed }) {
    /* Same rule as WhatsApp: the page id in the payload must be the one
       this connection is bound to. A signed payload proves it came from
       Meta, not that it was meant for this business. */
    const boundPageId = this.secrets && (this.secrets.pageId || this.secrets.igId);
    const out = [];
    for (const entry of parsed.entry || []) {
      if (boundPageId && entry.id && String(entry.id) !== String(boundPageId)) continue;
      for (const ev of entry.messaging || []) {
        // Our own outgoing messages echo back; answering them would
        // start the agent talking to itself.
        if (ev.message?.is_echo) continue;
        const from = ev.sender?.id;
        if (!from) continue;
        if (ev.read || ev.delivery) {
          out.push(createUniversalEvent({
            channel: this.constructor.id, type: 'receipt',
            conversationId: this.conversationIdFor(from), raw: ev,
          }));
          continue;
        }
        out.push(createUniversalEvent({
          channel: this.constructor.id,
          conversationId: this.conversationIdFor(from),
          text: ev.message?.text || ev.postback?.payload || '',
          sender: { id: from, handle: from },
          providerEventId: ev.message?.mid || `${from}:${ev.timestamp}`,
          metadata: { isPostback: !!ev.postback, hasAttachment: !!(ev.message?.attachments) },
          raw: ev,
        }));
      }
    }
    return out;
  }

  async authenticate() {
    /* A FIWANO CHANNEL IS CHECKED AT FIWANO, NOT AT META. See the note
       in sendMessage: there is no page token of ours to test, so the
       direct check would report a working channel as not connected. */
    const viaFiwano = this.secrets && this.secrets.fiwanoChannelId;
    if (viaFiwano) return this.authenticateViaFiwano(viaFiwano, this.constructor.label);
    return this.authenticateDirectly();
  }

  async sendMessage({ to, text }) {
    /* CONNECTED THROUGH FIWANO? THEN FIWANO SENDS IT.
       Fiwano holds the Meta credential for a channel connected its
       way, so there is no page token here to use. Without this the
       send would fail as "not connected" on a channel that is
       connected — just not directly. The recipient is the same
       platform-scoped id either way (a PSID for Messenger, an IGSID
       for Instagram), so it passes straight through. */
    const viaFiwano = this.secrets && this.secrets.fiwanoChannelId;
    if (viaFiwano) {
      const fiwano = require('../fiwano');
      const sent = await fiwano.sendText({ channelId: viaFiwano, recipient: to, text });
      return { ok: true, providerId: sent.providerId || null, via: 'fiwano' };
    }

    const token = this.token();
    const pageId = this.sendingAccountId();
    if (!token) throw new Error(`${this.constructor.label} is not connected.`);

    /* THE DOCUMENTED ENDPOINT IS /{PAGE-ID}/messages, NOT /me/messages.
       Meta's Send API reference gives
       POST /{PAGE-ID}/messages
       and states that Instagram uses the same endpoint and body, with
       the Instagram-scoped id as the recipient instead of a PSID.

       /me/messages happens to work while the token is a Page token,
       because /me then resolves to that Page. It stops working the
       moment the token is anything else — a user token, or a token for
       a different Page — and the failure is "(#100) No profile can be
       found", which reads like the CUSTOMER does not exist rather than
       like the wrong endpoint. Naming the Page explicitly removes a
       whole class of confusing failure, and matches the documentation.

       The stored page id is used when present, and /me only as a
       fallback for connections saved before it was recorded. */
    const target = pageId ? encodeURIComponent(pageId) : 'me';
    /* `messaging_type` is a Messenger Platform field. The Instagram
       Login messaging API does not document it and rejects unknown
       fields, so a reply sent with it never leaves — on the one route
       where the business has no Page to fall back on. */
    const body = this.viaInstagramLogin
      ? { recipient: { id: to }, message: { text: String(text).slice(0, 1000) } }
      : {
        recipient: { id: to },
        messaging_type: 'RESPONSE',
        message: { text: String(text).slice(0, 1000) },
      };
    const r = await fetch(`${this.graphBase()}/${this.graphVersionForThis()}/${target}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      const m = data.error?.message || `Meta replied ${r.status}.`;
      if (/24|outside.*window|policy/i.test(m)) {
        /* The window is 24 hours for an ordinary message, but Meta's
           Send API reference notes it can be up to 7 days when the
           conversation began from a Click-to-Messenger or
           Click-to-Direct advert. Saying a flat "24 hours" sent one
           owner looking for a fault that was not there. */
        throw new Error('Meta only allows a free reply within 24 hours of the person messaging you '
          + '(up to 7 days if they first wrote to you from a click-to-message advert). '
          + 'After that it will only deliver an approved message template.');
      }
      throw new Error(m);
    }
    return { ok: true, providerId: data.message_id || null };
  }

  async healthCheck() {
    const a = await this.authenticate();
    return { ok: a.ok, details: a.details, error: a.error, checkedAt: new Date().toISOString() };
  }
}

module.exports = MetaMessagingAdapter;
