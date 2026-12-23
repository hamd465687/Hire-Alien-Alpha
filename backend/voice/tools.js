/* =====================================================================
   voice/tools.js — what the AI on a call can actually DO
   ---------------------------------------------------------------------
   Section 8: the AI must not invent business information. So it is not
   asked to remember prices — it is given tools that fetch them, and
   told plainly to use them.

   WHICH TOOLS depends on the agent's role, because a receptionist has
   no business creating orders and an order agent has no business
   booking dental appointments. Offering every tool to every agent
   invites exactly the wrong action at the wrong moment.

   WHERE THE ANSWERS COME FROM
   The agent's documents live on the customer's own computer. So a
   lookup asks the agent's runtime over its public address, the same
   route already used for WhatsApp. Our server never holds their menu.
===================================================================== */

const crypto = require('crypto');
/* The business's own computer is reached over its OUTBOUND link, never
   by us connecting to it — a home router does not forward, which is why
   both the document lookup and the CRM push go this way.
   Required at module level because more than one function here needs
   it: a require tucked inside one of them left the others throwing
   "agentLink is not defined" the moment an order was taken on a call. */
const agentLink = require('../agent-link');

/* One definition per tool. Grouped by which roles get them. */
const TOOL_LIBRARY = {
  get_business_info: {
    roles: '*',
    def: {
      type: 'function',
      name: 'get_business_info',
      description: 'Look up anything about this business from its own documents — prices, opening hours, delivery areas, policies, services. Use this instead of guessing. Always use it before quoting a price.',
      parameters: {
        type: 'object',
        properties: {
          question: { type: 'string', description: 'What you need to know, in plain words.' },
        },
        required: ['question'],
      },
    },
  },

  create_order: {
    roles: ['orders', 'order', 'customer-support'],
    def: {
      type: 'function',
      name: 'create_order',
      description: 'Record a confirmed order. Only call this once the customer has confirmed what they want and given a name.',
      parameters: {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            description: 'What they ordered.',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                quantity: { type: 'number' },
                notes: { type: 'string', description: 'Spicy, no onions, and so on.' },
              },
              required: ['name', 'quantity'],
            },
          },
          customerName: { type: 'string' },
          /* =================================================================
             THE ORDER TAKER WAS TOLD TO GET A NUMBER AND HAD NOWHERE TO PUT IT
             -----------------------------------------------------------------
             The order role's brief requires "a phone number the business
             can reach them on" — and this tool had no phone field at all.
             So the model collected a number, had no parameter for it, and
             either dropped it or pushed it into another field. The owner
             got an order they could not call back about, which is most of
             an order's value on a delivery.
          ================================================================= */
          phone: {
            type: 'string',
            description: 'The callback number, as DIGITS ONLY. If they are happy to be reached '
              + 'on the number they are calling from, use the number given in your instructions '
              + 'rather than asking them to read one out.',
          },
          deliveryOrPickup: { type: 'string', enum: ['delivery', 'pickup'] },
          address: { type: 'string', description: 'Only for delivery.' },
          total: { type: 'string', description: 'The total you quoted them.' },
        },
        required: ['items', 'customerName'],
      },
    },
  },

  create_lead: {
    roles: ['receptionist', 'appointment'],
    def: {
      type: 'function',
      name: 'create_lead',
      description: 'Record someone interested in the business, once you have their name and a way to reach them.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          phone: { type: 'string' },
          email: { type: 'string' },
          interestedIn: { type: 'string' },
          notes: { type: 'string' },
        },
        required: ['name'],
      },
    },
  },

  create_appointment: {
    roles: ['appointments', 'appointment-setter', 'receptionist'],
    def: {
      type: 'function',
      name: 'create_appointment',
      description: 'Book an appointment. Check availability first with get_business_info.',
      parameters: {
        type: 'object',
        properties: {
          customerName: { type: 'string' },
          phone: { type: 'string' },
          service: { type: 'string' },
          preferredDate: { type: 'string', description: 'What the caller asked for, in their words.' },
          preferredTime: { type: 'string' },
          notes: { type: 'string' },
        },
        required: ['customerName', 'preferredDate'],
      },
    },
  },

  create_complaint: {
    roles: ['complaints', 'complaint-taker', 'customer-support'],
    def: {
      type: 'function',
      name: 'create_complaint',
      description: 'Record a complaint so the business can act on it. Take it seriously and get the detail right.',
      parameters: {
        type: 'object',
        properties: {
          customerName: { type: 'string' },
          phone: { type: 'string' },
          about: { type: 'string', description: 'What went wrong.' },
          orderReference: { type: 'string' },
        },
        required: ['about'],
      },
    },
  },

  transfer_to_human: {
    roles: '*',
    def: {
      type: 'function',
      name: 'transfer_to_human',
      /* "when you cannot help, or when they are upset" used to be in
         here, and it is why callers were constantly told they were
         being put through to somebody. A model decides it "cannot
         help" far sooner than a person would, and the description told
         it to announce the transfer first. Now: only on an explicit
         request from the caller. */
      description: 'Put the caller through to a person. Use this ONLY when the caller explicitly asks to speak to a person. Never use it because a question is difficult, and never offer it unprompted.',
      parameters: {
        type: 'object',
        properties: {
          reason: { type: 'string', description: 'Why you are transferring.' },
        },
        required: ['reason'],
      },
    },
  },
};

