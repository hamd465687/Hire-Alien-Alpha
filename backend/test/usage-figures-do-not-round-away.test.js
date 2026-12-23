/* =====================================================================
   usage-figures-do-not-round-away.test.js
   ---------------------------------------------------------------------
   THE OWNER'S REPORT: "make sure in the dashboard the usage of agents
   is updated correctly in real", with a photograph of an AI employee
   showing 1 conversation above three bars reading 0%, 0%, 0%.

   Nothing was broken. The employee had taken two conversations, sent
   two replies and spent about four tenths of a US cent on AI. Against
   a plan with eleven thousand replies in it, two replies is 0.018%,
   and Math.round turns that into a zero.

   Every figure on that card was arithmetically correct and told the
   owner the exact opposite of the truth: that nothing was being
   counted. A number that is right and misleading is worse than one
   that is obviously wrong, because nobody goes looking for the fault.

   WHAT THIS FILE PINS DOWN

     - real usage never reports as 0%;
     - genuinely unused really does report 0%, so a zero still means
       something;
     - the counts travel with the percentages, because "2 of 11,000"
       survives rounding and a percentage does not;
     - and the cards refresh, rather than being painted once when the
       page opened — "in real" was half the request.

   AND ONE THING THE OWNER DID NOT ASK FOR

   Making AI employees unlimited quietly unguarded the phone-number
   allowance. That is tested here too, with the reasoning in place.
   ===================================================================== */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const os = require('os');
const fs = require('fs');

const DB_FILE = path.join(os.tmpdir(), `usage-rounding-${process.pid}.json`);
process.env.DB_FILE = DB_FILE;
process.env.CHANNEL_SECRET_KEY = 'ccvault_' + 'v'.repeat(40);

const db = require('../db');
const plans = require('../plans');
const guard = require('../plan-guard');

let owner = null;
let busy = null;
let quiet = null;
let plan = null;

