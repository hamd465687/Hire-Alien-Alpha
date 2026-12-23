/* =====================================================================
   phone-acceptance.test.js — gate 6 of the owner's acceptance script
   ---------------------------------------------------------------------
   "When I click on local phone connection it will assign my AI Telnyx
    number and show it to me, and my choice is either I forward calls
    to it or not. If I click forward then select carrier and that
    setup. Otherwise if I don't want to forward I click Done — then
    using Yolla I will call my Telnyx AI number and talk to it."

   Three things have to be true for that to work, and each had its own
   fault:

     1. A number can be bought WITHOUT the business first typing an
        existing number. It used to be mandatory and then used for
        nothing, which forced everyone down the forwarding path.

     2. The number is returned so it can be shown. No number on screen
        means nothing to call.

     3. A call placed DIRECTLY to that number — from Yolla, or any
        phone — is answered by this business's AI, and that first call
        is what proves the connection.

   A Telnyx stands in for the real one, signed the way Telnyx signs.
===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');

/* THE FIXTURE BUSINESS PAYS US.
   Every test in this file assumed that without saying so: a new
   account used to have a free trial, so a business created seconds ago
   was covered. There is no trial, so the fixture states it. The plan
   is written into the server's own database file — the pattern this
   suite already uses to age accounts and suspend agents. */
const { payInDatabaseFile } = require('./helpers/paying-business');


const PORT = 4987;
const TELNYX = 4986;
const DB_FILE = path.join(os.tmpdir(), `phone-acc-${process.pid}.json`);

/* Telnyx signs with Ed25519, so a real key pair is generated and the
   public half handed to the server. */
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const PUBLIC_KEY_B64 = publicKey.export({ type: 'spki', format: 'der' }).subarray(12).toString('base64');

let child, telnyxMock;
const bought = [];

/* =====================================================================
   WHAT THIS ACCOUNT HAS EVER SOLD — AND WHY IT IS SEPARATE FROM `bought`
   ---------------------------------------------------------------------
   `bought` is an ASSERTION COUNTER: tests clear it so they can say "one
   number was bought by this action". The mock's inventory must not be
   cleared with it, because Telnyx cannot sell the same number twice.

   It used to be the same list, and clearing it let the mock sell
   +16285550100 to three different businesses. Every lookup of that
   number then found the FIRST business's connection, so a later
   business's own test call was answered on somebody else's line and its
   connection was never verified. The failure looked like a routing bug
   in the server; the server was right and the mock was impossible.

   The harness already said this in a comment a few lines down. It just
   was not true.
===================================================================== */
const soldEver = new Set();

function startTelnyx() {
  telnyxMock = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => body += d);
    req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      const p = u.pathname;
      const send = (c, o) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (!/^Bearer KEY/.test(req.headers.authorization || '')) return send(401, { errors: [{ detail: 'bad key' }] });

      if (p === '/v2/balance') return send(200, { data: { balance: '10.00', currency: 'USD' } });

      if (p === '/v2/available_phone_numbers') {
        /* NEVER OFFER A NUMBER THAT HAS ALREADY BEEN SOLD.

           A mock that returns the same two numbers forever let two
           businesses "buy" one number, and a call to it then matched
           whichever connection was created first — so the right
           business's phone looked unverified and another business's
           looked connected. Telnyx cannot sell one number twice, and a
           mock that can hides real routing faults behind a fake one. */
        const ndc = u.searchParams.get('filter[national_destination_code]');
        const base = ndc ? `+1${ndc}555` : '+1628555';
        const taken = soldEver;
        const data = [];
        for (let i = 0; data.length < 2 && i < 50; i++) {
          const n = `${base}${String(100 + i).padStart(4, '0')}`;
          if (!taken.has(n)) {
            data.push({
              phone_number: n,
              features: [{ name: 'voice' }],
              region_information: [{ region_type: 'rate_center', region_name: 'SAN FRANCISCO' }],
            });
          }
        }
        return send(200, { data });
      }

      if (p === '/v2/texml_applications' && req.method === 'GET') return send(200, { data: [] });
      if (p === '/v2/texml_applications') {
        const b = JSON.parse(body || '{}');
        return send(200, { data: { id: 'app_1', friendly_name: b.friendly_name, voice_url: b.voice_url } });
      }

      if (p === '/v2/number_orders' && req.method === 'POST') {
        const b = JSON.parse(body || '{}');
        const n = b.phone_numbers[0].phone_number;
        bought.push({ number: n, connectionId: b.connection_id });
        soldEver.add(n);
        return send(200, {
          data: { id: 'ord_1', status: 'success', phone_numbers: [{ id: 'pn_1', phone_number: n }], connection_id: b.connection_id },
        });
      }
      if (/^\/v2\/number_orders\//.test(p)) {
        return send(200, { data: { id: 'ord_1', status: 'success', phone_numbers: [{ id: 'pn_1', phone_number: bought[0]?.number }] } });
      }
      if (p === '/v2/phone_numbers' && req.method === 'GET') {
        return send(200, { data: [{ id: 'pn_live_1', phone_number: u.searchParams.get('filter[phone_number]') }] });
      }
      if (/^\/v2\/number_lookup\//.test(p)) {
        return send(200, { data: { carrier: { name: 'Verizon Wireless', type: 'mobile' } } });
      }
      return send(404, { errors: [{ detail: 'mock: ' + p }] });
    });
  });
  return new Promise(r => telnyxMock.listen(TELNYX, '127.0.0.1', r));
}

