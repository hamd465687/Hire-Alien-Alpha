/* =====================================================================
   telnyx-provider.js — buying and running phone numbers through Telnyx
   ---------------------------------------------------------------------
   WHY THIS EXISTS

   Telnyx costs about 35% less than Twilio for the kind of traffic this
   product generates: inbound calls to a local US number.

     inbound   $0.0055/min   against Twilio's $0.0085
     number    $1.00/month    against Twilio's $1.15
     lookup    $0.0015/query  against Twilio's $0.005

   Telnyx's own headline is "$0.002 a minute", which is not what anyone
   pays: the Voice API fee is $0.002 and the SIP origination underneath
   it is another $0.0035. The real figure is the sum, and that is the
   figure used above and in the manual.

   WHAT IS HONESTLY WORSE

   Telnyx's published reviews include one-way audio and calls that fail
   to progress. For a product whose whole value is answering the phone
   clearly, that is the risk being taken for the saving. This provider
   therefore sits BESIDE the Twilio one rather than replacing it: the
   VOICE_PROVIDER setting switches between them, so if call quality
   disappoints, going back is one environment variable and a restart,
   not a rebuild.

   WHAT IS GENUINELY DIFFERENT FROM TWILIO

   1. Authentication is a bearer token, not a username and password.
   2. Numbers are bought in two steps — Telnyx creates an "order" and
      the number arrives moments later — rather than one.
   3. A number is pointed at the server by attaching it to a "TeXML
      Application", not by setting a URL on the number itself.
   4. Call instructions are TeXML, which is Twilio's TwiML with
      different attribute names on the audio-streaming part.
===================================================================== */
const { VoiceProvider } = require('./voice-provider');

class TelnyxProvider extends VoiceProvider {
  static get id() { return 'telnyx'; }
  static get label() { return 'Telnyx'; }

  base() { return process.env.TELNYX_API_BASE || 'https://api.telnyx.com'; }

  apiKey() {
    const k = this.credentials.apiKey || process.env.TELNYX_API_KEY;
    if (!k) {
      throw new Error('TELNYX_API_KEY is not set. Telnyx dashboard → API Keys → create one.');
    }
    return k;
  }

