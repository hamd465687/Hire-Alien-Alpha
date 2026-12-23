/* =====================================================================
   Telegram — the one channel with no approval queue at all.
   A bot token is issued instantly by messaging @BotFather. Worth
   recommending first to anyone who wants to see the thing working
   today rather than after Meta's review.
===================================================================== */
const crypto = require('crypto');
const { ChannelAdapter, createUniversalEvent } = require('../channel-adapter');

const API = (token) => `${process.env.TELEGRAM_API_BASE || 'https://api.telegram.org'}/bot${token}`;

class TelegramAdapter extends ChannelAdapter {
  static get id() { return 'telegram'; }
  static get label() { return 'Telegram'; }
  static get icon() { return '✈️'; }
  static get description() { return 'Answer messages sent to your Telegram bot. Works within minutes — no approval needed.'; }
  static get capabilities() { return { text: true, voice: false, actions: false }; }
  static get setup() {
    return {
      difficulty: 'easiest of the messaging apps',
      minutes: 3,
      needsApproval: false,
      steps: [
        'Open Telegram and search for @BotFather — the one with a blue tick.',
        'Send it the message: /newbot',
        'It asks for a name (anything) and a username (must end in "bot", e.g. tonys_pizza_bot).',
        'It replies with a long code. Copy that whole code.',
        'Paste it into the box below and press Connect. That is everything.',
      ],
    };
  }

  async authenticate() {
    const token = this.secrets.botToken;
    if (!token) return { ok: false, error: 'Paste your bot code from BotFather first.' };
    if (!/^\d+:[A-Za-z0-9_-]{30,}$/.test(token)) {
      return { ok: false, error: 'That does not look like a bot code. It should look like 123456789:AA... — copy the whole line from BotFather.' };
    }
    try {
      const r = await fetch(`${API(token)}/getMe`, { signal: AbortSignal.timeout(15000) });
      const d = await r.json().catch(() => ({}));
      if (!d.ok) return { ok: false, error: d.description || 'Telegram rejected that code. Ask BotFather for it again with /mybots.' };
      return { ok: true, details: { bot: d.result.username, name: d.result.first_name } };
    } catch (err) {
      return { ok: false, error: 'Could not reach Telegram: ' + err.message };
    }
  }

  async provision() {
    return { ok: true, provisioned: [], details: { note: 'BotFather already created the bot.' } };
  }

  /* Telegram lets us set a secret token it echoes on every delivery —
     cheap, and the only way to know a webhook call is really Telegram. */
  async registerWebhook({ publicUrl }) {
    const token = this.secrets.botToken;
    if (!publicUrl) return { ok: false, error: 'The agent has no public address yet — press Go Live first.' };
    const secretToken = this.secrets.webhookSecret || crypto.randomBytes(16).toString('hex');
    const url = publicUrl.replace(/\/$/, '') + '/channels/telegram/webhook';
    try {
      const r = await fetch(`${API(token)}/setWebhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, secret_token: secretToken, allowed_updates: ['message'], drop_pending_updates: true }),
        signal: AbortSignal.timeout(20000),
      });
      const d = await r.json().catch(() => ({}));
      if (!d.ok) return { ok: false, error: d.description || 'Telegram refused the address.' };
      return { ok: true, details: { deliversTo: url, webhookSecret: secretToken } };
    } catch (err) {
      return { ok: false, error: 'Could not reach Telegram: ' + err.message };
    }
  }

  async receiveEvent({ rawBody, headers = {} }) {
    const expected = this.secrets.webhookSecret;
    if (expected) {
      const got = headers['x-telegram-bot-api-secret-token'];
      const a = Buffer.from(String(expected)), b = Buffer.from(String(got || ''));
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return { ok: false, status: 401, reason: 'Secret token did not match.' };
      }
    }
    try {
      return { ok: true, parsed: JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody)) };
    } catch {
      return { ok: false, status: 400, reason: 'Malformed body.' };
    }
  }

  normalizeEvent({ parsed }) {
    const m = parsed.message;
    if (!m || !m.chat) return [];
    const from = m.from || {};
    return [createUniversalEvent({
      channel: this.constructor.id,
      conversationId: this.conversationIdFor(m.chat.id),
      text: m.text || '',
      sender: { id: String(m.chat.id), handle: from.username || null, name: [from.first_name, from.last_name].filter(Boolean).join(' ') || null },
      providerEventId: `tg_${parsed.update_id}`,
      metadata: { chatType: m.chat.type },
      raw: m,
    })];
  }

  async sendMessage({ to, text }) {
    const token = this.secrets.botToken;
    if (!token) throw new Error('Telegram is not connected.');
    const r = await fetch(`${API(token)}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: to, text: String(text).slice(0, 4096) }),
      signal: AbortSignal.timeout(20000),
    });
    const d = await r.json().catch(() => ({}));
    if (!d.ok) throw new Error(d.description || `Telegram replied ${r.status}.`);
    return { ok: true, providerId: d.result?.message_id ? String(d.result.message_id) : null };
  }

  async disconnect() {
    const token = this.secrets.botToken;
    if (!token) return { ok: true };
    try { await fetch(`${API(token)}/deleteWebhook`, { method: 'POST', signal: AbortSignal.timeout(10000) }); } catch {}
    return { ok: true };
  }

  async healthCheck() {
    const a = await this.authenticate();
    return { ok: a.ok, details: a.details, error: a.error, checkedAt: new Date().toISOString() };
  }
}
module.exports = TelegramAdapter;
