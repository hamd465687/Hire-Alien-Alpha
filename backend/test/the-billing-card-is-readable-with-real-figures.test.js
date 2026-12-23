/* =====================================================================
   the-billing-card-is-readable-with-real-figures.test.js
   ---------------------------------------------------------------------
   THE BLIND SPOT IN EVERY COLOUR CHECK SO FAR

   The sweeps that measure these pages serve the files and nothing
   else: there is no API behind them, so every panel that is drawn FROM
   DATA — the plan card, the per-employee rows, the meters — never
   renders at all. Those sweeps have been measuring the empty state and
   reporting that the page is fine.

   It was fine. The figures inside it were not. "3,500 min left" was
   being written in #D8FFF0 — a near-white mint from the old dark
   theme — on a cream card. It is in the screenshot and it is
   effectively invisible, and no test could see it because no test ever
   had any figures to draw.

   So this file answers the plan card the way a customer meets it: with
   real numbers in it. The server's own answer is put in front of the
   page, the page draws itself, and then every piece of writing in the
   card is measured against what is actually behind it.

   4.5:1 is the WCAG AA threshold for ordinary text. It is not a
   preference; it is the point below which people with ordinary
   eyesight start to lose words.
   ===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const fs = require('fs');

const SITE = path.join(__dirname, '..', '..', 'website');
const hasSite = fs.existsSync(path.join(SITE, 'billing.html'));

let chromium = null;
try { ({ chromium } = require('playwright')); } catch { /* skipped below */ }

const when = (hasSite && chromium)
  ? test
  : (name) => test(name, { skip: 'the website or a browser is not available in this copy' }, () => {});

const TYPES = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.json': 'application/json', '.woff2': 'font/woff2', '.ico': 'image/x-icon',
};

/* What the server really answers, for a business with two AI employees
   on two different plans — the shape routes/plans.js returns. */
