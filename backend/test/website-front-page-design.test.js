/* =====================================================================
   website-front-page-design.test.js
   ---------------------------------------------------------------------
   THE OWNER'S SPECIFICATION, in their words: "70% clean pure white,
   20% vibrant emerald green, and 10% soft mint green ... translucent
   frosted-glass navigation ... the top navigation bar with the logo on
   the left, navigation links in the centre, and a rounded emerald-green
   Get Started button on the right ... the large bold black headline on
   the left, emerald-green highlighted text, supporting description,
   green Explore Solutions button, and Watch Video button. On the right,
   the large transparent glass sphere containing a beautiful green tree,
   with the curved transparent glass ribbon surrounding it. Below the
   hero, four equally styled translucent glass feature cards with
   matching green icons, headings, descriptions, and circular arrow
   buttons. Include the customer trust section at the bottom left and
   the scroll indicator at the bottom right ... fully responsive ...
   Most importantly, do not break, remove, redesign, or modify any other
   existing website functionality."

   WHAT A TEST CAN AND CANNOT SAY ABOUT A DESIGN

   It cannot say whether a page is beautiful. It can say whether every
   item on that list is present, whether the page still works, and
   whether anybody can read it — and those are the three things that
   went wrong while building it:

     1. The entrance animation hid every element in CSS and waited for
        a script that did not exist yet. The result was a navigation
        bar above a blank white screen — which is also what a reader
        gets whenever that script is blocked or broken.

     2. Two thirds of the headline were invisible. The old stylesheet
        sets -webkit-text-fill-color on .hero-title to paint it with a
        gradient, and that property WINS over `color` — so setting a
        colour looked right in the stylesheet and left pale mint type
        on a white page.

     3. "Basic is $89 a month", a price the business advertises, was
        #3DFFD0 on white: 1.3:1. Invisible. Found by measuring every
        piece of text on every converted page rather than by looking,
        because pale-on-white is exactly what a screenshot does not
        show you at a glance.

   So the assertions below are mostly measurements.
===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const http = require('http');

const SITE = path.join(__dirname, '..', '..', 'website');
const hasSite = fs.existsSync(path.join(SITE, 'index.html'));

let chromium = null;
try { ({ chromium } = require('playwright')); } catch { /* not installed here */ }

const when = (hasSite && chromium)
  ? test
  : (name) => test(name, { skip: 'the website or a browser is not available in this copy' }, () => {});

const TYPES = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.json': 'application/json', '.woff2': 'font/woff2', '.ico': 'image/x-icon',
  '.xml': 'application/xml', '.txt': 'text/plain',
};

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

