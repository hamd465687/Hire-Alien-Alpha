/* =====================================================================
   website-signed-in-pages-match.test.js
   ---------------------------------------------------------------------
   "AFTER SIGNUP THE WEBSITE AND IN THE APP THE COLOUR THEME AND
    DESIGNING IS NOT SAME IN THE FRONT INTERFACE OF THIS WEBSITE MAKE
    ALL THIS ABSOLUTELY MATCH ... AFTER SIGNUP EVERYTHING AFTER IN THE
    WEBSITE AND IN THE APP IS DARK GREEN THE OLD THEME THIS IS NOT
    ACCEPTABLE"

   WHAT WAS ACTUALLY WRONG

   The new design was built, measured and shipped — for the fourteen
   pages a visitor sees BEFORE signing up. Every page behind the sign-in
   was left on the old near-black green: the dashboard, billing,
   settings, set-up, channels, analytics, manage and the wizard.

   So the moment somebody finished signing up, the site changed
   character completely. That is worse than either design on its own,
   because it reads as two different products wearing one name — and
   the half a paying customer actually lives in was the old one.

   WHY THIS FILE MEASURES RATHER THAN READS THE SOURCE

   The tempting test is "does this page link aurora.css". That passes
   the moment the line is added and says nothing about what the page
   looks like, which is the whole question. A page can link the new
   stylesheet and still be black, because its own rules name their
   colours literally and win.

   So every check here loads the page in a real browser, signed in, and
   reads the colours the browser actually computed.
   ===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const fs = require('fs');

const SITE = path.join(__dirname, '..', '..', 'website');
const hasSite = fs.existsSync(path.join(SITE, 'dashboard.html'));

let chromium = null;
try { ({ chromium } = require('playwright')); } catch { /* skipped below */ }

const when = (hasSite && chromium)
  ? test
  : (name) => test(name, { skip: 'the website or a browser is not available in this copy' }, () => {});

const TYPES = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.json': 'application/json', '.woff2': 'font/woff2', '.ico': 'image/x-icon',
  '.xml': 'application/xml', '.txt': 'text/plain',
};

/* Every page a customer sees after signing up. The query strings are
   the ones the sidebar links actually carry. */
const SIGNED_IN_PAGES = [
  'dashboard.html',
  'billing.html',
  'settings.html',
  'deploy.html?id=agt_test',
  'deploy-agent.html?id=agt_test',
  'analytics.html?id=agt_test',
  'manage.html?id=agt_test',
  'wizard.html',
];

let server = null;
let origin = '';
let browser = null;

before(async () => {
  if (!hasSite || !chromium) return;
  server = http.createServer((req, res) => {
    const name = decodeURIComponent(String(req.url).split('?')[0]);
    const file = path.join(SITE, name === '/' ? 'index.html' : name.replace(/^\/+/, ''));
    if (!file.startsWith(SITE)) { res.writeHead(403); return res.end(); }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); return res.end('not found'); }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream' });
      res.end(data);
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
});

after(async () => {
  if (browser) await browser.close();
  if (server) server.close();
});

/* Open a page as a signed-in customer.

   These pages send a visitor with no sign-in straight to the login
   screen, so a signed-out visit would measure login.html eight times
   over and pass. The token is planted first, exactly as logging in
   leaves the browser.

   This harness serves files and has no API, so the pages' own requests
   come back 404 and some panels show their "could not load" state.
   That does not matter here: the question is what COLOUR the page and
   its furniture are, and the layout, sidebar, cards and type are all
   drawn before any answer arrives. */
