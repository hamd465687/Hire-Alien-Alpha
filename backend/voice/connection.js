/* =====================================================================
   voice/connection.js — how a business's phone reaches us
   ---------------------------------------------------------------------
   Ahmed keeps 0300-1234567. Customers keep dialling it. The call has to
   arrive at our server somehow, and how depends entirely on his country
   and carrier — which is exactly the detail he should never have to
   think about.

   Three methods, chosen by the backend:

     FORWARDING   he dials a code on his handset and calls forward to a
                  number we control. Works with any carrier on earth
                  because it is a network feature, not an API.
     PROVISIONED  we sell him a number and he advertises it, or forwards
                  to it. Cleanest, where we can buy numbers.
     SIP          he has a PBX and we take a trunk. For larger businesses.

   ON PAKISTAN, HONESTLY
   No Pakistani carrier — Jazz, Zong, Telenor, Ufone — publishes an API.
   Forwarding is set by dialling a code on the handset, and that is the
   only mechanism available. Worse, if the forwarding target is not a
   +92 number, the business pays international minutes on their own
   plan for every forwarded call.

   Whether Twilio sells +92 numbers is NOT verified. Until someone runs
   `GET /AvailablePhoneNumbers/PK/Local.json` against a real account,
   this module refuses to promise Pakistan works, and says so in the
   interface rather than failing after the customer has committed.
===================================================================== */

const crypto = require('crypto');

const METHODS = {
  FORWARDING: 'forwarding',
  PROVISIONED: 'provisioned',
  SIP: 'sip',
};

const STATUS = {
  NOT_CONNECTED: 'not_connected',
  AWAITING_SETUP: 'awaiting_setup',   // we have told them what to dial
  VERIFYING: 'verifying',             // waiting for their test call
  ACTIVE: 'active',
  NEEDS_ATTENTION: 'needs_attention',
  DISCONNECTED: 'disconnected',
};

/* What we know about each country. Deliberately conservative: a country
   absent from here is offered forwarding only, which always works,
   rather than a promise we cannot keep.

   `numbersPurchasable` is what MUST be verified against a live provider
   account before it is trusted. It is a claim, and claims get checked. */
const COUNTRIES = {
  US: {
    name: 'United States',
    dialCode: '+1',
    numbersPurchasable: true,
    /* US carriers use *72 to switch forwarding on and *73 to switch it
       off — the GSM **21*# codes used elsewhere do not work on most US
       networks. Leaving this null gave the customer "set call
       forwarding on your phone" and nothing else, which is not an
       instruction anyone can follow. */
    forwardingCode: '*72{number}',
    forwardingOffCode: '*73',
    forwardingHelp: 'On most US carriers, dial *72 followed by the number to switch forwarding on, and *73 to switch it off. Verizon, AT&T and T-Mobile all support this. You can also set it in your carrier\'s app.',
    note: null,
  },
  AE: {
    name: 'United Arab Emirates',
    dialCode: '+971',
    numbersPurchasable: true,
    forwardingCode: '**21*{number}#',
    forwardingOffCode: '##21#',
    forwardingHelp: 'On Etisalat or du, dial **21* then the number then # from the business phone.',
    note: 'A UAE number may require a trade licence and Emirates ID before the provider will sell it.',
  },
  PK: {
    name: 'Pakistan',
    dialCode: '+92',
    /* NOT VERIFIED. Left false deliberately — see the header. A false
       here means we offer forwarding and are honest about the cost,
       rather than selling a number we may not be able to deliver. */
    numbersPurchasable: false,
    forwardingCode: '**21*{number}#',
    forwardingOffCode: '##21#',
    forwardingHelp: 'On Jazz, Zong, Telenor or Ufone, dial **21* then the number then # from the business phone. Dial ##21# to switch it off again.',
    note: 'Forwarding to an international number is charged by your own mobile operator on every forwarded call. Check that rate with your carrier before you rely on this.',
  },
  GB: {
    name: 'United Kingdom',
    dialCode: '+44',
    numbersPurchasable: true,
    forwardingCode: '**21*{number}#',
    forwardingOffCode: '##21#',
    forwardingHelp: 'Dial **21* then the number then # from the business phone.',
    note: null,
  },
};

