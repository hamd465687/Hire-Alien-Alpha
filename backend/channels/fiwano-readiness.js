/* =====================================================================
   fiwano-readiness.js — "why did my message not get a reply?"
   for a channel connected through Fiwano
   ---------------------------------------------------------------------
   This exists because the Meta version of this check was being shown
   for Fiwano channels, and its advice was not merely useless but
   actively wrong. An owner whose messages were failing was told:

     "This channel has no saved access token. Nothing can be sent or
      received without one. Disconnect the channel here and connect it
      again."

   On this route there IS no access token of ours — Fiwano holds the
   Meta credential, and holding none is the point. Disconnecting and
   reconnecting would have consumed another paid subscription slot and
   fixed nothing. The same screen also explained Meta's App Review and
   Standard Access rules, which do not apply at all when the app being
   used is Fiwano's already-approved one.

   What actually stops a message on this route is a different list, and
   the first item is the one that cost a live deployment every message
   it received: a delivery address that answers with a redirect.
===================================================================== */

const LEVEL = { BLOCKER: 'blocker', WARNING: 'warning', OK: 'ok' };

function finding(level, title, detail, fix) {
  return { level, title, detail, fix: fix || null };
}

/**
 * @param {object} args
 *   channelId        whatsapp | instagram | messenger
 *   secrets          decrypted channel secrets (fiwanoChannelId, secret)
 *   details          the binding's stored details
 *   expectedWebhook  the canonical address Fiwano SHOULD deliver to
 *   canonical        the result of resolving that address
 *   agentOnline      is the AI employee reachable right now
 *   fiwano           the Fiwano client (injectable for tests)
 */
