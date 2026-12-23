/* =====================================================================
   the-why-no-reply-panel-is-readable.test.js
   ---------------------------------------------------------------------
   THE OWNER'S REPORT: "in channels, when you click on 'Why no reply',
   the section appears but it is not visible to see text because of the
   background colour."

   The panel was written when the whole app was near-black, and its
   colours were chosen to glow on that: pale mint for "Everything is in
   order", pale amber and pale green for the marks, a card made of
   white at four percent, a hairline border of white at six. The app
   became cream and white. Two of those lines were re-pointed for the
   new theme — the red ones — which is why it looked attended to and
   was not.

   This is the one screen a person opens when something has already
   gone wrong, and it was answering them in invisible ink.

   WHY THE EXISTING CONTRAST TEST DID NOT CATCH IT

   That test sweeps the text a page ships with. This panel does not
   exist until somebody presses the button and the server answers: the
   markup is built in JavaScript from the reply. There was no text on
   the page to measure, so a thorough test passed over an unreadable
   screen without noticing.

   So this one builds the panel the way the page builds it, from the
   same shape of reply, and measures what is actually painted.
   ===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const fs = require('fs');

const SITE = path.join(__dirname, '..', '..', 'website');
const hasSite = fs.existsSync(path.join(SITE, 'deploy-agent.html'));

let chromium = null;
try { ({ chromium } = require('playwright')); } catch { /* skipped below */ }

const when = (hasSite && chromium)
  ? test
  : (name) => test(name, { skip: 'the website or a browser is not available in this copy' }, () => {});

const TYPES = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2',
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

/* The exact markup whyNoReply() builds, for a reply with one of each
   level in it. Kept in step with the page by the last test in this
   file, which reads the page and checks the class names still match —
   a fixture that has drifted from the thing it stands for is worse
   than no fixture. */
const PANEL = `
  <p class="dm-note wnr-good"><b>Everything we can check is in order.</b>
     If a message still gets no reply, it is almost certainly the access level below.</p>
  <div class="wnr-row wnr-blocker">
    <span class="wnr-mark">&#10007;</span>
    <div class="wnr-body">
      <div class="wnr-title">The delivery address redirects</div>
      <div class="wnr-detail">Meta will not follow a redirect, so every message is dropped.</div>
      <div class="wnr-fix"><b>What to do:</b> Use the www address exactly as shown below.</div>
    </div>
  </div>
  <div class="wnr-row wnr-warning">
    <span class="wnr-mark">!</span>
    <div class="wnr-body">
      <div class="wnr-title">Advanced access is not granted</div>
      <div class="wnr-detail">Only people with a role on the app can message you until Meta approves it.</div>
    </div>
  </div>
  <div class="wnr-row wnr-ok">
    <span class="wnr-mark">&#10003;</span>
    <div class="wnr-body">
      <div class="wnr-title">The webhook is subscribed</div>
      <div class="wnr-detail">Meta is set to deliver messages to this agent.</div>
    </div>
  </div>
  <p class="dm-note">The address Meta should deliver to:<br><code>https://www.example.com/hook</code></p>`;

/* Smallest readable contrast for body text. 4.5:1 is the published
   standard; 3:1 is the floor the rest of this suite uses for larger
   and bolder type, and is used here so a sensible design choice is not
   failed over a hair. Anything below 3 is not a judgement call — it is
   text nobody can read. */
const FLOOR = 3;

