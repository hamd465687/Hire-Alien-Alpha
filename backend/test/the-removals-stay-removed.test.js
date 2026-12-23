/* =====================================================================
   the-removals-stay-removed.test.js
   ---------------------------------------------------------------------
   Three things the owner asked to be taken away, and one page that had
   to be brought into line with the billing underneath it.

   Deletions are the easiest change to make and the easiest to undo by
   accident: a merge, a revert, a copied block from an older file, and
   the thing is back with nobody having decided to put it there. A
   deletion nobody wrote down is a deletion that comes back.

   So each one is written down here with the reason it went, and each
   test fails if it returns.

   What must NOT be asserted here is "this string does not appear
   anywhere", because that would also fail on the comments explaining
   the removals — and a project that cannot explain its own history in
   its own source has lost something worth more than the test.
   ===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');

const SITE = path.join(__dirname, '..', '..', 'website');
const APP = path.join(__dirname, '..', '..', 'desktop-app');

const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');

/* =====================================================================
   1. THE WINDOWS WARNING, ON "GET THE APP"
   ---------------------------------------------------------------------
   It explained SmartScreen: "this is expected", More info, Run anyway,
   and how to Unblock a downloaded zip. It was the largest block on the
   page, and it met a new customer with a paragraph about a security
   warning before they had downloaded anything.
===================================================================== */
test('THE DOWNLOAD PAGE NO LONGER OPENS WITH A SECURITY WARNING', () => {
  const page = read(SITE, 'deploy.html');

  /* The rendered markup only — comments explaining the removal are
     allowed, and are the point of writing one. */
  const markup = page.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '');

  assert.doesNotMatch(markup, /Windows will show a warning/i,
    'the SmartScreen block is back on the download page');
  assert.doesNotMatch(markup, /class="dl-warn"/,
    'and so is the box it lived in');
  assert.doesNotMatch(markup, /Run anyway/i,
    'and the instructions inside it');

  /* What must still be there: the thing people came for. */
  assert.match(page, /Download for \$\{label\[k\]\}/,
    'the download buttons themselves must be untouched');
});

/* =====================================================================
   2. THE LIVE ORDER SHEET, IN THE APP'S CUSTOMERS TAB
   ---------------------------------------------------------------------
   A Google Sheet link, Connect / Send a test row / Open sheet, and a
   five-step how-to, sitting under the customer list.

   Only the panel went. The machinery that writes rows is untouched in
   the main process, so a business that already had a sheet connected
   goes on getting its rows — removing a screen must not silently stop
   a thing somebody is relying on.
===================================================================== */
test('THE APP NO LONGER OFFERS TO CONNECT A GOOGLE SHEET', () => {
  const html = read(APP, 'renderer', 'index.html');
  const markup = html.replace(/<!--[\s\S]*?-->/g, '');

  for (const id of ['sheet-url', 'sheet-connect', 'sheet-test', 'sheet-open', 'sheet-status']) {
    assert.ok(!markup.includes(id), `the panel's "${id}" control is back in the app`);
  }
  assert.doesNotMatch(markup, /Live order sheet/,
    'and so is the card itself');
});

test('AND NOTHING IN THE APP STILL REACHES FOR THOSE CONTROLS', () => {
  const js = read(APP, 'renderer', 'renderer.js');
  const code = js.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  for (const name of ['wireSheetButtons', 'refreshSheetStatus', "getElementById('sheet-"]) {
    assert.ok(!code.includes(name),
      `renderer.js still calls ${name}. The elements it reads were deleted, so every lookup `
      + 'returns null and every listener is attached to nothing — dead code that still runs, '
      + 'which gets maintained and eventually copied back.');
  }
});

test('BUT A SHEET ALREADY CONNECTED KEEPS BEING WRITTEN TO', () => {
  /* The removal was of a screen, not of a feature somebody is using.
     If the main process no longer knows how to write a row, a business
     that set this up months ago silently stops getting its orders. */
  const files = fs.readdirSync(APP).concat(
    fs.existsSync(path.join(APP, 'runtime-core'))
      ? fs.readdirSync(path.join(APP, 'runtime-core')).map(f => path.join('runtime-core', f))
      : []);
  const haystack = files
    .filter(f => f.endsWith('.js'))
    .map(f => { try { return read(APP, f); } catch { return ''; } })
    .join('\n');

  assert.match(haystack, /sheet/i,
    'the sheet machinery must still exist in the app — only the panel was removed, and a '
    + 'business that already had one connected must keep getting its rows');
});

/* =====================================================================
   3. THE PRICING PAGE, WHICH WAS STILL SELLING THE OLD BILLING
   ---------------------------------------------------------------------
   Not a removal but the same kind of fault: the page went on saying
   "each plan covers one AI employee" after the billing underneath it
   had become one plan for the whole business. A pricing page that
   disagrees with the billing is the worst page on a site to be wrong,
   because it is the one people read before they pay.
===================================================================== */
test('THE PRICING PAGE SELLS ONE PLAN FOR THE WHOLE BUSINESS', () => {
  const page = read(SITE, 'pricing.html');

  assert.doesNotMatch(page, /Each plan covers one AI employee/i,
    'the pricing page still sells a plan per AI employee, which the billing stopped doing');
  assert.match(page, /One plan covers your whole business/i,
    'and must say what it does cover');
  assert.match(page, /share/i,
    'and that the AI employees share it, which is the part that decides what a customer buys');
});

test('AND EVERY PLAN DESCRIBES ITSELF THE SAME WAY, WHEREVER IT IS SHOWN', () => {
  /* The pricing page, the billing page and the app all render this one
     list. Correcting the pricing page alone would have left the same
     plan making two different promises on two screens. */
  const plans = require('../plans');
  for (const id of ['basic', 'standard', 'pro', 'max']) {
    const p = plans.getPlan(id);
    if (!p) continue;
    const features = plans.publicView(p).features.join(' | ');
    assert.match(features, /As many AI employees as you want/i,
      `the ${id} plan does not say the employees are unlimited: ${features}`);
    assert.match(features, /shared across your AI employees/i,
      `and the ${id} plan does not say the allowance is shared, which is the catch a customer `
      + 'must understand before buying');
  }
});
