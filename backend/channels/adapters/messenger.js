const MetaMessagingAdapter = require('./_meta-messaging');

class MessengerAdapter extends MetaMessagingAdapter {
  static get id() { return 'messenger'; }
  static get label() { return 'Facebook Messenger'; }
  static get icon() { return '💬'; }
  static get webhookObject() { return 'page'; }
  static get description() {
    return 'Answer messages sent to your Facebook Page.';
  }
  static get capabilities() { return { text: true, voice: false, actions: false }; }
  static get setup() {
    return {
      difficulty: 'one button',
      minutes: 3,
      needsApproval: true,
      approvalNote: 'You need a Facebook Page for your business. Creating one is free and takes a couple of minutes.',
      steps: [
        'Make sure your business has a Facebook Page. If not, create one at facebook.com/pages/create — it is free.',
        'Press Connect Messenger below.',
        'Log in with the Facebook account that manages that Page.',
        'Choose the Page and approve access.',
        'Done. Messages to your Page now reach your AI employee.',
      ],
    };
  }
}
module.exports = MessengerAdapter;
