/* =====================================================================
   agent-voice-choice.test.js — male or female, and it actually reaches
   the call
   ---------------------------------------------------------------------
   THE OWNER'S REQUEST: "during the AI agent creation process, the user
   must be given an option to select the preferred voice for the agent,
   with two choices: Male Voice or Female Voice... This selection must be
   saved in the agent's configuration and consistently applied to all
   subsequent calls handled by that agent."

   WHAT WAS THERE BEFORE: the bridge read `agent.voice || 'marin'`, and
   NOTHING ever set `agent.voice`. No form offered it, no route accepted
   it, and no record carried it. So every AI employee on the platform,
   for every business, answered the phone in the same voice — and the
   line of code that looked like it supported a choice was the reason
   nobody noticed there wasn't one.

   A feature like this has four places it can be dropped, and dropping
   it in any one of them looks exactly like the others from outside:

     1. the creation form must ASK
     2. the route must STORE what it asked
     3. the agent record must KEEP it
     4. the call must USE it

   This file checks all four, plus the two cases that decide whether
   this release is safe to ship:

     - an employee created BEFORE this feature must not have its voice
       changed under its owner, and
     - the choice must survive being changed later.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const choice = require('../voice/voice-choice');
const bridge = require('../voice/realtime-bridge');
const tools = require('../voice/tools');

const SITE = path.join(__dirname, '..', '..', 'website');

/* ---------------------------------------------------------------------
   1. THE TWO CHOICES MAP TO REAL VOICES THE API WILL ACCEPT
   ---------------------------------------------------------------------
   A voice name outside the Realtime API's ten makes the session fail to
   start, which a caller hears as silence and then a dropped line. So
   this is not a cosmetic check: a typo here is a dead phone line for
   whichever businesses picked that option.
--------------------------------------------------------------------- */
test('each choice maps to a voice the realtime API actually accepts', () => {
  assert.deepStrictEqual(choice.CHOICES, ['female', 'male'],
    'the owner asked for exactly two options');

  for (const id of choice.CHOICES) {
    const name = choice.VOICE_FOR[id];
    assert.ok(name, `"${id}" maps to no voice at all`);

    /* Proved by sending it through the real session builder and the
       real safeVoice guard, rather than by comparing against a list
       copied into this test — a copied list can agree with itself and
       be wrong. */
    const session = bridge.sessionUpdateGA({ instructions: 'x', voice: name, tools: [] });
    assert.strictEqual(session.session.audio.output.voice, name,
      `"${name}" was rejected by the bridge and replaced, so choosing "${id}" would not give `
      + 'that voice — and an unrecognised voice name fails the session outright');
  }

  assert.notStrictEqual(choice.VOICE_FOR.male, choice.VOICE_FOR.female,
    'both choices give the same voice, so the option does nothing');
});

/* ---------------------------------------------------------------------
   2. AN EMPLOYEE CREATED BEFORE THIS FEATURE KEEPS ITS VOICE
   ---------------------------------------------------------------------
   The riskiest thing in this change. Every existing AI employee has
   been answering the phone in `marin` — the old hardcoded default — and
   a release that silently swapped a business's phone voice would be a
   worse surprise than not shipping the feature at all.
--------------------------------------------------------------------- */
test('an agent that predates the choice still answers in the voice it always had', () => {
  /* Exactly what such a record looks like: no voiceGender, no voice. */
  assert.strictEqual(choice.voiceForAgent({ id: 'agt_old', name: 'Helper' }), 'marin',
    'an existing employee\'s phone voice changed under its owner');

  /* And the dashboard must show the option matching what it actually
     speaks with, not an arbitrary first option. */
  assert.strictEqual(choice.choiceOfAgent({ id: 'agt_old' }), 'female',
    'the form would show the wrong option selected for every existing employee');
});

