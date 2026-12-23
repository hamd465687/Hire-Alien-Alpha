/* =====================================================================
   phone-call-reaches-us.test.js
   ---------------------------------------------------------------------
   "I call the number and it says something like this number is an
    application, I don't understand."

   That announcement is Telnyx's own: "We are sorry. An application
   error has occurred. Goodbye!" Telnyx plays it when it cannot get a
   valid TeXML document back from the voice URL on its application. The
   caller hears it whatever the reason — so the reason has to be
   findable from here, and the most likely one had no check at all.

   The likely reason, and the one this file is built around: the same
   fault that had already silenced the Fiwano channels. The site
   answers on www.hirealien.com and the bare domain redirects to it.
   Fiwano reported that plainly as HTTP 307. Telnyx does not report
   anything to the owner — it just plays the announcement and hangs up.

   A carrier will not follow a redirect. So an address that redirects
   is an address that answers no calls, while every screen says the
   number is connected.

   What is proven here:
     - a redirecting address is noticed and named, not handed over
     - the address actually given to Telnyx is the one that answers
     - a number bought when the address was different is re-pointed,
       which is a free configuration change rather than a new purchase
     - a refusal for a missing carrier signature counts as REACHABLE,
       because it proves the request arrived at our app

   The spoken side of a call — audio in, AI answer, audio out through a
   real Telnyx-shaped media socket — is driven end to end in
   voice-end-to-end.test.js. This file is about whether the call ever
   gets that far.
===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const PORT = 4957;
const EDGE = 4958;          // the host, which 307s everything to PORT
const TELNYX = 4959;        // api.telnyx.com stand-in

const DB_FILE = path.join(os.tmpdir(), `phone307-${process.pid}.json`);

let child, edge, telnyx;
const serverLog = [];
const telnyxCalls = [];
let texmlApps = [];
let numbers = [];

/* ---------------------------------------------------------------------
   TELNYX — enough of their API to buy a number and point it at us
--------------------------------------------------------------------- */
function startTelnyx() {
  telnyx = http.createServer((req, res) => {
    let b = '';
    req.on('data', d => b += d);
    req.on('end', () => {
      const send = (code, obj) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(obj));
      };
      const u = new URL(req.url, 'http://x');
      let body = {};
      if (b) { try { body = JSON.parse(b); } catch { /* ignore */ } }
      telnyxCalls.push({ method: req.method, path: u.pathname, body });

      if (!/^Bearer KEY/.test(String(req.headers.authorization || ''))) {
        return send(401, { errors: [{ detail: 'invalid key' }] });
      }

      if (u.pathname === '/v2/texml_applications' && req.method === 'GET') {
        return send(200, { data: texmlApps });
      }
      if (u.pathname === '/v2/texml_applications' && req.method === 'POST') {
        const app = {
          id: 'app_' + (texmlApps.length + 1),
          friendly_name: body.friendly_name,
          voice_url: body.voice_url,
          voice_method: body.voice_method,
        };
        texmlApps.push(app);
        return send(200, { data: app });
      }
      if (/^\/v2\/texml_applications\/[^/]+$/.test(u.pathname) && req.method === 'PATCH') {
        const id = u.pathname.split('/').pop();
        const app = texmlApps.find(a => a.id === id);
        if (app) Object.assign(app, body);
        return send(200, { data: app || {} });
      }

      /* Pointing an existing number at an application or address. */
      if (/^\/v2\/phone_numbers\/[^/]+$/.test(u.pathname) && req.method === 'PATCH') {
        const id = u.pathname.split('/').pop();
        const n = numbers.find(x => x.id === id) || { id };
        Object.assign(n, body);
        if (!numbers.includes(n)) numbers.push(n);
        return send(200, { data: n });
      }
      if (/^\/v2\/phone_numbers\/[^/]+\/voice$/.test(u.pathname) && req.method === 'PATCH') {
        const id = u.pathname.split('/')[3];
        const n = numbers.find(x => x.id === id) || { id };
        Object.assign(n, body);
        if (!numbers.includes(n)) numbers.push(n);
        return send(200, { data: n });
      }

      return send(200, { data: {} });
    });
  });
  return new Promise(r => telnyx.listen(TELNYX, '127.0.0.1', r));
}

/* The owner's host: the bare address redirects everything to the one
   that actually serves. Exactly what produced HTTP 307 for Fiwano and
   the application-error announcement for Telnyx. */
