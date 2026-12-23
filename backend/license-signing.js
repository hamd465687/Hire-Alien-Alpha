/* =====================================================================
   license-signing.js
   Cryptographically signs licence verdicts with Ed25519.

   WHY THIS EXISTS — two real attacks it closes:

   1. FAKE LICENCE SERVER. Without signing, anyone can point the app's
      platform_api_base at a local server of their own that answers
      every licence check with {"licensed": true}. The app has no way
      to tell that response from a genuine one. With signing, a forged
      response has no valid signature and is rejected — an attacker
      would need the private key, which never leaves your server.

   2. CACHE TAMPERING. The app caches the last verdict so it survives
      brief internet outages. Without signing, that cache is just a
      JSON file on disk that anyone can edit to say "licensed": true
      with a far-future date. With signing, an edited cache fails
      verification immediately.

   Ed25519 is the current standard for this (it's what Keygen and
   LicenseSeat use). Node has supported it natively since v12, so this
   needs no third-party dependency.

   SETUP: run `npm run generate-license-keys` in this folder. It prints
   a private key for backend/.env and a public key to paste into the
   desktop app. If no keypair is configured the server still works, but
   it says so loudly at boot and issues UNSIGNED verdicts, which the
   app will treat as untrusted.
===================================================================== */

const crypto = require('crypto');

function getPrivateKey() {
  const raw = process.env.LICENSE_PRIVATE_KEY;
  if (!raw) return null;
  try {
    // Stored base64-encoded so it survives a single-line .env entry.
    const pem = Buffer.from(raw, 'base64').toString('utf-8');
    return crypto.createPrivateKey(pem);
  } catch (err) {
    console.error('[license-signing] LICENSE_PRIVATE_KEY is set but could not be parsed:', err.message);
    return null;
  }
}

function isConfigured() {
  return !!getPrivateKey();
}

/* Produces a tamper-proof licence verdict.

   The signature covers the EXACT bytes of the payload string, and the
   app verifies against those same bytes — so changing even one
   character of the payload invalidates it.

   The payload deliberately includes:
     - agentId    so a licence for one agent can't be replayed for another
     - machineId  so a valid licence copied to a second computer is rejected
     - issuedAt   so an old verdict can't be replayed forever
     - expiresAt  a hard stop even if the app never reaches us again  */
function signLicense(verdict, { agentId, machineId }) {
  const key = getPrivateKey();

  const payloadObj = {
    ...verdict,
    agentId,
    machineId: machineId || null,
    issuedAt: new Date().toISOString(),
    // Hard expiry on the signed verdict itself. Even a perfectly valid
    // signature stops being accepted after this, which is what stops
    // someone keeping one good response forever.
    expiresAt: new Date(Date.now() + (verdict.offlineGraceDays || 7) * 24 * 60 * 60 * 1000).toISOString(),
  };

  const payload = Buffer.from(JSON.stringify(payloadObj)).toString('base64');

  if (!key) {
    // Unsigned mode — works for local testing, but the app is told
    // plainly that this verdict carries no proof of origin.
    return { alg: 'none', payload, signature: null, unsigned: true };
  }

  const signature = crypto.sign(null, Buffer.from(payload, 'utf-8'), key).toString('base64');
  return { alg: 'base64+ed25519', payload, signature };
}

/* Used by the key-generation script and by tests. */
function generateKeypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    privateKeyBase64: Buffer.from(privateKey.export({ type: 'pkcs8', format: 'pem' })).toString('base64'),
    publicKeyBase64: Buffer.from(publicKey.export({ type: 'spki', format: 'pem' })).toString('base64'),
  };
}

module.exports = { signLicense, isConfigured, generateKeypair };