async function open(file = 'index.html', viewport = { width: 1440, height: 900 }) {
  const page = await browser.newPage({ viewport });
  const problems = [];
  page.on('pageerror', e => problems.push('script error: ' + e.message));
  /* The site asks its own API for live plan prices and falls back to
     the cards already in the markup when it cannot — which is correct
     behaviour, and this harness serves files only. A 404 from /api is
     the harness, not the page. */
  page.on('response', (r) => {
    if (r.status() >= 400 && !/\/api\//.test(r.url())) {
      problems.push(`${r.status()} for ${r.url()}`);
    }
  });
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    if (/Failed to load resource/i.test(m.text())) return;   // reported above, with its URL
    problems.push('console: ' + m.text());
  });
  await page.goto(`${origin}/${file}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(600);
  return { page, problems };
}

/* =====================================================================
   1. EVERYTHING THE SPECIFICATION LISTS IS ON THE PAGE, AND VISIBLE
===================================================================== */
when('EVERY PART OF THE SPECIFIED LAYOUT IS PRESENT AND VISIBLE', async () => {
  const { page } = await open();
  try {
    const seen = await page.evaluate(() => {
      const vis = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return {
          found: true,
          visible: r.width > 2 && r.height > 2
            && cs.visibility !== 'hidden' && cs.display !== 'none'
            && parseFloat(cs.opacity) > 0.05,
          rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width) },
        };
      };
      return {
        nav: vis('.nav .aur-nav-inner'),
        brand: vis('.aur-brand'),
        links: vis('.nav-links'),
        getStarted: vis('.aur-nav-end .aur-btn-primary'),
        headline: vis('.aur-title'),
        highlight: vis('.aur-title em'),
        lede: vis('.aur-lede'),
        explore: vis('.aur-cta .aur-btn-primary'),
        watch: vis('.aur-cta .aur-btn-ghost'),
        play: vis('.aur-play'),
        orb: vis('.aur-orb'),
        trust: vis('.aur-trust'),
        scroll: vis('.aur-scroll'),
        cards: document.querySelectorAll('.aur-card').length,
        icons: document.querySelectorAll('.aur-card .aur-card-icon').length,
        arrows: document.querySelectorAll('.aur-card .aur-card-go').length,
        headings: document.querySelectorAll('.aur-card h3').length,
        copy: document.querySelectorAll('.aur-card p').length,
      };
    });

    for (const key of ['nav', 'brand', 'links', 'getStarted', 'headline', 'highlight',
      'lede', 'explore', 'watch', 'play', 'orb', 'trust', 'scroll']) {
      assert.ok(seen[key], `"${key}" is not on the page at all`);
      assert.ok(seen[key].visible,
        `"${key}" is on the page but invisible. The first build of this hid every element in `
        + 'CSS and waited for a script that did not exist, which left a navigation bar above a '
        + `blank white screen. Measured: ${JSON.stringify(seen[key])}`);
    }

    assert.strictEqual(seen.cards, 4, `the specification asks for four feature cards, found ${seen.cards}`);
    assert.strictEqual(seen.icons, 4, `${seen.icons} of the four cards have a green icon`);
    assert.strictEqual(seen.arrows, 4, `${seen.arrows} of the four cards have a circular arrow button`);
    assert.strictEqual(seen.headings, 4, `${seen.headings} of the four cards have a heading`);
    assert.strictEqual(seen.copy, 4, `${seen.copy} of the four cards have a description`);

    /* COUNTED IS NOT THE SAME AS SHOWN. Found by mutation: adding
       `hidden` to one card's heading broke nothing, because the
       element was still in the document and still counted. Every part
       of every card is measured on screen. */
    const parts = await page.evaluate(() => {
      const out = [];
      document.querySelectorAll('.aur-card').forEach((card, i) => {
        for (const sel of ['.aur-card-icon', 'h3', 'p', '.aur-card-go']) {
          const el = card.querySelector(sel);
          if (!el) { out.push(`card ${i + 1} has no ${sel}`); continue; }
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          if (r.width < 2 || r.height < 2 || cs.display === 'none'
            || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.05) {
            out.push(`card ${i + 1}: ${sel} is present but not shown`);
          }
        }
      });
      return out;
    });
    assert.deepStrictEqual(parts, [], parts.join('; '));

    /* And the four arrows line up, which is what "equally styled"
       means in practice when the copy is four different lengths. */
    const arrowTops = await page.evaluate(() =>
      [...document.querySelectorAll('.aur-card-go')].map(e => Math.round(e.getBoundingClientRect().top)));
    const spread = Math.max(...arrowTops) - Math.min(...arrowTops);
    assert.ok(spread <= 2,
      `the four circular arrow buttons sit at different heights (${arrowTops.join(', ')}), so `
      + 'the cards are not equally styled — a column with the button pushed to the bottom is '
      + 'what keeps them level when the copy changes');
  } finally {
    await page.close();
  }
});

when('the logo is left, the links are centred and Get Started is right', async () => {
  const { page } = await open();
  try {
    const pos = await page.evaluate(() => {
      const r = s => { const e = document.querySelector(s); const b = e.getBoundingClientRect(); return { l: b.left, r: b.right, c: b.left + b.width / 2 }; };
      return { nav: r('.aur-nav-inner'), brand: r('.aur-brand'), links: r('.nav-links'), cta: r('.aur-nav-end') };
    });
    assert.ok(pos.brand.l < pos.links.l, 'the logo is not to the left of the links');
    assert.ok(pos.cta.l > pos.links.r - 1, 'the Get Started button is not to the right of the links');

    /* Centred on the BAR, not on whatever space is left over after the
       logo — which is what a plain flex row gives, and what makes a
       navigation look slightly wrong without anyone being able to say
       why. Within 7% of the bar's own centre. */
    const barCentre = (pos.nav.l + pos.nav.r) / 2;
    const off = Math.abs(pos.links.c - barCentre) / (pos.nav.r - pos.nav.l);
    assert.ok(off < 0.07,
      `the navigation links sit ${(off * 100).toFixed(1)}% away from the centre of the bar`);
  } finally { await page.close(); }
});

when('THE TRUST ROW IS AT THE BOTTOM LEFT AND THE SCROLL INDICATOR AT THE BOTTOM RIGHT', async () => {
  const { page } = await open();
  try {
    const p = await page.evaluate(() => {
      const t = document.querySelector('.aur-trust').getBoundingClientRect();
      const s = document.querySelector('.aur-scroll').getBoundingClientRect();
      const h = document.querySelector('.aur-hero').getBoundingClientRect();
      return { t: { l: t.left, b: t.bottom }, s: { l: s.left, b: s.bottom }, h: { l: h.left, r: h.right, b: h.bottom, t: h.top } };
    });
    assert.ok(p.t.l < (p.h.l + p.h.r) / 2, 'the trust row is not on the left');
    assert.ok(p.s.l > (p.h.l + p.h.r) / 2, 'the scroll indicator is not on the right');
    assert.ok(p.t.b > p.h.t + (p.h.b - p.h.t) * 0.6, 'the trust row is not at the bottom of the hero');
    assert.ok(Math.abs(p.t.b - p.s.b) < 40,
      'the trust row and the scroll indicator are not on the same line, so they will collide '
      + 'at some width');
  } finally { await page.close(); }
});

when('THE HERO IS A ROBOT, AND IT IS BUILT RATHER THAN SKETCHED', async () => {
  /* The specification changed: "on the very first homepage ... replace
     it with robot image modern clear attractive". The glass sphere and
     its tree are gone, and this check went with them — a test kept
     against a specification nobody holds any more is worse than no
     test, because it fails for being right.

     What is asserted here is what "modern, clear, attractive" actually
     means in a drawing, each one a thing whose absence you would see:
     volume, a lit side, eyes that are alive, and something that says
     what the product does. */
  const svg = fs.readFileSync(path.join(SITE, 'index.html'), 'utf8');
  const at = svg.indexOf('class="aur-orb aur-robot"');
  assert.ok(at > -1, 'there is no robot in the hero at all');
  const robot = svg.slice(at, svg.indexOf('</svg>', at));

  /* It is a robot, and it is described to somebody who cannot see it. */
  assert.match(svg.slice(at, at + 400), /aria-label="[^"]*robot[^"]*"/i,
    'the hero image does not tell a screen reader what it is');

  /* VOLUME. A flat fill is a cartoon; gradients across the shell are
     what make it read as a solid object under a light. */
  for (const need of ['aurShell', 'aurShellSide', 'aurVisor', 'aurEye']) {
    assert.ok(robot.includes(`url(#${need})`),
      `the robot never paints with ${need}, so it is flatter than it was drawn to be`);
  }

  /* LIT FROM ONE SIDE, like everything else on this page. */
  assert.match(robot, /stroke="url\(#aurRimLight\)"/,
    'the robot has no rim light, so it does not belong to the same scene as the cards');
  assert.match(robot, /fill="url\(#aurSpecular\)"/,
    'nothing on the robot catches the light, so the shell reads as paper');

  /* IT IS ALIVE. Catchlights in the eyes and a core that is switched
     on are the difference between a robot and a diagram of one. */
  assert.ok((robot.match(/fill="url\(#aurEye\)"/g) || []).length >= 2,
    'the robot does not have two eyes');
  assert.ok((robot.match(/<animate /g) || []).length >= 4,
    'nothing on the robot moves — no blink, no pulse — so it is a diagram of a robot');

  /* IT SAYS WHAT THE PRODUCT DOES. This employee answers the phone and
     answers messages; the headset and the two bubbles carry that
     without a word of explanation. */
  assert.ok(/aurEmerald/.test(robot) && /M152 164C152 110/.test(robot),
    'the robot is not wearing its headset, which is the one shape that says it answers calls');

  /* IT STANDS SOMEWHERE. */
  assert.match(robot, /fill="url\(#aurDrop\)"/,
    'the robot casts no shadow, so it floats nowhere');

  /* AND THE OLD SCENE IS REALLY GONE, not merely hidden behind the
     new one — a leftover sphere is weight in every page load. */
  for (const stale of ['aurGlassBody', 'aurRibbon', 'aurTrunk', 'aurInside']) {
    assert.ok(!svg.includes(stale),
      `${stale} is still in the page: the glass sphere was left behind the robot rather than removed`);
  }
});