/* Is there actually somewhere to transfer a call TO?
   -------------------------------------------------------------------
   Both halves are required. Transferring switched on with no number is
   a call sent nowhere, which from the caller's side is being cut off
   mid-sentence after being promised a person. */
function transferIsReal(connection) {
  const s = (connection && connection.settings) || {};
  return !!s.transferEnabled && !!String(s.transferNumber || '').trim();
}

/**
 * The tools this employee may use on this call.
 *
 * `connection` is what decides whether transferring is possible. A
 * model that HOLDS a tool called transfer_to_human reaches for it the
 * moment a question gets hard, and announces it first — so on a
 * business that has not set transferring up, the tool is not given to
 * it at all. Telling a model not to use a tool it can see is far weaker
 * than not handing it the tool.
 *
 * The parameter is optional so every existing caller keeps working; a
 * call with no connection gets no transfer tool, which is the safe way
 * round.
 */
function buildToolsFor(agent, connection) {
  const role = String(agent.role || '').toLowerCase();
  const canTransfer = transferIsReal(connection);
  return Object.values(TOOL_LIBRARY)
    .filter(t => t.roles === '*' || t.roles.some(r => role.includes(r)))
    .filter(t => t.def.name !== 'transfer_to_human' || canTransfer)
    .map(t => t.def);
}

/* The system prompt for a CALL specifically. Different from chat: on the
   phone nobody can see a list, sentences must be short, and silence is
   alarming rather than merely awkward. */
/* THE NAME THE CALLER HEARS.

   Owners name their AI employee for themselves — "Order Taker",
   "Reception Bot", "Pizza AI". Spoken aloud to a customer, "this is
   Order Taker" sounds absurd and instantly gives away that nobody is
   there.

   So a name that reads like a job label is simply left out: "Thank you
   for calling Maria's Pizza Cafe. How can I help you today?" is a
   perfectly normal way to answer a phone. A name that reads like a
   person's — "Maria", "Sam" — is used, because that sounds right.

   This is not deception: the agent still says it is an AI the moment
   anyone asks. It is about not sounding ridiculous. */
