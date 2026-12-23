/* =====================================================================
   agent-gets-a-number.test.js — a number per employee, without a leak
   ---------------------------------------------------------------------
   THE OWNER'S REQUEST: "every new agent created, a number is bought for
   it and assigned to it."

   That the number arrives is tested through the real server in
   phone-acceptance.test.js. THIS file tests the three ways automatic
   buying could cost the owner money or break something, because a
   feature that spends money on its own needs its refusals tested harder
   than its successes:

     1. It must not buy for an account that is not entitled to calls.
        An expired trial with no plan is the common case, and a number
        bought there is a monthly charge against somebody who is paying
        nothing.

     2. It must not buy twice for the same employee. A POST can arrive
        twice — a double click, a retry, a dropped connection.

     3. A carrier that refuses must leave NOTHING behind. A saved
        connection with no number would make the Phone card look
        half-connected and would make rule 2 refuse to ever try again.

   The carrier is a stand-in that COUNTS what it was asked for, and in
   the refusal cases the test fails if it was contacted at all.
===================================================================== */
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');

const TELNYX = 4905;
const DB_FILE = path.join(os.tmpdir(), `agent-number-${process.pid}.json`);

let telnyx, db, autoNumber, plan;
let purchases, searches, releases, owned, refusePurchase;

function resetState() {
  purchases = [];
  searches = [];
  releases = [];
  owned = [];
  refusePurchase = null;
}

before(async () => {
  resetState();
  telnyx = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => body += d);
    req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      const p = u.pathname;
      const send = (c, o) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };

      if (p === '/v2/balance') return send(200, { data: { balance: '10.00', currency: 'USD' } });

      /* What the account already owns, which the reclaim step reads. */
      if (p === '/v2/phone_numbers' && req.method === 'GET') {
        return send(200, { data: owned.map((n, i) => ({ id: n.id || `pn_${i}`, phone_number: n.number })) });
      }
      if (/^\/v2\/phone_numbers\/[^/]+$/.test(p) && req.method === 'DELETE') {
        releases.push(p.split('/').pop());
        return send(200, { data: {} });
      }
      if (/^\/v2\/phone_numbers\/[^/]+$/.test(p)) {
        return send(200, { data: { id: p.split('/').pop() } });
      }

      if (p === '/v2/texml_applications' && req.method === 'GET') return send(200, { data: [] });
      if (p === '/v2/texml_applications') {
        const b = JSON.parse(body || '{}');
        return send(200, { data: { id: 'app_1', friendly_name: b.friendly_name, voice_url: b.voice_url } });
      }

      if (p === '/v2/available_phone_numbers') {
        searches.push(u.search);
        const taken = new Set(purchases);
        const data = [];
        for (let i = 0; data.length < 2 && i < 50; i++) {
          const n = `+1628555${String(2000 + i)}`;
          if (!taken.has(n)) {
            data.push({
              phone_number: n, features: [{ name: 'voice' }],
              region_information: [{ region_type: 'rate_center', region_name: 'SAN FRANCISCO' }],
            });
          }
        }
        return send(200, { data });
      }

      if (p === '/v2/number_orders' && req.method === 'POST') {
        if (refusePurchase) return send(422, { errors: [{ detail: refusePurchase }] });
        const b = JSON.parse(body || '{}');
        const n = b.phone_numbers[0].phone_number;
        purchases.push(n);
        return send(200, {
          data: {
            id: 'ord_1', status: 'success',
            phone_numbers: [{ id: `pn_bought_${purchases.length}`, phone_number: n }],
            connection_id: b.connection_id,
          },
        });
      }
      if (/^\/v2\/number_orders\//.test(p)) {
        return send(200, {
          data: { id: 'ord_1', status: 'success', phone_numbers: [{ id: 'pn_bought_1', phone_number: purchases[0] }] },
        });
      }

      return send(404, { errors: [{ detail: 'mock: ' + p }] });
    });
  });
  await new Promise(r => telnyx.listen(TELNYX, '127.0.0.1', r));

  process.env.DB_FILE = DB_FILE;
  process.env.VOICE_PROVIDER = 'telnyx';
  process.env.TELNYX_API_BASE = `http://127.0.0.1:${TELNYX}`;
  process.env.TELNYX_API_KEY = 'KEYagentnumbertest';
  process.env.PUBLIC_BACKEND_URL = 'https://www.hirealien.com';

  db = require('../db');
  plan = require('../plan');
  autoNumber = require('../voice/auto-number');
});

after(() => {
  if (telnyx) telnyx.close();
  try { fs.unlinkSync(DB_FILE); } catch { /* gone */ }
});

