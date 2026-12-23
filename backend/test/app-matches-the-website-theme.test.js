/* =====================================================================
   app-matches-the-website-theme.test.js
   ---------------------------------------------------------------------
   "IN THE APP THE COLOUR THEME AND DESIGNING IS NOT SAME IN THE FRONT
    INTERFACE OF THIS WEBSITE MAKE ALL THIS ABSOLUTELY MATCH ... IN THE
    APP IS DARK GREEN THE OLD THEME THIS IS NOT ACCEPTABLE"

   The desktop app was built to wear the same world as the website, and
   it did — until the website changed. Its stylesheet even says so in a
   comment: "the app wears the same world as the website. Same tokens,
   same measured contrast." The tokens are indeed the same NAMES. They
   are the old VALUES: a #02100C page, #EAFFF6 type, #3DFFD0 accents.

   So the app is the only part of the product still on the old design,
   and it is the part a customer sits in front of all day.

   HOW THIS IS CHECKED

   The app's screens are ordinary HTML and CSS. They are served here as
   files and measured in a real browser, the same way the website's
   pages are. Electron's own bridge is absent, so the panels that need
   it stay empty — which does not matter, because the question is what
   colour the app is, and its layout, panels, sidebar and type are all
   drawn before anything is loaded.

   The numbers are not re-derived here. They are read from the
   WEBSITE's stylesheet, so "matching" means matching the thing it is
   supposed to match rather than a second copy of the intention that
   can drift away from it.
   ===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const fs = require('fs');

const APP = path.join(__dirname, '..', '..', 'desktop-app', 'renderer');
const SITE_CSS = path.join(__dirname, '..', '..', 'website', 'css', 'aurora.css');
const hasApp = fs.existsSync(path.join(APP, 'index.html')) && fs.existsSync(SITE_CSS);

let chromium = null;
try { ({ chromium } = require('playwright')); } catch { /* skipped below */ }

const when = (hasApp && chromium)
  ? test
  : (name) => test(name, { skip: 'the desktop app or a browser is not available in this copy' }, () => {});

const TYPES = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.json': 'application/json', '.woff2': 'font/woff2', '.ico': 'image/x-icon',
};

let server = null;
let origin = '';
let browser = null;