const MINE = {
  active: true,
  plan: {
    id: 'standard', name: 'Standard', priceMonthly: '$250/month', price: '$250',
    minutes: 3500, textReplies: 6000, phone: true, aiIncluded: true,
  },
  since: '2026-01-01T00:00:00.000Z',
  renewedAt: '2026-01-01T00:00:00.000Z',
  renewsBy: '2026-02-01T00:00:00.000Z',
  trialing: false,
  trialDaysLeft: null,
  minutes: { used: 420, included: 3500, left: 3080, percentUsed: 12 },
  texts: { used: 310, included: 6000, left: 5690, percentUsed: 5 },
  /* THE SHAPE /plans/mine ACTUALLY SENDS, which changed when the plan
     became the business's. Each employee reports its SHARE of the one
     allowance; it no longer carries a plan or meters of its own. A
     fixture left in the old shape would have this test measuring a
     reply the server does not send — passing, and proving nothing. */
  agents: [
    {
      id: 'agt_one', name: 'Phone taker', role: 'orders',
      minutesUsed: 420, textReplies: 120, conversations: 86,
      plan: { id: 'standard', name: 'Standard', priceMonthly: '$250/month', phone: true },
      shared: true, inherited: false, trialing: false,
      share: {
        minutesUsed: 420, textsUsed: 120, conversations: 86,
        percentOfPlanMinutes: 12, percentOfUsedMinutes: 100, percentOfUsedTexts: 100,
      },
      aiStatus: 'working',
      channelsAllowed: ['whatsapp', 'website', 'phone'],
    },
    {
      id: 'agt_two', name: 'Receptionist', role: 'receptionist',
      minutesUsed: 0, textReplies: 0, conversations: 0,
      plan: { id: 'standard', name: 'Standard', priceMonthly: '$250/month', phone: true },
      shared: true, inherited: false, trialing: false,
      share: {
        minutesUsed: 0, textsUsed: 0, conversations: 0,
        percentOfPlanMinutes: 0, percentOfUsedMinutes: 0, percentOfUsedTexts: 0,
      },
      aiStatus: 'working', channelsAllowed: ['whatsapp', 'website', 'phone'],
    },
  ],
  aiStatus: 'working',
  channelsAllowed: ['whatsapp', 'instagram', 'messenger', 'website', 'phone'],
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

/* The billing page, signed in, with the server's answer in front of it. */
async function openBillingWithFigures() {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();

  await page.route('**/plans/mine*', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(MINE),
  }));
  await page.route('**/plans', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ included: [], own: [] }),
  }));

  await page.goto(`${origin}/dashboard.html`, { waitUntil: 'domcontentloaded' }).catch(() => {});
  await page.evaluate(() => {
    localStorage.setItem('hirealien_token', 'test-token-for-colour-measurement');
    localStorage.setItem('hirealien_user', JSON.stringify({
      id: 'usr_test', name: 'Test Owner', email: 'owner@example.com', company: 'Test Co',
    }));
  });
  await page.goto(`${origin}/billing.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.myplan-employee', { timeout: 8000 });
  await page.waitForTimeout(300);
  return { page, ctx };
}

/* Contrast as the eye meets it: each piece of writing against the
   first opaque thing painted behind it. */
const MEASURE = `
  function parse(c) {
    const m = String(c).match(/[\\d.]+/g);
    if (!m) return null;
    const v = m.slice(0, 3).map(Number);
    return { r: v[0], g: v[1], b: v[2], a: m.length > 3 ? parseFloat(m[3]) : 1 };
  }
  function over(fg, bg) {
    if (!fg) return bg;
    if (fg.a >= 1) return fg;
    return {
      r: fg.r * fg.a + bg.r * (1 - fg.a),
      g: fg.g * fg.a + bg.g * (1 - fg.a),
      b: fg.b * fg.a + bg.b * (1 - fg.a),
      a: 1,
    };
  }
  function lum(c) {
    const v = [c.r, c.g, c.b].map(x => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); });
    return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
  }
  function ratio(a, b) {
    const l1 = lum(a), l2 = lum(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }
  /* What is actually behind this text: the nearest ancestor that paints
     something opaque, with any see-through layers composited over it.

     A GRADIENT IS STILL SOMETHING TO READ AGAINST. A card painted with
     a cream gradient has a TRANSPARENT background-color, so a walk that
     looks only at background-color goes straight past it and judges the
     writing against whatever is further back — often a dark scrim
     belonging to an overlay. That reports white-on-green and
     green-on-cream as unreadable when both are fine. A check that
     invents faults gets ignored, which costs as much as one that misses
     them. The gradient's first colour stop is what sits behind the
     writing, so that is what is used. */
  function firstStop(image) {
    const m = String(image).match(/rgba?\\([^)]+\\)/);
    return m ? parse(m[0]) : null;
  }
  function backdrop(el) {
    const stack = [];
    for (let n = el; n; n = n.parentElement) {
      const cs = getComputedStyle(n);
      let c = parse(cs.backgroundColor);
      if (!c || c.a === 0) {
        if (cs.backgroundImage && cs.backgroundImage !== 'none') c = firstStop(cs.backgroundImage);
      }
      if (c && c.a > 0) stack.push(c);
      if (c && c.a >= 1) break;
    }
    let bg = { r: 255, g: 255, b: 255, a: 1 };
    for (let i = stack.length - 1; i >= 0; i -= 1) bg = over(stack[i], bg);
    return bg;
  }
