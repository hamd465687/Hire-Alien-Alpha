/* =====================================================================
   usage-belongs-to-the-employee.test.js
   ---------------------------------------------------------------------
   "On the website dashboard there is no need to show call minutes
    remaining, messages, your plan card — other than the activity card
    below, this should be separate for each AI employee. And in the app
    there must be a separate section for each employee, named Usage,
    where minutes usage, chat replies usage and AI usage are shown in
    percentage terms, calculated correctly and in real time."

   The billing rules became per employee two rounds ago and the billing
   page followed last round. The DASHBOARD did not: it still opened
   with an account-wide "Call minutes" meter, an account-wide "Message
   replies" meter and a "Your plan" card — three statements about a
   pooled allowance that no longer exists. A business with two AI
   employees could read that page and have no way to tell which of them
   was spending anything.

   Three figures matter and all three belong to an employee:

     - its call minutes, as a percentage of its own plan's minutes;
     - its text replies, as a percentage of its own plan's replies;
     - its AI, as a percentage of its own plan's AI allowance, worked
       out from the tokens its own conversations actually used.

   This file is about those three figures being per employee, correct,
   and in the two places the owner looks: their dashboard, and the app.
   ===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const os = require('os');
const fs = require('fs');

const DB_FILE = path.join(os.tmpdir(), `usage-per-employee-${process.pid}.json`);
process.env.DB_FILE = DB_FILE;
process.env.CHANNEL_SECRET_KEY = 'ccvault_' + 'v'.repeat(40);

const db = require('../db');
const plans = require('../plans');

const SITE = path.join(__dirname, '..', '..', 'website');
const hasSite = fs.existsSync(path.join(SITE, 'dashboard.html'));
let chromium = null;
try { ({ chromium } = require('playwright')); } catch { /* skipped below */ }
const when = (hasSite && chromium)
  ? test
  : (name) => test(name, { skip: 'the website or a browser is not available in this copy' }, () => {});

const TYPES = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json',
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
  try { fs.unlinkSync(DB_FILE); } catch { /* gone */ }
});

/* =====================================================================
   1. THE FIGURES THEMSELVES, COUNTED PER EMPLOYEE
   ---------------------------------------------------------------------
   Before anything is drawn, the numbers have to be right and they have
   to be each employee's own.
===================================================================== */
/* THE PERCENTAGES ARE THE BUSINESS'S, AND THE SHARES ARE THE
   EMPLOYEES'.

   This asserted that the quiet employee's figures stayed at zero while
   the busy one spent a quarter of ITS minutes. That followed from each
   employee having its own allowance. There is one allowance now,
   shared, so the percentages are the business's — and what each
   employee reports of its own is its SHARE of what was spent.

   Both halves still have to be exactly right, and that is what this
   now checks: the totals against the plan, and the shares against the
   employees who did the work. A quiet employee showing somebody else's
   spending against its own name would be just as wrong as before. */
