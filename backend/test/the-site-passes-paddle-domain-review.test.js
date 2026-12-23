/* =====================================================================
   the-site-passes-paddle-domain-review.test.js
   ---------------------------------------------------------------------
   Paddle is a merchant of record, so before it will take a single
   payment it reviews the website itself. Domain review requires:

     - a pricing page;
     - Terms and Conditions, a Refund Policy and a Privacy Policy, all
       reachable from the site's navigation;
     - the company name — or a sole trader's legal name — inside the
       Terms;
     - a contact address reachable from the homepage.

   Four of those were missing or wrong, and every one of them is the
   kind of thing that gets an application refused days later with a
   form letter rather than a reason:

     1. There was no Refund Policy page at all. "Refund" appeared only
        inside the body of the Terms and the setup guide.
     2. The Terms named no legal entity.
     3. The Terms named Safepay as the payment processor, which is the
        provider being replaced — the reviewer reads that page.
     4. The Terms named Twilio as the telephony provider, while the
        code defaults to Telnyx (VOICE_PROVIDER || 'telnyx'). Telling a
        merchant of record something untrue about your own stack is a
        bad way to start a relationship with one.

   This file is the check that those stay fixed, because all four are
   invisible from inside the product and only show up as a rejection.
   ===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const SITE = path.join(__dirname, '..', '..', 'website');
const read = (f) => fs.readFileSync(path.join(SITE, f), 'utf8');

/* The pages that carry the public footer — the navigation a reviewer
   (and a customer) actually uses. */
const PUBLIC_PAGES = [
  'index.html', 'privacy.html', 'security.html', 'terms.html',
  'faq.html', 'guide.html', 'support.html', 'about.html',
];

/* =====================================================================
   1. A REFUND POLICY, REACHABLE FROM THE NAVIGATION
===================================================================== */
test('THERE IS A REFUND POLICY PAGE AND EVERY PUBLIC PAGE LINKS TO IT', () => {
  assert.ok(fs.existsSync(path.join(SITE, 'refunds.html')),
    'There is no Refund Policy page. Paddle\'s domain review asks for Terms, a Refund Policy '
    + 'and a Privacy Policy reachable from the navigation; this one does not exist, so the '
    + 'application is refused before anybody reads a line of the product.');

  const page = read('refunds.html');
  assert.match(page, /refund/i, 'the refund page must actually be about refunds');
  assert.match(page, /cancel/i,
    'and it must cover cancellation too — a subscription product needs to say what happens '
    + 'when somebody stops');

  const missing = PUBLIC_PAGES.filter(f => !/href="refunds\.html"/.test(read(f)));
  assert.deepStrictEqual(missing, [],
    'The Refund Policy has to be reachable from the navigation, not just exist at a URL '
    + `nobody is given. These pages do not link to it: ${missing.join(', ')}`);
});

/* =====================================================================
   2. THE TERMS NAME WHO YOU ARE CONTRACTING WITH
   ---------------------------------------------------------------------
   The one that cannot be faked. Paddle wants the registered company
   name, or the legal name of the sole trader. A placeholder that LOOKS
   like a real company is worse than an empty one, because it ships
   without anybody noticing and ends up in front of a compliance team.
===================================================================== */
test('THE TERMS SAY WHICH LEGAL ENTITY THE CUSTOMER IS CONTRACTING WITH', () => {
  const terms = read('terms.html');
  assert.match(terms, /data-site="companyLegalName"/,
    'The Terms name no legal entity. Paddle\'s domain review asks for the company name, or a '
    + 'sole trader\'s legal name, in the Terms. It is pulled from site-config so there is one '
    + 'place to set it.');
});

