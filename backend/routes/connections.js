/* =====================================================================
   routes/connections.js — the generic connection API
   ---------------------------------------------------------------------
   Three endpoints serve every channel:

     POST   /api/agents/:agentId/connections            start
     GET    /api/agents/:agentId/connections            status
     DELETE /api/agents/:agentId/connections/:connId    disconnect

   Adding a channel adds no route here. The channel name is a value,
   not a branch — which is what the specification means by "adding a new
   channel must require only a new ChannelAdapter".

   THE WORKSPACE IS NEVER TAKEN FROM THE REQUEST.
   It is derived from the authenticated session on every call. A
   workspace_id in a request body would let anyone attach their
   WhatsApp to anyone else's agent.
===================================================================== */

const express = require('express');
const router = express.Router();
const db = require('../db');
const agentLink = require('../agent-link');
const { requireAuth } = require('../middleware');
const conns = require('../channels/connections');
const registry = require('../channels/registry');
const netCheck = require('../net-check');

registry.loadAll();

/* Which channels offer an official authorisation screen. Those that do
   must never show a "paste your token" box — the specification is
   explicit that we do not build custom login screens for providers who
   supply one. */
const OAUTH_CHANNELS = new Set(['whatsapp', 'instagram', 'messenger']);

router.use(requireAuth);

/* ---------------------------------------------------------------------
   START A CONNECTION
--------------------------------------------------------------------- */
router.post('/:agentId/connections', async (req, res) => {
  /* Refused on the server, not just hidden in the browser. */
  {
    const channel = String(req.body?.channel || '');
    /* Asked about THIS AI employee: a plan belongs to an employee, so
       all three ways in have to ask the same question about the same
       employee, or an uncovered one reaches a channel by whichever
       route was left asking about the account. */
    const denied = require('../plan-guard').checkChannel(req.userId, channel, req.params.agentId);
    if (denied) return res.status(denied.status).json(denied.body);
  }
  const { agentId } = req.params;
  const workspaceId = req.userId;              // from the session, never the body
  const channel = String(req.body?.channel || '').trim();

  if (!conns.CHANNELS.includes(channel)) {
    return res.status(400).json({ error: `Unknown channel. Choose one of: ${conns.CHANNELS.join(', ')}.` });
  }

  const connection = await db.createConnection({ workspaceId, agentId, channel });
  if (!connection) return res.status(404).json({ error: 'Agent not found.' });

  await db.logIntegrationEvent(agentId, { channel, type: 'connection_started', ok: true, detail: `Connection ${connection.id} opened.` });

  /* A channel with an official authorisation screen returns a URL and
     waits. One without (website, phone) is configured directly. */
  if (OAUTH_CHANNELS.has(channel)) {
    const state = conns.signState({ connectionId: connection.id, workspaceId, agentId, channel });
    const authorizationUrl = buildAuthorizationUrl(channel, state, req);

    if (!authorizationUrl) {
      await db.updateConnection(connection.id, workspaceId, conns.STATUS.ERROR, {
        metadata: { lastError: `${channel} is not available on this deployment yet. Please contact support.` },
      });
      return res.status(503).json({
        connectionId: connection.id,
        status: conns.STATUS.ERROR,
        error: `${channel} is not available on this account yet. Please contact support.`,
      });
    }

    /* DO NOT SEND THEM INTO A BROKEN BROWSER PAGE.

       A customer pressed "Continue as ..." on Meta's dialog and landed
       on "ERR_SSL_VERSION_OR_CIPHER_MISMATCH". Meta had done exactly
       what we asked: it sent the browser to the redirect_uri built
       from PUBLIC_BACKEND_URL, and that hostname had no usable
       certificate — typically because the certificate covers www and
       the setting names the apex, or the other way round.

       The customer could not act on that error. It names no setting,
       it appears on Meta's side of the journey, and our own UI still
       showed "waiting for authorisation" forever. So the address is
       checked here, before they leave: a failure is reported in our
       own words, in our own page, while they can still read it.

       Only Meta's channels are gated. The result is cached for
       minutes, so this costs nothing per click, and a success never
       blocks — if the probe itself cannot run we let them through
       rather than inventing an outage. */
    if (channel === 'whatsapp' || channel === 'instagram' || channel === 'messenger') {
      let reach = null;
      try { reach = await netCheck.probe(process.env.PUBLIC_BACKEND_URL); } catch { reach = null; }

      if (reach && reach.ok === false) {
        console.error(`[connections] refusing to start ${channel} authorisation: ${reach.summary} — ${reach.fix}`);
        await db.updateConnection(connection.id, workspaceId, conns.STATUS.ERROR, {
          metadata: { lastError: `Return address unreachable: ${reach.summary}` },
        });
        return res.status(503).json({
          connectionId: connection.id,
          status: conns.STATUS.ERROR,
          error: 'We cannot connect this channel yet, because the address Meta would send you back to is not responding securely. '
               + 'Nothing is wrong with your Meta account — this is a setting on our side. Please contact support and quote the code below.',
          code: 'return_url_unreachable',
          /* Enough for the operator reading a support message to fix it
             without another round trip, and nothing secret: the
             hostname is public and the rest is a diagnosis. */
          diagnostic: {
            address: reach.url || null,
            problem: reach.summary,
            fix: reach.fix,
            workingAlternative: reach.workingAlternative || null,
          },
        });
      }
    }

    await db.updateConnection(connection.id, workspaceId, conns.STATUS.AUTHORIZING);
    return res.json({ connectionId: connection.id, status: conns.STATUS.AUTHORIZING, authorizationUrl });
  }

  await db.updateConnection(connection.id, workspaceId, conns.STATUS.CONFIGURING);
  res.json({
    connectionId: connection.id,
    status: conns.STATUS.CONFIGURING,
    authorizationUrl: null,
    needs: channel === 'website' ? ['domain'] : channel === 'phone' ? ['numberChoice'] : [],
  });
});