async function openSignedIn(file, viewport = { width: 1440, height: 900 }, openVeils = false) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  await page.goto(`${origin}/dashboard.html`, { waitUntil: 'domcontentloaded' }).catch(() => {});
  await page.evaluate(() => {
    localStorage.setItem('hirealien_token', 'test-token-for-colour-measurement');
    localStorage.setItem('hirealien_user', JSON.stringify({
      id: 'usr_test', name: 'Test Owner', email: 'owner@example.com', company: 'Test Co',
    }));
  });
  await page.goto(`${origin}/${file}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(900);

  if (openVeils) await showTheHiddenPanels(page);
  await page.waitForTimeout(250);
  return { page, ctx };
}

async function showTheHiddenPanels(page) {
  /* THE PANELS THAT ONLY APPEAR WHEN SOMETHING HAPPENS.

     A customer meets all of these in their first five minutes —
     the confirmation before an employee is created, the screen that
     waits while it is built — and every sweep in this file walked
     straight past them, because they are display:none until a button
     is pressed. Three of them were still painted near-black long
     after the rest of the product was white, and the only reason
     nobody caught it here is that nobody opened them.

     Shown by hand rather than by clicking, because clicking runs the
     page's own code and needs a real account; the colours do not. */
  await page.evaluate(() => {
    document.querySelectorAll('.confirm-veil, .build-veil').forEach(el => {
      el.classList.add('open');
      el.style.display = 'flex';
      el.hidden = false;
    });
    document.querySelectorAll('[hidden]').forEach(el => {
      if (/dl-file|sticky|confirm|build/.test(el.className || '')) el.hidden = false;
    });
  });
  await page.waitForTimeout(250);
}

/* The one measurement both of the checks below are built on, kept in
   one place so the two cannot drift apart. */
const MEASURE = `
  function lum(c) {
    const m = String(c).match(/[\\d.]+/g);
    if (!m) return 1;
    const v = m.slice(0, 3).map(x => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); });
    return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
  }
  function opaque(c) {
    const m = String(c).match(/[\\d.]+/g);
    if (!m) return false;
    return m.length < 4 || parseFloat(m[3]) > 0.5;
  }
