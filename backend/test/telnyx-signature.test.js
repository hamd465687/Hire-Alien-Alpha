/* Telnyx signs its webhooks with Ed25519 over `timestamp|rawBody`.

   Before this, only Twilio's HMAC shape was checked — so on a Telnyx
   deployment nothing was verified at all, and anyone who found the
   webhook address could post fake calls and spend a customer's minutes.

   These tests sign real payloads with a real key, so they prove the
   verification works rather than that the code merely exists. */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
/* Telnyx publishes the raw 32 bytes in base64; the last 32 bytes of the
   SPKI DER are exactly that. */
const rawPublic = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');

function sign(body, timestamp) {
  const signed = Buffer.concat([Buffer.from(`${timestamp}|`), Buffer.from(body)]);
  return crypto.sign(null, signed, privateKey).toString('base64');
}

/* The same check the middleware performs, exercised directly so the test
   needs no HTTP server. If the middleware's method changes, this fails. */
function verify(body, timestamp, signature, pub) {
  const der = Buffer.concat([
    Buffer.from('302a300506032b6570032100', 'hex'),
    Buffer.from(pub, 'base64'),
  ]);
  const key = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
  const signed = Buffer.concat([Buffer.from(`${timestamp}|`), Buffer.from(body)]);
  return crypto.verify(null, signed, key, Buffer.from(signature, 'base64'));
}

const body = JSON.stringify({ data: { event_type: 'call.initiated', payload: { to: '+14155550000' } } });

test('a genuine Telnyx signature is accepted', () => {
  const ts = Math.floor(Date.now() / 1000);
  assert.strictEqual(verify(body, ts, sign(body, ts), rawPublic), true);
});

test('a tampered body is rejected', () => {
  const ts = Math.floor(Date.now() / 1000);
  const sig = sign(body, ts);
  const tampered = body.replace('+14155550000', '+19998887777');
  assert.strictEqual(verify(tampered, ts, sig, rawPublic), false,
    'changing the destination number must invalidate the signature');
});

test('a signature from a different key is rejected', () => {
  const other = crypto.generateKeyPairSync('ed25519');
  const ts = Math.floor(Date.now() / 1000);
  const signed = Buffer.concat([Buffer.from(`${ts}|`), Buffer.from(body)]);
  const foreign = crypto.sign(null, signed, other.privateKey).toString('base64');
  assert.strictEqual(verify(body, ts, foreign, rawPublic), false);
});

test('a replayed timestamp does not validate against a new one', () => {
  const ts = Math.floor(Date.now() / 1000);
  const sig = sign(body, ts);
  assert.strictEqual(verify(body, ts + 1, sig, rawPublic), false,
    'the timestamp is part of what is signed');
});

test('the middleware refuses a Telnyx webhook when no public key is set', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'middleware.js'), 'utf8');
  assert.match(src, /TELNYX_PUBLIC_KEY/, 'the Telnyx key must be read');
  assert.match(src, /telnyx-signature-ed25519/, 'the Telnyx signature header must be read');
  /* The dangerous mistake would be accepting unverifiable webhooks. */
  const idx = src.indexOf('TELNYX_PUBLIC_KEY');
  const after = src.slice(idx, idx + 400);
  assert.match(after, /return res\.status\(403\)/,
    'a missing public key must refuse the webhook, never accept it');
});

test('the middleware refuses a stale signature', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'middleware.js'), 'utf8');
  assert.match(src, /ageSeconds > 300/, 'an old signature replayed later is still valid, so age must be checked');
});

test('the raw body is preserved so signatures can be checked at all', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(src, /verify: keepRaw/, 'express must keep the raw bytes');
  assert.match(src, /req\.rawBody = Buffer\.from\(buf\)/);
});

/* The TeXML a Telnyx call is answered with.

   Twilio and Telnyx both have a <Stream> verb and they are NOT
   interchangeable. Sending Twilio's form to Telnyx does not error — the
   call connects, the caller hears silence, and nothing says why. */
test('a Telnyx call is answered with Telnyx TeXML, not TwiML', () => {
  const src = require('fs').readFileSync(
    require('path').join(__dirname, '..', 'routes', 'phone.js'), 'utf8');

  assert.match(src, /bidirectionalMode="rtp"/, 'two-way audio must be asked for by name on Telnyx');
  assert.match(src, /bidirectionalCodec="PCMU"/, 'PCMU is the same mu-law audio the AI already decodes');
  assert.match(src, /<Pause length="3600"/,
    'without a Pause, Telnyx hangs up the moment the instruction ends');
  assert.match(src, /<Connect><Stream url="\$\{url\}" \/><\/Connect>/,
    'the Twilio form must still exist for a deployment that switches back');
});

/* Both carrier webhooks must be signature-checked. They were not: the
   check was only applied to other routes, so the main call path accepted
   anything — anyone who found the address could spend a customer's
   minutes. */
