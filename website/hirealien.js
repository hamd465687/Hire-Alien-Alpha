/* =====================================================================
   hirealien.js — the embeddable Web SDK
   ---------------------------------------------------------------------
   One line on any website, in any framework or none:

     <script src="https://cdn.hirealien.com/hirealien.js"
             data-agent-id="agt_xxx" defer></script>

   SHADOW DOM, AND WHY IT MATTERS
   Everything renders inside a closed shadow root. Without it, a widget
   dropped onto a stranger's site inherits their CSS — and every site
   has a `button { }` rule or a Bootstrap reset that will wreck it. A
   shadow root means their styles cannot reach in and ours cannot leak
   out. That is the difference between a widget that works on any site
   and one that works on the sites you happened to test.

   The root is CLOSED rather than open: a page script cannot reach in
   and read what a visitor typed.

   NO FRAMEWORK, NO BUILD STEP, NO DEPENDENCIES
   A customer pasting one line into WordPress must not need npm.
===================================================================== */
(function () {
  'use strict';

  /* =====================================================================
     FINDING OUR OWN SCRIPT TAG, WHICH IS HARDER THAN IT LOOKS
     ---------------------------------------------------------------------
     THE OWNER'S REPORT: "the code snippet doesn't work — I paste it in
     Bolt where I created my website."

     `document.currentScript` is reliable for an ordinary external
     script, including one another script appended to the page — that
     was measured in a real browser rather than assumed, because the
     first version of this note had it wrong.

     Where it is null, by specification, is INSIDE A MODULE. And a
     bundler is entitled to turn the tags in index.html into modules;
     some do. The old fallback then took the LAST script tag on the
     page, which in a bundled app is one of the app's own chunks with no
     data-agent-id on it — so the widget concluded it had not been
     configured, sat waiting for an init() call that was never coming,
     and drew nothing. Silent, and indistinguishable from a snippet that
     had never been pasted.

     The same is true of any builder or tag manager that strips
     attributes it does not recognise.

     So we LOOK for ourselves, in order of how much we can trust it:

       1. the script being parsed right now, if there is one
       2. any script tag carrying data-agent-id — the snippet's own mark
       3. any script tag loaded from a hirealien.js address
       4. a window.HIREALIEN_CONFIG object, for a framework where putting
          attributes on a tag is awkward

     Each step is a fact about the page rather than a guess about
     ordering.
  ===================================================================== */
  function findOurScript() {
    var cur = document.currentScript;
    if (cur && cur.getAttribute && cur.getAttribute('data-agent-id')) return cur;

    var all = document.getElementsByTagName('script');
    var i;
    /* The snippet's own mark. Searched from the end, because on a page
       with two copies pasted the later one is the one being installed. */
    for (i = all.length - 1; i >= 0; i--) {
      if (all[i].getAttribute && all[i].getAttribute('data-agent-id')) return all[i];
    }
    /* No attribute anywhere, but our file is on the page: some builders
       and CMSes strip attributes they do not recognise. The config
       object below is then the way in. */
    for (i = all.length - 1; i >= 0; i--) {
      if (/hirealien(\.min)?\.js(\?|$)/.test(all[i].src || '')) return all[i];
    }
    return cur || null;
  }

  var script = findOurScript();

  /* A tag we could not find at all. Make a detached one so every
     getAttribute below is safe, rather than throwing on line 30 and
     taking the rest of the page's scripts down with us. */
  if (!script) script = document.createElement('script');

  /* Three ways to configure, because site builders differ.

       <script src="..." data-agent-id="agt_x"></script>       attribute
       window.HIREALIEN_CONFIG = { agentId: "agt_x" }           object
       HIREALIEN.init({ agentId: "agt_x" })                     call

     Some platforms strip unknown attributes from script tags; others
     will not run inline script after the loader. Supporting only one
     form meant the widget silently did nothing on the other kind of
     site, with no error the owner could see. */
  var CONFIG = window.HIREALIEN_CONFIG || window.hirealienSettings || {};
  var AGENT_ID = script.getAttribute('data-agent-id') || CONFIG.agentId || null;

  if (!AGENT_ID) {
    /* No attribute and no config object. Wait for an init() call rather
       than giving up: the page may be about to make one on the next
       line.

       AND SAY SO. This is the one case where the widget cannot do
       anything, and in the browser console is precisely where somebody
       who has just pasted a snippet into a site builder will look. It
       used to fail here in complete silence. */
    console.error(
      '[Hire Alien] The chat bubble did not start: no data-agent-id was found.\n'
      + 'Paste the snippet into your site\'s index.html, just before </body>, exactly as the '
      + 'dashboard gives it.\n'
      + 'If your site builder removes the attribute, set this before the script instead:\n'
      + '    window.HIREALIEN_CONFIG = { agentId: "agt_..." };');

    window.HIREALIEN = window.HIREALIEN || {};
    window.HIREALIEN.init = function (opts) {
      opts = opts || {};
      if (!opts.agentId) {
        console.error('[Hire Alien] init() needs an agentId.');
        return;
      }
      script.setAttribute('data-agent-id', opts.agentId);
      if (opts.apiBase) script.setAttribute('data-api-base', opts.apiBase);
      // Start for real, now that we know who we are.
      start(opts.agentId, opts.apiBase);
    };
    return;
  }
  start(AGENT_ID, CONFIG.apiBase || null);

  function start(agentIdIn, apiBaseIn) {
    AGENT_ID = agentIdIn;
    if (apiBaseIn) script.setAttribute('data-api-base', apiBaseIn);
    boot();
  }

  function boot() {
  // Default to the host that served this script, so a self-hosted copy
  // works with no extra configuration.
  var API_BASE = script.getAttribute('data-api-base') ||
    (function () { try { return new URL(script.src).origin; } catch (e) { return ''; } })();

  var CFG = {
    agentId: AGENT_ID,
    apiBase: API_BASE,
    title: script.getAttribute('data-title') || 'Ask us anything',
    greeting: script.getAttribute('data-greeting') || 'Hello. How can I help?',
    accent: script.getAttribute('data-accent') || '#3DFFD0',
    position: script.getAttribute('data-position') === 'left' ? 'left' : 'right',
    openOnLoad: script.getAttribute('data-open') === 'true'
  };

  if (window.__hirealienLoaded) return;   // a second copy would draw two bubbles
  window.__hirealienLoaded = true;

  /* A visitor id so a conversation survives a page change. sessionStorage
     rather than a cookie: no consent banner needed, and it disappears
     when the tab closes, which is the honest lifetime for this. */
  /* The session is ISSUED BY THE SERVER and signed. It used to be a
     random string made here in the browser, which meant a visitor could
     set someone else's id and be handed their conversation. It also
     means the server checks the page's domain before issuing one, so
     the widget cannot be lifted onto another site and used there. */
  var session = null;
  try { session = sessionStorage.getItem('hirealien_session'); } catch (e) { /* private mode */ }

  /* Set when the install itself is wrong rather than the network being
     down. It changes what a visitor is told, because "this website is
     not on the allowed list" and "we are offline" are different things
     and only one of them is the visitor's problem. */
  var installError = null;

  function openSession() {
    return fetch(CFG.apiBase + '/api/channels/website/session/' + encodeURIComponent(CFG.agentId), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }).then(function (r) {
      if (!r.ok) return r.json().catch(function () { return {}; }).then(function (d) {
        /* THE REASON TRAVELS WITH THE FAILURE.
           --------------------------------------------------------------
           This used to throw a bare Error, so every refusal became the
           same "could not reach us just now" in the panel — including a
           domain that simply needed adding, which is not a connection
           problem at all and has a one-click fix. The code and the
           domain are carried so the caller can say something true. */
        var e = new Error(d.error || 'This chat is not available here.');
        e.code = d.code || null;
        e.domain = d.domain || null;
        e.allowed = d.allowed || null;
        throw e;
      });
      return r.json();
    }).then(function (d) {
      session = d.session;
      try { sessionStorage.setItem('hirealien_session', session); } catch (e) {}
      return d;
    });
  }

  var host = document.createElement('div');
  host.setAttribute('data-hirealien', '');
  host.style.cssText = 'all:initial;position:fixed;z-index:2147483000;';

  /* THERE MAY BE NO BODY YET.
     -------------------------------------------------------------------
     The snippet carries `defer`, so a correctly pasted tag runs after
     the document is parsed and document.body exists. But a snippet
     pasted into <head> without defer, or by a tag manager that strips
     it, runs while the body does not exist yet — and appendChild on
     null throws, which kills the whole widget silently from the page's
     point of view.

     Waiting costs nothing and removes a class of install that fails for
     a reason nobody could see. */
  if (document.body) {
    document.body.appendChild(host);
  } else {
    document.addEventListener('DOMContentLoaded', function () {
      document.body.appendChild(host);
    });
  }

  var root = host.attachShadow ? host.attachShadow({ mode: 'closed' }) : host;

  var style = document.createElement('style');
  style.textContent = [
    ':host{all:initial}',
    '*{box-sizing:border-box;margin:0;padding:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}',
    '.launcher{position:fixed;bottom:20px;' + CFG.position + ':20px;width:56px;height:56px;border-radius:50%;',
    'background:linear-gradient(135deg,' + CFG.accent + ',#A594FF);border:none;cursor:pointer;',
    'box-shadow:0 6px 24px rgba(0,0,0,.28);display:flex;align-items:center;justify-content:center;',
    'transition:transform .22s cubic-bezier(.16,1,.3,1);z-index:2147483001}',
    '.launcher:hover{transform:scale(1.08)}',
    '.launcher svg{width:26px;height:26px}',
    '.panel{position:fixed;bottom:88px;' + CFG.position + ':20px;width:370px;max-width:calc(100vw - 32px);',
    'height:520px;max-height:calc(100vh - 120px);background:#0B0906;border:1px solid #3A2C1B;',
    'border-radius:16px;box-shadow:0 20px 60px rgba(0,0,0,.5);display:none;flex-direction:column;overflow:hidden;z-index:2147483000}',
    '.panel.open{display:flex}',
    '.head{padding:15px 17px;background:linear-gradient(135deg,rgba(61,255,208,.12),rgba(165,148,255,.1));',
    'border-bottom:1px solid #3A2C1B;display:flex;justify-content:space-between;align-items:center}',
    '.head h3{font-size:14px;font-weight:700;color:#FFF0D4}',
    '.head button{background:none;border:none;color:#B8925F;cursor:pointer;font-size:20px;line-height:1;padding:0 4px}',
    '.msgs{flex:1;overflow-y:auto;padding:16px;display:flex;flex-direction:column;gap:10px}',
    '.m{max-width:82%;padding:10px 13px;border-radius:13px;font-size:13.5px;line-height:1.55;white-space:pre-wrap;word-wrap:break-word}',
    '.m.bot{align-self:flex-start;background:#1E1710;color:#FFF0D4;border:1px solid #3A2C1B}',
    '.m.me{align-self:flex-end;background:linear-gradient(135deg,' + CFG.accent + ',#A594FF);color:#000;font-weight:500}',
    '.m.err{align-self:flex-start;background:rgba(255,107,107,.12);border:1px solid rgba(255,107,107,.3);color:#FF8A8A}',
    '.typing{align-self:flex-start;display:flex;gap:4px;padding:12px 14px}',
    '.typing i{width:6px;height:6px;border-radius:50%;background:#B8925F;animation:b 1.3s infinite}',
    '.typing i:nth-child(2){animation-delay:.18s}.typing i:nth-child(3){animation-delay:.36s}',
    '@keyframes b{0%,60%,100%{opacity:.3;transform:translateY(0)}30%{opacity:1;transform:translateY(-4px)}}',
    '.foot{border-top:1px solid #3A2C1B;display:flex;padding:9px;gap:8px}',
    '.foot input{flex:1;background:#000;border:1px solid #3A2C1B;border-radius:9px;padding:10px 12px;color:#FFF0D4;font-size:13.5px;outline:none}',
    '.foot input:focus{border-color:' + CFG.accent + '}',
    '.foot button{background:linear-gradient(135deg,' + CFG.accent + ',#A594FF);border:none;border-radius:9px;padding:0 15px;cursor:pointer;font-weight:600;font-size:13px;color:#000}',
    '.foot button:disabled{opacity:.5;cursor:default}',
    '.brand{text-align:center;font-size:10px;color:#7A6242;padding:0 0 8px}',
    '@media(max-width:420px){.panel{width:calc(100vw - 24px);' + CFG.position + ':12px;bottom:80px;height:70vh}}',
    '@media(prefers-reduced-motion:reduce){.launcher{transition:none}.typing i{animation:none}}'
  ].join('');
  root.appendChild(style);

  var wrap = document.createElement('div');
  wrap.innerHTML =
    '<button class="launcher" aria-label="Open chat">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">' +
      '<path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>' +
    '</button>' +
    '<div class="panel" role="dialog" aria-label="Chat">' +
      '<div class="head"><h3></h3><button class="x" aria-label="Close">&times;</button></div>' +
      '<div class="msgs"></div>' +
      '<div class="brand">Powered by Hire Alien</div>' +
      '<div class="foot">' +
        '<input type="text" placeholder="Type your message…" aria-label="Your message">' +
        '<button class="send">Send</button>' +
      '</div>' +
    '</div>';
  root.appendChild(wrap);

  var launcher = wrap.querySelector('.launcher');
  var panel = wrap.querySelector('.panel');
  var msgs = wrap.querySelector('.msgs');
  var input = wrap.querySelector('input');
  var sendBtn = wrap.querySelector('.send');
  wrap.querySelector('.head h3').textContent = CFG.title;

  function add(text, cls) {
    var el = document.createElement('div');
    el.className = 'm ' + cls;
    el.textContent = text;     // textContent, never innerHTML — an agent
    msgs.appendChild(el);      // reply must never execute as markup
    msgs.scrollTop = msgs.scrollHeight;
    return el;
  }

  function typing(on) {
    var t = msgs.querySelector('.typing');
    if (on && !t) {
      t = document.createElement('div');
      t.className = 'typing';
      t.innerHTML = '<i></i><i></i><i></i>';
      msgs.appendChild(t);
      msgs.scrollTop = msgs.scrollHeight;
    } else if (!on && t) { t.remove(); }
  }

  var greeted = false;
  function toggle(open) {
    panel.classList.toggle('open', open);
    if (open) {
      if (!greeted) { add(CFG.greeting, 'bot'); greeted = true; }
      setTimeout(function () { input.focus(); }, 60);
    }
  }

  launcher.addEventListener('click', function () { toggle(!panel.classList.contains('open')); });
  wrap.querySelector('.x').addEventListener('click', function () { toggle(false); });

  var busy = false;
  async function send() {
    var text = input.value.trim();
    if (!text || busy) return;
    input.value = '';
    add(text, 'me');
    busy = true;
    sendBtn.disabled = true;
    typing(true);

    try {
      /* Open a session on the first message. Done lazily so a page that
         nobody chats on costs nothing, and retried once if the stored
         session has expired since the tab was opened. */
      if (!session) await openSession();

      var res = await fetch(CFG.apiBase + '/api/channels/website/message/' + CFG.agentId, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: text,
          session: session,
          pageUrl: location.href,
          clientMessageId: 'c_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7)
        })
      });
      typing(false);

      /* The session aged out while the tab sat open. Get a new one and
         send again, once — the visitor should never see this. */
      if (res.status === 401) {
        session = null;
        try { sessionStorage.removeItem('hirealien_session'); } catch (e) {}
        await openSession();
        typing(true);
        res = await fetch(CFG.apiBase + '/api/channels/website/message/' + CFG.agentId, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: text, session: session, pageUrl: location.href })
        });
        typing(false);
      }

      if (res.status === 429) {
        var d429 = await res.json().catch(function () { return {}; });
        add(d429.error || 'Please wait a moment before sending another message.', 'bot');
        return;
      }

      if (!res.ok) {
        /* WHAT THE SERVER SAID, IF IT SAID ANYTHING.

           Every failure used to become one sentence chosen here, with
           the body never read — so a server that could explain exactly
           what had happened was never heard, and a visitor on a shop's
           website was told to retry something that could not work. */
        var bad = await res.json().catch(function () { return {}; });
        if (bad && bad.reply) {
          add(bad.reply, 'bot');
        } else {
          add((bad && bad.error) || (res.status === 503
            ? 'We are not available right now. Please try again shortly.'
            : 'Something went wrong. Please try again.'), 'err');
        }
      } else {
        var data = await res.json();
        add(data.reply || 'Sorry, I could not answer that.', 'bot');
      }
    } catch (e) {
      typing(false);
      /* "Check your connection" was shown for everything, including a
         website that simply is not on the connection's allowed list —
         which is not the visitor's connection, is not intermittent, and
         will never fix itself. The owner of the site is very often the
         person testing it, so the honest message is the useful one. */
      if (e && e.code === 'domain_not_allowed') {
        installError = 'domain';
        add('This chat is not switched on for this website yet.', 'err');
      } else {
        add('Could not reach us just now. Please check your connection.', 'err');
        /* AND SOMETHING THE OWNER CAN ACT ON, IN THE CONSOLE.
           ------------------------------------------------------------
           A rejected fetch carries no reason a page is allowed to read
           — that is deliberate in the browser, and it is why the
           sentence above is all a visitor can be told. It is also why a
           platform-side origin fault reached a real customer: the owner
           testing their own site saw the same bland sentence a visitor
           sees, with nothing to report and nothing to search for.

           The browser does print the real cause in the console, but
           only as its own message, which is easy to scroll past among a
           site's own warnings. This line sits next to it under the one
           tag an owner is told to look for. */
        if (window.console && console.error) {
          console.error('[Hire Alien] The chat could not reach the server at ' + CFG.apiBase
            + '. The request was rejected before any reply arrived, so there is no status code.'
            + ' Look just above this line for a message from the browser beginning "Access to'
            + ' fetch at" — if there is one, the server is refusing this website\'s origin and'
            + ' that is ours to fix, not yours: send it to support@hirealien.com. If there is'
            + ' no such message, the server was unreachable.');
        }
      }
    } finally {
      busy = false;
      sendBtn.disabled = false;
      input.focus();
    }
  }

  sendBtn.addEventListener('click', send);
  input.addEventListener('keydown', function (e) { if (e.key === 'Enter') send(); });

  if (CFG.openOnLoad) setTimeout(function () { toggle(true); }, 700);

  /* =====================================================================
     CHECK THE INSTALL NOW, NOT WHEN A CUSTOMER FIRST TYPES
     ---------------------------------------------------------------------
     THE OWNER'S REPORT: "the code snippet doesn't work."

     The session used to be opened lazily, on the first message. That
     saved a request and cost the owner the only feedback that mattered:

       - a snippet pasted on a domain the connection does not allow
         looked PERFECTLY FINE until a real customer typed something,
         and then told that customer "could not reach us".
       - the connection stayed "Configuring" in the dashboard however
         correctly the code had been installed, because nothing had
         chatted yet. Installed correctly and installed wrongly looked
         identical.

     So the session is opened as soon as the bubble is drawn. One small
     request per page view, which is what every chat widget on the web
     does, and in exchange: the dashboard says Connected by itself, and
     anything wrong is reported while the owner is still looking at the
     page they just pasted into.
  ===================================================================== */
  if (!session) {
    openSession().catch(function (err) {
      /* A page is live and the owner is probably watching. Say what is
         wrong in the console, in the words of the thing to do about it. */
      if (err && err.code === 'domain_not_allowed') {
        installError = 'domain';
        console.error(
          '[Hire Alien] The chat bubble loaded, but this website is not on your connection\'s '
          + 'allowed list, so it cannot answer.\n'
          + '  This page is on: ' + (err.domain || location.hostname) + '\n'
          + '  Allowed: ' + ((err.allowed || []).join(', ') || '(none)') + '\n'
          + 'Add "' + (err.domain || location.hostname) + '" to the website connection in your '
          + 'Hire Alien dashboard and reload. Site builders (Bolt, Lovable, Netlify, Vercel) '
          + 'preview on their own domain, which is usually what this is.');
      } else {
        console.error('[Hire Alien] The chat bubble could not start a session: '
          + ((err && err.message) || 'unknown error'));
      }
    });
  }

  /* A small, deliberate public surface. Sites want to open the chat
     from their own "Contact us" button, and without this they resort to
     reaching into our DOM — which the closed shadow root prevents. */
  /* Keep init() alive. boot() replaces window.HIREALIEN wholesale, and
     without preserving init a second call would throw — which is what a
     site with two page loads in one session does. */
  var priorInit = window.HIREALIEN && window.HIREALIEN.init;
  window.HIREALIEN = {
    init: priorInit || function () { /* already started */ },
    open: function () { toggle(true); },
    close: function () { toggle(false); },
    send: function (t) { input.value = t; send(); },
    version: '1.0.0'
  };
  }   // end boot()
})();
