/* =====================================================================
   channel-adapter.js — the contract every channel implements
   ---------------------------------------------------------------------
   The point of this file is that the Agent Runtime never learns what a
   channel is. It receives a UniversalEvent and returns a reply. Whether
   that came from WhatsApp, a phone call, or a Shopify order is the
   adapter's problem, not the agent's.

   The test of whether this architecture is real is simple: can a new
   channel be added by writing one file and touching nothing else? There
   is a test that does exactly that (test/adapter-architecture.test.js),
   because an abstraction nobody has tried to extend is only a guess.

   WHY AN ABSTRACT BASE RATHER THAN DUCK TYPING
   A channel that silently lacks sendMessage() fails at the worst
   possible moment — mid-conversation with a real customer. Extending
   this class means a missing method throws the moment the adapter is
   registered, at startup, where it is cheap to notice.
===================================================================== */

/* ---------------------------------------------------------------------
   THE UNIVERSAL EVENT
   Every channel collapses to this shape. Anything channel-specific
   lives in `raw`, which the runtime never reads — it exists so an
   adapter can send a reply back down the same route it arrived on.
--------------------------------------------------------------------- */
function createUniversalEvent({
  channel,
  tenantId,
  agentId,
  conversationId,
  direction = 'inbound',
  type = 'message',
  text = '',
  sender = {},
  attachments = [],
  metadata = {},
  raw = null,
  providerEventId = null,
  receivedAt = null,
}) {
  if (!channel) throw new Error('UniversalEvent requires a channel.');
  if (!conversationId) throw new Error('UniversalEvent requires a conversationId.');

  return {
    schemaVersion: 1,
    channel,                 // 'whatsapp' | 'voice' | 'website' | ...
    tenantId: tenantId || null,
    agentId: agentId || null,
    conversationId,          // stable per person per channel
    direction,               // 'inbound' | 'outbound'
    type,                    // 'message' | 'event' | 'order' | 'call'
    text: String(text || ''),
    sender: {
      id: sender.id || null,
      name: sender.name || null,
      handle: sender.handle || null,
    },
    attachments,
    metadata,
    providerEventId,         // used to discard provider retries
    receivedAt: receivedAt || new Date().toISOString(),
    raw,                     // never read by the runtime
  };
}

/* ---------------------------------------------------------------------
   THE ADAPTER CONTRACT
--------------------------------------------------------------------- */
class ChannelAdapter {
  /**
   * @param {object} ctx
   *   ctx.config      the tenant's stored settings for this channel
   *   ctx.secrets     decrypted credentials; never logged, never returned
   *   ctx.log         (message, level) => void
   */
  constructor(ctx = {}) {
    if (new.target === ChannelAdapter) {
      throw new Error('ChannelAdapter is a contract, not a channel. Extend it.');
    }
    this.config = ctx.config || {};
    this.secrets = ctx.secrets || {};
    this.log = ctx.log || (() => {});

    // Fail at registration, not mid-conversation.
    for (const m of ChannelAdapter.REQUIRED) {
      if (typeof this[m] !== 'function') {
        throw new Error(`${new.target.name} is missing ${m}() — every channel must implement it.`);
      }
    }
  }

  /* Identity — set by each adapter as static fields. */
  static get id() { throw new Error('An adapter must declare a static id.'); }
  static get label() { return this.id; }

  /* What the customer must do, in plain words. Rendered directly in the
     dashboard, so it is written for someone who has never opened a
     developer console. */
  static get setup() {
    return { difficulty: 'unknown', minutes: null, needsApproval: false, steps: [] };
  }

  /* =====================================================================
     DISCONNECTING HAS TO REACH FIWANO, OR THE SLOT IS GONE FOR GOOD
     ---------------------------------------------------------------------
     THE OWNER'S REPORT: a wrongly connected account could not be
     removed, and the Fiwano slots did not come back.

     No adapter had a disconnect() that told Fiwano. The route that
     removes a channel calls `adapter.disconnect()` if it exists, and
     for every Fiwano-backed channel there was none — so our side
     forgot the channel and Fiwano went on holding it.

     It lives on the BASE class rather than on each channel because
     the rule has nothing to do with which channel it is: anything
     holding a fiwanoChannelId holds a Fiwano slot. Written once here,
     WhatsApp, Messenger and Instagram are all covered, and so is the
     next channel somebody adds. An adapter that needs to do more on
     disconnect overrides this and calls super.disconnect(). A Starter plan has very few slots: two
     wrong connections and the business cannot connect the right one at
     all, with nothing on screen explaining why.

     Fiwano frees the slot when the channel is deleted, so deleting it
     is what this does. Best effort, deliberately: if Fiwano cannot be
     reached, the owner must still be able to disconnect on our side —
     being stuck is worse than a slot that needs tidying up by hand,
     and the caller logs the failure where the owner can see it.
  ===================================================================== */
  async disconnect() {
    const viaFiwano = this.secrets && this.secrets.fiwanoChannelId;
    if (!viaFiwano) return { ok: true, released: false };

    /* channel-adapter.js sits in channels/, so fiwano.js is beside it —
       not one level up. The path was correct in the adapter this moved
       from and wrong here, which a require only finds out at the
       moment it runs. */
    const fiwano = require('./fiwano');
    await fiwano.disconnect(viaFiwano);
    return { ok: true, released: true, channelId: viaFiwano };
  }

