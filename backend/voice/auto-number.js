/* =====================================================================
   voice/auto-number.js — every AI employee gets its own number, at birth
   ---------------------------------------------------------------------
   THE OWNER'S REQUEST: "every new agent created, a number is bought for
   it and assigned to it."

   Until now a number arrived in a second, separate act: create the AI
   employee, then go to the Phone channel, choose a method, press
   Connect. Two of those three steps mean nothing to the person doing
   them — they already said they wanted an AI that answers the phone when
   they created it.

   So the number is now bought and attached as part of creating the
   employee, and the Phone card shows a line that already works.

   FOUR RULES THIS HAD TO RESPECT, BECAUSE EACH ONE IS A REAL BILL OR A
   REAL BREAKAGE:

   1. A NUMBER COSTS MONEY EVERY MONTH. So nothing is bought for a plan
      that does not include calls, and nothing is bought twice for the
      same employee. The plan check is the same server-side one the
      Connect button uses — not a copy of it.

   2. BUYING MUST NEVER BLOCK CREATING. A carrier with no funds, an
      unverified account, a missing key: none of those are the customer's
      fault and none of them should stop an AI employee from existing.
      Every failure here is REPORTED, not thrown. The employee is created
      either way and the Phone card still offers Connect, exactly as
      before.

   3. REUSE BEFORE BUYING. provisionNumberFor already asks the carrier
      what this account owns and takes an unused one first, which is what
      keeps a lost database from costing money. Going through it rather
      than around it is the whole reason this module is thin.

   4. A NUMBER MUST BE GIVEN BACK. An employee created with a number and
      deleted without releasing it is a line item that bills forever and
      answers nobody. Releasing on delete is in routes/agents.js, and it
      exists because this module made deletion a money question.
===================================================================== */

const db = require('../db');
const voice = require('./connection');
const provisioning = require('./provisioning');
const planGuard = require('../plan-guard');
const { canonicalBase } = require('../public-url');

/* The address the carrier will fetch call instructions from.

   Resolved THROUGH a redirect for the same reason the Connect route
   does it: a host that 307s its bare domain to www hands Telnyx an
   address that never reaches our app, and the caller hears Telnyx's own
   "an application error has occurred" while everything looks connected. */
async function webhookBaseFor(req) {
  const resolved = await canonicalBase(req).catch(() => null);
  return (resolved && resolved.base)
    || String(process.env.PUBLIC_BACKEND_URL || '').trim().replace(/\/+$/, '')
    || '';
}

/**
 * Buys a number for a newly created AI employee and attaches it.
 *
 * Never throws and never prevents anything: the return value says what
 * happened so the page can show one honest line about it.
 *
 * @returns {Promise<{ok:boolean, code?:string, number?:string,
 *   connectionId?:string, reclaimed?:boolean, reused?:boolean,
 *   error?:string, operatorFix?:string}>}
 */
