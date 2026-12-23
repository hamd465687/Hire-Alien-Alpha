/* =====================================================================
   router.js — one path from any channel to the right agent and back
   ---------------------------------------------------------------------
   Every inbound event, whatever the channel, follows exactly this path:

     adapter.receiveEvent()    is this genuinely from the provider?
     adapter.normalizeEvent()  turn it into UniversalEvent[]
     route()                   which tenant, which agent?
     runtime                   the agent answers
     adapter.sendMessage()     back out in the channel's own format

   The runtime step is deliberately a function handed in from outside.
   This file has no idea whether it is talking to a local agent, a
   remote one, or a stub in a test — and that is what stops channel
   code and agent code growing into each other.
===================================================================== */

const registry = require('./registry');

/* Provider retries are normal and expected. Answering the same customer
   twice is not, so every event id seen recently is remembered. Bounded,
   because an unbounded set is a slow memory leak. */
const MAX_SEEN = 2000;
const seen = new Map();   // providerEventId -> timestamp

/* The key MUST include the channel and the agent, not just the id.

   Providers pick their own message ids and reuse the same simple
   values. Testing found Instagram's "mid.1" making a completely
   different customer's Messenger "mid.1" look like a retry — so a real
   message was silently dropped and nobody was answered.

   Across tenants it is worse: one business's message id colliding with
   another's would drop a stranger's customer enquiry with no error
   anywhere. Scoping the key makes a collision impossible. */
function seenKey(channel, agentId, id) {
  return `${channel || '?'}:${agentId || '?'}:${id}`;
}

function alreadyHandled(id) {
  if (!id) return false;
  if (seen.has(id)) return true;
  seen.set(id, Date.now());
  if (seen.size > MAX_SEEN) {
    const cutoff = Date.now() - 6 * 60 * 60 * 1000;
    for (const [k, t] of seen) {
      if (t < cutoff) seen.delete(k);
      if (seen.size <= MAX_SEEN * 0.8) break;
    }
    // Still too many? Drop the oldest regardless of age.
    while (seen.size > MAX_SEEN) seen.delete(seen.keys().next().value);
  }
  return false;
}

/**
 * Handles one inbound provider request end to end.
 *
 * @param {object} o
 *   o.channelId    which adapter
 *   o.rawBody      the raw bytes exactly as received (signatures need this)
 *   o.headers      request headers
 *   o.query        request query
 *   o.binding      { tenantId, agentId, config, secrets }
 *   o.runtime      async (universalEvent) => { reply, extracted }
 *   o.log          (message, level) => void
 */
