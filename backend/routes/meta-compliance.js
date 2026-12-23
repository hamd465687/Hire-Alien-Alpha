/* =====================================================================
   meta-compliance.js — the two callbacks Meta requires before review
   ---------------------------------------------------------------------
   WHY THIS EXISTS

   The owner's question was the right one: "I cannot enter every customer
   as a tester — the customer messages the business account and the AI
   must reply." Correct. Testers are a way to test; they are not a
   product. The only route to real customers messaging real businesses
   is App Review, which grants Advanced Access.

   Meta will not review an app that cannot answer these two callbacks,
   and neither existed here. Submitting without them is a rejection.

     1. DEAUTHORIZE — Meta calls this when a person removes the app from
        their Facebook or Instagram settings. Without it we keep a dead
        token and keep showing the channel as Connected, and the owner
        is back to "it says connected and no reply comes" — this time
        legitimately, because the customer revoked us and nothing here
        noticed.

     2. DATA DELETION REQUEST — Meta calls this when a person asks for
        their data to be deleted. It must reply with a URL where the
        person can check the status and a confirmation code. This is a
        legal obligation as much as a review requirement.

   HOW META AUTHENTICATES THEM

   Both arrive as a POST carrying a single `signed_request` field:

       <base64url signature>.<base64url payload>

   The signature is HMAC-SHA256 of the raw payload STRING — not of the
   decoded JSON — keyed with the app secret. Verifying it is what stops
   anyone who knows a user id from deleting that user's data or
   disconnecting their channels, so it is verified before anything is
   acted on, and compared in constant time.
===================================================================== */

const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const db = require('../db');

/* Meta posts these as form-encoded, not JSON. */
router.use(express.urlencoded({ extended: false }));

/* ---------------------------------------------------------------------
   PARSING AND VERIFYING A SIGNED REQUEST
--------------------------------------------------------------------- */
function b64urlToBuffer(s) {
  const pad = String(s).replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(pad + '='.repeat((4 - (pad.length % 4)) % 4), 'base64');
}

function parseSignedRequest(signedRequest, appSecret) {
  if (!signedRequest || typeof signedRequest !== 'string') {
    return { ok: false, error: 'No signed_request was sent.' };
  }
  if (!appSecret) {
    /* Refusing is the only safe answer. Accepting unverified requests
       here would let anyone disconnect any business's channels. */
    return { ok: false, error: 'This server has no META_APP_SECRET, so the request cannot be verified.' };
  }

  const dot = signedRequest.indexOf('.');
  if (dot < 1) return { ok: false, error: 'The signed_request is malformed.' };

  const sigPart = signedRequest.slice(0, dot);
  const payloadPart = signedRequest.slice(dot + 1);

  /* The signature covers the payload STRING exactly as sent. Decoding
     first and re-encoding would change the bytes and never match. */
  const expected = crypto.createHmac('sha256', appSecret).update(payloadPart).digest();
  const given = b64urlToBuffer(sigPart);

  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    return { ok: false, error: 'The signature did not match.' };
  }

  let payload;
  try {
    payload = JSON.parse(b64urlToBuffer(payloadPart).toString('utf-8'));
  } catch {
    return { ok: false, error: 'The payload was not valid JSON.' };
  }

  if (payload.algorithm && String(payload.algorithm).toUpperCase() !== 'HMAC-SHA256') {
    return { ok: false, error: `Unexpected algorithm ${payload.algorithm}.` };
  }

  return { ok: true, payload };
}

