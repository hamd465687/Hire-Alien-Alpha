/* =====================================================================
   AI EMPLOYEE PLATFORM — app.js
   Talks to the real backend API over HTTP. Accounts and agents are
   stored server-side in a real database file, with real bcrypt-hashed
   passwords and real signed session tokens.
===================================================================== */

/* Where the API lives.

   This used to fall back to http://localhost:4000/api, and
   HIREALIEN_API_BASE was never set anywhere — so the moment the site was
   deployed to a real domain, every browser would call localhost and
   nothing would work. Deriving it from the page's own origin means it
   is correct on any domain with no configuration at all, and still
   works during local development.

   The override remains for the rare split-host setup where the API
   lives on a different domain from the site. */
const API_BASE = window.HIREALIEN_API_BASE ||
  (location.protocol.startsWith('http') ? `${location.origin}/api` : 'http://localhost:4000/api');

function getToken() { return localStorage.getItem('hirealien_token'); }
function setToken(t) { localStorage.setItem('hirealien_token', t); }
function clearToken() { localStorage.removeItem('hirealien_token'); }
function getUser() {
  const raw = localStorage.getItem('hirealien_user');
  return raw ? JSON.parse(raw) : null;
}
function setUser(u) { localStorage.setItem('hirealien_user', JSON.stringify(u)); }

async function api(path, { method = 'GET', body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  const token = getToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;

  let res;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    throw new Error('Could not reach the backend. Is it running? (cd backend && npm start)');
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    /* Carry the server's extra fields onto the Error.

       The server often knows exactly what to do next — "run
       npm run create-safepay-plan" — and throwing only `.error`
       discarded it, leaving the person staring at a button that did
       nothing. */
    const e = new Error(data.error || `Request failed (${res.status})`);
    e.status = res.status;
    if (data.hint) e.hint = data.hint;
    if (data.code) e.code = data.code;
    if (data.detail) e.detail = data.detail;
    throw e;
  }
  return data;
}

/* ---------- Auth ---------- */
/* =====================================================================
   WHY THIS PAGE MIGHT HAVE NO SESSION, AND WHY IT MATTERS AFTER PAYING
   ---------------------------------------------------------------------
   THE OWNER'S REPORT: "when billing is done successfully the transaction
   it signs out and asks you to log in again."

   The session is kept per ORIGIN by the browser, so a customer returned
   from the payment page to a DIFFERENT origin than the one they signed
   in on — the bare domain instead of www, or the Render address instead
   of the custom domain — arrives at a page with no session in it.
   Nothing logged them out; they were handed to a place their login was
   never kept. The server side of this is fixed (the return address is
   now built from the request the customer's own browser made), so this
   is the last line of defence rather than the fix.

   Two things changed here. First, somebody who DID just pay is told so
   instead of being dropped on a login form with no explanation — being
   silently bounced right after paying reads as "my money went nowhere".
   Second, they are brought back to where they were going once they log
   in, rather than to a dashboard they then have to navigate from.
===================================================================== */
function requireAuth() {
  const u = getUser();
  if (!u || !getToken()) {
    const q = new URLSearchParams(location.search);
    const justPaid = q.has('subscribed') || q.has('welcome') || q.has('paid') || q.has('credit');

    const next = new URLSearchParams();
    next.set('next', location.pathname.split('/').pop() + location.search);
    if (justPaid) next.set('reason', 'paid');

    window.location.href = 'login.html?' + next.toString();
    return null;
  }
  return u;
}

/* Where to go after logging in: back to the page that sent us here, so
   long as it is a page on this site. A "next" from a URL is attacker-
   controllable, so anything with a scheme, a host or a path separator
   in it is discarded rather than followed. */
