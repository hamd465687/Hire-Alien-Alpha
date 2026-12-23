/* =====================================================================
   WhatsApp — Meta Cloud API, connected by Embedded Signup.
   Wraps the onboarding and routing that were already built and tested;
   this file only puts them behind the common adapter contract.
===================================================================== */
const crypto = require('crypto');
const { ChannelAdapter, createUniversalEvent } = require('../channel-adapter');

const GRAPH = () => process.env.META_GRAPH_BASE || 'https://graph.facebook.com';
/* One shared definition, overridable with META_GRAPH_VERSION, so a
   Graph version retirement is one env var and not eleven edits.
   See channels/meta-graph.js. */
const { graphVersion } = require('../meta-graph');
const V = graphVersion();

class WhatsAppAdapter extends ChannelAdapter {
  static get id() { return 'whatsapp'; }
  static get label() { return 'WhatsApp'; }
  static get icon() { return '💬'; }
  static get description() {
    return 'Answer messages sent to your WhatsApp business number, day and night.';
  }
  static get capabilities() { return { text: true, voice: false, actions: false }; }
  static get setup() {
    return {
      difficulty: 'one button, then a wait',
      minutes: 5,
      needsApproval: true,
      approvalNote: 'Meta must verify your business before real customers can message you. That takes days to a few weeks and nothing can speed it up. You can test on a free number straight away.',
      steps: [
        'Press Connect WhatsApp. A Facebook window opens.',
        'Log in with the Facebook account that owns your business.',
        'Choose your business, then choose the phone number to use.',
        'Close the window. We do the rest — you never see a key or a token.',
        'Open the app on your computer, press Start, then Go Live.',
      ],
    };
  }

