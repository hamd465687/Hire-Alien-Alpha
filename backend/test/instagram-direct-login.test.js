/* =====================================================================
   instagram-direct-login.test.js
   ---------------------------------------------------------------------
   THE OWNER'S INSTRUCTION: "Currently, users are required to connect
   their Instagram account to a Facebook Page first and then proceed
   through the Meta embedded signup/connection flow. I want to remove
   this dependency and implement Meta's official Instagram Login API
   (Instagram OAuth 2.0) ... Do not create our own username/password
   form or collect Instagram passwords directly ... Most importantly,
   do not break, remove, redesign, or modify any other existing website
   functionality ... Ensure existing connected accounts continue
   working."

   That last sentence is why half of this file exists. A replacement
   that works beautifully for the next customer and quietly breaks the
   ones already connected is not a replacement, it is an outage with a
   feature attached.

   WHAT IS PROVED HERE

     1. The person is sent to INSTAGRAM, with the right permissions,
        and with Facebook login turned OFF — one parameter, and the
        whole point: it defaults to ON, and anyone who takes that
        choice is back in the Page-linked flow with a token that does
        not work on Instagram's host.
     2. We never ask for a password. Every credential is Instagram's
        to collect.
     3. The sixty-day token is exchanged, stored, and RENEWED. A token
        that is never renewed expires after sixty days and cannot be
        refreshed — so Instagram would stop delivering messages exactly
        two months after a business connected, with nothing in the
        product to say why.
     4. A reply goes to graph.instagram.com with the Instagram token;
        an account connected the OLD way still goes to
        graph.facebook.com with its Page token. Same adapter, and the
        connection itself says which.
     5. Nothing else moved: WhatsApp and Messenger still authorise
        through Meta exactly as before.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

/* Redirected before anything can require db.js, which fixes its path
   on first load. A test that writes backend/data/db.json leaves it in
   the project and the packaging guard then fails the build. */
const TMP_DB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ig-login-db-'));
process.env.DB_FILE = path.join(TMP_DB_DIR, 'db.json');
/* Customer tokens are encrypted at rest and the vault refuses to work
   without a key — correctly, and a test must therefore supply one
   rather than quietly skip the part of this that stores a token. */
if (!process.env.CHANNEL_SECRET_KEY && !process.env.JWT_SECRET) {
  process.env.CHANNEL_SECRET_KEY = 'ig-login-test-key-0123456789abcdef';
}

const ig = require('../channels/instagram-login');