/* ---------------------------------------------------------------------
   1 — DEAUTHORIZE

   Someone removed the app. Their channels must stop claiming to be
   connected, because a channel that says Connected and cannot receive
   anything is the single most confusing state this product has.
--------------------------------------------------------------------- */
router.post('/deauthorize', async (req, res) => {
  /* Answered immediately and unconditionally. Meta does not read the
     body, and a slow or failing reply here counts against the app. */
  res.status(200).json({ ok: true });

  const parsed = parseSignedRequest(req.body && req.body.signed_request, process.env.META_APP_SECRET);
  if (!parsed.ok) {
    console.warn(`[meta] a deauthorize callback was ignored: ${parsed.error}`);
    return;
  }

  const metaUserId = parsed.payload.user_id;
  if (!metaUserId) {
    console.warn('[meta] a deauthorize callback carried no user id.');
    return;
  }

  try {
    const affected = await db.markMetaChannelsRevoked(String(metaUserId));
    if (!affected.length) {
      console.log(`[meta] deauthorize for ${metaUserId}: nothing here was connected by that account.`);
      return;
    }
    for (const row of affected) {
      await db.logIntegrationEvent(row.agentId, {
        channel: row.channel, provider: 'meta', type: 'revoked', ok: false,
        detail: 'The person who connected this channel has removed the app in their Meta settings, '
          + 'so Meta will no longer deliver messages here. Reconnect the channel to start receiving again.',
      });
    }
    console.log(`[meta] deauthorize for ${metaUserId}: marked ${affected.length} channel(s) as needing reconnection.`);
  } catch (err) {
    console.error(`[meta] could not process a deauthorize callback: ${err.message}`);
  }
});

/* ---------------------------------------------------------------------
   2 — DATA DELETION REQUEST

   Must reply with a status URL and a confirmation code. Meta shows both
   to the person who asked, so the code has to be one we can look up
   later — a random string we forget is worse than useless.
--------------------------------------------------------------------- */
router.post('/data-deletion', async (req, res) => {
  const parsed = parseSignedRequest(req.body && req.body.signed_request, process.env.META_APP_SECRET);

  if (!parsed.ok) {
    console.warn(`[meta] a data deletion request was refused: ${parsed.error}`);
    return res.status(400).json({ error: parsed.error });
  }

  const metaUserId = String(parsed.payload.user_id || '');
  if (!metaUserId) return res.status(400).json({ error: 'No user id was sent.' });

  /* Derived from the user id and this app's secret, so the same person
     asking twice gets the same code, and a code cannot be guessed or
     forged by someone wanting to read another person's status page. */
  const confirmationCode = 'del_' + crypto
    .createHmac('sha256', process.env.META_APP_SECRET)
    .update('deletion:' + metaUserId)
    .digest('hex')
    .slice(0, 20);

  const base = String(process.env.PUBLIC_BACKEND_URL || '').replace(/\/+$/, '');
  const statusUrl = `${base}/data-deletion.html?code=${encodeURIComponent(confirmationCode)}`;

  /* Replied to first: Meta expects this promptly, and the deletion
     itself must not hold up the response. */
  res.status(200).json({ url: statusUrl, confirmation_code: confirmationCode });

  try {
    const result = await db.deleteMetaUserData(metaUserId, confirmationCode);
    console.log(`[meta] data deletion ${confirmationCode} for ${metaUserId}: `
      + `${result.channelsDisconnected} channel(s) disconnected, ${result.conversationsRemoved} conversation(s) removed.`);
  } catch (err) {
    console.error(`[meta] data deletion ${confirmationCode} failed: ${err.message}`);
  }
});

/* The status page reads this, so a person can confirm their request was
   carried out. Public by design — the code is the credential, and it
   cannot be guessed. */
router.get('/data-deletion/status/:code', (req, res) => {
  const record = db.getDeletionRequest(String(req.params.code || ''));
  if (!record) {
    return res.status(404).json({
      found: false,
      message: 'No deletion request was found with that confirmation code.',
    });
  }
  res.json({
    found: true,
    status: record.status,
    requestedAt: record.requestedAt,
    completedAt: record.completedAt || null,
    message: record.status === 'completed'
      ? 'The data connected to this Meta account has been deleted from Hire Alien.'
      : 'This deletion request has been received and is being processed.',
  });
});

module.exports = router;
module.exports._parseSignedRequest = parseSignedRequest;