before(async () => {
  if (!hasApp || !chromium) return;
  server = http.createServer((req, res) => {
    const name = decodeURIComponent(String(req.url).split('?')[0]);
    const file = path.join(APP, name === '/' ? 'index.html' : name.replace(/^\/+/, ''));
    if (!file.startsWith(APP)) { res.writeHead(403); return res.end(); }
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

/* Open the app's window. Electron's preload bridge does not exist
   here, so a stub stands in: it answers every call with nothing. The
   app is expected to cope with that — it is the same shape as a call
   that has not come back yet — and the colours are drawn either way. */
async function openApp(viewport = { width: 1280, height: 860 }) {
  const ctx = await browser.newContext({ viewport });
  await ctx.addInitScript(() => {
    const nothing = () => Promise.resolve(null);
    window.api = new Proxy({}, { get: () => nothing });
    window.electronAPI = window.api;
  });
  const page = await ctx.newPage();
  await page.goto(`${origin}/index.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(900);
  const shown = await page.evaluate(SHOW_EVERY_SCREEN);
  assert.ok(shown.length >= 10,
    `only ${shown.length} of the app's screens could be shown (${shown.join(', ')}). The ids `
    + 'this test opens have been renamed, so it is now measuring a fraction of the app and '
    + 'would pass with the rest of it still dark.');
  await page.waitForTimeout(250);
  return { page, ctx };
}

/* EVERY SCREEN, NOT JUST THE ONE THAT OPENS.

   The app is one window with four pages and, inside the employee
   page, five tabs — Talk to your employee, CRM, Documents, Connect
   your AI, Stats. Only one of them is on screen at a time, and a
   measurement of the visible one says nothing about the other eight.
   "Everything after in the app is dark green" is a statement about
   all of them.

   The pages and tabs are shown by hand here rather than by clicking,
   because clicking runs the app's own code, which needs Electron's
   bridge and a real employee. The colours do not: they come from the
   stylesheet the moment an element is visible. */
const SHOW_EVERY_SCREEN = `
  (() => {
    const shown = [];
    /* The four pages. */
    ['page-overview', 'page-activity', 'page-agent', 'page-empty'].forEach(id => {
      const el = document.getElementById(id);
      if (el) { el.style.display = 'block'; el.hidden = false; el.classList.add('active'); shown.push(id); }
    });
    /* The five tabs inside the employee page. */
    ['tab-talk', 'tab-crm', 'tab-documents', 'tab-connect-ai', 'tab-usage', 'tab-stats'].forEach(id => {
      const el = document.getElementById(id);
      if (el) { el.style.display = 'block'; el.hidden = false; el.classList.add('active'); shown.push(id); }
    });
    /* THE CONNECTION BANNER.

       It is hidden until the app has something to say, so every sweep
       in this file walked past it — and the first time an owner
       actually saw it, the words were dark red on dark red and they
       could not read the one message the app exists to give them.
       Shown here, with text in it, so it is measured like everything
       else. */
    /* THE COMMAND CENTRE — "Open the conversation".

       A full-screen panel the owner reads for minutes at a time, and
       it stayed a night sky long after the rest of the product was
       white, because it is hidden until a button is pressed and no
       sweep ever opened it. */
    const cc = document.getElementById('command-centre');
    if (cc) {
      cc.classList.add('open');
      cc.style.display = 'block';
      cc.setAttribute('aria-hidden', 'false');
      shown.push('command-centre');
    }

    /* "TALK TO YOUR AGENT" — the immersive view.

       The same blind spot as the command centre, one screen over, and
       it survived the round that fixed that one: hidden behind
       aria-hidden until a button is pressed, so no sweep ever opened
       it, so it stayed a night sky with green monospace on it while
       the rest of the app was cream. The owner photographed it.

       Opened here WITH CONTENT, because an empty panel measures
       nothing: the briefing column, the chat and the status line are
       all drawn from data. */
    const im = document.getElementById('immersive');
    if (im) {
      im.classList.add('open');
      im.style.display = 'block';
      im.setAttribute('aria-hidden', 'false');
      const grid = document.getElementById('brief-grid');
      if (grid) {
        grid.innerHTML = '<div class="brief-stat"><div class="n">3</div><div class="l">conversations</div></div>'
          + '<div class="brief-stat"><div class="n accent">1</div><div class="l">captured</div></div>';
      }
      const caps = document.getElementById('brief-captures');
      if (caps) caps.innerHTML = '<h4>What it captured</h4><div class="brief-item">A table for four<span class="t">12:20</span></div>';
      const flags = document.getElementById('brief-flags');
      if (flags) flags.innerHTML = '<h4>Handed to a human</h4><div class="brief-empty">Nothing needed a person today.</div>';
      const chat = document.getElementById('immersive-chat');
      if (chat) {
        chat.innerHTML = '<div class="im-msg bot">Hello. I have handled 3 conversations in the last 24 hours.</div>'
          + '<div class="im-msg user">How many were orders?</div>'
          + '<div class="im-msg sys">thinking…</div>'
          + '<div class="im-capture"><div class="h">CAPTURED</div><div class="r"><span>Name</span><b>Ayesha</b></div></div>';
      }
      const bagent = document.getElementById('brief-agent');
      if (bagent) bagent.textContent = 'Front desk';
      const brole = document.getElementById('brief-role');
      if (brole) brole.textContent = 'receptionist';
      shown.push('immersive');
    }

    const banner = document.getElementById('link-banner');
    if (banner) {
      banner.hidden = false;
      banner.classList.add('is-bad');
      const t = document.getElementById('link-banner-text');
      if (t) t.textContent = 'Could not reach Hire Alien (https://www.hirealien.com/api): fetch failed. Your dashboard will show this AI employee as not connected.';
      shown.push('link-banner');
    }

    /* And the panels that only appear once a plan is known. */
    ['usage-panel', 'managed-ai-panel', 'byo-ai-panel'].forEach(id => {
      const el = document.getElementById(id);
      if (el) { el.style.display = 'block'; el.hidden = false; shown.push(id); }
    });
    return shown;
  })()
`;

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
   0. THE COPY IS STILL A COPY
   ---------------------------------------------------------------------
   The app and the website are two packages and cannot share one file
   on disk, so they share it by copy. A copy is the exact thing this
   project has been bitten by more than any other — one idea written
   down twice, and the two drifting apart — so the copy is compared
   here, byte for byte, every single run.

   If this fails, nothing is broken yet: the website's stylesheet was
   changed and the app's copy was not refreshed. Copy it across again.
===================================================================== */
test('THE APP\'S COPY OF THE WEBSITE STYLESHEET IS STILL IDENTICAL TO THE WEBSITE\'S', (t) => {
  const appCopy = path.join(APP, 'aurora.css');
  if (!fs.existsSync(SITE_CSS) || !fs.existsSync(appCopy)) {
    return t.skip('the website or the app is not present in this copy');
  }
  const site = fs.readFileSync(SITE_CSS, 'utf8');
  const app = fs.readFileSync(appCopy, 'utf8');
  assert.strictEqual(app, site,
    'The app\'s copy of the website stylesheet has drifted from the website\'s own. The app '
    + 'wears the website\'s theme by carrying a byte-for-byte copy of website/css/aurora.css, '
    + 'because the two ship as separate packages and cannot share one file. Nothing is broken '
    + 'yet — the website\'s stylesheet was changed and this copy was not refreshed:\n\n'
    + `    cp website/css/aurora.css desktop-app/renderer/aurora.css\n\n`
    + `    website: ${site.length} characters\n    app:     ${app.length} characters`);
});

/* =====================================================================
   1. THE APP IS LIGHT, LIKE THE SITE IT BELONGS TO
===================================================================== */
when('THE APP WINDOW IS LIGHT, NOT THE OLD NEAR-BLACK GREEN', async () => {
  const { page, ctx } = await openApp();
  try {
    /* WHAT IS ACTUALLY ON TOP AT THAT POINT, not what body says.

       Reading body's own background gives "transparent" here and a
       luminance of zero, which would be the right verdict for the
       wrong reason — the app's colour is painted by a full-window
       atmosphere layer sitting over the page, not by body. So this
       asks the browser what element is at a point and walks up from
       THAT, across a grid of points, which is as close as a
       measurement gets to what a person sees. */
    const m = await page.evaluate('(() => {' + MEASURE + `
      function paintedAt(x, y) {
        let e = document.elementFromPoint(x, y);
        while (e) {
          const cs = getComputedStyle(e);
          if (cs.backgroundImage && cs.backgroundImage !== 'none') return null;  /* judged by eye */
          if (opaque(cs.backgroundColor)) return cs.backgroundColor;
          e = e.parentElement;
        }
        return 'rgb(255, 255, 255)';
      }
      const w = innerWidth, h = innerHeight;
      const samples = [];
      for (const fx of [0.08, 0.3, 0.5, 0.7, 0.92]) {
        for (const fy of [0.08, 0.3, 0.5, 0.7, 0.92]) {
          const c = paintedAt(Math.round(w * fx), Math.round(h * fy));
          if (c) samples.push(c);
        }
      }
      const lums = samples.map(lum);
      const darkest = samples[lums.indexOf(Math.min(...lums))];
      return {
        bg: darkest,
        lum: Math.min(...lums),
        median: lums.sort((a, b) => a - b)[Math.floor(lums.length / 2)],
      };
    ` + '})()');
    assert.ok(m.median > 0.5,
      `The app's own window is ${m.bg} (luminance ${m.lum.toFixed(3)}). The website is white; `
      + 'the app is the part a customer sits in front of all day, and it is the only part of '
      + 'the product still wearing the old design. Its stylesheet says in a comment that it '
      + '"wears the same world as the website" — the token NAMES are the same, the values are '
      + 'the old ones.');
  } finally { await ctx.close(); }
});

/* =====================================================================
   2. AND SO IS EVERYTHING INSIDE IT
===================================================================== */
when('AND NO LARGE PANEL, SIDEBAR OR CARD INSIDE THE APP IS DARK', async () => {
  const { page, ctx } = await openApp();
  try {
    const bad = await page.evaluate('(() => {' + MEASURE + `
      const out = [];
      document.querySelectorAll('*').forEach(el => {
        const r = el.getBoundingClientRect();
        if (r.width < 180 || r.height < 60) return;
        const cs = getComputedStyle(el);
        if (cs.visibility === 'hidden' || cs.display === 'none' || parseFloat(cs.opacity) < 0.1) return;
        if (!opaque(cs.backgroundColor)) return;
        if (lum(cs.backgroundColor) < 0.35) {
          out.push(el.tagName.toLowerCase()
            + (el.id ? '#' + el.id : '')
            + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.') : '')
            + '  ' + cs.backgroundColor + '  ' + Math.round(r.width) + 'x' + Math.round(r.height));
        }
      });
      return [...new Set(out)].slice(0, 10);
    ` + '})()');
    assert.deepStrictEqual(bad, [],
      'Large dark surfaces are still showing inside the app. Making the window light is not '
      + 'the same as making the app light: each panel names its own colour.\n    '
      + bad.join('\n    '));
  } finally { await ctx.close(); }
});

/* =====================================================================
   3. AND EVERY WORD IN IT CAN BE READ
   ---------------------------------------------------------------------
   This is the check that matters most here. The app's type was chosen
   for a near-black window: #EAFFF6 on white is 1.1:1. Turning the
   window white without re-pointing the type would hand somebody an
   app that is blank.
===================================================================== */
when('AND EVERY WORD IN THE APP CAN BE READ AGAINST WHAT IS BEHIND IT', async () => {
  const { page, ctx } = await openApp({ width: 1280, height: 900 });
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
      document.querySelectorAll('p,span,b,strong,li,h1,h2,h3,h4,a,div,label,button,code,small,td,th,option').forEach(el => {
        if (!el.firstChild || el.firstChild.nodeType !== 3) return;
        const t = el.textContent.trim();
        if (!t || t.length < 3) return;
        const cs = getComputedStyle(el);
        if (cs.webkitTextFillColor === 'rgba(0, 0, 0, 0)') return;    /* gradient-filled text */
        if (cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.1) return;
        const r = el.getBoundingClientRect();
        if (r.width < 4 || r.height < 4) return;
        const bg = bgOf(el);
        if (bg === 'IMG') return;
        const L1 = lum(flatten(cs.webkitTextFillColor || cs.color)), L2 = lum(flatten(bg));
        const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
        if (ratio < 3) out.push(ratio.toFixed(2) + ':1  "' + t.slice(0, 44) + '"  ' + cs.color + ' on ' + bg + 
          + '  [' + el.tagName.toLowerCase()
          + (el.id ? '#' + el.id : '')
          + (typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/).join('.') : '')
          + ']');
      });
      return [...new Set(out)].slice(0, 10);
    ` + '})()');
    assert.deepStrictEqual(bad, [],
      'Text in the app cannot be read against what is behind it. The app\'s type was chosen '
      + 'for a near-black window — #EAFFF6 is 1.1:1 on white — so a window turned white '
      + 'without re-pointing the type is an app that looks empty.\n    ' + bad.join('\n    '));
  } finally { await ctx.close(); }
});

/* =====================================================================
   4. THE SAME COLOURS, READ FROM THE WEBSITE ITSELF
   ---------------------------------------------------------------------
   "Matching" is the actual request, so this does not restate the
   palette — it reads the website's own stylesheet and compares. A
   second copy of the intention would be one more thing to drift.
===================================================================== */
when('AND THE APP USES THE SAME GREENS AS THE WEBSITE, READ FROM THE WEBSITE', async () => {
  const siteCss = fs.readFileSync(SITE_CSS, 'utf8');
  const want = {};
  for (const name of ['--aur-emerald', '--aur-emerald-deep', '--aur-emerald-text', '--aur-mint', '--aur-ink']) {
    const m = siteCss.match(new RegExp(name + '\\s*:\\s*([^;]+);'));
    assert.ok(m, `the website's stylesheet no longer defines ${name}, so there is nothing to match`);
    want[name] = m[1].trim().toLowerCase();
  }

  const { page, ctx } = await openApp();
  try {
    const got = await page.evaluate(`(() => {
      const cs = getComputedStyle(document.documentElement);
      const out = {};
      for (const n of ['--aur-emerald','--aur-emerald-deep','--aur-emerald-text','--aur-mint','--aur-ink']) {
        out[n] = (cs.getPropertyValue(n) || '').trim().toLowerCase();
      }
      return out;
    })()`);

    const wrong = Object.keys(want).filter(n => got[n] !== want[n])
      .map(n => `${n}: the app says "${got[n] || '(nothing)'}", the website says "${want[n]}"`);

    assert.deepStrictEqual(wrong, [],
      'The app does not carry the website\'s own colours. These values are read out of '
      + 'website/css/aurora.css at the moment this test runs, rather than written down a '
      + 'second time here, so the two cannot drift apart without this failing.\n    '
      + wrong.join('\n    '));
  } finally { await ctx.close(); }
});

/* =====================================================================
   5. NO GREY IN THE APP EITHER
   ---------------------------------------------------------------------
   "Remove the grey colour everywhere ... it needs to be glowy white and
    green, grey colour is not good."

   The app inherits the website's colours, so the two greys that were
   nearly every word on the website were nearly every word here too.
   Fixed in the shared stylesheet — but the app also has furniture the
   website does not, so it is measured separately rather than assumed.

   The measurement is CHROMA, the distance a colour sits from grey, not
   hue. The greys in question had a green hue on paper and 17 of 255
   chroma, which the eye calls grey however it is written down.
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

const APP_GREY_SCAN = `
  function parseC(c) {
    /* A fill can be a reference to a gradient — url("#ha-head-app") —
       and digging digits out of that produces nonsense that then
       reports itself as grey. Only an rgb colour is judged here. */
    const s = String(c);
    if (!/^rgba?\\(/.test(s)) return null;
    const m = s.match(/[\\d.]+/g);
    if (!m || m.length < 3) return null;
    const [r, g, b] = m.slice(0, 3).map(Number);
    const a = m.length > 3 ? parseFloat(m[3]) : 1;
    if (![r, g, b, a].every(Number.isFinite)) return null;
    return { r, g, b, a };
  }
  function lumC(p) {
    const v = [p.r, p.g, p.b].map(x => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); });
    return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
  }
  function chromaC(p) { return Math.max(p.r, p.g, p.b) - Math.min(p.r, p.g, p.b); }