beforeEach(() => resetState());

const { payInProcess } = require('./helpers/paying-business');

let seq = 0;
/* `unpaid` was `trialOver`, and it used to be produced by backdating
   the account past the end of its free trial — the only way, then, to
   make an account that must not be handed a paid phone number.

   There is no trial, so an account that has not paid IS the unpaid
   case, with nothing to backdate. The paying case now has to be made
   on purpose instead, which is the right way round: a phone number
   costs real money every month, and "this business pays us" should be
   something a test states rather than something it inherits. */
async function business({ unpaid = false, trialOver = false } = {}) {
  seq += 1;
  const user = await db.createUser({
    name: `Biz ${seq}`, company: `Biz ${seq}`,
    email: `biz_${seq}_${Date.now()}@example.com`, passwordHash: 'not-a-real-hash',
  });

  if (!(unpaid || trialOver)) await payInProcess(db, user.id);
  db._invalidateCache();

  const agent = await db.createAgent(user.id, { name: 'Taker', role: 'orders' });
  return { userId: user.id, agentId: agent.id };
}

/* No express request to read a host from, which is the headless case —
   a scheduled job, or any code path with no browser involved. The
   configured address is the fallback there. */
const noReq = null;

test('a number IS bought and attached for a business entitled to calls', async () => {
  const b = await business();

  const got = await autoNumber.giveAgentItsOwnNumber({
    userId: b.userId, agentId: b.agentId, req: noReq, log: () => {},
  });

  assert.strictEqual(got.ok, true, `provisioning failed: ${JSON.stringify(got)}`);
  assert.match(got.number, /^\+1\d{10}$/, `expected an E.164 number, got ${got.number}`);
  assert.strictEqual(purchases.length, 1, 'exactly one number should have been bought');

  /* Attached to the employee, or it is a number nobody can reach. */
  const conns = db.listPhoneConnections(b.userId).filter(c => c.agent_id === b.agentId);
  assert.strictEqual(conns.length, 1, 'the employee must have exactly one phone connection');
  assert.strictEqual(conns[0].forward_to, got.number,
    'the connection must hold the number that was bought');
  assert.strictEqual(conns[0].auto_provisioned, true,
    'it must be marked as bought automatically, which is what lets the Connect flow adopt it');
});

test('NOTHING IS BOUGHT for an account whose trial is over with no plan', async () => {
  /* The money rule. A number is about a dollar a month, every month,
     and this account is paying nothing. */
  const b = await business({ trialOver: true });

  const got = await autoNumber.giveAgentItsOwnNumber({
    userId: b.userId, agentId: b.agentId, req: noReq, log: () => {},
  });

  assert.strictEqual(got.ok, false, 'an account with no entitlement must not be given a number');
  assert.strictEqual(got.skipped, true,
    'it must report that it deliberately did not try, not that something failed');

  assert.strictEqual(purchases.length, 0,
    `${purchases.length} number(s) were bought for an account that is not paying for calls`);
  assert.strictEqual(searches.length, 0,
    'the carrier should not even have been searched — the refusal is ours to make');

  assert.strictEqual(db.listPhoneConnections(b.userId).filter(c => c.agent_id === b.agentId).length, 0,
    'no phone connection should have been left behind');
});

test('asking twice buys one number, not two', async () => {
  /* A POST can arrive twice. Without this, the second one is a second
     monthly charge for the same employee. */
  const b = await business();

  const first = await autoNumber.giveAgentItsOwnNumber({
    userId: b.userId, agentId: b.agentId, req: noReq, log: () => {},
  });
  const second = await autoNumber.giveAgentItsOwnNumber({
    userId: b.userId, agentId: b.agentId, req: noReq, log: () => {},
  });

  assert.strictEqual(first.ok, true);
  assert.strictEqual(second.ok, true);
  assert.strictEqual(second.reused, true, 'the second attempt must reuse, not buy');
  assert.strictEqual(second.number, first.number, 'and hand back the same number');
  assert.strictEqual(purchases.length, 1,
    `${purchases.length} numbers were bought for one employee — that is a monthly charge each`);
});

