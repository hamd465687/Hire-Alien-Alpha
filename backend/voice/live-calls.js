/* =====================================================================
   live-calls.js — the calls that are happening RIGHT NOW
   ---------------------------------------------------------------------
   WHY THIS EXISTS, AND WHAT BREAKS WITHOUT IT

   Telnyx allows TWO SECONDS for a reply to its call webhook. It says so
   plainly: it waits 2000ms, retries once, and then gives up. A call that
   misses that window is answered by the carrier and connected to
   nothing, and the caller hears silence. That is the "sometimes it picks
   up and nobody speaks" fault, and "sometimes" is the tell — it depends
   on how slow the server happens to be at that moment.

   Our /incoming handler used to do three database writes BEFORE
   answering. Every write re-serialises the whole database to disk, and
   every read re-parses it, so the time taken grows with the business's
   own history. Measured on a database holding six thousand calls, the
   handler spent 283ms before it answered — on a fast machine, with
   nothing else happening. On a small free-tier instance, several times
   that, and those operations are synchronous, so two calls at once do
   not overlap: they queue.

   So the handler now answers FIRST and saves afterwards. That creates
   one new problem, which is what this file solves.

   The audio WebSocket arrives within milliseconds of our answer, and
   the server has to decide whether to accept it. It used to decide by
   looking the call up in the database — which, if we answer before
   saving, is not there yet. The socket would be rejected and the caller
   would hear silence: the exact fault we were fixing, from a new cause.

   A live call is therefore registered HERE, synchronously, before the
   answer is sent. Memory, no disk, no await, nothing to race. The
   database write still happens, because the call record is the billing
   and transcript record — it just no longer sits between the caller and
   being answered.

   Single instance, in memory, deliberately: this holds only calls that
   are in progress. It is not storage, and it is not a cache of the
   database. If the server restarts, in-progress calls are gone, which
   is correct — so are the calls.
===================================================================== */

/* callId -> { call, at } */
const live = new Map();

/* Long enough that no real call is evicted mid-conversation, short
   enough that a call whose socket never arrives cannot accumulate. */
const MAX_AGE_MS = 6 * 60 * 60 * 1000; // 6 hours

/* Registered before the carrier is answered. Synchronous on purpose:
   anything awaited here would reopen the race it exists to close. */
function begin(call) {
  if (!call || !call.call_id) return null;
  live.set(call.call_id, { call, at: Date.now() });
  return call;
}

function get(callId) {
  const row = live.get(callId);
  return row ? row.call : null;
}

/* The carrier knows its own call id, not ours. A status callback for a
   call that ended almost immediately — failed, busy, no answer — can
   arrive before the record has reached the disk, and looking only in
   the database would drop it. The scan is over calls in progress only,
   so it is a handful of entries, not the history. */
function getByProviderId(providerCallId) {
  if (!providerCallId) return null;
  for (const { call } of live.values()) {
    if (call.provider_call_id === providerCallId) return call;
  }
  return null;
}

/* Called when the call ends. Not required for correctness — the sweep
   below would get it eventually — but it keeps the map honest. */
function end(callId) {
  return live.delete(callId);
}

function size() {
  return live.size;
}

/* A call that was registered and never cleaned up — the socket never
   arrived, or the carrier vanished mid-call — must not live forever in
   a long-running server. */
function sweep(now = Date.now()) {
  let removed = 0;
  for (const [id, row] of live) {
    if (now - row.at > MAX_AGE_MS) { live.delete(id); removed++; }
  }
  return removed;
}

function _clear() { live.clear(); }

module.exports = { begin, get, getByProviderId, end, size, sweep, MAX_AGE_MS, _clear };
