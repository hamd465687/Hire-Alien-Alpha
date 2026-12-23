/* =====================================================================
   meta-readiness.test.js — "no reply comes back", diagnosed
   ---------------------------------------------------------------------
   The owner connected Instagram, WhatsApp and Messenger, messaged the
   business from a second account, and nothing came back. Every screen
   said Connected, and every screen was telling the truth: the message
   never arrived here, because Meta never sent it.

   Meta's Messenger Platform webhooks documentation:

     "Standard Access delivers notifications only from people with a
      role on your app, such as admins, developers and testers."

   Receiving messages from ordinary customers needs Advanced Access,
   which needs App Review. A second personal account has no role, so
   Meta dropped the message. Nothing on this side could have fixed it,
   and nothing on this side could even see it.

   These tests drive the check against a Graph API mock that behaves the
   way the real one does for each of the conditions that actually cause
   silence — expired token, missing permission, app not subscribed,
   wrong callback address, account unsubscribed — and require that each
   one is both FOUND and EXPLAINED in words an owner can act on.
===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');

const GRAPH_PORT = 4968;

/* What the mock Graph API should pretend this round. Each test sets the
   parts it cares about. */
let state;

function resetState() {
  state = {
    tokenValid: true,
    tokenExpiresAt: 0,                       // 0 means "never expires"
    scopes: ['pages_messaging', 'instagram_manage_messages', 'whatsapp_business_messaging', 'pages_manage_metadata'],
    appSubscriptions: [
      { object: 'page', callback_url: 'https://www.hirealien.com/api/channels/meta/webhook', fields: [{ name: 'messages' }], active: true },
      { object: 'instagram', callback_url: 'https://www.hirealien.com/api/channels/meta/webhook', fields: [{ name: 'messages' }], active: true },
      { object: 'whatsapp_business_account', callback_url: 'https://www.hirealien.com/api/channels/meta/webhook', fields: [{ name: 'messages' }], active: true },
    ],
    accountSubscribed: [{ id: 'APP1', subscribed_fields: ['messages'] }],
    appTokenAccepted: true,
  };
}

let graph;
let readiness;

before(async () => {
  resetState();
  graph = http.createServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      const p = u.pathname;
      const send = (code, obj) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(obj));
      };

      /* debug_token — validity, expiry and the scopes actually granted. */
      if (/\/debug_token$/.test(p)) {
        if (!state.appTokenAccepted) {
          return send(400, { error: { message: 'Invalid OAuth access token.', code: 190 } });
        }
        return send(200, {
          data: {
            app_id: 'APP1',
            is_valid: state.tokenValid,
            expires_at: state.tokenExpiresAt,
            scopes: state.scopes,
            ...(state.tokenValid ? {} : { error: { message: 'Session has expired.', code: 190 } }),
          },
        });
      }

      /* The app's own webhook subscriptions. */
      if (/\/APP1\/subscriptions$/.test(p)) {
        return send(200, { data: state.appSubscriptions });
      }

      /* The Page's or account's subscription to this app. */
      if (/\/subscribed_apps$/.test(p)) {
        return send(200, { data: state.accountSubscribed });
      }

      return send(404, { error: { message: 'mock: ' + p } });
    });
  });
  await new Promise(r => graph.listen(GRAPH_PORT, '127.0.0.1', r));

  process.env.META_GRAPH_BASE = `http://127.0.0.1:${GRAPH_PORT}`;
  readiness = require('../channels/meta-readiness');
});

after(() => {
  if (graph) graph.close();
  delete process.env.META_GRAPH_BASE;
});

const BASE = {
  appId: 'APP1',
  appSecret: 'secret1',
  publicBackendUrl: 'https://www.hirealien.com',
};

function secretsFor(channelId) {
  if (channelId === 'whatsapp') {
    return { accessToken: 'tok_wa', phoneNumberId: 'PHONE1', wabaId: 'WABA1' };
  }
  if (channelId === 'instagram') {
    return { pageAccessToken: 'tok_ig', igId: 'IG1', pageId: 'PAGE1' };
  }
  return { pageAccessToken: 'tok_fb', pageId: 'PAGE1' };
}

