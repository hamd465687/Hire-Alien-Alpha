/* =====================================================================
   voice/carrier-rules.js — what code THIS customer actually dials
   ---------------------------------------------------------------------
   WHY THIS FILE EXISTS

   The previous version told every US customer to dial *72. That is
   right for Verizon and wrong for AT&T and T-Mobile — roughly half of
   US mobile subscribers — and it fails SILENTLY. The customer dials,
   hears nothing useful, believes they have done it, and their calls
   never arrive. They then blame us, and they are right to.

   The two code families are genuinely different:

     NANP star codes   *72 to set, *73 to clear
                       Verizon Wireless, and most landline and cable
                       voice services. Verizon does not accept the GSM
                       family at all.

     GSM / MMI codes   *21*NUMBER# or **21*NUMBER# to set, ##21# to clear
                       AT&T Wireless, T-Mobile, and most of the world.
                       T-Mobile does not reliably accept *72.

   Using the wrong family is the single commonest reason a forwarding
   code appears to do nothing.

   HOW THIS FILE IS MEANT TO BE USED

   Never guess. If we do not know the carrier AND the service, we ask
   the customer rather than inventing an instruction. A smaller set of
   correct answers beats a large set of confident wrong ones.

   EVERY RULE CARRIES ITS SOURCE AND A DATE. Carriers change products.
   A rule with no provenance is a rumour, and the admin screen flags
   anything that has not been re-checked in six months.
===================================================================== */

const CONFIDENCE = {
  VERIFIED: 'VERIFIED',                 // we have made a real call through it
  DOCUMENTED: 'DOCUMENTED',             // official docs say so, not yet tested by us
  PARTIALLY_VERIFIED: 'PARTIALLY_VERIFIED',
  UNVERIFIED: 'UNVERIFIED',
  UNKNOWN: 'UNKNOWN',
  UNSUPPORTED: 'UNSUPPORTED',
};

const METHOD = {
  DIAL_CODE: 'dial_code',               // customer dials a code on the handset
  WEB_PORTAL: 'web_portal',             // configured in the provider's dashboard
  PROVIDER_API: 'provider_api',         // we can do it for them
  MANUAL_REVIEW: 'manual_review',       // we do not know; a human must help
};

const LINE = { MOBILE: 'mobile', LANDLINE: 'landline', VOIP: 'voip', UNKNOWN: 'unknown' };