function loginDestination() {
  const raw = new URLSearchParams(location.search).get('next') || '';
  if (!/^[A-Za-z0-9._-]+\.html(\?[^#]*)?$/.test(raw)) return 'dashboard.html';
  return raw;
}

function logout() {
  clearToken();
  localStorage.removeItem('hirealien_user');
  window.location.href = 'index.html';
}

async function handleSignup(e) {
  e.preventDefault();
  const form = e.target;
  const errEl = form.querySelector('.form-error');
  errEl.classList.remove('show');

  const payload = {
    name: form.elements.name.value.trim(),
    company: form.elements.company.value.trim(),
    // Lets the wizard suggest the right agent role, instead of showing
    // a dental clinic the same nine choices as a burger shop.
    businessType: form.elements.businessType ? form.elements.businessType.value : null,
    email: form.elements.email.value.trim().toLowerCase(),
    password: form.elements.password.value,
  };

  const submitBtn = form.querySelector('button[type="submit"]');
  submitBtn.disabled = true; submitBtn.textContent = 'Creating account...';

  try {
    const data = await api('/auth/signup', { method: 'POST', body: payload });
    setToken(data.token);
    setUser(data.user);
    if (typeof trackEvent === 'function') trackEvent('Signed Up', { company: payload.company });
    /* Straight to the wizard, not the dashboard. Someone who has just
       signed up has no agents, so the dashboard is an empty page with a
       button on it — one extra click and a moment of "did that work?"
       for no reason. */
    // Carry a chosen credit pack through signup, so someone who picked
    // $25 on the pricing page is not asked to choose again.
    /* Carry the pricing choices through, so someone who already decided
       on the pricing page is not asked the same two questions again. */
    const p = new URLSearchParams(location.search);
    const carry = new URLSearchParams();
    if (p.get('ai')) carry.set('ai', p.get('ai'));
    if (p.get('credit')) carry.set('credit', p.get('credit'));
    if (p.get('pack')) carry.set('pack', p.get('pack'));
    const qs = carry.toString();
    window.location.href = qs ? ('wizard.html?' + qs) : 'wizard.html';
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.add('show');
    submitBtn.disabled = false; submitBtn.textContent = 'Create account';
  }
}

async function handleLogin(e) {
  e.preventDefault();
  const form = e.target;
  const errEl = form.querySelector('.form-error');
  errEl.classList.remove('show');

  const payload = {
    email: form.elements.email.value.trim().toLowerCase(),
    password: form.elements.password.value,
  };

  const submitBtn = form.querySelector('button[type="submit"]');
  submitBtn.disabled = true; submitBtn.textContent = 'Logging in...';

  try {
    const data = await api('/auth/login', { method: 'POST', body: payload });
    setToken(data.token);
    setUser(data.user);
    /* Back where they were headed, which after a payment is the page
       that shows them what they just bought. */
    window.location.href = loginDestination();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.add('show');
    submitBtn.disabled = false; submitBtn.textContent = 'Log in';
  }
}

/* ---------- Agents ---------- */
async function fetchAgents() {
  const data = await api('/agents');
  return data.agents;
}
async function fetchAgent(id) {
  const data = await api(`/agents/${id}`);
  return data.agent;
}
async function createAgentAPI(payload) {
  const data = await api('/agents', { method: 'POST', body: payload });
  if (typeof trackEvent === 'function') trackEvent('Agent Created', { role: payload.role });
  /* A number is now bought and attached as part of creating an AI
     employee, and the server reports what happened to it. Carried on
     the returned object rather than returned separately so that every
     existing caller — all of which expect the agent itself — keeps
     working untouched. */
  const agent = data.agent;
  if (agent && data.phone) agent.provisionedPhone = data.phone;
  return agent;
}
async function updateAgentAPI(id, payload) {
  const data = await api(`/agents/${id}`, { method: 'PATCH', body: payload });
  return data.agent;
}
async function deleteAgentAPI(id) {
  await api(`/agents/${id}`, { method: 'DELETE' });
}
async function fetchAgentStats(id) {
  const data = await api(`/agents/${id}/stats`);
  return data.stats;
}
async function fetchBillingStatus() {
  const data = await api('/agents/_billing-status');
  return data.billing;
}
async function refreshCurrentUser() {
  const data = await api('/auth/me');
  setUser(data.user);
  return data.user;
}

/* ---------- Billing ---------- */
async function startCheckout() {
  try {
    if (typeof trackEvent === 'function') trackEvent('Upgrade Clicked');

    // Ask which provider is configured. Paddle renders the card form
    // inside this page; the others send the customer away.
    const who = await api('/billing/provider');

    if (who.provider === 'paddle') {
      const wrap = document.getElementById('paddle-checkout-wrap');
      if (wrap) wrap.classList.add('open');
      const plan = document.querySelector('.paddle-plan.selected')?.dataset.plan || 'monthly';
      return openPaddleCheckout(plan, {
        onStatus: (m, k) => {
          const el = document.getElementById('paddle-status');
          if (el) { el.textContent = m; el.className = 'paddle-status' + (k ? ' ' + k : ''); }
        },
      });
    }

    /* Safepay: the card is entered on Safepay's own hosted page, so
       this is a redirect rather than an embedded form. Nothing about
       the card ever passes through our site. */
    /* Paddle and Safepay both hand us a URL to send the customer to,
       so one branch covers both: the only difference is which endpoint
       mints it. Written this way because the provider changed once
       already, and the page should not need editing when it changes
       again. */
    if (who.provider === 'paddle' || who.provider === 'safepay') {
      const el = document.getElementById('paddle-status') || document.getElementById('manual-status');
      if (el) { el.className = 'paddle-status'; el.textContent = 'Opening secure payment page…'; }
      try {
        const r = who.provider === 'paddle'
          ? await api('/plans/checkout', { method: 'POST', body: { plan: who.defaultPlan || 'standard' } })
          : await api('/billing/safepay/subscribe', { method: 'POST' });
        if (r.checkoutUrl) { window.location.href = r.checkoutUrl; return; }
        throw new Error('The payment page did not open.');
      } catch (e) {
        /* Shown ON THE PAGE, not as a toast that fades.

           A toast that vanishes in three seconds is the same as silence
           for anyone who looked away — which is exactly what happened:
           the button appeared to do nothing at all. */
        const msg = e.hint ? (e.message + '\n\n' + e.hint) : e.message;
        if (el) {
          el.className = 'paddle-status bad';
          el.style.whiteSpace = 'pre-line';
          el.textContent = msg;
        } else {
          alert(msg);
        }
        return;
      }
    }

    if (who.provider === 'lemonsqueezy') {
      const user = getUser();
      const url = new URL(who.checkoutUrl);
      url.searchParams.set('checkout[custom][user_id]', user ? user.id : '');
      if (user && user.email) url.searchParams.set('checkout[email]', user.email);
      window.location.href = url.toString();
      return;
    }

    if (who.provider === 'stripe') {
      const data = await api('/billing/create-checkout-session', { method: 'POST' });
      window.location.href = data.url;
      return;
    }

    /* NO PROVIDER AT ALL.

       This was a toast: three seconds of grey text in a corner, then
       gone. For the owner of the site, who is the only person who can
       do anything about it, that is indistinguishable from the button
       being broken — and it was reported as exactly that. It is said
       on the page now, and it says what to do. */
    payFailureNotice('Payments are not set up on this site yet.',
      'No payment provider has its keys set. In Render, set PADDLE_API_KEY, PADDLE_CLIENT_TOKEN '
      + 'and a PADDLE_PRICE_* for each plan, then redeploy. The billing page has a '
      + '"Why is Pay not working?" button that checks all of this.');
  } catch (err) {
    payFailureNotice(err.message || 'Could not open the payment form.',
      err.hint || 'Open the billing page and press "Why is Pay not working?".');
  }
}

/* A failure that stays on the screen. Uses the billing page's banner
   where there is one, and falls back to a plain dialog elsewhere —
   never a toast, because a payment failure that fades is the fault
   this whole round was spent chasing. */
function payFailureNotice(title, body) {
  if (typeof showPayAlarm === 'function') { showPayAlarm(title, body); return; }
  const el = document.getElementById('paddle-status') || document.getElementById('manual-status');
  if (el) {
    el.className = 'paddle-status bad';
    el.style.whiteSpace = 'pre-line';
    el.textContent = title + '\n\n' + body;
    try { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch { /* old browser */ }
    return;
  }
  alert(title + '\n\n' + body);
}
async function confirmCheckout(sessionId) {
  const data = await api('/billing/confirm-checkout', { method: 'POST', body: { session_id: sessionId } });
  if (typeof trackEvent === 'function') trackEvent('Seat Purchased');
  return data.billing;
}

/* ---------- Config / embed generation ---------- */
function generateRuntimeConfig(agent) {
  return {
    agent_id: agent.id,
    runtime_key: agent.runtimeKey,
    platform_api_base: API_BASE,
    name: agent.name,
    role: agent.role,
    tone: agent.tone,
    system_prompt: agent.systemPrompt || '',
    port: agent.port || 8787,
  };
}

/* ---------- UI helpers ---------- */
function toast(msg) {
  let el = document.querySelector('.toast');
  if (!el) {
    el = document.createElement('div');
    el.className = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('show'), 2600);
}

function renderNavAuthState(navEl) {
  if (!navEl) return;
  const u = getUser();
  if (u && getToken()) {
    navEl.innerHTML = `<a href="dashboard.html" class="btn btn-secondary btn-sm">Dashboard</a>`;
  } else {
    /* "Try it free" was the trial's promise, in the one place every
       page on the site shows it. There is no trial, so it says what
       the button actually does. */
    navEl.innerHTML = `<a href="login.html" style="margin-right:18px;">Log in</a><a href="signup.html" class="btn btn-primary btn-sm">Get started</a>`;
  }
}

/* ---------- Scroll reveal ---------- */
function initScrollReveal() {
  const items = document.querySelectorAll('.reveal');
  if (!items.length) return;
  if (!('IntersectionObserver' in window)) {
    items.forEach(el => { el.classList.add('in'); runCountUps(el); });
    return;
  }
  const observer = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      if (entry.isIntersecting) {
        entry.target.classList.add('in');
        // Any count-up numbers inside this element animate right as it
        // comes into view, not the instant the page loads — otherwise a
        // stat further down the page would already be finished counting
        // before a visitor ever scrolls far enough to see it happen.
        runCountUps(entry.target);
        observer.unobserve(entry.target);
      }
    });
  }, { threshold: 0.15, rootMargin: '0px 0px -40px 0px' });
  items.forEach(el => observer.observe(el));
}
document.addEventListener('DOMContentLoaded', initScrollReveal);

