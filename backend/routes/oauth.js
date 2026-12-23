/* =====================================================================
   routes/oauth.js — where the provider sends the customer back
   ---------------------------------------------------------------------
   These endpoints are PUBLIC by necessity: the provider redirects a
   browser here and there is no session to rely on. Everything that
   makes them safe therefore rests on the signed state.

   THE ORDER OF CHECKS MATTERS
     1. Verify the state signature       — is this our flow at all?
     2. Load the connection it names     — does that flow still exist?
     3. Check the workspace still owns it — has anything changed since?
     4. Only then exchange the code.

   Verifying the state first means a forged callback never causes a
   database read, let alone a token exchange. Reversing steps 1 and 2
   would let anyone probe which connection ids exist.
===================================================================== */

const express = require('express');
const router = express.Router();
const db = require('../db');
const conns = require('../channels/connections');

/* What each channel must subscribe to. "messages" alone is not enough
   for Instagram: without messaging_postbacks a reply to a button is
   silently dropped, which looks like the AI ignoring the customer. */
const SUBSCRIBE_FIELDS = {
  messenger: ['messages', 'messaging_postbacks', 'message_deliveries', 'messaging_optins'],
  instagram: ['messages', 'messaging_postbacks', 'message_reactions'],
  /* WhatsApp needs account_update too: a partial subscription looks
     connected and silently never delivers. */
  whatsapp: ['messages', 'account_update', 'message_template_status_update', 'phone_number_quality_update'],
};

const GRAPH = () => process.env.META_GRAPH_BASE || 'https://graph.facebook.com';
/* See channels/meta-graph.js. */
const { graphVersion } = require('../channels/meta-graph');
const V = graphVersion();

/* The customer's browser lands here, so failures must be a readable
   page rather than JSON. */
function finish(res, { ok, channel, message, detail, agentId }) {
  const site = (process.env.PUBLIC_SITE_URL || process.env.PUBLIC_BACKEND_URL || '').replace(/\/$/, '');
  /* Back to the CHANNELS page for this AI employee — that is where they
     just came from and where the next channel is connected. It used to
     send everyone to the download page instead, which is a confusing
     place to land after connecting WhatsApp. */
  const back = agentId
    ? `${site}/deploy-agent.html?id=${encodeURIComponent(agentId)}`
    : `${site}/deploy-agent.html`;
  res.type('html').send(`<!DOCTYPE html><html><head><meta charset="utf-8">
<title>${ok ? 'Connected' : 'Could not connect'}</title>
<style>
 body{background:#000;color:#FFF0D4;font-family:system-ui,-apple-system,sans-serif;
      display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px}
 .c{max-width:440px;text-align:center}
 .i{font-size:44px;margin-bottom:14px}
 h1{font-size:20px;margin:0 0 10px}
 p{color:#DBB684;line-height:1.6;font-size:14px;margin:0 0 20px}
 a{display:inline-block;background:linear-gradient(135deg,#3DFFD0,#A594FF);color:#000;
   text-decoration:none;padding:11px 22px;border-radius:10px;font-weight:600;font-size:14px}
</style></head><body><div class="c">
<div class="i">${ok ? '&#10003;' : '&#9888;'}</div>
<h1>${ok ? (channel ? channel[0].toUpperCase() + channel.slice(1) + ' connected' : 'Connected') : 'Could not connect'}</h1>
<p>${message}${detail ? '<br><br><small style="color:#B8925F">' + detail + '</small>' : ''}</p>
<a href="${back}">Back to your channels</a>
</div>
<script>
  /* Two ways the customer reached this page, and both must end well.

     In a POP-UP: tell the page behind it, so the channel list updates
     without a refresh, then close ourselves.

     In the SAME TAB: there is nothing behind us to tell, so take them
     back to their channels ourselves. Leaving someone on a dead-end page
     with a link to click is how a connection that actually worked gets
     abandoned half-finished. */
  try {
    if (window.opener) {
      window.opener.postMessage({ source:'hirealien-oauth', ok:${ok}, channel:${JSON.stringify(channel || null)} }, '*');
      setTimeout(function(){ window.close(); }, ${ok ? 1200 : 4000});
    } else {
      var backTo = ${JSON.stringify(back)};
      if (backTo) setTimeout(function(){ window.location.href = backTo; }, ${ok ? 1600 : 5000});
    }
  } catch(e){}
</script></body></html>`);
}

/* Verifies the state and loads the connection it refers to. */
async function resolveState(state) {
  const payload = conns.verifyState(state);
  if (!payload) return { error: 'That authorisation link is invalid or has expired. Please start again.' };

  const connection = db.getConnection(payload.connectionId, payload.workspaceId);
  if (!connection) return { error: 'That connection no longer exists. Please start again.' };
  if (connection.status === conns.STATUS.DISCONNECTED) {
    return { error: 'That connection was disconnected while you were authorising. Please start again.' };
  }
  return { payload, connection };
}