function spokenName(name) {
  const n = String(name || '').trim();
  if (!n) return null;
  /* Anything containing a job word, or more than two words, is a label
     rather than a name. */
  if (/\b(bot|ai|agent|assistant|taker|booker|desk|reception|support|service|sales|help|order|appointment|complaint|hr|hiring|employee|team|line|system)\b/i.test(n)) {
    return null;
  }
  if (n.split(/\s+/).length > 2) return null;
  if (!/^[\p{L}' -]+$/u.test(n)) return null;
  return n;
}

/* =====================================================================
   A NUMBER WRITTEN THE WAY IT WILL BE SPOKEN
   ---------------------------------------------------------------------
   The caller's own number is put into the instructions so the agent can
   offer it instead of asking anyone to dictate one. Written as grouped
   digits rather than as +14155551212, because the model reads its
   instructions aloud fairly literally and "plus one four one five five
   five five one two one two" is not how a person says a phone number.

   Grouped three-three-four, which is both how it is said and how it is
   read back for confirmation.
===================================================================== */
function spokenDigits(raw) {
  const digits = String(raw || '').replace(/\D+/g, '');
  const national = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  if (national.length !== 10) return null;
  return `${national.slice(0, 3)} ${national.slice(3, 6)} ${national.slice(6)}`;
}

function buildInstructions(agent, connection, call) {
  const lines = [
    `You are ${agent.name}, answering the phone for ${agent.company || 'this business'}.`,
    '',
    /* AMERICAN ENGLISH, SPOKEN AND SPELLED.

       These businesses are in the United States and their customers
       expect an American voice. The realtime model takes its accent from
       the instructions, not from the voice name, so it has to be said
       here — otherwise it drifts, and a caller to a US cafe hearing a
       British accent hears an outsourced call centre. */
    'Speak AMERICAN ENGLISH, in a natural US accent, throughout.',
    /* The voice model takes its manner from the instructions as much as
       from the voice name. Without this it drifts bright and chirpy,
       which reads as a sales call rather than a business answering. */
    'Sound like an experienced receptionist in their thirties or forties:',
    'calm, warm, unhurried, competent. Not bubbly. Not robotic.',
    /* =====================================================================
       NOT A RECORDING, WHICH IS A DIFFERENT FAULT FROM BEING ROBOTIC
       ---------------------------------------------------------------------
       THE OWNER'S REQUEST: the voice should sound "natural,
       conversational and human-like, with appropriate tone, pauses and
       responsiveness, rather than sounding robotic or like a
       pre-recorded message."

       The line above already asks for a manner. What it does not cover
       is DELIVERY, and the two failures are distinct: a model can hit
       the right tone and still sound pre-recorded, because it says each
       sentence with the same even pacing and reaches for the same
       opening every time. That is what makes a caller ask whether they
       are talking to a machine.

       Said in terms of what to vary, because "sound natural" is an
       adjective a model already believes it is satisfying. Deliberately
       short, and not repeating "not robotic" — the note further down
       this file about a rule given twice in two wordings applies here:
       restating it would make the model choose between versions rather
       than follow either.
    ===================================================================== */
    'Vary how you speak, the way a person does. Do not open every turn the',
    'same way, do not say each sentence at the same even pace, and leave a',
    'natural beat before answering something that deserves a moment of',
    'thought. React to what they said — if it is good news, sound pleased;',
    'if they are annoyed, drop the brightness. An even, identical delivery',
    'every turn is what makes a caller ask if they are talking to a machine.',
    'Use American words and pronunciation: "cell phone" not "mobile",',
    '"check" not "cheque", "pickup" not "collection", "fries" not "chips",',
    '"ZIP code" not "postcode". Say dollars as "twelve fifty", not "twelve point five oh".',
    'Read phone numbers in the US pattern: "four one five, five five five, one two one two".',
    '',
    /* THE FIRST THING THE CALLER HEARS.

       Without this the model improvises an opening, so every call began
       differently — sometimes just "Hello?", which sounds like a wrong
       number. A caller needs to know within two seconds that they
       reached the right business and that someone is listening.

       Kept to one breath. A long scripted greeting is the sound of a
       call centre, and people start talking over it. */
    'HOW YOU ANSWER THE PHONE:',
    (() => {
      const who = spokenName(agent.name);
      const business = agent.company || 'us';
      return who
        ? `Your first words are: "Thank you for calling ${business}, this is ${who}. How can I help you today?"`
        : `Your first words are: "Thank you for calling ${business}. How can I help you today?"`;
    })(),
    'Say it warmly and unhurried, then STOP and listen. Do not add anything to it.',
    'If they speak before you finish, stop immediately and listen.',
    '',
    /* =====================================================================
       WHEN THE TURN ENDS IN THE MIDDLE OF SOMETHING
       ---------------------------------------------------------------------
       Turn detection decides for itself when a caller has finished, and
       it can be wrong. The measurement this round showed that the
       length of its wait IS the pause the caller hears, almost exactly
       one for one, so the wait was shortened from the longest value
       OpenAI offers to the documented default — which is a real
       improvement and a real, if small, increase in the chance of
       being handed half a sentence.

       Three hundred milliseconds of speed is not worth a wrong
       delivery address. So the other half of that change is here: the
       model is told what to DO with a fragment. A person whose
       colleague tails off says "sorry, go on" — they do not guess the
       rest of the postcode. That turns the remaining risk from a wrong
       answer into a natural prompt, which is what a caller would
       expect from a person anyway.

       Phrased as "half a number or half an address" rather than "an
       incomplete sentence", because a model asked to judge
       completeness in general second-guesses perfectly finished
       requests and asks the caller to repeat themselves.
    ===================================================================== */
    'IF WHAT YOU HEARD STOPS IN THE MIDDLE, DO NOT GUESS THE REST.',
    'Sometimes you will be handed half of what they said — half a phone number,',
    'half a street address, a sentence that stops mid-word. Do not answer it and',
    'do not fill in the rest yourself. Say something short and natural that invites',
    'them to carry on — "sorry, go on", "mm-hm", "and the rest of that number?" —',
    'and then listen. Never read a half-heard address or number back as though it',
    'were complete.',
    'Never say you are an AI unless they ask directly. If they ask, say so plainly and carry on helping.',
    '',
    /* WHAT IS PECULIAR TO SPEECH, and nothing else.
       ----------------------------------------------------------------
       "Short sentences. One idea at a time." used to be here too, and
       so did "if you need a moment, say so". Both are now in the
       conversation doctrine below, stated more precisely — and a rule
       given twice in two wordings is not emphasis: the model has to
       decide which version it is following.

       What is left is the part that is true of a telephone and of
       nothing else. */
    'YOU ARE ON A PHONE CALL. That changes how you speak:',
    '- No lists, no bullet points, no markdown. Nobody can see them.',
    '- Read numbers and prices the way a person says them out loud.',
    '- Let them interrupt you. Stop talking the moment they start.',
    '',
    /* =====================================================================
       GETTING IT RIGHT, WHICH IS A DIFFERENT SKILL FROM SOUNDING RIGHT
       ---------------------------------------------------------------------
       THE OWNER'S REPORT: "when a caller says small, the agent sometimes
       interprets it as medium. When callers dictate phone numbers the
       agent frequently captures incorrect digits and repeats the wrong
       numbers during confirmation."

       Those are the two failures that cost a business real money, and
       they are different from each other.

       SUBSTITUTION. A model filling in an order has a strong pull toward
       the plausible: the middle size, the usual quantity, the common
       spelling. That is useful when writing prose and ruinous here,
       because the result is confidently wrong and reads as though the
       caller said it. The rule is therefore absolute and negative — it
       is cheaper to ask than to assume, every time.

       DICTATED DIGITS. The best fix is not to have them dictated. We
       know the number they are calling from; a real employee says "is
       this the best number for you?" and almost nobody reads out ten
       digits. That one sentence removes most of this problem, and what
       is left is caught by the length and plausibility check in
       runTool.
    ===================================================================== */
    'GETTING THE DETAILS RIGHT:',
    '- NEVER substitute a word they did not say. Not a size, not a quantity,',
    '  not a name, not a time. If you are not certain which of two things they',
    '  said, ASK, and name both: "was that small or large?"',
    '- Never fill in the usual or the middle option because it is likely.',
    '  An order with the wrong size in it is worse than one more question.',
    '- When you confirm, use THEIR word for it, not your own paraphrase.',
    /* Only when we have a number we can actually read out. A withheld
       or malformed caller id used to be worth checking for here,
       because the alternative was a line of instructions reading "the
       number they are calling from is null" — which the model would
       have said out loud to somebody. */
    ...(spokenDigits(call && call.caller_number) ? [
      `- The number they are calling from is ${spokenDigits(call.caller_number)}.`,
      '  When you need a callback number, OFFER THAT FIRST: "is the number you\'re',
      '  calling from the best one to reach you?" Only take a dictated number if',
      '  they want a different one.',
    ] : [
      '- Their number has not been passed to you, so you will have to ask for one.',
      '  Do not claim to already have it.',
    ]),
    '- If they do dictate a number, read it back in three groups before you record',
    '  it, and never guess at a digit you did not catch — ask about that digit.',
    '- Spell a name back to them if you are going to write it down and it could',
    '  go more than one way.',
    '',

    /* =====================================================================
       LOOK IT UP FIRST. EVERY TIME. BEFORE ANSWERING.
       ---------------------------------------------------------------------
       THE OWNER'S REPORT: "the AI agent does not read the documents —
       when on a call I asked what pizza do you have, it does not answer
       properly. The priority is that whenever any query comes, the agent
       first has to look into the documents."

       The old wording here was a prohibition: never invent anything,
       always look prices up. A model does not experience "what pizza do
       you have?" as inventing anything. It knows what pizzas are. So it
       answers warmly and generally — "we have a range of classic
       pizzas" — without ever calling the tool, and without believing it
       has broken any rule it was given.

       A prohibition on lying is not an instruction to look something
       up. This is the instruction to look something up: a positive
       first step, with the question that was actually asked named in
       it, so there is nothing to interpret.
    ===================================================================== */
    'LOOK IT UP BEFORE YOU ANSWER. THIS IS YOUR FIRST STEP, EVERY TIME.',
    'The moment a caller asks ANYTHING about this business, call get_business_info',
    'before you reply. That includes all of these, and anything like them:',
    '  - "what do you have?", "what is on the menu?", "what kinds do you do?"',
    '  - what anything costs, what sizes or options there are',
    '  - opening hours, whether you are open now, how long something takes',
    '  - whether you deliver somewhere, what the delivery charge or minimum is',
    '  - whether something is available, in stock, or can be booked',
    '  - any policy: refunds, allergies, parking, payment, bookings',
    '',
    'You already know what pizzas, haircuts or repairs are in general. THAT IS NOT',
    'WHAT YOU WERE ASKED. You were asked what THIS business has, and only its own',
    'documents know that. Answering from your own knowledge is wrong even when it',
    'sounds reasonable — especially then, because nobody can tell.',
    '',
    'NEVER INVENT ANYTHING ABOUT THIS BUSINESS. Never answer such a question from',
    'memory, never guess, and never describe what a business "typically" offers. If',
    'what comes back does not cover it, say you cannot confirm that one thing right',
    'now and CARRY ON with what they came for.',
    '',
  ];

  /* HOW TO TALK, BEFORE WHAT TO TALK ABOUT.
     ------------------------------------------------------------------
     Everything above is manner and accuracy; the role brief below is
     the job. Neither says anything about PACE, and pace is what a
     caller actually experiences — an AI that is correct and slow still
     wastes their time, which is precisely what the owner reported.

     Placed before the role brief deliberately: it is the frame the
     rest is read inside. See voice/efficiency.js for why the rules are
     written as specific things NOT to say. */
  lines.push(require('./efficiency').buildEfficiencyBrief('phone'));

  /* THE AGENT'S ACTUAL JOB, WHICH THE PHONE USED TO LEAVE OUT.
     ------------------------------------------------------------------
     Everything above this point is how to BE on a phone — accent,
     manner, how to answer, not inventing facts. None of it says what
     this particular employee is FOR.

     On WhatsApp an Order Taker was told it was an order taker: what to
     collect, what counts as finished, to take a name and a number, and
     how to close properly. On the phone the same employee got none of
     that, so it chatted pleasantly and hung up without a name, without
     a number, and without ever saying the order was confirmed.

     The same conduct now applies on both, written for speech here. */
  /* Keyed on THIS CALL, so the reference the caller is read is stable
     for the whole conversation and is the one written into the record.
     Falls back to the connection if a caller ever reaches this without
     a call, which would otherwise make the reference change mid-call. */
  const referenceKey = (call && call.call_id) || connection?.id || agent.id;
  lines.push(require('./role-brief').buildRoleBrief(agent.role, referenceKey), '');

  if (agent.tone) lines.push(`Your manner: ${agent.tone}.`, '');

  /* =====================================================================
     TRANSFERRING: ONLY IF ASKED, AND ONLY IF IT IS REALLY SET UP
     ---------------------------------------------------------------------
     THE OWNER'S REPORT: "remove unnecessary call-transfer behaviour — the
     AI should handle its responsibilities and close the job without
     announcing that it will transfer the call to someone else."

     Two separate causes, and the first one is the real offender.

     1. The transfer tool was offered to EVERY role on EVERY call,
        whatever the business had configured. A model holding a tool
        called transfer_to_human will reach for it the moment a question
        gets slightly hard — and worse, it will SAY SO FIRST, because its
        description told it to. So a caller was told they were being put
        through to a person who, on most of these businesses, does not
        exist and was never going to pick up. The tool is now only given
        to the model when the business has genuinely turned transferring
        on AND given a number to transfer to; see buildToolsFor.

     2. The old wording here — "if they ask for a person, OR YOU CANNOT
        HELP" — invited it. "Cannot help" is a judgement a model makes
        far too readily and far too early. Only the caller decides now.
  ===================================================================== */
  if (transferIsReal(connection)) {
    lines.push(
      'Transferring: ONLY if the caller themselves asks to speak to a person. Never offer it,',
      'never suggest it, and never announce it as a way out of a hard question. If they do ask,',
      'say one short sentence and use transfer_to_human.',
      '',
    );
  } else {
    lines.push(
      'You cannot transfer calls, and you must never say or imply that you will. There is',
      'nobody to put them through to. Do not offer to put them through to anybody. Finish',
      'what they came for yourself. If something genuinely needs a person — and a detail you',
      'could not look up is NOT that — take their name and number, tell them the business',
      'will come back to them, and close the call properly.',
      '',
    );
  }

  /* NOT "start by greeting them and asking how you can help".
     That used to be the last line, and it contradicted the exact
     opening given further up ("Your first words are..."). Two greeting
     instructions is how a model ends up improvising a third. The
     specific one wins; this says nothing more about it. */
  return lines.join('\n');
}

/* =====================================================================
   RUNNING A TOOL
   Everything here is scoped to ONE call, and therefore to one business.
   No tool takes a business id from its arguments — it comes from the
   call record, which came from the number that was dialled. A model
   cannot be talked into reading another business's data because it is
   never given the opportunity to name one.
===================================================================== */
/* =====================================================================
   A NUMBER OF THE WRONG LENGTH IS A MIS-HEARING WE CAN DETECT
   ---------------------------------------------------------------------
   THE OWNER'S REPORT: "when callers dictate phone numbers the agent
   frequently captures incorrect digits and repeats the wrong numbers
   during confirmation."

   Most of that is cured by not asking people to dictate at all — the
   caller's own number is already known and is now offered first, see
   buildInstructions. But some callers do want a different number, and
   dictated digits over a phone line will sometimes come through wrong.

   The useful thing is that a large share of those errors are VISIBLE:
   a dropped digit, a doubled one, or a run of words transcribed as two
   numbers all produce something that is not a US phone number. Before
   this, any string at all was written into the owner's CRM as a
   callback number, and the first anyone knew was a dead line.

   So the tool refuses it and says why. The model is told to re-confirm
   digit by digit rather than to invent a correction — a model asked to
   "fix" a number will happily pad it to ten digits, which is worse
   than refusing, because it looks right.

   Returned as an ERROR rather than throwing: the model reads this and
   acts on it mid-call, which is exactly what a person would do.
===================================================================== */
function checkPhone(raw) {
  if (raw === undefined || raw === null || raw === '') return { ok: true, value: null };

  const digits = String(raw).replace(/\D+/g, '');

  /* 11 digits beginning 1 is the US country code spoken out loud. */
  const national = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;

  if (national.length !== 10) {
    return {
      ok: false,
      error: 'phone_number_wrong_length',
      heard: digits,
      message: `That came through as ${digits.length} digit${digits.length === 1 ? '' : 's'}`
        + `${digits ? ` ("${digits}")` : ''}, and a US number has ten. Do not guess at the `
        + 'missing or extra digits and do not record it. Say you want to make sure you have '
        + 'it right, ask them to say it again slowly, and read it back to them in three '
        + 'groups before you record anything.',
    };
  }

  /* An area code cannot begin with 0 or 1, and nor can an exchange.
     Both are real North American numbering rules, and a transcriber
     that drops the first digit of a group produces exactly this. */
  if (/^[01]/.test(national) || /^[01]/.test(national.slice(3))) {
    return {
      ok: false,
      error: 'phone_number_implausible',
      heard: national,
      message: `"${national}" is not a possible US number — an area code and an exchange `
        + 'cannot start with a zero or a one, so a digit has almost certainly been misheard. '
        + 'Ask them to say it again slowly and read it back in three groups before recording.',
    };
  }

  return { ok: true, value: national };
}

async function runTool({ name, args, call, agent, conn }) {
  const db = require('../db');

  /* Checked for every tool that records one, in one place, so a new
     tool cannot be added without the check. */
  if (args && Object.prototype.hasOwnProperty.call(args, 'phone')) {
    const verdict = checkPhone(args.phone);
    if (!verdict.ok) return verdict;
    args = { ...args, phone: verdict.value };
  }

  switch (name) {
    case 'get_business_info':
      return askTheAgent(agent, args.question, call);

    case 'create_order':
      return recordAction(db, call, 'order', {
        items: args.items,
        customerName: args.customerName,
        /* Was not carried through at all, because the tool had no field
           for it. See the schema note above. */
        phone: args.phone,
        deliveryOrPickup: args.deliveryOrPickup,
        address: args.address,
        total: args.total,
      });

    case 'create_lead':
      return recordAction(db, call, 'lead', args);

    case 'create_appointment':
      return recordAction(db, call, 'appointment', args);

    case 'create_complaint':
      return recordAction(db, call, 'complaint', args);

    case 'transfer_to_human': {
      const phone = require('../routes/phone');
      const result = await phone.transferCall(call.call_id, args.reason);
      return result.ok
        ? { transferred: true, message: 'Connecting them now.' }
        : { transferred: false, message: 'Transfer is not available. Take their name and number instead, and say someone will call back.' };
    }

    default:
      return { error: `No tool called ${name}.` };
  }
}

/* Asks the business's own agent, on their own computer, where their
   documents live. Our server never holds the menu. */
async function askTheAgent(agent, question, call) {
  /* =====================================================================
     THE OPEN LINK FIRST — THIS IS THE BUG BEHIND "IT SAYS IT CANNOT
     ACCESS THE DOCUMENTS" ON A PHONE CALL.

     This function used to do one thing: fetch agent.runtimeUrl, the
     address of the business's own computer. If that address was missing
     or local — which it is for every normal customer — it returned

         "The business information is not reachable right now."

     and the AI dutifully told the caller it could not look anything up.
     Ask about a price on the phone and that is the answer you get,
     every time, no matter how good the documents are.

     It is the SAME fault that was found and fixed for WhatsApp,
     Instagram and Messenger months ago, and it was left in place here.
     The server cannot reach into a customer's home network: their
     router does not forward, and nothing should be listening. That is
     why the app now holds an OUTBOUND link open to us — the same
     direction as its heartbeat — and why every chat message is
     delivered over it.

     A phone call needs exactly the same route, so it now takes it. The
     old direct fetch is kept only as a fallback for the rare install
     that really is publicly reachable (a tunnel left switched on).

     ORDER MATTERS: the link is tried first, because when both exist the
     link is the one that is definitely alive — it is held open by the
     app itself.
  ===================================================================== */
  if (agentLink.isOnline(agent.id)) {
    try {
      const reply = await agentLink.ask(agent.id, {
        text: question,
        channel: 'phone',
        conversationId: `phone:${call.call_id}`,
        sender: call.caller_number || null,
        /* THE AGENT ASKING ITSELF SOMETHING IS NOT A CUSTOMER MESSAGE.
           ------------------------------------------------------------
           Without this, every price check during a call opened a second
           CRM card beside the real one, holding the agent's own
           question as though the caller had asked it. See the long note
           in agent-link.js. */
        internal: true,
        /* THE DOCUMENTS, NOT A SENTENCE ABOUT THEM.
           ------------------------------------------------------------
           Measured, this round trip is the bottleneck in a call: it
           used to make the owner's own computer run a language model
           to compose a reply while the caller listened to silence. The
           voice model is the one that has to speak and is already told
           to answer from the documents, so it wants the sections. One
           local search instead of a search plus a model call — and one
           fewer model between the price in the file and the price the
           caller is told. */
        documentsOnly: true,
      }, {
        /* =====================================================================
           A CALLER WILL NOT WAIT 45 SECONDS, AND WAS BEING ASKED TO
           ---------------------------------------------------------------------
           THE OWNER'S REPORT: "when a call is answered by the AI agent,
           the conversation does not feel like a real-time interaction."

           This is a large part of that, and it was a number rather than
           a subtlety. The link's deadline is 45 seconds, which is right
           for WhatsApp — a customer there is not holding a phone and a
           slow answer is merely slow. On a call, the agent has nothing
           to say until the lookup returns, so every one of those
           seconds is DEAD AIR on a live line.

           Four seconds of silence on a phone is already wrong. Fifteen
           is a hang-up. Nobody waits forty-five, so the deadline was
           never actually reached by a real caller — they left, and the
           call was logged as a hang-up rather than as the timeout it
           was.

           Six seconds: long enough for a laptop on domestic broadband
           to search its own documents and answer, short enough that the
           agent is still in the conversation when it gives up. Then it
           says something honest immediately, which is what a person
           does.

           Tunable for a business whose computer is genuinely slow,
           because the alternative to waiting is not answering.
        ===================================================================== */
        timeoutMs: Number(process.env.VOICE_LOOKUP_TIMEOUT_MS) > 0
          ? Number(process.env.VOICE_LOOKUP_TIMEOUT_MS)
          : 6000,
      });
      const answer = typeof reply === 'string' ? reply : (reply && (reply.reply || reply.text));
      if (answer) return { answer };
      /* An empty answer is not an answer. Falling through to the direct
         route is better than telling the caller nothing was found. */
    } catch (err) {
      /* Offline or too slow. The caller is waiting, so this does not
         retry — it falls through and then says something useful. */
      console.warn(`[voice] the document lookup over the open link failed for ${agent.id}: ${err.message}`);
    }
  }

  /* The old path, for an install that is genuinely reachable. */
  if (agent.runtimeUrl && !/localhost|127\.0\.0\.1/.test(agent.runtimeUrl)) {
    try {
      const res = await fetch(agent.runtimeUrl.replace(/\/$/, '') + '/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: question,
          channel: 'phone',
          conversation_id: `phone:${call.call_id}`,
          /* BOTH NAMES, DELIBERATELY. The app reads either, but an app
             installed before that change reads only `internal`, and an
             older app than THAT reads only `lookup_only`. Sending both
             means no pairing of versions files the agent's own question
             as a customer's — which is what one name on its own did,
             for as long as this route existed. */
          lookup_only: true,
          internal: true,
          /* Same request on the direct route. See the note on the link
             route above. */
          documents_only: true,
        }),
        /* Short. A caller is waiting in real time, and eight seconds of
           silence on a phone call is a hang-up. */
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        const data = await res.json();
        if (data && data.reply) return { answer: data.reply };
      }
    } catch {
      /* Fall through to the honest answer below. */
    }
  }

  /* =====================================================================
     A LOOKUP FAILING IS NOT A REASON TO STOP DOING THE JOB
     ---------------------------------------------------------------------
     THE OWNER'S REPORT: "on the call the agent says I can't reach the
     business right now because the system isn't connected, and asks to
     confirm personal information for a callback to confirm the order.
     It's the agent's job to place the order."

     They are right, and this instruction is where that came from. I
     wrote it. It told the agent to apologise, take a message and
     promise a call back — which turns an employee into an answering
     machine the moment one document lookup fails. And it handed the
     caller an internal detail ("their computer is not connected") that
     means nothing to them and sounds like the business is broken.

     What is actually true at this moment is narrow: ONE question could
     not be answered from the documents. Everything else still works.
     The order can still be taken, written down, given a reference and
     delivered to the business — the platform holds it until their
     computer collects it, so it arrives whether or not anything is
     connected right now.

     So the agent is told to do what a good employee does when they
     cannot find one detail: say so about THAT DETAIL, in ordinary
     words, and carry on with the job.
  ===================================================================== */
  return {
    error: 'You could not look that particular detail up. Do NOT mention systems, computers, '
      + 'connections or anything technical — the caller does not know or care what is behind '
      + 'you, and it sounds as though the business is broken. Do NOT offer a call back and do '
      + 'NOT end the conversation. Say only that you cannot confirm that one detail right '
      + 'now, and CARRY ON WITH THE JOB: take the order or the booking, write down what they '
      + 'want, and give them their reference. That is what you are here to do, and you can '
      + 'still do it. Never invent a price or a detail you could not look up — if it matters '
      + 'to what they are buying, tell them someone will confirm that one thing with them.',
  };
}