/* ---------------------------------------------------------------------
   STATUS OF EVERY CHANNEL
--------------------------------------------------------------------- */
router.get('/:agentId/connections', (req, res) => {
  const agent = db.getAgentById(req.params.agentId, req.userId);
  if (!agent) return res.status(404).json({ error: 'Agent not found.' });

  const live = db.listConnections(req.params.agentId, req.userId)
    .filter(c => c.status !== conns.STATUS.DISCONNECTED);

  /* A CHANNEL CAN BE LIVE IN EITHER OF TWO STORES.
     ------------------------------------------------------------------
     The OAuth path creates a CONNECTION RECORD. The Fiwano path and
     the paste-your-credentials path create a CHANNEL BINDING. Both are
     real and both work.

     This list read only the connection records, so a channel connected
     as a binding showed "Not connected" on the deploy page — while
     messages were arriving and being answered. Reported from a live
     deployment: WhatsApp, Instagram and Messenger all said "connected"
     at the end of setup and appeared in the Fiwano dashboard, yet the
     page kept offering Connect. An owner cannot tell that apart from
     the connection having silently failed, and would reconnect — which
     on a slot-based plan costs money.

     The disconnect handler below has always known about both stores.
     This listing was simply never taught the same thing. */
  const bindings = db.getChannelBindings(req.params.agentId, req.userId) || {};

  const connections = conns.CHANNELS.map(channel => {
    const found = live.find(c => c.channel === channel);
    if (found) return conns.toPublic(found);

    const bound = bindings[channel];
    if (bound && !bound.disconnected) {
      const d = bound.details || {};
      return {
        id: null,
        channel,
        /* Which route carried it, so the page can say so and support
           can tell them apart without reading the database. */
        provider: d.provider || d.connectedVia || conns.DEFAULT_PROVIDER[channel],
        status: conns.STATUS.CONNECTED,
        displayName: d.displayName || null,
        displayIdentifier: d.displayIdentifier || bound.domain || null,
        connectedAt: bound.connectedAt || null,
        details: {
          ...(bound.domain ? { domain: bound.domain } : {}),
          ...(d.deliversTo ? { deliversTo: d.deliversTo } : {}),
          ...(d.connectedVia ? { connectedVia: d.connectedVia } : {}),
        },
        lastError: (bound.lastHealth && bound.lastHealth.ok === false && bound.lastHealth.error) || null,
      };
    }

    return { id: null, channel, provider: conns.DEFAULT_PROVIDER[channel], status: conns.STATUS.NOT_CONNECTED };
  });

  /* IS THE AI EMPLOYEE ACTUALLY REACHABLE?
     ------------------------------------------------------------------
     Every channel can be perfectly connected and still answer nobody,
     because the AI itself runs on the owner's own computer and reaches
     us through a link it opens outward. If that link is not up, each
     incoming message is recorded as unanswered and the customer hears
     nothing.

     That is exactly what happened on a live deployment: all three Meta
     channels connected, the account showed in Fiwano, the owner had
     started the employee and it answered them locally — and a message
     from a real phone went unanswered. The reason was recorded
     faithfully in the activity log, where nobody thinks to look.

     So it is reported here, in the same call the deploy page already
     makes on load, and shown as a banner rather than waiting to be
     hunted for. Nothing is more worth saying plainly than "your AI is
     not connected, so nobody is being answered".

     The last unanswered message is included too, because "it is
     offline" and "a customer was ignored eight minutes ago" land very
     differently. */
  /* isUp, not isOnline. isOnline asks "is a request parked on THIS
     process right now", which is the right question for handing work
     over this instant and the wrong one to put in front of a person:
     an owner who had pressed Start was shown "not connected — nobody
     is being answered" whenever the held request was momentarily
     absent. isUp reads the heartbeat as well, and every screen that
     asks whether an employee is up asks it. */
  const online = agentLink.isUp(req.params.agentId, db);
  const anyChannelLive = connections.some(c => c.status === conns.STATUS.CONNECTED);

  let lastUnanswered = null;
  if (!online && anyChannelLive) {
    const events = db.getIntegrationEvents(req.params.agentId, req.userId, 30) || [];
    const miss = events.find(e => e.type === 'agent_offline' || /was not running/i.test(e.detail || ''));
    if (miss) lastUnanswered = { at: miss.at, channel: miss.channel };
  }

  /* RUNNING IS NOT THE SAME AS ABLE TO COLLECT.

     An app can be up and reaching us — heartbeating every twenty
     seconds — while the held request it uses to collect work never
     survives its own network. The owner sees a running employee, we
     see a running employee, and the orders pile up in a queue nobody
     can see.

     "Not connected" covered that and "you never pressed Start" with
     one sentence, and they need opposite actions: pressing Start again
     fixes the second and does nothing at all for the first, which is
     how somebody ends up restarting a working employee over and over.
     So the two are reported separately. */
  const agentRecord = db.getAgentByIdPublic(req.params.agentId) || {};
  const hasCollected = !!agentRecord.lastCollectedAt;
  const waiting = (() => {
    try { return (db.pendingAgentDeliveries(req.params.agentId) || []).length; }
    catch { return 0; }
  })();

  /* RUNNING IS NOT THE SAME AS ABLE TO ANSWER EITHER.

     The page had two things to say, connected or not, and an employee
     that is running, reaching us and collecting work — with no AI on
     that computer to compose a reply with — came out as "connected:
     messages arriving on your channels will be answered". That
     sentence is false and the first person to find out is a customer.

     `aiReady` is only ever set by the app saying so. Undefined means
     an older app with no opinion, and no opinion must not be read as
     a fault. */
  const canAnswer = agentRecord.aiReady === false ? false : true;

  res.json({
    connections,
    aiEmployee: {
      online,
      canAnswer,
      cannotAnswerReason: canAnswer ? null
        : (agentRecord.aiReason
            || 'This AI employee has no AI connected on the computer it runs on, so it cannot '
               + 'answer anybody.'),
      cannotAnswerFix: canAnswer ? null
        : 'Open the Hire Alien app, choose this AI employee and open Connect AI. Either add '
          + 'your own provider key there, or switch to a plan that includes Hire Alien AI — '
          + 'then it needs no key at all.',
      /* Whether this computer has ever actually been handed work. */
      collecting: hasCollected,
      lastCollectedAt: agentRecord.lastCollectedAt || null,
      waitingForTheApp: waiting,
      collectingNote: (online && !hasCollected)
        ? 'Your AI employee is running and reaching us, but it has not yet been able to '
          + 'collect any work. That is usually a network or firewall rule cutting the '
          + 'connection it holds open to listen — on an office network especially. Pressing '
          + 'Start again will not change it. Anything taken on a call is being kept safely '
          + 'and will be handed over the moment it can collect.'
        : null,
      ...(online ? {} : {
        reason: anyChannelLive
          ? 'Your AI employee is not connected to this site, so messages arriving on your '
            + 'channels cannot be answered.'
          : 'Your AI employee is not connected to this site yet.',
        /* "Press Start" and nothing else, because Start is the ONLY
           button in the app. An earlier version of this text said
           to use a control named after an older version of the app.
           No such button exists now, and sending somebody hunting for
           one is worse than saying nothing. */
        fix: 'Open the Hire Alien app on the computer where it runs, choose this AI employee '
          + 'in the sidebar and press Start. That is the only button you need. The app must '
          + 'stay open and that computer must stay awake for customers to be answered.',

        /* THE ADDRESS THE APP MUST BE TALKING TO.
           The link is made by the app reaching out to this server, using
           an address saved in the app when the AI employee was created.
           If this site has moved since — a new Render URL, a domain
           added — the app is still calling the old one, polls into
           nothing, and looks "started" on the owner's screen while
           being unreachable here. That is invisible from this side, so
           the address is shown for them to compare. */
        expectedAddress: `${require('../public-url').publicBase(req)}/api`,
        lastUnanswered,
      }),
    },
  });
});