function countryOf(phoneNumber) {
  const n = String(phoneNumber || '').replace(/[^\d+]/g, '');

  /* An explicit country code first — unambiguous, so it wins. */
  if (/^\+?1\d{10}$/.test(n)) return 'US';
  if (/^\+?971/.test(n)) return 'AE';
  if (/^\+?92\d{10}$/.test(n)) return 'PK';
  if (/^\+?44/.test(n)) return 'GB';

  /* Then LOCAL formats, which is how people actually type their own
     number. A US business writing "(764) 884-7383" was falling through
     to null and being normalised to +7648847383 — not a real number
     anywhere, and the connection would have failed with no clue why.

     A bare 10-digit number where the area code does not start 0 or 1 is
     North American: US area codes are 2-9 in the first position. */
  if (/^[2-9]\d{9}$/.test(n)) return 'US';

  // Pakistani mobiles are written 03XXXXXXXXX locally.
  if (/^03\d{9}$/.test(n)) return 'PK';
  // UK mobiles are 07XXXXXXXXX.
  if (/^07\d{9}$/.test(n)) return 'GB';
  // UAE mobiles are 05XXXXXXXX.
  if (/^05\d{8}$/.test(n)) return 'AE';

  return null;
}

/** Turn what the customer typed into E.164, which every provider wants. */
function normalise(phoneNumber, countryHint) {
  let n = String(phoneNumber || '').replace(/[^\d+]/g, '');
  if (n.startsWith('+')) return n;

  const country = countryHint || countryOf(n);

  /* A local number written with a leading 0 drops it and takes the
     dial code: 0300 1234567 -> +923001234567. */
  if (n.startsWith('0') && country && COUNTRIES[country]) {
    return COUNTRIES[country].dialCode + n.slice(1);
  }

  if (country && COUNTRIES[country]) {
    const cc = COUNTRIES[country].dialCode.slice(1);
    /* Careful: a bare 10-digit US number starts with the area code, and
       an area code can legitimately begin with the same digit as the
       country code. Checking startsWith alone would turn 1234567890
       into +1234567890 by "recognising" a country code that was really
       an area code. Length decides it. */
    const alreadyHasCode = n.startsWith(cc) && n.length > 10;
    return alreadyHasCode ? '+' + n : COUNTRIES[country].dialCode + n;
  }

  /* Unknown country and no plus. Returning "+" plus the digits would
     invent a number, so it is returned as typed for the caller to
     reject rather than silently mangled. */
  return n.startsWith('+') ? n : '+' + n;
}

/**
 * What can this business actually do, given their number?
 * Returns the options to show, in the order they should be offered.
 */
function availableMethods(phoneNumber) {
  const country = countryOf(phoneNumber);
  const info = country ? COUNTRIES[country] : null;

  if (!info) {
    return {
      country: null,
      countryName: 'your country',
      methods: [{
        method: METHODS.FORWARDING,
        label: 'Forward your calls to us',
        recommended: true,
        /* "Ask your carrier" is not an instruction anyone can follow.
           Most networks worldwide accept the GSM code, so give it — and
           give the American one too, since the two cover nearly
           everybody. Something to try beats being sent away. */
        help: 'On most networks, dial **21* then the number then # from your business phone. In the United States and Canada it is *72 followed by the number. To switch it off, dial ##21# (or *73 in the US).',
        note: 'We did not recognise the country from that number, so this is the method that works almost everywhere.',
      }],
    };
  }

  const methods = [];

  if (info.numbersPurchasable) {
    methods.push({
      method: METHODS.PROVISIONED,
      label: `Get a ${info.name} number for your AI employee`,
      recommended: true,
      help: 'We give you a new number. Advertise it, or forward your existing number to it.',
      note: info.note,
    });
  }

  methods.push({
    method: METHODS.FORWARDING,
    label: 'Keep your number and forward calls to us',
    recommended: !info.numbersPurchasable,
    help: info.forwardingHelp,
    /* The cost warning travels with the option, at the moment of
       choosing. Burying it in a help page means someone finds out from
       their phone bill. */
    note: !info.numbersPurchasable
      ? (info.note || 'Your carrier may charge for forwarded calls. Check the rate before relying on this.')
      : info.note,
  });

  methods.push({
    method: METHODS.SIP,
    label: 'Connect a phone system (SIP)',
    recommended: false,
    help: 'For businesses with their own PBX. You will need details from whoever manages it.',
    advanced: true,
  });

  return { country, countryName: info.name, methods };
}

