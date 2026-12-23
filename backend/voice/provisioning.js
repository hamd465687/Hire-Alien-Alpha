/* =====================================================================
   voice/provisioning.js — every business gets its own number
   ---------------------------------------------------------------------
   WHAT WAS WRONG

   Every customer was handed the same PLATFORM_VOICE_NUMBER. That means:

     - two businesses forwarding to one number, and the only thing
       telling them apart is which number the caller dialled — so if a
       customer forwards from a number we do not have on file, we cannot
       tell whose call it is
     - one Twilio number's concurrency shared by everybody
     - no way to release a number when a business leaves
     - a caller who rings the shared number directly reaches nobody

   Now each business gets a number bought for them, in their own area
   code where one is available, so their forwarded calls land somewhere
   that belongs only to them.

   WHY TWILIO

   It is the only major provider that documents all four things this
   needs in one API: search available numbers by area code, buy one,
   point its voice webhook at a URL, and stream live call audio over a
   WebSocket. Vonage and Telnyx can do the first three; Twilio's Media
   Streams is what makes the realtime voice possible. If you would
   rather use another, the VoiceProvider interface is the only file that
   needs a sibling — nothing here changes.

   COSTS ARE REAL AND THE OWNER SHOULD SEE THEM

   A US local number is about $1.15/month plus per-minute charges. Every
   number bought here is recorded against a business so that cost can be
   attributed, and released when they disconnect. A provisioning system
   that quietly accumulates numbers nobody uses is a bill that grows
   without explanation.
===================================================================== */

const { createProvider } = require('../channels/voice-provider');

function areaCodeOf(e164) {
  const d = String(e164 || '').replace(/\D/g, '');
  // +1AAANNNNNNN — the area code is the three digits after the country code.
  if (d.length === 11 && d.startsWith('1')) return d.slice(1, 4);
  if (d.length === 10) return d.slice(0, 3);
  return null;
}

/* Which carrier this platform buys numbers from.

   This used to read the Twilio variables directly, so setting
   VOICE_PROVIDER=telnyx changed nothing: numbers were still bought from
   Twilio, or refused with "the owner needs to add Twilio credentials"
   even though Telnyx was configured and working. */
/* =====================================================================
   IS THIS DEPLOYMENT ALLOWED TO BUY NUMBERS?
   ---------------------------------------------------------------------
   `reuse-only` reassigns a number the account already pays for and
   never purchases. Intended for a testing phase, where every new
   employee buying its own line turns into a monthly bill for lines
   nobody will keep.

   Read on every call rather than captured once at startup, so the
   setting can be changed in Render and takes effect on the next deploy
   without any code remembering a stale value.
===================================================================== */
function reuseOnly() {
  const v = String(process.env.PHONE_NUMBERS || '').trim().toLowerCase();
  return v === 'reuse-only' || v === 'reuse_only' || v === 'reuse';
}

function platformProvider() {
  const which = (process.env.VOICE_PROVIDER || 'telnyx').toLowerCase();

  if (which === 'telnyx') {
    const key = process.env.TELNYX_API_KEY;
    if (!key) return null;
    return createProvider('telnyx', { apiKey: key });
  }

  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!sid || !token) return null;
  return createProvider('twilio', { accountSid: sid, authToken: token });
}

/* Named so the message can say which setting is actually missing. */
function platformProviderName() {
  return (process.env.VOICE_PROVIDER || 'telnyx').toLowerCase() === 'telnyx' ? 'Telnyx' : 'Twilio';
}

/**
 * Finds and buys a number for this business.
 *
 * Tries their own area code first, because a customer who sees a
 * local-looking number on their forwarding setup trusts it more than
 * one from three states away. Falls back to anywhere in the country
 * rather than failing — a working number in the wrong area code beats
 * no number at all.
 *
 * @returns {{ok:true, number, providerNumberId, areaCode, local:boolean}}
 *        | {ok:false, error, code}
 */