test('an owner who set a specific voice by hand keeps that exact voice', () => {
  /* `shimmer` is female, so the female option is shown — but the voice
     itself is preserved rather than being normalised to marin. */
  assert.strictEqual(choice.voiceForAgent({ voice: 'shimmer' }), 'shimmer');
  assert.strictEqual(choice.choiceOfAgent({ voice: 'shimmer' }), 'female');
  assert.strictEqual(choice.voiceForAgent({ voice: 'echo' }), 'echo');
  assert.strictEqual(choice.choiceOfAgent({ voice: 'echo' }), 'male');
});

/* ---------------------------------------------------------------------
   3. THE CHOICE IS THE AUTHORITY WHEN THE TWO DISAGREE
--------------------------------------------------------------------- */
test('a chosen gender wins over a stored voice of the other gender', () => {
  /* Nothing writes this combination today — no route sets `voice`. But
     "nothing writes it today" is how a latent fault waits, and the
     symptom would be an employee answering in the opposite voice to
     the one its owner can see selected in the dashboard. */
  assert.strictEqual(choice.voiceForAgent({ voiceGender: 'male', voice: 'shimmer' }), 'cedar',
    'a female voice was used on an employee whose owner chose male');
  assert.strictEqual(choice.voiceForAgent({ voiceGender: 'female', voice: 'echo' }), 'marin',
    'a male voice was used on an employee whose owner chose female');

  /* Agreeing is not a conflict, so the specific voice is kept. */
  assert.strictEqual(choice.voiceForAgent({ voiceGender: 'male', voice: 'echo' }), 'echo');
});

test('a stored voice the API would refuse never reaches the call', () => {
  /* safeVoice in the bridge would catch it, but catching it here means
     the fallback is the owner's own CHOICE rather than the platform
     default — which is closer to what they asked for. */
  assert.strictEqual(choice.voiceForAgent({ voiceGender: 'male', voice: 'fable' }), 'cedar');
  assert.strictEqual(choice.voiceForAgent({ voiceGender: 'female', voice: 'nonsense' }), 'marin');
});

/* ---------------------------------------------------------------------
   4. WHAT THE FORM MAY SEND
--------------------------------------------------------------------- */
test('the choice is read generously and answered strictly', () => {
  /* Generous about input because a form can send "Male Voice", a select
     sends "male", and an older record holds a voice name — each has one
     obvious meaning, and refusing them would only produce support
     messages. Strict about output because everything downstream
     branches on exactly two values. */
  for (const yes of ['male', 'MALE', ' Male ', 'Male Voice', 'man', 'm', 'cedar', 'echo']) {
    assert.strictEqual(choice.readChoice(yes), 'male', `"${yes}" should read as male`);
  }
  for (const yes of ['female', 'Female Voice', 'woman', 'f', 'marin', 'shimmer']) {
    assert.strictEqual(choice.readChoice(yes), 'female', `"${yes}" should read as female`);
  }

  /* null, NOT the default, for anything unrecognised — so a caller can
     tell "they did not choose" from "they chose female". On an update
     that is the difference between leaving a business's voice alone and
     silently resetting it. */
  for (const no of ['', '   ', null, undefined, 'banana', 42, {}, []]) {
    assert.strictEqual(choice.readChoice(no), null,
      `${JSON.stringify(no)} should not be read as a choice`);
  }
});