`;

when('THERE IS NO GREY ANYWHERE IN THE APP', async () => {
  const { page, ctx } = await openApp();
  try {
    const greys = await page.evaluate('(() => {' + APP_GREY_SCAN + `
      const found = {};
      document.querySelectorAll('*').forEach(el => {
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
          let p = parseC(raw);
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
          const L = lumC(p), C = chromaC(p);
          if (L > 0.88 || L < 0.035) continue;     /* paper, and ink */
          if (C >= ${GREY_CHROMA}) continue;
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
      return Object.values(found).slice(0, 10);
    ` + '})()');

    assert.deepStrictEqual(greys, [],
      'Grey is still being used in the app. The theme is meant to be white and green, and a '
      + 'colour with a green hue but almost no colour in it reads as grey to a person. Chroma '
      + 'is the distance from grey out of 255; under 18 the eye calls it grey.\n    '
      + greys.join('\n    '));
  } finally { await ctx.close(); }
});

/* =====================================================================
   6. AND THE APP GLOWS TOO
   ---------------------------------------------------------------------
   The app is the half a customer sits in front of all day, so if only
   one of the two is going to look lit it should be this one. A grey
   shadow under green glass is what makes a design look generic, so
   the shadows are measured for colour rather than presence alone.
===================================================================== */
when('AND THE APP\'S PANELS GLOW GREEN RATHER THAN SITTING FLAT OR CASTING GREY', async () => {
  const { page, ctx } = await openApp();
  try {
    const verdict = await page.evaluate(`(() => {
      function parseC(c) {
        const m = String(c).match(/[\\d.]+/g);
        if (!m || m.length < 3) return null;
        const [r, g, b] = m.slice(0, 3).map(Number);
        return { r, g, b };
      }
      const panels = [...document.querySelectorAll('.panel, .card, .stat, .stat-card, .fact-card, .meter-card, .box, .conv-card, .crm-card, .log-box, .stat-tile-lg')]
        .filter(el => { const r = el.getBoundingClientRect(); return r.width > 120 && r.height > 50; });
      if (!panels.length) return { none: true };

      const flat = [];
      const greyCast = [];
      for (const el of panels.slice(0, 16)) {
        const label = el.tagName.toLowerCase()
          + (typeof el.className === 'string' && el.className.trim()
              ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.') : '');
        const sh = getComputedStyle(el).boxShadow;
        if (!sh || sh === 'none') { flat.push(label); continue; }
        for (const c of (sh.match(/rgba?\\([^)]+\\)/g) || [])) {
          const p = parseC(c);
          if (!p) continue;
          if (p.r > 230 && p.g > 230 && p.b > 230) continue;      /* the glass highlight */
          const chroma = Math.max(p.r, p.g, p.b) - Math.min(p.r, p.g, p.b);
          const greenest = p.g >= p.r && p.g >= p.b;
          if (chroma < 12 || !greenest) greyCast.push(label + ' casts ' + c);
        }
      }
      return { flat: [...new Set(flat)], greyCast: [...new Set(greyCast)], panels: panels.length };
    })()`);

    if (!verdict.none) {
      const bad = [];
      if (verdict.flat.length) bad.push('no shadow at all on: ' + verdict.flat.join(', '));
      if (verdict.greyCast.length) bad.push(verdict.greyCast.join('; '));
      assert.deepStrictEqual(bad, [],
        'The app\'s panels either sit flat or cast a grey shadow. The theme is meant to be '
        + 'glowy white and green, and the app is the half a customer sits in front of all '
        + 'day.\n    ' + bad.join('\n    '));
    }
  } finally { await ctx.close(); }
});
