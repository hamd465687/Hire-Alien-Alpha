/* =====================================================================
   routes/support.js
   A real, working support ticket system — not a mailto: link
   pretending to be a helpdesk.
===================================================================== */

const express = require('express');
const db = require('../db');

const router = express.Router();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function tryAttachUser(req) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return null;
  try {
    const jwt = require('jsonwebtoken');
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    return payload.userId;
  } catch {
    return null;
  }
}

router.post('/ticket', async (req, res) => {
  const name = typeof req.body.name === 'string' ? req.body.name.trim().slice(0, 120) : '';
  const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase().slice(0, 200) : '';
  const subject = typeof req.body.subject === 'string' ? req.body.subject.trim().slice(0, 200) : '';
  const message = typeof req.body.message === 'string' ? req.body.message.trim().slice(0, 4000) : '';

  if (!name || !email || !subject || !message) {
    return res.status(400).json({ error: 'Name, email, subject, and message are all required.' });
  }
  if (!EMAIL_RE.test(email)) {
    return res.status(400).json({ error: 'Please enter a valid email address.' });
  }

  const userId = tryAttachUser(req);
  const ticket = await db.createSupportTicket({ name, email, subject, message, userId });
  res.status(201).json({ ok: true, ticketId: ticket.id });
});

/* =====================================================================
   ONE ADMIN KEY FOR THE WHOLE PANEL
   ---------------------------------------------------------------------
   THE OWNER'S REPORT: "in the admin panel of the website, when I click
   on support tickets it says set admin token in the backend .env."

   They had already set a key. There were just TWO NAMES for it.

   Every other part of the admin panel authenticates with ADMIN_KEY,
   which is what the manual tells you to set and what the panel's own
   login box asks for. This one route demanded a second, different
   variable called ADMIN_TOKEN — so an owner who had set up the panel
   correctly, and was already logged into it, hit a dead end on one
   page telling them to go and set something they had never heard of.

   Nothing about support tickets needs a separate secret. It reads the
   same key as the rest of the panel, over the same header, with the
   same minimum length. ADMIN_TOKEN still works for anyone who set it,
   and X-Admin-Token is still accepted, so no existing deployment
   breaks.
===================================================================== */
const MIN_KEY_LENGTH = 24;

function adminKey() {
  return process.env.ADMIN_KEY || process.env.ADMIN_TOKEN || '';
}

router.get('/tickets', (req, res) => {
  const configured = adminKey();

  if (!configured) {
    /* Named, so the owner can act on it without going to look for the
       answer. The same words the rest of the panel uses. */
    return res.status(503).json({
      error: 'The admin panel is not switched on for this deployment.',
      code: 'admin_key_unset',
      fix: `Set ADMIN_KEY in your hosting environment to at least ${MIN_KEY_LENGTH} random `
         + 'characters, then redeploy. Generate one with: openssl rand -hex 32',
      where: 'Render → your service → Environment → Add Environment Variable',
    });
  }

  if (configured.length < MIN_KEY_LENGTH) {
    return res.status(503).json({
      error: 'The admin key is too short to be safe, so the admin panel is switched off.',
      code: 'admin_key_weak',
      fix: `ADMIN_KEY must be at least ${MIN_KEY_LENGTH} characters. Generate one with: openssl rand -hex 32`,
    });
  }

  /* Either header: the panel sends X-Admin-Key like every other admin
     call, and X-Admin-Token is kept for anything already using it. */
  const provided = req.headers['x-admin-key'] || req.headers['x-admin-token'] || '';

  /* Constant time, because a fast reject on the first wrong byte leaks
     how much of a guessed key was right. */
  const a = Buffer.from(String(provided));
  const b = Buffer.from(configured);
  const ok = a.length === b.length && require('crypto').timingSafeEqual(a, b);
  if (!ok) {
    return res.status(401).json({ error: 'That admin key is not right.' });
  }

  res.json({ tickets: db.getAllSupportTickets() });
});

module.exports = router;
