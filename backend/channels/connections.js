/* =====================================================================
   connections.js — the channel_connections record
   ---------------------------------------------------------------------
   One generic record for every channel, exactly as the specification
   describes. The alternative — a table per channel — is what forces
   platform-specific logic to leak upward into the agent, which is the
   thing the architecture exists to prevent.

   ON THE STATUSES
   The eight states are not decoration. The important one is
   requires_action: when Meta revokes an authorisation, the connection
   is NOT deleted and NOT silently marked disconnected. It moves to
   requires_action so the business is told to reconnect and the record
   — including which agent it belonged to — survives. Deleting it would
   throw away the mapping and make reconnecting a fresh setup.

   ON CREDENTIALS
   Tokens are encrypted at rest and never leave this module in plain
   form except to an adapter that is about to call the provider. The
   toPublic() projection is the ONLY shape the frontend ever sees, and
   it is built by allow-list rather than by deleting sensitive keys —
   a deny-list silently leaks anything added later.
===================================================================== */

const crypto = require('crypto');

const CHANNELS = ['whatsapp', 'instagram', 'messenger', 'website', 'phone'];

const STATUS = {
  NOT_CONNECTED: 'not_connected',
  CONNECTING: 'connecting',
  AUTHORIZING: 'authorizing',
  CONFIGURING: 'configuring',
  CONNECTED: 'connected',
  REQUIRES_ACTION: 'requires_action',
  ERROR: 'error',
  DISCONNECTED: 'disconnected',
};
const ALL_STATUSES = Object.values(STATUS);

/* Which provider serves which channel. Kept here so a channel can be
   moved to a different provider without touching any adapter. */
const DEFAULT_PROVIDER = {
  whatsapp: 'meta',
  instagram: 'meta',
  messenger: 'meta',
  website: 'native',
  phone: 'twilio',
  shopify: 'shopify',
};

const ALGO = 'aes-256-gcm';

function vaultKey() {
  const raw = process.env.CHANNEL_SECRET_KEY || process.env.WHATSAPP_TOKEN_KEY || process.env.JWT_SECRET || '';
  if (!raw) throw new Error('No secret available to encrypt channel credentials.');
  return crypto.createHash('sha256').update('channel-vault:' + raw).digest();
}

function encrypt(value) {
  if (value === null || value === undefined || value === '') return null;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv(ALGO, vaultKey(), iv);
  const enc = Buffer.concat([c.update(String(value), 'utf8'), c.final()]);
  return [iv.toString('base64'), c.getAuthTag().toString('base64'), enc.toString('base64')].join('.');
}

function decrypt(packed) {
  if (!packed) return null;
  try {
    const [iv, tag, data] = String(packed).split('.');
    const d = crypto.createDecipheriv(ALGO, vaultKey(), Buffer.from(iv, 'base64'));
    d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
  } catch {
    /* A tampered or unreadable blob yields null rather than throwing.
       One damaged record must not take down every other connection. */
    return null;
  }
}

function newConnection({ workspaceId, agentId, channel, provider }) {
  if (!CHANNELS.includes(channel)) throw new Error(`Unknown channel "${channel}".`);
  if (!workspaceId) throw new Error('A connection must belong to a workspace.');
  if (!agentId) throw new Error('A connection must belong to an agent.');

  const now = new Date().toISOString();
  return {
    id: 'conn_' + crypto.randomBytes(9).toString('base64url'),
    workspace_id: workspaceId,
    agent_id: agentId,
    channel,
    provider: provider || DEFAULT_PROVIDER[channel],
    status: STATUS.CONNECTING,
    external_account_id: null,
    external_resource_id: null,
    display_name: null,
    display_identifier: null,
    access_token_encrypted: null,
    refresh_token_encrypted: null,
    metadata: {},
    connected_at: null,
    disconnected_at: null,
    created_at: now,
    updated_at: now,
  };
}

/* The ONLY shape the browser ever receives. Built by allow-list: a
   deny-list would silently start leaking any field added later. */
function toPublic(conn) {
  if (!conn) return null;
  return {
    id: conn.id,
    channel: conn.channel,
    provider: conn.provider,
    status: conn.status,
    displayName: conn.display_name || null,
    displayIdentifier: conn.display_identifier || null,
    connectedAt: conn.connected_at || null,
    // Safe, non-credential facts an adapter chose to surface.
    details: publicMetadata(conn.metadata),
    lastError: conn.metadata?.lastError || null,
  };
}

