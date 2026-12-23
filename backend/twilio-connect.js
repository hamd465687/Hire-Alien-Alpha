/* =====================================================================
   twilio-connect.js
   Twilio Connect — the authorise-with-a-button path for customers who
   already hold a Twilio account.

   HOW IT DIFFERS FROM META'S EMBEDDED SIGNUP
   Meta's flow CREATES a WhatsApp account for someone who has none.
   Twilio Connect cannot do that: it only authorises an account that
   already exists. Nobody can be given a phone number by an OAuth
   screen, because a number is a purchase from a carrier, not a
   permission. So this helps the customer who already has Twilio, and
   the manual paste path remains for everyone else. Pretending
   otherwise would set someone up to fail.

   WHAT THE FLOW DOES
   The customer is sent to Twilio, approves access, and Twilio returns
   an AccountSid for their account. We then operate their numbers using
   OUR auth token against THEIR account sid — which is how Twilio
   Connect works, and why the customer never hands over a password.
===================================================================== */

const crypto = require('crypto');

function isConfigured() {
  return !!(process.env.TWILIO_CONNECT_APP_SID && process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN);
}

/* Builds the URL the customer is sent to. The `state` is a signed,
   time-limited value so a returning request can be proved to belong to
   the person who started it — without it, anyone could replay the
   callback and attach their Twilio account to someone else's agent. */
function buildAuthorizeUrl({ agentId, userId }) {
  if (!isConfigured()) throw new Error('Twilio Connect is not configured on this server.');
  const state = signState({ agentId, userId });
  const url = new URL('https://www.twilio.com/authorize/' + process.env.TWILIO_CONNECT_APP_SID);
  url.searchParams.set('state', state);
  return url.toString();
}

function stateSecret() {
  return process.env.JWT_SECRET || '';
}

function signState(payload) {
  const body = Buffer.from(JSON.stringify({ ...payload, at: Date.now() })).toString('base64url');
  const sig = crypto.createHmac('sha256', stateSecret()).update(body).digest('base64url');
  return `${body}.${sig}`;
}

/* Returns the payload if the state is genuine and recent, else null. */
function verifyState(state) {
  if (!state || !stateSecret()) return null;
  const [body, sig] = String(state).split('.');
  if (!body || !sig) return null;
  const expected = crypto.createHmac('sha256', stateSecret()).update(body).digest('base64url');
  const a = Buffer.from(sig); const b = Buffer.from(expected);
  if (a.length !== b.length) return null;
  if (!crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    // Fifteen minutes is long enough to approve a screen, short enough
    // that a leaked link in a browser history is not useful later.
    if (Date.now() - payload.at > 15 * 60 * 1000) return null;
    return payload;
  } catch {
    return null;
  }
}

/* Confirms the returned AccountSid is real and reachable with our
   credentials, rather than trusting whatever landed in the query
   string. */
