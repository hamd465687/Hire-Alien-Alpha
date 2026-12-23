/* =====================================================================
   health-monitor.js — noticing a connection has died
   ---------------------------------------------------------------------
   A revoked token produces no event. Meta does not call to say an
   authorisation lapsed; messages simply stop arriving, and a business
   discovers it when a customer complains a week later.

   So each connected channel is asked periodically whether it still
   works. If it does not, the connection moves to requires_action —
   NOT to disconnected, and never deleted. The distinction matters: the
   record keeps which agent it belonged to, so reconnecting is one
   button rather than a fresh setup.
===================================================================== */

const registry = require('./registry');
const conns = require('./connections');

const DEFAULTS = {
  intervalMs: 30 * 60 * 1000,   // half-hourly; providers dislike being polled
  perRunLimit: 25,              // spread the load rather than a thundering check
  timeoutMs: 20000,
};

/* Only an authorisation problem should demand customer action. A
   network blip is ours to absorb — telling a business to reconnect
   because our host had a bad minute would be worse than saying
   nothing. */
function needsCustomerAction(error) {
  return /expired|revoked|invalid.?token|oauth|unauthori[sz]ed|401|permission|not authorized/i.test(String(error || ''));
}

class HealthMonitor {
  constructor({ db, log = () => {}, ...opts } = {}) {
    this.db = db;
    this.log = log;
    this.opts = { ...DEFAULTS, ...opts };
    this.timer = null;
    this.stats = { checked: 0, healthy: 0, needsAction: 0, transient: 0, lastRunAt: null };
  }

  start() {
    if (this.timer) return;
    /* Deliberately not run at startup: a deploy restarting several
       instances would check every connection at once. */
    this.timer = setInterval(() => this.runOnce().catch(() => {}), this.opts.intervalMs);
    if (this.timer.unref) this.timer.unref();
    this.log(`Connection health checks every ${Math.round(this.opts.intervalMs / 60000)} minutes.`);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async runOnce() {
    const due = this.dueConnections();
    const results = [];

    for (const conn of due.slice(0, this.opts.perRunLimit)) {
      const result = await this.checkOne(conn);
      results.push(result);
    }

    this.stats.lastRunAt = new Date().toISOString();
    return results;
  }

  dueConnections() {
    const all = this.db.allConnections ? this.db.allConnections() : [];
    const cutoff = Date.now() - this.opts.intervalMs;
    return all
      .filter(c => c.status === conns.STATUS.CONNECTED || c.status === conns.STATUS.REQUIRES_ACTION)
      .filter(c => {
        const last = c.metadata?.lastHealthAt ? Date.parse(c.metadata.lastHealthAt) : 0;
        return last < cutoff;
      });
  }

  async checkOne(conn) {
    this.stats.checked++;
    const adapterId = conn.channel === 'phone' ? 'voice' : conn.channel;
    const Adapter = registry.get(adapterId);

    if (!Adapter) {
      return { connectionId: conn.id, skipped: 'no adapter' };
    }

    let health;
    try {
      const { accessToken, refreshToken } = conns.getCredentials(conn);
      const adapter = new Adapter({
        config: { agentId: conn.agent_id, tenantId: conn.workspace_id },
        secrets: {
          accessToken, refreshToken,
          pageAccessToken: accessToken,
          pageId: conn.external_account_id,
          wabaId: conn.external_account_id,
          phoneNumberId: conn.external_resource_id,
          ...(conn.metadata?.secrets || {}),
        },
        log: () => {},
      });
      health = await Promise.race([
        adapter.healthCheck(),
        new Promise((_, rej) => setTimeout(() => rej(new Error('health check timed out')), this.opts.timeoutMs)),
      ]);
    } catch (err) {
      health = { ok: false, error: err.message };
    }

    const stamp = { metadata: { lastHealthAt: new Date().toISOString() } };

    if (health.ok) {
      this.stats.healthy++;
      /* A connection that recovers goes back to connected on its own.
         Leaving it in requires_action after the customer already
         reconnected would be its own bug. */
      if (conn.status === conns.STATUS.REQUIRES_ACTION) {
        await this.db.updateConnection(conn.id, null, conns.STATUS.CONNECTED, stamp);
        this.log(`${conn.channel} recovered for agent ${conn.agent_id}.`);
        return { connectionId: conn.id, channel: conn.channel, recovered: true };
      }
      await this.db.updateConnection(conn.id, null, conns.STATUS.CONNECTED, stamp);
      return { connectionId: conn.id, channel: conn.channel, ok: true };
    }

    if (needsCustomerAction(health.error)) {
      this.stats.needsAction++;
      await this.db.updateConnection(conn.id, null, conns.STATUS.REQUIRES_ACTION, {
        metadata: { ...stamp.metadata, lastError: this.friendly(conn.channel, health.error) },
      });
      if (this.db.logIntegrationEvent) {
        await this.db.logIntegrationEvent(conn.agent_id, {
          channel: conn.channel, type: 'health_check', ok: false,
          detail: 'Authorisation is no longer valid — the customer must reconnect.',
        });
      }
      this.log(`${conn.channel} needs reconnecting for agent ${conn.agent_id}.`, 'warn');
      return { connectionId: conn.id, channel: conn.channel, requiresAction: true };
    }

    /* Transient. Record that we looked, change nothing else — a
       provider having a bad minute is not the customer's problem. */
    this.stats.transient++;
    await this.db.updateConnection(conn.id, null, conn.status, stamp);
    return { connectionId: conn.id, channel: conn.channel, transient: true, error: health.error };
  }

  friendly(channel, error) {
    const NAME = { whatsapp: 'WhatsApp', instagram: 'Instagram', messenger: 'Messenger',
                   shopify: 'Shopify', phone: 'your phone provider', website: 'your website' };
    const who = NAME[channel] || channel;
    if (/expired|revoked|oauth|401|unauthori/i.test(String(error))) {
      return `Your ${who} authorisation is no longer valid. Reconnect to carry on answering messages.`;
    }
    if (/permission|not authorized/i.test(String(error))) {
      return `${who} withdrew a permission this needs. Reconnect and approve access again.`;
    }
    return `${who} reported a problem: ${error}`;
  }

  snapshot() { return { ...this.stats, running: !!this.timer }; }
}

module.exports = { HealthMonitor, needsCustomerAction };