`;

/* =====================================================================
   1. EVERY FIGURE IN THE PLAN CARD CAN BE READ
===================================================================== */
when('EVERY FIGURE AND LABEL IN THE PLAN CARD IS READABLE AGAINST WHAT IS BEHIND IT', async () => {
  const { page, ctx } = await openBillingWithFigures();
  try {
    const faint = await page.evaluate('(() => {' + MEASURE + `
      const out = [];
      const card = document.getElementById('myplan');
      if (!card) return [{ where: '#myplan', text: 'the plan card did not render at all', ratio: 0 }];

      for (const el of card.querySelectorAll('*')) {
        /* Only elements with writing of their own. */
        const own = [...el.childNodes]
          .filter(n => n.nodeType === 3).map(n => n.textContent.trim()).join(' ').trim();
        if (!own) continue;

        const cs = getComputedStyle(el);
        if (cs.visibility === 'hidden' || cs.display === 'none' || parseFloat(cs.opacity) < 0.1) continue;
        const box = el.getBoundingClientRect();
        if (box.width < 2 || box.height < 2) continue;

        /* -webkit-text-fill-color inherits and BEATS color, so the
           colour on the rule is not always the colour on the screen. */
        const painted = parse(cs.webkitTextFillColor && cs.webkitTextFillColor !== 'currentcolor'
          ? cs.webkitTextFillColor : cs.color);
        if (!painted || painted.a === 0) continue;

        const bg = backdrop(el);
        const r = ratio(over(painted, bg), bg);
        if (r < 4.5) {
          out.push({
            where: el.className || el.tagName.toLowerCase(),
            text: own.slice(0, 48),
            colour: cs.color,
            ratio: Math.round(r * 100) / 100,
          });
        }
      }
      return out;
    ` + '})()');

    assert.deepStrictEqual(faint, [],
      'Writing in the plan card cannot be read against what is behind it. 4.5:1 is the point '
      + 'below which ordinary eyesight starts to lose words, and these are the figures a '
      + 'business checks its bill against:\n    '
      + faint.map(f => `"${f.text}" in .${f.where} — ${f.colour} at ${f.ratio}:1`).join('\n    '));
  } finally { await ctx.close(); }
});

/* =====================================================================
   2. THE PAGE SHOWS ONE PLAN, BECAUSE THERE IS ONE
   ---------------------------------------------------------------------
   THESE THREE TESTS WERE INVERTED ON PURPOSE, AND THE PREVIOUS VERSION
   IS WORTH KNOWING ABOUT.

   They required the opposite: a card per AI employee, each naming its
   own plan and drawing its own meters, and NO account-wide meter
   anywhere. That was right when a plan belonged to an employee, and
   the comment then said — correctly — that a single account meter
   "teaches the opposite of how the billing works".

   The billing works the other way now: one plan for the business,
   shared by every AI employee it creates. So the same reasoning
   produces the opposite page. Four employees each drawing the same
   allowance would be four identical pairs of meters, which is a page
   actively teaching an owner that they have four allowances.

   One allowance, drawn once. Then each employee's SHARE of it, which
   is the figure that genuinely differs between them — and which must
   not look like a meter, because an employee does not have one.
===================================================================== */
when('THE ALLOWANCE IS DRAWN ONCE, FOR THE BUSINESS', async () => {
  const { page, ctx } = await openBillingWithFigures();
  try {
    const meters = await page.$$eval('#myplan .myplan-meter',
      els => els.map(e => (e.closest('.myplan-employee') ? 'employee' : 'business')));

    assert.ok(meters.length > 0, 'the page should draw the plan\'s allowance');
    assert.deepStrictEqual(meters.filter(m => m === 'employee'), [],
      'An AI employee has a meter on this page. It no longer has an allowance of its own — it '
      + 'draws from the business\'s — so a meter inside an employee\'s card is drawing the '
      + 'business\'s allowance over and over and inviting the owner to add them up.');

    const whole = await page.$eval('#myplan', e => e.innerText);
    assert.match(whole, /share|shared|same monthly allowance/i,
      `the page must say the allowance is shared, or an owner reads it as theirs alone: "${whole.slice(0, 200)}"`);
  } finally { await ctx.close(); }
});

/* =====================================================================
   3. AND EACH EMPLOYEE'S SHARE OF IT IS SHOWN
   ---------------------------------------------------------------------
   Pooling the allowance must not cost the owner the one thing the
   per-employee page was genuinely good for: seeing which employee is
   spending the month.
===================================================================== */
when('AND EACH AI EMPLOYEE SHOWS WHAT IT SPENT OF THE SHARED PLAN', async () => {
  const { page, ctx } = await openBillingWithFigures();
  try {
    const rows = await page.$$eval('.myplan-employee',
      els => els.map(e => e.innerText.replace(/\s+/g, ' ').trim()));

    assert.strictEqual(rows.length, 2, 'both AI employees should be listed');

    /* The one that did the work says what it did; the one that did
       none says that, rather than looking broken. */
    assert.match(rows.join(' | '), /min|conversation/i,
      `an employee's row should say what it used: "${rows.join(' | ')}"`);
    assert.match(rows.join(' | '), /has not used any of the plan/i,
      `and a quiet employee should say so plainly: "${rows.join(' | ')}"`);
  } finally { await ctx.close(); }
});