  async authenticate() {
    /* A FIWANO CHANNEL IS CHECKED AT FIWANO, NOT AT META.
       It holds no token of ours, so the token test below would call it
       "not connected yet" on a channel that is working — and the owner
       would go looking for a fault that is not there, or reconnect and
       burn another subscription slot. */
    const viaFiwano = this.secrets && this.secrets.fiwanoChannelId;
    if (viaFiwano) return this.authenticateViaFiwano(viaFiwano, 'WhatsApp');

    const { accessToken, phoneNumberId } = this.secrets;
    if (!accessToken || !phoneNumberId) {
      return { ok: false, error: 'WhatsApp has not been connected yet.' };
    }
    try {
      const r = await fetch(`${GRAPH()}/${V}/${phoneNumberId}?fields=display_phone_number,verified_name,quality_rating`, {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(15000),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        const m = data.error?.message || `Meta replied ${r.status}.`;
        if (/expired|OAuth|malformed/i.test(m)) {
          return { ok: false, error: m + ' — the connection needs renewing. Press Connect again.' };
        }
        return { ok: false, error: m };
      }
      return { ok: true, details: { number: data.display_phone_number, business: data.verified_name, quality: data.quality_rating } };
    } catch (err) {
      return { ok: false, error: 'Could not reach Meta: ' + err.message };
    }
  }

  async provision() {
    // Embedded Signup creates the account and number; nothing to make.
    return { ok: true, provisioned: [], details: { note: 'Meta created the account during sign-up.' } };
  }

  /* Tells Meta to deliver THIS business's messages straight to the
     agent's own machine rather than to our server. That is what keeps
     customer conversations off our infrastructure entirely. */
  async registerWebhook({ publicUrl }) {
    const { accessToken, wabaId, verifyToken } = this.secrets;
    if (!publicUrl) return { ok: false, error: 'The agent has no public address yet — press Go Live first.' };
    if (!wabaId || !verifyToken) return { ok: false, error: 'Missing WhatsApp account details.' };

    const callbackUrl = publicUrl.replace(/\/$/, '') + '/whatsapp/webhook';
    try {
      const r = await fetch(`${GRAPH()}/${V}/${wabaId}/subscribed_apps`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          override_callback_uri: callbackUrl,
          verify_token: verifyToken,
          // v4 requires account_update; a partial subscription looks
          // connected and silently never delivers.
          subscribed_fields: ['messages', 'account_update', 'message_template_status_update', 'phone_number_quality_update'],
        }),
        signal: AbortSignal.timeout(20000),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        const m = data.error?.message || `Meta replied ${r.status}.`;
        return { ok: false, error: /callback|verify|url/i.test(m)
          ? m + ' — Meta could not reach your computer. Check the agent is running with Go Live on.'
          : m };
      }
      return { ok: true, details: { deliversTo: callbackUrl } };
    } catch (err) {
      return { ok: false, error: 'Could not reach Meta: ' + err.message };
    }
  }

  async receiveEvent({ rawBody, headers = {}, query = {} }) {
    // Meta's one-time handshake, which must echo the challenge as raw text.
    if (query['hub.mode'] === 'subscribe') {
      if (query['hub.verify_token'] && query['hub.verify_token'] === this.secrets.verifyToken) {
        return { ok: true, challengeResponse: String(query['hub.challenge'] ?? '') };
      }
      return { ok: false, status: 403, reason: 'Verify token did not match.' };
    }

    // Meta signs the raw body with the app secret.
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
      if (parsed.object !== 'whatsapp_business_account') {
        return { ok: false, status: 400, reason: 'Not a WhatsApp payload.' };
      }
      return { ok: true, parsed };
    } catch {
      return { ok: false, status: 400, reason: 'Malformed body.' };
    }
  }

  normalizeEvent({ parsed }) {
    const out = [];
    /* The number this connection is actually bound to. Every message in
       the payload must have arrived on IT — see the check below. */
    const boundPhoneId = this.secrets && this.secrets.phoneNumberId;

    for (const entry of parsed.entry || []) {
      for (const change of entry.changes || []) {
        const value = change.value || {};

        /* WHOSE MESSAGE IS THIS?

           Meta puts the receiving phone number id in the payload. It
           must match the one this connection was set up with.

           Without this check, a payload naming ANOTHER business's phone
           id, posted to this agent's webhook, was answered by THIS
           agent — a cross-tenant routing hole. The signature only
           proves the payload came from Meta; it does not prove it was
           meant for this business. */
        const payloadPhoneId = value.metadata && value.metadata.phone_number_id;
        if (boundPhoneId && payloadPhoneId && String(payloadPhoneId) !== String(boundPhoneId)) {
          continue;   // not ours — drop it silently rather than answer it
        }
        // Delivery receipts are not messages; the router discards them.
        for (const s of value.statuses || []) {
          out.push(createUniversalEvent({
            channel: this.constructor.id, type: 'status',
            conversationId: this.conversationIdFor(s.recipient_id || 'unknown'),
            providerEventId: s.id, metadata: { status: s.status }, raw: s,
          }));
        }
        for (const m of value.messages || []) {
          const profile = (value.contacts || [])[0]?.profile || {};
          out.push(createUniversalEvent({
            channel: this.constructor.id,
            conversationId: this.conversationIdFor(m.from),
            text: m.type === 'text' ? (m.text?.body || '') : '',
            sender: { id: m.from, handle: m.from, name: profile.name || null },
            providerEventId: m.id,
            metadata: { messageType: m.type, unsupported: m.type !== 'text' },
            raw: m,
          }));
        }
      }
    }
    return out;
  }

  async sendMessage({ to, text }) {
    /* CONNECTED THROUGH FIWANO? THEN FIWANO SENDS IT.
       A channel connected through Fiwano has no Meta token of ours at
       all — Fiwano holds it. Without this, every outbound message on
       such a channel would fail with "WhatsApp is not connected",
       which is both wrong and misleading: it IS connected, just not
       directly. Checked first because there is no token to fall back
       on. */
    const viaFiwano = this.secrets && this.secrets.fiwanoChannelId;
    if (viaFiwano) {
      const fiwano = require('../fiwano');
      const sent = await fiwano.sendText({ channelId: viaFiwano, recipient: to, text });
      return { ok: true, providerId: sent.providerId || null, via: 'fiwano' };
    }

    const { accessToken, phoneNumberId } = this.secrets;
    if (!accessToken || !phoneNumberId) throw new Error('WhatsApp is not connected.');
    const r = await fetch(`${GRAPH()}/${V}/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'text', text: { body: String(text).slice(0, 4000) } }),
      signal: AbortSignal.timeout(20000),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      const m = data.error?.message || `Meta replied ${r.status}.`;
      if (/24 hour|re-?engagement|template/i.test(m)) {
        throw new Error('WhatsApp only allows a free reply within 24 hours of the customer writing to you.');
      }
      throw new Error(m);
    }
    return { ok: true, providerId: data.messages?.[0]?.id || null };
  }

  async healthCheck() {
    const a = await this.authenticate();
    return { ok: a.ok, details: a.details, error: a.error, checkedAt: new Date().toISOString() };
  }
}

module.exports = WhatsAppAdapter;