/* ---------- Count-up numbers ----------
   Scoped to a root (defaults to the whole document) so it can run
   against just-revealed content specifically. analytics.html and
   dashboard.html call this directly themselves once their real data
   has loaded, independent of scroll position. */
/* Counts numbers up when they scroll into view.

   These used to be triggered by the old JavaScript reveal system. That
   was replaced with CSS scroll-driven animation, which silently left
   every number stuck at 0 — including the headline price on the
   pricing card. They now watch for themselves rather than depending on
   another feature that might be swapped out. */
function initCountUpObserver() {
  const nums = document.querySelectorAll('.count-up');
  if (!nums.length) return;

  if (!('IntersectionObserver' in window)) {
    nums.forEach(el => runCountUps(el.parentElement || document));
    return;
  }
  /* Observe a BLOCK ancestor rather than the number itself. A count-up
     is usually a tiny inline <span>; asking for 40% of it to be visible
     is unreliable, and the numbers simply never started. A threshold of
     0 on the surrounding card fires dependably. */
  const obs = new IntersectionObserver((entries) => {
    entries.forEach(en => {
      if (!en.isIntersecting) return;
      runCountUps(en.target);
      obs.unobserve(en.target);
    });
  }, { threshold: 0, rootMargin: '0px 0px -10% 0px' });

  const watched = new Set();
  nums.forEach(el => {
    let target = el;
    // climb to something with real height
    for (let i = 0; i < 4 && target.parentElement; i++) {
      target = target.parentElement;
      if (target.offsetHeight > 20) break;
    }
    if (!watched.has(target)) { watched.add(target); obs.observe(target); }
  });
}