  async call(path, { method = 'GET', body } = {}) {
    const res = await fetch(`${this.base()}/v2${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.apiKey()}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(25000),
    });

    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* handled below */ }

    if (!res.ok) {
      /* Telnyx returns an array of errors with codes and detail. Surface
         the detail, because "Request failed" tells an owner nothing. */
      const first = json && Array.isArray(json.errors) ? json.errors[0] : null;
      const err = new Error(
        (first && (first.detail || first.title)) || `Telnyx replied ${res.status}.`
      );
      err.status = res.status;
      err.code = first && first.code;
      throw err;
    }
    return json || {};
  }

  async verifyCredentials() {
    try {
      /* Reading the balance proves the key works AND tells us whether
         there is money, which is the other thing that stops a number
         being bought. */
      const d = await this.call('/balance');
      const bal = d.data || {};
      return {
        ok: true,
        balance: bal.balance != null ? `${bal.balance} ${bal.currency || ''}`.trim() : null,
        label: 'Telnyx',
      };
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        return { ok: false, error: 'Telnyx rejected this API key. Create a new one in the dashboard under API Keys.' };
      }
      return { ok: false, error: err.message };
    }
  }

  async searchNumbers({ country = 'US', type = 'local', areaCode, contains } = {}) {
    const cc = String(country).toUpperCase();
    if (!/^[A-Z]{2}$/.test(cc)) throw new Error('Choose a country.');

    const TYPE = { local: 'local', mobile: 'mobile', tollfree: 'toll_free' };
    const kind = TYPE[String(type).toLowerCase()] || 'local';

    const qs = new URLSearchParams({
      'filter[country_code]': cc,
      'filter[phone_number_type]': kind,
      'filter[features][]': 'voice',
      'filter[limit]': '20',
    });
    if (areaCode) qs.set('filter[national_destination_code]', String(areaCode).replace(/\D/g, ''));
    if (contains) qs.set('filter[phone_number][contains]', String(contains).replace(/\D/g, ''));

    try {
      const d = await this.call(`/available_phone_numbers?${qs}`);
      const numbers = (d.data || []).map(n => ({
        number: n.phone_number,
        friendlyName: (n.region_information || []).map(r => r.region_name).filter(Boolean)[0] || n.phone_number,
        locality: (n.region_information || []).find(r => r.region_type === 'location')?.region_name || null,
        region: (n.region_information || []).find(r => r.region_type === 'state')?.region_name || null,
        country: cc,
        type,
        capabilities: {
          voice: (n.features || []).some(f => (f.name || f) === 'voice'),
          sms: (n.features || []).some(f => (f.name || f) === 'sms'),
        },
        /* Telnyx DOES return a price here, unlike Twilio. Shown, because
           a real figure is better than none. */
        monthlyPrice: n.cost_information && n.cost_information.monthly_cost
          ? `${n.cost_information.currency || '$'}${n.cost_information.monthly_cost}`
          : null,
      }));

      if (!numbers.length) {
        return {
          ok: true, numbers: [], country: cc, type, unavailable: true,
          message: `No ${type} numbers are free in that area right now. Try a nearby area code.`,
        };
      }
      return { ok: true, numbers, country: cc, type };
    } catch (err) {
      if (/not.*supported|invalid.*country/i.test(err.message)) {
        return { ok: true, numbers: [], country: cc, unavailable: true, message: `We cannot provide numbers in ${cc} yet.` };
      }
      throw err;
    }
  }

  /* Buying a number on Telnyx is an ORDER, and the number is not usable
     the instant the order is accepted. We place the order, then wait for
     it to complete — otherwise the very next step (pointing it at this
     server) fails against a number that does not exist yet. */
  async purchaseNumber(phoneNumber, { voiceUrl, friendlyName } = {}) {
    if (!/^\+\d{8,15}$/.test(String(phoneNumber))) {
      throw new Error('That does not look like a phone number.');
    }

    /* The TeXML Application is how Telnyx knows where to ask for call
       instructions. One is created for this server and reused, because
       making a new one per number would leave hundreds behind. */
    const appId = await this.ensureTexmlApplication(voiceUrl);

    let order;
    try {
      order = await this.call('/number_orders', {
        method: 'POST',
        body: {
          phone_numbers: [{ phone_number: phoneNumber }],
          ...(appId ? { connection_id: appId } : {}),
          ...(friendlyName ? { customer_reference: String(friendlyName).slice(0, 64) } : {}),
        },
      });
    } catch (err) {
      const m = err.message || '';
      if (/balance|funds|insufficient/i.test(m)) {
        throw new Error('Your Telnyx account does not have enough balance to buy this number. Telnyx dashboard → Billing → Add funds.');
      }
      if (/not available|already/i.test(m)) {
        throw new Error('Someone else bought that number moments ago. Search again and pick another.');
      }
      if (/document|address|regulat|requirement/i.test(m)) {
        throw new Error(m + ' — this country needs address or identity documents on the Telnyx account before a number can be sold.');
      }
      throw err;
    }

    const orderId = order.data && order.data.id;
    const bought = (order.data && order.data.phone_numbers && order.data.phone_numbers[0]) || {};
    let numberId = bought.id || null;

    /* Wait for the order, briefly. Telnyx usually completes in under a
       second; we give it a few, then carry on rather than hanging a
       customer's browser. */
    if (orderId) {
      for (let i = 0; i < 6; i++) {
        try {
          const chk = await this.call(`/number_orders/${orderId}`);
          const st = chk.data && chk.data.status;
          const pn = (chk.data && chk.data.phone_numbers && chk.data.phone_numbers[0]) || {};
          if (pn.id) numberId = pn.id;
          if (st === 'success' || st === 'completed') break;
          if (st === 'failed') throw new Error('Telnyx could not complete the number order.');
        } catch (err) {
          if (/could not complete/.test(err.message)) throw err;
        }
        await new Promise(r => setTimeout(r, 700));
      }
    }

    return {
      ok: true,
      providerNumberId: numberId || phoneNumber,
      number: bought.phone_number || phoneNumber,
      voiceUrl: voiceUrl || null,
    };
  }

  /* One TeXML Application for this whole server. Telnyx asks it for call
     instructions, which is the job Twilio does with a URL set directly
     on each number. Cached so a busy signup does not create several. */
  async ensureTexmlApplication(voiceUrl) {
    if (!voiceUrl) return null;
    if (this._appId) return this._appId;

    const NAME = 'Hire Alien';

    /* =================================================================
       WHY A FUNDED, ACTIVE TELNYX ACCOUNT STILL COULD NOT BUY A NUMBER.

       This looked for an application whose `application_name` equalled
       "Hire Alien". Telnyx returns that object with `friendly_name` —
       `application_name` is the FILTER's name, not the field's. So the
       lookup never recognised the application we had already created,
       fell through to creating another one with the same name, and
       Telnyx refused it: a name must be unique.

       purchaseNumber turned that refusal into "Could not set up call
       handling on Telnyx", which is not an account-level problem, so
       every candidate number was retried and the whole attempt ended
       as the generic:

           We could not get a phone number just now.
           Try again in a moment, or contact support.

       Trying again could never work. The first attempt on a brand-new
       account succeeds and creates the application; every attempt after
       that fails forever. $10 of real credit made no difference,
       because money was never the problem.

       Both field names are now accepted, the fragile filter is gone,
       and a duplicate-name refusal is recovered from rather than
       reported as a dead end.
    ================================================================= */
    try {
      /* No filter: an unrecognised filter parameter can return
         everything or nothing, and both were being swallowed by the
         catch below and turned into "create a duplicate". Fifty is far
         more than any deployment of ours will have. */
      const list = await this.call('/texml_applications?page[size]=50');
      const apps = list.data || [];
      const named = (a) => a.friendly_name || a.application_name || null;

      /* An exact address match first — nothing to change. Otherwise
         ours by name, whatever Telnyx calls the field. */
      const found = apps.find(a => a.voice_url === voiceUrl)
        || apps.find(a => named(a) === NAME);
      if (found) {
        /* The address may have changed since it was created — a new
           domain, say — so it is corrected rather than trusted. */
        if (found.voice_url !== voiceUrl) {
          try {
            await this.call(`/texml_applications/${found.id}`, {
              method: 'PATCH',
              body: { voice_url: voiceUrl, voice_method: 'post' },
            });
          } catch (err) {
            /* REFUSING IS BETTER THAN A NUMBER THAT RINGS NOWHERE.

               This used to shrug and carry on — "the application still
               works at its old address". It does, and that is the
               problem: the old address is not us. The number would be
               bought, attached to an application pointing somewhere
               dead, and every call would reach silence while the
               dashboard showed a connected phone. The owner pays about
               a dollar a month for a line that cannot ring.

               So the purchase stops here, and the message names the
               one object to delete. */
            const fatal = new Error(
              `Telnyx has a TeXML application called "${NAME}" pointing at ${found.voice_url || 'another address'}, `
              + `and it could not be updated to ${voiceUrl} (${err.message}). `
              + 'A phone number attached to it would take calls and reach nobody, so it has not been bought. '
              + 'In the Telnyx portal, Voice → TeXML Applications: delete that application and try again — '
              + 'we recreate it automatically. If that does not help, the API key may not have permission to '
              + 'manage TeXML applications.');
            /* Flagged so the outer catch below does not swallow it.

               That catch exists to treat "we could not read the list"
               as "there is nothing yet, create one" — reasonable. But
               it also caught this deliberate refusal and carried on to
               create a duplicate, which Telnyx then refused, which the
               recovery path adopted... and the number was bought
               against the stale application after all. A considered
               decision must not be mistaken for a failed lookup. */
            fatal.fatalSetup = true;
            throw fatal;
          }
        }
        this._appId = found.id;
        return found.id;
      }
    } catch (err) {
      /* A deliberate stop travels; a failed listing does not. */
      if (err && err.fatalSetup) throw err;
      /* Otherwise: we could not read the list, so treat it as "none
         yet" and create one below. */
    }

    try {
      const made = await this.call('/texml_applications', {
        method: 'POST',
        body: {
          friendly_name: NAME,
          application_name: NAME,
          voice_url: voiceUrl,
          voice_method: 'post',
          status_callback: voiceUrl.replace(/\/incoming.*$/, '/status'),
          status_callback_method: 'post',
          active: true,
        },
      });
      this._appId = made.data && made.data.id;
      return this._appId;
    } catch (err) {
      /* THE NAME IS ALREADY TAKEN — SO IT IS OURS. ADOPT IT.

         This is the refusal that was permanently fatal. It means the
         application exists and we simply failed to recognise it a
         moment ago: the listing may have errored, or been filtered
         oddly, or another deployment created it in between. Reading
         the list once more and using what is there is always better
         than refusing to buy a number. */
      if (/taken|already|exists|duplicate|unique/i.test(err.message || '')) {
        try {
          const again = await this.call('/texml_applications?page[size]=50');
          const mine = (again.data || []).find(a => (a.friendly_name || a.application_name) === NAME);
          if (mine) {
            if (mine.voice_url !== voiceUrl) {
              try {
                await this.call(`/texml_applications/${mine.id}`, {
                  method: 'PATCH',
                  body: { voice_url: voiceUrl, voice_method: 'post' },
                });
              } catch { /* it still answers at its old address */ }
            }
            this._appId = mine.id;
            return mine.id;
          }
        } catch { /* fall through to the error below */ }

        throw new Error(
          `Telnyx already has a TeXML application called "${NAME}" but it could not be read back (${err.message}). `
          + 'In the Telnyx portal, Voice → TeXML Applications: delete that application and try again — '
          + 'we recreate it automatically. Or check the API key may manage TeXML applications.');
      }

      throw new Error(
        'Could not set up call handling on Telnyx: ' + err.message
        + ' — check the API key has permission to manage TeXML applications.'
      );
    }
  }

  async releaseNumber(providerNumberId) {
    try {
      await this.call(`/phone_numbers/${encodeURIComponent(providerNumberId)}`, { method: 'DELETE' });
      return { ok: true };
    } catch (err) {
      if (err.status === 404) return { ok: true, alreadyGone: true };
      throw err;
    }
  }

  async listOwnedNumbers() {
    const d = await this.call('/phone_numbers?page[size]=50');
    return {
      ok: true,
      numbers: (d.data || []).map(n => ({
        providerNumberId: n.id,
        number: n.phone_number,
        voiceUrl: null,          // held on the TeXML application, not the number
        friendlyName: n.customer_reference || null,
      })),
    };
  }

  async configureInbound(providerNumberId, webhookUrl) {
    /* On Twilio the URL lives on the number. On Telnyx it lives on the
       TeXML Application, and the number is attached to it. Same outcome,
       different shape. */
    const appId = await this.ensureTexmlApplication(webhookUrl);
    if (!appId) throw new Error('No call-handling address to attach this number to.');
    await this.call(`/phone_numbers/${encodeURIComponent(providerNumberId)}`, {
      method: 'PATCH',
      body: { connection_id: appId },
    });
    return { ok: true, voiceUrl: webhookUrl };
  }

  async transferCall(callId, destination) {
    await this.call(`/calls/${encodeURIComponent(callId)}/actions/transfer`, {
      method: 'POST',
      body: { to: destination },
    });
    return { ok: true };
  }

  /* Carrier and line type, for the forwarding code. Telnyx charges
     $0.0015 a query against Twilio's $0.005. */
  async lookupCarrier(e164) {
    const d = await this.call(`/number_lookup/${encodeURIComponent(e164)}?type=carrier`);
    const c = (d.data && d.data.carrier) || {};
    return {
      ok: true,
      carrierName: c.name || null,
      lineType: (c.type || '').toLowerCase() || null,
    };
  }
}

module.exports = { TelnyxProvider };