/* =====================================================================
   4. AND NOTHING ON THE PAGE OFFERS TO SELL A PLAN PER EMPLOYEE
   ---------------------------------------------------------------------
   The mirror of what test 2 used to demand. A "Give it a plan" button
   beside each employee is the old model in one control, and pressing
   it would be a customer paying twice for something they already have.
===================================================================== */
when('AND NO EMPLOYEE IS OFFERED A PLAN OF ITS OWN TO BUY', async () => {
  const { page, ctx } = await openBillingWithFigures();
  try {
    const perEmployeeButtons = await page.$$eval('[data-plan-for]', els => els.length);
    assert.strictEqual(perEmployeeButtons, 0,
      'A button still offers to buy a plan for one AI employee. The business already has a '
      + 'plan that covers this employee; pressing it would be paying twice for what they have.');

    const whole = await page.$eval('#myplan', e => e.innerText);
    assert.doesNotMatch(whole, /needs a plan of its own|each new AI\s+employee needs a plan/i,
      `the page must not still be telling the owner to buy one per employee: "${whole.slice(0, 240)}"`);
  } finally { await ctx.close(); }
});

/* =====================================================================
   5. AND THE FIXTURE ABOVE IS STILL THE SHAPE THE SERVER SENDS
   ---------------------------------------------------------------------
   Every test in this file feeds the page a hand-written reply. That is
   the right way to test a page's colours and wording — it needs no
   database and no payment — and it has one failure mode that is worse
   than having no test at all: the server's reply changes, the fixture
   does not, and these tests go on passing while measuring a page state
   that can no longer happen.

   It happened in this very round. The per-employee plan and meters
   were removed from /plans/mine, and the fixture still carried them;
   the page drew nothing for the employees, and one assertion caught it
   only by luck of wording.

   So the fixture is checked against the route itself.
===================================================================== */
test('THE FIXTURE MATCHES WHAT /plans/mine ACTUALLY RETURNS', () => {
  const src = fs.readFileSync(
    path.join(__dirname, '..', 'routes', 'plans.js'), 'utf8');
  const mine = src.slice(src.indexOf("router.get('/mine'"));
  const body = mine.slice(0, mine.indexOf('\nrouter.'));

  /* What each employee reports now. */
  assert.match(body, /share: \{/,
    'the route should report each employee\'s share of the shared allowance');
  for (const key of ['minutesUsed', 'textsUsed', 'conversations', 'percentOfUsedMinutes']) {
    assert.ok(body.includes(key),
      `the fixture carries share.${key}; the route no longer sends it`);
  }

  /* And what it must NOT report, because sending a per-employee
     allowance is how the old model would creep back in. */
  const perAgent = body.slice(body.indexOf('agents:'));
  assert.doesNotMatch(perAgent, /minutes: own\.active/,
    'the route is sending a per-employee minutes allowance again. Under a shared plan that is '
    + 'the SAME allowance repeated once per employee, and a page drawing it invites the owner '
    + 'to add them up.');
});