test('THE PLAN\'S PERCENTAGES ARE THE BUSINESS\'S, AND THE SHARES ARE EACH EMPLOYEE\'S', async () => {
  const plan = Object.values(plans.PLANS).find(p => p.aiIncluded && p.aiCreditUsd > 0 && p.minutes > 0);
  assert.ok(plan, 'there is no AI-included plan with minutes to test against');

  const owner = await db.createUser({
    name: 'Two', company: 'Two Co',
    email: `two_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x',
  });
  const busy = await db.createAgent(owner.id, {
    name: 'Busy', role: 'orders', tone: 'friendly', instructions: 'Take orders.',
  });
  const quiet = await db.createAgent(owner.id, {
    name: 'Quiet', role: 'support', tone: 'friendly', instructions: 'Help.',
  });
  await db.setUserPlan(owner.id, plan.id);

  /* A quarter of its minutes, a tenth of its replies, half its AI. */
  await db.recordCallMinutes(owner.id, (plan.minutes / 4) * 60, busy.id);
  for (let i = 0; i < Math.round(plan.textReplies / 10); i += 1) {
    await db.recordTextReply(owner.id, busy.id);
  }
  const halfTheCredit = Math.round(plan.aiCreditUsd * plans.MICROS_PER_DOLLAR / 2);
  await db.recordAiCost(owner.id, halfTheCredit, busy.id);

  const b = db.agentAllowance(busy.id);
  const q = db.agentAllowance(quiet.id);

  const pct = (used, all) => Math.round((used / all) * 100);

  assert.strictEqual(pct(b.minutesUsed, plan.minutes), 25,
    `the busy employee used a quarter of its minutes and its figure says ${pct(b.minutesUsed, plan.minutes)}%`);
  assert.strictEqual(pct(b.textsUsed, plan.textReplies), 10,
    `and a tenth of its replies, which says ${pct(b.textsUsed, plan.textReplies)}%`);
  assert.strictEqual(pct(b.aiUsedMicros, b.aiCreditMicros), 50,
    `and half its AI, which says ${pct(b.aiUsedMicros, b.aiCreditMicros)}% — this one is `
    + 'worked out from the tokens its conversations actually used, so it is the figure most '
    + 'likely to be quietly wrong');

  /* THE SHARED POT, SEEN FROM THE QUIET EMPLOYEE.

     It reports the same totals, because they are the business's
     totals and there is only one set. An employee showing its own
     untouched copy would be a second allowance the business never
     bought. */
  assert.strictEqual(q.minutesUsed, b.minutesUsed,
    'both employees must report the same minutes used — it is one plan and one month');
  assert.strictEqual(q.minutesLeft, b.minutesLeft,
    'and the same remaining, or an owner cannot plan anything from this page');
  assert.strictEqual(q.aiUsedMicros, b.aiUsedMicros,
    'and the same AI spend');

  /* AND THE BREAKDOWN, WHICH IS WHERE THEY DIFFER.

     This is the part that must stay exactly as sharp as it was: the
     employee that answered nobody has to show nothing against its own
     name. Pooling the allowance is the product; blurring who spent it
     would be a regression. */
  assert.strictEqual(q.share.minutesUsed, 0, 'the quiet employee has made no calls');
  assert.strictEqual(q.share.textsUsed, 0, 'and sent no replies');
  assert.strictEqual(q.share.aiUsedMicros, 0, 'and spent no AI');

  assert.strictEqual(b.share.minutesUsed, b.minutesUsed,
    'and the busy one accounts for all of it, since nobody else did anything');
  assert.strictEqual(b.share.minutesUsed + q.share.minutesUsed, b.minutesUsed,
    'the shares must add up to the total, or the breakdown and the bill are telling different '
    + 'stories about the same month');
});

/* =====================================================================
   2. AND THE DASHBOARD SHOWS THEM THERE, NOT IN AN ACCOUNT-WIDE METER
===================================================================== */
/* THE SHAPE /plans/mine SENDS NOW. Each employee reports its SHARE of
   the one plan, not a plan and meters of its own — a fixture left in
   the old shape would feed the page a reply the server cannot produce,
   and these tests would go on passing while measuring a screen that
   can no longer happen. The last test in this file checks this against
   the route. */
const MINE = {
  active: true,
  plan: { id: 'standard', name: 'Standard', priceMonthly: '$250/month', minutes: 3500, textReplies: 6000, phone: true, aiIncluded: true },
  trialing: false,
  minutes: { used: 900, included: 3500, left: 2600, percentUsed: 26 },
  texts: { used: 600, included: 6000, left: 5400, percentUsed: 10 },
  agents: [
    {
      id: 'agt_one', name: 'Phone taker', role: 'orders',
      minutesUsed: 875, textReplies: 600, conversations: 86,
      plan: { id: 'standard', name: 'Standard', priceMonthly: '$250/month', phone: true },
      shared: true, inherited: false, trialing: false,
      share: {
        minutesUsed: 875, textsUsed: 600, aiUsedMicros: 500000, conversations: 86,
        percentOfPlanMinutes: 25, percentOfPlanTexts: 10, percentOfPlanAi: 50,
        percentOfUsedMinutes: 97, percentOfUsedTexts: 100,
      },
      aiStatus: 'working', channelsAllowed: ['website', 'phone'],
    },
    {
      id: 'agt_two', name: 'Receptionist', role: 'receptionist',
      minutesUsed: 25, textReplies: 0, conversations: 2,
      plan: { id: 'standard', name: 'Standard', priceMonthly: '$250/month', phone: true },
      shared: true, inherited: false, trialing: false,
      share: {
        minutesUsed: 25, textsUsed: 0, aiUsedMicros: 20000, conversations: 2,
        percentOfPlanMinutes: 1, percentOfPlanTexts: 0, percentOfPlanAi: 2,
        percentOfUsedMinutes: 3, percentOfUsedTexts: 0,
      },
      aiStatus: 'working', channelsAllowed: ['website'],
    },
  ],
  aiStatus: 'working',
  channelsAllowed: ['website', 'phone'],
};

const AGENTS = [
  { id: 'agt_one', name: 'Phone taker', role: 'orders', tone: 'friendly', status: 'live' },
  { id: 'agt_two', name: 'Receptionist', role: 'receptionist', tone: 'friendly', status: 'live' },
];

async function openDashboard() {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
  const page = await ctx.newPage();

  const json = (body) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route('**/plans/mine*', r => r.fulfill(json(MINE)));
  await page.route('**/api/agents', r => r.fulfill(json({ agents: AGENTS })));
  await page.route('**/agents/*/connections*', r => r.fulfill(json({ connections: [] })));
  await page.route('**/_billing-status*', r => r.fulfill(json({
    billing: { trialActive: false, trialDaysLeft: 0, paidSeats: 2, totalAllowedAgents: 2,
      used: 2, covered: 2, onOwnPlan: 2, notCovered: 0 },
  })));
  await page.route('**/activity**', r => r.fulfill(json({ days: [], summary: {} })));

  await page.goto(`${origin}/dashboard.html`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => {
    localStorage.setItem('hirealien_token', 'test-token');
    localStorage.setItem('hirealien_user', JSON.stringify({ id: 'usr_t', name: 'T', email: 't@e.com', company: 'T' }));
  });
  await page.goto(`${origin}/dashboard.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  return { page, ctx };
}

when('THE DASHBOARD HAS NO ACCOUNT-WIDE MINUTES, REPLIES OR PLAN CARD', async () => {
  const { page, ctx } = await openDashboard();
  try {
    const gone = await page.evaluate(() => ['meter-minutes', 'meter-texts', 'dash-plan']
      .filter(id => !!document.getElementById(id)));

    assert.deepStrictEqual(gone, [],
      'The dashboard still opens with an account-wide "Call minutes" meter, a "Message '
      + 'replies" meter and a "Your plan" card. None of those belong to anybody now: a plan '
      + 'covers one AI employee, so a single figure for the account is a statement about a '
      + `pot that does not exist. Still present: ${gone.join(', ')}`);
  } finally { await ctx.close(); }
});

when('AND EVERY EMPLOYEE CARD CARRIES ITS OWN MINUTES, REPLIES AND AI IN PERCENT', async () => {
  const { page, ctx } = await openDashboard();
  try {
    const cards = await page.$$eval('.agent-usage',
      els => els.map(e => e.innerText.replace(/\s+/g, ' ').trim()));

    assert.strictEqual(cards.length, 2,
      'Each AI employee needs its own usage on its own card — minutes, replies and AI, in '
      + 'percent. That is where the owner is already looking when they want to know which '
      + 'employee is spending what.');

    assert.match(cards[0], /25%/, `the busy employee's minutes: "${cards[0]}"`);
    assert.match(cards[0], /10%/, `its replies: "${cards[0]}"`);
    assert.match(cards[0], /50%/, `its AI: "${cards[0]}"`);
    assert.match(cards[1], /\b1%/, `and the quiet one's own figures: "${cards[1]}"`);
    assert.match(cards[0], /minutes/i, 'each figure has to be labelled');
    assert.match(cards[0], /repl/i, 'including the replies');
    assert.match(cards[0], /\bAI\b/, 'including the AI');
  } finally { await ctx.close(); }
});

/* =====================================================================
   3. AND THE ACTIVITY GRAPH STAYS
   ---------------------------------------------------------------------
   The owner asked for the account-wide meters to go and said the
   activity card below should stay. Removing that by accident would be
   the easiest mistake to make here.
===================================================================== */
when('AND THE ACTIVITY CARD IS STILL THERE', async () => {
  const { page, ctx } = await openDashboard();
  try {
    const present = await page.evaluate(() =>
      !!document.querySelector('#activity-card, .activity-card, #dash-activity, [data-activity]'));
    assert.ok(present,
      'the activity graph was asked to stay, and taking the meters out must not take it with them');
  } finally { await ctx.close(); }
});

/* =====================================================================
   4. AND THE TOKEN COUNTS REACH THE APP
   ---------------------------------------------------------------------
   "In the stats, tokens in and tokens out must be calculated correctly,
    and in the overview section too."

   They were zero, permanently, for every customer on a plan that
   includes the AI — which is every customer the platform is for. The
   platform deliberately returned the reply and nothing else to those
   customers, on the reasoning that token counts are our cost to manage
   rather than theirs. The app then recorded the zeros it was given,
   and the Stats tab and the Overview both showed "0 / 0" however much
   work the employee had done.

   The reasoning was half right. What must not leave the platform is
   what the tokens COST us — the margin is ours. The COUNT is simply a
   measure of how much work the employee did, it is the owner's own
   work, and they asked to see it.
===================================================================== */
test('A PLAN CUSTOMER IS TOLD HOW MANY TOKENS THEIR OWN EMPLOYEE USED', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'managed-ai.js'), 'utf8');

  const i = src.indexOf('if (onPlan) {\n    return res.json(');
  assert.ok(i > -1, 'the plan-customer reply branch has moved — find it and check it again');
  const branch = src.slice(i, src.indexOf('\n  }', i));

  assert.match(branch, /usage/,
    'A customer on an AI-included plan gets the reply and no token counts, so the Stats tab '
    + 'and the Overview in their app show 0 / 0 for ever. The counts are a measure of their '
    + 'own employee\'s work; it is the COST that has to stay ours.');
  assert.ok(!/charged|balance/.test(branch),
    'and what it cost must still not be sent — that part of the old reasoning was right');
});