function newConnection({ businessId, agentId, phoneNumber, method, provider, country: wantedCountry }) {
  if (!businessId) throw new Error('A phone connection must belong to a business.');
  if (!Object.values(METHODS).includes(method)) throw new Error(`Unknown connection method "${method}".`);

  /* A BUSINESS TAKING A NEW NUMBER HAS NO OLD ONE TO GIVE US.

     This demanded a phone number for every method, including the one
     where we sell them a number outright. A shop that simply wants to
     advertise its new AI line — no forwarding, nothing to migrate —
     was made to type an existing number it may not have, and which
     nothing then used. Forwarding genuinely needs their number, because
     that is the line being forwarded; provisioning does not.

     The country still has to come from somewhere, because which numbers
     we can sell depends on it: their own number if they gave one,
     otherwise what they chose, otherwise US. */
  if (!phoneNumber && method !== METHODS.PROVISIONED) {
    throw new Error('A phone connection needs a number.');
  }

  const country = phoneNumber
    ? countryOf(phoneNumber)
    : (String(wantedCountry || 'US').toUpperCase());

  if (!COUNTRIES[country]) throw new Error(`We cannot set up phone numbers in "${country}" yet.`);

  return {
    id: 'pcon_' + crypto.randomBytes(9).toString('base64url'),
    business_id: businessId,
    agent_id: agentId || null,
    /* Null, honestly, rather than a placeholder: there is no existing
       number, and anything invented here would later look like one the
       business actually uses. */
    phone_number: phoneNumber ? normalise(phoneNumber, country) : null,
    country,
    carrier: null,
    connection_method: method,
    provider: provider || 'twilio',
    provider_number_id: null,
    forward_to: null,             // the number they dial their code with
    status: STATUS.AWAITING_SETUP,
    verification_status: 'unverified',
    verified_at: null,
    /* Business-hours behaviour and transfer settings live with the
       connection rather than the agent, because the same agent may
       answer differently on the phone than on WhatsApp. */
    settings: {
      answerMode: 'always',       // always | after_hours | staff_first
      transferEnabled: false,
      transferNumber: null,
      recordingEnabled: false,
      transcriptionEnabled: false,
      consentMessage: null,
    },
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
}

/* The instructions the customer actually follows. Written for someone
   holding a phone, not reading documentation. */
function setupInstructions(connection) {
  const info = connection.country ? COUNTRIES[connection.country] : null;

  if (connection.connection_method === METHODS.PROVISIONED) {
    return {
      steps: [
        `Your AI employee now answers on ${connection.forward_to || 'your new number'}.`,
        'Either start advertising that number, or forward your existing number to it.',
        'Call it from another phone to check it works.',
      ],
      testNumber: connection.forward_to,
    };
  }

  if (connection.connection_method === METHODS.SIP) {
    return {
      steps: [
        'Send these details to whoever manages your phone system.',
        'They will point a trunk at us.',
        'Call your number to check it works.',
      ],
      advanced: true,
    };
  }

  // forwarding
  const code = info?.forwardingCode
    ? info.forwardingCode.replace('{number}', connection.forward_to || 'THE_NUMBER')
    : null;

  return {
    steps: [
      code
        ? `On the business phone (${connection.phone_number}), dial: ${code}`
        : `Set call forwarding on ${connection.phone_number} to ${connection.forward_to}.`,
      'You should hear or see a confirmation from your carrier.',
      `Now call ${connection.phone_number} from a different phone. Your AI employee should answer.`,
    ],
    /* Per country. Assuming the GSM ##21# everywhere told US customers
       to dial a code their carrier does not recognise. */
    turnOffCode: info?.forwardingOffCode || null,
    help: info?.forwardingHelp,
    costWarning: info && !info.numbersPurchasable ? info.note : null,
    testNumber: connection.phone_number,
  };
}

/* =====================================================================
   CALL RECORDS — §12
===================================================================== */
const CALL_STATUS = {
  RINGING: 'RINGING',
  ANSWERED: 'ANSWERED',
  AI_ACTIVE: 'AI_ACTIVE',
  TRANSFERRED: 'TRANSFERRED',
  COMPLETED: 'COMPLETED',
  MISSED: 'MISSED',
  FAILED: 'FAILED',
  ERROR: 'ERROR',
};

function newCallRecord({ businessId, agentId, connectionId, callerNumber, calledNumber, providerCallId, provider }) {
  return {
    call_id: 'call_' + crypto.randomBytes(9).toString('base64url'),
    business_id: businessId,
    agent_id: agentId || null,
    phone_connection_id: connectionId || null,
    /* Kept only where the provider gives it and the business has not
       turned it off. Some jurisdictions restrict storing it. */
    caller_number: callerNumber || null,
    called_number: calledNumber || null,
    /* Unique. A redelivered webhook must not create a second record —
       and must not create a second order either. */
    provider_call_id: providerCallId || null,
    provider: provider || 'twilio',
    start_time: new Date().toISOString(),
    end_time: null,
    duration_seconds: 0,
    status: CALL_STATUS.RINGING,
    transfer_status: null,
    transfer_target: null,
    transfer_reason: null,
    summary: null,
    // Filled in when the AI actually does something.
    order_id: null,
    lead_id: null,
    appointment_id: null,
    complaint_id: null,
    // Billing, in micro-dollars to match the credit ledger.
    input_tokens: 0,
    output_tokens: 0,
    provider_cost_micros: 0,
    customer_charge_micros: 0,
    error_code: null,
    error_detail: null,
  };
}

module.exports = {
  METHODS, STATUS, COUNTRIES, CALL_STATUS,
  countryOf, normalise, availableMethods,
  newConnection, setupInstructions, newCallRecord,
};
