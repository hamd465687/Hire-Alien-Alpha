/* =====================================================================
   routes/voice.js
   Real phone-call support via Twilio — both directions: inbound (a
   customer calls the business) and outbound (the dialer — the
   business triggers a call to a lead).

   ⚠️ Outbound calling has real legal requirements in most places (e.g.
   the US TCPA). Only call numbers you have proper consent to call.
===================================================================== */

const express = require('express');
const db = require('../db');
/* The male/female choice the owner made when they hired this
   employee. One place, shared with the realtime bridge — see
   voice/voice-choice.js. */
const voiceChoice = require('../voice/voice-choice');
const { requireAuth, verifyTwilioSignature } = require('../middleware');

const router = express.Router();

function escapeXml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function twiml(inner) {
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>`;
}

function sendTwiml(res, inner) {
  res.type('text/xml').send(twiml(inner));
}

/* A phone caller is waiting in silence while this runs, so it is bound
   by a hard timeout. Without one, an agent whose computer went to sleep
   leaves the caller listening to nothing until Twilio gives up — the
   worst possible experience, and one the business never sees.

   Ten seconds is deliberate: long enough for a slow model, short enough
   that a person has not yet assumed the line is dead. */
const VOICE_TIMEOUT_MS = 10000;

async function askRuntime(agent, message, conversationId) {
  if (!agent.runtimeUrl) {
    throw new Error('no-runtime');
  }
  /* A localhost address means the agent has not been opened to the
     internet — this server cannot reach the business's own machine.
     Caught here so the caller gets a sentence rather than a stack
     trace's worth of silence. */
  if (/^https?:\/\/(localhost|127\.0\.0\.1)/.test(agent.runtimeUrl)) {
    throw new Error('not-public');
  }

  const url = agent.runtimeUrl.replace(/\/$/, '') + '/chat';
  const started = Date.now();
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, channel: 'voice', conversation_id: conversationId }),
      signal: AbortSignal.timeout(VOICE_TIMEOUT_MS),
    });
    if (!r.ok) throw new Error(`Runtime returned ${r.status}`);
    const data = await r.json();
    if (!data.reply) throw new Error('empty-reply');
    return { reply: data.reply, ms: Date.now() - started };
  } catch (err) {
    if (err.name === 'TimeoutError') throw new Error('timeout');
    if (/fetch failed|ECONNREFUSED|ENOTFOUND/i.test(err.message)) throw new Error('unreachable');
    throw err;
  }
}

/* What the caller actually hears when something is wrong. Every branch
   says a complete, polite sentence — never a technical message, and
   never silence. */
function spokenFallback(reason, agentName) {
  switch (reason) {
    case 'no-runtime':
    case 'not-public':
      return `Sorry, ${escapeXml(agentName)} is not available right now. Please try again shortly.`;
    case 'timeout':
      return 'Sorry, that is taking longer than expected. Please call back in a moment.';
    case 'unreachable':
      return 'Sorry, we cannot take your call right now. Please try again shortly.';
    default:
      return 'Sorry, something went wrong on our side. Please try again shortly.';
  }
}

router.post('/incoming/:agentId', verifyTwilioSignature, async (req, res) => {
  const agent = db.getAgentByIdPublic(req.params.agentId);
  if (!agent) return sendTwiml(res, `<Say>Sorry, this number is not set up correctly.</Say>`);

  const greeting = `Hi, you've reached ${escapeXml(agent.name)}. How can I help you today?`;
  /* The voice the owner chose. This path spoke in the carrier's default
     whatever they had picked. */
  const v = voiceChoice.carrierVoiceForAgent(agent);
  sendTwiml(res, `
    <Gather input="speech" action="/api/voice/gather/${req.params.agentId}" method="POST" speechTimeout="auto">
      <Say voice="${v}">${greeting}</Say>
    </Gather>
    <Say voice="${v}">Sorry, I didn't catch that. Goodbye.</Say>
  `);
});

router.post('/outbound-answer/:agentId', verifyTwilioSignature, async (req, res) => {
  const agent = db.getAgentByIdPublic(req.params.agentId);
  if (!agent) return sendTwiml(res, `<Say>Sorry, this call can't be completed.</Say>`);

  const owner = db.findUserById(agent.ownerId);
  const companyName = owner?.company || 'our team';
  const greeting = `Hi, this is ${escapeXml(agent.name)}, calling on behalf of ${escapeXml(companyName)}. Do you have a moment to talk?`;
  /* An OUTGOING call, which the owner named explicitly. */
  const v = voiceChoice.carrierVoiceForAgent(agent);
  sendTwiml(res, `
    <Gather input="speech" action="/api/voice/gather/${req.params.agentId}" method="POST" speechTimeout="auto">
      <Say voice="${v}">${greeting}</Say>
    </Gather>
    <Say voice="${v}">No problem, I'll try again another time. Goodbye.</Say>
  `);
});