test('a carrier refusal leaves no half-made connection behind', async () => {
  /* Saving a connection with no number would make the Phone card look
     half-connected AND would make the idempotency check above refuse to
     try again — so a transient carrier problem would become permanent. */
  refusePurchase = 'number not available';
  const b = await business();

  const got = await autoNumber.giveAgentItsOwnNumber({
    userId: b.userId, agentId: b.agentId, req: noReq, log: () => {},
  });

  assert.strictEqual(got.ok, false, 'it must report the failure');
  assert.ok(got.error, 'and say something the owner can read');

  const conns = db.listPhoneConnections(b.userId).filter(c => c.agent_id === b.agentId);
  assert.strictEqual(conns.length, 0,
    'a connection with no number was saved, which both misleads the owner and blocks a retry');

  /* And a retry works, which is the point of leaving nothing behind. */
  refusePurchase = null;
  const retry = await autoNumber.giveAgentItsOwnNumber({
    userId: b.userId, agentId: b.agentId, req: noReq, log: () => {},
  });
  assert.strictEqual(retry.ok, true, `the retry should have succeeded: ${JSON.stringify(retry)}`);
  assert.strictEqual(retry.reused, undefined, 'the retry must genuinely buy, not claim a reuse');
});

test('deleting an employee hands its number back to the carrier', async () => {
  /* Now that numbers are bought automatically, deleting employees is
     the fastest way on the platform to accumulate paid-for lines that
     answer nobody. */
  const b = await business();
  const got = await autoNumber.giveAgentItsOwnNumber({
    userId: b.userId, agentId: b.agentId, req: noReq, log: () => {},
  });
  assert.strictEqual(got.ok, true);

  const out = await autoNumber.releaseAgentNumbers({
    userId: b.userId, agentId: b.agentId, log: () => {},
  });

  assert.strictEqual(releases.length, 1,
    `the number was not given back — it would bill every month answering nobody `
    + `(${releases.length} releases seen)`);
  assert.strictEqual(out.released.length, 1, 'and it must report what it released');

  assert.strictEqual(db.listPhoneConnections(b.userId).filter(c => c.agent_id === b.agentId).length, 0,
    'the connection must no longer be listed as a live phone line');
});

test('closing an account hands back every number it held', async () => {
  /* The bigger version of the same leak. An account closing with three
     employees leaves three numbers owned by us, billing monthly,
     attached to a customer who no longer exists — and once the account
     is gone there is nothing left to find them by.

     Asserted through the release helper the delete-account route calls
     for each employee, because the route itself needs a password and a
     typed confirmation that have tests of their own. */
  const b = await business();
  const second = await db.createAgent(b.userId, { name: 'Second', role: 'support' });

  /* A PLAN BELONGS TO AN AI EMPLOYEE, so the second one needs one of
     its own before it may rent a number. The free trial covers one, and
     an employee nobody has paid for must not put a monthly line on our
     bill — that is checked in its own file. This test is about handing
     numbers BACK, so both employees are legitimately given one first. */
  const withCalls = Object.values(require('../plans').PLANS).find(pl => pl.phone);
  await db.setAgentPlan(second.id, withCalls.id);

  for (const agentId of [b.agentId, second.id]) {
    const got = await autoNumber.giveAgentItsOwnNumber({
      userId: b.userId, agentId, req: noReq, log: () => {},
    });
    assert.strictEqual(got.ok, true, `provisioning failed for ${agentId}: ${JSON.stringify(got)}`);
  }
  assert.strictEqual(purchases.length, 2, 'two employees, two numbers');

  for (const agentId of [b.agentId, second.id]) {
    await autoNumber.releaseAgentNumbers({ userId: b.userId, agentId, log: () => {} });
  }

  assert.strictEqual(releases.length, 2,
    `${releases.length} of 2 numbers were given back — each one left behind bills every month `
    + 'for an account that no longer exists');
});

test('the shared platform number is never released', async () => {
  /* Releasing a number other businesses are also using would take the
     phone line off all of them. */
  const b = await business();
  const conn = {
    id: 'pcon_shared_test', business_id: b.userId, agent_id: b.agentId,
    phone_number: null, country: 'US', connection_method: 'provisioned',
    provider: 'telnyx', provider_number_id: 'pn_shared', forward_to: '+16285559999',
    number_is_shared: true, status: 'awaiting_setup', verification_status: 'unverified',
    settings: {},
  };
  await db.savePhoneConnection(conn);

  await autoNumber.releaseAgentNumbers({ userId: b.userId, agentId: b.agentId, log: () => {} });

  assert.strictEqual(releases.length, 0,
    'the shared platform number was released, which would cut off every business using it');
});

