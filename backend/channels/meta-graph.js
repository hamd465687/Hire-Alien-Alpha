/* =====================================================================
   meta-graph.js — one place for the Graph API address and version
   ---------------------------------------------------------------------
   WHY THIS EXISTS

   The Graph API version was written into eleven different files as
   'v22.0', and one file read an environment variable the other ten
   ignored. Two problems follow from that:

     1. Meta retires each Graph version about two years after it ships.
        When v22.0 is retired, every Meta call in this product stops
        working at once — messages stop arriving, replies stop being
        delivered — and fixing it means finding eleven hardcoded
        strings. On a hosted deployment that is a redeploy, not a
        setting change.

     2. They had already drifted apart, so a change in one place was
        not a change everywhere.

   Now there is one definition, overridable with META_GRAPH_VERSION, so
   a retirement notice from Meta is answered by editing one environment
   variable in the hosting dashboard — no code change, no redeploy.

   THE DEFAULT IS TAKEN FROM META'S CURRENT DOCUMENTATION. The Send API
   reference at
   developers.facebook.com/documentation/business-messaging/messenger-platform/send-messages
   shows its examples against v26.0, so that is what this uses. The
   endpoints and bodies this product relies on — /{page-id}/messages,
   /{phone-number-id}/messages, /{id}/subscribed_apps, /debug_token,
   /{app-id}/subscriptions — are stable across these versions.
===================================================================== */

/* Overridable so the test suite can point at a local mock. */
function graphBase() {
  return process.env.META_GRAPH_BASE || 'https://graph.facebook.com';
}

/* The version string, including the leading "v". */
function graphVersion() {
  const v = String(process.env.META_GRAPH_VERSION || '').trim();
  if (!v) return 'v26.0';
  /* Accept "26.0" as well as "v26.0": a missing "v" would otherwise
     produce a 404 on every Meta call, which looks like a credential
     problem and is not. */
  return /^v/i.test(v) ? v : `v${v}`;
}

/* The prefix every Graph call is built on: base + version. */
function graphApi() {
  return `${graphBase()}/${graphVersion()}`;
}

/* The OAuth dialog lives on facebook.com, not graph.facebook.com, but
   it is versioned the same way and must match. */
function dialogBase() {
  return process.env.META_DIALOG_BASE || 'https://www.facebook.com';
}

function oauthDialogUrl() {
  return `${dialogBase()}/${graphVersion()}/dialog/oauth`;
}

/* =====================================================================
   INSTAGRAM'S OWN HOST, VERSIONED IN THE SAME ONE PLACE
   ---------------------------------------------------------------------
   An account connected with Instagram Login holds an INSTAGRAM user
   token, which works on graph.instagram.com and nowhere else — a
   different host from graph.facebook.com, with its own version
   numbering.

   It belongs here for exactly the reason the rest of this file exists.
   Instagram retires versions on the same schedule, and a version
   string written into instagram-login.js and again into the messaging
   adapter is two places to find when a retirement notice arrives —
   which is the fault this file was written to end. One definition,
   one environment variable, no redeploy.
===================================================================== */
function instagramGraphBase() {
  return process.env.INSTAGRAM_GRAPH_BASE || 'https://graph.instagram.com';
}

function instagramGraphVersion() {
  const v = String(process.env.INSTAGRAM_GRAPH_VERSION || '').trim();
  /* Falls back to the Facebook version rather than a second hardcoded
     number: the two move together, and a deployment that has already
     set META_GRAPH_VERSION for a retirement should not have to
     discover a second variable to set as well. */
  if (!v) return graphVersion();
  return /^v/i.test(v) ? v : `v${v}`;
}

module.exports = {
  graphBase, graphVersion, graphApi, dialogBase, oauthDialogUrl,
  instagramGraphBase, instagramGraphVersion,
};
