/* =====================================================================
   cookie-consent.js
   A real consent banner — not cosmetic. Analytics (analytics.js) only
   ever loads GA4/Mixpanel after this records genuine acceptance, which
   is what makes loading those trackers unconditionally on every visit
   a real compliance problem in the first place. Declining is a first-
   class choice, not a dead-end: it's remembered exactly the same way
   acceptance is, so the banner doesn't nag on every page.

   Storage note: remembering *which choice someone made* is itself
   normally treated as "strictly necessary" storage under ePrivacy/GDPR
   guidance (the same category as a shopping cart), since without it
   the banner would have to reappear on every single page — the thing
   consent banners exist to prevent.
===================================================================== */

(function () {
  const CONSENT_KEY = 'hirealien_cookie_consent'; // 'accepted' | 'declined'

  function getConsent() {
    try { return localStorage.getItem(CONSENT_KEY); } catch { return null; }
  }
  function setConsent(value) {
    try { localStorage.setItem(CONSENT_KEY, value); } catch { /* private browsing etc. — banner just reappears next visit */ }
  }

  window.hirealienConsent = {
    hasAnalyticsConsent: () => getConsent() === 'accepted',
    getChoice: getConsent,
  };

  function injectStyles() {
    const style = document.createElement('style');
    style.textContent = `
      #cookie-consent-banner {
        position: fixed; left: 0; right: 0; bottom: 0; z-index: 999998;
        background: #04180F; border-top: 1px solid #124634;
        padding: 18px 24px; display: flex; align-items: center; justify-content: center;
        gap: 20px; flex-wrap: wrap; font-family: 'Manrope', sans-serif;
        animation: cookie-banner-in 0.4s ease-out;
      }
      @keyframes cookie-banner-in { from { transform: translateY(100%); } to { transform: translateY(0); } }
      #cookie-consent-banner p {
        margin: 0; color: #A8C8BC; font-size: 0.85rem; line-height: 1.5; max-width: 640px;
      }
      #cookie-consent-banner a { color: #3DFFD0; }
      #cookie-consent-banner .cookie-actions { display: flex; gap: 10px; flex-shrink: 0; }
      #cookie-consent-banner button {
        font-family: 'Manrope', sans-serif; font-weight: 700; font-size: 0.85rem;
        padding: 9px 18px; border-radius: 8px; cursor: pointer; border: 1px solid transparent;
      }
      #cookie-consent-banner #cookie-accept-btn { background: linear-gradient(135deg, #3DFFD0, #10B981); color: #02100C; }
      #cookie-consent-banner #cookie-decline-btn { background: rgba(61,255,208,0.06); border-color: #124634; color: #EAFFF6; }
      @media (max-width: 640px) { #cookie-consent-banner { flex-direction: column; text-align: center; } }
      @media (prefers-reduced-motion: reduce) { #cookie-consent-banner { animation: none; } }
    `;
    document.head.appendChild(style);
  }

  function showBanner() {
    injectStyles();
    const banner = document.createElement('div');
    banner.id = 'cookie-consent-banner';
    banner.innerHTML = `
      <p>We use optional analytics cookies to understand site traffic. Your account, your documents, and your AI employee's conversations are never affected either way — those never leave your own computer regardless of this choice. <a href="privacy.html">Privacy Policy</a></p>
      <div class="cookie-actions">
        <button id="cookie-decline-btn">Decline</button>
        <button id="cookie-accept-btn">Accept</button>
      </div>
    `;
    document.body.appendChild(banner);

    document.getElementById('cookie-accept-btn').addEventListener('click', () => {
      setConsent('accepted');
      banner.remove();
      window.dispatchEvent(new Event('hirealien-consent-accepted'));
    });
    document.getElementById('cookie-decline-btn').addEventListener('click', () => {
      setConsent('declined');
      banner.remove();
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    if (getConsent() !== null) return; // already decided — nothing to show

    // The CEO message used to be a one-time popup that this banner had
    // to queue behind. It is now a permanent strip at the top of the
    // page instead, so there is nothing to wait for.
    showBanner();
  });
})();