/* ---------------------------------------------------------------------
   DISCONNECT
   Revokes at the provider where possible, then marks the record
   disconnected. It does NOT delete the agent or any conversation.
--------------------------------------------------------------------- */
router.delete('/:agentId/connections/:connectionId', async (req, res) => {
  const { agentId, connectionId } = req.params;

  /* Accepts either the connection id or the channel name.

     A caller who has just read the status list knows the channel —
     "instagram" — and having to make a second request to turn that
     into an id is a step that exists only because of how we happened
     to store it. A channel is unique per agent, so both resolve to the
     same thing unambiguously. */
  let connection = db.getConnection(connectionId, req.userId);
  if (!connection) {
    const byChannel = db.listConnections(agentId, req.userId) || [];
    connection = byChannel.find(c => c.channel === connectionId) || null;
  }

  /* A channel can be live as a CHANNEL BINDING rather than a connection
     record — that is what the paste-your-credentials path creates,
     while the OAuth path creates a connection. Both are real, both show
     as connected, and disconnect must remove either.

     Looking in only one place meant a customer who connected by pasting
     credentials could see "Connected" and have no way to undo it. */
  if (!connection) {
    /* getChannelBindings returns an OBJECT keyed by channel, not an
       array. Calling .find() on it silently matched nothing, so
       disconnect returned "not found" for a channel that was plainly
       connected on screen. */
    const bindings = db.getChannelBindings(agentId, req.userId) || {};
    if (bindings[connectionId]) {
      /* TELL THE PROVIDER FIRST, SO THE SLOT COMES BACK.

         This branch removed our record and told nobody. A channel
         connected through Fiwano went on holding its slot for ever,
         and on a small Fiwano plan a couple of wrong connections left
         the business unable to connect the right one — with nothing on
         screen to explain why. Best effort: an unreachable provider
         must never leave the owner unable to disconnect. */
      let released = false;
      try {
        const Adapter = registry.get(adapterIdFor(connectionId));
        if (Adapter) {
          const adapter = new Adapter({
            config: { agentId, tenantId: req.userId },
            secrets: db.decryptChannelSecrets(bindings[connectionId]),
            log: () => {},
          });
          if (typeof adapter.disconnect === 'function') {
            const out = await adapter.disconnect();
            released = !!(out && out.released);
          }
        }
      } catch (err) {
        await db.logIntegrationEvent(agentId, {
          channel: connectionId, type: 'disconnect', ok: false,
          detail: `Could not free the slot at the provider: ${err.message}. Disconnected here anyway.`,
        });
      }

      await db.removeChannelBinding(agentId, req.userId, connectionId);
      await db.logIntegrationEvent(agentId, {
        channel: connectionId, type: 'disconnected', ok: true,
        detail: released
          ? 'Disconnected by the owner, and the provider slot was freed.'
          : 'Disconnected by the owner.',
      });
      return res.json({ ok: true, channel: connectionId, disconnected: true, slotReleased: released });
    }
  }

  if (!connection || connection.agent_id !== agentId) {
    return res.status(404).json({ error: 'Connection not found.' });
  }

  /* Best effort: a provider we cannot reach must not stop us
     disconnecting on our side, or a business is stuck with a
     connection they cannot remove. */
  try {
    const Adapter = registry.get(adapterIdFor(connection.channel));
    if (Adapter) {
      const adapter = new Adapter({
        config: { agentId, tenantId: req.userId },
        secrets: adapterSecrets(connection),
        log: () => {},
      });
      if (typeof adapter.disconnect === 'function') await adapter.disconnect();
    }
  } catch (err) {
    await db.logIntegrationEvent(agentId, {
      channel: connection.channel, type: 'disconnect', ok: false,
      detail: `Provider clean-up failed: ${err.message}. Disconnected locally anyway.`,
    });
  }

  /* =====================================================================
     A CONNECTION AND ITS BINDING ARE TWO RECORDS OF ONE FACT
     ---------------------------------------------------------------------
     This marked the CONNECTION disconnected and left the channel
     BINDING in place. A channel that has both — which the OAuth path
     creates — carried on receiving and answering after the owner had
     disconnected it, and went on holding its Fiwano slot. The screen
     said disconnected; the channel was not.

     Both go, together. The binding is removed first so that nothing
     can arrive in the gap between them.
  ===================================================================== */
  const bindings = db.getChannelBindings(agentId, req.userId) || {};
  if (bindings[connection.channel]) {
    await db.removeChannelBinding(agentId, req.userId, connection.channel);
  }

  await db.updateConnection(connectionId, req.userId, conns.STATUS.DISCONNECTED);
  await db.logIntegrationEvent(agentId, { channel: connection.channel, type: 'disconnect', ok: true, detail: 'Disconnected.' });
  res.json({ ok: true, connectionId, channel: connection.channel, status: conns.STATUS.DISCONNECTED });
});

