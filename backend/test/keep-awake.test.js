/* =====================================================================
   keep-awake.test.js — the first call of the day must be answered
   ---------------------------------------------------------------------
   Two numbers from the vendors' own documentation, which do not fit
   together:

     A free instance sleeps after 15 minutes without inbound traffic,
     and takes about a minute to wake.

     Telnyx waits 2000ms for an answer to a call webhook, retries once,
     and gives up.

   A customer ringing after a quiet quarter of an hour is answered by
   the carrier and connected to nothing. That is "sometimes it picks up
   and nobody speaks", and the "sometimes" is simply whether the server
   was awake.

   A chat message survives this, because Meta retries for a while and
   the message arrives late. A phone call cannot be retried.
===================================================================== */
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert');

const keepAwake = require('../keep-awake');

const quietLog = { log() {}, warn() {}, error() {} };

beforeEach(() => {
  keepAwake._reset();
  delete process.env.KEEP_AWAKE;
  delete process.env.PUBLIC_BACKEND_URL;
});

after(() => {
  keepAwake._reset();
});

test('it pings its own PUBLIC address, not localhost', async () => {
  /* THE DETAIL THAT DECIDES WHETHER THIS WORKS AT ALL.

     A request to localhost never leaves the instance, so the hosting
     platform never sees inbound traffic and the idle timer is never
     reset. The ping has to go out to the public address and come back
     in through the load balancer. A version of this that pinged itself
     locally would look identical in the logs and do nothing. */
  const asked = [];
  const fetchImpl = async (url) => { asked.push(url); return { status: 200 }; };

  await keepAwake.pingOnce({ publicUrl: 'https://www.hirealien.com', fetchImpl, log: quietLog });

  assert.strictEqual(asked.length, 1);
  assert.strictEqual(asked[0], 'https://www.hirealien.com/health',
    'the ping must go to the public address, or the platform never sees any traffic');
});

test('a trailing slash on the configured address does not produce a double slash', async () => {
  const asked = [];
  const fetchImpl = async (url) => { asked.push(url); return { status: 200 }; };
  await keepAwake.pingOnce({ publicUrl: 'https://www.hirealien.com/', fetchImpl, log: quietLog });
  assert.strictEqual(asked[0], 'https://www.hirealien.com/health');
});

test('it does not try to keep a local development server awake', () => {
  /* Pointless, and it would make every developer\'s logs noisier for no
     benefit. */
  for (const url of ['http://localhost:4000', 'http://127.0.0.1:4000', 'http://0.0.0.0:4000']) {
    const r = keepAwake.start({ publicUrl: url, fetchImpl: async () => ({ status: 200 }), log: quietLog });
    assert.strictEqual(r.started, false, `${url} should not be pinged`);
    assert.strictEqual(r.reason, 'local address');
    keepAwake.stop();
  }
});

test('KEEP_AWAKE=false switches it off', () => {
  /* The cost is real — a service that never sleeps uses its free hours
     continuously — so it has to be possible to decline. */
  process.env.KEEP_AWAKE = 'false';
  const r = keepAwake.start({ publicUrl: 'https://www.hirealien.com', fetchImpl: async () => ({}), log: quietLog });
  assert.strictEqual(r.started, false);
  assert.strictEqual(r.reason, 'KEEP_AWAKE is false');
});

test('with no public address it says plainly what the consequence is', () => {
  /* Silence here would be the worst outcome: the owner would have no
     idea their phone line goes unanswered after fifteen idle minutes. */
  const said = [];
  const r = keepAwake.start({
    publicUrl: undefined,
    fetchImpl: async () => ({}),
    log: { log: m => said.push(m), warn: m => said.push(m), error: m => said.push(m) },
  });
  assert.strictEqual(r.started, false);
  const text = said.join(' ');
  assert.match(text, /sleep/i, 'it must say the server will sleep');
  assert.match(text, /call/i, 'and that calls are what suffers');
});