function withEnv(vars, body) {
  const saved = {};
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try { return body(); } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const CONFIGURED = { INSTAGRAM_APP_ID: '1122334455', INSTAGRAM_APP_SECRET: 'ig-secret' };

/* =====================================================================
   1. THEY SIGN IN AT INSTAGRAM, AND NOWHERE ELSE
===================================================================== */
test('THE PERSON IS SENT TO INSTAGRAM, NOT TO FACEBOOK', () => {
  withEnv(CONFIGURED, () => {
    const url = ig.authorizeUrl({
      redirectUri: 'https://www.hirealien.com/api/oauth/instagram/callback',
      state: 'signed-state',
    });
    assert.ok(url, 'no authorisation URL was built at all');
    const u = new URL(url);

    assert.strictEqual(u.host, 'www.instagram.com',
      `the person is still being sent to ${u.host}. The whole instruction was to stop routing `
      + 'this through Facebook.');
    assert.strictEqual(u.pathname, '/oauth/authorize');
    assert.strictEqual(u.searchParams.get('client_id'), CONFIGURED.INSTAGRAM_APP_ID);
    assert.strictEqual(u.searchParams.get('response_type'), 'code');
    assert.strictEqual(u.searchParams.get('state'), 'signed-state',
      'the state is not passed on, and the state is the only thing that makes a public '
      + 'callback safe');

    /* ONE PARAMETER, AND IT IS THE FEATURE.
       enable_fb_login defaults to TRUE. Left alone, Instagram offers a
       "continue with Facebook" choice — and anyone who takes it is
       back in the Page-linked flow this exists to remove, holding a
       token that does not work on graph.instagram.com. The failure
       would look like a broken connection rather than a wrong button. */
    assert.strictEqual(u.searchParams.get('enable_fb_login'), '0',
      'Facebook login is still offered on Instagram\'s own screen, so the Page dependency can '
      + 'come straight back through the side door — with a token that does not work on '
      + 'Instagram\'s API.');
  });
});

test('and it asks for the two permissions it needs, and no others', () => {
  withEnv(CONFIGURED, () => {
    const u = new URL(ig.authorizeUrl({ redirectUri: 'https://x/cb', state: 's' }));
    const scopes = String(u.searchParams.get('scope')).split(',');

    assert.ok(scopes.includes('instagram_business_basic'),
      `without basic access the connection cannot even be shown with a handle: ${scopes}`);
    assert.ok(scopes.includes('instagram_business_manage_messages'),
      `without message access the AI can see the account and not the messages: ${scopes}`);

    /* The deprecated short names would be silently refused. */
    assert.ok(!scopes.includes('business_basic') && !scopes.includes('business_manage_messages'),
      `the pre-2025 short permission names are still being used: ${scopes}`);

    /* And nothing more. An employee that answers DMs has no business
       holding permission to post to somebody's feed, and every extra
       permission is one more thing App Review asks about and one more
       reason for an owner to hesitate on the consent screen. */
    for (const over of ['instagram_business_content_publish', 'pages_messaging',
      'pages_show_list', 'business_management', 'instagram_basic']) {
      assert.ok(!scopes.includes(over),
        `"${over}" is being requested and is not needed to answer direct messages: ${scopes}`);
    }
  });
});

test('WE NEVER ASK FOR AN INSTAGRAM PASSWORD', () => {
  /* Stated by the owner explicitly, and worth a test of its own
     because it is the kind of shortcut that makes a connection flow
     "simpler" and is both a terms violation and a liability. */
  const src = fs.readFileSync(path.join(__dirname, '..', 'channels', 'instagram-login.js'), 'utf8');
  for (const forbidden of ['password', 'passwd', 'credentials:']) {
    assert.ok(!new RegExp(`['"\`][^'"\`]*${forbidden}`, 'i').test(src)
      || /never see, send or store/i.test(src),
      `instagram-login.js mentions "${forbidden}" in a way that suggests collecting one`);
  }
  /* The sign-in happens on Instagram's host. Nothing here posts to a
     login endpoint. */
  assert.ok(!/instagram\.com\/accounts\/login/i.test(src),
    'something here posts to Instagram\'s login endpoint, which is credential collection');
});

test('and when the server is not set up, it says WHICH credentials are missing', () => {
  withEnv({ INSTAGRAM_APP_ID: undefined, INSTAGRAM_APP_SECRET: undefined }, () => {
    assert.strictEqual(ig.configured(), false);
    assert.strictEqual(ig.authorizeUrl({ redirectUri: 'https://x/cb', state: 's' }), null,
      'an authorisation URL was built with no app id, which sends the owner to a screen that '
      + 'refuses them');

    const said = ig.whatIsMissing();
    assert.match(said, /INSTAGRAM_APP_ID/);
    assert.match(said, /INSTAGRAM_APP_SECRET/);
    /* The distinction that costs an afternoon: these are a different
       pair from META_APP_ID and META_APP_SECRET, on a different page
       of Meta's dashboard. */
    assert.match(said, /NOT the same as/i,
      `the message does not warn that these differ from the Facebook app's credentials: "${said}"`);
  });

  withEnv({ INSTAGRAM_APP_ID: 'x', INSTAGRAM_APP_SECRET: undefined }, () => {
    const said = ig.whatIsMissing();
    assert.match(said, /INSTAGRAM_APP_SECRET/);
    assert.ok(!/INSTAGRAM_APP_ID/.test(said),
      `it names a variable that IS set, which sends the owner to check the wrong one: "${said}"`);
  });
});

/* =====================================================================
   2. THE TOKEN EXCHANGE, AGAINST A STAND-IN THAT BEHAVES LIKE META
===================================================================== */
function metaStandIn({ onCall = () => {} } = {}) {
  return async (url, options = {}) => {
    const u = new URL(String(url));
    onCall({ url: u, options });

    const json = (status, body) => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    });

    if (u.host === 'api.instagram.com' && u.pathname === '/oauth/access_token') {
      const body = new URLSearchParams(String(options.body || ''));
      if (body.get('code') !== 'the-code') {
        return json(400, { error_message: 'Invalid authorization code' });
      }
      /* The real shape: a `data` ARRAY, which the rest of Meta's API
         does not use. Reading it as a flat object yields undefined
         with no error at all. */
      return json(200, {
        data: [{ access_token: 'short-lived-token', user_id: 17841400000000, permissions: 'instagram_business_basic' }],
      });
    }

    if (u.host === 'graph.instagram.com' && u.pathname === '/access_token') {
      if (u.searchParams.get('grant_type') !== 'ig_exchange_token') {
        return json(400, { error: { message: 'wrong grant_type' } });
      }
      return json(200, { access_token: 'long-lived-token', token_type: 'bearer', expires_in: 5183944 });
    }

    if (u.host === 'graph.instagram.com' && u.pathname === '/refresh_access_token') {
      if (u.searchParams.get('grant_type') !== 'ig_refresh_token') {
        return json(400, { error: { message: 'wrong grant_type' } });
      }
      return json(200, { access_token: 'renewed-token', expires_in: 5183944 });
    }

    if (u.host === 'graph.instagram.com' && /\/me$/.test(u.pathname)) {
      return json(200, {
        user_id: '17841400000000', username: 'tonys.pizzeria',
        name: "Tony's Pizzeria", account_type: 'BUSINESS',
      });
    }

    if (u.host === 'graph.instagram.com' && /\/subscribed_apps$/.test(u.pathname)) {
      return json(200, { success: true });
    }

    if (u.host === 'graph.instagram.com' && /\/messages$/.test(u.pathname)) {
      return json(200, { recipient_id: 'IGSID', message_id: 'mid.1' });
    }

    if (u.host === 'graph.facebook.com') {
      return json(200, { message_id: 'fb.mid.1', name: 'A Page' });
    }

    return json(404, { error: { message: `nothing stands in for ${u.host}${u.pathname}` } });
  };
}

