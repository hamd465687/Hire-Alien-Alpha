/* =====================================================================
   routes/dashboard.js — the bell, and the activity graph
   ---------------------------------------------------------------------
   Two things the dashboard had no way to show, both asked for by the
   owner:

     "there is no notifications alarm-type icon in which notifications
      from the admin or other regarding account come into"

     "there is no AI activity graph shown anywhere, like it should be
      real up-to-date daily activity performance"

   Both read only this business's own records, through their own
   session. Counts and durations only — no conversation content passes
   through here, and there is no parameter through which it could.
===================================================================== */
const express = require('express');
const router = express.Router();
const db = require('../db');
const activity = require('../activity');
const { requireAuth } = require('../middleware');

router.use(requireAuth);

/* ---------------------------------------------------------------------
   THE BELL
--------------------------------------------------------------------- */
router.get('/notifications', (req, res) => {
  /* The unread count is sent with the list so the bell's badge and the
     panel can never disagree — two calls would let them. */
  res.json({
    notifications: db.listNotifications(req.userId, { limit: Number(req.query.limit) || 30 }),
    unread: db.countUnreadNotifications(req.userId),
  });
});

router.post('/notifications/read', async (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : null;
  const changed = await db.markNotificationsRead(req.userId, ids);
  res.json({ ok: true, marked: changed, unread: db.countUnreadNotifications(req.userId) });
});

/* ---------------------------------------------------------------------
   THE ACTIVITY GRAPH
--------------------------------------------------------------------- */
router.get('/activity', (req, res) => {
  const days = Math.min(90, Math.max(7, Number(req.query.days) || 14));

  const agents = db.getAgentsForUser(req.userId) || [];

  /* Enough calls to cover the window without reading the whole history:
     a very busy business doing fifty calls a day for ninety days is
     4,500, and the cap is generous rather than exact because a missing
     call would understate a day. */
  const since = new Date(Date.now() - days * 86400000).toISOString();
  const calls = db.listCalls(req.userId, { limit: 5000, since });

  const rows = activity.dailyActivity({ agents, calls, days });

  res.json({
    days,
    rows,
    summary: activity.summarise(rows),
    /* Said plainly so the page never has to guess why a graph is
       empty: a business with no agents has nothing to draw, which is
       different from a business whose agents did nothing. */
    hasAgents: agents.length > 0,
  });
});

module.exports = router;