/* =====================================================================
   NUMBERS WE ALREADY PAID FOR, FOUND AND REUSED
   ---------------------------------------------------------------------
   THE OWNER'S REPORT: "every time I deploy the modified zip the number
   is lost, so I need to buy a number again and again, which wastes
   money."

   Exactly right, and the money is the smaller half of it. The database
   is a JSON file on the server's own disk, and on a free hosting plan
   that disk is thrown away on every deploy — so the record of the
   number vanishes. The number itself does NOT vanish. It is still owned
   on the Telnyx account, still billed every month, and now orphaned:
   paid for and attached to nothing.

   Buy five times and there are five numbers being billed, four of them
   answering nobody.

   So before buying anything, we ask Telnyx what this account already
   owns, and reuse a number that no business here is using. It costs one
   API call and it means a lost database costs nothing but the few
   seconds it takes to re-point an existing number.

   This is a safety net, not the fix. The fix is a database that
   survives a deploy — see the startup warning in server.js and the
   persistence section of the manual. But the net is worth having:
   restores, migrations and mistakes all land here too.
===================================================================== */
/* =====================================================================
   WHY A SPARE WAS NOT REUSED, WRITTEN DOWN
   ---------------------------------------------------------------------
   THE OWNER'S REPORT: new numbers were being bought "even though we
   already have previously purchased numbers available."

   Reuse runs before any purchase and has done for several releases, and
   a test proves a free spare is taken. So when it does not happen on a
   real account, the cause is one of the skips inside this function —
   and every one of them used to be a `continue` with at most a log line
   nobody reads, after which the code bought a number and said nothing.

   "It bought again" is undiagnosable. "It found three numbers and
   skipped all three because the webhook could not be re-pointed" is a
   morning's work saved. So each skip is now RECORDED and handed back to
   the caller, which reports it when reuse was the only thing allowed.

   Collected into an array passed in by the caller, so this function
   keeps its "return a number or null" shape.
===================================================================== */
async function reclaimOwnedNumber({ provider, webhookBase, isNumberInUse, businessNumber, log = () => {}, skipped = [] }) {
  if (typeof provider.listOwnedNumbers !== 'function') {
    skipped.push(`${platformProviderName()} support in this build cannot list numbers already on `
      + 'the account, so none could be reused.');
    return null;
  }

  let owned;
  try {
    owned = await provider.listOwnedNumbers();
  } catch (err) {
    /* Not fatal. If we cannot ask, we fall through and buy — being
       unable to check must never stop a business getting a number. */
    log(`Could not check for numbers already on the account: ${err.message}`, 'warn');
    skipped.push(`The list of numbers already on the ${platformProviderName()} account could `
      + `not be read (${err.message}), so none could be reused.`);
    return null;
  }

  const all = (owned && owned.numbers) || [];
  if (!all.length) {
    skipped.push(`${platformProviderName()} reports no phone numbers on this account at all, `
      + 'so there was nothing to reuse.');
    return null;
  }

  /* A local number is worth more to a business than whichever number
     happens to come back first, so one in their own area code is tried
     before the rest. The same preference the purchase path applies. */
  const wantedArea = areaCodeOf(businessNumber);
  const candidates = wantedArea
    ? [...all].sort((a, b) => {
      const aLocal = areaCodeOf(a.number) === wantedArea ? 0 : 1;
      const bLocal = areaCodeOf(b.number) === wantedArea ? 0 : 1;
      return aLocal - bLocal;
    })
    : all;

  for (const row of candidates) {
    const e164 = row.number;
    if (!e164) continue;

    /* In use by a business here? Then it is not free to take. This is
       the check that stops a reclaim from stealing a working number
       from another customer — the worst thing this function could do. */
    try {
      if (isNumberInUse && isNumberInUse(e164)) {
        skipped.push(`${e164} is already assigned to an AI employee here, so it is not free.`);
        continue;
      }
    } catch (err) {
      /* If we cannot be sure it is unused, leave it alone. */
      log(`Skipping ${e164}: could not confirm it is unused (${err.message}).`, 'warn');
      skipped.push(`${e164} was left alone because we could not confirm it is unused `
        + `(${err.message}). Taking a number that might be answering calls is worse than `
        + 'not reusing one.');
      continue;
    }

    /* Point it at this deployment before handing it over. After a
       redeploy the address may be the same, but after a restore or a
       move it will not be, and a reclaimed number pointing at a dead
       address answers with silence. */
    /* pointAtUs RETURNS its failure rather than throwing, so the result
       has to be read. Only catching exceptions here meant a number that
       could not be re-pointed was handed over anyway — and a number
       pointing at a dead address answers with silence, which is the
       fault this whole area has been chasing. Caught by the test that
       makes the re-point fail. */
    let aimed;
    try {
      aimed = await pointAtUs({ providerNumberId: row.providerNumberId, webhookBase });
    } catch (err) {
      aimed = { ok: false, error: err.message };
    }
    if (!aimed || aimed.ok !== true) {
      log(`Found ${e164} already on the account but could not point it here: `
        + `${(aimed && aimed.error) || 'unknown reason'}. Leaving it alone.`, 'warn');
      skipped.push(`${e164} is free, but calls to it could not be pointed at this deployment `
        + `(${(aimed && aimed.error) || 'unknown reason'}). A number pointing somewhere else `
        + 'answers with silence, so it was not handed over.');
      continue;
    }

    log(`Reusing ${e164}, which this account already owns and nobody here is using — `
      + 'no new number was bought.');

    return {
      ok: true,
      number: e164,
      providerNumberId: row.providerNumberId || null,
      areaCode: areaCodeOf(e164),
      local: true,
      reclaimed: true,
      monthlyCostNote: 'This number was already on your Telnyx account and is being reused, '
        + 'so it adds nothing to your monthly bill.',
    };
  }

  return null;
}