async function withFetch(impl, body) {
  const saved = globalThis.fetch;
  globalThis.fetch = impl;
  try { return await body(); } finally { globalThis.fetch = saved; }
}

test('THE CODE BECOMES A SIXTY-DAY TOKEN, IN TWO STEPS', async () => {
  await withEnv(CONFIGURED, () => withFetch(metaStandIn(), async () => {
    const short = await ig.exchangeCode({ code: 'the-code', redirectUri: 'https://x/cb' });
    assert.strictEqual(short.token, 'short-lived-token',
      'the token was not read out of the response — Instagram returns a `data` ARRAY here, '
      + 'unlike the rest of Meta\'s API, and reading it as a flat object yields undefined '
      + 'with no error at all');
    assert.strictEqual(short.userId, '17841400000000');

    const long = await ig.toLongLivedToken(short.token);
    assert.strictEqual(long.token, 'long-lived-token',
      'the short-lived token was never exchanged. A connection built on it reports Connected '
      + 'and goes dead the same afternoon.');
    assert.ok(long.expiresAt, 'no expiry was recorded, so nothing can know when to renew');
    const days = (new Date(long.expiresAt).getTime() - Date.now()) / 86400000;
    assert.ok(days > 55 && days < 65, `the expiry is ${Math.round(days)} days away, not sixty`);
  }));
});

test('the trailing "#_" Instagram adds to the code is removed', async () => {
  /* Meta's documentation calls this out specifically. A code sent with
     it attached is refused as invalid, which reads as though the whole
     flow is broken rather than like one stray character. */
  await withEnv(CONFIGURED, () => withFetch(metaStandIn(), async () => {
    const short = await ig.exchangeCode({ code: 'the-code#_', redirectUri: 'https://x/cb' });
    assert.strictEqual(short.token, 'short-lived-token',
      'the code was sent with its trailing "#_" and Instagram refused it');
  }));
});

