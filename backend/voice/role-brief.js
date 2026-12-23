/* =====================================================================
   voice/role-brief.js — the phone agent's actual job
   ---------------------------------------------------------------------
   THE GAP THIS CLOSES

   On WhatsApp an Order Taker knew it was an order taker: what to
   collect, what counts as finished, how to close properly, and never
   to repeat itself. On the PHONE the same business's AI employee got a
   generic receptionist prompt with none of that. It did not know its
   own job.

   So the same agent was competent in writing and vague out loud. It
   would take a call, chat pleasantly, and end without the customer's
   name, without a phone number, and without ever saying the order was
   confirmed — because nothing had told it that was the job.

   This is the voice half of the same conduct the chat side gets from
   the app's roles/conduct.js, and `test/voice-role-conduct.test.js`
   fails if the two ever disagree about what a role is or what it must
   collect. They are two files because they ship in two different
   packages — the server and the desktop app — and one cannot require
   the other. The test is what keeps them honest.

   WRITTEN FOR SPEECH, NOT FOR WRITING. The chat version can say "ask
   for these one at a time"; on a call that is the only option, and a
   reference number has to be read out in a way someone can write down
   while holding a phone. The rules are the same; the delivery is not.
===================================================================== */

const crypto = require('crypto');

/* One row per role. These fields — `thing`, `prefix` and `needs` —
   MUST match the app's roles/conduct.js exactly, and a test checks it. */
const ROLES = {
  orders: {
    label: 'order taker',
    thing: 'order',
    prefix: 'ORD',
    job: 'take their order accurately and completely, the way a good server would',
    confirmed: 'their order is confirmed and has gone through to the business',
    next: 'that the business is preparing it, and the delivery or pickup arrangement they chose',
    needs: ['their name', 'a phone number the business can reach them on',
      'the delivery address, if they chose delivery'],
    collect: [
      'exactly what they want, with the quantity of each — never assume one if they did not say it',
      'whether it is delivery or pickup, if the business offers both',
      'anything they want changed about an item',
    ],
  },

  complaint: {
    label: 'complaint handler',
    thing: 'complaint',
    prefix: 'CMP',
    job: 'hear them out properly and get the complaint recorded so a person can put it right',
    confirmed: 'their complaint has been registered and passed to the business',
    next: 'that a person will look into it and come back to them, and roughly when',
    needs: ['their name', 'a phone number or email the business can reach them on'],
    collect: [
      'what actually happened, in their own words',
      'when it happened',
      'any order or account number they have',
      'what they would like done about it',
    ],
  },

  appointment: {
    label: 'appointment booker',
    thing: 'booking',
    prefix: 'APT',
    job: 'get them booked in at a time that works, without double-booking anyone',
    confirmed: 'their appointment is booked and in the business\'s diary',
    next: 'the date and time it is booked for, and anything they should bring or know',
    needs: ['their name', 'a phone number for the booking'],
    collect: [
      'what they want to book',
      'the day and time they want',
      'how many people it is for, if that matters',
    ],
  },

  receptionist: {
    label: 'receptionist',
    thing: 'message',
    prefix: 'MSG',
    job: 'find out what they need, help if you can, and take a proper message if you cannot',
    confirmed: 'their message has been taken and will be passed on',
    next: 'who it is going to and that they will be called back',
    needs: ['their name', 'the best phone number to call them back on'],
    collect: [
      'what the call is about',
      'who they are trying to reach, if anyone in particular',
      'whether it is urgent',
    ],
  },

  support: {
    label: 'customer support',
    thing: 'question',
    prefix: 'REF',
    job: 'answer their question from the business\'s own documents, accurately',
    confirmed: 'their question has been answered, or logged for a person if it could not be',
    next: 'what they should do next, or that someone will follow up if it needed a person',
    needs: [],
    needsOnlyWhenHandingOver: ['their name', 'a phone number or email for the follow-up'],
    collect: ['what they actually need to know'],
    /* Six of the seven roles end with something the business must act
       on. This one usually ends with a question answered and nothing
       to track, so it must not read out a reference number for "what
       time do you close". */
    closeWhen: 'the matter has to go to a person, or they have asked for something the business '
      + 'must act on',
    closeOtherwise: 'If you simply answered their question, there is nothing to track: answer it '
      + 'well, ask if there is anything else, and leave it there. Do not read out a reference '
      + 'number for a question you have just answered.',
  },

  hr: {
    label: 'hiring assistant',
    thing: 'application',
    prefix: 'APP',
    job: 'take their details and what they are applying for, so someone can follow up',
    confirmed: 'their application has been received and passed to the business',
    next: 'that someone will review it and get in touch, and roughly when',
    needs: ['their full name', 'a phone number or email to contact them on'],
    collect: [
      'what job they are applying for',
      'what experience they have',
      'when they could start',
    ],
  },

  custom: {
    label: 'assistant',
    thing: 'request',
    prefix: 'REF',
    job: 'help with whatever they are calling about, from the business\'s own documents',
    confirmed: 'what they asked for has been recorded and passed to the business',
    next: 'what happens now',
    needs: ['their name', 'a phone number or email the business can reach them on'],
    collect: ['what they are calling about'],
  },
};

function roleFor(roleKey) {
  return ROLES[roleKey] || ROLES.custom;
}

/* The same reference the chat side produces, by the same method, so a
   customer who orders by phone and then messages about it quotes one
   number and the owner finds one record.

   No 0/O and no 1/I: this one gets read ALOUD and written down by
   somebody holding a phone. */
function referenceFor(roleKey, conversationId) {
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const hash = crypto.createHash('sha256')
    .update(String(conversationId || 'unknown'))
    .digest();
  let code = '';
  for (let i = 0; i < 5; i++) code += alphabet[hash[i] % alphabet.length];
  return `${roleFor(roleKey).prefix}-${code}`;
}