/* =====================================================================
   A SPARE NUMBER THE ACCOUNT ALREADY PAYS FOR IS REASSIGNED, NOT RE-BOUGHT
   ---------------------------------------------------------------------
   THE OWNER'S REQUEST: "whenever a new agent is created on the server,
   the system purchases a new telephone number through Telnyx, even
   though we already have previously purchased numbers available. This
   results in unnecessary expenses."

   Reuse has run before purchase since an earlier round, so this is here
   as the regression guard for it: the preference is easy to lose in a
   refactor and the only symptom is a bill arriving a month later, by
   which time nobody connects it to a code change.
===================================================================== */
test('a free number already on the account is reassigned instead of bought', async () => {
  const b = await business();

  /* A number this account bought earlier and nobody is using — exactly
     the testing-phase situation the owner describes. */
  owned = [{ id: 'pn_spare_1', number: '+16285551001' }];

  const got = await autoNumber.giveAgentItsOwnNumber({
    userId: b.userId, agentId: b.agentId, req: noReq, log: () => {},
  });

  assert.strictEqual(got.ok, true, `provisioning failed: ${JSON.stringify(got)}`);
  assert.strictEqual(got.number, '+16285551001',
    'the spare number already on the account should have been handed over');
  assert.strictEqual(purchases.length, 0,
    `${purchases.length} number(s) were bought while a paid-for spare sat unused — that is a `
    + 'second monthly charge for nothing');
});

test('a number already assigned to another employee is NOT taken from them', async () => {
  /* The worst thing this code could do: move a working line off a
     business that is taking calls on it. */
  const first = await business();
  owned = [{ id: 'pn_spare_2', number: '+16285551002' }];

  const a = await autoNumber.giveAgentItsOwnNumber({
    userId: first.userId, agentId: first.agentId, req: noReq, log: () => {},
  });
  assert.strictEqual(a.number, '+16285551002', 'the first employee takes the spare');

  /* A second employee, with that same number still the only one owned. */
  const second = await business();
  const bNum = await autoNumber.giveAgentItsOwnNumber({
    userId: second.userId, agentId: second.agentId, req: noReq, log: () => {},
  });

  assert.notStrictEqual(bNum.number, '+16285551002',
    'the second employee was given a number that is already answering calls for the first');
  assert.strictEqual(purchases.length, 1,
    'with no spare left it must buy exactly one, not reassign a line that is in use');
});

/* =====================================================================
   AND DURING TESTING IT CAN BE TOLD NEVER TO BUY AT ALL
   ---------------------------------------------------------------------
   THE OWNER'S REQUEST: "for the time being, please modify the
   allocation logic so that whenever a new agent is created, the system
   automatically reassigns an existing, available, previously purchased
   Telnyx number instead of purchasing a new one. We will revert this
   configuration after the testing phase is complete."

   Preferring reuse was not enough on its own to test with, because a
   spare that could not be reclaimed for ANY reason — in use, the
   account listing failed, the webhook could not be re-pointed — fell
   through to buying, silently, and the owner found out on the bill.

   With PHONE_NUMBERS=reuse-only that fall-through becomes a refusal
   with a sentence explaining it, which is what somebody counting
   numbers during a test actually wants.
===================================================================== */
test('PHONE_NUMBERS=reuse-only hands over a spare', async () => {
  const prev = process.env.PHONE_NUMBERS;
  process.env.PHONE_NUMBERS = 'reuse-only';
  try {
    const b = await business();
    owned = [{ id: 'pn_spare_3', number: '+16285551003' }];

    const got = await autoNumber.giveAgentItsOwnNumber({
      userId: b.userId, agentId: b.agentId, req: noReq, log: () => {},
    });

    assert.strictEqual(got.ok, true, `reuse should still work: ${JSON.stringify(got)}`);
    assert.strictEqual(got.number, '+16285551003');
    assert.strictEqual(purchases.length, 0, 'nothing should have been bought');
  } finally {
    if (prev === undefined) delete process.env.PHONE_NUMBERS;
    else process.env.PHONE_NUMBERS = prev;
  }
});

test('PHONE_NUMBERS=reuse-only buys NOTHING when no spare is free, and says why', async () => {
  const prev = process.env.PHONE_NUMBERS;
  process.env.PHONE_NUMBERS = 'reuse-only';
  try {
    const b = await business();
    owned = [];                       // the account owns nothing spare

    const got = await autoNumber.giveAgentItsOwnNumber({
      userId: b.userId, agentId: b.agentId, req: noReq, log: () => {},
    });

    assert.strictEqual(got.ok, false, 'it must refuse rather than buy');
    assert.strictEqual(got.code, 'reuse_only_none_free');
    assert.strictEqual(purchases.length, 0,
      `${purchases.length} number(s) were bought while the platform was told never to buy`);

    /* The refusal has to be actionable, or the owner is left with an
       employee that has no phone and no idea why. */
    assert.match(got.error, /spare phone number/i, 'the owner must be told what is wrong');
    assert.match(String(got.operatorFix), /PHONE_NUMBERS/,
      'and told which setting is doing it');
    assert.match(String(got.operatorFix), /remove the PHONE_NUMBERS variable/i,
      'and exactly how to undo it after the testing phase');

    /* Nothing half-made left behind, same rule as a carrier refusal. */
    assert.strictEqual(
      db.listPhoneConnections(b.userId).filter(c => c.agent_id === b.agentId).length, 0,
      'a refusal must leave no phone connection behind');
  } finally {
    if (prev === undefined) delete process.env.PHONE_NUMBERS;
    else process.env.PHONE_NUMBERS = prev;
  }
});