test('and the account is read back, so the owner sees their own handle', async () => {
  await withEnv(CONFIGURED, () => withFetch(metaStandIn(), async () => {
    const who = await ig.profile('long-lived-token');
    assert.strictEqual(who.username, 'tonys.pizzeria');
    assert.strictEqual(who.accountType, 'BUSINESS');
    /* `user_id` is the Instagram-scoped id used for messaging; `id` is
       the app-scoped one, and they are different numbers. Sending to
       the wrong one fails with "No profile can be found", which reads
       as though the CUSTOMER does not exist. */
    assert.strictEqual(who.igId, '17841400000000');
  }));
});

test('MESSAGES ARE SUBSCRIBED TO, OR THE CHANNEL ANSWERS NOBODY', async () => {
  /* The step that actually makes messages arrive. Without it the
     credentials work perfectly for sending and nothing ever comes in —
     a connection that tests green and answers nobody, which is the
     worst failure shape in this product because it looks like
     success. */
  const calls = [];
  await withEnv(CONFIGURED, () => withFetch(metaStandIn({ onCall: c => calls.push(c) }), async () => {
    const r = await ig.subscribeToMessages({ igId: '17841400000000', token: 'long-lived-token' });
    assert.ok(r.ok);
  }));

  const sub = calls.find(c => /subscribed_apps/.test(c.url.pathname));
  assert.ok(sub, 'nothing subscribed to the account\'s messages');
  assert.strictEqual(sub.url.host, 'graph.instagram.com',
    `subscribed at ${sub.url.host}, where an Instagram Login token does not work`);
  assert.match(sub.url.pathname, /17841400000000/,
    'subscribed against the wrong account id');
  const fields = new URLSearchParams(String(sub.options.body)).get('subscribed_fields');
  assert.match(fields, /messages/, `"messages" is the field that carries a DM: got "${fields}"`);
  /* message_reactions is a Page field. Asking for a field a product
     does not offer makes the WHOLE subscription fail, so the account
     ends up subscribed to nothing. */
  assert.ok(!/message_reactions/.test(fields),
    `"${fields}" includes a Facebook Page field, which makes the whole subscription fail and `
    + 'leaves the account subscribed to nothing');
});

/* =====================================================================
   3. THE SIXTY DAYS ARE NOT LEFT TO RUN OUT
===================================================================== */
test('A TOKEN PAST THIRTY DAYS IS RENEWED', async () => {
  const db = require('../db');
  const renewal = require('../channels/instagram-token-renewal');

  const owner = await db.createUser({
    name: 'IG Renew', company: 'IG Renew Ltd',
    email: `ig-renew-${Date.now()}@example.test`, passwordHash: 'x',
  });
  const agent = await db.createAgent(owner.id, { name: 'Renewer', role: 'orders' });

  const connectedAt = new Date(Date.now() - 40 * 86400000).toISOString();
  await db.saveChannelBinding(agent.id, owner.id, 'instagram', {
    secrets: {
      loginMethod: 'instagram', igUserToken: 'long-lived-token',
      accessToken: 'long-lived-token', igId: '17841400000000',
    },
    details: {
      tokenExpiresAt: new Date(Date.now() + 20 * 86400000).toISOString(),
      tokenRefreshedAt: connectedAt,
    },
  });

  const r = await renewal.runRenewalSweep({ fetchImpl: metaStandIn() });
  assert.ok(r.refreshed.some(x => x.agentId === agent.id),
    `the token was not renewed: ${JSON.stringify(r)}. An Instagram token expires after sixty `
    + 'days and CANNOT be refreshed afterwards, so this is a channel that goes dead two months '
    + 'after a business connects, with nothing in the product to say why.');

  /* And the NEW token is what is stored, or the renewal was pointless. */
  const after = db.agentsWithChannel('instagram').find(x => x.agentId === agent.id);
  assert.strictEqual(after.secrets.igUserToken, 'renewed-token',
    'the renewal ran and the old token is still stored');
  assert.ok(after.binding.details.tokenExpiresAt,
    'the new expiry was not recorded, so the next sweep cannot tell when to renew again');
  const days = (new Date(after.binding.details.tokenExpiresAt).getTime() - Date.now()) / 86400000;
  assert.ok(days > 55, `the stored expiry is only ${Math.round(days)} days away`);
});