async function provisionNumberFor({ businessNumber, webhookBase, isNumberInUse, log = () => {} }) {
  const provider = platformProvider();
  if (!provider) {
    return {
      ok: false,
      code: 'not_configured',
      error: `Phone numbers are not available on this platform yet. The owner needs to add ${platformProviderName()} credentials` + (platformProviderName() === 'Telnyx' ? ' (TELNYX_API_KEY).' : ' (TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN).'),
    };
  }

  /* SPEND NOTHING BEFORE CHECKING WHAT IS ALREADY PAID FOR.

     `skipped` collects the reason each spare was passed over, so a
     refusal can say which numbers were considered rather than leaving
     the owner with "it bought another one". */
  const skipped = [];
  const reclaimed = await reclaimOwnedNumber({
    provider, webhookBase, isNumberInUse, businessNumber, log, skipped,
  });
  if (reclaimed) return reclaimed;

  /* =====================================================================
     DURING TESTING, REUSE ONLY — NEVER BUY
     ---------------------------------------------------------------------
     THE OWNER'S REQUEST: "whenever a new agent is created on the server,
     the system purchases a new telephone number through Telnyx, even
     though we already have previously purchased numbers available. This
     results in unnecessary expenses... please modify the allocation
     logic so that whenever a new agent is created, the system
     automatically reassigns an existing, available, previously purchased
     Telnyx number instead of purchasing a new one. We will revert this
     configuration after the testing phase is complete."

     Reuse was ALREADY tried first — `reclaimOwnedNumber` above runs
     before any purchase, and has since an earlier round. What was
     missing is the part that makes it safe to test with: a spare number
     that cannot be reclaimed for any reason — it is in use, the account
     listing failed, the webhook could not be re-pointed — fell straight
     through to buying, silently, and the owner found out on the bill.

     So this is a STOP rather than a preference. With it set, a failure
     to reuse is reported as a failure, which is exactly what someone
     counting numbers during a test wants: an employee with no line and
     a sentence explaining why, rather than a surprise purchase.

     ONE SETTING, AND IT IS REVERSIBLE BY REMOVING IT:
         PHONE_NUMBERS=reuse-only
     Remove the variable and redeploy, and buying resumes exactly as
     before. Nothing else in this file changes behaviour based on it, so
     there is no second thing to remember to undo.
  ===================================================================== */
  if (reuseOnly()) {
    log('PHONE_NUMBERS=reuse-only is set, so no number was bought. Every number already on '
      + 'the account is either assigned to an employee or could not be re-pointed here.', 'warn');
    return {
      ok: false,
      code: 'reuse_only_none_free',
      error: 'There is no spare phone number to give this AI employee. While the platform is in '
        + 'number-reuse mode it will not buy a new one.',
      /* The reasons, not just the verdict. Each line names a number
         and why it could not be used, which is the difference between
         a diagnosable refusal and a mystery. */
      skipped,
      operatorFix: 'PHONE_NUMBERS=reuse-only is set on this deployment, so numbers are only ever '
        + 'reassigned, never purchased. Either free up a number by disconnecting the phone '
        + 'channel on an employee that is not being used, or remove the PHONE_NUMBERS variable '
        + 'in Render and redeploy to let the platform buy numbers again.'
        + (skipped.length ? `\n\nWhat was considered and why it was passed over:\n  - ${skipped.join('\n  - ')}` : ''),
    };
  }

  const wanted = areaCodeOf(businessNumber);
  const attempts = [];
  if (wanted) attempts.push({ areaCode: wanted, local: true });
  attempts.push({ areaCode: null, local: false });

  /* REMEMBER WHY IT FAILED.

     Every error below used to be logged and then dropped, and the
     function returned one sentence — "We could not get a phone number
     just now. Try again in a moment." — whatever had actually gone
     wrong. A customer on a Telnyx trial account was told to try again,
     forever, while Telnyx was refusing every purchase for a reason it
     had stated plainly and we were discarding.

     "Try again" is only honest when trying again might work. */
  let lastError = null;
  let searchedOk = false;

  for (const attempt of attempts) {
    let found;
    try {
      /* The real signature, checked against the provider rather than
         assumed: searchNumbers takes an options object, but
         purchaseNumber takes the number POSITIONALLY. Guessing cost me
         four failed purchases with a misleading "that does not look
         like a phone number" — the number was fine; it was in the
         wrong argument. */
      found = await provider.searchNumbers({
        country: 'US',
        type: 'local',
        areaCode: attempt.areaCode || undefined,
      });
    } catch (err) {
      log(`Number search failed${attempt.areaCode ? ' for area code ' + attempt.areaCode : ''}: ${err.message}`, 'warn');
      lastError = { stage: 'search', message: err.message, status: err.status || null };
      continue;
    }

    searchedOk = true;
    const candidates = (found && (found.numbers || found)) || [];
    if (!candidates.length) {
      log(`No numbers available${attempt.areaCode ? ' in area code ' + attempt.areaCode : ''}.`);
      if (!lastError) {
        lastError = {
          stage: 'search',
          message: found && found.message
            ? found.message
            : `${platformProviderName()} returned no available US local numbers`
              + (attempt.areaCode ? ` in area code ${attempt.areaCode}` : '')
              + '.',
          status: null,
          empty: true,
        };
      }
      continue;
    }

    /* Try each candidate: another tenant on the same Twilio account may
       buy one between our search and our purchase, and a single failure
       should not end the whole setup. */
    for (const candidate of candidates) {
      try {
        const bought = await provider.purchaseNumber(
          candidate.number || candidate.phoneNumber,
          {
            voiceUrl: `${webhookBase}/api/phone/incoming`,
            friendlyName: `Hire Alien ${businessNumber || ''}`.trim(),
          }
        );
        if (!bought || bought.ok === false) continue;

        return {
          ok: true,
          number: bought.number || candidate.number,
          providerNumberId: bought.providerNumberId || bought.sid || null,
          areaCode: attempt.areaCode,
          local: attempt.local,
          monthlyCostNote: 'About $1.15 a month, plus per-minute charges on calls.',
        };
      } catch (err) {
        log(`Could not buy ${candidate.number}: ${err.message}`, 'warn');
        lastError = { stage: 'purchase', message: err.message, status: err.status || null };

        /* SOME REFUSALS APPLY TO THE ACCOUNT, NOT THE NUMBER.

           Trying twenty more numbers against an account that is not
           allowed to buy any is twenty more identical refusals and
           twenty more seconds of a customer watching a spinner. A
           number that was taken a second ago is worth retrying; a
           billing or verification block is not. */
        if (isAccountLevel(err.message)) {
          log('This refusal is about the account, not the number — stopping rather than retrying.', 'warn');
          return accountBlocked(lastError, searchedOk);
        }
      }
    }
  }

  return accountBlocked(lastError, searchedOk);
}