router.post('/gather/:agentId', verifyTwilioSignature, async (req, res) => {
  const agent = db.getAgentByIdPublic(req.params.agentId);
  if (!agent) return sendTwiml(res, `<Say>Sorry, this call can't be completed.</Say>`);

  const speech = req.body.SpeechResult;
  const callSid = req.body.CallSid;
  /* The owner's choice, for every sentence this route speaks. These are
     the lines that carry the actual conversation on this path, so they
     are the ones that most need to be the right voice — a greeting in
     one voice and the whole conversation in another would be worse than
     not offering the choice. */
  const v = voiceChoice.carrierVoiceForAgent(agent);
  if (!speech) {
    return sendTwiml(res, `
      <Gather input="speech" action="/api/voice/gather/${req.params.agentId}" method="POST" speechTimeout="auto">
        <Say voice="${v}">Sorry, I didn't catch that. Could you say that again?</Say>
      </Gather>
      <Say voice="${v}">Goodbye.</Say>
    `);
  }

  try {
    const { reply, ms } = await askRuntime(agent, speech, callSid);
    // NOTE: usage is deliberately NOT recorded here.
    //
    // The Runtime already reports every message it answers via
    // POST /api/runtime/:agentId/stats — including messages that
    // arrived through this channel, because they reach the Runtime's
    // /chat endpoint exactly like a website message does.
    //
    // Recording it here as well counted every phone call and WhatsApp
    // message TWICE, inflating the customer's analytics by 100% on
    // those two channels while the website widget stayed accurate.

    sendTwiml(res, `
      <Gather input="speech" action="/api/voice/gather/${req.params.agentId}" method="POST" speechTimeout="auto">
        <Say voice="${v}">${escapeXml(reply)}</Say>
      </Gather>
      <Say voice="${v}">Goodbye.</Say>
    `);
  } catch (err) {
    console.error('[voice] Error reaching Runtime:', err.message);
    /* Say something specific to WHY, so a caller is not left guessing —
       and so the business owner reading the log can tell an offline
       agent from a slow one. */
    const fallbackAgent = db.getAgentByIdPublic(req.params.agentId);
    sendTwiml(res, `<Say voice="${voiceChoice.carrierVoiceForAgent(fallbackAgent)}">`
      + `${spokenFallback(err.message, fallbackAgent ? fallbackAgent.name : 'this business')}</Say>`);
  }
});

/* THE DIALER — triggered by the logged-in business, not by Twilio. */
router.post('/call-out/:agentId', requireAuth, async (req, res) => {
  const agent = db.getAgentById(req.params.agentId, req.userId);
  if (!agent) return res.status(404).json({ error: 'Agent not found.' });

  const { to } = req.body;
  if (!to || typeof to !== 'string') {
    return res.status(400).json({ error: 'Provide a "to" phone number in E.164 format, e.g. +15551234567.' });
  }

  /* THE BUSINESS'S OWN TWILIO, NOT OURS.

     This used to read TWILIO_ACCOUNT_SID from the platform environment,
     which means every customer's outbound calls were placed from OUR
     account and billed to US. A call centre running a thousand calls a
     day would have arrived as our bill, and their own Twilio account —
     the one they connected on the Channels page — sat unused.

     The dialer is THEIR line. They connect their account precisely so
     their AI can answer and call from their own numbers, with their own
     caller ID and their own minutes. */
  const { PUBLIC_BACKEND_URL } = process.env;

  const binding = db.getChannelBindings(agent.id, req.userId)?.voice;
  if (!binding) {
    return res.status(503).json({
      error: 'Connect your dialer first.',
      hint: 'Channels → Dialer → paste your Twilio Account SID and Auth Token.',
    });
  }

  let secrets;
  try {
    secrets = db.decryptChannelSecrets(binding);
  } catch {
    return res.status(503).json({ error: 'Your dialer credentials could not be read. Reconnect it.' });
  }

  const TWILIO_ACCOUNT_SID = secrets.accountSid;
  const TWILIO_AUTH_TOKEN = secrets.authToken;
  /* The number to call FROM: whichever of their own numbers they chose,
     falling back to the first one on their account. */
  const TWILIO_PHONE_NUMBER = req.body?.from || secrets.callerId || secrets.phoneNumber;

  if (!TWILIO_ACCOUNT_SID || !TWILIO_AUTH_TOKEN) {
    return res.status(503).json({ error: 'Your dialer is missing its credentials. Reconnect it.' });
  }
  if (!TWILIO_PHONE_NUMBER) {
    return res.status(400).json({
      error: 'Choose which of your numbers to call from.',
      hint: 'Pick one in Channels → Dialer, or pass it as "from".',
    });
  }
  if (!PUBLIC_BACKEND_URL) {
    return res.status(503).json({
      error: 'PUBLIC_BACKEND_URL is not set in backend/.env.',
      hint: 'Twilio needs a public URL to call back when the person answers — localhost will not work.',
    });
  }

  try {
    const answerUrl = `${PUBLIC_BACKEND_URL.replace(/\/$/, '')}/api/voice/outbound-answer/${agent.id}`;
    const basicAuth = Buffer.from(`${TWILIO_ACCOUNT_SID}:${TWILIO_AUTH_TOKEN}`).toString('base64');

    const twilioRes = await fetch(
      `${process.env.TWILIO_API_BASE || 'https://api.twilio.com/2010-04-01'}/Accounts/${TWILIO_ACCOUNT_SID}/Calls.json`,
      {
        method: 'POST',
        headers: {
          'Authorization': `Basic ${basicAuth}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ To: to, From: TWILIO_PHONE_NUMBER, Url: answerUrl }).toString(),
      }
    );

    const twilioData = await twilioRes.json();
    if (!twilioRes.ok) {
      return res.status(502).json({ error: 'Twilio rejected the call request.', detail: twilioData.message || twilioData });
    }

    res.json({ ok: true, callSid: twilioData.sid, status: twilioData.status, to, from: TWILIO_PHONE_NUMBER });
  } catch (err) {
    console.error('[voice] Outbound call error:', err.message);
    res.status(500).json({ error: 'Could not place the call.', detail: err.message });
  }
});

module.exports = router;