test('a token renewed yesterday is left alone', async () => {
  const db = require('../db');
  const renewal = require('../channels/instagram-token-renewal');

  const owner = await db.createUser({
    name: 'IG Fresh', company: 'IG Fresh Ltd',
    email: `ig-fresh-${Date.now()}@example.test`, passwordHash: 'x',
  });
  const agent = await db.createAgent(owner.id, { name: 'Fresh', role: 'orders' });

  await db.saveChannelBinding(agent.id, owner.id, 'instagram', {
    secrets: { loginMethod: 'instagram', igUserToken: 'long-lived-token', igId: '1784140000111' },
    details: {
      tokenExpiresAt: new Date(Date.now() + 58 * 86400000).toISOString(),
      tokenRefreshedAt: new Date(Date.now() - 2 * 86400000).toISOString(),
    },
  });

  const r = await renewal.runRenewalSweep({ fetchImpl: metaStandIn() });
  assert.ok(!r.refreshed.some(x => x.agentId === agent.id),
    'a token with fifty-eight days left was renewed anyway, which is a request per account per '
    + 'sweep for no reason');
});

test('AND A PAGE-CONNECTED ACCOUNT IS NEVER SENT TO INSTAGRAM TO BE RENEWED', async () => {
  /* The other direction of "existing connections keep working". A Page
     token is not an Instagram Login token; sending it to
     /refresh_access_token would fail, log an error against a channel
     that is working perfectly, and eventually warn the owner that a
     healthy connection is about to break. */
  const db = require('../db');
  const renewal = require('../channels/instagram-token-renewal');

  const owner = await db.createUser({
    name: 'IG Page', company: 'IG Page Ltd',
    email: `ig-page-${Date.now()}@example.test`, passwordHash: 'x',
  });
  const agent = await db.createAgent(owner.id, { name: 'Pager', role: 'orders' });

  await db.saveChannelBinding(agent.id, owner.id, 'instagram', {
    secrets: {
      /* No loginMethod — exactly how every existing connection looks.
         `accessToken` is here because the Facebook route really does
         write it alongside pageAccessToken. Leaving it out made this
         fixture kinder than reality: removing the renewal's filter
         then broke nothing, because a binding with no token at all is
         skipped for a different reason. */
      pageAccessToken: 'a-page-token', accessToken: 'a-page-token',
      pageId: '98765', igId: '17841409999999',
    },
    details: { connectedVia: 'oauth' },
  });

  /* THE GUARD ITSELF, not merely its consequence. Found by mutation:
     removing the filter broke nothing, because a freshly written
     binding is also skipped for being less than a day old — so the
     test was passing on the wrong guard. A real Page connection is
     months old and would sail past that one. */
  const swept = renewal.instagramLoginBindings().map(row => row.agentId);
  assert.ok(!swept.includes(agent.id),
    'a Facebook-Page connection is in the list of accounts to renew. Its token is a Page '
    + 'token, which Instagram\'s refresh endpoint refuses — so a channel that works perfectly '
    + `would log errors and eventually warn the owner it is about to break. Swept: ${swept.join(', ')}`);

  const calls = [];
  const r = await renewal.runRenewalSweep({ fetchImpl: metaStandIn({ onCall: c => calls.push(c) }) });
  assert.ok(!r.refreshed.some(x => x.agentId === agent.id)
    && !r.failed.some(x => x.agentId === agent.id),
    `a Facebook-Page connection was swept for renewal: ${JSON.stringify(r)}`);
  assert.ok(!calls.some(c => /refresh_access_token/.test(c.url.pathname)),
    'a Page token was sent to Instagram\'s refresh endpoint, which fails and then reports a '
    + 'working channel as about to break');
});

/* =====================================================================
   4. THE ADAPTER USES THE RIGHT API FOR THE RIGHT CONNECTION
===================================================================== */
function instagramAdapter(secrets) {
  const InstagramAdapter = require('../channels/adapters/instagram');
  return new InstagramAdapter({ secrets, config: {}, connection: {} });
}

