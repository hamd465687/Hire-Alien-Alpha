/* =====================================================================
   analytics.js
   Loads GA4 and Mixpanel using the IDs in site-config.js — but only
   after the visitor has actually consented via the cookie banner
   (cookie-consent.js). Either tracker is skipped entirely if its ID is
   left blank, same as before; now it's also skipped if consent hasn't
   been given yet, and loads retroactively the moment consent is
   granted without needing a page reload.
===================================================================== */

(function () {
  if (typeof SITE_CONFIG === 'undefined') return;

  function loadTrackers() {
    if (window.__hirealienTrackersLoaded) return; // never load twice
    window.__hirealienTrackersLoaded = true;

    if (SITE_CONFIG.ga4MeasurementId) {
      const gaScript = document.createElement('script');
      gaScript.async = true;
      gaScript.src = `https://www.googletagmanager.com/gtag/js?id=${SITE_CONFIG.ga4MeasurementId}`;
      document.head.appendChild(gaScript);

      window.dataLayer = window.dataLayer || [];
      function gtag() { window.dataLayer.push(arguments); }
      window.gtag = gtag;
      gtag('js', new Date());
      gtag('config', SITE_CONFIG.ga4MeasurementId);
    }

    if (SITE_CONFIG.mixpanelToken) {
      const mpScript = document.createElement('script');
      mpScript.async = true;
      mpScript.src = 'https://cdn.mxpnl.com/libs/mixpanel-2-latest.min.js';
      mpScript.onload = function () {
        if (window.mixpanel) {
          window.mixpanel.init(SITE_CONFIG.mixpanelToken);
          window.mixpanel.track('Page View', { page: window.location.pathname });
        }
      };
      document.head.appendChild(mpScript);
    }
  }

  // Real, already-recorded consent from an earlier visit — load right
  // away rather than showing the banner again every single page.
  if (window.hirealienConsent && window.hirealienConsent.hasAnalyticsConsent()) {
    loadTrackers();
  }
  // No decision yet, or consent given just now on this page — either
  // way, the banner (cookie-consent.js) fires this exact event the
  // moment someone clicks Accept, so trackers can start immediately
  // without waiting for a page reload.
  window.addEventListener('hirealien-consent-accepted', loadTrackers);
})();

function trackEvent(eventName, properties) {
  if (window.gtag) window.gtag('event', eventName, properties || {});
  if (window.mixpanel) window.mixpanel.track(eventName, properties || {});
}