/* =====================================================================
   2. THE PALETTE IS WHAT WAS ASKED FOR, AND NOTHING ELSE
===================================================================== */
when('THE PAGE IS WHITE, THE ACCENT IS EMERALD, AND NO OTHER HUE IS INTRODUCED', async () => {
  const { page } = await open();
  try {
    const colours = await page.evaluate(() => {
      const seen = {};
      const add = (c) => { if (c && !/rgba\(0, 0, 0, 0\)|transparent/.test(c)) seen[c] = (seen[c] || 0) + 1; };
      document.querySelectorAll('*').forEach(el => {
        const cs = getComputedStyle(el);
        add(cs.backgroundColor);
        add(cs.color);
        /* GRADIENTS TOO. Found by mutation: changing the brightest
           emerald to a blue broke nothing, because every use of it is
           inside a linear-gradient and getComputedStyle reports those
           under backgroundImage, which this never read. Most of the
           green on this page is in a gradient. */
        const img = cs.backgroundImage;
        if (img && img !== 'none') (img.match(/rgba?\([^)]+\)/g) || []).forEach(add);
        const sh = cs.boxShadow;
        if (sh && sh !== 'none') (sh.match(/rgba?\([^)]+\)/g) || []).forEach(add);
      });
      return { body: getComputedStyle(document.body).backgroundColor, seen };
    });

    assert.match(colours.body, /rgb\(255, 255, 255\)|rgba\(255, 255, 255/,
      `the page background is ${colours.body}, and the specification asks for pure white`);

    /* Hue, measured. Anything strongly saturated that is not in the
       green band (90-170 degrees) is another dominant colour, which
       the specification rules out by name. */
    const offPalette = [];
    for (const [c, n] of Object.entries(colours.seen)) {
      const m = c.match(/[\d.]+/g);
      if (!m) continue;
      const [r, g, b] = m.slice(0, 3).map(Number);
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      if (max - min < 42) continue;              // grey, white, near-black
      let h = 0;
      if (max === r) h = ((g - b) / (max - min)) % 6;
      else if (max === g) h = (b - r) / (max - min) + 2;
      else h = (r - g) / (max - min) + 4;
      h = (h * 60 + 360) % 360;
      if (h < 90 || h > 175) offPalette.push(`${c} (hue ${Math.round(h)}, used ${n}x)`);
    }
    assert.deepStrictEqual(offPalette, [],
      `colours outside the green family are in use: ${offPalette.join(', ')}. The specification `
      + 'is explicit: "Do not introduce other dominant colours."');
  } finally { await page.close(); }
});