/* ---------------------------------------------------------------------
   5. THE CREATION FORM ASKS, AND SENDS WHAT IT ASKED
   ---------------------------------------------------------------------
   The step most easily left out, and the one the owner would notice
   first: everything else can be perfect and the option simply is not on
   the screen.
--------------------------------------------------------------------- */
test('the creation wizard offers the choice and sends it to the server', () => {
  const wizard = fs.readFileSync(path.join(SITE, 'wizard.html'), 'utf8');

  assert.match(wizard, /id="agent-voice"/,
    'the creation form has no voice field, so the owner is never asked');
  assert.match(wizard, /value="male"/, 'the male option is missing from the form');
  assert.match(wizard, /value="female"/, 'the female option is missing from the form');

  /* Asked AND sent. A field the form reads and then drops is the same
     to the owner as no field at all. */
  assert.match(wizard, /voiceGender/,
    'the form never sends the choice, so the server cannot store it');
  assert.match(wizard, /reallyCreateAgent\(\{[^}]*voiceGender/,
    'the choice is read but not included in the creation request');
});

test('and the agent can be changed to the other voice later', () => {
  /* The wizard's own hint promises this, so it has to exist. */
  const manage = fs.readFileSync(path.join(SITE, 'manage.html'), 'utf8');
  assert.match(manage, /id="f-voice"/, 'there is nowhere to change the voice after creation');
  assert.match(manage, /voiceGender: document\.getElementById\('f-voice'\)\.value/,
    'the manage page shows the field but does not save it');
  assert.match(manage, /agent\.voiceGender === 'male'/,
    'the form does not load the agent\'s current choice, so it would always show female');
});

/* ---------------------------------------------------------------------
   6. THE ROUTE STORES IT, AND THE CALL USES IT
--------------------------------------------------------------------- */
test('the create and update route accepts the choice', () => {
  const agents = fs.readFileSync(path.join(__dirname, '..', 'routes', 'agents.js'), 'utf8');
  assert.match(agents, /voiceChoice\.readChoice/,
    'the route does not read the choice, so the form\'s value is discarded');
  assert.match(agents, /out\.voiceGender = picked/,
    'the route reads the choice but does not store it on the agent');

  /* In pickEditableFields, which both create and update go through —
     two code paths for one value is how this product acquired most of
     its faults. */
  const picker = agents.slice(agents.indexOf('function pickEditableFields'));
  assert.match(picker.slice(0, picker.indexOf('\n}')), /voiceGender/,
    'the choice is handled outside pickEditableFields, so creating and updating can drift');
});

test('the call opens with the chosen voice, not a hardcoded one', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const call = server.slice(server.indexOf('bridgeCall({'), server.indexOf('bridgeCall({') + 2500);

  assert.match(call, /voice: voiceChoice\.voiceForAgent\(agent\)/,
    'the call still picks its voice itself. This is the original fault: the bridge read '
    + '`agent.voice || \'marin\'` and nothing ever set agent.voice, so every employee on the '
    + 'platform answered in the same voice.');
  assert.ok(!/voice: agent\.voice \|\| 'marin'/.test(server),
    'the hardcoded default is still in place');
});

/* ---------------------------------------------------------------------
   7. AND THE CARRIER'S OWN SPEECH MATCHES
   ---------------------------------------------------------------------
   The owner asked for the choice to apply to "an incoming or outgoing
   phone call". Almost every spoken word comes from the realtime model,
   but an older path speaks through the carrier — used by the outbound
   dialer and a few spoken fallbacks — and it had no voice at all.
--------------------------------------------------------------------- */
test('the carrier path speaks in the chosen gender too', () => {
  assert.strictEqual(choice.carrierVoiceForAgent({ voiceGender: 'male' }), 'man');
  assert.strictEqual(choice.carrierVoiceForAgent({ voiceGender: 'female' }), 'woman');
  assert.strictEqual(choice.carrierVoiceForAgent(null), 'woman',
    'with no agent at all it must still name a voice rather than emit undefined');

  const voiceRoutes = fs.readFileSync(path.join(__dirname, '..', 'routes', 'voice.js'), 'utf8');

  /* Every line spoken to someone who HAS an agent must carry a voice.
     The remaining bare <Say> elements are the "no such agent" replies,
     where there is no choice to honour. */
  const bare = (voiceRoutes.match(/<Say>/g) || []).length;
  const withVoice = (voiceRoutes.match(/<Say voice=/g) || []).length;
  assert.ok(withVoice >= 8,
    `only ${withVoice} spoken lines carry a voice; the conversation itself must not be in the `
    + 'carrier default while the greeting is in the chosen one');
  assert.ok(bare <= 3,
    `${bare} spoken lines still have no voice. Only the "unknown agent" replies may, because `
    + 'there is no agent to read a choice from.');

  /* `man` and `woman` on purpose: valid since TwiML existed and
     impossible for an account to refuse. A neural voice an account does
     not have enabled is rejected, and a rejected <Say> is a caller
     hearing nothing. */
  assert.ok(!/Polly\.|Google\./.test(voiceRoutes),
    'a neural carrier voice was used; an account without it enabled gets a refused <Say>, '
    + 'which the caller hears as silence');
});

