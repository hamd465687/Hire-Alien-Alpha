/* =====================================================================
   voice-provider.js — telephony behind one interface
   ---------------------------------------------------------------------
   The specification is explicit: do not build telecom infrastructure,
   and the rest of the application must only ever see VoiceProvider.
   Swapping Twilio for Telnyx should be a new file here and a changed
   environment variable — nothing else.

   TWO THINGS THIS REFUSES TO FAKE
     1. Number availability. Only numbers the provider actually returned
        are shown. A country with no inventory says so plainly rather
        than showing a plausible-looking list that fails at checkout.
     2. Carrier support. Not every carrier has an API. Claiming
        otherwise sends someone down a path that cannot work.

   Buying a number SPENDS THE CUSTOMER'S MONEY, so purchase is always a
   separate deliberate call and never a side effect of searching.
===================================================================== */

class VoiceProvider {
  constructor(credentials = {}) {
    if (new.target === VoiceProvider) {
      throw new Error('VoiceProvider is an interface. Use a provider that implements it.');
    }
    this.credentials = credentials;
    VoiceProvider.assertComplete(new.target);
  }

  /* Checked against the PROTOTYPE CHAIN, not the instance.
     Checking `typeof this[m]` looked right and passed everything: the
     base class defines every method as a stub that throws, so an
     incomplete provider inherited those stubs and appeared complete —
     then failed at runtime with "not implemented" in front of a
     customer. This compares each method against the base to prove it
     was actually overridden. */
  static assertComplete(Cls) {
    for (const m of VoiceProvider.REQUIRED) {
      if (typeof Cls.prototype[m] !== 'function' || Cls.prototype[m] === VoiceProvider.prototype[m]) {
        throw new Error(`${Cls.name} does not implement ${m}() — every voice provider must.`);
      }
    }
  }

  static get id() { throw new Error('A provider must declare a static id.'); }
  static get label() { return this.id; }

  async verifyCredentials() { throw new Error('not implemented'); }
  async searchNumbers() { throw new Error('not implemented'); }
  async purchaseNumber() { throw new Error('not implemented'); }
  async releaseNumber() { throw new Error('not implemented'); }
  async listOwnedNumbers() { throw new Error('not implemented'); }
  async configureInbound() { throw new Error('not implemented'); }
  async transferCall() { throw new Error('not implemented'); }
}

VoiceProvider.REQUIRED = [
  'verifyCredentials', 'searchNumbers', 'purchaseNumber', 'releaseNumber',
  'listOwnedNumbers', 'configureInbound', 'transferCall',
];

/* ===================================================================== */

class TwilioProvider extends VoiceProvider {
  static get id() { return 'twilio'; }
  static get label() { return 'Twilio'; }

  base() { return process.env.TWILIO_API_BASE || 'https://api.twilio.com'; }

  auth() {
    const sid = this.credentials.accountSid;
    const token = this.credentials.authToken;
    return Buffer.from(`${sid}:${token}`).toString('base64');
  }

