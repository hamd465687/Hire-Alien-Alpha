/* =====================================================================
   Website chat — the only channel needing nobody's approval.
   The customer pastes one line into their site and it works. No OAuth,
   no verification queue, no phone number to buy.
===================================================================== */
const { ChannelAdapter, createUniversalEvent } = require('../channel-adapter');

class WebsiteAdapter extends ChannelAdapter {
  static get id() { return 'website'; }
  static get label() { return 'Website chat'; }
  static get icon() { return '💻'; }
  static get description() {
    return 'A chat bubble in the corner of your own website. Answers visitors instantly.';
  }
  static get capabilities() { return { text: true, voice: false, actions: false }; }
  static get setup() {
    return {
      difficulty: 'easiest',
      minutes: 2,
      needsApproval: false,
      steps: [
        'Press Connect below — there is nothing to sign up for.',
        'Copy the single line of code we show you.',
        'Paste it into your website just before the closing </body> tag. It is the same place a Google Analytics tag goes.',
        'Save your site and refresh it. A chat button appears in the corner.',
      ],
    };
  }

  async authenticate() {
    // Nothing to authenticate — the agent id in the snippet is the key.
    return { ok: true, details: { note: 'No account needed for website chat.' } };
  }

  async provision() {
    const agentId = this.config.agentId;
    if (!agentId) return { ok: false, error: 'This channel is not bound to an agent yet.' };
    const base = this.config.cdnBase || 'https://cdn.hirealien.com';
    return {
      ok: true,
      provisioned: ['snippet'],
      details: {
        snippet:
`<script src="${base}/hirealien.js"
  data-agent-id="${agentId}"
  defer></script>`,
      },
    };
  }

  async registerWebhook() {
    // The browser talks to us directly; there is no third party to tell.
    return { ok: true, details: { note: 'No webhook needed — the widget calls us directly.' } };
  }

  /* The widget posts here over HTTPS with the agent id. There is no
     provider signature to check, so the agent id is validated upstream
     against the tenant binding before this is ever reached. */
  async receiveEvent({ rawBody }) {
    try {
      const parsed = JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody));
      if (!parsed || typeof parsed.message !== 'string') {
        return { ok: false, status: 400, reason: 'A message is required.' };
      }
      if (parsed.message.length > 4000) {
        return { ok: false, status: 400, reason: 'That message is too long.' };
      }
      return { ok: true, parsed };
    } catch {
      return { ok: false, status: 400, reason: 'Malformed body.' };
    }
  }

  normalizeEvent({ parsed }) {
    const visitor = parsed.visitorId || 'anonymous';
    return [createUniversalEvent({
      channel: this.constructor.id,
      conversationId: this.conversationIdFor(visitor),
      text: parsed.message,
      sender: { id: visitor, name: parsed.visitorName || null },
      providerEventId: parsed.clientMessageId || null,
      metadata: { pageUrl: parsed.pageUrl || null },
      raw: parsed,
    })];
  }

  /* The widget is waiting on the HTTP response, so the reply travels
     back up the same request rather than being pushed anywhere. */
  async sendMessage({ text }) {
    return { ok: true, inline: true, text };
  }

  async healthCheck() {
    return { ok: true, details: { note: 'Website chat has no external service to be down.' } };
  }
}

module.exports = WebsiteAdapter;