/* =====================================================================
   8. THE WHOLE CHAIN, THROUGH THE REAL SERVER
   ---------------------------------------------------------------------
   Everything above checks one link each. This creates an employee the
   way the wizard does, over HTTP, against the real server — and then
   asks the call path what voice it would open with. If any link is
   broken, this is the test that notices, and it is the one that matches
   what the owner will actually do.
===================================================================== */
const { before, after } = require('node:test');
const http = require('http');
const os = require('os');
const { spawn } = require('child_process');

const PORT = 4877;
const E2E_DB = path.join(os.tmpdir(), `voice-choice-${process.pid}.json`);
let child;

function api(pathname, { method = 'GET', body, token } = {}) {
  return new Promise((resolve) => {
    let data = null;
    const headers = {};
    if (token) headers.Authorization = 'Bearer ' + token;
    if (body !== undefined) {
      data = JSON.stringify(body);
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(data);
    }
    const r = http.request({ host: '127.0.0.1', port: PORT, path: pathname, method, headers }, (res) => {
      let b = ''; res.on('data', d => { b += d; });
      res.on('end', () => { let p; try { p = JSON.parse(b); } catch { p = b; } resolve({ status: res.statusCode, body: p }); });
    });
    r.on('error', e => resolve({ status: 0, body: { error: e.message } }));
    if (data) r.write(data);
    r.end();
  });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

before(async () => {
  child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT), DB_FILE: E2E_DB, NODE_ENV: 'production',
      JWT_SECRET: 'voicechoicesecret_'.repeat(2),
      PUBLIC_BACKEND_URL: `http://127.0.0.1:${PORT}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', () => {});
  child.stderr.on('data', () => {});
  for (let i = 0; i < 80; i++) {
    const h = await api('/health');
    if (h.status === 200) return;
    await sleep(150);
  }
});

after(() => {
  if (child) child.kill('SIGKILL');
  try { fs.unlinkSync(E2E_DB); } catch { /* gone */ }
});

async function owner() {
  const su = await api('/api/auth/signup', {
    method: 'POST',
    body: {
      name: 'Joe', company: 'Joe Pizza',
      email: `voice_${Date.now()}_${Math.random().toString(36).slice(2, 7)}@example.com`,
      password: 'Str0ngPassw0rd!x',
    },
  });
  assert.strictEqual(su.status, 201, `signup failed: ${JSON.stringify(su.body)}`);
  return su.body.token;
}

test('creating an employee with Male voice stores it and the call uses it', async () => {
  const token = await owner();

  const made = await api('/api/agents', {
    method: 'POST', token,
    body: { name: 'Tony', role: 'orders', tone: 'friendly', voiceGender: 'male' },
  });
  assert.strictEqual(made.status, 201, `create failed: ${JSON.stringify(made.body)}`);

  const agent = made.body.agent;
  assert.strictEqual(agent.voiceGender, 'male',
    'the choice did not survive creation, so the call has nothing to read');

  /* And it must come back on a later read, which is what the dashboard
     and the call path both use. */
  const listed = await api('/api/agents', { token });
  const again = (listed.body.agents || []).find(a => a.id === agent.id);
  assert.strictEqual(again.voiceGender, 'male', 'the choice is not returned when the agent is read');

  /* The question that matters: what voice would the call open with? */
  assert.strictEqual(choice.voiceForAgent(again), 'cedar',
    'the stored choice does not resolve to the male voice on the call');
});

test('creating one with Female voice gives the other voice', async () => {
  const token = await owner();
  const made = await api('/api/agents', {
    method: 'POST', token,
    body: { name: 'Maria', role: 'orders', tone: 'friendly', voiceGender: 'female' },
  });
  assert.strictEqual(made.status, 201, `create failed: ${JSON.stringify(made.body)}`);
  assert.strictEqual(made.body.agent.voiceGender, 'female');
  assert.strictEqual(choice.voiceForAgent(made.body.agent), 'marin');
});

test('creating one with no choice at all still works and sounds as it always did', async () => {
  /* An older cached copy of the wizard, or any API caller that predates
     this field. It must not fail, and it must not change what existing
     employees sound like. */
  const token = await owner();
  const made = await api('/api/agents', {
    method: 'POST', token,
    body: { name: 'Sam', role: 'orders', tone: 'friendly' },
  });
  assert.strictEqual(made.status, 201, `create failed: ${JSON.stringify(made.body)}`);
  assert.strictEqual(choice.voiceForAgent(made.body.agent), 'marin');
});

test('the owner can switch an existing employee to the other voice', async () => {
  const token = await owner();
  const made = await api('/api/agents', {
    method: 'POST', token,
    body: { name: 'Switch', role: 'orders', tone: 'friendly', voiceGender: 'female' },
  });
  const id = made.body.agent.id;
  assert.strictEqual(choice.voiceForAgent(made.body.agent), 'marin');

  const saved = await api(`/api/agents/${id}`, {
    method: 'PATCH', token, body: { voiceGender: 'male' },
  });
  assert.ok(saved.status === 200 || saved.status === 201,
    `update failed (${saved.status}): ${JSON.stringify(saved.body)}`);

  const read = await api('/api/agents', { token });
  const after2 = (read.body.agents || []).find(a => a.id === id);
  assert.strictEqual(after2.voiceGender, 'male', 'the change was not saved');
  assert.strictEqual(choice.voiceForAgent(after2), 'cedar',
    'the employee would still answer in the old voice after the owner changed it');
});

test('a junk value on update leaves a working voice alone', async () => {
  /* readChoice returns null for anything unrecognised and the route
     then stores nothing, so a stray field cannot silently reset the
     voice a business is already using. */
  const token = await owner();
  const made = await api('/api/agents', {
    method: 'POST', token,
    body: { name: 'Keep', role: 'orders', tone: 'friendly', voiceGender: 'male' },
  });
  const id = made.body.agent.id;

  await api(`/api/agents/${id}`, { method: 'PATCH', token, body: { voiceGender: 'banana' } });

  const read = await api('/api/agents', { token });
  const after2 = (read.body.agents || []).find(a => a.id === id);
  assert.strictEqual(after2.voiceGender, 'male',
    'a nonsense value reset the voice this business had chosen');
});

/* =====================================================================
   9. AND IT MUST NOT SOUND PRE-RECORDED
   ---------------------------------------------------------------------
   THE OWNER'S REQUEST: the voice should sound "natural, conversational
   and human-like, with appropriate tone, pauses and responsiveness,
   rather than sounding robotic or like a pre-recorded message."

   Sounding robotic and sounding pre-recorded are two different faults.
   The brief already asked for a manner — calm, warm, competent, not
   robotic — and a model can satisfy all of that and still sound like a
   recording, because it delivers every sentence at the same even pace
   and opens every turn the same way. That is what makes a caller ask
   whether they are talking to a machine.
===================================================================== */
test('the agent is told to vary its delivery, not just its manner', () => {
  const brief = tools.buildInstructions(
    { name: 'Maria', company: "Joe's Pizza", role: 'orders' },
    null,
    { call_id: 'c1', caller_number: '+14155551212' },
  );

  assert.match(brief, /Not bubbly\. Not robotic\./,
    'the manner line should still be there — this is in addition to it, not instead');

  assert.match(brief, /Vary how you speak/,
    'nothing asks for varied delivery, so every turn comes out at the same even pace — which '
    + 'is what makes a caller ask if they are talking to a machine');
  assert.match(brief, /natural beat/i,
    'pauses were named explicitly in the request and are what a thoughtful person does');
  assert.match(brief, /React to what they said/i,
    'responsiveness was named explicitly in the request');

  /* A rule given twice in two wordings is not emphasis — the model has
     to decide which version it is following. */
  assert.strictEqual((brief.match(/[Nn]ot robotic/g) || []).length, 1,
    'the "not robotic" instruction now appears more than once, so the model has to choose '
    + 'between wordings instead of following one');
});
