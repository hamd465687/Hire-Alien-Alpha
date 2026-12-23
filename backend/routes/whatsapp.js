/* =====================================================================
   routes/whatsapp.js
   Real WhatsApp support via Twilio's WhatsApp API. Forwards each
   incoming message to the business's own Runtime — the same /chat
   endpoint the website widget and phone calls use.
===================================================================== */

const express = require('express');
const db = require('../db');
const { verifyTwilioSignature } = require('../middleware');

const router = express.Router();

function escapeXml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function sendTwiml(res, inner) {
  res.type('text/xml').send(`<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>`);
}

async function askRuntime(agent, message, conversationId) {
  if (!agent.runtimeUrl) {
    throw new Error('This agent has no Runtime address configured yet.');
  }
  const url = agent.runtimeUrl.replace(/\/$/, '') + '/chat';
  const started = Date.now();
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, channel: 'whatsapp', conversation_id: conversationId }),
  });
  if (!r.ok) throw new Error(`Runtime returned ${r.status}`);
  const data = await r.json();
  return { reply: data.reply, ms: Date.now() - started };
}

router.post('/incoming/:agentId', verifyTwilioSignature, async (req, res) => {
  const agent = db.getAgentByIdPublic(req.params.agentId);
  if (!agent) {
    return sendTwiml(res, `<Message>Sorry, this WhatsApp number is not set up correctly.</Message>`);
  }

  const incomingText = req.body.Body;
  const fromNumber = req.body.From;
  if (!incomingText) {
    return sendTwiml(res, `<Message>Sorry, I couldn't read that message. Could you try again?</Message>`);
  }

  try {
    const { reply, ms } = await askRuntime(agent, incomingText, fromNumber);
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
    sendTwiml(res, `<Message>${escapeXml(reply)}</Message>`);
  } catch (err) {
    console.error('[whatsapp] Error reaching Runtime:', err.message);
    sendTwiml(res, `<Message>Sorry, I'm having trouble connecting right now. Please try again shortly.</Message>`);
  }
});

module.exports = router;