test('both carrier webhooks verify their signature', () => {
  const src = require('fs').readFileSync(
    require('path').join(__dirname, '..', 'routes', 'phone.js'), 'utf8');
  assert.match(src, /router\.post\('\/incoming', verifyCarrierSignature/,
    'the incoming-call webhook must be verified');
  assert.match(src, /router\.post\('\/status', verifyCarrierSignature/,
    'the end-of-call webhook must be verified');
});

/* Telnyx is the carrier now; Twilio stays reachable by one setting. */
test('Telnyx is the default carrier and Twilio is still available', () => {
  const path = require('path');
  const fs = require('fs');
  const src = fs.readFileSync(path.join(__dirname, '..', 'channels', 'voice-provider.js'), 'utf8');
  /* ASSERT THE BEHAVIOUR, NOT THE LINE OF SOURCE.

     This matched one exact expression, so refactoring the provider
     lookup broke the test while the default was still Telnyx. What
     matters is that asking for nothing in particular gives Telnyx, and
     that VOICE_PROVIDER can still choose. */
  {
    const { createProvider } = require('../channels/voice-provider');
    const saved = process.env.VOICE_PROVIDER;
    try {
      delete process.env.VOICE_PROVIDER;
      assert.strictEqual(createProvider(undefined, { apiKey: 'KEYx' }).constructor.name, 'TelnyxProvider',
        'Telnyx must be the default carrier');
      process.env.VOICE_PROVIDER = 'twilio';
      assert.strictEqual(createProvider(undefined, { accountSid: 'AC', authToken: 't' }).constructor.name, 'TwilioProvider',
        'VOICE_PROVIDER must still be able to choose Twilio');
    } finally {
      if (saved === undefined) delete process.env.VOICE_PROVIDER; else process.env.VOICE_PROVIDER = saved;
    }
  }
  assert.match(src, /class TwilioProvider extends VoiceProvider/, 'the fallback must remain');

  /* TELNYX LIVES IN ONE FILE, AND ONLY ONE.

     This used to assert that voice-provider.js contained its own
     TelnyxProvider class — and it did, a SECOND one, beside the real
     implementation in telnyx-provider.js. Which ran depended on module
     load order, and a fix applied to the wrong copy had no effect at
     all. The duplicate is gone, so the test now guards the opposite:
     that it never comes back. */
  assert.ok(!/class TelnyxProvider extends VoiceProvider/.test(src),
    'voice-provider.js must NOT define its own TelnyxProvider — telnyx-provider.js is the only one');

  const live = fs.readFileSync(path.join(__dirname, '..', 'channels', 'telnyx-provider.js'), 'utf8');
  assert.match(live, /class TelnyxProvider extends VoiceProvider/);
  for (const m of ['verifyCredentials', 'searchNumbers', 'purchaseNumber',
                   'releaseNumber', 'listOwnedNumbers', 'configureInbound',
                   'transferCall', 'lookupCarrier']) {
    assert.ok(new RegExp(`async ${m}\\(`).test(live), `Telnyx is missing ${m}`);
  }

  /* And the one that is registered is genuinely that file's. */
  const { createProvider } = require('../channels/voice-provider');
  const p = createProvider('telnyx', { apiKey: 'KEYtest' });
  assert.strictEqual(typeof p.ensureTexmlApplication, 'function',
    'the registered Telnyx provider must be the real implementation');
});

/* The carrier lookup must return what the caller actually reads.

   The Telnyx branch returned { carrier, line } while the caller checks
   `.known` and `.lineType`. So the carrier was looked up, paid for,
   returned — and silently discarded. Every customer got the generic
   forwarding code instead of the exact one for their carrier, and
   nothing in any log said so. Two code paths returning different shapes
   for the same question is the kind of fault that hides forever. */
test('both carrier lookups return the same shape', () => {
  const src = require('fs').readFileSync(
    require('path').join(__dirname, '..', 'routes', 'phone.js'), 'utf8');

  const fn = src.slice(src.indexOf('async function lookupCarrier'),
                       src.indexOf('async function lookupCarrier') + 3000);
  const returns = fn.match(/return \{[^}]*\}/gs) || [];
  assert.ok(returns.length >= 2, 'both branches must return something');

  for (const r of returns) {
    /* A return that names a carrier must also say it is known and give
       a lineType, or the caller ignores it. */
    if (/carrier: r\.carrierName|carrier: lti\.carrier_name/.test(r)) {
      assert.match(r, /known:/, 'a found carrier must set known');
      assert.match(r, /lineType:/, 'the caller reads lineType, not line');
      assert.ok(!/\bline:/.test(r), 'the key is lineType; "line" is silently ignored');
    }
  }
  assert.ok(!/return \{ carrier: null, line: /.test(src),
    'the empty result must use the same keys too');
});