function request(pathname, { method = 'GET', token, body, form, signed } = {}) {
  return new Promise((resolve) => {
    let data = null;
    const headers = { ...(token ? { Authorization: 'Bearer ' + token } : {}) };

    if (form) {
      data = new URLSearchParams(form).toString();
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
    } else if (body !== undefined) {
      data = JSON.stringify(body);
      headers['Content-Type'] = 'application/json';
    }
    if (data) headers['Content-Length'] = Buffer.byteLength(data);

    if (signed && data) {
      const ts = Math.floor(Date.now() / 1000).toString();
      const payload = Buffer.concat([Buffer.from(`${ts}|`), Buffer.from(data)]);
      headers['telnyx-timestamp'] = ts;
      headers['telnyx-signature-ed25519'] = crypto.sign(null, payload, privateKey).toString('base64');
    }

    const req = http.request({ host: '127.0.0.1', port: PORT, path: pathname, method, headers }, (res) => {
      let b = ''; res.on('data', d => b += d);
      res.on('end', () => {
        let p; try { p = JSON.parse(b); } catch { p = b; }
        resolve({ status: res.statusCode, body: p, text: b });
      });
    });
    req.on('error', e => resolve({ status: 0, body: { error: e.message }, text: '' }));
    if (data) req.write(data);
    req.end();
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

before(async () => {
  await startTelnyx();
  child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT), DB_FILE, NODE_ENV: 'production',
      JWT_SECRET: 'phoneacceptancesecret_'.repeat(2),
      VOICE_PROVIDER: 'telnyx',
      TELNYX_API_BASE: `http://127.0.0.1:${TELNYX}`,
      TELNYX_API_KEY: 'KEYphoneacc123',
      TELNYX_PUBLIC_KEY: PUBLIC_KEY_B64,
      PUBLIC_BACKEND_URL: `https://www.hirealien.com`,
      /* A CALL IS ONLY ANSWERED IF THERE IS AN AI TO ANSWER WITH.

         These tests used to pass with no platform AI configured, which
         is exactly the live situation that left callers connected to
         silence. The server now refuses to offer an audio stream it
         cannot put an employee on, so the platform AI has to be
         present for a call to be answered at all — and that refusal
         has tests of its own in ai-not-configured.test.js. */
      MANAGED_AI_ENABLED: 'true',
      MANAGED_AI_KEY: 'sk-test-phone-acceptance',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.resume(); child.stderr.resume();
  for (let i = 0; i < 80; i++) {
    const r = await request('/health');
    if (r.status === 200) return;
    await sleep(250);
  }
  throw new Error('the server under test did not start');
});

after(() => {
  if (child) child.kill('SIGKILL');
  if (telnyxMock) telnyxMock.close();
  try { fs.unlinkSync(DB_FILE); } catch { /* gone */ }
});

async function cafe(tag) {
  const su = await request('/api/auth/signup', {
    method: 'POST',
    body: { name: tag, company: tag + ' Pizza', email: `${tag}_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x' },
  });
  payInDatabaseFile(DB_FILE, su.body.user.id);
  assert.strictEqual(su.status, 201, JSON.stringify(su.body));
  const ag = await request('/api/agents', {
    method: 'POST', token: su.body.token,
    body: { name: 'Order Taker', role: 'orders', tone: 'friendly', instructions: 'Take pizza orders.' },
  });
  const agent = ag.body.agent || ag.body;
  /* Hire Alien AI on for the account, so there is an employee to put on
     the call. Without it the server correctly refuses to open a stream. */
  await request('/api/managed-ai/enable', { method: 'POST', token: su.body.token, body: {} });
  /* The phone result now comes back with the employee, because a number
     is bought and attached as part of creating one. */
  return { token: su.body.token, agentId: agent.id, runtimeKey: agent.runtimeKey, phone: ag.body.phone };
}

test('a number is bought and assigned when the AI employee is created', async () => {
  /* THE OWNER'S LATER REQUEST: "every new agent created, a number is
     bought for it and assigned to it."

     The number used to arrive on a second, separate action — create the
     employee, open the Phone channel, choose a method, press Connect.
     It now arrives with the employee, so this asserts the thing the
     owner will actually see: created, and already has a line. */
  bought.length = 0;
  const c = await cafe('atbirth');

  assert.strictEqual(bought.length, 1,
    `creating an AI employee must buy it exactly one number, but ${bought.length} were bought`);
  assert.strictEqual(bought[0].connectionId, 'app_1',
    'the number must be attached to the TeXML application or calls reach nobody');

  /* And the creating request says so, because that is where the page
     learns the number to show. */
  assert.ok(c.phone, 'the create reply must report what happened to the phone number');
  assert.strictEqual(c.phone.ok, true, `provisioning failed: ${JSON.stringify(c.phone)}`);
  assert.match(c.phone.number, /^\+1\d{10}$/,
    `the number must be a real E.164 number, got ${c.phone.number}`);
  assert.strictEqual(c.phone.number, bought[0].number,
    'the number reported to the owner must be the one actually bought');

  /* It is attached to THIS employee, visible on the phone channel with
     no further setup. */
  const status = await request(`/api/phone/status/${c.agentId}`, { token: c.token });
  const row = (status.body.connections || [])[0];
  assert.ok(row, 'the employee must already have a phone connection');
  assert.strictEqual(row.forwardTo, c.phone.number,
    'the connection must hold the number that was bought for it');
});

test('pressing Connect afterwards uses the number it already has, and buys nothing', async () => {
  /* The flow has to stay honest now that a number arrives earlier. An
     owner who opens the Phone card and presses Connect must be given
     the line their employee already owns — not a second one billed
     every month for the same employee. */
  const c = await cafe('twice');
  bought.length = 0;

  const a = await request(`/api/phone/connect/${c.agentId}`, { method: 'POST', token: c.token, body: { method: 'provisioned', country: 'US' } });
  const b = await request(`/api/phone/connect/${c.agentId}`, { method: 'POST', token: c.token, body: { method: 'provisioned', country: 'US' } });

  assert.strictEqual(a.status, 200);
  assert.strictEqual(b.status, 200);
  assert.strictEqual(a.body.reused, true,
    'the number bought when the employee was created must be the one offered');
  assert.strictEqual(b.body.reused, true, 'and pressing again must change nothing');
  assert.strictEqual(a.body.aiNumber, c.phone.number, 'it must be the employee\'s own number');
  assert.strictEqual(b.body.aiNumber, a.body.aiNumber);
  assert.strictEqual(bought.length, 0,
    `nothing should have been bought, but ${bought.length} number(s) were — that is real money every month`);
});

test('setting up forwarding adopts the number the employee already owns', async () => {
  /* The expensive mistake this guards against: forwarding matches a
     connection on the BUSINESS's own number, which an automatically
     bought connection does not have. Without adoption, choosing to
     forward would buy a SECOND number for the same employee, bill it
     monthly, and hand the owner instructions pointing at the new one
     while the first answered nobody. */
  const c = await cafe('adopt');
  bought.length = 0;

  const r = await request(`/api/phone/connect/${c.agentId}`, {
    method: 'POST', token: c.token,
    body: { method: 'forwarding', phoneNumber: '+14155559876' },
  });

  assert.strictEqual(r.status, 200, `forwarding setup failed: ${JSON.stringify(r.body).slice(0, 300)}`);
  assert.strictEqual(bought.length, 0,
    `choosing to forward bought ${bought.length} more number(s) for an employee that already had one`);
  assert.strictEqual(r.body.aiNumber, c.phone.number,
    'they must be told to forward to the number their employee already owns');
  assert.strictEqual(r.body.reusedOwnNumber, true, 'and the reply must say that is what happened');
  assert.ok(r.body.instructions, 'they still need the forwarding instructions');

  /* One connection, not two. Two would show as two phone lines on the
     card and bill twice. */
  const status = await request(`/api/phone/status/${c.agentId}`, { token: c.token });
  assert.strictEqual((status.body.connections || []).length, 1,
    'the employee must still have exactly one phone connection');
  assert.strictEqual(status.body.connections[0].phoneNumber, '+14155559876',
    'their own number must now be recorded on it, so the forwarded call is attributed to them');
});

test('calling the AI number directly is answered, with no forwarding set up', async () => {
  /* "Otherwise if I don't want to forward I click Done, then using
     Yolla I will call my Telnyx AI number and talk to it." No dial
     code, no carrier — a straight call to the new number. */
  const c = await cafe('direct');
  const conn = await request(`/api/phone/connect/${c.agentId}`, {
    method: 'POST', token: c.token, body: { method: 'provisioned', country: 'US' },
  });
  const aiNumber = conn.body.aiNumber;

  const call = await request('/api/phone/incoming', {
    method: 'POST', signed: true,
    form: { To: aiNumber, From: '+923001112233', CallSid: 'telnyx_call_direct_1' },
  });

  assert.strictEqual(call.status, 200,
    `the call was refused: ${call.status} ${call.text.slice(0, 200)}`);

  /* TeXML, and specifically a bidirectional media stream — that is what
     carries the caller's voice to the AI and the AI's voice back. A
     <Say> alone would mean a recorded message, not a conversation. */
  assert.match(call.text, /<\?xml|<Response>/, `TeXML must come back, got: ${call.text.slice(0, 200)}`);
  assert.match(call.text, /<Stream/i,
    `the call must open a media stream so the AI can speak and listen: ${call.text.slice(0, 300)}`);
  assert.match(call.text, /bidirectional/i,
    'the stream must be two-way, or the caller would be able to hear but not be heard');

  /* And the first real call is what marks it connected. */
  const status = await request(`/api/phone/status/${c.agentId}`, { token: c.token });
  const row = (status.body.connections || []).find(x => x.id === conn.body.connectionId);
  assert.ok(row, 'the connection should be listed');
  assert.strictEqual(row.verified, true,
    'a real call arriving is what proves the connection — pressing a button never did');
});

test('a call to a number nobody owns is answered politely, not with a crash', async () => {
  const call = await request('/api/phone/incoming', {
    method: 'POST', signed: true,
    form: { To: '+16285559999', From: '+923001112233', CallSid: 'telnyx_call_unknown' },
  });
  assert.strictEqual(call.status, 200, 'the carrier must always get valid TeXML back');
  assert.match(call.text, /<Say/i, 'the caller should hear something, not silence');
  assert.ok(!/<Stream/i.test(call.text), 'no AI should be connected for a number we do not know');
});

test('an unsigned call webhook is refused', async () => {
  /* Anyone could otherwise post a call for any number and burn a
     business's minutes. */
  const call = await request('/api/phone/incoming', {
    method: 'POST',
    form: { To: '+16285550100', From: '+923001112233', CallSid: 'forged' },
  });
  assert.ok([401, 403].includes(call.status), `an unsigned webhook must be refused, got ${call.status}`);
});

test('two businesses each get their own number, and calls never cross', async () => {
  const a = await cafe('isoA');
  const b = await cafe('isoB');

  const ca = await request(`/api/phone/connect/${a.agentId}`, { method: 'POST', token: a.token, body: { method: 'provisioned', country: 'US' } });
  const cb = await request(`/api/phone/connect/${b.agentId}`, { method: 'POST', token: b.token, body: { method: 'provisioned', country: 'US' } });

  assert.notStrictEqual(ca.body.aiNumber, cb.body.aiNumber,
    'two businesses must never share a number — minutes are billed per business');

  /* A's number must verify A's connection and leave B's alone. */
  await request('/api/phone/incoming', {
    method: 'POST', signed: true,
    form: { To: ca.body.aiNumber, From: '+923009998877', CallSid: 'iso_call_a' },
  });

  const sa = await request(`/api/phone/status/${a.agentId}`, { token: a.token });
  const sb = await request(`/api/phone/status/${b.agentId}`, { token: b.token });
  const rowA = (sa.body.connections || []).find(x => x.id === ca.body.connectionId);
  const rowB = (sb.body.connections || []).find(x => x.id === cb.body.connectionId);

  assert.strictEqual(rowA.verified, true, "A's call must verify A");
  assert.strictEqual(rowB.verified, false, "A's call must not verify B");
});

test('choosing to forward still works, and gives the carrier-specific code', async () => {
  /* The other branch of the owner's choice: keep the existing number. */
  const c = await cafe('forwarder');

  const r = await request(`/api/phone/connect/${c.agentId}`, {
    method: 'POST', token: c.token,
    body: { method: 'forwarding', phoneNumber: '+14155551111' },
  });

  assert.strictEqual(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  assert.ok(r.body.aiNumber, 'forwarding still needs a number to forward TO');
  assert.strictEqual(r.body.carrierKnown, true, 'the carrier must be identified so the code is right');
  assert.match(r.body.instructions.dialCode || '', /^\*72/,
    `Verizon wireless forwards with *72, got ${r.body.instructions.dialCode}`);
  assert.ok(r.body.instructions.turnOffCode, 'they must be told how to undo it');
});

test('the phone is reported as available, so the card is not greyed out', async () => {
  const c = await cafe('avail');
  await request(`/api/phone/connect/${c.agentId}`, { method: 'POST', token: c.token, body: { method: 'provisioned', country: 'US' } });
  const s = await request(`/api/phone/status/${c.agentId}`, { token: c.token });
  assert.strictEqual(s.body.available, true,
    'availability must follow the carrier being configured, not a legacy shared-number variable');
});
