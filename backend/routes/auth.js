/* =====================================================================
   routes/auth.js
   Real authentication: passwords are hashed with bcrypt before ever
   touching the database (never stored in plain text), and sessions
   are real signed JWTs, not a flag sitting in localStorage.
===================================================================== */

const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('../db');
const mailer = require('../mailer');
const { requireAuth } = require('../middleware');
/* Needed to drop a business's Meta subscriptions when they close their
   account, while their tokens still work. See /delete-account. */
const registry = require('../channels/registry');
/* Phone numbers are bought automatically per AI employee, so closing an
   account has to hand them back — see the note at the release call. */
const autoNumber = require('../voice/auto-number');
registry.loadAll();

const router = express.Router();
const SALT_ROUNDS = 12;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function signToken(user) {
  return jwt.sign({ userId: user.id }, process.env.JWT_SECRET, { expiresIn: '30d' });
}

function publicUser(user) {
  const { passwordHash, ...rest } = user;
  return rest;
}

router.post('/signup', async (req, res) => {
  const name = typeof req.body.name === 'string' ? req.body.name.trim().slice(0, 120) : '';
  const company = typeof req.body.company === 'string' ? req.body.company.trim().slice(0, 120) : '';
  const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase().slice(0, 200) : '';
  const password = typeof req.body.password === 'string' ? req.body.password : '';

  if (!name || !company || !email || !password) {
    return res.status(400).json({ error: 'All fields are required.' });
  }
  if (!EMAIL_RE.test(email)) {
    return res.status(400).json({ error: 'Please enter a valid email address.' });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  }
  if (password.length > 200) {
    return res.status(400).json({ error: 'Password is too long.' });
  }
  if (db.findUserByEmail(email)) {
    return res.status(409).json({ error: 'Could not create an account with those details.' });
  }

  const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
  const user = await db.createUser({ name, company, email, passwordHash, businessType: req.body.businessType || null });
  const token = signToken(user);
  res.status(201).json({ token, user: publicUser(user) });
});

router.post('/login', async (req, res) => {
  const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase().slice(0, 200) : '';
  const password = typeof req.body.password === 'string' ? req.body.password : '';

  if (!email || !password) {
    return res.status(400).json({ error: 'Email and password are required.' });
  }

  const user = db.findUserByEmail(email);
  const hashToCheck = user?.passwordHash || '$2a$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinva';
  const valid = await bcrypt.compare(password, hashToCheck);

  if (!user || !valid) {
    return res.status(401).json({ error: 'No account matches that email and password.' });
  }

  const token = signToken(user);
  res.json({ token, user: publicUser(user) });
});

router.get('/me', requireAuth, (req, res) => {
  const user = db.findUserById(req.userId);
  if (!user) return res.status(404).json({ error: 'Account not found.' });
  res.json({ user: publicUser(user) });
});

/* =====================================================================
   ACCOUNT SETTINGS
===================================================================== */
router.patch('/me', requireAuth, async (req, res) => {
  const { name, company } = req.body || {};
  if (name !== undefined && (typeof name !== 'string' || !name.trim())) {
    return res.status(400).json({ error: 'Your name cannot be empty.' });
  }
  if (company !== undefined && (typeof company !== 'string' || !company.trim())) {
    return res.status(400).json({ error: 'Your business name cannot be empty.' });
  }
  const user = await db.updateUserProfile(req.userId, { name, company });
  if (!user) return res.status(404).json({ error: 'Account not found.' });
  res.json({ ok: true, user: publicUser(user) });
});

router.post('/change-password', requireAuth, async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  const user = db.findUserById(req.userId);
  if (!user) return res.status(404).json({ error: 'Account not found.' });

  if (!currentPassword || !newPassword) {
    return res.status(400).json({ error: 'Enter your current password and the new one.' });
  }
  /* The current password is required even though they are signed in.
     A left-open laptop is the usual way an account is taken over, and
     without this anyone at that machine could lock the owner out. */
  const ok = await bcrypt.compare(currentPassword, user.passwordHash || '');
  if (!ok) return res.status(401).json({ error: 'That is not your current password.' });

  if (String(newPassword).length < 12) {
    return res.status(400).json({ error: 'Choose a password of at least 12 characters.' });
  }
  if (currentPassword === newPassword) {
    return res.status(400).json({ error: 'The new password must be different from the old one.' });
  }

  await db.setUserPasswordHash(req.userId, await bcrypt.hash(newPassword, SALT_ROUNDS));
  res.json({ ok: true, message: 'Your password has been changed.' });
});