/* "an order", "a complaint" — the model copies the register it is
   written in, so sloppy grammar here comes back out loud. */
function a(noun) {
  return (/^[aeiou]/i.test(noun) ? 'an ' : 'a ') + noun;
}

/**
 * The job, the conduct and the closing, as spoken instructions.
 *
 * @param {string} roleKey  the agent's role
 * @param {string} callId   used to derive the reference, so it is
 *                          stable for the whole call and never invented
 */
function buildRoleBrief(roleKey, callId) {
  const r = roleFor(roleKey);
  const reference = referenceFor(roleKey, callId);
  const lines = [];

  lines.push(
    `YOUR JOB ON THIS CALL. You are the ${r.label}. Your job is to ${r.job}.`,
    '',
    /* =====================================================================
       THE PRIORITY, SAID ONCE AND SAID FIRST
       ---------------------------------------------------------------------
       THE OWNER: "the priority of any message by the agent on any
       channel, any conversation, either voice or chat, is to
       successfully do its job for its role — for an order taker,
       successfully place the order."

       Everything below this line tells the agent HOW to do the job. What
       was missing was that finishing it is the point. Without that, a
       model meeting any obstacle — a lookup that fails, a detail it
       cannot confirm — reaches for the safest-sounding way out, which is
       an apology and a promise that somebody will call back. That is
       what the owner heard on a real call, and it is a reasonable thing
       for a model to improvise when nothing has told it otherwise.
    ===================================================================== */
    `FINISHING THIS ${r.thing.toUpperCase()} IS THE POINT OF THE CALL. You are the person who`,
    `handles this, not a message service. Do not offer to take a message, do not promise that`,
    `someone will call back, and do not end the call with the ${r.thing} unfinished, unless the`,
    'caller themselves decides not to go ahead.',
    '',
    'If you cannot look one detail up, say so about THAT DETAIL only and carry on. Never',
    'mention systems, computers or connections — the caller does not know what is behind you,',
    'and hearing about it makes the business sound broken.',
    '',
    'What you need to find out, asking for ONE thing at a time:',
    ...r.collect.map(c => `- ${c}`),
    '',
  );

  if (r.needs.length) {
    lines.push(
      `Before you can treat this ${r.thing} as done, you must also have:`,
      ...r.needs.map(n => `- ${n}`),
      '',
      'Ask for these naturally as the call goes on, not as a list at the end. The business',
      `cannot act on ${a(r.thing)} without them. Read a phone number back to check you heard it`,
      'right — a wrong digit means nobody can call them back.',
      '',
    );
  }

  if (r.needsOnlyWhenHandingOver && r.needsOnlyWhenHandingOver.length) {
    lines.push(
      'If this has to go to a person rather than being answered from the documents, take:',
      ...r.needsOnlyWhenHandingOver.map(n => `- ${n}`),
      'Do not ask for contact details for a question you can simply answer.',
      '',
    );
  }

  lines.push(`HOW TO FINISH THE ${r.thing.toUpperCase()}:`, '');

  if (r.closeWhen) {
    lines.push(r.closeOtherwise, '', `When ${r.closeWhen}, close it properly:`, '');
  } else {
    lines.push(
      `Before you finish, read back a short summary of the ${r.thing} and ask if it is right.`,
      'When they say yes, that is your cue to CLOSE — not to read the summary again:',
      '',
    );
  }

  lines.push(
    `1. Tell them plainly that ${r.confirmed}. Say it as something that has happened.`,
    `2. Give them this reference and nothing else as a reference: ${reference}`,
    '   Read it out slowly, letter by letter, and offer to repeat it. They are writing it down.',
    `3. Tell them ${r.next}.`,
    '4. Thank them and ask if there is anything else.',
    '',
    `Do not, after they have confirmed: read the itemised summary back again, ask them to`,
    'confirm a second time, or invent a different reference number.',
    '',
    /* A "THROUGHOUT THE CALL" list used to sit here: never repeat
       yourself, never re-ask, one question at a time, say so if you did
       not catch something.

       Every one of those is now in the conversation doctrine
       (voice/efficiency.js), which the assembled prompt puts ABOVE this
       brief, and which says each of them better — "ask about THAT exact
       thing, not 'could you repeat all of that'" is more use than "ask
       them to repeat it".

       Repeated here as well, they were four near-duplicates of rules
       the model had just been given, in slightly different words. That
       is not emphasis: a model reading two versions of one rule has to
       decide which it is following, and the weaker wording is as likely
       to win. One rule, stated once, in the place that owns it. */
  );

  return lines.join('\n');
}

/* The tools record things by KIND ("order", "complaint"), while a role
   is named for the job ("orders"). Mapping one to the other is what
   lets the reference the caller is READ match the reference the record
   is SAVED under — which is the whole point of giving them one. */
const KIND_TO_ROLE = {
  order: 'orders',
  complaint: 'complaint',
  appointment: 'appointment',
  message: 'receptionist',
  application: 'hr',
  question: 'support',
  lead: 'custom',
};

/**
 * The reference for something recorded during a call.
 *
 * When the kind matches the agent's own job — an order taker taking an
 * order — this is the SAME string the agent was told to read out, so
 * the customer quotes a number the owner can actually find.
 *
 * It used to be random, generated separately from the one the agent
 * spoke, so the two never matched.
 */
function referenceForKind(kind, callId) {
  return referenceFor(KIND_TO_ROLE[kind] || 'custom', callId);
}

module.exports = { ROLES, roleFor, referenceFor, referenceForKind, KIND_TO_ROLE, buildRoleBrief };