document.addEventListener('DOMContentLoaded', initCountUpObserver);

function runCountUps(root = document) {
  root.querySelectorAll('.count-up:not(.counted)').forEach(el => {
    el.classList.add('counted');
    const target = parseFloat(el.dataset.target || el.textContent) || 0;
    const suffix = el.dataset.suffix || '';
    const duration = 900;
    const start = performance.now();
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      el.textContent = target + suffix;
      return;
    }
    function tick(now) {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      /* Respect decimals in the target. Rounding to a whole number
         turned a $10 price into $10 — a small bug with a real cost,
         since the headline price was wrong on the pricing card. */
      const decimals = (String(target).split('.')[1] || '').length;
      const value = decimals ? (target * eased).toFixed(decimals) : Math.round(target * eased);
      el.textContent = value + suffix;
      if (progress < 1) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  });
}

/* ---------- Subtle 3D card tilt ---------- */
function initCardTilt(selector = '.card, .price-card') {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  if (window.matchMedia('(hover: none)').matches) return;

  document.querySelectorAll(selector).forEach(card => {
    card.style.transformStyle = 'preserve-3d';
    card.style.willChange = 'transform';
    card.addEventListener('mousemove', (e) => {
      const rect = card.getBoundingClientRect();
      const x = (e.clientX - rect.left) / rect.width - 0.5;
      const y = (e.clientY - rect.top) / rect.height - 0.5;
      card.style.transform = `perspective(600px) rotateX(${(-y * 6).toFixed(2)}deg) rotateY(${(x * 6).toFixed(2)}deg) translateY(-3px)`;
    });
    card.addEventListener('mouseleave', () => { card.style.transform = ''; });
  });
}
document.addEventListener('DOMContentLoaded', () => initCardTilt());