/* Which refusals mean "this account cannot buy numbers at all". */
function isAccountLevel(message) {
  return /balance|funds|insufficient|verif|trial|not permitted|not allowed|forbidden|billing|upgrade|limit/i
    .test(String(message || ''));
}

/**
 * The failure, said in a way the reader can act on.
 *
 * Two readers, two messages: the customer gets something calm and
 * free of provider names, and the operator gets the provider's own
 * words, because those are what a support search needs.
 */
function accountBlocked(lastError, searchedOk) {
  const provider = platformProviderName();
  const raw = lastError ? lastError.message : null;

  /* THE ONE THAT BROUGHT US HERE.

     A brand-new Telnyx account shows a $5 promotional trial credit. It
     looks like money and it is not: Telnyx will not sell a phone number
     until the account has been through its verification step and has
     real funds. Every purchase is refused, and the only way anybody
     could tell was by reading our server log. */
  if (raw && /verif|trial|not permitted|not allowed|forbidden|upgrade/i.test(raw)) {
    return {
      ok: false,
      code: 'carrier_account_not_verified',
      error: 'We cannot buy a phone number for your AI yet. Please contact support — this is a setting on our side, not a problem with your number.',
      operatorFix:
        `${provider} refused the purchase: "${raw}". This is an account restriction, not a problem with the number. `
        + `A new ${provider} account cannot buy numbers while it is still on trial — the promotional credit it shows `
        + `(usually $5) cannot be spent on phone numbers. In the ${provider} portal: complete the account `
        + `verification it asks for, then add real funds under Billing (about $20 is plenty). `
        + 'Numbers can be bought as soon as both are done. Trying again before then will fail in exactly this way.',
      providerError: raw,
    };
  }

  if (raw && /balance|funds|insufficient|billing/i.test(raw)) {
    return {
      ok: false,
      code: 'carrier_no_funds',
      error: 'We cannot buy a phone number for your AI just now. Please contact support.',
      operatorFix:
        `${provider} refused the purchase for lack of funds: "${raw}". Add money in the ${provider} portal `
        + 'under Billing. A US local number costs about $1 a month plus about half a cent a minute, so $20 goes a long way. '
        + 'Note that a promotional trial credit is not spendable on phone numbers.',
      providerError: raw,
    };
  }

  if (raw && /document|address|regulat|requirement/i.test(raw)) {
    return {
      ok: false,
      code: 'carrier_documents_required',
      error: 'We cannot buy a phone number for this country yet. Please contact support.',
      operatorFix: `${provider} requires identity or address documents before selling a number here: "${raw}". `
        + `Upload them in the ${provider} portal, then try again.`,
      providerError: raw,
    };
  }

  if (!searchedOk && raw) {
    return {
      ok: false,
      code: 'carrier_unreachable',
      error: 'We could not set up phone calls just now. Please try again in a moment.',
      operatorFix: `We could not even search ${provider} for a number: "${raw}". `
        + `Check the ${provider} key is right and that ${provider} is reachable — "Check phone (${provider})" in the admin panel tests both.`,
      providerError: raw,
    };
  }

  /* Genuinely transient, or genuinely nothing in stock. Here — and only
     here — "try again" is honest. */
  const emptyHint = `Note that ${provider} returns an EMPTY LIST rather than an error when an account is not `
    + `allowed to buy numbers, so "none available" is usually not about stock at all: check that the ${provider} `
    + 'account is verified and has real funds (a promotional trial credit cannot be spent on phone numbers).';

  return {
    ok: false,
    code: 'none_available',
    error: 'We could not get a phone number just now. Try again in a moment, or contact support.',
    /* An empty search result gets the restriction hint attached even
       when the provider supplied a tidy message of its own, because
       that message blames inventory — and inventory is rarely the real
       reason a US local number cannot be bought. Someone who believes
       it is will wait for stock that was never missing. */
    operatorFix: lastError && lastError.empty
      ? `${provider} returned no available numbers${raw ? ` ("${raw}")` : ''}. ${emptyHint}`
      : raw
        ? `${provider} did not sell us a number: "${raw}". Run "Check phone (${provider})" in the admin panel.`
        : `${provider} reported no available US local numbers at all. ${emptyHint}`,
    providerError: raw,
  };
}