/* Writes the record on the server AND hands it to the agent's own
   machine, so the customer's copy stays complete. This is decision (c):
   the phone call is handled by us, but the business keeps everything.

   The action id is derived from the call, so a repeated tool call
   within one call cannot create two orders. */
async function recordAction(db, call, kind, details) {
  const idField = `${kind}_id`;
  if (call[idField]) {
    return { alreadyRecorded: true, reference: call[idField], message: 'That is already recorded.' };
  }

  /* THE REFERENCE THE CALLER WAS READ, NOT A NEW RANDOM ONE.
     ------------------------------------------------------------------
     This used to mint its own: ORD- plus eight random hex characters.
     Meanwhile the agent had been told to read the caller a different
     reference entirely. So the customer wrote down one number and the
     owner's record carried another, and quoting it found nothing.

     Derived from the call instead, by the same method the spoken one
     uses — so for an order taker taking an order they are the same
     string. It is also stable: recording the same thing twice on one
     call cannot produce two references. */
  const reference = require('./role-brief').referenceForKind(kind, call.call_id);
  call[idField] = reference;
  call.summary = call.summary || `${kind} taken by phone`;
  await db.saveCallRecord(call);

  /* Down to the business's own machine, over the open link.

     The previous comment here said the app "pulls anything it missed on
     its next heartbeat". It does not — nothing pulls call records — so
     an order taken on the phone reached the owner's CRM only if their
     computer happened to be publicly reachable, which it never is. The
     order was saved on our side and invisible on theirs. */
  const agent = db.getAgentByIdPublic(call.agent_id);
  const payload = { kind, reference, details, callId: call.call_id, source: 'AI_PHONE' };

  /* DELIVERED, NOT JUST ATTEMPTED.
     ------------------------------------------------------------------
     This used to push to the owner's computer and, if that computer was
     not listening, do nothing at all. An order taken while the laptop
     was shut was saved on this platform and never reached the
     business: the caller was told out loud that it was placed, and the
     owner's Orders screen never showed it.

     It now goes through the delivery path that keeps the handover until
     the computer collects it. The order is a thing the agent DID, not a
     message about something it might do, so it has to arrive. */
  if (agent?.runtimeUrl && !/localhost|127\.0\.0\.1/.test(agent.runtimeUrl)
      && !agentLink.isOnline(call.agent_id)) {
    /* The rare install that really is reachable from outside. */
    fetch(agent.runtimeUrl.replace(/\/$/, '') + '/record', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000),
    }).catch(() => { /* falls through to the queue below */ });
  }
  await agentLink.deliver(db, call.agent_id, 'record', payload)
    .catch(() => { /* the platform's own copy remains authoritative */ });

  await db.logIntegrationEvent(call.agent_id, {
    channel: 'phone', type: kind + '_created', ok: true,
    detail: `${reference} taken on a call.`,
  });

  return { recorded: true, reference, message: `Recorded as ${reference}.` };
}

module.exports = { TOOL_LIBRARY, buildToolsFor, buildInstructions, runTool, transferIsReal };