/* ---------------------------------------------------------------------
   FINISH A NON-OAUTH CONNECTION
--------------------------------------------------------------------- */
router.post('/:agentId/connections/:connectionId/configure', async (req, res) => {
  const { agentId, connectionId } = req.params;
  const connection = db.getConnection(connectionId, req.userId);
  if (!connection || connection.agent_id !== agentId) {
    return res.status(404).json({ error: 'Connection not found.' });
  }

  if (connection.channel === 'website') {
    /* ONE FIELD, OR SEVERAL ADDRESSES SEPARATED HOWEVER THEY TYPED THEM.
       -------------------------------------------------------------------
       A site is built in one place and lives in another: a Bolt or
       Lovable preview, a *.netlify.app deploy, a staging site, then
       finally the real domain. Accepting only one meant the widget was
       refused on every address except the last one — and the owner was
       told nothing. Commas, spaces and newlines all work, because all
       three are what people actually type. */
    const raw = String(req.body?.domain || req.body?.domains || '').trim();
    const pieces = (Array.isArray(req.body?.domains) ? req.body.domains : raw.split(/[\s,;]+/))
      .map(x => String(x || '').trim())
      .filter(Boolean);

    if (!pieces.length) return res.status(400).json({ error: 'Enter your website address.' });

    const hosts = [];
    for (const piece of pieces) {
      let h;
      try {
        h = new URL(/^https?:\/\//i.test(piece) ? piece : 'https://' + piece).hostname.toLowerCase();
      } catch {
        return res.status(400).json({ error: `"${piece}" does not look like a website address.` });
      }
      if (!h.includes('.')) {
        return res.status(400).json({ error: `"${piece}" does not look like a website address.` });
      }
      h = h.replace(/^www\./, '');
      if (!hosts.includes(h)) hosts.push(h);
    }
    const host = hosts[0];

    /* =====================================================================
       THE SNIPPET'S ADDRESS MUST BE ABSOLUTE, OR IT LOADS NOTHING
       ---------------------------------------------------------------------
       THE OWNER'S REPORT: "the code snippet doesn't work — I paste it in
       Bolt where I created my website and nothing happens."

       This was the first of several causes, and the worst, because it is
       completely silent.

       The address came straight from PUBLIC_BACKEND_URL with no
       fallback. With that variable unset, `base` is the EMPTY STRING and
       the snippet reads:

           <script src="/hirealien.js" ...>

       A relative address in a snippet is resolved against the page it is
       pasted into — so the customer's own website is asked for
       /hirealien.js, answers 404, and the browser reports nothing to
       anybody. No bubble, no error on screen, nothing in the owner's
       dashboard. Exactly what was reported.

       It is now derived from the request if the variable is missing (the
       owner's browser reached us on that host a moment ago, which is
       better evidence than a value typed into a dashboard weeks ago),
       resolved THROUGH a redirect for the same reason the carrier
       addresses are, and refused outright rather than handed over
       relative if there is genuinely nothing to go on.
    ===================================================================== */
    const { publicBase, canonicalBase } = require('../public-url');
    const resolved = await canonicalBase(req).catch(() => null);
    const base = ((resolved && resolved.base) || publicBase(req) || '').replace(/\/+$/, '');

    if (!/^https?:\/\//i.test(base)) {
      console.error('[widget] Cannot build an install snippet: PUBLIC_BACKEND_URL is not set and '
        + 'the request carried no host. A relative script address is resolved against the '
        + "CUSTOMER'S own website, so the widget would silently never load. "
        + 'Set PUBLIC_BACKEND_URL to your https domain and redeploy.');
      return res.status(503).json({
        error: 'We cannot generate your website code yet because this platform is still being configured. Please contact support.',
        code: 'public_url_unset',
      });
    }

    const buildSnippet = (from) =>
`<script src="${from}/hirealien.js"
  data-agent-id="${agentId}"
  data-connection-id="${connectionId}"
  defer></script>`;

    let snippetBase = base;

    /* THE ADDRESS IS SETTLED BEFORE ANYTHING IS WRITTEN DOWN.
       ------------------------------------------------------------------
       The check below can correct the address, and it used to run AFTER
       the snippet had already been stored — so the dashboard would hand
       the owner a corrected snippet while the saved copy kept the
       broken one, and reopening the card showed the bad address again.
       One snippet, decided here, written once. */
    const check = require('../channels/widget-reachable').checkWidgetReachable;
    let widget = await check(snippetBase)
      .catch(err => ({ ok: false, url: `${snippetBase}/hirealien.js`,
        code: 'check_failed', error: err.message }));

    /* =====================================================================
       AN ADDRESS THAT REDIRECTS IS CORRECTED HERE, NOT LEFT TO THE OWNER
       ---------------------------------------------------------------------
       THE OWNER'S REPORT: the card stays on "Finishing setup" and the
       bubble says "could not reach us just now".

       A browser sends a preflight before the chat's first message, and
       A PREFLIGHT ANSWERED WITH A REDIRECT FAILS — it is not followed.
       A `<script src=...>` follows one perfectly happily. So an address
       that redirects loads the widget, shows the bubble, and then
       cannot send a single message. A bare domain redirecting to its
       www one is the ordinary case, and this platform sits behind
       exactly that.

       The address is already resolved through redirects further up, by
       asking this platform's own /health — but a container cannot
       always reach its own public address, and when that probe fails
       the raw setting is used. That is the path this fell down.

       So the snippet is corrected from the outside-in check, which
       makes the request a visitor's browser makes. An owner who set the
       bare domain gets a snippet that works anyway, and is told what to
       change so that everything else reading the setting matches.
    ===================================================================== */
    if (widget.code === 'redirects' && widget.finalBase
        && /^https?:\/\//i.test(widget.finalBase)) {
      const corrected = widget.finalBase.replace(/\/+$/, '');
      const recheck = await check(corrected).catch(() => null);
      if (recheck && recheck.ok) {
        console.warn(`[widget] ${snippetBase} redirects to ${corrected}; the install snippet `
          + 'now uses the address it ends at, because a browser refuses to send a chat '
          + 'message through a redirect. Set PUBLIC_BACKEND_URL to that address.');
        await db.logIntegrationEvent(agentId, {
          channel: 'website', type: 'widget_address_corrected', ok: true,
          detail: `${snippetBase} redirects to ${corrected}. The snippet uses ${corrected}. `
            + 'Set PUBLIC_BACKEND_URL to it so every other link matches.',
        }).catch(() => {});
        snippetBase = corrected;
        widget = { ...recheck, correctedFrom: base };
      }
    }

    const snippet = buildSnippet(snippetBase);

    if (!widget.ok) {
      console.error(`[widget] the install snippet for ${agentId} points at ${widget.url}, which `
        + `this platform cannot load itself: ${widget.error} ${widget.fix || ''}`);
      await db.logIntegrationEvent(agentId, {
        channel: 'website', type: 'widget_unreachable', ok: false,
        detail: `${widget.error} ${widget.fix || ''}`,
      }).catch(() => {});
    }

    /* The domain is stored so the widget endpoint can refuse a request
       from evil-example.com claiming to be example.com. */
    await db.updateConnection(connectionId, req.userId, conns.STATUS.CONFIGURING, {
      display_name: host,
      display_identifier: host,
      external_account_id: host,
      metadata: { domain: host, domains: hosts, snippet, installed: false },
    });

    /* =====================================================================
       THE BINDING — WITHOUT WHICH THE WIDGET IS REFUSED ON EVERY SITE
       ---------------------------------------------------------------------
       THIS IS THE FAULT THE OWNER HIT. Everything else in this round made
       the snippet load reliably; this is why it was never going to work
       even when it did load.

       There are two parallel ways a channel can be connected in this
       codebase:

         POST /api/channels/website/connect/:agentId   — creates a
             CHANNEL BINDING, which is what the public widget endpoint
             reads to decide whether this chat is switched on.

         POST /api/agents/:id/connections + /configure — creates a
             CONNECTION RECORD, which is what the dashboard lists.

       The website card in the dashboard uses the second. It wrote the
       connection record, handed the owner a snippet, and **never created
       the binding**. So the widget loaded on the page, asked for a
       session, and the endpoint found no binding and answered "This chat
       is not switched on" — on every domain, for every customer, however
       perfectly the code had been pasted.

       And the test suite did not catch it, because the website test
       connects through the FIRST endpoint. Both halves worked in
       isolation; nothing exercised the half a customer actually uses.
       That is the same shape of fault as a mock that is easier to
       satisfy than the real thing, and it is why this round's test
       drives a real browser against the real UI path instead.

       The binding is now written here, by the route the product uses.
    ===================================================================== */
    await db.saveChannelBinding(agentId, req.userId, 'website', {
      secrets: { domain: host },
      details: { domain: host, domains: hosts, snippet },
    });

    /* =====================================================================
       THE ADDRESS IN THE SNIPPET IS CHECKED BEFORE IT IS HANDED OVER
       ---------------------------------------------------------------------
       THE OWNER'S REPORT: "the chat bubble does not appear." Not "it
       appears and errors" — it does not appear at all, which has
       exactly one cause: the browser could not load the script.

       If that one request fails, the customer's page shows nothing and
       says nothing. The dashboard cannot tell, and the only trace is a
       line in a console nobody opens. So we make the same request a
       visitor's browser will make, from outside, to the exact address
       about to go into the snippet.

       Never allowed to fail the request: an owner setting up before
       their DNS has propagated still needs their code, and a snippet
       they cannot copy is worse than one with a warning attached. */
    return res.json({
      ok: true,
      status: conns.STATUS.CONFIGURING,
      snippet,
      /* So the owner is told now, on the screen where they copy the
         code, rather than discovering it as a blank website. */
      widgetCheck: widget,
      domain: host,
      domains: hosts,
      /* Written for someone about to paste this into a site builder,
         because that is where it went wrong. */
      note: 'Paste this just before </body> in your site\'s HTML. It turns Connected by itself '
        + 'the moment the bubble loads on your site — you do not have to chat to it first.',
      reactNote: 'In a React, Vite, Next or Bolt project, put it in index.html (or app/layout.tsx '
        + 'for Next) — NOT inside a component.',
    });
  }

  res.status(400).json({ error: `Nothing to configure for ${connection.channel}.` });
});

/* ---------------------------------------------------------------------
   MANAGE — the detail page for one connection
--------------------------------------------------------------------- */
router.get('/:agentId/connections/:connectionId', (req, res) => {
  const connection = db.getConnection(req.params.connectionId, req.userId);
  if (!connection || connection.agent_id !== req.params.agentId) {
    return res.status(404).json({ error: 'Connection not found.' });
  }
  const agent = db.getAgentById(req.params.agentId, req.userId);
  const Adapter = registry.get(adapterIdFor(connection.channel));

  res.json({
    connection: conns.toPublic(connection),
    agentName: agent ? agent.name : null,
    capabilities: Adapter ? Adapter.capabilities : null,
    settings: connection.metadata?.settings || { automaticReplies: true, humanHandoff: true },
  });
});

router.patch('/:agentId/connections/:connectionId/settings', async (req, res) => {
  const connection = db.getConnection(req.params.connectionId, req.userId);
  if (!connection || connection.agent_id !== req.params.agentId) {
    return res.status(404).json({ error: 'Connection not found.' });
  }
  const settings = {
    automaticReplies: req.body?.automaticReplies !== false,
    humanHandoff: req.body?.humanHandoff !== false,
  };
  await db.updateConnection(req.params.connectionId, req.userId, connection.status, { metadata: { settings } });
  res.json({ ok: true, settings });
});

/* =====================================================================
   ADDING A WEBSITE TO AN EXISTING CHAT CONNECTION
   ---------------------------------------------------------------------
   The address a site is built on is almost never the address it ends up
   on. An owner connects joepizza.com, then discovers the bubble does
   nothing on the preview their site builder gave them — because that
   preview is a different domain.

   Before this, the only way to add it was to disconnect and start
   again. So the practical answer to "it does not work on my Bolt site"
   was to tear down a working connection, which nobody is going to guess
   at and nobody should have to.
===================================================================== */
router.post('/:agentId/connections/:connectionId/domains', async (req, res) => {
  const { agentId, connectionId } = req.params;
  const connection = db.getConnection(connectionId, req.userId);
  if (!connection || connection.agent_id !== agentId) {
    return res.status(404).json({ error: 'Connection not found.' });
  }
  if (connection.channel !== 'website') {
    return res.status(400).json({ error: 'Only the website chat has domains.' });
  }

  const raw = req.body?.domains !== undefined ? req.body.domains : req.body?.domain;
  const pieces = (Array.isArray(raw) ? raw : String(raw || '').split(/[\s,;]+/))
    .map(x => String(x || '').trim())
    .filter(Boolean);

  const add = String(req.body?.mode || 'add') !== 'replace';
  const existing = (connection.metadata && connection.metadata.domains) || [];
  const hosts = add ? [...existing] : [];

  for (const piece of pieces) {
    let h;
    try {
      h = new URL(/^https?:\/\//i.test(piece) ? piece : 'https://' + piece).hostname.toLowerCase();
    } catch {
      return res.status(400).json({ error: `"${piece}" does not look like a website address.` });
    }
    if (!h.includes('.')) {
      return res.status(400).json({ error: `"${piece}" does not look like a website address.` });
    }
    h = h.replace(/^www\./, '');
    if (!hosts.includes(h)) hosts.push(h);
  }

  if (!hosts.length) return res.status(400).json({ error: 'Enter at least one website address.' });

  await db.updateConnection(connectionId, req.userId, connection.status, {
    metadata: { domain: hosts[0], domains: hosts },
    display_name: hosts[0],
    display_identifier: hosts[0],
  });
  /* The binding is the copy the public widget path reads. A domain in
     only one of the two is how a correctly installed widget ends up
     refusing to answer. */
  if (typeof db.setWebsiteDomains === 'function') {
    await db.setWebsiteDomains(agentId, req.userId, hosts).catch(() => {});
  }

  await db.logIntegrationEvent(agentId, {
    channel: 'website', type: 'domains_updated', ok: true,
    detail: `The chat is now allowed on: ${hosts.join(', ')}.`,
  }).catch(() => {});

  res.json({ ok: true, domains: hosts });
});

/* --------------------------------------------------------------------- */

/* Our adapter ids and the spec's channel names differ in one place:
   the spec says "phone", our adapter is "voice". Mapped here rather
   than renaming, so the public API matches the specification exactly. */
function adapterIdFor(channel) {
  return channel === 'phone' ? 'voice' : channel;
}

function adapterSecrets(connection) {
  const { accessToken, refreshToken } = conns.getCredentials(connection);
  return {
    accessToken, refreshToken,
    ...(connection.metadata?.secrets || {}),
    wabaId: connection.external_account_id,
    phoneNumberId: connection.external_resource_id,
    pageId: connection.external_account_id,
    pageAccessToken: accessToken,
  };
}

/* Builds the provider's own authorisation URL. Returns null when this
   deployment has no credentials for that provider — which surfaces as
   "not available yet, contact support" rather than a broken redirect. */
function buildAuthorizationUrl(channel, state, req) {
  const base = (process.env.PUBLIC_BACKEND_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');

  /* =====================================================================
     INSTAGRAM SIGNS IN TO INSTAGRAM
     ---------------------------------------------------------------------
     THE OWNER'S INSTRUCTION: remove the Facebook Page dependency and
     use Meta's own Instagram Login.

     Preferred whenever this deployment has Instagram app credentials.
     The Facebook-Page route is left in place and unchanged underneath,
     for a deployment that has only META_APP_ID — so switching this on
     is adding two environment variables, and switching it off again is
     removing them. No existing connection is touched either way:
     which route a connection used is written on the connection.
  ===================================================================== */
  if (channel === 'instagram') {
    const ig = require('../channels/instagram-login');
    if (ig.configured()) {
      return ig.authorizeUrl({
        redirectUri: `${base}/api/oauth/instagram/callback`,
        state,
      });
    }
  }

  if (channel === 'whatsapp' || channel === 'instagram' || channel === 'messenger') {
    const appId = process.env.META_APP_ID;
    if (!appId) return null;
    const redirect = `${base}/api/oauth/meta/${channel}/callback`;

    /* Each Meta channel needs its own scopes; they are not
       interchangeable.

       business_management IS NOT OPTIONAL HERE, AND ITS ABSENCE IS THE
       KIND OF THING THAT ONLY FAILS FOR REAL CUSTOMERS.

       Meta's Messenger Platform overview states that business_management
       is a DEPENDENCY of pages_messaging, pages_show_list and
       instagram_manage_messages, and that it must be called out in the
       App Review submission. It was requested for WhatsApp and missing
       from the other two.

       Why that gap could sit here unnoticed: when the person connecting
       is also an admin of the Meta app — which is you, every time you
       tested — Meta is lenient about the dependency. A customer
       connecting their own Page is not an admin of your app, which is
       exactly when it is enforced. So this works perfectly in testing
       and fails for the first paying customer.

       pages_read_engagement is listed alongside them in the same
       document for Facebook Login for Business, and is what allows the
       Page's own details to be read after connecting. */
    const SCOPES = {
      whatsapp: 'whatsapp_business_management,whatsapp_business_messaging,business_management',
      instagram: 'instagram_basic,instagram_manage_messages,pages_manage_metadata,'
        + 'pages_show_list,pages_read_engagement,business_management',
      messenger: 'pages_messaging,pages_manage_metadata,pages_show_list,'
        + 'pages_read_engagement,business_management',
    };

    const u = new URL(require('../channels/meta-graph').oauthDialogUrl());
    u.searchParams.set('client_id', appId);
    u.searchParams.set('redirect_uri', redirect);
    u.searchParams.set('state', state);
    u.searchParams.set('scope', SCOPES[channel]);
    u.searchParams.set('response_type', 'code');
    if (channel === 'whatsapp' && process.env.META_CONFIG_ID) {
      // Embedded Signup rather than plain OAuth, which is what Meta
      // requires for onboarding a WhatsApp business account.
      u.searchParams.set('config_id', process.env.META_CONFIG_ID);
      u.searchParams.set('override_default_response_type', 'true');
    }
    return u.toString();
  }

  if (channel === 'shopify') {
    const apiKey = process.env.SHOPIFY_API_KEY;
    const shop = String(req.body?.shopDomain || '').trim().replace(/^https?:\/\//, '').replace(/\/$/, '');
    if (!apiKey || !shop) return null;
    if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(shop)) return null;

    const u = new URL(`https://${shop}/admin/oauth/authorize`);
    u.searchParams.set('client_id', apiKey);
    u.searchParams.set('scope', process.env.SHOPIFY_SCOPES || 'read_products,read_orders,read_customers');
    u.searchParams.set('redirect_uri', `${base}/api/oauth/shopify/callback`);
    u.searchParams.set('state', state);
    return u.toString();
  }

  return null;
}

module.exports = router;

/* =====================================================================
   EXPORTED SO A TEST CAN ASK WHERE A PERSON IS ACTUALLY SENT
   ---------------------------------------------------------------------
   Found by mutation: disabling the Instagram Login branch broke no
   test, because the only thing checking it was reading this file's
   text — and the text was still there, around an `if (false)`. A
   source check cannot tell a live branch from a dead one, which is a
   gap this project has met before.

   Attached to the router rather than replacing the export, so nothing
   that requires this module changes.
===================================================================== */
module.exports.buildAuthorizationUrl = buildAuthorizationUrl;
module.exports.buildAuthorizationUrl = buildAuthorizationUrl;
module.exports.adapterIdFor = adapterIdFor;
module.exports.adapterSecrets = adapterSecrets;