when('EVERY SURFACE ON EVERY PAGE IS LIGHT, NOT ONLY THE BODY', async () => {
  /* Found by mutation, twice. First: this only looked at
     document.body, which is painted directly — so putting the old
     near-black back into --bg-primary broke nothing. Then: it looked
     at the front page only, and that token feeds several hundred
     rules across a dozen pages, any one of which turning dark is a
     black panel on a white page nobody is looking at. */
  const surfacePages = ['index.html', 'pricing.html', 'login.html', 'faq.html', 'guide.html', 'privacy.html'];
  const darkFound = [];
  for (const file of surfacePages) {
    if (!fs.existsSync(path.join(SITE, file))) continue;
    const { page } = await open(file);
    try {
    const dark = await page.evaluate(() => {
      function lum(c) {
        const m = c.match(/[\d.]+/g);
        if (!m) return 1;
        const a = m.length > 3 ? Number(m[3]) : 1;
        if (a < 0.5) return 1;                      // see-through, not a surface
        const v = m.slice(0, 3).map(x => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); });
        return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
      }
      const out = [];
      document.querySelectorAll('body *').forEach((el) => {
        const cs = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        if (r.width < 24 || r.height < 16) return;  // a dot or a dash is not a surface
        /* The notch on the phone mock-up is a picture of a phone, and
           a phone's notch is black. The exception is named rather
           than the threshold being loosened, because loosening it
           would let a real dark panel through. */
        if (el.classList.contains('phone-notch')) return;
        const bg = cs.backgroundColor;
        if (!bg || /rgba\(0, 0, 0, 0\)|transparent/.test(bg)) return;
        if (lum(bg) < 0.22) {
          out.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]} ${bg}`);
        }
      });
      return [...new Set(out)].slice(0, 8);
    });
    if (dark.length) darkFound.push(`${file}: ${dark.join(', ')}`);
    } finally { await page.close(); }
  }
  assert.deepStrictEqual(darkFound, [],
    'these are dark surfaces on pages the specification says are 70% pure white:\n    '
    + darkFound.join('\n    '));
});

when('AND THE ENTRANCE ANIMATION ACTUALLY RUNS', async () => {
  /* The page is designed to be complete without its script, which is
     right — and it means a missing script breaks nothing a test was
     looking at. So the animation is checked on its own: an element
     below the fold must START hidden and BECOME visible when it is
     scrolled to. */
  const { page } = await open();
  try {
    const before = await page.evaluate(() => {
      const el = [...document.querySelectorAll('.aur-reveal')].pop();
      el.scrollIntoView ? null : null;
      return { opacity: parseFloat(getComputedStyle(el).opacity), inClass: el.classList.contains('is-in') };
    });
    assert.ok(!before.inClass,
      'the last revealed element was already marked as arrived before it was scrolled to, so '
      + 'nothing is being animated');
    assert.ok(before.opacity < 0.2,
      `an element far below the fold is at ${before.opacity} opacity before being reached, so `
      + 'the entrance animation is not running at all — most likely js/aurora.js is not loaded');

    /* Scrolled INSTANTLY. The page sets scroll-behavior: smooth, as
       the specification asks, so scrollIntoView animates — and a test
       that waits a fixed moment for an animated scroll measures the
       scroll, not the thing it came to see. */
    await page.evaluate(() => {
      const el = [...document.querySelectorAll('.aur-reveal')].pop();
      const y = el.getBoundingClientRect().top + window.scrollY - (window.innerHeight / 2);
      window.scrollTo({ top: y, behavior: 'instant' });
    });
    await page.waitForTimeout(1200);
    const after = await page.evaluate(() => {
      const el = [...document.querySelectorAll('.aur-reveal')].pop();
      return parseFloat(getComputedStyle(el).opacity);
    });
    assert.ok(after > 0.9,
      `the element was scrolled to and is still at ${after} opacity, so it was hidden and never `
      + 'revealed — which is a blank space where content should be');
  } finally { await page.close(); }
});

when('the navigation is really frosted glass, not a flat bar', async () => {
  const { page } = await open();
  try {
    const nav = await page.evaluate(() => {
      const cs = getComputedStyle(document.querySelector('.aur-nav-inner'));
      return {
        blur: cs.backdropFilter || cs.webkitBackdropFilter,
        bg: cs.backgroundColor,
        radius: cs.borderTopLeftRadius,
        shadow: cs.boxShadow,
      };
    });
    assert.match(nav.blur, /blur/,
      `the navigation has no backdrop blur (${nav.blur}), so it is a translucent bar rather `
      + 'than frosted glass');
    assert.match(nav.blur, /saturate/,
      'the blur has no saturation lift, so the green behind the bar reads as grey — which is '
      + 'what makes a "glass" surface look like plastic');
    assert.match(nav.bg, /rgba/, 'the navigation is fully opaque, so nothing shows through it');
    assert.ok(parseFloat(nav.radius) > 20, 'the navigation bar is not a rounded pill');
  } finally { await page.close(); }
});

when('and the four cards are translucent glass with a soft GREEN shadow', async () => {
  const { page } = await open();
  try {
    const card = await page.evaluate(() => {
      const cs = getComputedStyle(document.querySelector('.aur-card'));
      return { blur: cs.backdropFilter || cs.webkitBackdropFilter, shadow: cs.boxShadow, radius: cs.borderTopLeftRadius };
    });
    assert.match(card.blur, /blur/, 'the feature cards are not translucent glass');
    assert.ok(parseFloat(card.radius) >= 20, 'the cards are not softly rounded');

    /* A neutral grey drop shadow under a green-tinted glass card is
       the single thing that makes this kind of design look generic. */
    const greens = card.shadow.match(/rgba?\(([\d.]+), ([\d.]+), ([\d.]+)/g) || [];
    assert.ok(greens.length, `the cards have no shadow at all: ${card.shadow}`);
    const anyGreen = greens.some(g => {
      const [r, gg, b] = g.match(/[\d.]+/g).map(Number);
      return gg > r && gg >= b;
    });
    assert.ok(anyGreen,
      `the card shadow is neutral grey (${card.shadow}). The specification asks for soft green `
      + 'shadows, and a grey one under green glass is what makes this look like a template.');
  } finally { await page.close(); }
});

/* =====================================================================
   3. EVERY WORD CAN BE READ
===================================================================== */
when('NO TEXT ANYWHERE ON THE SITE IS UNREADABLE AGAINST WHAT IS BEHIND IT', async () => {
  const pages = ['index.html', 'pricing.html', 'about.html', 'faq.html', 'support.html',
    'guide.html', 'privacy.html', 'security.html', 'terms.html', 'login.html', 'signup.html'];
  const failures = [];

  for (const file of pages) {
    if (!fs.existsSync(path.join(SITE, file))) continue;
    const { page } = await open(file, { width: 1280, height: 900 });
    try {
      const bad = await page.evaluate(() => {
        function lum(c) {
          const m = c.match(/[\d.]+/g);
          if (!m) return 1;
          const v = m.slice(0, 3).map(x => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); });
          return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
        }
      function flatten(c) {
        /* LAY IT OVER THE WHITE BEFORE JUDGING IT.

           A background of rgba(0, 184, 107, 0.12) is a faint wash on
           a white page — almost white, and perfectly readable. Judged
           by its raw numbers it is a solid emerald, and the ink on it
           was reported as unreadable when it is not. A check that
           invents faults gets ignored, which costs exactly as much as
           one that misses them. */
        /* NOT doubled here. The scan in this file is a real arrow
           function handed to the browser, not a string built up with
           template literals — so the escape rules are the ordinary
           ones. The same helper in the other two files DOES need the
           doubling, and getting that backwards made it silently
           return every colour unchanged. */
        const m = String(c).match(/[\d.]+/g);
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
            const b = cs.backgroundColor;
            if (b && !/rgba\(0, 0, 0, 0\)|transparent/.test(b)) return b;
            e = e.parentElement;
          }
          return 'rgb(255,255,255)';
        }
        const out = [];
        document.querySelectorAll('p,span,b,strong,li,h1,h2,h3,h4,a,div,label,button,code').forEach(el => {
          if (!el.firstChild || el.firstChild.nodeType !== 3) return;
          const t = el.textContent.trim();
          if (!t || t.length < 3) return;
          const cs = getComputedStyle(el);
          if (cs.webkitTextFillColor === 'rgba(0, 0, 0, 0)') return;   // gradient text
          const r = el.getBoundingClientRect();
          if (r.width < 4 || r.height < 4) return;
          const bg = bgOf(el);
          if (bg === 'IMG') return;                                     // measured by eye
          const L1 = lum(flatten(cs.webkitTextFillColor || cs.color)), L2 = lum(flatten(bg));
          const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
          if (ratio < 3) out.push(`${ratio.toFixed(2)}:1  "${t.slice(0, 40)}"  ${cs.color} on ${bg}  [${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/).join('.') : ''}]`);
        });
        return [...new Set(out)].slice(0, 6);
      });
      if (bad.length) failures.push(`${file}\n    ${bad.join('\n    ')}`);
    } finally { await page.close(); }
  }

  assert.deepStrictEqual(failures, [],
    'Text on these pages cannot be read against what is behind it. This is the fault that '
    + 'shipped twice while building this design: a price the business advertises, "Basic is $89 '
    + 'a month", was bright mint on white at 1.3:1 — invisible, and invisible is exactly what a '
    + `screenshot does not show you.\n\n${failures.join('\n\n')}`);
});

/* =====================================================================
   4. IT WORKS ON A PHONE
===================================================================== */
when('THE PAGE FITS EVERY SCREEN, WITH NOTHING HANGING OFF THE SIDE', async () => {
  for (const [name, width, height] of [['phone', 360, 740], ['phone-large', 390, 844],
    ['tablet', 834, 1112], ['laptop', 1280, 800], ['desktop', 1680, 1050]]) {
    const { page, problems } = await open('index.html', { width, height });
    try {
      const m = await page.evaluate(() => ({
        scrollW: document.documentElement.scrollWidth,
        clientW: document.documentElement.clientWidth,
        heroVisible: (() => {
          const el = document.querySelector('.aur-title');
          const r = el.getBoundingClientRect();
          return r.width > 2 && r.height > 2 && parseFloat(getComputedStyle(el).opacity) > 0.05;
        })(),
      }));
      assert.ok(m.scrollW <= m.clientW + 1,
        `at ${name} (${width}px) the page is ${m.scrollW}px wide in a ${m.clientW}px window, so `
        + 'it scrolls sideways');

      /* A page can fit and still have something poking off the LEFT
         edge, because a negative offset does not add to scrollWidth.
         Found by mutation: the "most popular" tag above a plan card
         hung six pixels off the left of a 360px screen and this test
         said the page fitted. */
      const off = await page.evaluate(() => {
        const w = document.documentElement.clientWidth;
        const bad = [];
        document.querySelectorAll('body *').forEach((el) => {
          const cs = getComputedStyle(el);
          if (cs.position === 'fixed' || cs.display === 'none' || cs.visibility === 'hidden') return;
          if (parseFloat(cs.opacity) < 0.05) return;
          const r = el.getBoundingClientRect();
          if (r.width < 1 || r.height < 1) return;
          if (r.left < -2 || r.right > w + 2) {
            bad.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]} [${Math.round(r.left)}..${Math.round(r.right)}]`);
          }
        });
        return [...new Set(bad)].slice(0, 6);
      });
      assert.deepStrictEqual(off, [],
        `at ${name} (${width}px) these hang off the edge of the screen: ${off.join(', ')}`);
      assert.ok(m.heroVisible, `at ${name} the headline is not visible`);
      assert.deepStrictEqual(problems, [], `at ${name}: ${problems.join(' | ')}`);
    } finally { await page.close(); }
  }
});