/* =====================================================================
   6. AND THE FIXTURE ABOVE IS STILL THE SHAPE THE SERVER SENDS
   ---------------------------------------------------------------------
   MINE is a hand-written reply, which is the right way to test what a
   page draws. Its one failure mode is drift: the route changes, the
   fixture does not, and these tests keep passing while measuring a
   screen the server can no longer produce.

   It happened in this round. The per-employee meters were removed from
   /plans/mine and the fixture still carried them, so the dashboard
   drew "no plan of its own" for every employee — against a fixture
   that said otherwise.
===================================================================== */
test('THE DASHBOARD FIXTURE MATCHES WHAT /plans/mine RETURNS', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'plans.js'), 'utf8');
  const mine = src.slice(src.indexOf("router.get('/mine'"));
  const body = mine.slice(0, mine.indexOf('\nrouter.'));

  for (const key of ['percentOfPlanMinutes', 'percentOfPlanTexts', 'percentOfPlanAi']) {
    assert.ok(body.includes(key),
      `the dashboard draws share.${key}; the route no longer sends it, so the page would draw `
      + 'nothing while this fixture says it draws something');
  }

  const page = fs.readFileSync(
    path.join(__dirname, '..', '..', 'website', 'dashboard.html'), 'utf8');
  assert.match(page, /percentOfPlanMinutes/,
    'and the dashboard must be reading the share, not a per-employee allowance that no longer '
    + 'exists');
});
