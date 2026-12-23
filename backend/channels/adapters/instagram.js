const MetaMessagingAdapter = require('./_meta-messaging');

class InstagramAdapter extends MetaMessagingAdapter {
  static get id() { return 'instagram'; }
  static get label() { return 'Instagram DMs'; }
  static get icon() { return '📷'; }
  static get webhookObject() { return 'instagram'; }
  static get description() {
    return 'Answer direct messages sent to your Instagram business account.';
  }
  static get capabilities() { return { text: true, voice: false, actions: false }; }
  /* =====================================================================
     THE INSTRUCTIONS ARE THE FEATURE, HERE
     ---------------------------------------------------------------------
     THE OWNER'S INSTRUCTION: remove the Facebook Page dependency.

     The steps below used to have TWO of five about Facebook: connect a
     Page, then log in with the Facebook account that owns it. That was
     accurate, and it was also where every support conversation started
     — the Page link lives in a settings screen on a third product, and
     one owner was told repeatedly to switch their Instagram account to
     Professional when it already was.

     With Instagram Login the whole middle of this disappears. Written
     from whichever route this deployment actually uses, so the
     instructions cannot describe a flow the server will not run — the
     two getting out of step is how an owner ends up following steps
     that do not match the screen in front of them.
  ===================================================================== */
  static get setup() {
    let viaInstagramLogin = false;
    try { viaInstagramLogin = require('../instagram-login').configured(); } catch { /* not built */ }

    if (viaInstagramLogin) {
      return {
        difficulty: 'one button',
        minutes: 2,
        needsApproval: true,
        approvalNote: 'Your Instagram account needs to be a Professional account — Business or '
          + 'Creator. That is free and reversible, and NO Facebook Page is needed.',
        steps: [
          'On your phone, open Instagram → Settings → Account type and tools → Switch to professional account. It is free and reversible.',
          'Come back here and press Connect Instagram.',
          'Sign in on Instagram\'s own screen and leave both permissions switched on.',
          'That is it. Direct messages to your Instagram will start reaching your AI employee.',
        ],
      };
    }

    return {
      difficulty: 'one button, if your account is set up right',
      minutes: 5,
      needsApproval: true,
      approvalNote: 'Your Instagram account must be a Professional account and connected to a Facebook Page. Both are free to switch on inside Instagram.',
      steps: [
        'On your phone, open Instagram → Settings → Account type → switch to a Professional account. It is free and reversible.',
        'Still in Instagram: Settings → Business tools → connect your Facebook Page. If you have no Page, Instagram will make one.',
        'Come back here and press Connect Instagram.',
        'Log in with the Facebook account that owns that Page and approve access.',
        'That is it. Messages to your Instagram will start reaching your AI employee.',
      ],
    };
  }
}
module.exports = InstagramAdapter;