async function run(channelId, mutate) {
  resetState();
  if (mutate) mutate();
  return readiness.check({ ...BASE, channelId, secrets: secretsFor(channelId) });
}

const titles = r => r.findings.map(f => f.title).join(' | ');
const blockersOf = r => r.findings.filter(f => f.level === 'blocker');

test('a healthy connection reports ready, for all three Meta channels', async () => {
  for (const channelId of ['whatsapp', 'instagram', 'messenger']) {
    const r = await run(channelId);
    assert.strictEqual(r.ready, true,
      `${channelId} should have nothing blocking it, found: ${JSON.stringify(blockersOf(r), null, 1)}`);
  }
});

test('THE ACCESS LEVEL IS ALWAYS STATED, because it cannot be detected', async () => {
  /* The most important assertion in this file. Everything checkable can
     pass while messages still never arrive, so the owner must be told
     about the role requirement every single time — not only when
     something else is wrong. */
  for (const channelId of ['whatsapp', 'instagram', 'messenger']) {
    const r = await run(channelId);
    const text = JSON.stringify(r.findings);

    assert.match(text, /role on your app|Standard Access/i,
      `${channelId} must explain that Standard Access only delivers messages from people with a role `
      + `on the app — this is why messaging from a second account produces nothing at all. Got: ${titles(r)}`);
    assert.match(text, /Tester/i,
      'it must say how to test now: add that account as a Tester in the Meta app dashboard');
    assert.match(text, /Advanced Access/i,
      'it must say what real customers need: Advanced Access via App Review');
  }
});

test('Instagram is told about the Connected Tools toggle', async () => {
  /* An Instagram professional account will not forward messages at all
     unless "Allow Access to Messages" is on, and it is off by default.
     It is set in the Instagram app, so nothing here can detect it. */
  const r = await run('instagram');
  const text = JSON.stringify(r.findings);
  assert.match(text, /Allow Access to Messages/i,
    `Instagram must mention the Connected Tools setting, got: ${titles(r)}`);
  assert.match(text, /professional account/i,
    'it must mention that the account has to be a professional account');
});

test('an expired token is a blocker, and says to reconnect', async () => {
  const r = await run('messenger', () => {
    state.tokenValid = false;
  });
  assert.strictEqual(r.ready, false, 'an invalid token must block');
  const b = blockersOf(r);
  assert.ok(b.some(f => /no longer valid/i.test(f.title)),
    `an invalid token must be reported plainly, got: ${titles(r)}`);
  assert.match(JSON.stringify(b), /[Rr]econnect/,
    'and it must say what to do about it');
});

test('a token that expires soon is a warning before it goes silent', async () => {
  /* The failure this prevents: replies stop one morning with no other
     sign, because the token quietly reached its expiry. */
  const r = await run('messenger', () => {
    state.tokenExpiresAt = Math.floor((Date.now() + 5 * 86400000) / 1000);
  });
  const text = JSON.stringify(r.findings);
  assert.match(text, /expires in 5 days/i, `the owner should be warned early, got: ${titles(r)}`);
  assert.strictEqual(r.ready, true, 'an expiry that has not happened yet must not be treated as broken');
});

test('a missing messaging permission is caught even though the token is valid', async () => {
  /* The case that looks completely healthy: a live token that simply
     does not carry the permission messaging needs. */
  const r = await run('instagram', () => {
    state.scopes = ['instagram_basic', 'pages_manage_metadata'];
  });
  assert.strictEqual(r.ready, false);
  assert.ok(blockersOf(r).some(f => /instagram_manage_messages/.test(f.title)),
    `the missing permission must be named, got: ${titles(r)}`);
});