async function check({
  channelId, secrets = {}, details = {}, expectedWebhook, canonical = null,
  agentOnline = false, fiwano = require('./fiwano'),
}) {
  const findings = [];

  /* ------------------------------------------------------------------
     1. THE DELIVERY ADDRESS. The fault that lost every message.
     ------------------------------------------------------------------ */
  const told = details.fiwanoWebhookUrl || null;

  if (canonical && canonical.redirected && canonical.from) {
    findings.push(finding(LEVEL.WARNING,
      'This site answers on two addresses, and one redirects to the other',
      `${canonical.from} redirects to ${canonical.base} (HTTP ${canonical.status || '3xx'}). `
      + 'Fiwano does not follow redirects — and should not, because following one on a signed '
      + 'message would mean re-sending it to a different address. A webhook pointed at the '
      + 'redirecting address receives nothing at all.',
      `Fiwano is now pointed at ${canonical.base}, which answers directly. Nothing for you to do.`));
  }

  if (told && expectedWebhook && told !== expectedWebhook) {
    findings.push(finding(LEVEL.BLOCKER,
      'Fiwano is delivering to the wrong address',
      `It was told to deliver to ${told}, but this site's working address is ${expectedWebhook}. `
      + 'Every message sent to the old address fails and is dropped after about twelve minutes '
      + 'of retries.',
      'Open this page again — the address is corrected automatically. If it keeps coming back, '
      + 'set PUBLIC_BACKEND_URL to this site\'s exact address and redeploy.'));
  } else if (told) {
    findings.push(finding(LEVEL.OK,
      'Fiwano is delivering to the right address',
      `Messages are sent to ${told}.`));
  }

  /* ------------------------------------------------------------------
     1b. DID META REFUSE A REPLY WE ALREADY SENT?
     ------------------------------------------------------------------
     The case that prompted this: the AI answered, the reply went out,
     and Meta rejected it because the business's WhatsApp account was
     locked. The activity log is capped at 300 characters, so the full
     explanation lives here — this is where somebody comes when a
     customer did not get an answer. */
  const failed = details.lastSendFailure;
  if (failed) {
    findings.push(finding(
      failed.terminal ? LEVEL.BLOCKER : LEVEL.WARNING,
      'Meta refused the last reply this AI sent',
      [
        failed.what,
        failed.why ? `Why: ${failed.why}` : null,
        failed.at ? `This happened at ${new Date(failed.at).toLocaleString()}.` : null,
        failed.code ? `Meta's own code for it is ${failed.code}.` : null,
      ].filter(Boolean).join(' '),
      failed.fix));
  }

  /* ------------------------------------------------------------------
     2. DOES FIWANO STILL HAVE THIS CHANNEL?
     ------------------------------------------------------------------ */
  if (!secrets.fiwanoChannelId) {
    findings.push(finding(LEVEL.BLOCKER,
      'This channel has no Fiwano channel id',
      'Without it nothing can be matched to this business.',
      'Disconnect the channel here and connect it again.'));
  } else if (!fiwano.isConfigured()) {
    findings.push(finding(LEVEL.BLOCKER,
      'This site no longer has a Fiwano key',
      'The channel was connected through Fiwano, so without the key it can neither send nor receive.',
      'Restore FIWANO_API_KEY in your hosting environment and redeploy.'));
  } else {
    try {
      const channels = await fiwano.listChannels();
      const mine = (channels || []).find(c => c.channelId === secrets.fiwanoChannelId);
      if (!mine) {
        findings.push(finding(LEVEL.BLOCKER,
          'Fiwano no longer has this channel',
          'The business may have removed permission on Meta, or the subscription slot was released.',
          'Press Connect again for this channel.'));
      } else {
        findings.push(finding(LEVEL.OK,
          'Fiwano still holds this channel',
          `${mine.name || mine.channelId} is connected${mine.status ? ` and ${mine.status}` : ''}.`));
      }
    } catch (err) {
      findings.push(finding(LEVEL.WARNING,
        'Fiwano could not be reached for this check',
        err.message,
        'This is probably their side. The channel itself may be fine — try again shortly.'));
    }
  }

  /* ------------------------------------------------------------------
     3. IS THE AI EMPLOYEE THERE AT ALL?
     The most common cause of silence, and nothing to do with channels.
     ------------------------------------------------------------------ */
  findings.push(agentOnline
    ? finding(LEVEL.OK, 'Your AI employee is connected', 'It can answer messages as they arrive.')
    : finding(LEVEL.BLOCKER,
      'Your AI employee is not connected',
      'Messages can arrive perfectly and still go unanswered, because the AI runs on your own '
      + 'computer and reaches this site through a connection it opens outward.',
      'Open the Hire Alien app on that computer, choose this AI employee and press Start. '
      + 'The app must stay open and the computer awake.'));

  /* ------------------------------------------------------------------
     4. WHAT NO API CAN CONFIRM — stated, not checked.
     ------------------------------------------------------------------ */
  if (channelId === 'instagram' || channelId === 'messenger') {
    findings.push(finding(LEVEL.WARNING,
      'Fiwano must be the Default routing app for this account',
      'Fiwano\'s documentation is explicit: any other app\'s "Take control of conversations" must '
      + 'be off, and nobody should be working these chats from Meta Business Suite, the Page inbox '
      + 'or Meta AI. Otherwise messages arrive and REPLIES FAIL — which looks exactly like the AI '
      + 'ignoring customers.',
      'In Meta Business Suite, check this account\'s messaging settings and make Fiwano the '
      + 'default routing app.'));
  }

  /* The thing an owner most needs to know on this route, because the
     direct-Meta screen says the opposite. */
  findings.push(finding(LEVEL.OK,
    'No Meta App Review is needed on this route',
    'This channel runs through Fiwano\'s own approved Meta app, so Standard Access, Advanced '
    + 'Access and App Review do not apply. Any ordinary phone can message this account.'));

  const blockers = findings.filter(f => f.level === LEVEL.BLOCKER);
  return {
    provider: 'fiwano',
    channel: channelId,
    ready: blockers.length === 0,
    blockers: blockers.length,
    findings,
    deliversTo: told || expectedWebhook || null,
  };
}

module.exports = { check, LEVEL };