  async call(path, { method = 'GET', form } = {}) {
    const res = await fetch(`${this.base()}/2010-04-01/Accounts/${this.credentials.accountSid}${path}`, {
      method,
      headers: {
        Authorization: `Basic ${this.auth()}`,
        ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      },
      body: form ? form.toString() : undefined,
      signal: AbortSignal.timeout(20000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.message || `Twilio replied ${res.status}.`);
      err.status = res.status;
      err.code = data.code;
      throw err;
    }
    return data;
  }

  async verifyCredentials() {
    const { accountSid, authToken } = this.credentials;
    if (!accountSid || !authToken) return { ok: false, error: 'Enter your Twilio Account SID and Auth Token.' };
    if (!/^AC[0-9a-fA-F]{32}$/.test(accountSid)) {
      return { ok: false, error: 'That Account SID looks wrong — it should start with AC and be 34 characters long.' };
    }
    try {
      const d = await this.call('.json');
      return { ok: true, details: { account: d.friendly_name, status: d.status, type: d.type } };
    } catch (err) {
      if (err.status === 401) {
        return { ok: false, error: 'Twilio rejected those details. Check you copied the Auth Token, not an API key.' };
      }
      return { ok: false, error: err.message };
    }
  }

  /**
   * @param {object} p
   *   p.country  ISO-2, e.g. 'US', 'GB', 'AE'
   *   p.type     'local' | 'mobile' | 'tollfree'
   *   p.areaCode digits, where the country supports it
   */
  async searchNumbers({ country = 'US', type = 'local', areaCode, contains } = {}) {
    const KIND = { local: 'Local', mobile: 'Mobile', tollfree: 'TollFree' };
    const kind = KIND[String(type).toLowerCase()] || 'Local';
    const cc = String(country).toUpperCase();
    if (!/^[A-Z]{2}$/.test(cc)) throw new Error('Choose a country.');

    const qs = new URLSearchParams({ VoiceEnabled: 'true', PageSize: '20' });
    if (areaCode) qs.set('AreaCode', String(areaCode).replace(/\D/g, ''));
    if (contains) qs.set('Contains', String(contains).replace(/[^\d*]/g, ''));

    try {
      const d = await this.call(`/AvailablePhoneNumbers/${cc}/${kind}.json?${qs}`);
      const numbers = (d.available_phone_numbers || []).map(n => ({
        number: n.phone_number,
        friendlyName: n.friendly_name,
        locality: n.locality || null,
        region: n.region || null,
        country: cc,
        type,
        capabilities: {
          voice: !!(n.capabilities && n.capabilities.voice),
          sms: !!(n.capabilities && (n.capabilities.SMS || n.capabilities.sms)),
        },
        /* Twilio does not return a price on this endpoint, and inventing
           one would be worse than showing none. */
        monthlyPrice: null,
      }));
      return { ok: true, numbers, country: cc, type };
    } catch (err) {
      /* 21452 is Twilio's "no numbers available in this region". The
         specification says to tell the truth here rather than fake
         availability. */
      if (err.code === 21452 || /not.*available|no.*numbers/i.test(err.message)) {
        return {
          ok: true, numbers: [], country: cc, type,
          unavailable: true,
          message: `Phone numbers are currently unavailable for ${cc}${type !== 'local' ? ' (' + type + ')' : ''}. Try another country or number type.`,
        };
      }
      if (/not.*supported|invalid.*country/i.test(err.message)) {
        return { ok: true, numbers: [], country: cc, unavailable: true, message: `We cannot provide numbers in ${cc} yet.` };
      }
      throw err;
    }
  }

  async purchaseNumber(phoneNumber, { voiceUrl, friendlyName } = {}) {
    if (!/^\+\d{8,15}$/.test(String(phoneNumber))) {
      throw new Error('That does not look like a phone number.');
    }
    const form = new URLSearchParams({ PhoneNumber: phoneNumber });
    if (voiceUrl) {
      form.set('VoiceUrl', voiceUrl); form.set('VoiceMethod', 'POST');
      /* Twilio tells us how long each call lasted ONLY if asked. Without
         this, plan minutes would never move: every business would have
         500 minutes left forever, and the owner would have no idea who
         was using the phone. Same host as the voice URL. */
      form.set('StatusCallback', voiceUrl.replace(/\/incoming.*$/, '/status'));
      form.set('StatusCallbackMethod', 'POST');
    }
    if (friendlyName) form.set('FriendlyName', String(friendlyName).slice(0, 64));

    try {
      const d = await this.call('/IncomingPhoneNumbers.json', { method: 'POST', form });
      return {
        ok: true,
        providerNumberId: d.sid,
        number: d.phone_number,
        voiceUrl: d.voice_url || null,
      };
    } catch (err) {
      const m = err.message || '';
      if (/address|21649|bundle|regulator|document/i.test(m)) {
        throw new Error(m + ' — this country requires address or identity documents before a number can be sold. Add them in your Twilio console, then try again.');
      }
      if (/balance|funds|21404/i.test(m)) {
        throw new Error('Your Twilio account does not have enough balance to buy this number.');
      }
      if (/21422|no longer available|not available/i.test(m)) {
        throw new Error('Someone else bought that number moments ago. Search again and pick another.');
      }
      throw err;
    }
  }

  async releaseNumber(providerNumberId) {
    const res = await fetch(`${this.base()}/2010-04-01/Accounts/${this.credentials.accountSid}/IncomingPhoneNumbers/${providerNumberId}.json`, {
      method: 'DELETE',
      headers: { Authorization: `Basic ${this.auth()}` },
      signal: AbortSignal.timeout(20000),
    });
    // 404 means it is already gone, which is the outcome we wanted.
    if (!res.ok && res.status !== 404) throw new Error(`Twilio would not release that number (${res.status}).`);
    return { ok: true };
  }

  async listOwnedNumbers() {
    const d = await this.call('/IncomingPhoneNumbers.json?PageSize=50');
    return {
      ok: true,
      numbers: (d.incoming_phone_numbers || []).map(n => ({
        providerNumberId: n.sid,
        number: n.phone_number,
        friendlyName: n.friendly_name,
        voiceUrl: n.voice_url || null,
        capabilities: { voice: !!n.capabilities?.voice, sms: !!n.capabilities?.sms },
      })),
    };
  }

  async configureInbound(providerNumberId, webhookUrl) {
    if (!webhookUrl) throw new Error('No address to send calls to.');
    const form = new URLSearchParams({
      VoiceUrl: webhookUrl, VoiceMethod: 'POST',
      StatusCallback: webhookUrl.replace(/\/incoming.*$/, '/status'), StatusCallbackMethod: 'POST',
    });
    const d = await this.call(`/IncomingPhoneNumbers/${providerNumberId}.json`, { method: 'POST', form });
    return { ok: true, number: d.phone_number, voiceUrl: d.voice_url };
  }

  async transferCall(callId, destination) {
    const twiml = `<?xml version="1.0" encoding="UTF-8"?><Response><Dial>${String(destination).replace(/[<>&]/g, '')}</Dial></Response>`;
    const form = new URLSearchParams({ Twiml: twiml });
    await this.call(`/Calls/${callId}.json`, { method: 'POST', form });
    return { ok: true, transferredTo: destination };
  }
}

/* ===================================================================== */

/* =====================================================================
   TELNYX
   ---------------------------------------------------------------------
   The phone carrier. Roughly 35% cheaper than Twilio for the inbound
   calls this product makes, and it runs its own network rather than
   renting one.

   Two things differ from Twilio and both cost real money if missed:

   1. TELNYX BILLS IN TWO PARTS. The headline "$0.002 a minute" is only
      the API fee; SIP origination adds about $0.0035. Real inbound cost
      is about $0.0055 a minute, not $0.002. Budget for the true figure.

   2. NUMBERS ARE NOT CONFIGURED INDIVIDUALLY. Twilio sets a webhook on
      each number. Telnyx points a number at a TeXML APPLICATION, and the
      application holds the webhook. So we create one application for
      this server and assign every number to it.
===================================================================== */
/* =====================================================================
   THE SECOND TELNYX IMPLEMENTATION USED TO LIVE HERE, AND IT COST A WEEK
   ---------------------------------------------------------------------
   There were two TelnyxProvider classes: this one, and the real one in
   ./telnyx-provider.js. Which of them actually ran depended on module
   load order, because the require at the bottom of this file overwrites
   the registration — and if that require ever failed (it is a circular
   dependency, so loading telnyx-provider first makes VoiceProvider
   undefined) the registration silently fell back to this copy instead.

   Two implementations of one provider, chosen by accident, differing in
   behaviour. A fix applied to one simply had no effect, which is
   exactly what happened while chasing "we could not get a phone
   number": the bug was in the live file and the fix went here.

   So this copy is gone. ./telnyx-provider.js is the only Telnyx
   implementation, and if it cannot be loaded the platform now says so
   loudly rather than quietly using something else.
===================================================================== */

/* Telnyx is added by the require at the bottom of this file, because it
   lives in its own module. It is deliberately NOT given a placeholder
   here: a placeholder is what let a half-working duplicate stand in for
   it without anyone noticing. */
const PROVIDERS = new Map([
  [TwilioProvider.id, TwilioProvider],
]);

function registerProvider(P) {
  if (!(P.prototype instanceof VoiceProvider)) throw new Error(`${P.name} must extend VoiceProvider.`);
  // Fail at registration — at startup — rather than mid-call.
  VoiceProvider.assertComplete(P);
  PROVIDERS.set(P.id, P);
  return P;
}

function createProvider(id, credentials) {
  const want = id || process.env.VOICE_PROVIDER || 'telnyx';
  let P = PROVIDERS.get(want);

  /* REGISTER LATE IF THE EARLY ATTEMPT LOST A RACE WITH ITSELF.

     Telnyx lives in its own module and is registered by the require at
     the bottom of this file. That require is circular — telnyx-provider
     needs VoiceProvider from here — and if anything happens to load
     telnyx-provider FIRST, the destructure there comes back undefined
     and the registration is skipped. Phone calls then fail for the rest
     of the process, for a reason that has nothing to do with Telnyx,
     the account, or the key.

     By the time anyone asks for a provider, both modules have finished
     loading, so trying again here always works. */
  if (!P && want === 'telnyx') {
    try {
      const mod = require('./telnyx-provider');
      if (mod && mod.TelnyxProvider && mod.TelnyxProvider.id) {
        PROVIDERS.set(mod.TelnyxProvider.id, mod.TelnyxProvider);
        P = PROVIDERS.get(want);
        console.log('[voice] Telnyx registered on first use.');
      }
    } catch (err) {
      throw new Error(`The Telnyx provider could not be loaded: ${err.message}`);
    }
  }

  if (!P) throw new Error(`No voice provider called "${want}".`);
  return new P(credentials);
}

function listProviders() {
  return [...PROVIDERS.values()].map(P => ({ id: P.id, label: P.label }));
}

/* Carriers with no API. Naming them is more useful than a generic
   failure, because the customer can act on call forwarding instead. */
const NO_API_CARRIERS = {
  supported: ['twilio', 'telnyx'],
  forwardingOnly: [
    'A traditional landline carrier',
    'A mobile network (Jazz, Zong, Ufone, Telenor, Etisalat, du, and similar)',
    'Most small VoIP resellers',
  ],
  forwardingAdvice: 'Your carrier does not offer a connection API. You can still use this: get a number from us, then set your existing number to forward calls to it. Most carriers let you do that from their app or by dialling a short code.',
};

module.exports = { VoiceProvider, TwilioProvider, registerProvider, createProvider, listProviders, NO_API_CARRIERS };

/* =====================================================================
   TELNYX SITS BESIDE TWILIO, NOT INSTEAD OF IT
   ---------------------------------------------------------------------
   Loaded AFTER module.exports on purpose. telnyx-provider extends
   VoiceProvider, so requiring it at the top of this file would run it
   before VoiceProvider had been exported, and it would extend
   `undefined` — which fails at startup with a message that does not
   mention the real cause.

   Switching carrier is a judgement about call quality against cost, and
   that is better made with real calls than a pricing page. With both
   registered, VOICE_PROVIDER picks the one in use and going back is one
   setting and a restart, not a rebuild. */
try {
  const { TelnyxProvider } = require('./telnyx-provider');
  PROVIDERS.set(TelnyxProvider.id, TelnyxProvider);
} catch (err) {
  /* LOUD, BECAUSE THE CONSEQUENCE IS INVISIBLE OTHERWISE.

     If this fails, 'telnyx' is not registered at all and
     createProvider throws a clear "No voice provider called telnyx" —
     which is far better than the old behaviour, where a duplicate
     class quietly took its place and behaved differently. */
  /* Not fatal: createProvider registers it on first use instead. Said
     at all because a silent miss here is what let a duplicate class
     quietly stand in for the real one in the past. */
  console.warn('[voice] Telnyx was not registered at load time (' + err.message
    + '). It will be registered on first use — this is a module load-order quirk, not a configuration problem.');
}
