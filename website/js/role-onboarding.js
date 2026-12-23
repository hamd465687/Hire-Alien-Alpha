/* =====================================================================
   role-onboarding.js
   Real, role-specific business-context questions asked during agent
   creation — not one generic "instructions" box for every job. An
   Order Taker needs to know what's on the menu and how delivery
   works; a Complaint Taker needs to know what it's actually allowed
   to offer to resolve something; an HR Agent needs to know which
   topics it's cleared to answer. This is the same distinction that
   already exists in each role's own specialized prompt file on the
   backend — this module is the front door that collects the specific
   facts each of those prompts actually needs to work well for a real
   business, not a generic template.

   Exposed globally as ROLE_ONBOARDING (the schema) and
   composeBusinessContext(role, values, freeText) (the composer).
===================================================================== */

const ROLE_ONBOARDING = {
  support: {
    intro: 'Tell it about your business so it can genuinely help your customers.',
    fields: [
      { id: 'businessName', label: 'Business name', placeholder: 'e.g. Acme Software', required: true },
      { id: 'productOrService', label: 'What do you sell or offer?', placeholder: 'e.g. project management software for small teams', required: true },
      { id: 'commonTopics', label: "What do customers usually ask about? (optional)", placeholder: 'e.g. billing questions, how to reset a password, refund requests', required: false, type: 'textarea' },
    ],
  },
  orders: {
    intro: "Tell it about the business taking orders — like briefing a new server on their first day.",
    fields: [
      { id: 'businessName', label: 'Business name', placeholder: "e.g. Tony's Pizzeria", required: true },
      { id: 'whatYouSell', label: 'What do you sell?', placeholder: 'e.g. pizza, pasta, salads, and drinks', required: true, type: 'textarea' },
      { id: 'deliveryOptions', label: 'Delivery, pickup, or both?', placeholder: 'e.g. both — delivery within 5 miles', required: true },
      { id: 'paymentMethods', label: 'Payment methods accepted (optional)', placeholder: 'e.g. card on delivery, or pay online only', required: false },
    ],
  },
  receptionist: {
    intro: 'Tell it the basics a receptionist would need on day one.',
    fields: [
      { id: 'businessName', label: 'Business name', placeholder: 'e.g. Riverside Dental', required: true },
      { id: 'businessHours', label: 'Business hours', placeholder: 'e.g. Mon-Fri 9am-6pm, closed weekends', required: true },
      { id: 'departments', label: 'Where to route urgent requests (optional)', placeholder: 'e.g. billing questions to accounts@..., emergencies should call the office directly', required: false },
    ],
  },
  appointment: {
    intro: "Tell it what it's booking, so it never overpromises availability that isn't real.",
    fields: [
      { id: 'businessName', label: 'Business name', placeholder: 'e.g. Riverside Dental', required: true },
      { id: 'serviceType', label: "What's being booked?", placeholder: 'e.g. dental cleanings and checkups', required: true },
      { id: 'appointmentLength', label: 'Typical appointment length (optional)', placeholder: 'e.g. 30 minutes', required: false },
      { id: 'availabilityNotes', label: 'Real availability it can offer (optional)', placeholder: 'e.g. Tuesdays and Thursdays, 2pm-5pm only', required: false, type: 'textarea' },
    ],
  },
  complaint: {
    intro: 'Tell it how complaints actually get resolved at your business — not what you wish you could offer, what you actually can.',
    fields: [
      { id: 'businessName', label: 'Business name', placeholder: 'e.g. Acme Retail', required: true },
      { id: 'resolutionPolicy', label: 'What can it actually offer to resolve a complaint?', placeholder: 'e.g. full refund within 30 days with a receipt', required: true, type: 'textarea' },
      { id: 'escalationContact', label: 'How should it hand off anything bigger? (optional)', placeholder: 'e.g. let them know a manager will call within 24 hours', required: false },
    ],
  },
  hr: {
    intro: "Tell it exactly which HR topics it's cleared to answer — it will hand off anything outside this on its own.",
    fields: [
      { id: 'businessName', label: 'Company name', placeholder: 'e.g. Acme Inc.', required: true },
      { id: 'hrTopics', label: 'What HR topics should it handle?', placeholder: 'e.g. vacation policy, benefits enrollment, how to submit expenses', required: true, type: 'textarea' },
    ],
  },
  custom: {
    intro: 'No preset questions for a custom role — describe the whole job yourself below.',
    fields: [],
  },
};

/* =====================================================================
   Per-role visual personality + colour psychology.

   The orb's motion IS the character. These aren't arbitrary numbers —
   each maps to how that role actually behaves with a customer:
   a Complaint Taker's whole job is de-escalation, so it moves slowly
   and softly; a Lead Generator's job is chasing interest, so it's
   quick and restless; an Appointment Setter's job is pinning down
   exact details, so it barely wobbles at all — it reads as precise.

   Colours follow real colour-psychology convention rather than being
   picked at random: teal/green for trust and calm support, gold for
   value and closing, orange for appetite and speed, violet for
   welcome and composure, blue for reliability and scheduling, pink
   for outreach and energy, red for urgency and being heard, and a
   steady blue-grey for HR's discretion.
===================================================================== */
const ROLE_PERSONALITY = {
  // Calm, steady, dependable — the reassuring one.
  support:     { spin: 0.13, wobble: 0.14, restlessness: 0.04, idleEnergy: 0.24 },
  // Upbeat and persuasive — visibly the most "on".
  // Brisk and efficient, but tightly controlled — no wasted motion.
  orders:      { spin: 0.20, wobble: 0.10, restlessness: 0.06, idleEnergy: 0.30 },
  // Poised and welcoming — smooth, unhurried, never frantic.
  receptionist:{ spin: 0.12, wobble: 0.18, restlessness: 0.05, idleEnergy: 0.22 },
  // Precise and structured — the lowest wobble of all nine; it reads as exact.
  appointment: { spin: 0.16, wobble: 0.07, restlessness: 0.03, idleEnergy: 0.20 },
  // Curious and restless — the most active halo; it's out looking for people.
  // Deliberately the slowest and softest — its entire job is calming someone down.
  complaint:   { spin: 0.07, wobble: 0.09, restlessness: 0.02, idleEnergy: 0.16 },
  // Measured and discreet — professional, never showy.
  hr:          { spin: 0.11, wobble: 0.08, restlessness: 0.03, idleEnergy: 0.20 },
  // Neutral baseline — you're defining this one yourself.
  custom:      { spin: 0.15, wobble: 0.15, restlessness: 0.05, idleEnergy: 0.25 },
};

/* Turns the collected answers into a clear, structured block the AI
   actually reads as real business context — not just dumped as raw
   labels, written as plain sentences so it reads naturally alongside
   the role's own specialized prompt on the backend. Combined with
   whatever free-text instructions the business also typed. */
function composeBusinessContext(role, values, freeText) {
  const schema = ROLE_ONBOARDING[role];
  const parts = [];

  if (schema && schema.fields.length) {
    for (const field of schema.fields) {
      const value = (values[field.id] || '').trim();
      if (value) parts.push(`${field.label.replace(/\s*\(optional\)\s*/i, '')}: ${value}`);
    }
  }

  const businessContext = parts.length ? `Real business context:\n${parts.join('\n')}` : '';
  const combined = [businessContext, freeText ? freeText.trim() : ''].filter(Boolean).join('\n\n');
  return combined;
}