async function giveAgentItsOwnNumber({ userId, agentId, req, country = 'US', log = () => {} }) {
  if (!userId || !agentId) return { ok: false, code: 'bad_request', error: 'Nothing to provision for.' };

  /* ---- 1. Is this business allowed a phone line at all? ------------
     The $20 messaging plan does not include calls. Buying a number for
     it would bill us every month for a line the customer cannot use,
     and would also quietly hand them a channel they have not paid for.
     The same function the Connect button uses, so the rule cannot
     drift between the two paths. */
  /* Asked about THIS employee: an employee nobody has paid for must
     not rent a number, however well-covered its siblings are. */
  const denied = planGuard.checkChannel(userId, 'phone', agentId);
  if (denied) {
    return {
      ok: false,
      skipped: true,
      code: denied.body && denied.body.code ? denied.body.code : 'channel_not_in_plan',
      error: denied.body && denied.body.error ? denied.body.error : 'This plan does not include calls.',
    };
  }

  /* ---- 2. Does it already have one? -------------------------------
     Creating is a POST, and a POST can arrive twice — a double click, a
     retried request, a client that resends on a dropped connection.
     Without this, the second one buys a second number. */
  const existing = db.listPhoneConnections(userId).find(c => c.agent_id === agentId);
  if (existing) {
    return {
      ok: true,
      reused: true,
      number: existing.forward_to || null,
      connectionId: existing.id,
    };
  }

  /* ---- 3. Somewhere for the carrier to send the calls -------------- */
  const base = await webhookBaseFor(req);
  if (!base) {
    console.error('[auto-number] PUBLIC_BACKEND_URL is not set and the request carried no host, '
      + 'so no number was bought: a number is useless until the carrier has an address to send '
      + 'calls to. Set PUBLIC_BACKEND_URL to your https domain and redeploy.');
    return {
      ok: false,
      code: 'public_url_unset',
      error: 'Your AI employee was created. Its phone number could not be set up yet because this '
        + 'platform is still being configured — please contact support.',
    };
  }

  /* ---- 4. A connection to hang the number on ----------------------- */
  let conn;
  try {
    conn = voice.newConnection({
      businessId: userId,
      agentId,
      phoneNumber: '',                     // a new line, nothing to forward
      method: voice.METHODS.PROVISIONED,
      country,
    });
  } catch (err) {
    return { ok: false, code: 'connection_invalid', error: err.message };
  }

  /* ---- 5. Reuse what this account already pays for, else buy ------- */
  const got = await provisioning.provisionNumberFor({
    businessNumber: null,                  // no existing number to match an area code to
    webhookBase: base,
    isNumberInUse: (e164) => !!db.findConnectionByNumber(e164),
    log: (m, level) => log(m, level),
  });

  if (!got.ok) {
    /* NOTHING IS SAVED ON FAILURE. A connection with no number is a
       row that makes the Phone card look half-connected and makes the
       idempotency check above refuse to try again. The employee simply
       has no phone line yet, which is the truth, and Connect still
       works exactly as it did before this module existed. */
    if (got.operatorFix) {
      console.error(`[auto-number] could not buy a number for ${agentId}: ${got.operatorFix}`);
    }
    await db.logIntegrationEvent(agentId, {
      channel: 'phone', type: 'number_provision_failed', ok: false,
      detail: got.operatorFix || got.error,
    }).catch(() => {});
    return {
      ok: false,
      code: got.code || 'no_number_available',
      error: got.error,
      operatorFix: got.operatorFix || null,
    };
  }

  conn.forward_to = got.number;
  conn.provider_number_id = got.providerNumberId;
  conn.number_is_local = !!got.local;
  conn.number_area_code = got.areaCode || null;
  /* Bought for this employee rather than asked for by hand, which is
     what lets the Phone card say "this number is already yours" instead
     of asking the same question again. */
  conn.auto_provisioned = true;
  await db.savePhoneConnection(conn);

  /* WHICH OF THE TWO ACTUALLY HAPPENED.

     A spare already on the account is always tried before anything is
     bought — that has been true for several rounds. But this line said
     "bought automatically" either way, so an owner watching their
     carrier bill could not tell reuse from purchase and every new
     employee read as another monthly charge. Doing the right thing and
     reporting the wrong one is indistinguishable, from the outside,
     from doing the wrong thing. */
  await db.logIntegrationEvent(agentId, {
    channel: 'phone', type: 'number_provisioned', ok: true,
    detail: got.reclaimed
      ? `${got.number} — a number already on your carrier account, reassigned to this AI `
        + 'employee. Nothing new was bought, so this costs no more than it did yesterday.'
      : `${got.number} — bought for this AI employee, because every number already on the `
        + 'account was in use.',
  }).catch(() => {});

  log(got.reclaimed
    ? `${got.number} was already on the account and is now ${agentId}'s line — nothing bought.`
    : `${got.number} is now ${agentId}'s own line.`);

  return {
    ok: true,
    number: got.number,
    connectionId: conn.id,
    reclaimed: !!got.reclaimed,
    monthlyCostNote: got.monthlyCostNote || null,
  };
}

/**
 * Hands back every number held by one AI employee.
 *
 * Called when the employee is deleted. This is not tidiness: a number
 * nobody uses bills every month, and now that numbers are bought
 * automatically, deleting employees is the fastest way to accumulate
 * them. The shared PLATFORM_VOICE_NUMBER is never released.
 */
async function releaseAgentNumbers({ userId, agentId, log = () => {} }) {
  const mine = db.listPhoneConnections(userId).filter(c => c.agent_id === agentId);
  const released = [];

  for (const conn of mine) {
    conn.status = voice.STATUS.DISCONNECTED;
    await db.savePhoneConnection(conn);

    if (conn.provider_number_id && !conn.number_is_shared) {
      const r = await provisioning.releaseNumber({
        providerNumberId: conn.provider_number_id,
        log: (m, level) => log(m, level),
      }).catch((err) => ({ ok: false, error: err.message }));
      if (r && r.ok) released.push(conn.forward_to || conn.provider_number_id);
    }
  }

  return { released, connections: mine.length };
}

module.exports = { giveAgentItsOwnNumber, releaseAgentNumbers };