  /* --- the nine required methods --- */

  /** Confirm the supplied credentials genuinely work. */
  async authenticate() { throw new Error('not implemented'); }

  /** CHECK A CHANNEL THAT WAS CONNECTED THROUGH FIWANO.
   *
   *  Fiwano is a Meta Tech Provider holding its own approved Meta app,
   *  so a channel connected its way carries no token of ours. The only
   *  party who can say whether it is still live is Fiwano, and the
   *  question it answers is "is this channel still on my list".
   *
   *  Shared here rather than duplicated in each adapter, because this
   *  is identical for WhatsApp, Instagram and Messenger — the whole
   *  point of the provider route.
   */
  async authenticateViaFiwano(fiwanoChannelId, label = 'This channel') {
    const fiwano = require('./fiwano');
    if (!fiwano.isConfigured()) {
      return {
        ok: false,
        error: `${label} was connected through Fiwano, but this platform no longer has a Fiwano key, `
          + 'so it cannot send or receive. Restore FIWANO_API_KEY, or connect the channel directly to Meta.',
      };
    }
    try {
      const channels = await fiwano.listChannels();
      const mine = (channels || []).find(c => c.channelId === fiwanoChannelId);
      if (!mine) {
        /* Gone at their end — the business revoked it on Meta, or the
           subscription lapsed and the slot was released. Either way it
           will silently stop working, so it must not read as healthy. */
        return {
          ok: false,
          error: `${label} is no longer connected at Fiwano. The business may have removed `
            + 'permission on Meta, or the subscription slot was released. Press Connect again.',
        };
      }
      return {
        ok: true,
        details: {
          connectedVia: 'fiwano',
          fiwanoChannelId,
          displayName: mine.name || null,
          displayIdentifier: mine.identifier || null,
        },
      };
    } catch (err) {
      /* Fiwano being unreachable is not the same as the channel being
         broken, and reporting it as disconnected would send the owner
         reconnecting — which costs a slot — over somebody else's
         outage. */
      return {
        ok: false,
        transient: true,
        error: `Could not reach Fiwano to check ${label}: ${err.message}. `
          + 'The connection itself is probably fine; this is worth rechecking shortly.',
      };
    }
  }

  /** Open whatever the channel needs kept open. Many are stateless. */
  async connect() { return { ok: true, stateless: true }; }

  /** Create anything the customer lacks — a number, a sender, a page
      subscription. Returns what was created so it can be shown back. */
  async provision() { return { ok: true, provisioned: [] }; }

  /** Point the provider at the address where events should arrive. */
  async registerWebhook() { throw new Error('not implemented'); }

  /** Verify an inbound request is genuinely from the provider.
      Returns { ok, reason } — never throws on hostile input. */
  async receiveEvent() { throw new Error('not implemented'); }

  /** Convert a provider payload into UniversalEvent[]. One payload may
      carry several messages, so this always returns an array. */
  normalizeEvent() { throw new Error('not implemented'); }

  /** Send a reply in the channel's own format. */
  async sendMessage() { throw new Error('not implemented'); }

  /** Do something beyond replying — refund, book, tag an order. */
  async executeAction() { return { ok: false, reason: 'This channel supports no actions.' }; }

  /** Is this connection actually working right now? */
  async healthCheck() { return { ok: true, checkedAt: new Date().toISOString() }; }

  /* --- helpers every adapter may use --- */

  /** A conversation id that is stable for one person on one channel. */
  conversationIdFor(handle) {
    return `${this.constructor.id}:${handle}`;
  }

  redact(s) {
    return String(s == null ? '' : s)
      .replace(/EAA[A-Za-z0-9_-]{10,}/g, '[token]')
      .replace(/sk-[A-Za-z0-9_-]{10,}/g, '[key]')
      .replace(/AC[0-9a-fA-F]{32}/g, '[sid]')
      .replace(/\b\d{9,}\b/g, '[number]');
  }
}

ChannelAdapter.REQUIRED = [
  'authenticate', 'connect', 'provision', 'registerWebhook',
  'receiveEvent', 'normalizeEvent', 'sendMessage', 'executeAction', 'healthCheck',
];

module.exports = { ChannelAdapter, createUniversalEvent };