/* ---------------------------------------------------------------------
   THE RULES

   Researched September 2026 against carrier documentation and
   cross-checked across independent sources. Nothing here is marked
   VERIFIED, because VERIFIED in this system means "we have placed a
   real call through this path ourselves" — and that requires a live
   account with each carrier. Until then they are DOCUMENTED, which the
   interface presents differently and honestly.
--------------------------------------------------------------------- */
const RULES = [
  {
    id: 'verizon-wireless',
    carrier: 'Verizon',
    carrierMatch: /verizon/i,
    service: 'Wireless',
    lineType: LINE.MOBILE,
    country: 'US',
    method: METHOD.DIAL_CODE,
    /* Verizon kept the North American star codes rather than moving to
       GSM strings. The GSM family does NOT work on a Verizon line. */
    activationTemplate: '*72{NUMBER10}',
    deactivationTemplate: '*73',
    requiresConfirmationTone: true,
    destinationRequirements: 'A US number. Verizon will not forward to an international number.',
    knownLimitations: 'Forwarded calls are billed as outgoing calls from your line, and may use plan minutes.',
    sourceUrl: 'https://www.verizon.com/support/call-forwarding-faqs/',
    sourceType: 'official',
    sourceDate: '2026-09',
    lastVerifiedAt: '2026-09-07',
    confidence: CONFIDENCE.DOCUMENTED,
    active: true,
  },
  {
    id: 'att-wireless',
    carrier: 'AT&T',
    carrierMatch: /at&?t|cingular/i,
    service: 'Wireless',
    lineType: LINE.MOBILE,
    country: 'US',
    method: METHOD.DIAL_CODE,
    /* AT&T wireless is GSM. Their own device support pages document
       *21*NUMBER# with #21# to cancel. This is NOT *72 — that is the
       AT&T LANDLINE code, and the distinction matters because the same
       brand name covers both. */
    activationTemplate: '*21*{NUMBER10}#',
    deactivationTemplate: '#21#',
    requiresConfirmationTone: true,
    destinationRequirements: 'A US number. AT&T does not forward to international numbers.',
    knownLimitations: 'Forwarded calls are billed for the length of the call. Call forwarding can only be changed from the handset itself, not online.',
    sourceUrl: 'https://www.att.com/support/article/wireless/KM1011513/',
    sourceType: 'official',
    sourceDate: '2026-09',
    lastVerifiedAt: '2026-09-07',
    confidence: CONFIDENCE.DOCUMENTED,
    active: true,
  },
  {
    id: 'tmobile-wireless',
    carrier: 'T-Mobile',
    carrierMatch: /t-?mobile|metro by t-?mobile|mint mobile/i,
    service: 'Wireless',
    lineType: LINE.MOBILE,
    country: 'US',
    method: METHOD.DIAL_CODE,
    /* Standard GSM. T-Mobile does not use *72/*73 for unconditional
       forwarding — some lines accept it, but the GSM form is the one
       that works network-wide. */
    activationTemplate: '**21*{NUMBER10}#',
    deactivationTemplate: '##21#',
    requiresConfirmationTone: true,
    destinationRequirements: 'A US number.',
    knownLimitations: 'Wi-Fi calling can occasionally conflict with forwarding. If it misbehaves, switch Wi-Fi calling off, test, then switch it back on.',
    sourceUrl: 'https://www.t-mobile.com/support/plans-features/call-forwarding',
    sourceType: 'official',
    sourceDate: '2026-09',
    lastVerifiedAt: '2026-09-07',
    confidence: CONFIDENCE.DOCUMENTED,
    active: true,
  },
  {
    id: 'uscellular-wireless',
    carrier: 'UScellular',
    carrierMatch: /us\s?cellular/i,
    service: 'Wireless',
    lineType: LINE.MOBILE,
    country: 'US',
    method: METHOD.DIAL_CODE,
    activationTemplate: '*72{NUMBER10}',
    deactivationTemplate: '*73',
    requiresConfirmationTone: true,
    destinationRequirements: 'A US number.',
    knownLimitations: null,
    sourceUrl: 'https://www.uscellular.com/support',
    sourceType: 'secondary',
    sourceDate: '2026-09',
    lastVerifiedAt: '2026-09-07',
    confidence: CONFIDENCE.UNVERIFIED,
    active: true,
  },

  /* --- Landline, cable and fibre voice ------------------------------
     These almost universally use the NANP star codes, including AT&T's
     landline product — which is why the brand name alone is not enough
     to choose a code. */
  {
    id: 'att-landline',
    carrier: 'AT&T',
    carrierMatch: /at&?t/i,
    service: 'Home Phone / Digital Phone',
    lineType: LINE.LANDLINE,
    country: 'US',
    method: METHOD.DIAL_CODE,
    activationTemplate: '*72{NUMBER10}',
    deactivationTemplate: '*73',
    requiresConfirmationTone: true,
    destinationRequirements: 'A US number.',
    knownLimitations: 'This is the LANDLINE code. AT&T wireless uses a different one.',
    sourceUrl: 'https://www.att.com/support/article/home-phone/KM1052856/',
    sourceType: 'official',
    sourceDate: '2026-09',
    lastVerifiedAt: '2026-09-07',
    confidence: CONFIDENCE.DOCUMENTED,
    active: true,
  },
  {
    id: 'xfinity-voice',
    carrier: 'Xfinity',
    carrierMatch: /xfinity|comcast/i,
    service: 'Xfinity Voice',
    lineType: LINE.LANDLINE,
    country: 'US',
    method: METHOD.DIAL_CODE,
    activationTemplate: '*72{NUMBER10}',
    deactivationTemplate: '*73',
    requiresConfirmationTone: true,
    destinationRequirements: 'A US number.',
    knownLimitations: null,
    sourceUrl: 'https://www.xfinity.com/support/articles/call-forwarding',
    sourceType: 'official',
    sourceDate: '2026-09',
    lastVerifiedAt: '2026-09-07',
    confidence: CONFIDENCE.DOCUMENTED,
    active: true,
  },
  {
    id: 'cox-voice',
    carrier: 'Cox',
    carrierMatch: /\bcox\b/i,
    service: 'Cox Voice',
    lineType: LINE.LANDLINE,
    country: 'US',
    method: METHOD.DIAL_CODE,
    activationTemplate: '*72{NUMBER10}',
    deactivationTemplate: '*73',
    requiresConfirmationTone: true,
    destinationRequirements: 'A US number.',
    knownLimitations: null,
    sourceUrl: 'https://www.cox.com/residential/support/voice.html',
    sourceType: 'official',
    sourceDate: '2026-09',
    lastVerifiedAt: '2026-09-07',
    confidence: CONFIDENCE.DOCUMENTED,
    active: true,
  },
  {
    id: 'spectrum-voice',
    carrier: 'Spectrum',
    carrierMatch: /spectrum|charter/i,
    service: 'Spectrum Voice',
    lineType: LINE.LANDLINE,
    country: 'US',
    method: METHOD.DIAL_CODE,
    activationTemplate: '*72{NUMBER10}',
    deactivationTemplate: '*73',
    requiresConfirmationTone: true,
    destinationRequirements: 'A US number.',
    knownLimitations: null,
    sourceUrl: 'https://www.spectrum.net/support/voice',
    sourceType: 'official',
    sourceDate: '2026-09',
    lastVerifiedAt: '2026-09-07',
    confidence: CONFIDENCE.UNVERIFIED,
    active: true,
  },
  {
    id: 'frontier-voice',
    carrier: 'Frontier',
    carrierMatch: /frontier/i,
    service: 'Frontier Digital Voice',
    lineType: LINE.LANDLINE,
    country: 'US',
    method: METHOD.DIAL_CODE,
    activationTemplate: '*72{NUMBER10}',
    deactivationTemplate: '*73',
    requiresConfirmationTone: true,
    destinationRequirements: 'A US number.',
    knownLimitations: 'Not every Frontier voice product supports star codes. If it does not work, use their portal.',
    sourceUrl: 'https://frontier.com/helpcenter',
    sourceType: 'official',
    sourceDate: '2026-09',
    lastVerifiedAt: '2026-09-07',
    confidence: CONFIDENCE.UNVERIFIED,
    active: true,
  },
  {
    id: 'verizon-fios',
    carrier: 'Verizon',
    carrierMatch: /verizon|fios/i,
    service: 'Fios Digital Voice',
    lineType: LINE.LANDLINE,
    country: 'US',
    method: METHOD.DIAL_CODE,
    activationTemplate: '*72{NUMBER10}',
    deactivationTemplate: '*73',
    requiresConfirmationTone: true,
    destinationRequirements: 'A US number.',
    knownLimitations: 'Fios can also be configured in the My Verizon portal.',
    sourceUrl: 'https://www.verizon.com/support/residential/homephone',
    sourceType: 'official',
    sourceDate: '2026-09',
    lastVerifiedAt: '2026-09-07',
    confidence: CONFIDENCE.DOCUMENTED,
    active: true,
  },

  /* --- Business VoIP ------------------------------------------------
     These are NOT dial-code systems. Telling a RingCentral customer to
     dial *72 on their desk phone would do nothing at all — forwarding
     lives in the admin portal. */
  {
    id: 'ringcentral',
    carrier: 'RingCentral',
    carrierMatch: /ringcentral|ring central/i,
    service: 'RingEX',
    lineType: LINE.VOIP,
    country: 'US',
    method: METHOD.WEB_PORTAL,
    portalSteps: [
      'Sign in to your RingCentral account at service.ringcentral.com',
      'Go to Settings, then Call Handling & Forwarding',
      'Choose Add External Number and enter the number we gave you',
      'Set it to ring immediately, then save',
    ],
    deactivationSteps: ['Return to Call Handling & Forwarding and remove the external number.'],
    destinationRequirements: 'Any US number.',
    knownLimitations: 'You need admin access to the RingCentral account.',
    sourceUrl: 'https://support.ringcentral.com/',
    sourceType: 'official',
    sourceDate: '2026-09',
    lastVerifiedAt: '2026-09-07',
    confidence: CONFIDENCE.DOCUMENTED,
    active: true,
  },
  {
    id: 'google-voice',
    carrier: 'Google Voice',
    carrierMatch: /google voice|google fi/i,
    service: 'Google Voice',
    lineType: LINE.VOIP,
    country: 'US',
    method: METHOD.WEB_PORTAL,
    portalSteps: [
      'Open voice.google.com and sign in',
      'Click Settings, then Calls',
      'Under Call forwarding, add the number we gave you',
      'Save',
    ],
    deactivationSteps: ['Remove the forwarding number under Settings, then Calls.'],
    destinationRequirements: 'A US number. Google Voice cannot forward to another Google Voice number.',
    knownLimitations: 'Star codes do not work on Google Voice. Everything is done in the web app.',
    sourceUrl: 'https://support.google.com/voice',
    sourceType: 'official',
    sourceDate: '2026-09',
    lastVerifiedAt: '2026-09-07',
    confidence: CONFIDENCE.DOCUMENTED,
    active: true,
  },
  {
    id: 'generic-voip',
    carrier: 'Other business phone system',
    carrierMatch: /ooma|8x8|vonage|nextiva|dialpad|zoom phone|goto|grasshopper|3cx/i,
    service: 'Business VoIP',
    lineType: LINE.VOIP,
    country: 'US',
    method: METHOD.WEB_PORTAL,
    portalSteps: [
      'Sign in to your phone provider\'s admin dashboard',
      'Find Call Handling, Call Routing or Call Forwarding',
      'Choose to forward all calls to an external number',
      'Enter the number we gave you and save',
    ],
    deactivationSteps: ['Return to the same screen and switch forwarding off.'],
    destinationRequirements: 'Any US number.',
    knownLimitations: 'The exact wording differs between providers. Look for "forward" or "call handling".',
    sourceUrl: null,
    sourceType: 'generic',
    sourceDate: '2026-09',
    lastVerifiedAt: '2026-09-07',
    confidence: CONFIDENCE.PARTIALLY_VERIFIED,
    active: true,
  },
];