test('A REPLY FROM AN INSTAGRAM-LOGIN ACCOUNT GOES TO INSTAGRAM\'S OWN API', async () => {
  const calls = [];
  await withFetch(metaStandIn({ onCall: c => calls.push(c) }), async () => {
    const adapter = instagramAdapter({
      loginMethod: 'instagram', igUserToken: 'long-lived-token', igId: '17841400000000',
    });
    const sent = await adapter.sendMessage({ to: 'IGSID-1', text: 'Your order is ready.' });
    assert.ok(sent.ok, 'the reply was not sent');
  });

  const send = calls.find(c => /\/messages$/.test(c.url.pathname));
  assert.ok(send, 'no reply was sent anywhere');
  assert.strictEqual(send.url.host, 'graph.instagram.com',
    `the reply went to ${send.url.host}. An Instagram Login token does not work there, and the `
    + 'failure reads as "Invalid OAuth access token" — which looks like a disconnected account '
    + 'rather than the wrong host.');
  assert.match(send.url.pathname, /17841400000000/,
    'the reply was not sent from the connected Instagram account');
  assert.strictEqual(send.options.headers.Authorization, 'Bearer long-lived-token');

  const body = JSON.parse(String(send.options.body));
  assert.strictEqual(body.recipient.id, 'IGSID-1');
  assert.strictEqual(body.message.text, 'Your order is ready.');
  /* messaging_type is a Messenger Platform field. The Instagram Login
     messaging API does not document it, and a request carrying an
     unknown field is rejected — on the one route where the business
     has no Page to fall back on. */
  assert.ok(!('messaging_type' in body),
    `the reply carries a Messenger-only field: ${JSON.stringify(body)}`);
});

test('AND AN EXISTING PAGE-CONNECTED ACCOUNT STILL GOES TO FACEBOOK, UNCHANGED', async () => {
  /* The owner's own words: "Ensure existing connected accounts continue
     working." A binding written before this round has no loginMethod,
     a pageAccessToken and a pageId, and must behave exactly as it did. */
  const calls = [];
  await withFetch(metaStandIn({ onCall: c => calls.push(c) }), async () => {
    const adapter = instagramAdapter({ pageAccessToken: 'a-page-token', pageId: '98765' });
    const sent = await adapter.sendMessage({ to: 'IGSID-2', text: 'Still working.' });
    assert.ok(sent.ok);
  });

  const send = calls.find(c => /\/messages$/.test(c.url.pathname));
  assert.ok(send, 'an existing connection sent nothing at all');
  assert.strictEqual(send.url.host, 'graph.facebook.com',
    `an existing Page connection was switched to ${send.url.host}, where its Page token does `
    + 'not work. Every Instagram account connected before this round would stop replying.');
  assert.match(send.url.pathname, /98765/, 'the reply no longer names the Page');
  assert.strictEqual(send.options.headers.Authorization, 'Bearer a-page-token');

  const body = JSON.parse(String(send.options.body));
  assert.strictEqual(body.messaging_type, 'RESPONSE',
    'the Messenger Platform field was dropped from the route that needs it');
});

test('A RECONNECTED ACCOUNT USES ITS NEW TOKEN, NOT THE OLD PAGE ONE', async () => {
  /* Found by mutation: preferring pageAccessToken over the Instagram
     token broke nothing, because the fixtures each carried only one.
     A real account that was connected through a Page and is then
     reconnected with Instagram Login can hold both — and sending the
     Page token to graph.instagram.com fails as "Invalid OAuth access
     token", which reads as a disconnected account. */
  const calls = [];
  await withFetch(metaStandIn({ onCall: c => calls.push(c) }), async () => {
    const adapter = instagramAdapter({
      loginMethod: 'instagram',
      igUserToken: 'long-lived-token',
      igId: '17841400000000',
      /* Left over from when this account went through a Page. */
      pageAccessToken: 'a-stale-page-token',
      pageId: '98765',
    });
    await adapter.sendMessage({ to: 'IGSID-3', text: 'Reconnected.' });
  });

  const send = calls.find(c => /\/messages$/.test(c.url.pathname));
  assert.ok(send, 'nothing was sent');
  assert.strictEqual(send.options.headers.Authorization, 'Bearer long-lived-token',
    `the stale Page token was used against Instagram's own API: `
    + `${send.options.headers.Authorization}`);
  assert.strictEqual(send.url.host, 'graph.instagram.com');
  assert.match(send.url.pathname, /17841400000000/,
    'the reply was sent from the old Page id rather than the Instagram account');
});

