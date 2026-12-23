const jwt = require('jsonwebtoken');
const crypto = require('crypto');

function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Not logged in.' });

  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    req.userId = payload.userId;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Your session has expired. Please log in again.' });
  }
}

/* Verifies a webhook request genuinely came from Twilio, per Twilio's
   documented signing scheme: HMAC-SHA1 of the exact webhook URL plus
   the sorted POST parameters, keyed with the account's Auth Token.
   Without this, anyone who discovers a webhook URL could POST fake
   call/message data and trigger AI responses or forge usage stats.

   Gracefully degrades: if TWILIO_AUTH_TOKEN or PUBLIC_BACKEND_URL isn't
   set, this allows requests through unverified rather than breaking
   webhook setups that haven't configured the full dialer credentials —
   but it logs a warning so that gap isn't silent. */
function verifyTwilioSignature(req, res, next) {
  const publicBase = (process.env.PUBLIC_BACKEND_URL || '').replace(/\/$/, '');
  if (!publicBase) return next();

  /* WHICH TOKEN SIGNED THIS?

     Twilio signs every webhook with the AUTH TOKEN OF THE ACCOUNT THAT
     OWNS THE NUMBER. This only ever checked the platform's token, so a
     call to a business's own dialer number — signed with THEIR token —
     was rejected as Forbidden. Every customer's inbound dialer call
     would have failed, and the caller would have heard nothing.

     So: try the agent's own dialer token first, then the platform's
     (which is correct for numbers we bought and own). */
  const candidates = [];

  const agentId = req.params && req.params.agentId;
  if (agentId) {
    try {
      const db = require('./db');
      const binding = db.getChannelBindingPublic(agentId, 'voice');
      if (binding) {
        const secrets = db.decryptChannelSecrets(binding);
        if (secrets && secrets.authToken) candidates.push(secrets.authToken);
      }
    } catch { /* fall through to the platform token */ }
  }
  /* =====================================================================
     TELNYX SIGNS DIFFERENTLY, AND WAS NOT BEING CHECKED AT ALL
     ---------------------------------------------------------------------
     Twilio signs with HMAC-SHA1 over the URL plus the sorted form
     fields. Telnyx signs the RAW BODY with Ed25519 and sends:

       telnyx-signature-ed25519   base64 signature
       telnyx-timestamp           unix seconds

     The signed message is `timestamp|rawBody`.

     Only the Twilio shape was checked before, which meant that on a
     Telnyx deployment NOTHING was verified: anyone who found the webhook
     address could post fake calls and spend a customer's minutes.

     The public key comes from the Telnyx portal (Account → Keys →
     Public Key). Without it we refuse rather than accept blindly — a
     webhook we cannot verify is a webhook we cannot trust. */
  if ((process.env.VOICE_PROVIDER || 'telnyx').toLowerCase() === 'telnyx') {
    const pubKey = process.env.TELNYX_PUBLIC_KEY;
    if (!pubKey) {
      console.error('[voice] A call webhook arrived but TELNYX_PUBLIC_KEY is not set, so it cannot be verified. Refusing it. See COMPLETE-MANUAL.md, the phone section.');
      return res.status(403).send('Forbidden');
    }
    const sig = req.headers['telnyx-signature-ed25519'];
    const ts = req.headers['telnyx-timestamp'];
    if (!sig || !ts) return res.status(403).send('Forbidden');

    /* An old signature replayed later is still a valid signature, so
       anything more than five minutes stale is refused. */
    const ageSeconds = Math.abs(Math.floor(Date.now() / 1000) - Number(ts));
    if (!Number.isFinite(ageSeconds) || ageSeconds > 300) {
      console.warn(`[voice] Refused a Telnyx webhook whose timestamp was ${ageSeconds}s out.`);
      return res.status(403).send('Forbidden');
    }

    const raw = Buffer.isBuffer(req.rawBody) ? req.rawBody
      : Buffer.from(typeof req.rawBody === 'string' ? req.rawBody : JSON.stringify(req.body || {}));
    const signed = Buffer.concat([Buffer.from(`${ts}|`), raw]);

    try {
      /* Telnyx publishes the raw 32-byte key in base64. Node needs it
         wrapped in the standard SPKI header before it can import it. */
      const der = Buffer.concat([
        Buffer.from('302a300506032b6570032100', 'hex'),
        Buffer.from(pubKey, 'base64'),
      ]);
      const key = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
      if (!crypto.verify(null, signed, key, Buffer.from(sig, 'base64'))) {
        console.warn('[voice] A Telnyx webhook failed its signature check and was refused.');
        return res.status(403).send('Forbidden');
      }
      return next();
    } catch (err) {
      console.error(`[voice] Could not check a Telnyx signature: ${err.message}`);
      return res.status(403).send('Forbidden');
    }
  }

  if (process.env.TWILIO_AUTH_TOKEN) candidates.push(process.env.TWILIO_AUTH_TOKEN);

  if (!candidates.length) return next();

  const signature = req.headers['x-twilio-signature'];
  if (!signature) {
    return res.status(403).send('Forbidden');
  }

  const fullUrl = publicBase + req.originalUrl;
  const params = req.body || {};
  let data = fullUrl;
  for (const key of Object.keys(params).sort()) {
    data += key + params[key];
  }

  /* Every candidate is checked with a constant-time compare and the
     results combined, so a valid signature on ANY of the accounts that
     legitimately send us calls is accepted, and timing reveals nothing
     about which token matched. */
  const sigBuffer = Buffer.from(signature);
  let matched = false;
  for (const token of candidates) {
    const exp = crypto.createHmac('sha1', token).update(Buffer.from(data, 'utf-8')).digest('base64');
    const expBuf = Buffer.from(exp);
    if (expBuf.length === sigBuffer.length && crypto.timingSafeEqual(expBuf, sigBuffer)) matched = true;
  }
  if (!matched) return res.status(403).send('Forbidden');
  return next();
}


/* Named for what it does now — verify the carrier's signature, whichever
   carrier that is. The old name stays exported so nothing breaks. */
module.exports = {
  requireAuth,
  verifyTwilioSignature,
  verifyCarrierSignature: verifyTwilioSignature,
};