/* ---------- Mobile nav hamburger ---------- */
(function initMobileNav() {
  const btn = document.getElementById('nav-hamburger');
  const links = document.getElementById('nav-links');
  if (!btn || !links) return;

  function closeMenu() {
    links.classList.remove('mobile-open');
    btn.setAttribute('aria-expanded', 'false');
  }
  function toggleMenu() {
    const isOpen = links.classList.toggle('mobile-open');
    btn.setAttribute('aria-expanded', String(isOpen));
  }

  btn.addEventListener('click', toggleMenu);
  // Tapping an actual link should close the panel, not leave it open
  // behind the page you just navigated to.
  links.querySelectorAll('a').forEach(a => a.addEventListener('click', closeMenu));
  // Tapping anywhere outside the open panel closes it too.
  document.addEventListener('click', (e) => {
    if (links.classList.contains('mobile-open') && !links.contains(e.target) && !btn.contains(e.target)) closeMenu();
  });
})();

/* =====================================================================
   Kinetic headline
   Wraps each letter of the hero headline in its own span so they can
   arrive one at a time and respond to the cursor individually.

   Done in JavaScript rather than by hand because splitting text in the
   HTML would destroy it for screen readers and for anyone copying the
   text. Here the original wording is preserved in aria-label, and the
   split spans are hidden from assistive technology entirely.
===================================================================== */
function initKineticHeadline() {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const el = document.querySelector('.hero h1');
  if (!el || el.dataset.kinetic === 'done') return;

  const original = el.textContent.trim();
  el.setAttribute('aria-label', original);
  el.dataset.kinetic = 'done';

  let index = 0;

  /* Words are wrapped as well as letters, and each word is nowrap.
     Without this, every letter is its own inline-block and the browser
     happily breaks a line in the MIDDLE of a word — "live in u / nder"
     — which looks like a rendering fault. */
  const splitText = (text) => {
    const frag = document.createDocumentFragment();
    text.split(/(\s+)/).forEach(chunk => {
      if (!chunk) return;
      if (/^\s+$/.test(chunk)) { frag.appendChild(document.createTextNode(' ')); return; }
      const word = document.createElement('span');
      word.className = 'kin-word';
      for (const ch of chunk) {
        const s = document.createElement('span');
        s.textContent = ch;
        s.style.setProperty('--i', index++);
        s.setAttribute('aria-hidden', 'true');
        word.appendChild(s);
      }
      frag.appendChild(word);
    });
    return frag;
  };

  /* If the HEADLINE ITSELF is painted with background-clip, splitting
     it is fatal: every letter span inherits `color: transparent` with
     no background of its own, and the whole line vanishes. Check the
     computed style rather than guessing from class names. */
  const cs = getComputedStyle(el);
  if (cs.webkitBackgroundClip === 'text' || cs.backgroundClip === 'text') {
    el.classList.add('kinetic-whole');
    return;
  }

  const walk = (node) => {
    if (node.nodeType === 3) { node.replaceWith(splitText(node.textContent)); return; }
    if (node.nodeType !== 1) return;
    // Same trap one level down: a gradient span among plain text.
    if (node.classList && node.classList.contains('gradient-text')) return;
    const ncs = getComputedStyle(node);
    if (ncs.webkitBackgroundClip === 'text' || ncs.backgroundClip === 'text') return;
    [...node.childNodes].forEach(walk);
  };
  [...el.childNodes].forEach(walk);

  el.classList.add('kinetic');
}