/* How long before a rule is treated as stale and flagged for re-checking. */
const STALE_AFTER_DAYS = 180;

function isStale(rule) {
  if (!rule.lastVerifiedAt) return true;
  const age = (Date.now() - new Date(rule.lastVerifiedAt).getTime()) / 86400000;
  return age > STALE_AFTER_DAYS;
}

/**
 * Finds the rule for a carrier and line type.
 *
 * Both are needed. "AT&T" alone is not enough to choose a code, because
 * AT&T wireless and AT&T landline use different families — the exact
 * mistake this whole file exists to prevent.
 */
function findRule({ carrier, lineType, country = 'US' }) {
  if (!carrier) return null;
  const candidates = RULES.filter(r =>
    r.active && r.country === country && r.carrierMatch.test(carrier)
  );
  if (!candidates.length) return null;

  // An exact line-type match wins.
  const exact = candidates.find(r => r.lineType === lineType);
  if (exact) return exact;

  /* We know the carrier but not the line type, and this carrier has
     more than one product with DIFFERENT codes. Guessing here is
     exactly the failure we are avoiding, so we do not. */
  if (candidates.length > 1) {
    const templates = new Set(candidates.map(r => r.activationTemplate || r.method));
    if (templates.size > 1) return null;
  }
  return candidates[0];
}

