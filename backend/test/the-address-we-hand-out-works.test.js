/* =====================================================================
   the-address-we-hand-out-works.test.js
   ---------------------------------------------------------------------
   A business spent four rounds unable to connect their AI employee.
   Their dashboard was at www.hirealien.com. The deployment's
   PUBLIC_BACKEND_URL said hirealien.com — no www — and that hostname
   answered nothing at all.

   Every settings file ever downloaded carried that address. Every app
   installed from one called it, the call failed, and until the release
   that added link-health it failed in silence. The only symptom in the
   entire product was a sentence on the website saying the employee was
   not connected.

   The owner proved it themselves without knowing: the app's "let Hire
   Alien AI handle it" link opens the same hostname in a browser, and
   the browser says the site cannot be reached. No app involved.

   WHAT THIS GUARDS

   That the platform never hands an app an address the platform itself
   does not answer on. The request being served is proof of an address
   that works — the owner's own browser is on it. So when the setting
   and the request disagree, the setting is CHECKED, and only used if
   it really answers.

   A setting that nobody verifies is a setting that is eventually
   wrong, and this one was wrong in the worst possible way: silently,
   in a file, on somebody else's computer.
   ===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const os = require('os');
const fs = require('fs');
const net = require('net');
const { spawn } = require('child_process');

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

let servers = [];

/* Starts a platform with whatever PUBLIC_BACKEND_URL we want to try,
   and returns a way to ask it for a settings file. */
async function platformWith(publicUrl) {
  const PORT = await freePort();
  const DB_FILE = path.join(os.tmpdir(), `addr-${process.pid}-${PORT}.json`);
  const child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT),
      DB_FILE,
      NODE_ENV: 'production',
      JWT_SECRET: 'address-secret-0123456789abcdefgh',
      ENCRYPTION_KEY: '0123456789abcdef'.repeat(4),
      ADMIN_KEY: 'address-admin-key-long-enough-for-this',
      CHANNEL_SECRET_KEY: 'ccvault_' + 'v'.repeat(40),
      PUBLIC_BACKEND_URL: publicUrl,
    },
    stdio: 'ignore',
  });
  servers.push({ child, DB_FILE });

  function request(pathname, { method = 'GET', token, body, headers = {} } = {}) {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? null : JSON.stringify(body);
      const h = {
        'Content-Type': 'application/json',
        Host: 'www.example.com',
        'X-Forwarded-Host': 'www.example.com',
        'X-Forwarded-Proto': 'https',
        ...headers,
      };
      if (token) h.Authorization = `Bearer ${token}`;
      if (payload) h['Content-Length'] = Buffer.byteLength(payload);
      const req = http.request({ host: '127.0.0.1', port: PORT, path: pathname, method, headers: h }, (res) => {
        let data = '';
        res.on('data', c => { data += c; });
        res.on('end', () => {
          let parsed = null;
          try { parsed = JSON.parse(data); } catch { /* not json */ }
          resolve({ status: res.statusCode, body: parsed, text: data });
        });
      });
      req.setTimeout(30000, () => req.destroy(new Error('timed out')));
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  }

  for (let i = 0; i < 80; i += 1) {
    await sleep(250);
    if (child.exitCode !== null) throw new Error('the platform exited while starting');
    try { if ((await request('/health')).status === 200) break; } catch { /* not yet */ }
    if (i === 79) throw new Error('the platform did not start');
  }

  return {
    request,
    async settingsFile(tag) {
      const su = await request('/api/auth/signup', {
        method: 'POST',
        body: {
          name: tag, company: `${tag} Co`,
          email: `${tag}_${Date.now()}@example.com`,
          password: 'Str0ngPassw0rd!x',
        },
      });
      assert.strictEqual(su.status, 201, su.text.slice(0, 200));
      const ag = await request('/api/agents', {
        method: 'POST', token: su.body.token,
        body: { name: `${tag} agent`, role: 'orders', tone: 'friendly', instructions: 'Take orders.' },
      });
      const agent = ag.body.agent || ag.body;
      const cfg = await request(`/api/agents/${agent.id}/config`, { token: su.body.token });
      assert.strictEqual(cfg.status, 200, `the settings file would not download: ${cfg.text.slice(0, 200)}`);
      return cfg.body;
    },
  };
}

