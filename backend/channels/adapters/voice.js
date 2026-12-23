/* =====================================================================
   Voice — Twilio.
   The odd one out: a caller is waiting in silence, so every failure
   must produce a spoken sentence fast. The router's normal path still
   applies, but sendMessage returns TwiML for the open HTTP request
   rather than pushing a message anywhere.
===================================================================== */
const crypto = require('crypto');
const { ChannelAdapter, createUniversalEvent } = require('../channel-adapter');

const BASE = () => process.env.TWILIO_API_BASE || 'https://api.twilio.com';

class VoiceAdapter extends ChannelAdapter {
  static get id() { return 'voice'; }
  static get label() { return 'Phone calls'; }
  static get icon() { return '📞'; }
  static get description() { return 'Answer real phone calls. Your AI employee listens and replies out loud.'; }
  static get capabilities() { return { text: false, voice: true, actions: false }; }
  static get setup() {
    return {
      difficulty: 'needs a phone number you pay for',
      minutes: 10,
      needsApproval: false,
      approvalNote: 'A phone number is a purchase from a carrier, so no button can conjure one. Some countries also require address documents before they will sell you a number.',
      steps: [
        'Go to twilio.com and make a free account. They give you trial credit.',
        'On the Twilio home page, copy the two values shown: Account SID and Auth Token.',
        'Paste both into the boxes below.',
        'Press Connect. We will show you the numbers on your account — or let you buy one.',
        'Pick a number and we point it at your AI employee automatically.',
      ],
    };
  }

  auth() {
    const { accountSid, authToken } = this.secrets;
    return Buffer.from(`${accountSid}:${authToken}`).toString('base64');
  }

  async authenticate() {
    const { accountSid, authToken } = this.secrets;
    if (!accountSid || !authToken) return { ok: false, error: 'Paste your Twilio SID and Auth Token first.' };
    if (!/^AC[0-9a-fA-F]{32}$/.test(accountSid)) {
      return { ok: false, error: 'That Account SID looks wrong — it should start with AC and be 34 characters.' };
    }
    try {
      const r = await fetch(`${BASE()}/2010-04-01/Accounts/${accountSid}.json`, {
        headers: { Authorization: `Basic ${this.auth()}` }, signal: AbortSignal.timeout(15000),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) return { ok: false, error: r.status === 401 ? 'Twilio rejected those details. Check you copied the Auth Token, not the API key.' : (d.message || `Twilio replied ${r.status}.`) };
      return { ok: true, details: { account: d.friendly_name, status: d.status } };
    } catch (err) {
      return { ok: false, error: 'Could not reach Twilio: ' + err.message };
    }
  }

  async provision() {
    const { accountSid } = this.secrets;
    try {
      const r = await fetch(`${BASE()}/2010-04-01/Accounts/${accountSid}/IncomingPhoneNumbers.json?PageSize=50`, {
        headers: { Authorization: `Basic ${this.auth()}` }, signal: AbortSignal.timeout(15000),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) return { ok: false, error: d.message || `Twilio replied ${r.status}.` };
      const numbers = (d.incoming_phone_numbers || [])
        .filter(n => n.capabilities?.voice)
        .map(n => ({ sid: n.sid, number: n.phone_number, name: n.friendly_name }));
      return {
        ok: true,
        provisioned: numbers.length ? ['existing numbers'] : [],
        details: {
          numbers,
          note: numbers.length ? null : 'No voice numbers on this account yet — buy one and we will configure it.',
        },
      };
    } catch (err) {
      return { ok: false, error: 'Could not reach Twilio: ' + err.message };
    }
  }

  async registerWebhook({ publicUrl }) {
    const { accountSid, numberSid } = this.secrets;
    /* Connecting and choosing a number are two steps, not one. Failing
       the whole connection because no number was picked yet meant the
       credentials could never be saved — so the number list could never
       be fetched, so a number could never be picked. A deadlock. */
    if (!numberSid) {
      return {
        ok: true,
        details: { note: 'Twilio account verified. Choose which number should ring your AI employee.' },
        needsNumber: true,
      };
    }
    if (!publicUrl) return { ok: false, error: 'No public address to send calls to.' };
    const voiceUrl = publicUrl.replace(/\/$/, '') + `/api/voice/incoming/${this.config.agentId}`;
    try {
      const form = new URLSearchParams({ VoiceUrl: voiceUrl, VoiceMethod: 'POST' });
      const r = await fetch(`${BASE()}/2010-04-01/Accounts/${accountSid}/IncomingPhoneNumbers/${numberSid}.json`, {
        method: 'POST',
        headers: { Authorization: `Basic ${this.auth()}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(), signal: AbortSignal.timeout(20000),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) return { ok: false, error: d.message || `Twilio replied ${r.status}.` };
      return { ok: true, details: { number: d.phone_number, deliversTo: voiceUrl } };
    } catch (err) {
      return { ok: false, error: 'Could not reach Twilio: ' + err.message };
    }
  }

  /* Twilio signs with the full URL plus sorted POST parameters — a
     different scheme from every other channel here, which is exactly
     why each adapter owns its own verification. */
  async receiveEvent({ rawBody, headers = {}, fullUrl }) {
    const token = this.secrets.authToken;
    const sig = headers['x-twilio-signature'];
    const params = new URLSearchParams(Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody));
    const parsed = Object.fromEntries(params);

    if (token && sig && fullUrl) {
      let data = fullUrl;
      for (const key of Object.keys(parsed).sort()) data += key + parsed[key];
      const expected = crypto.createHmac('sha1', token).update(Buffer.from(data, 'utf8')).digest('base64');
      const a = Buffer.from(expected), b = Buffer.from(String(sig));
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return { ok: false, status: 403, reason: 'Twilio signature did not match.' };
      }
    }
    return { ok: true, parsed };
  }

  normalizeEvent({ parsed }) {
    const from = parsed.From || 'unknown';
    return [createUniversalEvent({
      channel: this.constructor.id, type: 'call',
      conversationId: this.conversationIdFor(parsed.CallSid || from),
      text: parsed.SpeechResult || '',
      sender: { id: from, handle: from },
      providerEventId: parsed.CallSid ? `${parsed.CallSid}:${parsed.SequenceNumber || '0'}` : null,
      metadata: { callSid: parsed.CallSid, confidence: parsed.Confidence },
      raw: parsed,
    })];
  }

  /* The caller is holding an open request, so the reply is TwiML
     returned inline rather than a new API call. */
  async sendMessage({ text }) {
    const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return {
      ok: true, inline: true, contentType: 'text/xml',
      body: `<?xml version="1.0" encoding="UTF-8"?><Response><Say>${esc(text)}</Say></Response>`,
    };
  }

  async healthCheck() {
    const a = await this.authenticate();
    return { ok: a.ok, details: a.details, error: a.error, checkedAt: new Date().toISOString() };
  }
}
module.exports = VoiceAdapter;