test('an app that is not subscribed to messages webhooks is caught', async () => {
  const r = await run('whatsapp', () => {
    state.appSubscriptions = state.appSubscriptions.filter(s => s.object !== 'whatsapp_business_account');
  });
  assert.strictEqual(r.ready, false);
  assert.ok(blockersOf(r).some(f => /not subscribed to whatsapp_business_account/i.test(f.title)),
    `a missing app-level subscription must be reported, got: ${titles(r)}`);
});

test('an app subscribed WITHOUT the messages field is caught', async () => {
  /* Subscribing to the object but not to "messages" is a real and
     common half-configuration: it looks done in the dashboard. */
  const r = await run('messenger', () => {
    state.appSubscriptions = [{
      object: 'page', callback_url: 'https://www.hirealien.com/api/channels/meta/webhook',
      fields: [{ name: 'messaging_postbacks' }], active: true,
    }];
  });
  assert.strictEqual(r.ready, false);
  assert.ok(blockersOf(r).some(f => /not to the "messages" field/i.test(f.title)),
    `got: ${titles(r)}`);
});

test('a callback pointing at a different server is reported', async () => {
  /* After moving deployments, or after a development tunnel is closed,
     Meta keeps delivering to the old address. Everything looks right
     here and the messages are going somewhere else entirely. */
  const r = await run('messenger', () => {
    state.appSubscriptions = [{
      object: 'page', callback_url: 'https://old-tunnel.loca.lt/api/channels/meta/webhook',
      fields: [{ name: 'messages' }], active: true,
    }];
  });
  const text = JSON.stringify(r.findings);
  assert.match(text, /different address/i, `got: ${titles(r)}`);
  assert.match(text, /old-tunnel\.loca\.lt/, 'the address Meta is actually using must be shown');
});

test('a switched-off subscription is a blocker', async () => {
  const r = await run('messenger', () => {
    state.appSubscriptions = [{
      object: 'page', callback_url: 'https://www.hirealien.com/api/channels/meta/webhook',
      fields: [{ name: 'messages' }], active: false,
    }];
  });
  assert.strictEqual(r.ready, false);
  assert.ok(blockersOf(r).some(f => /switched off/i.test(f.title)), `got: ${titles(r)}`);
});

test('an account that has been unsubscribed behind our back is caught', async () => {
  /* We subscribe the Page when the channel is connected, but it can be
     unsubscribed afterwards in Meta's own settings. The connection here
     still looks healthy and no message ever arrives again. */
  const r = await run('messenger', () => {
    state.accountSubscribed = [];
  });
  assert.strictEqual(r.ready, false);
  assert.ok(blockersOf(r).some(f => /not subscribed to the app any more/i.test(f.title)),
    `got: ${titles(r)}`);
});

test('every finding tells the owner what to DO, not just what is wrong', async () => {
  /* A diagnosis with no remedy is another dead end, and dead ends are
     the whole complaint. */
  const r = await run('instagram', () => {
    state.tokenValid = false;
    state.accountSubscribed = [];
  });
  for (const f of blockersOf(r)) {
    assert.ok(f.fix && f.fix.length > 10,
      `the blocker "${f.title}" has no instruction attached — the owner is left guessing`);
  }
});

test('Meta being unreachable is a warning, not a false all-clear', async () => {
  /* If we cannot check, we must not imply everything is fine. */
  const saved = process.env.META_GRAPH_BASE;
  process.env.META_GRAPH_BASE = 'http://127.0.0.1:1';   // nothing listening
  try {
    const r = await readiness.check({ ...BASE, channelId: 'messenger', secrets: secretsFor('messenger') });
    const text = JSON.stringify(r.findings);
    assert.match(text, /could not|would not tell us/i,
      `an unreachable Graph API must be reported, got: ${titles(r)}`);
  } finally {
    process.env.META_GRAPH_BASE = saved;
  }
});

test('the callback address the owner should paste into Meta is returned', async () => {
  const r = await run('messenger');
  assert.strictEqual(r.callbackUrl, 'https://www.hirealien.com/api/channels/meta/webhook',
    'the exact address to configure in Meta must be shown, so it cannot be mistyped');
});