module.exports = router;

/* =====================================================================
   PASSWORD RESET
   Without this, a user who forgets their password is locked out of a
   paid account permanently. That is not an edge case — it is the most
   common support request any subscription product receives.
===================================================================== */

/* Step 1 — request a reset link.

   SECURITY: this ALWAYS returns the same success response, whether or
   not the email exists. Responding differently would turn this into a
   free account-enumeration oracle, letting anyone discover which email
   addresses have accounts here. */
router.post('/forgot-password', async (req, res) => {
  const { email } = req.body;
  const genericResponse = {
    ok: true,
    message: 'If an account exists for that email, a reset link is on its way.',
  };

  if (!email || typeof email !== 'string' || !EMAIL_RE.test(email)) {
    return res.json(genericResponse); // still generic — no enumeration
  }

  const user = db.findUserByEmail(email);
  if (!user) return res.json(genericResponse);

  try {
    const rawToken = await db.createPasswordResetToken(user.id);
    const base = (process.env.PUBLIC_SITE_URL || 'http://localhost:8080').replace(/\/$/, '');
    const resetUrl = `${base}/reset-password.html?token=${rawToken}`;
    const result = await mailer.sendPasswordReset(user.email, resetUrl);

    // Surface mail misconfiguration to the operator without ever
    // leaking account existence to the caller.
    if (!result.sent) {
      console.warn('[auth] Reset link generated but email not delivered:', result.reason);
    }
  } catch (err) {
    console.error('[auth] Password reset request failed:', err.message);
  }

  return res.json(genericResponse);
});

/* Step 2 — check a token is still good, so the reset page can show a
   clear "this link expired" message instead of failing at submit. */
router.get('/reset-password/:token', (req, res) => {
  const userId = db.verifyPasswordResetToken(req.params.token);
  if (!userId) {
    return res.status(400).json({ valid: false, error: 'This reset link is invalid, already used, or expired.' });
  }
  res.json({ valid: true });
});

/* Step 3 — actually set the new password. */
router.post('/reset-password', async (req, res) => {
  const { token, password } = req.body;

  if (!token || typeof token !== 'string') {
    return res.status(400).json({ error: 'Missing reset token.' });
  }
  if (!password || typeof password !== 'string' || password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  }

  const userId = db.verifyPasswordResetToken(token);
  if (!userId) {
    return res.status(400).json({ error: 'This reset link is invalid, already used, or expired.' });
  }

  const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
  const done = await db.consumePasswordResetToken(token, passwordHash);
  if (!done) {
    return res.status(400).json({ error: 'This reset link is invalid, already used, or expired.' });
  }

  res.json({ ok: true, message: 'Your password has been changed. You can sign in now.' });
});