async function handleInbound({ channelId, rawBody, headers = {}, query = {}, binding = {}, runtime, log = () => {} }) {
  const Adapter = registry.get(channelId);
  if (!Adapter) return { ok: false, status: 404, reason: `No adapter for "${channelId}".` };

  let adapter;
  try {
    adapter = new Adapter({ config: binding.config || {}, secrets: binding.secrets || {}, log });
  } catch (err) {
    return { ok: false, status: 500, reason: err.message };
  }

  /* 1. Is it genuinely from the provider? Anything unverified stops
        here — before parsing, before reaching an agent. */
  let verdict;
  try {
    verdict = await adapter.receiveEvent({ rawBody, headers, query });
  } catch (err) {
    return { ok: false, status: 400, reason: `Verification threw: ${err.message}` };
  }
  if (!verdict || !verdict.ok) {
    return { ok: false, status: verdict?.status || 400, reason: verdict?.reason || 'Rejected.' };
  }
  // Some providers open with a handshake rather than a message.
  if (verdict.challengeResponse !== undefined) {
    return { ok: true, status: 200, challengeResponse: verdict.challengeResponse };
  }

  /* 2. Normalise. */
  let events;
  try {
    events = adapter.normalizeEvent({ rawBody, headers, query, parsed: verdict.parsed }) || [];
  } catch (err) {
    return { ok: false, status: 400, reason: `Could not read that payload: ${err.message}` };
  }
  if (!Array.isArray(events)) events = [events];

  /* 3. Route, run, reply. */
  const results = [];
  for (const ev of events) {
    if (!ev) continue;
    ev.tenantId = ev.tenantId || binding.tenantId || null;
    ev.agentId = ev.agentId || binding.agentId || null;

    /* §10 — the inbound path must be observable.

       There was no logging here at all, so when a message arrived and
       no reply went out there was nothing to look at. Tokens are never
       included: only ids, which are meaningless without the
       credentials. */
    console.log(`[inbound] ${ev.channel || channelId} event ${ev.providerEventId || '(no id)'} for agent ${ev.agentId || '(none)'}`);

    if (alreadyHandled(seenKey(ev.channel || channelId, ev.agentId, ev.providerEventId))) {
      console.log(`[inbound] ${ev.providerEventId} already handled — ignoring the retry.`);
      results.push({ conversationId: ev.conversationId, skipped: 'duplicate' });
      continue;
    }
    if (!ev.agentId) {
      console.warn(`[inbound] ${ev.channel || channelId} event has no agent bound — nothing to answer with.`);
      results.push({ conversationId: ev.conversationId, skipped: 'no agent bound to this channel' });
      continue;
    }
    if (ev.type === 'status' || ev.type === 'receipt') {
      results.push({ conversationId: ev.conversationId, skipped: ev.type });
      continue;
    }

    let answer;
    try {
      answer = await runtime(ev);
    } catch (err) {
      /* A failed send left no trace at all, so a message that arrived,
         reached the agent, got an answer and then failed to go out
         looked identical in the logs to one that worked. That is the
         hardest kind of fault to find, and it is silent. */
      /* OFFLINE IS NOT THE SAME AS BROKEN, AND THE OWNER MUST BE ABLE
         TO TELL.

         Both used to read "Agent failed on a whatsapp message", which
         sent people looking for a fault in the AI when the real
         situation was that their computer was asleep and a customer
         had just been left unanswered. The second is far more common
         and has a completely different fix. */
      const offline = err.code === 'agent_offline' || err.code === 'agent_timeout';
      if (offline) {
        console.warn(`[inbound] a ${ev.channel} message could not be delivered: ${err.message}`);
        log(
          `A customer messaged on ${ev.channel} but your AI employee was not running, so nobody answered them. `
          + 'Open the Hire Alien app on the computer where it runs and make sure it says Running — '
          + 'then reply to them yourself, because this message was missed.',
          'error');
      } else {
        console.error(`[inbound] the agent FAILED on ${ev.channel}: ${err.message}`);
        log(`Agent failed on a ${ev.channel} message: ${err.message}`, 'error');
      }
      results.push({ conversationId: ev.conversationId, error: err.message, offline });
      continue;
    }
    if (!answer || !answer.reply) {
      console.warn(`[inbound] the agent produced no reply for ${ev.providerEventId} — nothing to send.`);
      results.push({ conversationId: ev.conversationId, skipped: 'no reply produced' });
      continue;
    }

    try {
      const sent = await adapter.sendMessage({
        to: ev.sender.id || ev.sender.handle,
        text: answer.reply,
        inReplyTo: ev,
      });
      console.log(`[inbound] replied on ${ev.channel} (${sent?.providerId || 'no id'}).`);
      results.push({ conversationId: ev.conversationId, replied: true, providerId: sent?.providerId || null });
    } catch (err) {
      /* The agent answered but the channel refused it. Worth
         distinguishing: the business should know the AI is working and
         the connection is not. */
      log(`Reply refused by ${ev.channel}: ${err.message}`, 'error');
      results.push({ conversationId: ev.conversationId, replied: false, sendError: err.message });
    }
  }

  return { ok: true, status: 200, handled: results.length, results };
}

/* The five steps a customer walks through when connecting a channel.
   Order matters: authenticate before provisioning, so a wrong key is
   caught before anything is bought or created in their account. */
async function connectChannel({ channelId, config, secrets, publicUrl, log = () => {} }) {
  const Adapter = registry.get(channelId);
  if (!Adapter) throw new Error(`No adapter for "${channelId}".`);
  const adapter = new Adapter({ config, secrets, log });
  const steps = [];

  const auth = await adapter.authenticate();
  steps.push({ step: 'authenticate', ...auth });
  if (!auth.ok) return { ok: false, steps, failedAt: 'authenticate', error: auth.error };

  const conn = await adapter.connect();
  steps.push({ step: 'connect', ...conn });
  if (conn.ok === false) return { ok: false, steps, failedAt: 'connect', error: conn.error };

  const prov = await adapter.provision();
  steps.push({ step: 'provision', ...prov });
  if (prov.ok === false) return { ok: false, steps, failedAt: 'provision', error: prov.error };

  const hook = await adapter.registerWebhook({ publicUrl });
  steps.push({ step: 'registerWebhook', ...hook });
  if (hook.ok === false) return { ok: false, steps, failedAt: 'registerWebhook', error: hook.error };

  const health = await adapter.healthCheck();
  steps.push({ step: 'healthCheck', ...health });

  return { ok: true, steps, details: { ...auth.details, ...prov.details, ...hook.details } };
}

function _resetSeen() { seen.clear(); }

module.exports = { handleInbound, connectChannel, _resetSeen };
