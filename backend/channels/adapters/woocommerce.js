/* =====================================================================
   WooCommerce — same shape as Shopify, different signature scheme and
   different auth. Kept separate rather than shoehorned into a shared
   "commerce" base: they diverge more than they overlap, and a shared
   base built on two examples usually fits neither.
===================================================================== */
const crypto = require('crypto');
const { ChannelAdapter, createUniversalEvent } = require('../channel-adapter');

class WooCommerceAdapter extends ChannelAdapter {
  static get id() { return 'woocommerce'; }
  static get label() { return 'WooCommerce'; }
  static get icon() { return '🛒'; }
  static get description() { return 'Your AI employee sees new WooCommerce orders and can flag the ones needing attention.'; }
  static get capabilities() { return { text: false, voice: false, actions: true }; }
  static get setup() {
    return {
      difficulty: 'a few clicks in WordPress',
      minutes: 6,
      needsApproval: false,
      steps: [
        'In WordPress admin: WooCommerce → Settings → Advanced → REST API.',
        'Press "Add key". Description: Hire Alien. Permissions: Read/Write.',
        'Press Generate. It shows a Consumer key and Consumer secret ONCE — copy both now.',
        'Paste them below along with your store address.',
        'Press Connect. Your store must be reachable over https for orders to arrive.',
      ],
    };
  }

  base() {
    const url = String(this.secrets.storeUrl || '').replace(/\/$/, '');
    return `${url}/wp-json/wc/v3`;
  }
  auth() {
    return Buffer.from(`${this.secrets.consumerKey}:${this.secrets.consumerSecret}`).toString('base64');
  }

  async authenticate() {
    const { storeUrl, consumerKey, consumerSecret } = this.secrets;
    if (!storeUrl || !consumerKey || !consumerSecret) return { ok: false, error: 'Enter your store address, consumer key and consumer secret.' };
    if (!/^https:\/\//i.test(storeUrl)) {
      return { ok: false, error: 'The store address must start with https:// — WooCommerce will not send orders over an insecure connection.' };
    }
    try {
      const r = await fetch(`${this.base()}/system_status`, {
        headers: { Authorization: `Basic ${this.auth()}` }, signal: AbortSignal.timeout(15000),
      });
      if (!r.ok) return { ok: false, error: r.status === 401 ? 'WooCommerce rejected those keys. Check they are Read/Write.' : `Your store replied ${r.status}.` };
      const d = await r.json().catch(() => ({}));
      return { ok: true, details: { store: d.settings?.title || storeUrl, currency: d.settings?.currency } };
    } catch (err) {
      return { ok: false, error: 'Could not reach your store: ' + err.message };
    }
  }

  async provision() {
    return { ok: true, provisioned: [], details: { note: 'Nothing to create — the store already exists.' } };
  }

  async registerWebhook({ publicUrl }) {
    if (!publicUrl) return { ok: false, error: 'No public address for your store to deliver to.' };
    const address = publicUrl.replace(/\/$/, '') + '/channels/woocommerce/webhook';
    const secret = this.secrets.webhookSecret || crypto.randomBytes(16).toString('hex');
    try {
      const r = await fetch(`${this.base()}/webhooks`, {
        method: 'POST',
        headers: { Authorization: `Basic ${this.auth()}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Hire Alien orders', topic: 'order.created', delivery_url: address, secret, status: 'active' }),
        signal: AbortSignal.timeout(20000),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) return { ok: false, error: d.message || `Your store replied ${r.status}.` };
      return { ok: true, details: { deliversTo: address, webhookSecret: secret } };
    } catch (err) {
      return { ok: false, error: 'Could not reach your store: ' + err.message };
    }
  }

  async receiveEvent({ rawBody, headers = {} }) {
    const secret = this.secrets.webhookSecret;
    const sig = headers['x-wc-webhook-signature'];
    if (secret && sig) {
      const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody));
      const expected = crypto.createHmac('sha256', secret).update(body).digest('base64');
      const a = Buffer.from(expected), b = Buffer.from(String(sig));
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return { ok: false, status: 401, reason: 'WooCommerce signature did not match.' };
      }
    }
    try {
      return { ok: true, parsed: JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody)) };
    } catch {
      return { ok: false, status: 400, reason: 'Malformed body.' };
    }
  }

  normalizeEvent({ parsed, headers = {} }) {
    const items = (parsed.line_items || []).map(li => `${li.quantity}× ${li.name}`).join(', ');
    const b = parsed.billing || {};
    return [createUniversalEvent({
      channel: this.constructor.id, type: 'order',
      conversationId: this.conversationIdFor(parsed.id || 'unknown'),
      text: `WooCommerce order #${parsed.number || parsed.id}: ${items}. Total ${parsed.total || '?'} ${parsed.currency || ''}.`,
      sender: { id: String(parsed.customer_id || parsed.id), name: `${b.first_name || ''} ${b.last_name || ''}`.trim() || null, handle: b.email || null },
      providerEventId: headers['x-wc-webhook-delivery-id'] || `woo_${parsed.id}`,
      metadata: { orderNumber: parsed.number, total: parsed.total, currency: parsed.currency, status: parsed.status },
      raw: parsed,
    })];
  }

  async sendMessage({ text, inReplyTo }) {
    return this.executeAction({ action: 'note', text, event: inReplyTo });
  }

  async executeAction({ action, text, event }) {
    if (action !== 'note') return { ok: false, reason: `WooCommerce adapter cannot do "${action}".` };
    const orderId = event?.raw?.id;
    if (!orderId) return { ok: false, reason: 'No order to attach a note to.' };
    try {
      const r = await fetch(`${this.base()}/orders/${orderId}/notes`, {
        method: 'POST',
        headers: { Authorization: `Basic ${this.auth()}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: String(text).slice(0, 5000), customer_note: false }),
        signal: AbortSignal.timeout(20000),
      });
      if (!r.ok) return { ok: false, reason: `Your store replied ${r.status}.` };
      return { ok: true, providerId: String(orderId) };
    } catch (err) {
      return { ok: false, reason: err.message };
    }
  }

  async healthCheck() {
    const a = await this.authenticate();
    return { ok: a.ok, details: a.details, error: a.error, checkedAt: new Date().toISOString() };
  }
}
module.exports = WooCommerceAdapter;