when('and the navigation collapses to the existing hamburger', async () => {
  const { page } = await open('index.html', { width: 390, height: 844 });
  try {
    const before = await page.evaluate(() =>
      getComputedStyle(document.getElementById('nav-links')).display);
    assert.strictEqual(before, 'none', 'the full navigation is still shown on a phone');

    await page.click('#nav-hamburger');
    await page.waitForTimeout(260);
    const after = await page.evaluate(() => ({
      display: getComputedStyle(document.getElementById('nav-links')).display,
      blur: getComputedStyle(document.getElementById('nav-links')).backdropFilter,
    }));
    assert.notStrictEqual(after.display, 'none',
      'the hamburger no longer opens the menu, so a phone visitor cannot navigate at all');
    assert.match(after.blur, /blur/, 'the open menu is not frosted glass like the rest');
  } finally { await page.close(); }
});

/* =====================================================================
   5. AND THE SITE STILL WORKS — "do not break ... any other existing
      website functionality"
===================================================================== */
when('NOTHING THE SITE ALREADY DID WAS BROKEN BY THE REDESIGN', async () => {
  const { page, problems } = await open();
  try {
    assert.deepStrictEqual(problems, [],
      `the page reports errors: ${problems.join(' | ')}`);

    const kept = await page.evaluate(() => ({
      /* The hooks the shared scripts write into. */
      navAuth: !!document.getElementById('nav-auth'),
      navAuthFilled: (document.getElementById('nav-auth') || {}).childElementCount > 0,
      plans: !!document.getElementById('home-plans'),
      demoApp: !!document.getElementById('demo-app'),
      demoChat: !!document.getElementById('demo-chat'),
      hamburger: !!document.getElementById('nav-hamburger'),
      /* Every section the navigation points at. */
      sections: ['problem', 'how', 'privacy'].filter(id => !!document.getElementById(id)),
      /* And the links themselves. */
      links: [...document.querySelectorAll('.nav-links a')].map(a => a.getAttribute('href')),
    }));

    for (const [name, ok] of Object.entries(kept)) {
      if (typeof ok === 'boolean') {
        assert.ok(ok, `"${name}" is gone from the page, and a shared script writes into it`);
      }
    }
    assert.deepStrictEqual(kept.sections, ['problem', 'how', 'privacy'],
      `a section the navigation links to was removed: found ${kept.sections.join(', ')}`);
    for (const href of ['#problem', '#how', '#privacy', 'pricing.html', 'faq.html', 'support.html']) {
      assert.ok(kept.links.includes(href), `the navigation no longer links to ${href}`);
    }
  } finally { await page.close(); }
});