/* =====================================================================
   CLOSING AN ACCOUNT, AND ACTUALLY DELETING THE DATA
   ---------------------------------------------------------------------
   WHY THIS HAD TO EXIST BEFORE APPLYING TO META.

   Meta's Data Protection Assessment asks how a developer "uses, shares,
   protects and deletes Platform Data", and specifically how people can
   request deletion. Meta's Developer Data Use Policy carries the
   deletion obligation itself.

   We already answer Meta's own deletion callback, which covers an
   END USER asking to be forgotten. But there was no way for a BUSINESS
   — our actual customer — to close their account and have their data
   removed. Their Meta access tokens would have stayed in our vault
   indefinitely, which is both a failed assessment answer and, under the
   GDPR, a failure to honour erasure.

   WHAT IS DELETED, and the order matters: the Meta subscription is
   dropped FIRST, while the token still works. Deleting our copy first
   would leave Meta forwarding that business's customer messages to a
   webhook that no longer knows who they belong to.

   The password is required even though they are signed in: this cannot
   be undone, and a left-open laptop is the usual way an account is
   taken over.
===================================================================== */
router.post('/delete-account', requireAuth, async (req, res) => {
  const { password, confirm } = req.body || {};
  const user = db.findUserById(req.userId);
  if (!user) return res.status(404).json({ error: 'Account not found.' });

  if (!password) {
    return res.status(400).json({ error: 'Enter your password to confirm.' });
  }
  const ok = await bcrypt.compare(String(password), user.passwordHash || '');
  if (!ok) return res.status(401).json({ error: 'That password is not correct.' });

  /* A typed confirmation, because there is no undo and no backup of
     this for the customer to ask us for afterwards. */
  if (String(confirm || '').trim().toUpperCase() !== 'DELETE') {
    return res.status(400).json({
      error: 'Type DELETE to confirm. This removes your account, your AI employees, and every '
        + 'channel you have connected. It cannot be undone.',
    });
  }

  /* Meta first, while the tokens are still valid. A failure here must
     not block the deletion — the customer asked to be removed, and
     leaving their data in place because a third party was unreachable
     is the wrong way round. */
  const unsubscribed = [];
  const failed = [];
  for (const agent of db.getAgentsForUser(req.userId)) {
    for (const channelId of ['whatsapp', 'instagram', 'messenger']) {
      const bindings = db.getChannelBindings(agent.id, req.userId) || {};
      if (!bindings[channelId]) continue;
      try {
        const adapter = registry.create(channelId, {
          config: { agentId: agent.id, tenantId: req.userId },
          secrets: db.decryptChannelSecrets(bindings[channelId]),
          log: () => {},
        });
        if (typeof adapter.disconnect === 'function') await adapter.disconnect();
        unsubscribed.push(`${agent.id}:${channelId}`);
      } catch (err) {
        failed.push(`${channelId} (${err.message})`);
      }
    }
  }

  /* GIVE EVERY PHONE NUMBER BACK, BEFORE THE RECORD OF THEM GOES.
     -------------------------------------------------------------------
     Numbers are bought automatically for each AI employee now, so an
     account closing without releasing them leaves one monthly charge
     per employee, owned by us, attached to a customer who no longer
     exists and answering nobody. Nothing in the account would be left
     to find them by afterwards.

     Done in the same spirit as the Meta step above: a carrier that
     refuses is logged and never blocks the deletion. Somebody asking
     to be removed must always be removed. */
  let numbersReleased = 0;
  for (const agent of db.getAgentsForUser(req.userId)) {
    try {
      const r = await autoNumber.releaseAgentNumbers({
        userId: req.userId, agentId: agent.id,
        log: (m, level) => console[level === 'error' ? 'error' : 'log'](`[auto-number] ${m}`),
      });
      numbersReleased += r.released.length;
    } catch (err) {
      console.error(`[auto-number] could not release numbers for ${agent.id} while deleting `
        + `account ${req.userId}: ${err.message}. They may still be billing.`);
    }
  }

  const removed = await db.deleteAccountAndData(req.userId);

  if (numbersReleased) {
    console.log(`[auth] ${numbersReleased} phone number(s) released back to the carrier.`);
  }

  console.log(`[auth] account ${req.userId} deleted at the owner's request: `
    + `${removed.agents} agent(s), ${removed.channels} channel binding(s). `
    + `Meta subscriptions dropped: ${unsubscribed.length}.`);

  res.json({
    ok: true,
    deleted: removed,
    metaDisconnected: unsubscribed.length,
    /* Said plainly rather than hidden: if Meta could not be reached, the
       business should remove the app on their side too. */
    note: failed.length
      ? 'Your data has been deleted here. We could not reach Meta to unsubscribe '
        + `${failed.join(', ')} — please also remove the app in your Meta settings.`
      : 'Your account and all of its data have been deleted, and your channels have been '
        + 'unsubscribed from Meta.',
  });
});