async function verifyConnectedAccount(accountSid) {
  const base = process.env.TWILIO_API_BASE || 'https://api.twilio.com';
  const auth = Buffer.from(`${process.env.TWILIO_ACCOUNT_SID}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64');
  const res = await fetch(`${base}/2010-04-01/Accounts/${accountSid}.json`, {
    headers: { Authorization: `Basic ${auth}` },
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.message || `Twilio would not confirm that account (${res.status}).`);
  }
  return { accountSid, friendlyName: data.friendly_name, status: data.status };
}

/* Lists the connected account's numbers, operated through Connect. */
async function listNumbers(accountSid) {
  const base = process.env.TWILIO_API_BASE || 'https://api.twilio.com';
  const auth = Buffer.from(`${process.env.TWILIO_ACCOUNT_SID}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64');
  const res = await fetch(`${base}/2010-04-01/Accounts/${accountSid}/IncomingPhoneNumbers.json?PageSize=50`, {
    headers: { Authorization: `Basic ${auth}` },
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || `Could not read that account's numbers (${res.status}).`);
  return (data.incoming_phone_numbers || []).map(n => ({
    sid: n.sid,
    number: n.phone_number,
    friendlyName: n.friendly_name,
    voice: !!(n.capabilities && n.capabilities.voice),
    sms: !!(n.capabilities && n.capabilities.sms),
  }));
}

/* Points one of their numbers at the agent, through Twilio's API. */
async function configureNumber(accountSid, numberSid, { voiceUrl, smsUrl }) {
  const base = process.env.TWILIO_API_BASE || 'https://api.twilio.com';
  const auth = Buffer.from(`${process.env.TWILIO_ACCOUNT_SID}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64');
  const form = new URLSearchParams();
  if (voiceUrl) { form.set('VoiceUrl', voiceUrl); form.set('VoiceMethod', 'POST'); }
  if (smsUrl) { form.set('SmsUrl', smsUrl); form.set('SmsMethod', 'POST'); }
  if (![...form.keys()].length) throw new Error('Nothing to configure.');

  const res = await fetch(`${base}/2010-04-01/Accounts/${accountSid}/IncomingPhoneNumbers/${numberSid}.json`, {
    method: 'POST',
    headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || `Twilio refused the change (${res.status}).`);
  return { number: data.phone_number, voiceUrl: data.voice_url, smsUrl: data.sms_url };
}

/* Searches for numbers a customer could buy, in their own country.
   Voice-capable only — a number that cannot take a call is useless for
   a dialer, and offering one would waste the customer's money. */
async function searchAvailableNumbers(accountSid, { country = 'US', areaCode, contains } = {}) {
  const base = process.env.TWILIO_API_BASE || 'https://api.twilio.com';
  const auth = Buffer.from(`${process.env.TWILIO_ACCOUNT_SID}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64');
  const url = new URL(`${base}/2010-04-01/Accounts/${accountSid}/AvailablePhoneNumbers/${encodeURIComponent(country)}/Local.json`);
  url.searchParams.set('VoiceEnabled', 'true');
  url.searchParams.set('PageSize', '20');
  if (areaCode) url.searchParams.set('AreaCode', String(areaCode).replace(/\D/g, ''));
  if (contains) url.searchParams.set('Contains', String(contains).replace(/[^\d*]/g, ''));

  const res = await fetch(url.toString(), { headers: { Authorization: `Basic ${auth}` }, signal: AbortSignal.timeout(20000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data.message || `Twilio replied ${res.status}.`;
    if (/not.*available|21452/i.test(msg)) {
      throw new Error(`Twilio has no local numbers available in ${country} right now. Try another country.`);
    }
    throw new Error(msg);
  }
  return (data.available_phone_numbers || []).map(n => ({
    number: n.phone_number,
    friendlyName: n.friendly_name,
    locality: n.locality || null,
    region: n.region || null,
    voice: !!(n.capabilities && n.capabilities.voice),
    sms: !!(n.capabilities && n.capabilities.SMS || n.capabilities?.sms),
  }));
}

/* Buys one. This SPENDS THE CUSTOMER'S MONEY, so it is deliberately a
   separate, explicit call — never a side effect of searching. */
async function purchaseNumber(accountSid, phoneNumber, { voiceUrl, smsUrl, friendlyName } = {}) {
  const base = process.env.TWILIO_API_BASE || 'https://api.twilio.com';
  const auth = Buffer.from(`${process.env.TWILIO_ACCOUNT_SID}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64');
  const form = new URLSearchParams({ PhoneNumber: phoneNumber });
  if (voiceUrl) { form.set('VoiceUrl', voiceUrl); form.set('VoiceMethod', 'POST'); }
  if (smsUrl) { form.set('SmsUrl', smsUrl); form.set('SmsMethod', 'POST'); }
  if (friendlyName) form.set('FriendlyName', friendlyName.slice(0, 64));

  const res = await fetch(`${base}/2010-04-01/Accounts/${accountSid}/IncomingPhoneNumbers.json`, {
    method: 'POST',
    headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
    signal: AbortSignal.timeout(25000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data.message || `Twilio refused the purchase (${res.status}).`;
    if (/address|21649|bundle|regulator/i.test(msg)) {
      throw new Error(msg + ' — this country requires address or identity documents before it will sell a number. Add them in your Twilio console, then try again.');
    }
    if (/balance|funds|21404/i.test(msg)) {
      throw new Error('Your Twilio account does not have enough balance to buy this number.');
    }
    throw new Error(msg);
  }
  return { sid: data.sid, number: data.phone_number, voiceUrl: data.voice_url };
}

module.exports = {
  isConfigured, buildAuthorizeUrl, signState, verifyState,
  verifyConnectedAccount, listNumbers, configureNumber,
  searchAvailableNumbers, purchaseNumber,
};