test('the interval is comfortably inside the 15-minute idle window', () => {
  /* Fifteen minutes is the limit, so the interval needs margin for a
     ping that fails or is slow — not 14 minutes and 50 seconds. */
  assert.ok(keepAwake.DEFAULT_INTERVAL_MS < 15 * 60 * 1000,
    'an interval at or past the idle window would let the service sleep');
  assert.ok(keepAwake.DEFAULT_INTERVAL_MS <= 12 * 60 * 1000,
    'leave room for a missed ping: the cost of being wrong is an unanswered call');
  assert.ok(keepAwake.DEFAULT_INTERVAL_MS >= 5 * 60 * 1000,
    'pinging more often than every five minutes is waste, not safety');
});

test('it pings repeatedly, not once', async () => {
  /* The whole point is that it keeps happening. */
  let count = 0;
  const fetchImpl = async () => { count++; return { status: 200 }; };

  const r = keepAwake.start({ publicUrl: 'https://www.hirealien.com', intervalMs: 20, fetchImpl, log: quietLog });
  assert.strictEqual(r.started, true);

  await new Promise(res => setTimeout(res, 140));
  keepAwake.stop();

  assert.ok(count >= 3, `expected several pings, got ${count}`);
});

test('a failed ping does not stop it trying, and is counted', async () => {
  /* A network blip must not end the thing that keeps the phone line
     alive — that would turn a momentary failure into a permanent one. */
  let calls = 0;
  const fetchImpl = async () => { calls++; throw new Error('network down'); };

  keepAwake.start({ publicUrl: 'https://www.hirealien.com', intervalMs: 20, fetchImpl, log: quietLog });
  await new Promise(res => setTimeout(res, 140));
  const snap = keepAwake.snapshot();
  keepAwake.stop();

  assert.ok(calls >= 3, `it must keep trying after a failure, got ${calls} attempts`);
  assert.ok(snap.failures >= 3, 'failures must be counted so the problem is visible');
  assert.ok(snap.lastError, 'the last error must be retrievable');
});

test('any reply counts as success, even an error status', async () => {
  /* What resets the idle timer is traffic ARRIVING, not the response
     being 200. A 503 from a service that is still starting up has
     already done the job. */
  const fetchImpl = async () => ({ status: 503 });
  const r = await keepAwake.pingOnce({ publicUrl: 'https://www.hirealien.com', fetchImpl, log: quietLog });
  assert.strictEqual(r.ok, true, 'the request reached the platform, which is what matters');
  assert.strictEqual(keepAwake.snapshot().failures, 0);
});

test('starting twice does not create two timers', () => {
  /* Doubling the pings would double the cost for no benefit. */
  const fetchImpl = async () => ({ status: 200 });
  const first = keepAwake.start({ publicUrl: 'https://www.hirealien.com', intervalMs: 5000, fetchImpl, log: quietLog });
  const second = keepAwake.start({ publicUrl: 'https://www.hirealien.com', intervalMs: 5000, fetchImpl, log: quietLog });
  keepAwake.stop();

  assert.strictEqual(first.started, true);
  assert.strictEqual(second.started, false);
  assert.strictEqual(second.reason, 'already running');
});

test('it never holds the process open', () => {
  /* A server that will not shut down is worse than one that sleeps:
     deploys hang and the platform kills it mid-request. */
  const fetchImpl = async () => ({ status: 200 });
  keepAwake.start({ publicUrl: 'https://www.hirealien.com', intervalMs: 60000, fetchImpl, log: quietLog });

  /* An unref'd timer is not counted among the things keeping the loop
     alive, which is what lets the process exit cleanly. */
  const handles = process._getActiveHandles ? process._getActiveHandles() : [];
  const blocking = handles.filter(h => h && h.constructor && h.constructor.name === 'Timeout'
    && h.hasRef && h.hasRef());
  keepAwake.stop();

  assert.strictEqual(blocking.length, 0,
    'the keep-awake timer must be unref\'d so it cannot delay shutdown');
});