before(async () => {
  plan = Object.values(plans.PLANS)
    .filter(p => p.minutes > 0 && p.textReplies > 0 && p.aiIncluded)
    .sort((a, b) => b.textReplies - a.textReplies)[0];

  owner = await db.createUser({
    name: 'Rounding', company: 'Rounding Co',
    email: `round_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x',
  });
  busy = await db.createAgent(owner.id, {
    name: 'sara', role: 'appointment', tone: 'friendly', instructions: 'Book.',
  });
  quiet = await db.createAgent(owner.id, {
    name: 'Night shift', role: 'support', tone: 'friendly', instructions: 'Help.',
  });
  await db.setUserPlan(owner.id, plan.id);

  /* The owner's actual day, as photographed: a couple of conversations
     and almost nothing spent. */
  await db.recordTextReply(owner.id, busy.id, 1);
  await db.recordTextReply(owner.id, busy.id, 1);
  await db.recordAiCost(owner.id, 1800, busy.id);
  await db.recordAiCost(owner.id, 2100, busy.id);
  await db.recordCallMinutes(owner.id, 3 * 60, busy.id);
});

after(() => { try { fs.unlinkSync(DB_FILE); } catch { /* gone */ } });

/* The percentage the route computes. Kept identical to the route's own
   rule, and checked against the route's source by the last test, so
   this cannot drift into testing a different arithmetic. */
const pct = (part, whole) => {
  if (!(whole > 0) || !(part > 0)) return 0;
  return Math.min(100, Math.max(1, Math.round((part / whole) * 100)));
};

test('A REPLY THAT WAS REALLY SENT IS NEVER REPORTED AS 0%', () => {
  const a = db.agentAllowance(busy.id);

  assert.strictEqual(a.share.textsUsed, 2, 'two replies were sent');
  assert.ok(plan.textReplies > 1000,
    'this only matters because the plan is large; a small plan would round up on its own');

  const raw = (a.share.textsUsed / plan.textReplies) * 100;
  assert.ok(raw < 1,
    `the real figure must be under one percent for this test to mean anything (${raw}%)`);

  assert.strictEqual(pct(a.share.textsUsed, plan.textReplies), 1,
    'Two replies that were really sent showed as 0%. The owner read three zeroes on a card '
    + 'and reasonably concluded nothing was being counted.');
});

test('AND NEITHER IS A MINUTE, OR A FRACTION OF A CENT OF AI', () => {
  const a = db.agentAllowance(busy.id);

  assert.strictEqual(a.share.minutesUsed, 3, 'three minutes were spoken');
  assert.strictEqual(pct(a.share.minutesUsed, plan.minutes), 1,
    'three minutes of a customer\'s time is not nothing');

  assert.ok(a.share.aiUsedMicros > 0, 'and some AI was spent');
  assert.strictEqual(pct(a.share.aiUsedMicros, a.aiCreditMicros), 1,
    'AI spend is the smallest number of the three and the easiest to round away');
});

test('BUT AN EMPLOYEE THAT HAS DONE NOTHING STILL READS 0%', () => {
  const q = db.agentAllowance(quiet.id);

  assert.strictEqual(q.share.minutesUsed, 0, 'it has answered nobody');
  assert.strictEqual(pct(q.share.minutesUsed, plan.minutes), 0,
    'Rounding nothing up to 1% would make a zero impossible to say. "Nothing has happened" '
    + 'is a real and useful answer, and this is the test that keeps it available.');
  assert.strictEqual(pct(q.share.textsUsed, plan.textReplies), 0);
  assert.strictEqual(pct(q.share.aiUsedMicros || 0, q.aiCreditMicros), 0);
});

/* =====================================================================
   THE PAGE, NOT JUST THE ARITHMETIC
===================================================================== */
test('THE DASHBOARD SHOWS THE COUNTS, AND MARKS A ROUNDED-UP BAR AS "<1%"', () => {
  const page = fs.readFileSync(
    path.join(__dirname, '..', '..', 'website', 'dashboard.html'), 'utf8');

  assert.match(page, /&lt;1/,
    'a bar rounded up to 1% must say "<1%", or the page claims a whole percent that was not used');
  assert.match(page, /of \$\{n\(sh\.planTexts\)\}/,
    'the real count must be shown beside the bar — "2 of 11,000" survives rounding, a '
    + 'percentage does not');
  assert.match(page, /sh\.minutesUsed/,
    'and the same for minutes');
});

/* =====================================================================
   AND THE CARDS REALLY DO REDRAW — WATCHED, NOT READ
   ---------------------------------------------------------------------
   My first version of this test read the page's source for a call to
   redrawAgentCards(). It passed when I disabled the refresh with
   `if (false)`, because the call was still there in the text, just
   never reached.

   A test that reads source can only tell you a line exists. "In real"
   was half of what the owner asked for, so this one opens the page,
   changes what the server says, waits for the loop, and looks.
===================================================================== */
const PLAN_VIEW = { id: 'pro', name: 'Pro', priceMonthly: '$399/month', minutes: 7500, textReplies: 11000, phone: true, aiIncluded: true };
const shareOf = (texts, pctTexts, under) => ({
  minutesUsed: 0, textsUsed: texts, aiUsedMicros: 0, conversations: texts,
  percentOfPlanMinutes: 0, percentOfPlanTexts: pctTexts, percentOfPlanAi: 0,
  percentOfUsedMinutes: 0, percentOfUsedTexts: 100,
  planMinutes: 7500, planTexts: 11000, aiCreditMicros: 90000000,
  minutesUnder1: false, textsUnder1: under, aiUnder1: false,
});
const mineWith = (texts, pctTexts, under) => ({
  active: true, plan: PLAN_VIEW, trialing: false,
  minutes: { used: 0, included: 7500, left: 7500, percentUsed: 0 },
  texts: { used: texts, included: 11000, left: 11000 - texts, percentUsed: pctTexts },
  agents: [{
    id: 'a1', name: 'sara', role: 'appointment', plan: PLAN_VIEW,
    shared: true, trialing: false, aiStatus: 'working', channelsAllowed: ['instagram'],
    minutesUsed: 0, textReplies: texts, conversations: texts,
    share: shareOf(texts, pctTexts, under),
  }],
});

let chromium = null;
try { ({ chromium } = require('playwright')); } catch { /* skipped below */ }
const whenBrowser = chromium ? test : (name) => test(name, { skip: 'no browser here' }, () => {});

whenBrowser('THE FIGURES ON THE CARDS CHANGE WITHOUT RELOADING THE PAGE', async () => {
  const http = require('http');
  const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
    '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
  const SITE = path.join(__dirname, '..', '..', 'website');

  const server = http.createServer((req, res) => {
    const name = decodeURIComponent(String(req.url).split('?')[0]);
    const file = path.join(SITE, name === '/' ? 'index.html' : name.replace(/^\/+/, ''));
    if (!file.startsWith(SITE)) { res.writeHead(403); return res.end(); }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); return res.end('no'); }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream' });
      res.end(data);
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();

    /* What the server is currently saying. Changed mid-test. */
    let replies = 2;
    await page.route('**/api/**', route => {
      const url = route.request().url();
      const json = (x) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(x) });
      if (url.includes('/plans/mine')) return json(mineWith(replies, replies > 0 ? 1 : 0, replies < 110));
      if (url.includes('/agents/_billing-status')) return json({ billing: { covered: 1, notCovered: 0, used: 1, trialActive: false, trialDaysLeft: 0 } });
      if (/\/agents(\?|$)/.test(url)) return json({ agents: [{ id: 'a1', name: 'sara', role: 'appointment', tone: 'friendly', status: 'running' }] });
      if (url.includes('/auth/me')) return json({ user: { id: 'u', name: 'Owner', email: 'o@example.com', company: 'Co' } });
      return json({});
    });

    await page.goto(`${origin}/dashboard.html`, { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => {
      localStorage.setItem('hirealien_token', 'test-token');
      localStorage.setItem('hirealien_user', JSON.stringify({ id: 'u', name: 'Owner', email: 'o@example.com', company: 'Co' }));
    });
    await page.goto(`${origin}/dashboard.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => {
      const el = document.getElementById('agent-list');
      return el && /of 11,000/.test(el.innerText);
    }, { timeout: 20000 });

    const before = await page.$eval('#agent-list', e => e.innerText);
    assert.match(before, /2 of 11,000/, `the first figure should be on the card: ${before.slice(0, 200)}`);

    /* The AI answers somebody. The page is not touched. */
    replies = 9;

    await page.waitForFunction(() => {
      const el = document.getElementById('agent-list');
      return el && /9 of 11,000/.test(el.innerText);
    }, { timeout: 30000 }).catch(() => {
      throw new assert.AssertionError({
        message: 'The card still showed the old figure after the refresh interval. It is painted '
          + 'once when the page opens, so an owner watching their dashboard while the AI works '
          + 'sees nothing move — which is what "updated in real" was asking for.',
      });
    });
  } finally {
    await browser.close();
    server.close();
  }
});

