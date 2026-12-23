/* =====================================================================
   contact-address.test.js — the official address, everywhere, for real
   ---------------------------------------------------------------------
   THE OWNER'S INSTRUCTION: the website's official contact is
   support@hirealien.com, everywhere it appears.

   WHAT IT WAS: `support@hirealien.example`. `.example` is a RESERVED
   domain — RFC 2606 sets it aside precisely so it can never be
   registered and can never receive mail. So every "email us" link on
   the site, on both legal pages, on the security page and on the
   support page itself, was a dead end. Nobody reading the page could
   tell: the address looks like an address.

   It is one value in website/js/site-config.js, which is the right
   design, and that is exactly why it is worth a test: one wrong
   character there is wrong on nine pages at once and visible on none of
   them from the code.

   WHAT IS PINNED HERE
     1. The configured address is the official one.
     2. No reserved or placeholder domain is shipped anywhere a customer
        can read.
     3. Every page with a footer carries the address, and can render it
        — which means it must also load the config that holds it.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const WEBSITE = path.join(__dirname, '..', '..', 'website');
const OFFICIAL = 'support@hirealien.com';

const haveWebsite = fs.existsSync(WEBSITE);
/* A server-only deployment has no website folder. Skipped rather than
   failed, the same way the widget checks are. */
const skip = haveWebsite ? false : 'no website folder in this package';

function pages() {
  return fs.readdirSync(WEBSITE).filter(f => f.endsWith('.html'));
}
function read(f) {
  return fs.readFileSync(path.join(WEBSITE, f), 'utf-8');
}

test('the one configured contact address is the official one', { skip }, () => {
  const src = fs.readFileSync(path.join(WEBSITE, 'js', 'site-config.js'), 'utf-8');
  const m = src.match(/supportEmail:\s*'([^']*)'/);
  assert.ok(m, 'site-config.js must hold a supportEmail — every page reads it from there');
  assert.strictEqual(m[1], OFFICIAL,
    `the site's contact address is "${m[1]}", not the official ${OFFICIAL}`);
});

test('NO RESERVED OR PLACEHOLDER DOMAIN IS SHIPPED WHERE A CUSTOMER CAN READ IT', { skip }, () => {
  /* .example, .invalid, .test and .localhost are reserved by RFC 2606
     and can never receive mail. example.com and example.org are
     reserved by RFC 2606 too. An address at any of them is a dead end
     that looks exactly like a working one.

     Deliberately allowed: the FORM PLACEHOLDERS a customer types over
     ("you@company.com"), which are meant to be examples and are never
     presented as ours. They are matched and excluded by name rather
     than by a loose pattern, so a real address can never hide behind
     the exemption. */
  const allowed = new Set([
    'you@company.com',       // the email field's own placeholder text
    'name@example.com',
    'noreply@yourdomain.com', // shown in the manual's SMTP example
  ]);

  const offenders = [];
  for (const f of [...pages(), ...fs.readdirSync(path.join(WEBSITE, 'js')).map(x => path.join('js', x))]) {
    const src = fs.readFileSync(path.join(WEBSITE, f), 'utf-8');
    const found = src.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || [];
    for (const addr of found) {
      if (allowed.has(addr.toLowerCase())) continue;
      if (/\.(example|invalid|test|localhost)$/i.test(addr) || /@example\.(com|org|net)$/i.test(addr)) {
        offenders.push(`${f}: ${addr}`);
      }
    }
  }

  assert.deepStrictEqual(offenders, [],
    'these addresses are at reserved domains and can never receive mail, so the "email us" link '
    + 'they sit on is a dead end that looks like a working one:\n  ' + offenders.join('\n  '));
});

test('every page with a footer carries the contact address', { skip }, () => {
  /* The owner asked for the footer specifically. A page with a footer
     and no address is a page a customer cannot get help from without
     hunting. */
  const missing = [];
  for (const f of pages()) {
    const src = read(f);
    if (!/<footer/i.test(src)) continue;                  // app pages have none
    if (!/data-site="supportEmail"/.test(src)) missing.push(f);
  }
  assert.deepStrictEqual(missing, [],
    `these pages have a footer but no contact address in it: ${missing.join(', ')}`);
});

test('a page showing the address also loads the file that holds it', { skip }, () => {
  /* THE FAILURE THIS CATCHES IS INVISIBLE RATHER THAN NOISY.

     The address is rendered into `data-site` elements by
     site-config.js. A page that uses the attribute without loading the
     script shows an EMPTY LINK — no error, no broken image, nothing in
     the console. It simply is not there, and it looks like a design
     choice. */
  const broken = [];
  for (const f of pages()) {
    const src = read(f);
    if (!/data-site="supportEmail"/.test(src)) continue;
    if (!/js\/site-config\.js/.test(src)) broken.push(f);
  }
  assert.deepStrictEqual(broken, [],
    `these pages reference the contact address but never load site-config.js, so the link renders `
    + `empty with nothing to explain why: ${broken.join(', ')}`);
});

test('the published security contact is a real address too', () => {
  /* security.txt is read by scanners and by anybody reporting a
     vulnerability in the platform that holds other businesses' tokens.
     It must not fall back to a guess when no variable is set. */
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf-8');
  const from = src.indexOf('function securityTxt(');
  assert.ok(from > -1, 'securityTxt must exist — RFC 9116 is how a vulnerability reaches us');
  const fn = src.slice(from, from + 900);

  const fallback = fn.match(/\|\|\s*'([^']*@[^']*)'/);
  assert.ok(fallback, 'there must be a fallback address, or an unconfigured deployment publishes none');
  assert.strictEqual(fallback[1], OFFICIAL,
    `security.txt falls back to "${fallback[1]}", which is not the official ${OFFICIAL}`);
});