when('the live demo still runs, because it is the one thing on the page that DOES something', async () => {
  const { page } = await open();
  try {
    await page.waitForFunction(
      () => document.querySelectorAll('#demo-chat .msg').length > 0,
      { timeout: 9000 },
    );
    const n = await page.evaluate(() => document.querySelectorAll('#demo-chat .msg').length);
    assert.ok(n > 0, 'the conversation demo never wrote a message');
  } finally { await page.close(); }
});

when('AND A READER WITH NO JAVASCRIPT STILL SEES THE WHOLE PAGE', async () => {
  /* The failure this design actually shipped once: everything hidden
     in CSS, waiting for a script. A navigation bar above a blank white
     screen is what a reader gets when that script is blocked, slow,
     or broken by a later change — so the hiding must depend on the
     script having run, not the other way round. */
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, javaScriptEnabled: false });
  try {
    await page.goto(`${origin}/index.html`, { waitUntil: 'load' });
    await page.waitForTimeout(400);
    const vis = await page.evaluate(() => {
      const check = (s) => {
        const el = document.querySelector(s);
        if (!el) return 'missing';
        const cs = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return (parseFloat(cs.opacity) > 0.05 && r.height > 2) ? 'visible' : 'HIDDEN';
      };
      return {
        headline: check('.aur-title'),
        orb: check('.aur-orb'),
        card: check('.aur-card'),
        trust: check('.aur-trust'),
      };
    });
    for (const [what, state] of Object.entries(vis)) {
      assert.strictEqual(state, 'visible',
        `with scripting off, "${what}" is ${state}. An animation that is missing is invisible; `
        + 'content that is missing is a broken site, and this page shipped that way once.');
    }
  } finally { await page.close(); }
});

when('and a reader who asked for less motion gets a still page, not an empty one', async () => {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
  });
  try {
    await page.goto(`${origin}/index.html`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(500);
    const state = await page.evaluate(() => {
      const el = document.querySelector('.aur-card');
      const orb = document.querySelector('.aur-orb');
      return {
        cardOpacity: parseFloat(getComputedStyle(el).opacity),
        orbAnimation: getComputedStyle(orb).animationName,
      };
    });
    assert.ok(state.cardOpacity > 0.9,
      `the feature cards are at ${state.cardOpacity} opacity for a reader who asked for reduced `
      + 'motion, which means they were hidden and never revealed');
    assert.strictEqual(state.orbAnimation, 'none',
      'the sphere still floats for a reader who asked for less motion');
  } finally { await page.close(); }
});