/** Points an already-owned number at us. Used when re-verifying. */
async function pointAtUs({ providerNumberId, webhookBase }) {
  const provider = platformProvider();
  if (!provider || !providerNumberId) return { ok: false, error: 'Nothing to configure.' };
  try {
    await provider.configureInbound(providerNumberId, `${webhookBase}/api/phone/incoming`);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Gives a number back when a business disconnects.
 *
 * Deliberately called on disconnect: a number nobody uses still bills
 * every month, and a platform that silently accumulates them has a cost
 * line that grows with no explanation.
 */
async function releaseNumber({ providerNumberId, log = () => {} }) {
  const provider = platformProvider();
  if (!provider || !providerNumberId) return { ok: false, skipped: true };
  try {
    await provider.releaseNumber(providerNumberId);
    log(`Released number ${providerNumberId}.`);
    return { ok: true };
  } catch (err) {
    /* Not fatal. The business is disconnected either way; we would
       rather leave a number to be cleaned up than block someone from
       leaving. It is logged so it can be found. */
    log(`Could not release ${providerNumberId}: ${err.message}. It may still be billing.`, 'error');
    return { ok: false, error: err.message };
  }
}

module.exports = { provisionNumberFor, reclaimOwnedNumber, pointAtUs, releaseNumber, areaCodeOf, platformProvider, platformProviderName, reuseOnly };