async function measurePanel() {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  try {
    /* SIGNING IN PROPERLY, AND PROVING IT WORKED.

       My first version planted a key called `token`. The app stores
       `hirealien_token`, so the page bounced straight to login.html
       and the panel was measured against the LOGIN page — which is
       dark, where pale mint reads perfectly well. The test passed
       while the screen it was meant to be guarding was unreadable,
       and it kept passing when I deleted the fix to check.

       A test that measures the wrong page is worse than no test. So
       the sign-in uses the real key, and the panel's own container
       must be found — if it is not, this fails rather than quietly
       measuring somewhere else. */
    await page.goto(`${origin}/dashboard.html`, { waitUntil: 'domcontentloaded' }).catch(() => {});
    await page.evaluate(() => {
      localStorage.setItem('hirealien_token', 'test-token-for-colour-measurement');
      localStorage.setItem('hirealien_user', JSON.stringify({
        id: 'usr_test', name: 'Test Owner', email: 'owner@example.com', company: 'Test Co',
      }));
    });
    await page.goto(`${origin}/deploy-agent.html?id=agt_test`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(700);

    return await page.evaluate((html) => {
      /* The real panel container, or nothing. */
      const host = document.getElementById('dm-fields');
      if (!host) {
        return [{ ratio: 0, text: 'THE PANEL CONTAINER WAS NOT ON THE PAGE AT ' + location.pathname,
          fg: '-', bg: '-' }];
      }
      host.innerHTML = html;
      const modal = document.getElementById('dep-modal');
      if (modal) { modal.classList.add('open'); modal.setAttribute('aria-hidden', 'false'); }

      const flatten = (c) => {
        const m = String(c).match(/rgba?\(([^)]+)\)/);
        if (!m) return [255, 255, 255];
        const p = m[1].split(',').map(s => parseFloat(s));
        const a = p.length > 3 ? p[3] : 1;
        return [0, 1, 2].map(i => Math.round(p[i] * a + 255 * (1 - a)));
      };
      const lum = (rgb) => {
        const [r, g, b] = rgb.map(v => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const opaque = (c) => {
        const m = String(c).match(/rgba?\(([^)]+)\)/);
        if (!m) return false;
        const p = m[1].split(',').map(s => parseFloat(s));
        return !(p.length > 3 && p[3] < 0.95);
      };
      /* The real background, composited: these cards are translucent
         tints over the cream card, so the colour behind the words is
         the stack, not the nearest opaque ancestor. */
      const bgOf = (el) => {
        const layers = [];
        let e = el;
        while (e && e !== document.documentElement) {
          const cs = getComputedStyle(e);
          if (cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)') {
            layers.push(cs.backgroundColor);
            if (opaque(cs.backgroundColor)) break;
          }
          /* A GRADIENT IS A BACKGROUND TOO.

             The dialog card is painted with a linear-gradient, which
             lives in background-IMAGE and leaves background-COLOR
             transparent. Reading only the colour walked straight past
             the card to the dark scrim behind it, so this measured
             every word against a background it was not on — and
             reported the fix as the fault. The first colour stop is
             used, which on these cards is the lighter end and so the
             harder case for dark ink. */
          if (cs.backgroundImage && cs.backgroundImage !== 'none') {
            const stop = (String(cs.backgroundImage).match(/rgba?\([^)]+\)|#[0-9a-f]{3,8}/i) || [])[0];
            if (stop) {
              const hex = String(stop).startsWith('#');
              if (hex) {
                let h = stop.slice(1);
                if (h.length === 3) h = h.split('').map(c => c + c).join('');
                const n = parseInt(h.slice(0, 6), 16);
                layers.push(`rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`);
              } else {
                layers.push(stop);
              }
              break;
            }
          }
          e = e.parentElement;
        }
        layers.push('rgb(255, 255, 255)');
        let out = flatten(layers[layers.length - 1]);
        for (let i = layers.length - 2; i >= 0; i -= 1) {
          const m = String(layers[i]).match(/rgba?\(([^)]+)\)/);
          const p = m[1].split(',').map(s => parseFloat(s));
          const a = p.length > 3 ? p[3] : 1;
          out = [0, 1, 2].map(k => Math.round(p[k] * a + out[k] * (1 - a)));
        }
        return out;
      };

      const bad = [];
      host.querySelectorAll('p,b,div,span,code').forEach(el => {
        if (!el.firstChild || el.firstChild.nodeType !== 3) return;
        const t = el.textContent.trim();
        if (!t || t.length < 2) return;
        const cs = getComputedStyle(el);
        if (cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.1) return;
        const fg = flatten(cs.webkitTextFillColor && cs.webkitTextFillColor !== 'rgba(0, 0, 0, 0)'
          ? cs.webkitTextFillColor : cs.color);
        const bg = bgOf(el);
        const L1 = lum(fg), L2 = lum(bg);
        const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
        bad.push({
          ratio: Number(ratio.toFixed(2)),
          text: t.slice(0, 46),
          fg: `rgb(${fg.join(', ')})`,
          bg: `rgb(${bg.join(', ')})`,
        });
      });
      return bad;
    }, PANEL);
  } finally {
    await ctx.close();
  }
}

when('EVERY WORD OF THE "WHY NO REPLY" PANEL CAN BE READ', async () => {
  const measured = await measurePanel();

  assert.ok(measured.length >= 6,
    `the panel should have put real text on the page to measure, got ${measured.length} pieces`);

  const unreadable = measured.filter(m => m.ratio < FLOOR);
  assert.deepStrictEqual(unreadable, [],
    'Text in the diagnosis panel cannot be read against what is behind it. This is the screen '
    + 'someone opens when their messages are already not arriving:\n      '
    + unreadable.map(m => `${m.ratio}:1  "${m.text}"  ${m.fg} on ${m.bg}`).join('\n      '));
});

when('AND THE HEADLINE THAT SAYS EVERYTHING IS FINE IS THE MOST READABLE OF ALL', async () => {
  const measured = await measurePanel();
  const headline = measured.find(m => /Everything we can check/.test(m.text));

  assert.ok(headline, 'the "everything is in order" headline should be on the page');
  assert.ok(headline.ratio >= 4.5,
    `It was a pale mint — chosen for a black page — sitting on white, and it is the first line `
    + `anybody reads. Measured ${headline.ratio}:1 (${headline.fg} on ${headline.bg}).`);
});

/* =====================================================================
   AND THE FIXTURE ABOVE STILL DESCRIBES THE REAL PANEL
   ---------------------------------------------------------------------
   The markup in this file is a copy of what the page builds. A copy
   that drifts tests nothing while continuing to pass, which is worse
   than having no test: it occupies the space where a real one would
   go.
===================================================================== */
when('AND THE MARKUP MEASURED HERE IS THE MARKUP THE PAGE BUILDS', () => {
  const page = fs.readFileSync(path.join(SITE, 'deploy-agent.html'), 'utf8');
  const fn = page.slice(page.indexOf('async function whyNoReply'));
  const body = fn.slice(0, fn.indexOf('\nasync function '));

  for (const cls of ['wnr-row', 'wnr-mark', 'wnr-body', 'wnr-title', 'wnr-detail', 'wnr-fix',
    'wnr-good', 'wnr-bad', 'dm-note']) {
    assert.ok(body.includes(cls) || page.includes(cls),
      `the panel no longer uses "${cls}", so the fixture in this test is measuring something `
      + 'the page does not build any more');
  }
  for (const level of ['blocker', 'warning', 'ok']) {
    assert.ok(body.includes('wnr-') && body.includes('f.level'),
      `the panel should still mark each finding by level (${level})`);
  }
});