test('with the setting absent, buying works exactly as before', async () => {
  /* The revert path. Removing the variable is the whole undo, so it is
     worth proving that removing it is enough. */
  delete process.env.PHONE_NUMBERS;
  const b = await business();
  owned = [];

  const got = await autoNumber.giveAgentItsOwnNumber({
    userId: b.userId, agentId: b.agentId, req: noReq, log: () => {},
  });

  assert.strictEqual(got.ok, true, `${JSON.stringify(got)}`);
  assert.strictEqual(purchases.length, 1, 'it should buy again once the setting is gone');
});

test('a refusal says which spares were considered and why each was passed over', async () => {
  /* "It bought another one" is undiagnosable; "it found this number
     and skipped it because it is already assigned" is a morning's work
     saved. Reuse running before purchase is already proved above — this
     is about being able to tell WHY it did not happen on a real
     account, which is the state the owner is actually in. */
  const prev = process.env.PHONE_NUMBERS;
  process.env.PHONE_NUMBERS = 'reuse-only';
  try {
    const first = await business();
    owned = [{ id: 'pn_busy_1', number: '+16285551050' }];

    /* Give the one spare to an employee, so it is genuinely in use. */
    const taken = await autoNumber.giveAgentItsOwnNumber({
      userId: first.userId, agentId: first.agentId, req: noReq, log: () => {},
    });
    assert.strictEqual(taken.number, '+16285551050');

    /* Now a second employee, with that number still the only one owned. */
    const second = await business();
    const got = await autoNumber.giveAgentItsOwnNumber({
      userId: second.userId, agentId: second.agentId, req: noReq, log: () => {},
    });

    assert.strictEqual(got.ok, false, 'with no free spare and no buying allowed, it must refuse');
    assert.match(String(got.operatorFix), /\+16285551050/,
      'the refusal must name the number it looked at, or the owner cannot act on it');
    assert.match(String(got.operatorFix), /already assigned/i,
      'and say why it was not usable');
  } finally {
    if (prev === undefined) delete process.env.PHONE_NUMBERS;
    else process.env.PHONE_NUMBERS = prev;
  }
});

/* =====================================================================
   AND THE OWNER CAN TELL WHICH OF THE TWO HAPPENED
   ---------------------------------------------------------------------
   "It must assign the numbers already available in Telnyx so they are
    not wasted, and buy a new one only when those are occupied."

   That is what the code does, and has for several rounds — a spare on
   the account is always tried before anything is bought. But the line
   written into the owner's connection history said

       +1628… (bought automatically with the AI employee)

   whether it had been bought or reused. So an owner watching their
   Telnyx bill had no way to tell reuse from purchase, and every new
   employee read as another monthly charge. A product that does the
   right thing and reports the wrong one is indistinguishable from a
   product that does the wrong thing.
===================================================================== */
test('a reused number is not reported as a purchase', async () => {
  const b = await business();
  owned = [{ id: 'pn_spare_say', number: '+16285551099' }];

  const got = await autoNumber.giveAgentItsOwnNumber({
    userId: b.userId, agentId: b.agentId, req: noReq, log: () => {},
  });
  assert.strictEqual(got.ok, true, JSON.stringify(got));
  assert.strictEqual(purchases.length, 0, 'nothing should have been bought');

  const events = db.getIntegrationEvents(b.agentId, b.userId, 20) || [];
  const line = events.find(e => e.type === 'number_provisioned');
  assert.ok(line, 'the number it was given must be recorded at all');

  /* "Nothing new was bought" contains the word and is the opposite of
     the claim, so the check is for the CLAIM, not the word. */
  assert.ok(!/bought (automatically|for this)/i.test(line.detail || ''),
    'A number that was already on the account, costing nothing extra, is recorded as "bought '
    + `automatically". That is the sentence an owner reads while counting their bill: "${line.detail}"`);
  assert.match(line.detail || '', /already|reus|reassign/i,
    `and it should say it was one the account already had: "${line.detail}"`);
});
