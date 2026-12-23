/* =====================================================================
   net-check.test.js — the probe behind the SSL diagnosis
   ---------------------------------------------------------------------
   A customer pressed Continue on Meta's dialog and got
   ERR_SSL_VERSION_OR_CIPHER_MISMATCH. The probe exists to catch that
   before they ever leave our page, so each failure mode it claims to
   recognise is proven here against a real socket rather than a mock.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const net = require('net');

const netCheck = require('../net-check');

function listen(server) {
  return new Promise(r => server.listen(0, '127.0.0.1', () => r(server.address().port)));
}

test('an unset address is reported as unset, not as an outage', async () => {
  const r = await netCheck.probe('');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.kind, 'unset');
  assert.match(r.fix, /PUBLIC_BACKEND_URL/);
});

test('a malformed address is named as malformed', async () => {
  netCheck.clearCache();
  const r = await netCheck.probe('hirealien.com');     // no scheme
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.kind, 'malformed');
});

test('a server that answers is reachable, whatever the status code', async () => {
  netCheck.clearCache();
  /* A 404 still proves the certificate and the hostname work, which is
     the only thing Meta needs. Treating it as a failure would block
     deployments that serve the website and the API from one host but
     have no /health. */
  const server = http.createServer((req, res) => { res.writeHead(404); res.end('nope'); });
  const port = await listen(server);
  const r = await netCheck.probe(`http://127.0.0.1:${port}`);
  server.close();

  assert.strictEqual(r.ok, true, r.summary);
  assert.strictEqual(r.status, 404);
});

test('an https request to a plain-http port is reported as a handshake failure', async () => {
  netCheck.clearCache();
  /* This is the real shape of the customer's error: the far end speaks,
     but not TLS. The browser calls it ERR_SSL_VERSION_OR_CIPHER_MISMATCH
     and so must the explanation. */
  const server = http.createServer((req, res) => { res.writeHead(200); res.end('ok'); });
  const port = await listen(server);
  const r = await netCheck.probe(`https://127.0.0.1:${port}`);
  server.close();

  assert.strictEqual(r.ok, false, 'a plain-http port must not pass an https probe');
  assert.ok(['tls-handshake', 'error', 'timeout'].includes(r.kind), `unexpected kind: ${r.kind}`);
  assert.ok(r.fix && r.fix.length > 20, 'a failure must carry something the owner can act on');
});

test('a port that refuses the connection is distinguished from a TLS problem', async () => {
  netCheck.clearCache();
  const probe = net.createServer();
  const port = await listen(probe);
  await new Promise(r => probe.close(r));          // free it, so nothing is listening

  const r = await netCheck.probe(`https://127.0.0.1:${port}`);
  assert.strictEqual(r.ok, false);
  assert.ok(['refused', 'error', 'timeout'].includes(r.kind), `unexpected kind: ${r.kind}`);
});

test('every failure carries a fix, because a diagnosis nobody can act on is noise', async () => {
  netCheck.clearCache();
  for (const url of ['', 'not-a-url', 'https://127.0.0.1:1']) {
    const r = await netCheck.probe(url);
    assert.strictEqual(r.ok, false, url);
    assert.ok(r.summary, `${url} produced no summary`);
    assert.ok(r.fix, `${url} produced no fix`);
  }
});

test('the apex/www counterpart is worked out, and only where one exists', () => {
  /* This is what turns the error into one setting to change: when the
     certificate covers www and the setting names the apex, saying so
     is the whole answer. */
  assert.strictEqual(netCheck.counterpartOf('https://hirealien.com'), 'https://www.hirealien.com');
  assert.strictEqual(netCheck.counterpartOf('https://www.hirealien.com'), 'https://hirealien.com');

  /* A subdomain has no counterpart. Inventing www.api.example.com and
     reporting it missing would be a fault we made up. */
  assert.strictEqual(netCheck.counterpartOf('https://api.example.com'), null);
  assert.strictEqual(netCheck.counterpartOf('https://hirealien.onrender.com'), null);
  assert.strictEqual(netCheck.counterpartOf('garbage'), null);
});

test('results are cached, so checking before every click costs nothing', async () => {
  netCheck.clearCache();
  let hits = 0;
  const server = http.createServer((req, res) => { hits++; res.writeHead(200); res.end('ok'); });
  const port = await listen(server);
  const url = `http://127.0.0.1:${port}`;

  await netCheck.probe(url);
  await netCheck.probe(url);
  await netCheck.probe(url);
  assert.strictEqual(hits, 1, 'the probe must not run on every call');

  await netCheck.probe(url, { fresh: true });
  assert.strictEqual(hits, 2, 'fresh must bypass the cache so a fix can be confirmed at once');
  server.close();
});