`;

/* =====================================================================
   1. NO PAGE BEHIND THE SIGN-IN IS STILL DARK
   ---------------------------------------------------------------------
   The old theme's page colour was #02100C — near-black. Measured as
   relative luminance that is 0.006. White is 1.0. Anything below 0.5
   is a dark page by any reading, so the threshold needs no argument.
===================================================================== */
when('EVERY PAGE A CUSTOMER SEES AFTER SIGNING UP IS LIGHT, NOT THE OLD NEAR-BLACK GREEN', async () => {
  const failures = [];

  for (const file of SIGNED_IN_PAGES) {
    const { page, ctx } = await openSignedIn(file);
    try {
      const m = await page.evaluate('(() => {' + MEASURE + `
        const body = getComputedStyle(document.body);
        const html = getComputedStyle(document.documentElement);
        const pageBg = opaque(body.backgroundColor) ? body.backgroundColor : html.backgroundColor;
        return { pageBg, pageLum: lum(pageBg), bodyText: body.color };
      ` + '})()');
      if (m.pageLum < 0.5) {
        failures.push(`${file} — the page itself is ${m.pageBg} (luminance ${m.pageLum.toFixed(3)})`);
      }
    } finally { await ctx.close(); }
  }

  assert.deepStrictEqual(failures, [],
    'These pages are still on the old near-black green. The new design — white, emerald and '
    + 'soft mint — was built and measured for the pages a visitor sees BEFORE signing up, and '
    + 'every page behind the sign-in was left behind. So the site changes character the moment '
    + 'somebody becomes a customer, and the half they actually live in is the old one.\n\n    '
    + failures.join('\n    '));
});

/* =====================================================================
   2. AND NOTHING LARGE INSIDE THEM IS DARK EITHER
   ---------------------------------------------------------------------
   A page can be given a white background and still be mostly black,
   because the sidebar, the cards and the panels each name their own
   colour. This is the check that caught four dark panels and a phone
   notch when the front page was built, and it is why that page is
   actually white rather than white round the edges.
===================================================================== */
when('AND NO LARGE PANEL, SIDEBAR OR CARD INSIDE THEM IS DARK EITHER', async () => {
  const failures = [];

  for (const file of SIGNED_IN_PAGES) {
    const { page, ctx } = await openSignedIn(file);
    try {
      const bad = await page.evaluate('(() => {' + MEASURE + `
        const out = [];
        document.querySelectorAll('*').forEach(el => {
          const r = el.getBoundingClientRect();
          /* Big enough that a person would call it a surface. Small
             dark things — a button, a dot, a tag — are design, not the
             old theme showing through. */
          if (r.width < 180 || r.height < 60) return;
          const cs = getComputedStyle(el);
          if (cs.visibility === 'hidden' || cs.display === 'none' || parseFloat(cs.opacity) < 0.1) return;
          if (!opaque(cs.backgroundColor)) return;
          const L = lum(cs.backgroundColor);
          if (L < 0.35) {
            out.push(el.tagName.toLowerCase()
              + (el.id ? '#' + el.id : '')
              + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.') : '')
              + '  ' + cs.backgroundColor
              + '  ' + Math.round(r.width) + 'x' + Math.round(r.height));
          }
        });
        return [...new Set(out)].slice(0, 8);
      ` + '})()');
      if (bad.length) failures.push(`${file}\n      ${bad.join('\n      ')}`);
    } finally { await ctx.close(); }
  }

  assert.deepStrictEqual(failures, [],
    'Large dark surfaces are still showing inside these pages. Giving a page a white '
    + 'background is not the same as making it light: the sidebar, the cards and the panels '
    + 'each name their own colour, and a page can be white only round the edges.\n\n    '
    + failures.join('\n\n    '));
});

/* =====================================================================
   3. AND EVERY WORD ON THEM CAN STILL BE READ
   ---------------------------------------------------------------------
   Turning a dark page light is exactly how text becomes invisible:
   pale type written for a black background disappears on white. This
   already shipped once on this project — a price, "Basic is $89 a
   month", at 1.3:1 — so it is measured here rather than looked at.
===================================================================== */
when('AND NO TEXT ON THEM IS UNREADABLE AGAINST WHAT IS BEHIND IT', async () => {
  const failures = [];

  for (const file of SIGNED_IN_PAGES) {
    const { page, ctx } = await openSignedIn(file, { width: 1280, height: 900 });
    try {
      const bad = await page.evaluate('(() => {' + MEASURE + `
      function flatten(c) {
        /* LAY IT OVER THE WHITE BEFORE JUDGING IT.

           A background of rgba(0, 184, 107, 0.12) is a faint wash on
           a white page — almost white, and perfectly readable. Judged
           by its raw numbers it is a solid emerald, and the ink on it
           was reported as unreadable when it is not. A check that
           invents faults gets ignored, which costs exactly as much as
           one that misses them. */
        /* DOUBLED ON PURPOSE. This lives inside a template literal,
           where \\d is an escape that collapses to a plain d — so a
           regex written /[\\d.]+/ here reaches the browser as
           /[d.]+/ and matches no digits at all. flatten() then
           returned every colour unchanged and quietly did nothing,
           while looking completely correct in the file. */
        const m = String(c).match(/[\\d.]+/g);
        if (!m || m.length < 3) return c;
        const a = m.length > 3 ? parseFloat(m[3]) : 1;
        if (!(a < 1)) return c;
        return 'rgb(' + (Number(m[0]) * a + 255 * (1 - a)) + ', '
                      + (Number(m[1]) * a + 255 * (1 - a)) + ', '
                      + (Number(m[2]) * a + 255 * (1 - a)) + ')';
      }
        function bgOf(el) {
          let e = el;
          while (e) {
            const cs = getComputedStyle(e);
            /* A GRADIENT IS STILL SOMETHING TO READ AGAINST.
            
                         This used to return 'IMG' and the caller skipped the
                         element entirely, so EVERY gradient-filled surface was
                         exempt from being checked at all. Two things walked
                         through that hole: the main green button, carrying white
                         text at 1.7:1 across the whole site, and the app's own
                         connection banner — dark red words on a dark red fill,
                         which is the one message the app exists to deliver and the
                         owner could not read it.
            
                         A gradient has no single colour, so its FIRST stop is
                         used: on these designs that is the lightest end, which is
                         the worst case for the white type they carry. A real
                         photograph still has to be judged by eye, and is still
                         skipped. */
            /* A GRADIENT CLIPPED TO THE TEXT IS NOT A BACKGROUND.
            
               .money-fig paints a gradient and then clips it to the
               letterforms — the fill IS the writing, and there is no
               coloured panel behind it at all. Reading it as one made
               the price on the pricing page look unreadable when it is
               perfectly legible. Walk past it to whatever really sits
               behind. */
            if (/text/.test(cs.webkitBackgroundClip || cs.backgroundClip || '')) { e = e.parentElement; continue; }
            if (cs.backgroundImage && cs.backgroundImage !== 'none') {
              const stop = (String(cs.backgroundImage).match(/rgba?\([^)]+\)/) || [])[0];
              if (stop) return stop;
              return 'IMG';
            }
            if (opaque(cs.backgroundColor)) return cs.backgroundColor;
            e = e.parentElement;
          }
          return 'rgb(255, 255, 255)';
        }
        const out = [];
        document.querySelectorAll('p,span,b,strong,li,h1,h2,h3,h4,a,div,label,button,code,small,td,th').forEach(el => {
          if (!el.firstChild || el.firstChild.nodeType !== 3) return;
          const t = el.textContent.trim();
          if (!t || t.length < 3) return;
          const cs = getComputedStyle(el);
          if (cs.webkitTextFillColor === 'rgba(0, 0, 0, 0)') return;   // gradient-filled text
          if (cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.1) return;
          const r = el.getBoundingClientRect();
          if (r.width < 4 || r.height < 4) return;
          const bg = bgOf(el);
          if (bg === 'IMG') return;                                    // judged by eye
          const L1 = lum(flatten(cs.webkitTextFillColor || cs.color)), L2 = lum(flatten(bg));
          const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
          if (ratio < 3) out.push(ratio.toFixed(2) + ':1  "' + t.slice(0, 44) + '"  ' + cs.color + ' on ' + bg);
        });
        return [...new Set(out)].slice(0, 6);
      ` + '})()');
      if (bad.length) failures.push(`${file}\n      ${bad.join('\n      ')}`);
    } finally { await ctx.close(); }
  }

  assert.deepStrictEqual(failures, [],
    'Text on these pages cannot be read against what is behind it. Pale type written for a '
    + 'black background is invisible on white, and invisible is exactly what a screenshot does '
    + 'not show you.\n\n    ' + failures.join('\n\n    '));
});

/* =====================================================================
   4. THE SAME PALETTE, NOT MERELY A LIGHT ONE
   ---------------------------------------------------------------------
   Light is not the point; MATCHING is. So the greens these pages use
   are compared against the greens the front page uses, by hue, and
   anything outside the emerald/mint family is named.
===================================================================== */
when('AND THE GREENS ON THEM ARE THE SAME GREENS AS THE FRONT PAGE', async () => {
  const failures = [];

  for (const file of ['index.html'].concat(SIGNED_IN_PAGES)) {
    const { page, ctx } = await openSignedIn(file);
    try {
      const strays = await page.evaluate(`(() => {
        function hueOf(c) {
          const m = String(c).match(/[\\d.]+/g);
          if (!m) return null;
          const [r, g, b] = m.slice(0, 3).map(Number);
          const a = m.length > 3 ? parseFloat(m[3]) : 1;
          if (a < 0.35) return null;
          const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
          if (mx - mn < 26) return null;            /* grey, white, near-black: no hue to judge */
          let h;
          if (mx === r) h = ((g - b) / (mx - mn)) % 6;
          else if (mx === g) h = (b - r) / (mx - mn) + 2;
          else h = (r - g) / (mx - mn) + 4;
          h = Math.round(h * 60); if (h < 0) h += 360;
          return h;
        }
        /* ONE COLOUR IS ALLOWED OUT OF THE FAMILY, AND ONLY HERE.

           Something has to say "this will delete your account" or "that
           did not save", and saying it in green is worse design, not
           better. So a red is allowed — but only on an element that is
           actually an error, a warning or a destructive action, and
           never on a surface. Everywhere else, a colour outside the
           emerald and mint family is a colour the brief asked us not to
           introduce. */
        function isDangerElement(el) {
          for (let e = el; e; e = e.parentElement) {
            const id = (e.id || '') + ' ' + (typeof e.className === 'string' ? e.className : '');
            if (/\\b(error|danger|bad|warn|delete|del-|destruct|fail)/i.test(id)) return true;
            if (e.getAttribute && /alert|status/.test(e.getAttribute('role') || '')) return true;
          }
          return false;
        }
        function isRed(h) { return h >= 338 || h <= 25; }

        const out = [];
        document.querySelectorAll('*').forEach(el => {
          const r = el.getBoundingClientRect();
          /* SMALL IS NOT UNIMPORTANT.

             This skipped anything under 24x12, and the wizard's role
             dots are 9x9. Seven of them, on the first screen after
             signing up, and they were inline-styled #00E5FF, #2E7BFF,
             #4DA8FF, #5CC8FF, #FF6B8A, #6FB8FF and #E8E8E8 — six
             blues, a pink and a grey. The check that exists to catch
             a colour from outside the palette stepped over all of
             them because they are small, which is exactly backwards:
             a dot is nothing BUT colour. */
          if (r.width < 6 || r.height < 6) return;
          const cs = getComputedStyle(el);
          if (cs.visibility === 'hidden' || cs.display === 'none') return;
          const danger = isDangerElement(el);
          for (const [what, c] of [['background', cs.backgroundColor], ['text', cs.color], ['border', cs.borderTopColor]]) {
            const h = hueOf(c);
            if (h === null) continue;
            /* The brief allows emerald and mint, which live between
               about 110 and 185 degrees. */
            if (h >= 110 && h <= 185) continue;
            if (danger && isRed(h) && what !== 'background') continue;
            out.push(what + ' hue ' + h + '  ' + c + '  on ' + el.tagName.toLowerCase()
              + (el.id ? '#' + el.id : '')
              + (danger ? '  (danger element, but this is a ' + what + ')' : ''));
          }
        });
        return [...new Set(out)].slice(0, 6);
      })()`);
      if (strays.length) failures.push(`${file}\n      ${strays.join('\n      ')}`);
    } finally { await ctx.close(); }
  }

  assert.deepStrictEqual(failures, [],
    'These pages use colours from outside the emerald and mint family the design allows, so '
    + 'they do not match the front page even where they are light. A customer notices this as '
    + '"it feels like a different website".\n\n    ' + failures.join('\n\n    '));
});

/* =====================================================================
   5. NO GREY
   ---------------------------------------------------------------------
   "Remove the grey colour everywhere ... it needs to be glowy white and
    green, grey colour is not good."

   The first conversion got the pages off near-black and onto white, and
   then wrote the body copy in #3c4d45 — which has a green hue on paper
   and a chroma of 17 out of 255. At that little colour the eye calls it
   grey, and it was the colour of almost every word on every page behind
   the sign-in: 276 places across the eight pages and the app.

   This is why "it has a green hue" is not a defence and the measurement
   has to be CHROMA, the distance from grey, rather than hue. A hue
   check passes a colour that is 1.7% green. A person does not.

   What is deliberately NOT grey for this purpose:
     - white and the near-whites, above 0.88 luminance — the paper
     - the ink, below 0.035 — black headlines were asked for by name

   Everything in between is a colour somebody chose, and it has to be
   a colour.
===================================================================== */
/* HOW MUCH COLOUR STOPS SOMETHING BEING GREY.

   Chroma is the distance a colour sits from grey, out of 255. This
   check first used 30 as "18 or more is a colour", and a deliberate
   undo of one of the three fixes walked straight through it: the old
   #6b7d74 measures exactly 18, so it was waved past by the very
   threshold meant to catch it — while being, to any eye, grey. It is
   used in 86 places.

   A borderline that lets the thing it is hunting for through is worse
   than no borderline, because it reports success. 30 is where a
   mid-tone starts to read as a colour rather than as a tinted grey;
   every colour this theme actually uses is far above it (the three
   green text tiers measure 84, 74 and 68) so there is no cliff to
   balance on. */
const GREY_CHROMA = 30;   /* see the note where it is used */

const GREY_SCAN = `
  function parse(c) {
    /* ONLY A COLOUR CAN BE JUDGED A COLOUR.

       An SVG fill is often a reference to a gradient — fill:
       url("#ha-head-1") — and pulling the digits out of that gives
       nonsense. The first version of this check did exactly that,
       got a chroma of NaN, and because every comparison against NaN
       is false it fell through to "this is grey" and named the logo
       on all eight pages. A test that reports things it cannot
       measure teaches people to skim its output. */
    const s = String(c);
    if (!/^rgba?\\(/.test(s)) return null;
    const m = s.match(/[\\d.]+/g);
    if (!m || m.length < 3) return null;
    const [r, g, b] = m.slice(0, 3).map(Number);
    const a = m.length > 3 ? parseFloat(m[3]) : 1;
    if (![r, g, b, a].every(Number.isFinite)) return null;
    return { r, g, b, a };
  }
  function lumOf(p) {
    const v = [p.r, p.g, p.b].map(x => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); });
    return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
  }
  function chromaOf(p) { return Math.max(p.r, p.g, p.b) - Math.min(p.r, p.g, p.b); }

  function greysOn(root) {
    const found = {};
    root.querySelectorAll('*').forEach(el => {
      const r = el.getBoundingClientRect();
      if (r.width < 6 || r.height < 6) return;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none') return;
      const props = [
        ['text', cs.webkitTextFillColor || cs.color],
        ['background', cs.backgroundColor],
        ['border', cs.borderTopColor],
        ['icon fill', cs.fill],
        ['icon stroke', cs.stroke],
      ];
      for (const [what, raw] of props) {
        let p = parse(raw);
        if (!p || p.a < 0.25) continue;
      /* COMPOSITE BEFORE JUDGING, OR A SEE-THROUGH BLACK READS AS INK.

         These surfaces are written as rgba(11, 9, 6, 0.4) — a
         near-black at forty per cent. Judged by its raw numbers that
         is ink, and ink is deliberately skipped here because black
         headlines were asked for by name. On a white page it is a mid
         grey, and it was the background of the dashboard sidebar, the
         connection history and the comparison boxes on the home page.

         So every colour is first laid over the white it sits on, the
         way the screen lays it, and judged as it is actually seen.
         Four grey surfaces walked past this check until it did. */
      if (p.a < 1) {
        p = {
          r: p.r * p.a + 255 * (1 - p.a),
          g: p.g * p.a + 255 * (1 - p.a),
          b: p.b * p.a + 255 * (1 - p.a),
          a: 1,
        };
      }
        const L = lumOf(p), C = chromaOf(p);
        if (L > 0.88 || L < 0.035) continue;    /* paper, and ink */
        if (C >= ${GREY_CHROMA}) continue;         /* has real colour in it */
        const key = what + '|' + raw;
        if (!found[key]) {
          found[key] = what + '  ' + raw + '  (chroma ' + C + ' of 255)  e.g. '
            + el.tagName.toLowerCase()
            + (el.id ? '#' + el.id : '')
            + (typeof el.className === 'string' && el.className.trim()
                ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.') : '');
        }
      }
    });
    return Object.values(found);
  }
`;

when('THERE IS NO GREY ON ANY PAGE A CUSTOMER SEES AFTER SIGNING UP', async () => {
  const failures = [];

  for (const file of SIGNED_IN_PAGES) {
    const { page, ctx } = await openSignedIn(file);
    try {
      const greys = await page.evaluate('(() => {' + GREY_SCAN + `
        return greysOn(document).slice(0, 8);
      ` + '})()');
      if (greys.length) failures.push(`${file}\n      ${greys.join('\n      ')}`);
    } finally { await ctx.close(); }
  }

  assert.deepStrictEqual(failures, [],
    'Grey is still being used on these pages. The theme is meant to be white and green: a '
    + 'colour with a green hue but almost no colour in it reads as grey to a person, however '
    + 'it is written down. Chroma is how far a colour is from grey, out of 255 — under 18 and '
    + 'the eye calls it grey.\n\n    ' + failures.join('\n\n    '));
});

/* =====================================================================
   6. AND IT GLOWS
   ---------------------------------------------------------------------
   "It needs to be GLOWY white and green."

   That is a real instruction, not decoration: it is the difference
   between a white page and a white page that looks lit. The front page
   has it — every card carries a soft green bloom rather than the grey
   drop-shadow a template gives you. The pages behind the sign-in were
   converted to white and left flat.

   A grey shadow under green glass is the single thing that makes a
   design look generic, so the shadow is measured for colour: it has to
   be green, not grey, and there has to be one.
===================================================================== */
when('AND THE PANELS GLOW GREEN RATHER THAN SITTING FLAT OR CASTING GREY', async () => {
  const failures = [];

  for (const file of SIGNED_IN_PAGES) {
    const { page, ctx } = await openSignedIn(file);
    try {
      const verdict = await page.evaluate(`(() => {
        function parse(c) {
          const m = String(c).match(/[\\d.]+/g);
          if (!m) return null;
          const [r, g, b] = m.slice(0, 3).map(Number);
          return { r, g, b };
        }
        /* The panels a person reads the page through. */
        const panels = [...document.querySelectorAll('.card, .panel, .set-card, .myplan, .fact-card, .meter-card, .dep-card, .role-opt, .stat-card')]
          .filter(el => { const r = el.getBoundingClientRect(); return r.width > 120 && r.height > 50; });
        if (!panels.length) return { none: true };

        const flat = [];
        const greyCast = [];
        for (const el of panels.slice(0, 14)) {
          const sh = getComputedStyle(el).boxShadow;
          if (!sh || sh === 'none') {
            flat.push(el.className.toString().trim().split(/\\s+/).slice(0, 2).join('.'));
            continue;
          }
          /* Every colour named in the shadow must be green-leaning.
             An inset white highlight is part of glass, not a cast, so
             near-whites are allowed through. */
          const colours = sh.match(/rgba?\\([^)]+\\)/g) || [];
          for (const c of colours) {
            const p = parse(c);
            if (!p) continue;
            if (p.r > 230 && p.g > 230 && p.b > 230) continue;        /* the glass highlight */
            const chroma = Math.max(p.r, p.g, p.b) - Math.min(p.r, p.g, p.b);
            const greenest = p.g >= p.r && p.g >= p.b;
            if (chroma < 12 || !greenest) {
              greyCast.push(el.className.toString().trim().split(/\\s+/).slice(0, 2).join('.') + ' casts ' + c);
            }
          }
        }
        return { flat: [...new Set(flat)], greyCast: [...new Set(greyCast)], panels: panels.length };
      })()`);

      if (verdict.none) continue;                 /* this page has no panels to judge */
      const bad = [];
      if (verdict.flat && verdict.flat.length) bad.push('no shadow at all on: ' + verdict.flat.join(', '));
      if (verdict.greyCast && verdict.greyCast.length) bad.push(verdict.greyCast.join('; '));
      if (bad.length) failures.push(`${file}\n      ${bad.join('\n      ')}`);
    } finally { await ctx.close(); }
  }

  assert.deepStrictEqual(failures, [],
    'These panels either sit flat or cast a grey shadow. The theme is meant to be glowy white '
    + 'and green, and a grey shadow under green glass is the one thing that makes a design '
    + 'look like a template.\n\n    ' + failures.join('\n\n    '));
});

/* =====================================================================
   7. THE CARDS A CUSTOMER MEETS IN THEIR FIRST FIVE MINUTES
   ---------------------------------------------------------------------
   The confirmation before an employee is created, and the screen that
   waits while it is built, are display:none until a button is
   pressed. Every sweep above walked straight past them, and all of
   them were still painted near-black long after the rest of the
   product was white. Nobody caught it here because nobody opened them.

   They are measured on their own rather than with the rest of the
   page, because a modal scrim is SUPPOSED to dim what is behind it.
   Folding them into the sweeps above would have meant either failing
   the scrim for doing its job, or weakening the scrim until it was a
   grey again — and the second is how a test quietly stops testing.
===================================================================== */
when('AND THE CARDS IN THE CREATION FLOW ARE CREAM, NOT BLACK', async () => {
  const { page, ctx } = await openSignedIn('wizard.html', { width: 1440, height: 900 }, true);
  try {
    const verdict = await page.evaluate('(() => {' + GREY_SCAN + `
      function lumRaw(c) {
        const p = parse(c);
        if (!p) return null;
        const over = p.a < 1
          ? { r: p.r * p.a + 255 * (1 - p.a), g: p.g * p.a + 255 * (1 - p.a), b: p.b * p.a + 255 * (1 - p.a), a: 1 }
          : p;
        return lumOf(over);
      }
      const out = { missing: [], dark: [], unreadable: [] };

      for (const sel of ['.confirm-card', '.build-inner']) {
        const el = document.querySelector(sel);
        if (!el) { out.missing.push(sel); continue; }
        const cs = getComputedStyle(el);
        /* These are painted with a gradient, so the flat colour is
           transparent — the gradient is what has to be read. */
        const paint = cs.backgroundImage && cs.backgroundImage !== 'none'
          ? cs.backgroundImage : cs.backgroundColor;
        const firstColour = (String(paint).match(/rgba?\\([^)]+\\)/) || [])[0];
        const L = firstColour ? lumRaw(firstColour) : null;
        if (L === null || L < 0.8) {
          out.dark.push(sel + '  ' + String(paint).slice(0, 80) + '  luminance ' + (L === null ? '?' : L.toFixed(3)));
        }
        /* And the words on it have to be readable against cream. */
        el.querySelectorAll('h1,h2,h3,p,b,span,li,button').forEach(t => {
          if (!t.firstChild || t.firstChild.nodeType !== 3) return;
          const txt = t.textContent.trim();
          if (!txt || txt.length < 3) return;
          const ts = getComputedStyle(t);
          if (ts.webkitTextFillColor === 'rgba(0, 0, 0, 0)') return;
          const tl = lumRaw(ts.webkitTextFillColor || ts.color);
          if (tl === null) return;
          /* AGAINST WHAT IS ACTUALLY BEHIND IT, not against the card.

             The first version of this assumed every word sat on the
             cream. "Yes, create it" is white on its own green button,
             and it was reported as unreadable while being perfectly
             legible. A contrast check that does not walk up for the
             real background invents faults, and inventing faults is
             how a test gets ignored. */
          let bgL = null;
          for (let e = t; e && e !== el.parentElement; e = e.parentElement) {
            const es = getComputedStyle(e);
            if (es.backgroundImage && es.backgroundImage !== 'none') {
              const first = (String(es.backgroundImage).match(/rgba?\([^)]+\)/) || [])[0];
              if (first) { bgL = lumRaw(first); break; }
            }
            const flat = parse(es.backgroundColor);
            if (flat && flat.a > 0.5) { bgL = lumRaw(es.backgroundColor); break; }
          }
          if (bgL === null) bgL = 0.93;        /* the cream card itself */
          const ratio = (Math.max(tl, bgL) + 0.05) / (Math.min(tl, bgL) + 0.05);
          if (ratio < 3) out.unreadable.push(sel + ' "' + txt.slice(0, 32) + '" ' + ts.color);
        });
      }
      return out;
    ` + '})()');

    assert.deepStrictEqual(verdict.missing, [],
      'the creation flow no longer has the cards this checks, so it is guarding nothing: '
      + verdict.missing.join(', '));
    assert.deepStrictEqual(verdict.dark, [],
      'These cards are still dark. A customer meets them in their first five minutes, between '
      + 'a white form and a white dashboard.\n      ' + verdict.dark.join('\n      '));
    assert.deepStrictEqual([...new Set(verdict.unreadable)], [],
      'Turning these cards cream left text on them that cannot be read — pale type written for '
      + 'a black card.\n      ' + [...new Set(verdict.unreadable)].join('\n      '));
  } finally { await ctx.close(); }
});