test('and webhook subscription goes to the right host for each', async () => {
  const seen = [];
  await withFetch(metaStandIn({ onCall: c => seen.push(c) }), async () => {
    await instagramAdapter({
      loginMethod: 'instagram', igUserToken: 'tok', igId: '178414',
    }).registerWebhook();
    await instagramAdapter({ pageAccessToken: 'page-tok', pageId: '98765' }).registerWebhook();
  });

  const subs = seen.filter(c => /subscribed_apps/.test(c.url.pathname));
  assert.strictEqual(subs.length, 2, `expected two subscriptions, saw ${subs.length}`);
  assert.strictEqual(subs[0].url.host, 'graph.instagram.com');
  assert.strictEqual(subs[1].url.host, 'graph.facebook.com');

  const igFields = new URLSearchParams(String(subs[0].options.body)).get('subscribed_fields');
  const pageFields = new URLSearchParams(String(subs[1].options.body)).get('subscribed_fields');
  assert.ok(!/message_reactions/.test(igFields),
    `the Instagram Login subscription asks for a Page-only field: "${igFields}"`);
  assert.match(pageFields, /message_reactions/,
    `the Page subscription lost a field it had: "${pageFields}"`);
});

/* =====================================================================
   5. AND NOTHING ELSE MOVED
===================================================================== */
test('WHATSAPP AND MESSENGER STILL AUTHORISE THROUGH META, EXACTLY AS BEFORE', () => {
  /* The owner's instruction was emphatic: change only the Instagram
     connection method. The authorisation URL builder is shared, so
     this is the place a careless change leaks. */
  const connections = fs.readFileSync(path.join(__dirname, '..', 'routes', 'connections.js'), 'utf8');
  const build = connections.slice(connections.indexOf('function buildAuthorizationUrl'));

  assert.match(build, /channel === 'whatsapp' \|\| channel === 'instagram' \|\| channel === 'messenger'/,
    'the Meta branch was changed or removed, so WhatsApp and Messenger may no longer connect');
  assert.match(build, /whatsapp_business_management/, 'the WhatsApp scopes were changed');
  assert.match(build, /pages_messaging/, 'the Messenger scopes were changed');

  /* And Instagram still has its Facebook route underneath, for a
     deployment that has only META_APP_ID. Removing it would break
     every such deployment the moment they reconnect. */
  assert.match(build, /instagram_manage_messages/,
    'the Facebook-Page route for Instagram was deleted, so a deployment with only META_APP_ID '
    + 'can no longer connect Instagram at all');
});

test('THE ROUTE ACTUALLY TAKEN IS INSTAGRAM\'S, NOT JUST DESCRIBED AS SUCH', () => {
  /* Found by mutation: wrapping the Instagram branch in `if (false)`
     broke nothing, because the only check was reading the file's TEXT
     — and the text was still there, around a dead branch. A source
     check cannot tell a live branch from a dead one.

     So the real function is called, with a request shaped like the
     dashboard's. */
  const { buildAuthorizationUrl } = require('../routes/connections');
  assert.strictEqual(typeof buildAuthorizationUrl, 'function',
    'the URL builder is not reachable from a test, so only its source text can be checked');

  const req = { protocol: 'https', get: () => 'www.hirealien.com', body: {} };

  withEnv({ ...CONFIGURED, PUBLIC_BACKEND_URL: 'https://www.hirealien.com' }, () => {
    const url = buildAuthorizationUrl('instagram', 'state-1', req);
    assert.ok(url, 'no Instagram authorisation URL was built');
    const u = new URL(url);
    assert.strictEqual(u.host, 'www.instagram.com',
      `with Instagram credentials present the person is still sent to ${u.host}`);
    assert.strictEqual(u.searchParams.get('redirect_uri'),
      'https://www.hirealien.com/api/oauth/instagram/callback',
      'the callback address is wrong, so Instagram will refuse the whole flow');
  });

  /* And a deployment with ONLY the Facebook credentials still gets the
     Facebook route, rather than an Instagram screen with no app id. */
  withEnv({
    INSTAGRAM_APP_ID: undefined, INSTAGRAM_APP_SECRET: undefined,
    META_APP_ID: '9988776655', PUBLIC_BACKEND_URL: 'https://www.hirealien.com',
  }, () => {
    const url = buildAuthorizationUrl('instagram', 'state-2', req);
    assert.ok(url, 'a deployment with only META_APP_ID can no longer connect Instagram at all');
    assert.match(new URL(url).host, /facebook\.com$/,
      'a deployment with no Instagram credentials was sent to Instagram anyway, where it will '
      + 'be refused for an unrecognised app');
  });

  /* And with neither, nothing is built — so the owner is told which
     credentials to set rather than sent to a screen that refuses
     them. */
  withEnv({
    INSTAGRAM_APP_ID: undefined, INSTAGRAM_APP_SECRET: undefined, META_APP_ID: undefined,
  }, () => {
    assert.strictEqual(buildAuthorizationUrl('instagram', 'state-3', req), null);
  });
});

