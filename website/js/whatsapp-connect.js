/* =====================================================================
   whatsapp-connect.js
   Meta Embedded Signup — one button instead of six manual steps.

   HOW IT WORKS
   Meta's popup does all the work: it asks the customer to log in, pick
   or create their business, and choose a phone number. Meta then creates
   the WhatsApp Business Account and hands back TWO things:

     - a short-lived authorization code, via the Login callback
     - the WABA id and phone number id, via a postMessage event

   Both are needed, and they arrive through different channels, which is
   the part people get wrong. Neither is a token: the code is useless to
   anyone without the app secret, which lives only on the server.
===================================================================== */

let waSdkReady = false;
let waSessionInfo = null;      // { wabaId, phoneNumberId } from postMessage

/* Loads Meta's SDK once, only when someone actually wants to connect —
   there is no reason to load Facebook's script for visitors who never
   touch this. */
function loadFacebookSdk(appId, graphVersion) {
  return new Promise((resolve, reject) => {
    if (waSdkReady) return resolve();
    if (document.getElementById('facebook-jssdk')) return resolve();

    window.fbAsyncInit = function () {
      window.FB.init({ appId, autoLogAppEvents: true, xfbml: false, version: graphVersion || 'v22.0' });
      waSdkReady = true;
      resolve();
    };
    const s = document.createElement('script');
    s.id = 'facebook-jssdk';
    s.src = 'https://connect.facebook.net/en_US/sdk.js';
    s.async = true; s.defer = true; s.crossOrigin = 'anonymous';
    s.onerror = () => reject(new Error('Could not load Facebook. Check your connection or any ad blocker.'));
    document.head.appendChild(s);
    setTimeout(() => { if (!waSdkReady) reject(new Error('Facebook took too long to load.')); }, 15000);
  });
}

/* Meta sends the WhatsApp account details through postMessage rather
   than the login callback. Registered once, before the popup opens,
   because the message can arrive before the callback fires. */
function listenForSessionInfo() {
  if (window.__waListenerAttached) return;
  window.__waListenerAttached = true;

  window.addEventListener('message', (event) => {
    // Only trust messages that genuinely came from Facebook.
    if (!/^https:\/\/www\.facebook\.com$|^https:\/\/web\.facebook\.com$/.test(event.origin)) return;
    try {
      const data = JSON.parse(event.data);
      if (data.type !== 'WA_EMBEDDED_SIGNUP') return;
      if (data.event === 'FINISH' || data.event === 'FINISH_ONLY_WABA') {
        waSessionInfo = {
          wabaId: data.data?.waba_id,
          phoneNumberId: data.data?.phone_number_id,
        };
      } else if (data.event === 'CANCEL') {
        waSessionInfo = { cancelled: true, step: data.data?.current_step };
      }
    } catch { /* not our message */ }
  });
}

async function connectWhatsApp(agentId, { onStatus } = {}) {
  const say = (msg, kind) => { if (typeof onStatus === 'function') onStatus(msg, kind); };

  let cfg;
  try {
    cfg = await api('/agents/whatsapp/config');
  } catch (err) {
    say('Could not check the WhatsApp settings: ' + err.message, 'bad');
    return;
  }

  if (!cfg.configured) {
    /* The customer cannot fix this — it is the operator's setup. Tell
       them something they can act on, and leave the technical detail
       in the server log where the operator will see it. */
    say('WhatsApp is not available on this account yet. Please contact support and we will switch it on for you.', 'bad');
    return;
  }

  say('Opening Meta…');
  listenForSessionInfo();
  waSessionInfo = null;

  try {
    await loadFacebookSdk(cfg.appId, cfg.graphVersion);
  } catch (err) {
    say(err.message, 'bad');
    return;
  }

  window.FB.login((response) => {
    (async () => {
      const code = response?.authResponse?.code;

      if (waSessionInfo?.cancelled) {
        say('You closed the Meta window before finishing' + (waSessionInfo.step ? ` (at: ${waSessionInfo.step})` : '') + '.', 'bad');
        return;
      }
      if (!code) {
        say('Meta did not return an authorization code. Nothing has been changed.', 'bad');
        return;
      }
      if (!waSessionInfo?.wabaId || !waSessionInfo?.phoneNumberId) {
        say('Meta did not send the WhatsApp account details. Try again and complete every step of the popup.', 'bad');
        return;
      }

      say('Finishing the connection…');
      try {
        const result = await api(`/agents/${agentId}/whatsapp/connect`, {
          method: 'POST',
          body: { code, wabaId: waSessionInfo.wabaId, phoneNumberId: waSessionInfo.phoneNumberId },
        });
        say(`Connected — ${result.whatsapp.displayNumber || 'your number'}. ${result.message}`, 'ok');
        document.dispatchEvent(new CustomEvent('whatsapp-connected', { detail: result.whatsapp }));
      } catch (err) {
        say(err.message, 'bad');
      }
    })();
  }, {
    config_id: cfg.configId,
    response_type: 'code',
    override_default_response_type: true,   // gives a code, not a token
    /* =====================================================================
       EMBEDDED SIGNUP VERSION — this is not optional maintenance.

       Meta deprecates v2 on 15 October 2026. After that date, anything
       still on v2 is auto-converted to v4, and integrations using
       only_waba_sharing, marketing_messages_lite or coex BREAK rather
       than degrade.

       The version is declared inside `extras`. Without it the flow
       runs on the old default, so it is set explicitly to v4 — the
       latest, released May 2026.

       sessionInfoVersion is the INTEGER 3, not the string '3'. This is
       the single most reported cause of Embedded Signup appearing to
       work while waba_id and phone_number_id never arrive: FB.login
       returns a code, the WABA selection screens never show, and the
       payload reaching the server has only `code`. A quoted '3' is
       silently ignored.
    ===================================================================== */
    extras: {
      version: 'v4',
      setup: {},
      featureType: '',
      sessionInfoVersion: 3,
    },
  });
}