after(() => {
  for (const s of servers) {
    try { s.child.kill('SIGKILL'); } catch { /* gone */ }
    try { fs.unlinkSync(s.DB_FILE); } catch { /* gone */ }
  }
  servers = [];
});

/* =====================================================================
   1. THE REPORTED FAULT
===================================================================== */
test('A SETTINGS FILE NEVER CARRIES AN ADDRESS THE PLATFORM DOES NOT ANSWER ON', async () => {
  /* A port nothing is listening on: the exact situation of a hostname
     that resolves to nothing, or to a host that does not serve us. */
  const dead = await freePort();
  const platform = await platformWith(`http://127.0.0.1:${dead}`);

  const config = await platform.settingsFile('deadaddr');

  assert.ok(config.platform_api_base,
    'the settings file has no address at all, so the app can never connect');

  assert.ok(!config.platform_api_base.includes(String(dead)),
    'The settings file carries the address from PUBLIC_BACKEND_URL, and nothing answers there. '
    + 'Every app installed from this file will call an address that does not exist, fail, and '
    + '(before link-health) fail in silence. The request this file was downloaded over is proof '
    + 'of an address that WORKS — the owner\'s own browser is on it — and that is the one that '
    + `should be in the file. It says: ${config.platform_api_base}`);

  assert.match(config.platform_api_base, /www\.example\.com/,
    'the address in the file should be the one the owner actually reached us on');
  assert.match(config.platform_api_base, /\/api$/,
    'the address must point at the API, not at the website root');
});

/* =====================================================================
   2. AND A CORRECT SETTING IS STILL RESPECTED
   ---------------------------------------------------------------------
   The fix must not become "ignore the setting". PUBLIC_BACKEND_URL
   exists so that a deployment behind a proxy, or reached on several
   hostnames, can name the one canonical address. Where it is right, it
   wins — the request's own host is only the fallback when the setting
   is demonstrably broken.
===================================================================== */
test('AND A PUBLIC_BACKEND_URL THAT REALLY ANSWERS IS STILL THE ONE USED', async () => {
  /* Something that genuinely answers /api/health, standing in for a
     correctly configured deployment on another hostname. */
  const alivePort = await freePort();
  const alive = http.createServer((req, res) => {
    if (/\/health$/.test(req.url || '')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end('{"ok":true}');
    }
    res.writeHead(404); res.end();
  });
  await new Promise(r => alive.listen(alivePort, '127.0.0.1', r));

  try {
    const platform = await platformWith(`http://127.0.0.1:${alivePort}`);
    const config = await platform.settingsFile('goodaddr');

    assert.ok(config.platform_api_base.includes(String(alivePort)),
      'PUBLIC_BACKEND_URL answers perfectly well and was thrown away anyway. The setting is '
      + 'how a deployment names its canonical address — behind a proxy, or reachable on '
      + 'several hostnames — and overruling a correct one would break those deployments to '
      + `fix a broken one. It says: ${config.platform_api_base}`);
  } finally {
    alive.close();
  }
});

/* =====================================================================
   3. AND WITH NO SETTING AT ALL, THE WORKING ADDRESS IS USED
===================================================================== */
test('AND WITH NO SETTING AT ALL, THE ADDRESS THE OWNER REACHED US ON IS USED', async () => {
  const platform = await platformWith('');
  const config = await platform.settingsFile('nosetting');

  assert.match(config.platform_api_base, /www\.example\.com\/api$/,
    'with nothing configured, the file must carry the address the owner actually used: '
    + config.platform_api_base);
});