test('and the setup instructions no longer send people to Facebook', () => {
  const InstagramAdapter = require('../channels/adapters/instagram');
  withEnv(CONFIGURED, () => {
    const setup = InstagramAdapter.setup;
    const steps = (setup.steps || []).join(' ');

    /* Not one STEP may mention Facebook. Two of the old five did:
       connect a Page, then log in with the Facebook account that owns
       it — and the Page link lives in a settings screen on a third
       product, which is where every support conversation started. */
    assert.ok(!/facebook/i.test(steps),
      `a step still sends the owner to Facebook, which is the whole thing that was removed: ${steps}`);
    assert.match(steps, /Professional/i,
      'the one requirement that remains — a Professional account — is no longer mentioned');

    /* And the note says plainly that no Page is needed. An owner who
       has been through the old flow will assume one is until told. */
    assert.match(String(setup.approvalNote), /no Facebook Page is needed/i,
      'it does not say that no Page is needed, which is the thing an owner who has been '
      + 'through the old flow most needs to be told');
  });

  /* And a deployment still on the Facebook route gets the OLD
     instructions, because they are the accurate ones there. Two sets
     of steps are a cost; steps that do not match the screen are
     worse. */
  withEnv({ INSTAGRAM_APP_ID: undefined, INSTAGRAM_APP_SECRET: undefined }, () => {
    const all = [InstagramAdapter.setup.approvalNote, ...(InstagramAdapter.setup.steps || [])].join(' ');
    assert.match(all, /Facebook Page/i,
      'a deployment using the Facebook route is given instructions that do not mention the '
      + 'Page it actually requires');
  });
});

test('the callback route exists and is separate from the Meta one', () => {
  const oauth = fs.readFileSync(path.join(__dirname, '..', 'routes', 'oauth.js'), 'utf8');
  assert.match(oauth, /router\.get\('\/instagram\/callback'/,
    'there is no Instagram Login callback, so Instagram sends the person back to nothing');
  assert.match(oauth, /router\.get\('\/meta\/:channel\/callback'/,
    'the original Meta callback was removed, which breaks WhatsApp and Messenger');

  /* The ordering the Page route learned the hard way: Meta fetches our
     webhook with a challenge INSIDE the subscribe call, and the
     webhook answers 404 until the binding exists. */
  const body = oauth.slice(oauth.indexOf("router.get('/instagram/callback'"));
  const bindingAt = body.indexOf('saveChannelBinding');
  const subscribeAt = body.indexOf('subscribeToMessages');
  assert.ok(bindingAt > 0 && subscribeAt > 0, 'the callback does not both bind and subscribe');
  assert.ok(bindingAt < subscribeAt,
    'the subscription is attempted before the channel binding is written. Meta fetches our '
    + 'webhook with a challenge inside that call and we answer 404, which Meta then reports as '
    + 'a permissions problem — the exact fault the Facebook route shipped for months.');
});