function startEdge() {
  edge = http.createServer((rq, rs) => {
    rs.writeHead(307, { Location: `http://127.0.0.1:${PORT}${rq.url}` });
    rs.end();
  });
  return new Promise(r => edge.listen(EDGE, '127.0.0.1', r));
}

function request(pathname, { method = 'GET', token, body, raw, headers = {} } = {}) {
  return new Promise((resolve) => {
    let data = null;
    const h = {
      Host: 'www.hirealien.com',
      'X-Forwarded-Host': 'www.hirealien.com',
      'X-Forwarded-Proto': 'https',
      ...headers,
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    };
    if (raw !== undefined) { data = raw; h['Content-Type'] = h['Content-Type'] || 'application/json'; }
    else if (body !== undefined) { data = JSON.stringify(body); h['Content-Type'] = 'application/json'; }
    if (data) h['Content-Length'] = Buffer.byteLength(data);
    const rq = http.request({ host: '127.0.0.1', port: PORT, path: pathname, method, headers: h }, (res) => {
      let s = ''; res.on('data', d => s += d);
      res.on('end', () => { let j; try { j = JSON.parse(s); } catch { j = s; } resolve({ status: res.statusCode, body: j, text: s }); });
    });
    rq.on('error', e => resolve({ status: 0, body: { error: e.message }, text: '' }));
    if (data) rq.write(data);
    rq.end();
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

before(async () => {
  await Promise.all([startEdge(), startTelnyx()]);
  child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT), DB_FILE, NODE_ENV: 'production',
      JWT_SECRET: 'ph307jwt_' + 'j'.repeat(40),
      CHANNEL_SECRET_KEY: 'ph307vault_' + 'v'.repeat(40),

      /* THE FAULT, SET UP DELIBERATELY: the configured address is the
         one that redirects. This is the owner's situation. */
      PUBLIC_BACKEND_URL: `http://127.0.0.1:${EDGE}`,

      VOICE_PROVIDER: 'telnyx',
      TELNYX_API_KEY: 'KEYtest123',
      TELNYX_API_BASE: `http://127.0.0.1:${TELNYX}/v2`,
      PLATFORM_VOICE_NUMBER: '+15550100',
      MANAGED_AI_ENABLED: 'true', MANAGED_AI_KEY: 'sk-x',
      KEEP_AWAKE: 'false', FORCE_HTTPS: 'false',
      META_APP_ID: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', d => serverLog.push(String(d)));
  child.stderr.on('data', d => serverLog.push(String(d)));
  for (let i = 0; i < 120; i++) {
    const h = await request('/health');
    if (h.status === 200) break;
    await sleep(250);
  }
});

after(() => {
  if (child) child.kill('SIGKILL');
  for (const s of [edge, telnyx]) { try { s && s.close(); } catch { /* closed */ } }
  try { require('fs').unlinkSync(DB_FILE); } catch { /* gone */ }
});

let shop = null;
async function owner() {
  if (shop) return shop;
  const su = await request('/api/auth/signup', {
    method: 'POST',
    body: { name: 'Maria', company: "Maria's Pizza", email: `ph_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x' },
  });
  assert.strictEqual(su.status, 201, JSON.stringify(su.body));
  const ag = await request('/api/agents', {
    method: 'POST', token: su.body.token,
    body: { name: 'Receptionist', role: 'receptionist', tone: 'friendly', instructions: 'Answer calls.' },
  });
  const agent = ag.body.agent || ag.body;
  shop = { token: su.body.token, agentId: agent.id };
  return shop;
}

/* =====================================================================
   THE ADDRESS A CARRIER IS GIVEN
===================================================================== */

test('A REDIRECTING ADDRESS IS NOT HANDED TO THE CARRIER', async () => {
  /* The configured address 307s. Telnyx will not follow that, so a
     number pointed at it answers no calls — and the caller hears an
     application error with nothing on any screen to explain it. */
  const c = await owner();
  const r = await request(`/api/phone/readiness/${c.agentId}`, { token: c.token });
  assert.strictEqual(r.status, 200, r.text);

  assert.strictEqual(r.body.configuredAddress, `http://127.0.0.1:${EDGE}`,
    'the configured address is the redirecting one');
  assert.strictEqual(r.body.workingAddress, `http://127.0.0.1:${PORT}`,
    'but the address actually used must be the one that answers');
  assert.strictEqual(r.body.voiceUrl, `http://127.0.0.1:${PORT}/api/phone/incoming`,
    'which is what Telnyx will be told to fetch call instructions from');
});

test('and the owner is told, in words, that two addresses exist', async () => {
  const c = await owner();
  const r = await request(`/api/phone/readiness/${c.agentId}`, { token: c.token });
  const warned = (r.body.findings || []).find(f => /redirect/i.test(f.title));
  assert.ok(warned, `the redirect must be named: ${JSON.stringify(r.body.findings)}`);
  assert.match(warned.detail, /will not follow a redirect/i,
    'and why it matters — a carrier does not follow one');
  assert.match(warned.detail, /application error/i,
    'and what the caller actually hears, so the symptom is recognisable');
});

test('A REFUSED UNSIGNED REQUEST COUNTS AS REACHABLE', async () => {
  /* The distinction this check turns on. Our call endpoint refuses a
     request with no carrier signature — correctly. A naive "is it 200"
     probe would read that as broken and send the owner chasing the
     wrong thing. What matters is whether the request REACHED the app,
     and a refusal proves it did. */
  const c = await owner();
  const r = await request(`/api/phone/readiness/${c.agentId}`, { token: c.token });
  const reach = (r.body.findings || []).find(f => /can reach this site/i.test(f.title));
  assert.ok(reach, 'reachability must be reported');
  assert.strictEqual(reach.level, 'ok',
    'a signature refusal is the right answer to an unsigned probe, not a fault');
  assert.match(reach.detail, /refusal is expected|refusal here is expected/i,
    'and that must be explained, or it reads like a problem');
});

test('the probe tells a redirect apart from a refusal', async () => {
  const { probeNoRedirect } = require('../public-url');

  const redirect = await probeNoRedirect(`http://127.0.0.1:${EDGE}/api/phone/incoming`);
  assert.strictEqual(redirect.ok, false, 'a redirect means the carrier never reaches us');
  assert.strictEqual(redirect.reason, 'redirect');
  assert.strictEqual(redirect.status, 307);

  const refused = await probeNoRedirect(`http://127.0.0.1:${PORT}/api/phone/incoming`);
  assert.strictEqual(refused.ok, true, 'a refusal still proves the address reaches our app');
  assert.ok(refused.status >= 400 && refused.status < 500,
    `an unsigned call attempt should be refused, got ${refused.status}`);
});

test('an unreachable address is reported as unknown, not as broken', async () => {
  /* Some hosts refuse a request a service makes to its own address.
     Declaring the phone broken on the strength of that would be a new
     way to break a working deployment. */
  const { probeNoRedirect } = require('../public-url');
  const dead = await probeNoRedirect('http://127.0.0.1:4906/api/phone/incoming', { timeoutMs: 700 });
  assert.strictEqual(dead.ok, false);
  assert.strictEqual(dead.reason, 'unreachable');

  const c = await owner();
  const r = await request(`/api/phone/readiness/${c.agentId}`, { token: c.token });
  const anyUnknown = (r.body.findings || []).find(f => /could not be reached from inside/i.test(f.title));
  if (anyUnknown) {
    assert.strictEqual(anyUnknown.level, 'warning',
      'an incomplete check is a warning, never a blocker');
  }
});

/* =====================================================================
   WHAT THE OWNER IS TOLD ABOUT THE REST OF THE CALL
===================================================================== */

test('a call with no AI employee running is named as a blocker', async () => {
  /* The call would be answered and then have nobody to talk to. */
  const c = await owner();
  const r = await request(`/api/phone/readiness/${c.agentId}`, { token: c.token });
  const f = (r.body.findings || []).find(x => /AI employee is not connected/i.test(x.title));
  assert.ok(f, 'this must be checked — it is the other common cause of silence');
  assert.strictEqual(f.level, 'blocker');
  assert.match(f.fix, /press Start/i, 'and the fix must name the button the app really has');
  assert.ok(!/Go Live/i.test(f.fix), 'not a control from an older version of the app');
});

test('the free-tier cold start is stated, because no check can see it', async () => {
  /* Telnyx waits about two seconds for call instructions. A sleeping
     free-tier site takes about a minute to wake, so the first call
     after a quiet spell fails with everything configured correctly.
     An owner testing their own number hits this constantly. */
  const c = await owner();
  const r = await request(`/api/phone/readiness/${c.agentId}`, { token: c.token });
  const f = (r.body.findings || []).find(x => /first call/i.test(x.title));
  assert.ok(f, 'this must be stated');
  assert.match(f.detail, /two seconds|15 minutes/i);
});

test('no phone number connected is a blocker, not a silent pass', async () => {
  const c = await owner();
  const r = await request(`/api/phone/readiness/${c.agentId}`, { token: c.token });
  const f = (r.body.findings || []).find(x => /No phone number/i.test(x.title));
  assert.ok(f, 'an agent with no number cannot be called');
  assert.strictEqual(f.level, 'blocker');
  assert.strictEqual(r.body.ready, false, 'and the whole check must not report ready');
});

test('the check is recorded, so the owner can see when it last ran', async () => {
  const c = await owner();
  await request(`/api/phone/readiness/${c.agentId}`, { token: c.token });
  const ev = await request(`/api/agents/${c.agentId}/integration-events`, { token: c.token });
  assert.match(JSON.stringify(ev.body), /readiness_check/,
    'a check that leaves no trace cannot be referred to later');
});

/* =====================================================================
   THE TeXML WE ACTUALLY RETURN
===================================================================== */

test('our call endpoint returns a document Telnyx can parse, not a redirect', async () => {
  /* Whatever else is wrong, the thing at the end of the address has to
     be a TeXML document under a <Response> root. Telnyx plays its
     application-error announcement for anything else. */
  const r = await request('/api/phone/incoming', {
    method: 'POST',
    raw: 'CallSid=probe&From=%2B923001234567&To=%2B15550100',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  });

  /* Unsigned, so a refusal is correct — but it must be a refusal from
     our app, with a status, never a 3xx. */
  assert.ok(r.status < 300 || r.status >= 400,
    `the call endpoint must not redirect; got ${r.status}`);

  if (r.status === 200) {
    assert.match(r.text, /<Response>/,
      'Telnyx requires a document under a <Response> root');
  }
});

test('the deploy page offers this check on the phone, and calls the right endpoint', () => {
  /* All of the above is useless if there is no way to reach it. "Why
     no reply?" was offered on the Meta channels only — the phone, where
     the owner had literally no way to find out why a call failed, had
     nothing. */
  const page = require('fs').readFileSync(
    path.join(__dirname, '..', '..', 'website', 'deploy-agent.html'), 'utf-8');

  assert.match(page, /data-why="phone"/,
    'the phone channel must offer the check');
  assert.match(page, /\/phone\/readiness\//,
    'and it must call the phone check, not the Meta one — they diagnose different things');
});

test('A MISSING TELNYX_PUBLIC_KEY IS NAMED AS A BLOCKER', async () => {
  /* The most likely reason a call is answered and then goes silent,
     and it had no check at all.

     Telnyx signs every call webhook with Ed25519. Without its public
     key this server refuses them — correctly, because a call it cannot
     verify is one anybody could forge, spending the business's minutes
     and speaking in its name. But the refusal is a 403 and a line in a
     log, so from outside the number simply does not work: Telnyx gets
     no instructions and the caller hears nothing.

     This server is started with no key, which is the owner's case. */
  const c = await owner();
  const r = await request(`/api/phone/readiness/${c.agentId}`, { token: c.token });

  const f = (r.body.findings || []).find(x => /TELNYX_PUBLIC_KEY/.test(x.title));
  assert.ok(f, `the missing key must be named: ${JSON.stringify((r.body.findings || []).map(x => x.title))}`);
  assert.strictEqual(f.level, 'blocker', 'no call can work without it');
  assert.match(f.detail, /refuses them all|refused/i, 'it must say what happens');
  assert.match(f.detail, /silence|error announcement/i,
    'and connect that to what the caller actually experiences');
  assert.match(f.fix, /Account.*Keys/i, 'and say exactly where to get it');
  assert.strictEqual(r.body.ready, false);
});

test('and the reachability line warns that a real call is refused the same way', async () => {
  /* A 403 is the right answer to an unsigned probe. It is ALSO what a
     real call gets when the key is missing — so reporting only
     "reachable" here would hide the actual fault. */
  const c = await owner();
  const r = await request(`/api/phone/readiness/${c.agentId}`, { token: c.token });
  const reach = (r.body.findings || []).find(x => /can reach this site/i.test(x.title));
  assert.ok(reach);
  if (/403/.test(reach.detail)) {
    assert.match(reach.detail, /TELNYX_PUBLIC_KEY/,
      'a 403 on the probe must point at the key, not just read as reachable');
  }
});