/* =====================================================================
   AND THE ONE THING NOBODY BUT THE OWNER CAN FILL IN IS CHASED
   ---------------------------------------------------------------------
   The registered business name can only come from the person
   deploying. It was 'Hire Alien, Inc.' — a placeholder that reads like
   a real company, which is the dangerous kind, because it would reach
   Paddle as the legal entity behind the account and it does not exist.

   It is not asserted here. A test that fails until somebody edits a
   config file is red on every machine for ever, and a suite with a
   permanent red in it teaches everybody to stop reading the suite.
   Preflight warns about it at every boot instead. What IS asserted is
   that the warning exists and that the placeholder is unmistakable.
===================================================================== */
test('THE BOOT WARNS UNTIL THE REGISTERED BUSINESS NAME IS SET', () => {
  const cfg = fs.readFileSync(path.join(SITE, 'js', 'site-config.js'), 'utf8');
  const m = cfg.match(/companyLegalName:\s*'([^']*)'/);
  assert.ok(m, 'companyLegalName has gone from site-config.js');

  assert.ok(!/^Hire Alien, Inc\.$/.test(m[1]),
    'companyLegalName is a placeholder that reads like a real registered company. If it is '
    + 'not obviously a placeholder it ships unnoticed, and ends up in front of a compliance '
    + 'team as the legal entity behind the account.');

  const preflight = require('../preflight');
  const r = preflight.check(path.join(__dirname, '..', '..'));
  const chased = (r.placeholders || []).map(x => x[0]);

  if (m[1].startsWith('[') || !m[1].trim()) {
    assert.ok(chased.includes('companyLegalName'),
      'The registered business name is still unset and nothing says so at boot. It is '
      + 'invisible from inside the product and shows up days later as a refused application.');
  } else {
    assert.ok(!chased.includes('companyLegalName'),
      'the name is set, so the boot should have stopped chasing it');
  }
});

/* =====================================================================
   3. THE TERMS DESCRIBE THE STACK THAT IS ACTUALLY RUNNING
   ---------------------------------------------------------------------
   The reviewer reads this page. Naming the payment provider you are
   leaving, and a carrier you do not use, is a contradiction between
   the site and the application sitting next to it.
===================================================================== */
test('THE TERMS NAME THE PAYMENT PROCESSOR THAT IS ACTUALLY USED', () => {
  const terms = read('terms.html');
  assert.ok(!/Safepay/i.test(terms),
    'The Terms still name Safepay as the payment processor. Paddle\'s reviewer reads this '
    + 'page while deciding whether to become your merchant of record.');
  assert.match(terms, /Paddle/,
    'and they should name Paddle, which is who the customer is actually paying');
});

test('AND THE TERMS NAME THE CARRIER THAT IS ACTUALLY USED', () => {
  const terms = read('terms.html');
  const provisioning = fs.readFileSync(
    path.join(__dirname, '..', 'voice', 'provisioning.js'), 'utf8');

  assert.match(provisioning, /VOICE_PROVIDER \|\| 'telnyx'/,
    'the default carrier has moved — check what this test is asserting against');

  assert.match(terms, /Telnyx/,
    'The Terms name Twilio as the telephony provider while the code defaults to Telnyx. It '
    + 'is a small untruth on a legal page, and it is on the page a merchant of record reads '
    + 'before approving the account.');
});

/* =====================================================================
   4. AND THE REST OF WHAT DOMAIN REVIEW LOOKS FOR IS STILL THERE
   ---------------------------------------------------------------------
   These already passed. They are here so that fixing the four above
   cannot quietly break one of them.
===================================================================== */
test('AND PRICING, PRIVACY AND A CONTACT ADDRESS ARE STILL REACHABLE', () => {
  assert.ok(fs.existsSync(path.join(SITE, 'pricing.html')), 'the pricing page must exist');

  const home = read('index.html');
  assert.match(home, /href="pricing\.html"/, 'the homepage must link to pricing');
  assert.match(home, /href="privacy\.html"/, 'and to the privacy policy');
  assert.match(home, /href="terms\.html"/, 'and to the terms');
  assert.match(home, /supportEmail|mailto:/,
    'and a contact address has to be reachable from the homepage');
});