/* ---------------------------------------------------------------------
   META — one callback per channel, as the specification requires.
   They share the code exchange but diverge completely afterwards.
--------------------------------------------------------------------- */
router.get('/meta/:channel/callback', async (req, res) => {
  const channel = req.params.channel;
  if (!['whatsapp', 'instagram', 'messenger'].includes(channel)) {
    return finish(res, { ok: false, message: 'Unknown channel.' });
  }

  // The customer pressed Cancel on Meta's screen. Not an error.
  if (req.query.error) {
    const { payload } = await resolveState(req.query.state) || {};
    if (payload) await db.updateConnection(payload.connectionId, payload.workspaceId, conns.STATUS.NOT_CONNECTED);
    return finish(res, { ok: false, channel, message: 'You cancelled the connection. Nothing was changed.',
      agentId: payload && payload.agentId });
  }

  const resolved = await resolveState(req.query.state);
  /* `payload` is declared on the next line, so it cannot be read here —
     JavaScript treats a const as unusable until its declaration runs.
     Reading it produced "Cannot access 'payload' before initialization"
     and the callback rendered a blank page. The state failed to resolve
     anyway, so there is no agent to return to. */
  if (resolved.error) return finish(res, { ok: false, channel, message: resolved.error });
  const { payload, connection } = resolved;

  const code = String(req.query.code || '');
  if (!code) return finish(res, { ok: false, channel, message: 'Meta did not return an authorisation code.' , agentId: payload && payload.agentId });

  await db.updateConnection(connection.id, payload.workspaceId, conns.STATUS.CONFIGURING);

  try {
    const base = (process.env.PUBLIC_BACKEND_URL || '').replace(/\/$/, '');
    const token = await exchangeMetaCode(code, `${base}/api/oauth/meta/${channel}/callback`);
    const account = await resolveMetaAccount(channel, token);

    await db.setConnectionCredentials(connection.id, { accessToken: account.token || token });
    await db.updateConnection(connection.id, payload.workspaceId, conns.STATUS.CONNECTED, {
      external_account_id: account.accountId,
      external_resource_id: account.resourceId || null,
      display_name: account.displayName,
      display_identifier: account.displayIdentifier || null,
      metadata: { scopes: account.scopes || null, verifyToken: account.verifyToken },
    });

    /* THE BINDING COMES FIRST — see writeChannelBinding for why.

       Meta verifies the callback URL synchronously inside the
       subscription call below, and our webhook cannot answer that
       verification until this exists. Writing it first means a
       subscription failure afterwards leaves a binding with no
       subscription, which the status screen shows as an error and a
       retry fixes: the harmless direction of this pair to get wrong. */
    try {
      await writeChannelBinding(payload, channel, account, token);
    } catch (err) {
      /* If the binding cannot be written the customer is NOT connected,
         whatever the authorisation says — so say so rather than show a
         success page for something that will silently drop messages. */
      await db.logIntegrationEvent(payload.agentId, {
        channel, provider: 'meta', type: 'binding_failed', ok: false, detail: err.message,
      });
      return finish(res, {
        agentId: payload && payload.agentId,
        ok: false, channel,
        message: 'Your account was authorised, but we could not finish connecting it.',
        detail: err.message,
      });
    }

    /* SUBSCRIBE OUR APP TO THEIR PAGE.

       This was missing, and it is the step that actually makes messages
       arrive. Meta does not deliver anything for a Page unless your app
       is subscribed to it — so without this the customer saw
       "Connected", waited, and no message ever came. The worst kind of
       bug: everything reports success and nothing works.

       Done after the credentials are stored so a failure here leaves a
       connection we can retry rather than an orphaned authorisation. */
    let subscribed = false;
    let subscribeError = null;
    if (channel === 'instagram' || channel === 'messenger' || channel === 'whatsapp') {
      /* WHATSAPP WAS EXCLUDED HERE, AND THAT WAS A REAL FAULT.

         It was left to subscribe "later, with the agent's own address".
         Nothing reliably did it, so a WhatsApp connection reported
         Connected while Meta had never been told where to deliver: the
         customer waited and no message ever arrived.

         It now subscribes with the other two, and to THIS server's
         webhook rather than the owner's computer. That matters beyond
         consistency — their laptop is closed at night and behind a home
         router all day, while this server is always reachable. We take
         the message and pass it to their agent. */
      const isWhatsApp = channel === 'whatsapp';
      const pageId = isWhatsApp ? account.accountId : (account.resourceId || account.accountId);
      const pageToken = account.token || token;
      try {
        const graph = (process.env.META_GRAPH_BASE || 'https://graph.facebook.com').replace(/\/$/, '');
        const version = graphVersion();
        const r = await fetch(`${graph}/${version}/${encodeURIComponent(pageId)}/subscribed_apps`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${pageToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify((() => {
            /* WhatsApp lets each account name its own callback, so we
               point it straight at this agent's webhook and hand Meta the
               verify token it will echo back. Messenger and Instagram use
               the single callback set in the App dashboard. */
            const b = { subscribed_fields: SUBSCRIBE_FIELDS[channel] };
            if (isWhatsApp) {
              b.override_callback_uri = `${base}/api/channels/whatsapp/webhook/${payload.agentId}`;
              b.verify_token = account.verifyToken;
            }
            return b;
          })()),
          signal: AbortSignal.timeout(20000),
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok || d.error) throw new Error(d.error?.message || `Meta refused the subscription (${r.status}).`);
        subscribed = true;
      } catch (err) {
        subscribeError = err.message;
      }
    } else {
      subscribed = true;   // channels that need no Meta subscription
    }

    await db.logIntegrationEvent(payload.agentId, {
      channel, provider: 'meta', type: 'oauth_complete', ok: subscribed,
      detail: subscribed
        ? `Connected ${account.displayName || account.accountId}.`
        : `Connected ${account.displayName || account.accountId} but Meta refused the message subscription: ${subscribeError}`,
    });

    if (!subscribed) {
      /* Told plainly rather than shown a success page. A customer who
         believes they are connected and is not will lose real
         enquiries before anyone notices. */
      await db.updateConnection(connection.id, payload.workspaceId, conns.STATUS.ERROR, {
        metadata: { lastError: `Subscription failed: ${subscribeError}` },
      });
      return finish(res, {
      agentId: payload && payload.agentId,
        ok: false, channel,
        message: 'Your account was authorised, but Meta would not let us receive its messages.',
        /* THE OLD TEXT BLAMED THE WRONG THING.

           It said this "usually means the app needs the messaging
           permission reviewed, or you are not an admin of that Page" —
           for every possible failure. When the real error was a 404 on
           callback verification, that sent the owner to App Review for
           a sequencing bug in our own code, and no amount of reviewing
           permissions would ever have fixed it.

           Meta's errors here are distinguishable, so they are
           distinguished. */
        detail: explainSubscribeFailure(subscribeError),
      });
    }

    /* The binding was written before the subscription, above. The
       connection record and the binding are two storage models that
       once never met — authorisation and subscription both succeeded,
       Meta genuinely started sending messages, and our own webhook
       rejected every one because it could not find a binding. Both are
       now written on this path, in the order Meta requires. */

    return finish(res, {
      agentId: payload && payload.agentId,
      ok: true, channel,
      message: `${account.displayName || 'Your account'} is connected. Messages will now reach your AI employee.`,
    });
  } catch (err) {
    await db.updateConnection(connection.id, payload.workspaceId, conns.STATUS.ERROR, {
      metadata: { lastError: err.message },
    });
    await db.logIntegrationEvent(payload.agentId, { channel, provider: 'meta', type: 'oauth_complete', ok: false, detail: err.message });
    return finish(res, { ok: false, channel, message: 'Meta could not complete the connection.', detail: err.message , agentId: payload && payload.agentId });
  }
});

/* The channel binding, written in one place so it can be written at the
   right MOMENT.

   It used to be inlined after the subscription below, and that ordering
   was the whole fault behind:

       Your account was authorised, but Meta would not let us receive
       its messages.
       (#2200) callback verification failed ... HTTP status code 404

   Meta does not take a callback URL on trust. The instant we POST to
   /subscribed_apps it fetches that URL with a hub.challenge and waits
   for the echo, inside that same request. Our webhook handler answers
   404 when it cannot find a channel binding for the agent — and the
   binding did not exist yet, because it was written twenty lines
   further down.

   So Meta asked, we said "not found", and Meta reported it as a
   permissions problem. The old message then sent the owner to request
   App Review for a fault that was ours and was purely about sequence. */
/* Turns Meta's subscription error into the thing to actually go and do.

   Each of these was being reported with one blanket sentence about App
   Review and Page admin rights, which is right for some of them and
   actively misleading for the rest. */
function explainSubscribeFailure(raw) {
  const m = String(raw || '');

  /* A 404 means Meta fetched our callback and our own server said the
     path was not there. That is never a permissions problem. */
  if (/404|not found/i.test(m)) {
    return `${m}. A 404 means Meta called our webhook address and got "not found" — so this is a `
      + 'configuration problem on our side, not a permission on yours. Check that PUBLIC_BACKEND_URL points '
      + 'at the server running this application (not a separate static site), and that opening '
      + 'PUBLIC_BACKEND_URL + "/health" in a browser returns a reply rather than your website\'s 404 page. '
      + 'Then press Connect again.';
  }
  if (/callback verification failed|hub\.challenge|verify.?token/i.test(m)) {
    return `${m}. Meta fetched our webhook address to verify it and did not get the answer it expected. `
      + 'Check META_WEBHOOK_VERIFY_TOKEN matches the token in the Meta dashboard exactly, then press Connect again.';
  }
  if (/5\d\d|timeout|timed out/i.test(m)) {
    return `${m}. Meta could not get a timely reply from our webhook. On a free hosting tier the server sleeps `
      + 'after 15 minutes and the first request can take a minute — open your site, wait for it to load, then press Connect again.';
  }
  if (/permission|scope|review|approved/i.test(m)) {
    return `${m}. This one genuinely is a permission: the app needs that messaging permission granted or reviewed. `
      + 'While testing, make sure your Meta user has a role on the app (App roles → Roles).';
  }
  if (/admin|role|manage/i.test(m)) {
    return `${m}. You need to be an admin of that Page or WhatsApp account to connect it. `
      + 'Check in Meta Business Settings that your user has full control of it, then try again.';
  }
  return `${m}. If this persists, run "Check channels (Meta)" in the admin panel — it tests each setting against Meta directly.`;
}

async function writeChannelBinding(payload, channel, account, token) {
  /* WHO CONNECTED THIS, SO WE CAN BE TOLD WHEN THEY REVOKE IT.

     Meta's deauthorize callback identifies the person by their Meta user
     id and nothing else. Without this stored, a customer who removes
     the app in their Facebook settings leaves us holding a dead token
     and a channel that still reports Connected — which is the most
     confusing state this product can be in, and indistinguishable from
     a bug on our side.

     Fetched with the user token, not the page token, because it is the
     PERSON who grants and revokes. A failure here must not stop the
     connection: knowing who revoked is valuable, but being connected
     matters more. */
  let metaUserId = null;
  try {
    const me = await metaGet(`${GRAPH()}/${V}/me?fields=id`, token);
    metaUserId = me && me.id ? String(me.id) : null;
  } catch (err) {
    console.warn(`[oauth] could not record who connected ${channel}: ${err.message}. `
      + 'If they later remove the app, this channel will have to be reconnected manually.');
  }

  await db.saveChannelBinding(payload.agentId, payload.workspaceId, channel, {
    secrets: {
      pageAccessToken: account.token || token,
      accessToken: account.token || token,
      /* TWO DIFFERENT IDS, AND INSTAGRAM USES BOTH.

         For Instagram, accountId is the Instagram professional account's
         id and resourceId is the id of the Facebook Page it is linked
         to. They are not interchangeable:

           - REPLYING goes to the PAGE id. Meta's Send API reference
             gives POST /{PAGE-ID}/messages and says Instagram uses the
             same endpoint with the Instagram-scoped id as recipient.

           - ROUTING an incoming message matches the INSTAGRAM id,
             because an Instagram webhook puts that id on entry[].id,
             not the Page's.

         Both were previously stored as the Page id, so an Instagram
         message could only be routed via the separate connections
         record. Where that record was absent — the manual connect path
         — the message matched nothing and the webhook logged "no AI
         employee is connected to it": a connected channel that silently
         answered nobody. */
      pageId: account.resourceId || account.accountId,
      igId: channel === 'instagram' ? (account.accountId || account.resourceId) : undefined,
      phoneNumberId: channel === 'whatsapp' ? account.resourceId : undefined,
      wabaId: channel === 'whatsapp' ? account.accountId : undefined,
      verifyToken: account.verifyToken,
      appSecret: process.env.META_APP_SECRET,
    },
    details: {
      displayName: account.displayName || null,
      displayIdentifier: account.displayIdentifier || null,
      connectedVia: 'oauth',
      /* Kept in the clear, not in the encrypted secrets: the
         deauthorize callback has to find bindings BY this value, and
         searching encrypted fields would mean decrypting every
         business's secrets on every callback. A Meta user id is an
         account identifier, not a credential. */
      metaUserId,
    },
  });
}

async function exchangeMetaCode(code, redirectUri) {
  const u = new URL(`${GRAPH()}/${V}/oauth/access_token`);
  u.searchParams.set('client_id', process.env.META_APP_ID || '');
  u.searchParams.set('client_secret', process.env.META_APP_SECRET || '');
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('code', code);

  const r = await fetch(u.toString(), { signal: AbortSignal.timeout(20000) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) {
    const raw = d.error?.message || `Meta refused the authorisation code (${r.status}).`;

    /* TRANSLATE THE TWO THAT ARE SETTINGS, NOT ACCIDENTS.

       "Error validating client secret" told the owner nothing about
       which of their five Meta variables was wrong, and it arrives at
       the very end of a customer's journey — after the login, after the
       permissions — so it looks like a failure of the connection rather
       than a mismatched pair of values pasted weeks earlier.

       Meta's own wording is kept, because searching for it is what
       people do; the cause is appended. */
    if (/client secret/i.test(raw)) {
      throw new Error(`${raw} — META_APP_SECRET does not belong to META_APP_ID. `
        + 'Both must come from the same app, from App settings → Basic. Copy the App secret with "Show" '
        + '(not the Client token, which is a different value on the same page), and check nothing was cut off. '
        + 'If the secret was reset in Meta, the old one stops working immediately.');
    }
    if (/client id|application id|does not exist/i.test(raw)) {
      throw new Error(`${raw} — META_APP_ID is wrong, or the app was deleted. `
        + 'Copy it again from App settings → Basic.');
    }
    throw new Error(raw);
  }
  return d.access_token;
}

/* Each Meta channel identifies its account differently. This is the
   "account-resolution" the specification separates per channel — and
   the reason they cannot share one implementation. */
async function resolveMetaAccount(channel, token) {
  const crypto = require('crypto');
  const verifyToken = crypto.randomBytes(16).toString('hex');

  if (channel === 'whatsapp') {
    const b = await metaGet(`${GRAPH()}/${V}/me/businesses`, token).catch(() => null);
    /* code_verification_status and quality_rating are requested because
       they are how a real, verified business number is told apart from
       the test number Meta hands every new app. */
    const wabas = await metaGet(`${GRAPH()}/${V}/me?fields=businesses{owned_whatsapp_business_accounts{id,name,phone_numbers{id,display_phone_number,verified_name,code_verification_status,quality_rating,platform_type}}}`, token);

    /* EVERY WABA ON EVERY BUSINESS, NOT JUST THE FIRST OF EACH.

       This took businesses.data[0] and then
       owned_whatsapp_business_accounts.data[0]. A business owner with
       two Meta businesses, or two WhatsApp accounts, had one of them
       picked for them at random and no way to tell. */
    const allBiz = wabas?.businesses?.data || [];
    const candidates = [];
    for (const biz of allBiz) {
      for (const waba of (biz.owned_whatsapp_business_accounts?.data || [])) {
        for (const phone of (waba.phone_numbers?.data || [])) {
          candidates.push({ waba, phone });
        }
      }
    }

    if (!candidates.length) {
      const anyWaba = allBiz.some(x => (x.owned_whatsapp_business_accounts?.data || []).length);
      throw new Error(anyWaba
        ? 'That WhatsApp Business account has no phone number yet. Add your business number in Meta (WhatsApp Manager → Phone numbers) and try again.'
        : 'No WhatsApp Business account was found on that Meta account.');
    }

    /* DO NOT CONNECT META'S TEST NUMBER.

       An owner reported their connected WhatsApp showing a "test
       number" even though they had added their own business number to
       Meta for exactly this purpose. Meta gives every new app a free
       test number, it is usually FIRST in this list, and we took
       data[0] — so the thing we connected was a number no customer can
       ever message, and every test of "why is there no reply" was
       doomed before it started.

       A real number is one Meta has verified. The test number is not
       verified, is named "Test Number", and reports no quality rating
       because it has never carried traffic. Anything verified wins;
       between two verified numbers the first is as good a choice as
       any, and the owner can see which was picked. */
    const isTestNumber = (p) => /test\s*number/i.test(p.verified_name || '')
      || String(p.code_verification_status || '').toUpperCase() === 'NOT_VERIFIED'
      || String(p.platform_type || '').toUpperCase() === 'NOT_APPLICABLE';

    const real = candidates.filter(c => !isTestNumber(c.phone));
    const chosen = real[0] || candidates[0];
    const { waba, phone } = chosen;

    if (!real.length) {
      /* Connecting the test number anyway would look like success and
         behave like nothing. Said plainly instead. */
      throw new Error(
        'The only WhatsApp number on that account is the free test number Meta gives new apps, and customers '
        + 'cannot message it. Add your own business number in Meta (WhatsApp Manager → Phone numbers → Add '
        + 'phone number), verify it, then connect again.');
    }
    if (real.length > 1) {
      console.log(`[oauth] ${real.length} verified WhatsApp numbers available; connected ${phone.display_phone_number}.`);
    }
    return {
      accountId: waba.id,
      resourceId: phone.id,
      displayName: phone.verified_name || waba.name || 'WhatsApp Business',
      displayIdentifier: phone.display_phone_number,
      token, verifyToken,
    };
  }

  if (channel === 'messenger') {
    const pages = await metaGet(`${GRAPH()}/${V}/me/accounts?fields=id,name,access_token`, token);
    const page = pages?.data?.[0];
    if (!page) throw new Error('No Facebook Page was found on that account. Create a Page first — it is free.');
    return {
      accountId: page.id,
      displayName: page.name,
      // A Page token, not the user token — this is what sends messages.
      token: page.access_token,
      verifyToken,
    };
  }

  // instagram
  const pages = await metaGet(`${GRAPH()}/${V}/me/accounts?fields=id,name,access_token,instagram_business_account{id,username,name}`, token);
  const pageList = pages?.data || [];
  const withIg = pageList.find(p => p.instagram_business_account);

  /* THE OLD MESSAGE BLAMED THE ONE THING THAT WAS USUALLY FINE.

     An owner whose Instagram account was already Professional was told
     to go and switch it to Professional. They did, repeatedly, and
     nothing changed — because that was never the problem.

     Instagram messaging is reached THROUGH a Facebook Page. Meta only
     reports an instagram_business_account as a field on a Page, so
     this list is empty for three quite different reasons, and only one
     of them is the account type:

       - no Pages came back at all: the Page was not selected during
         Meta's dialog, or the account has no Page
       - Pages came back, but none has Instagram attached: the
         Instagram account is Professional but not LINKED to the Page
       - genuinely still a personal Instagram account

     We can tell the first two apart with certainty, so we do. */
  if (!withIg) {
    if (!pageList.length) {
      throw new Error(
        'No Facebook Page came back from Meta, and Instagram messaging works through a Page. '
        + 'Either no Page was selected while authorising — press Connect again and make sure your Page is ticked '
        + 'on Meta\'s screen — or this Meta account has no Page yet (creating one is free).');
    }
    const names = pageList.map(p => p.name).filter(Boolean).slice(0, 3).join(', ');
    throw new Error(
      `Your Facebook Page${pageList.length > 1 ? 's' : ''} came through${names ? ` (${names})` : ''}, but no Instagram `
      + 'account is linked to it. This is almost always the problem rather than your account type — a Professional '
      + 'Instagram account still has to be connected to the Page. '
      + 'In the Facebook Page: Settings → Linked accounts → Instagram → Connect. '
      + 'Then press Connect here again. '
      + '(If Instagram also still says your account is Personal, switch it in Instagram: Settings → Account type.)');
  }
  const ig = withIg.instagram_business_account;
  return {
    accountId: ig.id,
    resourceId: withIg.id,
    displayName: ig.name || withIg.name,
    displayIdentifier: ig.username ? '@' + ig.username : null,
    token: withIg.access_token,
    verifyToken,
  };
}

async function metaGet(url, token) {
  const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error?.message || `Meta replied ${r.status}.`);
  return d;
}

/* ---------------------------------------------------------------------
   INSTAGRAM, SIGNED IN AT INSTAGRAM
   ---------------------------------------------------------------------
   THE OWNER'S INSTRUCTION: "remove this dependency and implement
   Meta's official Instagram Login API (Instagram OAuth 2.0) so users
   can connect their Instagram Business or Creator accounts directly,
   without needing to link them to a Facebook Page."

   A separate callback from /meta/:channel/callback, on purpose. The
   two flows share nothing but the state: different host, different
   token exchange, a second exchange for a long-lived token, a
   different id for the account and a different place to subscribe. The
   Page route is left exactly as it was, and a connection records which
   one made it — so an existing Instagram connection keeps working and
   is never re-authorised.

   The ORDER here is the order the Page route had to learn the hard
   way: credentials, then the binding, THEN the subscription. Meta
   fetches our webhook with a challenge inside the subscribe call, and
   our webhook answers 404 until the binding exists.
--------------------------------------------------------------------- */
router.get('/instagram/callback', async (req, res) => {
  const channel = 'instagram';
  const ig = require('../channels/instagram-login');

  /* Instagram puts a refusal in the query rather than failing the
     request, and the person is standing in front of this page. */
  if (req.query.error) {
    const said = String(req.query.error_description || req.query.error);
    return finish(res, {
      ok: false, channel,
      message: /denied|cancel/i.test(said)
        ? 'The connection was cancelled on Instagram\'s screen, so nothing was changed.'
        : 'Instagram would not complete the connection.',
      detail: /denied|cancel/i.test(said) ? null : said,
    });
  }

  const resolved = await resolveState(req.query.state);
  if (resolved.error) return finish(res, { ok: false, channel, message: resolved.error });
  const { payload, connection } = resolved;

  const code = String(req.query.code || '');
  if (!code) {
    return finish(res, {
      ok: false, channel, agentId: payload && payload.agentId,
      message: 'Instagram did not return an authorisation code.',
    });
  }

  if (!ig.configured()) {
    return finish(res, {
      ok: false, channel, agentId: payload && payload.agentId,
      message: 'Instagram Login is not set up on this server.',
      detail: ig.whatIsMissing(),
    });
  }

  await db.updateConnection(connection.id, payload.workspaceId, conns.STATUS.CONFIGURING);

  try {
    const base = (process.env.PUBLIC_BACKEND_URL || '').replace(/\/$/, '');
    const redirectUri = `${base}/api/oauth/instagram/callback`;

    const short = await ig.exchangeCode({ code, redirectUri });
    /* SIXTY DAYS, NOT AN HOUR. The short-lived token would stop
       working almost immediately; a connection built on it reports
       Connected and goes dead the same afternoon. */
    const long = await ig.toLongLivedToken(short.token);
    const who = await ig.profile(long.token);

    const igId = who.igId || short.userId;
    if (!igId) {
      throw new Error('Instagram did not say which account was connected.');
    }

    /* A PERSONAL ACCOUNT CANNOT RECEIVE MESSAGES THROUGH THE API, and
       saying so here — while we know it — is far better than letting
       them discover it when a customer's first message goes nowhere.
       Checked against what Instagram itself reports rather than
       guessed at, which is what the old thirteen-line message was
       reduced to doing. */
    if (who.accountType && !/BUSINESS|MEDIA_CREATOR|CREATOR/i.test(who.accountType)) {
      throw new Error(`That Instagram account is a ${String(who.accountType).toLowerCase()} `
        + 'account, and only a Professional one (Business or Creator) can receive messages '
        + 'through the API. In Instagram: Settings -> Account type and tools -> Switch to '
        + 'professional account. It is free, reversible, and needs no Facebook Page.');
    }

    const verifyToken = conns.newVerifyToken
      ? conns.newVerifyToken()
      : require('crypto').randomBytes(16).toString('hex');

    await db.setConnectionCredentials(connection.id, { accessToken: long.token });
    await db.updateConnection(connection.id, payload.workspaceId, conns.STATUS.CONNECTED, {
      external_account_id: igId,
      external_resource_id: null,
      display_name: who.name || who.username || 'Instagram',
      display_identifier: who.username ? '@' + who.username : null,
      metadata: {
        scopes: ig.SCOPES.join(','),
        verifyToken,
        /* WRITTEN DOWN, NOT INFERRED. Which flow made a connection
           decides which host its token works on, and guessing from the
           shape of a token is exactly the sort of cleverness that
           breaks silently a year later. */
        loginMethod: 'instagram',
        tokenExpiresAt: long.expiresAt,
        accountType: who.accountType || null,
      },
    });

    /* The binding first: Meta fetches our webhook with a challenge
       inside the subscribe call below, and the webhook answers 404
       until this exists. The Page route learned this the hard way and
       reported it as a permissions problem for months. */
    try {
      await db.saveChannelBinding(payload.agentId, payload.workspaceId, channel, {
        secrets: {
          /* Named for what it is. The adapter reads `loginMethod` and
             uses graph.instagram.com with this token; a Page-connected
             account keeps its pageAccessToken and graph.facebook.com.
             Two credentials for two different APIs, not one field
             doing both jobs. */
          loginMethod: 'instagram',
          igUserToken: long.token,
          accessToken: long.token,
          igId,
          pageId: igId,
          verifyToken,
          /* The signature on an Instagram Login webhook is made with
             the INSTAGRAM app secret, which is a different value from
             META_APP_SECRET. Using the wrong one rejects every
             incoming message as unsigned. */
          appSecret: process.env.INSTAGRAM_APP_SECRET || process.env.META_APP_SECRET,
        },
        details: {
          displayName: who.name || who.username || null,
          displayIdentifier: who.username ? '@' + who.username : null,
          connectedVia: 'instagram_login',
          igUserId: igId,
          tokenExpiresAt: long.expiresAt,
        },
      });
    } catch (err) {
      await db.logIntegrationEvent(payload.agentId, {
        channel, provider: 'instagram', type: 'binding_failed', ok: false, detail: err.message,
      });
      return finish(res, {
        ok: false, channel, agentId: payload.agentId,
        message: 'Your Instagram account was authorised, but we could not finish connecting it.',
        detail: err.message,
      });
    }

    /* The step that actually makes messages arrive. Without it the
       credentials work for sending and nothing ever comes in — a
       connection that tests green and answers nobody. */
    let subscribed = false;
    let subscribeError = null;
    try {
      await ig.subscribeToMessages({ igId, token: long.token });
      subscribed = true;
    } catch (err) {
      subscribeError = ig.explainFailure(err.message);
    }

    await db.logIntegrationEvent(payload.agentId, {
      channel, provider: 'instagram', type: 'oauth_complete', ok: true,
      detail: `Connected @${who.username || igId} with Instagram Login`
        + (subscribed ? ' and subscribed to messages.' : '. Messages are NOT subscribed yet.'),
    });

    return finish(res, {
      ok: true, channel, agentId: payload.agentId,
      message: subscribed
        ? `Instagram is connected${who.username ? ` as @${who.username}` : ''}. Direct messages `
          + 'will now reach your AI employee. No Facebook Page was needed.'
        : `Instagram is connected${who.username ? ` as @${who.username}` : ''}, but we could not `
          + 'switch on message delivery yet.',
      detail: subscribeError,
    });
  } catch (err) {
    await db.updateConnection(connection.id, payload.workspaceId, conns.STATUS.ERROR, {
      last_error: err.message,
    });
    await db.logIntegrationEvent(payload.agentId, {
      channel, provider: 'instagram', type: 'oauth_complete', ok: false, detail: err.message,
    });
    return finish(res, {
      ok: false, channel, agentId: payload && payload.agentId,
      message: 'Instagram could not complete the connection.',
      detail: ig.explainFailure(err.message),
    });
  }
});

/* ---------------------------------------------------------------------
   SHOPIFY — an integration, not a channel. It never receives chat.
--------------------------------------------------------------------- */
router.get('/shopify/callback', async (req, res) => {
  const resolved = await resolveState(req.query.state);
  if (resolved.error) return finish(res, { ok: false, channel: 'shopify', message: resolved.error , agentId: payload && payload.agentId });
  const { payload, connection } = resolved;

  const shop = String(req.query.shop || '');
  const code = String(req.query.code || '');
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(shop)) {
    return finish(res, { ok: false, channel: 'shopify', message: 'Shopify returned an unexpected shop address.' , agentId: payload && payload.agentId });
  }

  /* Shopify signs the callback itself. Checking it stops a forged
     redirect attaching an attacker's shop to this agent. */
  if (process.env.SHOPIFY_API_SECRET && !verifyShopifyHmac(req.query, process.env.SHOPIFY_API_SECRET)) {
    return finish(res, { ok: false, channel: 'shopify', message: 'Shopify signature check failed.' , agentId: payload && payload.agentId });
  }

  await db.updateConnection(connection.id, payload.workspaceId, conns.STATUS.CONFIGURING);
  try {
    const r = await fetch(`https://${shop}/admin/oauth/access_token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: process.env.SHOPIFY_API_KEY,
        client_secret: process.env.SHOPIFY_API_SECRET,
        code,
      }),
      signal: AbortSignal.timeout(20000),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.access_token) throw new Error(d.error_description || `Shopify refused the code (${r.status}).`);

    await db.setConnectionCredentials(connection.id, { accessToken: d.access_token });
    await db.updateConnection(connection.id, payload.workspaceId, conns.STATUS.CONNECTED, {
      external_account_id: shop,
      display_name: shop.replace('.myshopify.com', ''),
      display_identifier: shop,
      metadata: { shopDomain: shop, scopes: d.scope || null },
    });
    await db.logIntegrationEvent(payload.agentId, { channel: 'shopify', provider: 'shopify', type: 'oauth_complete', ok: true, detail: `Installed on ${shop}.` });

    return finish(res, {
      agentId: payload && payload.agentId,
      ok: true, channel: 'shopify',
      message: `${shop} is connected. Your AI employee can now look up products and orders when a customer asks.`,
    });
  } catch (err) {
    await db.updateConnection(connection.id, payload.workspaceId, conns.STATUS.ERROR, { metadata: { lastError: err.message } });
    return finish(res, { ok: false, channel: 'shopify', message: 'Shopify could not complete the installation.', detail: err.message , agentId: payload && payload.agentId });
  }
});

function verifyShopifyHmac(query, secret) {
  const crypto = require('crypto');
  const { hmac, signature, ...rest } = query;
  if (!hmac) return false;
  const message = Object.keys(rest).sort().map(k => `${k}=${rest[k]}`).join('&');
  const expected = crypto.createHmac('sha256', secret).update(message).digest('hex');
  const a = Buffer.from(expected), b = Buffer.from(String(hmac));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = router;