/* Gives the bento cells a light that follows the cursor within them. */
function initBentoGlow() {
  if (window.matchMedia('(hover: none)').matches) return;
  document.querySelectorAll('.bento-cell').forEach(cell => {
    cell.addEventListener('mousemove', (e) => {
      const r = cell.getBoundingClientRect();
      cell.style.setProperty('--mx', `${e.clientX - r.left}px`);
      cell.style.setProperty('--my', `${e.clientY - r.top}px`);
    });
  });
}

document.addEventListener('DOMContentLoaded', () => {
  initKineticHeadline();
  initBentoGlow();
});


/* Live status for one agent — whether it is genuinely running right
   now, and the latest counts. Used by the analytics page to refresh
   itself so someone away from their computer sees real numbers. */
async function fetchAgentLive(id) {
  return api(`/agents/${id}/live`);
}


/* Gives the Founder card real depth — it tilts toward the cursor and a
   light tracks across its face. Skipped entirely on touch devices,
   where there is no cursor to follow, and under reduced motion. */
function initCeoCard() {
  const stage = document.getElementById('ceo-stage');
  const card = stage ? stage.querySelector('.ceo-card') : null;
  const glow = card ? card.querySelector('.ceo-card-glow') : null;
  if (!card) return;
  if (window.matchMedia('(hover: none)').matches) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  stage.addEventListener('mousemove', (e) => {
    const r = card.getBoundingClientRect();
    const px = (e.clientX - r.left) / r.width;
    const py = (e.clientY - r.top) / r.height;
    // Kept deliberately gentle — a strong tilt on a block of text makes
    // it harder to read, which defeats the point of the message.
    const rotY = (px - 0.5) * 7;
    const rotX = (0.5 - py) * 5;
    card.style.transform = `rotateX(${rotX}deg) rotateY(${rotY}deg) translateZ(6px)`;
    if (glow) {
      glow.style.setProperty('--cx', `${px * 100}%`);
      glow.style.setProperty('--cy', `${py * 100}%`);
    }
  });
  stage.addEventListener('mouseleave', () => { card.style.transform = ''; });
}

document.addEventListener('DOMContentLoaded', initCeoCard);