function ruleById(id) {
  return RULES.find(r => r.id === id) || null;
}

/** Everything the interface needs to let someone pick their provider. */
function pickerOptions() {
  const seen = new Set();
  return RULES.filter(r => r.active).map(r => ({
    id: r.id,
    carrier: r.carrier,
    service: r.service,
    lineType: r.lineType,
    label: `${r.carrier} — ${r.service}`,
  })).filter(o => (seen.has(o.id) ? false : seen.add(o.id)));
}

/**
 * The instruction the customer actually reads.
 * Returns null rather than a guess when we do not have a rule.
 */
function buildInstructions(rule, aiNumberE164) {
  if (!rule) return null;

  const digits = String(aiNumberE164 || '').replace(/\D/g, '');
  const ten = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  const pretty = ten.length === 10 ? `(${ten.slice(0,3)}) ${ten.slice(3,6)}-${ten.slice(6)}` : aiNumberE164;

  if (rule.method === METHOD.DIAL_CODE) {
    const code = rule.activationTemplate.replace('{NUMBER10}', ten);
    return {
      method: rule.method,
      carrier: rule.carrier,
      service: rule.service,
      confidence: rule.confidence,
      stale: isStale(rule),
      steps: [
        `On your ${rule.carrier} phone, open the keypad and dial: ${code}`,
        rule.requiresConfirmationTone
          ? 'Press call and wait a few seconds for the confirmation tone before hanging up.'
          : 'Press call.',
        `Now ring your own business number from a different phone. Your AI employee should answer.`,
      ],
      dialCode: code,
      turnOffCode: rule.deactivationTemplate,
      aiNumber: pretty,
      note: rule.knownLimitations,
      destinationRequirements: rule.destinationRequirements,
      sourceUrl: rule.sourceUrl,
    };
  }

  if (rule.method === METHOD.WEB_PORTAL) {
    return {
      method: rule.method,
      carrier: rule.carrier,
      service: rule.service,
      confidence: rule.confidence,
      stale: isStale(rule),
      steps: [
        ...rule.portalSteps.map(s => s.replace('the number we gave you', pretty)),
        'Now ring your own business number from a different phone. Your AI employee should answer.',
      ],
      turnOffSteps: rule.deactivationSteps,
      aiNumber: pretty,
      note: rule.knownLimitations,
      destinationRequirements: rule.destinationRequirements,
      sourceUrl: rule.sourceUrl,
    };
  }

  return null;
}

/** For the admin screen: which rules need re-checking. */
function healthCheck() {
  return RULES.map(r => ({
    id: r.id,
    carrier: r.carrier,
    service: r.service,
    lineType: r.lineType,
    method: r.method,
    activation: r.activationTemplate || '(portal)',
    deactivation: r.deactivationTemplate || '(portal)',
    confidence: r.confidence,
    lastVerifiedAt: r.lastVerifiedAt,
    stale: isStale(r),
    sourceUrl: r.sourceUrl,
    active: r.active,
  }));
}

module.exports = {
  RULES, CONFIDENCE, METHOD, LINE, STALE_AFTER_DAYS,
  findRule, ruleById, pickerOptions, buildInstructions, healthCheck, isStale,
};
