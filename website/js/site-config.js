/* =====================================================================
   site-config.js
   THE ONE FILE TO EDIT. Every placeholder below is referenced across
   the whole website — footer, support page, legal pages, analytics.
   Change it once here and it updates everywhere.
===================================================================== */

const SITE_CONFIG = {

  /* The official contact address for the whole site. Referenced by the
     footer of every page, the support page, the contact lines on About
     and Security, and all three legal pages — so it is set once, here.

     It was a `.example` placeholder, which is a reserved domain that can
     never receive mail: every "email us" link on the site was a dead
     end, and nobody reading the page could tell. */
  supportEmail: 'support@hirealien.com',
  supportPhone: '',                                // TODO: add your real support phone number, e.g. '+1 (555) 123-4567' — leave blank to hide it
  supportHours: 'Weekdays, 9am to 6pm',            // TODO: set your real hours — do not promise 24/7 unless you mean it

  /* THE ONE THING NOBODY ELSE CAN FILL IN.

     This was 'Hire Alien, Inc.' — a placeholder that reads like a real
     registered company, which is the dangerous kind. It appears in the
     Terms, and the Terms are the page Paddle's domain review reads
     while deciding whether to become your merchant of record. A legal
     entity that does not exist is a bad thing to put in front of them.

     Put your registered business name here. If you have no registered
     company, apply to Paddle as a SOLE TRADER — business verification
     is not required for individuals or sole traders — and put your own
     legal name here instead.

     A test fails while this is still a placeholder, on purpose. */
  companyLegalName: '[YOUR REGISTERED BUSINESS NAME]',
  companyAddress: '',                               // TODO: add your real registered business address
  companyJurisdiction: '[Your State/Country]',      // TODO: replace with where your business is legally registered

  ga4MeasurementId: '',   // TODO: paste your real GA4 Measurement ID, e.g. 'G-XXXXXXXXXX'
  mixpanelToken: '',      // TODO: paste your real Mixpanel project token
};

function applySiteConfig() {
  document.querySelectorAll('[data-site]').forEach(el => {
    const key = el.dataset.site;
    const value = SITE_CONFIG[key];
    if (!value) { el.style.display = 'none'; return; }
    if (el.tagName === 'A' && el.dataset.siteHref) {
      el.href = el.dataset.siteHref.replace('{value}', value);
    }
    el.textContent = value;
  });
}
document.addEventListener('DOMContentLoaded', applySiteConfig);

/* Declared with `const`, which does NOT attach to window. Code that
   checked `window.SITE_CONFIG` therefore always saw undefined — which
   silently disabled the manual payment panel and hid its notice.
   Exposed explicitly so both forms work. */
window.SITE_CONFIG = SITE_CONFIG;