/* =====================================================================
   Opening sequence
   The splash removes itself after three seconds and the page eases to
   the top. It is skippable by any key, click or scroll — an intro
   nobody can get past is a wall, not a welcome.

   It shows once per session rather than on every navigation, because
   watching it again on the way back from the FAQ would be irritating.
===================================================================== */
function initSplash() {
  const splash = document.getElementById('splash');
  if (!splash) return;

  let alreadySeen = false;
  try { alreadySeen = sessionStorage.getItem('hirealien_splash') === 'seen'; } catch { /* private mode */ }

  if (alreadySeen) { splash.remove(); return; }
  try { sessionStorage.setItem('hirealien_splash', 'seen'); } catch {}

  // Hold the page still underneath so it cannot be scrolled mid-intro.
  document.documentElement.style.overflow = 'hidden';

  const dismiss = () => {
    if (splash.classList.contains('done')) return;
    splash.classList.add('done');
    document.documentElement.style.overflow = '';
    window.scrollTo({ top: 0, behavior: 'smooth' });
    splash.remove();
  };

  /* THIS MUST MATCH THE SPLASH ANIMATION IN THE STYLESHEET.

     The animation was shortened to 1.1s (0.6s hold + 0.5s fade) but this
     timer stayed at 3500ms, so the splash vanished after about a second
     and the page stayed SCROLL-LOCKED for another 2.4 seconds. A visitor
     who tried to scroll met a page that would not move, with nothing on
     screen to explain why.

     1200ms: just past the fade, so the lock is never visible. */
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  setTimeout(dismiss, reduce ? 300 : 1200);

  /* And a failsafe. If dismiss never runs — an error inside it, a
     dropped timer — the page must not stay frozen. Losing the fade is
     nothing; an unscrollable homepage loses the visitor. */
  setTimeout(() => { document.documentElement.style.overflow = ''; }, 2500);

  ['click', 'keydown', 'wheel', 'touchstart'].forEach(evt =>
    window.addEventListener(evt, dismiss, { once: true, passive: true }));
}

document.addEventListener('DOMContentLoaded', initSplash);




/* A short alias for getElementById, used by the credit panels below.

   It was defined inside dashboard.html, so moving the panels here broke
   them with "$ is not defined". A helper has to travel with the code
   that uses it. */
function $(id) { return document.getElementById(id); }

