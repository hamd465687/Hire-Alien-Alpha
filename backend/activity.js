/* =====================================================================
   activity.js — what this business's AI actually did, day by day
   ---------------------------------------------------------------------
   THE OWNER'S REQUEST: "there is no AI activity graph shown anywhere —
   it should be real, up-to-date daily activity performance, and its
   goal is to improve every second, every response, every
   functionality."

   WHERE THE NUMBERS COME FROM, AND WHY THAT MATTERS

   Everything here is counted from records that already exist and that
   already survive a restart:

     - MESSAGES and reply times come from each agent's own per-day
       counters, which the runtime reports as it answers (db.js,
       recordAgentUsage). Thirty days are kept.
     - CALLS and MINUTES come from the call records, which are written
       when a call ends.

   Nothing is estimated, nothing is interpolated, and a day with no work
   is reported as a zero rather than left out — a gap in a graph reads
   as missing data, and zero is a fact.

   PRIVACY. Counts and durations only. What a customer asked and what
   the AI replied never leave the business's own computer, and there is
   no parameter here through which they could arrive.
===================================================================== */

/** YYYY-MM-DD in the local timezone of the server. */
function dayKey(d) {
  const t = new Date(d);
  const y = t.getFullYear();
  const m = String(t.getMonth() + 1).padStart(2, '0');
  const day = String(t.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** The last `days` day keys, oldest first, including today. */
function recentDayKeys(days) {
  const out = [];
  const now = new Date();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    out.push(dayKey(d));
  }
  return out;
}

/**
 * One row per day for the last `days` days.
 *
 * @param {object} deps  { agents, calls } — passed in rather than
 *        required, so this is a pure function of its inputs and can be
 *        tested without a database.
 */
function dailyActivity({ agents = [], calls = [], days = 14 } = {}) {
  const keys = recentDayKeys(days);
  const index = new Map(keys.map(k => [k, {
    day: k,
    messages: 0,
    captured: 0,
    flagged: 0,
    lowConfidence: 0,
    responseMs: 0,
    calls: 0,
    callSeconds: 0,
  }]));

  for (const agent of agents) {
    const daily = (agent.stats && agent.stats.daily) || {};
    for (const [k, v] of Object.entries(daily)) {
      const row = index.get(k);
      if (!row) continue;                 // older than the window
      row.messages += v.messages || 0;
      row.captured += v.captured || 0;
      row.flagged += v.flagged || 0;
      row.lowConfidence += v.lowConfidence || 0;
      row.responseMs += v.responseMs || 0;
    }
  }

  for (const call of calls) {
    const when = call.start_time || call.startTime;
    if (!when) continue;
    const row = index.get(dayKey(when));
    if (!row) continue;
    row.calls += 1;
    row.callSeconds += Math.max(0, Number(call.duration_seconds) || 0);
  }

  const rows = keys.map((k) => {
    const r = index.get(k);
    return {
      ...r,
      /* The average reply time for that day, which is the figure an
         owner reads as "is it getting faster". Zero messages means no
         average rather than a misleading zero. */
      avgResponseMs: r.messages ? Math.round(r.responseMs / r.messages) : null,
      callMinutes: Math.round(r.callSeconds / 60),
      /* One number per day for the graph's height: every piece of work
         the AI did, however it arrived. */
      total: r.messages + r.calls,
    };
  });

  return rows;
}

/**
 * The headline figures and, more usefully, whether they are improving.
 *
 * "Its goal is to improve every second" needs something to measure, so
 * each figure is given with the same figure from the PREVIOUS period of
 * the same length. A number on its own says how busy you were; a number
 * next to last week's says whether you are getting better.
 */
function summarise(rows) {
  const half = Math.floor(rows.length / 2) || 1;
  const previous = rows.slice(0, half);
  const current = rows.slice(-half);

  const sum = (list, field) => list.reduce((n, r) => n + (r[field] || 0), 0);
  const avgOf = (list) => {
    const msgs = sum(list, 'messages');
    return msgs ? Math.round(sum(list, 'responseMs') / msgs) : null;
  };

  const nowMessages = sum(current, 'messages');
  const wasMessages = sum(previous, 'messages');
  const nowCalls = sum(current, 'calls');
  const wasCalls = sum(previous, 'calls');
  const nowAvg = avgOf(current);
  const wasAvg = avgOf(previous);
  const nowFlagged = sum(current, 'flagged');

  /* A percentage change, or null when there is nothing to compare
     against. A made-up "+100%" from a base of zero is worse than
     saying nothing. */
  const change = (now, was) => (was > 0 ? Math.round(((now - was) / was) * 100) : null);

  return {
    days: rows.length,
    messages: sum(rows, 'messages'),
    calls: sum(rows, 'calls'),
    callMinutes: Math.round(sum(rows, 'callSeconds') / 60),
    captured: sum(rows, 'captured'),
    flagged: sum(rows, 'flagged'),
    busiestDay: rows.reduce((best, r) => (!best || r.total > best.total ? r : best), null),
    avgResponseMs: avgOf(rows),
    trend: {
      messages: change(nowMessages, wasMessages),
      calls: change(nowCalls, wasCalls),
      /* Reply time improving means the number going DOWN, so the sign
         is flipped deliberately: a positive figure always means
         "better" everywhere this is shown. */
      speed: (wasAvg && nowAvg) ? Math.round(((wasAvg - nowAvg) / wasAvg) * 100) : null,
    },
    /* How much of the work needed a person. The one figure that says
       whether the AI is actually coping, rather than how busy it was. */
    handledAlonePercent: (nowMessages + nowCalls) > 0
      ? Math.round((1 - nowFlagged / (nowMessages + nowCalls)) * 100)
      : null,
  };
}

module.exports = { dailyActivity, summarise, dayKey, recentDayKeys };