/* =====================================================================
   THE COST HOLE THAT UNLIMITED EMPLOYEES OPENED
   ---------------------------------------------------------------------
   Every plan has always advertised "1 phone number", and nothing ever
   enforced it. It did not need to: one plan covered one employee, so
   the employee cap was the number cap by accident.

   Making employees unlimited removed the accident and left the promise
   unguarded. A business on the cheapest plan could create twenty AI
   employees and rent twenty numbers — twenty real monthly bills on our
   side — for one subscription.
===================================================================== */
test('A PLAN WITH ONE PHONE NUMBER DOES NOT RENT A SECOND', async () => {
  const biz = await db.createUser({
    name: 'Numbers', company: 'Numbers Co',
    email: `numbers_${Date.now()}@example.com`, password: 'Str0ngPassw0rd!x',
  });
  const phonePlan = Object.values(plans.PLANS).find(p => p.phone && p.phoneNumbers === 1);
  assert.ok(phonePlan, 'there should be a plan with calls and one number');
  await db.setUserPlan(biz.id, phonePlan.id);

  const first = await db.createAgent(biz.id, {
    name: 'Front desk', role: 'receptionist', tone: 'friendly', instructions: 'Answer.',
  });
  const second = await db.createAgent(biz.id, {
    name: 'Orders', role: 'orders', tone: 'friendly', instructions: 'Take orders.',
  });

  /* Nobody has a number yet, so the first one asked may have it. */
  assert.strictEqual(guard.checkChannel(biz.id, 'phone', first.id), null,
    'the plan includes a phone number, so the first employee may have it');

  await db.updateAgent(first.id, biz.id, { phoneNumber: '+15550001111' });

  const refused = guard.checkChannel(biz.id, 'phone', second.id);
  assert.ok(refused && refused.status === 403,
    'A second AI employee can rent a second phone number on a plan that includes one. Each '
    + 'number is a real monthly bill from the carrier whether it is ever called or not, so '
    + 'this is a business paying once and costing us many times.');
  assert.match(String(refused.body.error || ''), /already/i,
    'and the message should say the number is already in use rather than sounding like a fault');

  /* And the one that HAS the number is not refused its own number when
     something re-checks. */
  assert.strictEqual(guard.checkChannel(biz.id, 'phone', first.id), null,
    'the employee already holding the number must not be refused it on a re-check');
});

/* =====================================================================
   AND THE RULE TESTED ABOVE IS THE RULE THE SERVER USES
   ---------------------------------------------------------------------
   The first three tests apply a `pct` written in this file. That is a
   copy of the route's rule, and a copy is a liability: the route could
   go back to plain rounding tomorrow and these tests would go on
   passing, testing arithmetic that nothing runs.

   The header of this file claimed this check existed before it did.
   Writing it is cheaper than being wrong about it.
===================================================================== */
test('THE ROUNDING RULE IN THIS FILE IS THE ONE THE ROUTE APPLIES', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'plans.js'), 'utf8');

  assert.match(src, /Math\.max\(1, Math\.round\(\(part \/ whole\) \* 100\)\)/,
    'the route must round a real but tiny figure UP to 1 rather than down to 0');
  assert.match(src, /if \(!\(whole > 0\) \|\| !\(part > 0\)\) return 0;/,
    'and must still return 0 when nothing has been used, or a zero stops meaning anything');
  assert.match(src, /const under1 =/,
    'and must mark where it has rounded up, so the page can say "<1%" instead of claiming 1%');
});