/* =====================================================================
   THE AI CREDIT PANELS
   ---------------------------------------------------------------------
   Moved here from inside dashboard.html.

   It was defined in that page's own <script>, so the new billing page —
   which is where these panels now live — called a function that did not
   exist. The guard stopped it crashing, but the panels stayed empty:
   worse than an error, because it looks like you have no credit.

   Shared code belongs in the shared file.
===================================================================== */
async function loadAiCredit() {
  /* THESE PANELS LIVE ON billing.html.

     This function is in the shared file, so it runs on every page that
     loads app.js — including the dashboard, which no longer has any of
     these elements. It threw "Cannot read properties of null" on every
     dashboard load and stopped silently, which is how the next thing
     added after it would have died too.

     One check, at the top: if the panels are not on this page, there is
     nothing to do. */
  if (!document.getElementById('ai-cost-always')) return;

  try { account = await api('/managed-ai/account'); }
  catch { return; }

  /* Not configured. Previously this returned silently, so the whole
     Hire Alien AI and billing area simply was not there — with nothing
     to say why. Running the site before adding keys looked exactly
     like the feature had never been built.

     A real customer never sees this, because a live deployment has
     the keys. It is here so the OWNER can tell "not switched on yet"
     apart from "broken". */
  if (!account.available) {
    $('ai-enable').style.display = 'block';
    $('ai-enable').innerHTML = `
      <div class="aie-title">Hire Alien AI is not switched on for this site</div>
      <p>Your customers cannot buy AI credit until you add an OpenAI key on the server.
      Set <code>MANAGED_AI_ENABLED</code> and <code>MANAGED_AI_KEY</code>, then restart.
      Until then everyone uses their own API key, which works normally.</p>
      <p class="aie-note">Only you see this message.</p>`;
    return;
  }

  if (!account.enabled) {
    $('ai-enable').style.display = 'block';
    /* Using their own key. We genuinely cannot see what they spend —
       saying so is more useful than showing an empty meter. */
    $('ai-cost-always').style.display = 'block';
    $('aca-mode').textContent = 'YOUR OWN KEY';
    $('aca-body').innerHTML =
      '<p class="aca-p">You pay OpenAI directly, so your AI costs appear on <b>their</b> bill, not ours. ' +
      'Your monthly plan covers the platform; see the Billing page for what you pay.</p>' +
      '<p class="aca-p aca-dim">Want your AI costs shown here instead? Switch on Hire Alien AI below and we handle the AI, ' +
      'billed per conversation with a live running total.</p>';
    return;
  }

  $('ai-enable').style.display = 'none';
  $('ai-credit').style.display = 'block';

  $('ai-cost-always').style.display = 'block';
  $('aca-mode').textContent = 'MANAGED AI · LIVE';
  try {
    const u = await api('/managed-ai/usage');
    const today = new Date().toISOString().slice(0, 10);
    const todays = u.usage.filter(x => (x.at || '').slice(0, 10) === today);
    $('aca-body').innerHTML =
      '<div class="aca-grid">' +
      `<div><b>${todays.length}</b><span>jobs today</span></div>` +
      `<div><b>$${account.spentThisMonth}</b><span>spent this month</span></div>` +
      `<div><b>${u.usage[0] ? u.usage[0].charge : '—'}</b><span>last job</span></div>` +
      `<div><b>$${account.credit.remaining}</b><span>credit left</span></div>` +
      '</div>' +
      (u.usage.length
        ? '<div class="aca-recent">' + u.usage.slice(0, 5).map(x =>
            `<div class="aca-row"><span>${new Date(x.at).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})}</span>` +
            `<span>${x.channel || 'chat'}</span><b>${x.charge}</b></div>`).join('') + '</div>'
        : '<p class="aca-p aca-dim">Nothing billed yet. Costs appear here the moment your AI answers someone.</p>');
  } catch {
    $('aca-body').innerHTML = '<p class="aca-p aca-dim">Could not load your usage just now.</p>';
  }

  $('aic-purchased').textContent = '$' + account.credit.purchased;
  $('aic-used').textContent = '$' + account.credit.used;
  $('aic-remaining').textContent = '$' + account.credit.remaining;

  const purchased = parseFloat(account.credit.purchased) || 0;
  const remaining = parseFloat(account.credit.remaining) || 0;
  const pct = purchased > 0 ? Math.max(0, Math.min(100, (remaining / purchased) * 100)) : 0;
  $('aic-bar-fill').style.width = pct + '%';
  $('aic-bar-fill').className = 'aic-bar-fill' + (pct < 20 ? ' low' : '');

  $('aic-est').textContent = account.credit.approxConversationsLeft > 0
    ? `About ${account.credit.approxConversationsLeft.toLocaleString()} more conversations at your current usage.`
    : 'No credit left — top up to carry on.';

  $('aic-low').style.display = account.credit.lowBalance ? 'block' : 'none';
  $('aic-badge').textContent = account.paused ? 'PAUSED' : '';

  const packs = await api('/managed-ai/packs');
  $('aic-packs').innerHTML = packs.packs.map(p =>
    `<button class="aic-pack" data-amount="${p.amount}">${p.label}</button>`).join('');
  $('aic-packs').querySelectorAll('.aic-pack').forEach(b =>
    b.addEventListener('click', () => buyCredit(b.dataset.amount, b)));
}


/* =====================================================================
   BUYING AI CREDIT
   ---------------------------------------------------------------------
   Moved here from inside dashboard.html when the credit panel moved to
   billing.html. It was left behind, so the billing page had the pack
   buttons and no function to run — five buttons that did nothing, which
   is the exact fault this whole round has been about.

   Shared code belongs in the shared file.
===================================================================== */
async function buyCredit(amount, btn) {
  const st = $('aic-status') || $('aie-status');
  if (btn) btn.disabled = true;
  if (st) { st.className = 'aic-status'; st.textContent = 'Opening the payment page…'; }

  try {
    const r = await api('/managed-ai/buy-credit', { method: 'POST', body: { amount: Number(amount) } });
    if (r.checkoutUrl) { location.href = r.checkoutUrl; return; }
    throw new Error('No payment page was returned.');
  } catch (err) {
    /* The hint, when the server sends one, names the setup step that is
       missing — far more use than "something went wrong". */
    const msg = err.hint ? (err.message + ' ' + err.hint) : err.message;
    if (st) { st.className = 'aic-status bad'; st.textContent = msg; }
    else { alert(msg); }
    if (btn) btn.disabled = false;
  }
}