function publicMetadata(metadata) {
  /* `domains` is here because the dashboard has to show the owner which
     websites their chat bubble is allowed on, and let them add the
     preview address their site builder gave them. A domain name is not
     a credential — it is printed on the shop window. */
  const SAFE = ['domain', 'domains', 'snippet', 'deliversTo', 'numbers', 'capabilities', 'manualStep', 'scopes', 'shopDomain'];
  const out = {};
  for (const key of SAFE) {
    if (metadata && metadata[key] !== undefined) out[key] = metadata[key];
  }
  return out;
}

function setCredentials(conn, { accessToken, refreshToken } = {}) {
  if (accessToken !== undefined) conn.access_token_encrypted = encrypt(accessToken);
  if (refreshToken !== undefined) conn.refresh_token_encrypted = encrypt(refreshToken);
  conn.updated_at = new Date().toISOString();
  return conn;
}

function getCredentials(conn) {
  return {
    accessToken: decrypt(conn.access_token_encrypted),
    refreshToken: decrypt(conn.refresh_token_encrypted),
  };
}

function transition(conn, status, patch = {}) {
  if (!ALL_STATUSES.includes(status)) throw new Error(`Unknown status "${status}".`);
  conn.status = status;
  conn.updated_at = new Date().toISOString();

  if (status === STATUS.CONNECTED) {
    conn.connected_at = conn.connected_at || conn.updated_at;
    conn.disconnected_at = null;
    if (conn.metadata) delete conn.metadata.lastError;
  }
  if (status === STATUS.DISCONNECTED) {
    conn.disconnected_at = conn.updated_at;
    /* Credentials are destroyed on disconnect. Keeping a revoked token
       is a liability with no benefit — reconnecting issues a new one. */
    conn.access_token_encrypted = null;
    conn.refresh_token_encrypted = null;
  }

  for (const [k, v] of Object.entries(patch)) {
    if (k === 'metadata') conn.metadata = { ...(conn.metadata || {}), ...v };
    else conn[k] = v;
  }
  return conn;
}

/* =====================================================================
   OAUTH STATE
   A signed, single-use, time-limited value carried through the
   provider's authorisation screen and back.

   Without it, anyone who can reach the callback URL can attach THEIR
   WhatsApp account to SOMEONE ELSE'S agent — the classic CSRF against
   an OAuth callback. The state is signed rather than stored so it
   survives a restart mid-authorisation.
===================================================================== */
const STATE_TTL_SECONDS = 15 * 60;

function signState({ connectionId, workspaceId, agentId, channel }) {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('No secret available to sign the authorisation state.');
  const payload = Buffer.from(JSON.stringify({
    c: connectionId, w: workspaceId, a: agentId, ch: channel,
    n: crypto.randomBytes(8).toString('base64url'),
    t: Math.floor(Date.now() / 1000),
  })).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyState(state) {
  const secret = process.env.JWT_SECRET;
  if (!secret || !state) return null;
  const [payload, sig] = String(state).split('.');
  if (!payload || !sig) return null;

  const expected = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  const a = Buffer.from(sig), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const p = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (Math.floor(Date.now() / 1000) - p.t > STATE_TTL_SECONDS) return null;
    return { connectionId: p.c, workspaceId: p.w, agentId: p.a, channel: p.ch, nonce: p.n };
  } catch {
    return null;
  }
}

/* =====================================================================
   WEBHOOK EVENT IDEMPOTENCY
   The specification calls this mandatory, and it is: providers retry,
   and a retry that gets processed again means a customer answered
   twice and — on an order channel — a duplicate order.
===================================================================== */
function eventKey(provider, externalEventId) {
  return `${provider}:${externalEventId}`;
}

module.exports = {
  CHANNELS, STATUS, ALL_STATUSES, DEFAULT_PROVIDER,
  newConnection, toPublic, publicMetadata,
  setCredentials, getCredentials, transition,
  encrypt, decrypt,
  signState, verifyState, STATE_TTL_SECONDS,
  eventKey,
};
