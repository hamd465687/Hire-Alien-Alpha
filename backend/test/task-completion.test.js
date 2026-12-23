/* =====================================================================
   task-completion.test.js
   ---------------------------------------------------------------------
   Two things the owner asked for, which are really one thing:

     "When I confirmed the order it still repeats its old message and
      does not say like your order is confirmed, and does not ask for
      my details like name, phone etc — and same for every other role."

     "When an order has been taken, or a complaint is registered
      successfully, or any other task is done by any agent of any role,
      the business gets a notification on the app, spotlighted, so the
      business is urgently notified with all the details."

   One thing, because a job that cannot say it is FINISHED cannot
   announce that it finished either. The whole chain is:

     the prompt tells the agent how to close a job, and to report it
         |
     the agent returns task_complete in its hidden data block
         |
     the runtime turns that into a capture entry marked taskComplete
         |
     the app pushes `task-complete` to the window
         |
     the preload bridge exposes it as onTaskComplete
         |
     the renderer spotlights it and holds it until acknowledged

   Six links. A break in any one of them looks exactly the same to the
   owner — nothing happens — and five of the six are silent failures
   that no existing test would notice, because each file is correct on
   its own terms. So this file tests the JOINS rather than the parts:
   what one end emits against what the other end reads.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const APP = path.join(__dirname, '..', '..', 'desktop-app');
const hasApp = fs.existsSync(path.join(APP, 'runtime-core', 'roles', 'conduct.js'));

/* The app ships separately from the server, so a server-only copy
   skips these rather than failing. Stated out loud, because a silent
   skip once hid eight tests for a whole release. */
const when = hasApp ? test : (name) => test(name, { skip: 'desktop-app is not in this copy' }, () => {});

const read = (...p) => fs.readFileSync(path.join(APP, ...p), 'utf8');

/* =====================================================================
   1. THE PROMPT — does the agent know what "done" looks like?
===================================================================== */
when('every role is told how to close a job, not just how to gather', () => {
  const conduct = require(path.join(APP, 'runtime-core', 'roles', 'conduct.js'));
  const { REGISTRY } = require(path.join(APP, 'runtime-core', 'roles', 'index.js'));

  for (const roleKey of Object.keys(REGISTRY)) {
    const text = conduct.buildConductSection(roleKey, 'conv-1');

    /* The exact failure the owner reported: confirmation produced the
       summary again, because nothing said what else to do. */
    assert.match(text, /do not send it again|DONE — do not send/i,
      `${roleKey} is not told to stop repeating itself`);
    assert.match(text, /CLOSING THE/i, `${roleKey} has no closing instruction`);
    assert.match(text, /reference/i, `${roleKey} is never told to give a reference`);
    assert.match(text, /not to summarize again|do not.*repeat the itemised summary/i,
      `${roleKey} is not told that confirmation means close rather than re-summarise`);
  }
});

when('a job that must be fulfilled asks for the details it cannot be fulfilled without', () => {
  const conduct = require(path.join(APP, 'runtime-core', 'roles', 'conduct.js'));

  /* The owner's complaint was that it "doesn't ask for my details like
     name, phone". These are the roles where the business physically
     cannot act without them. */
  for (const roleKey of ['orders', 'complaint', 'appointment', 'receptionist', 'hr', 'custom']) {
    const text = conduct.buildConductSection(roleKey, 'c');
    assert.match(text, /BEFORE you can treat this .* as complete, you must have/i,
      `${roleKey} never insists on contact details`);
    assert.match(text, /name/i, `${roleKey} does not ask for a name`);
    assert.match(text, /phone/i, `${roleKey} does not ask for a phone number`);
  }

  /* ...and the one role where demanding them would be obstructive.
     "What time do you close" must not require a phone number. */
  const support = conduct.buildConductSection('support', 'c');
  assert.match(support, /Do not ask for contact details for a question you can simply answer/i,
    'the support role would interrogate someone asking a simple question');
});

when('a simple answered question gets no closing ceremony and no reference', () => {
  const conduct = require(path.join(APP, 'runtime-core', 'roles', 'conduct.js'));

  /* Six of the seven roles end with something the business must act on
     — an order to cook, a complaint to answer. Support usually ends
     with a question answered and nothing to track.

     Given the same closing instruction as the rest, it would answer
     "what time do you close?" with "your question has been answered,
     your reference is REF-7K2PD". That is a call-centre impersonation,
     not professionalism, and it would arrive on every trivial message. */
  const support = conduct.buildConductSection('support', 'c');
  assert.match(support, /nothing to track and nothing to close/i,
    'the support role closes formally even when it merely answered a question');
  assert.match(support, /do NOT give out a reference number for a question you have just answered/i,
    'the support role would hand out a reference for "what time do you close?"');
  assert.match(support, /When the matter has to go to a person/i,
    'the support role is not told when closing formally IS right');

  /* ...and the roles that always produce something to track must keep
     closing on confirmation. */
  for (const role of ['orders', 'complaint', 'appointment']) {
    const text = conduct.buildConductSection(role, 'c');
    assert.match(text, /that is your cue to\nCLOSE, not to summarize again/i,
      `${role} no longer closes when the customer confirms`);
    assert.ok(!/nothing to track and nothing to close/i.test(text),
      `${role} was given the support role's "nothing to close" wording`);
  }
});

when('the contact-details requirement is no longer gated behind the documents', () => {
  /* THE BUG. Both roles said to collect contact details "only if the
     business's documents indicate these are needed" — and a menu never
     says that, because it is too obvious to write down. So the
     condition was almost never met and the agent almost never asked. */
  for (const role of ['orders.js', 'appointment.js']) {
    const src = read('runtime-core', 'roles', role);
    assert.ok(!/documents indicate these are (needed|collected)/i.test(src),
      `${role} still only collects contact details if the documents mention them, `
      + 'which is what stopped it ever asking');
    assert.match(src, /required, whether or not the documents mention them/i,
      `${role} does not state that contact details are required by the job`);
  }
});

when('the reference is generated for the agent, never invented by it', () => {
  const conduct = require(path.join(APP, 'runtime-core', 'roles', 'conduct.js'));

  /* An invented reference is worse than none: the customer reads it
     back and nobody can find it. */
  const a = conduct.referenceFor('orders', 'conv-abc');
  const b = conduct.referenceFor('orders', 'conv-abc');
  assert.equal(a, b, 'the same conversation produced two different references, so the one the '
    + 'customer was told is not the one in the record');
  assert.notEqual(a, conduct.referenceFor('orders', 'conv-xyz'),
    'two different conversations share a reference');

  assert.match(a, /^ORD-[A-Z0-9]{5}$/, 'an order reference does not read as one: ' + a);
  assert.match(conduct.referenceFor('complaint', 'c'), /^CMP-/);

  /* Read back over the phone by a customer standing in a shop. */
  assert.ok(!/[01IO]/.test(a.split('-')[1]),
    'the reference contains characters that are misheard out loud (0/O, 1/I): ' + a);

  const text = conduct.buildConductSection('orders', 'conv-abc');
  assert.ok(text.includes(a), 'the reference is not actually given to the agent');
  assert.match(text, /invent a different reference number|Use .* and no other/i,
    'nothing stops the agent inventing its own reference');
});

/* =====================================================================
   2. THE JOIN THAT MATTERS MOST — what the prompt asks for against
      what the runtime reads back
===================================================================== */
when('the field the prompt asks for is the field the runtime reads', () => {
  const conduct = require(path.join(APP, 'runtime-core', 'roles', 'conduct.js'));
  const schema = conduct.completionSchemaFor('orders');

  /* A rename on one side of this join is invisible on the other: the
     agent reports task_complete, the runtime looks for something else,
     and no notification ever appears with nothing logged anywhere. */
  assert.ok('task_complete' in schema, 'the agent is never asked to report completion');
  assert.ok('task_reference' in schema);
  assert.ok('task_summary' in schema);

  assert.match(schema.task_complete, /ONLY in the message where you actually closed/i,
    'nothing stops the agent reporting completion on every message, which would spotlight '
    + 'a notification for each one');
  assert.match(schema.task_complete, /never true again/i,
    'nothing stops the same job being announced twice');

  const core = read('runtime-core', 'server-core.js');
  assert.match(core, /extractedData\.task_complete/,
    'the runtime never reads task_complete, so a finished job is never announced');
  assert.match(core, /completionSchemaFor/,
    'the completion fields are not added to the hidden data block, so the agent is never '
    + 'asked for them');
  assert.match(core, /buildConductSection/,
    'the conduct section is never added to the prompt, so no role learns how to close');
});

when('no field is defined twice in the block the agent fills in', () => {
  /* The role's own schema and the CRM shape both describe some of the
     same fields. Concatenated, each appeared TWICE under two different
     descriptions:

       "items": array of {name, quantity} — every item mentioned so far...
       "items": array of {name, quantity} — what they ordered...

     Not valid JSON, and it hands the model two definitions of one
     field and lets it choose. Found by reading the assembled prompt
     rather than the code — which is the only way this kind of fault
     shows up. */
  const fs2 = require('fs');
  const path2 = require('path');
  const Module = require('module');

  const file = path.join(APP, 'runtime-core', 'server-core.js');
  const src = fs2.readFileSync(file, 'utf8').replace(
    'module.exports = { businessHoursState, createRuntimeInstance };',
    'module.exports = { buildSystemPrompt };');
  const m = new Module('server-core-probe', null);
  m.filename = file;
  m.paths = Module._nodeModulePaths(path2.dirname(file));
  m._compile(src, m.filename);

  const { REGISTRY } = require(path.join(APP, 'runtime-core', 'roles', 'index.js'));

  for (const role of Object.keys(REGISTRY)) {
    const prompt = m.exports.buildSystemPrompt(
      { name: 'T', role, tone: 'friendly' }, [], [], 'whatsapp:+1');

    const block = prompt.slice(
      prompt.indexOf('<<<DATA>>>') + '<<<DATA>>>'.length,
      prompt.indexOf('<<<END_DATA>>>'));

    const keys = [...block.matchAll(/^\s*"([a-z_]+)":/gm)].map(x => x[1]);
    const dupes = [...new Set(keys.filter((k, i) => keys.indexOf(k) !== i))];

    assert.deepEqual(dupes, [],
      `${role} defines ${dupes.join(', ')} more than once, so the agent is given two `
      + 'descriptions of the same field and the block is not valid JSON');

    /* The completion fields must survive the merge. */
    for (const need of ['task_complete', 'task_reference', 'task_summary']) {
      assert.ok(keys.includes(need), `${role} lost ${need} when the fields were merged`);
    }
  }
});

when('a completed job is announced even when it captured nothing new', () => {
  const core = read('runtime-core', 'server-core.js');
  /* A closing "yes, confirmed" often captures no NEW field — the items
     were captured earlier. Keyed only on hasCapture, the one message
     that matters would be the one that raised nothing. */
  assert.match(core, /hasCapture \|\| taskComplete/,
    'a confirmation that captures nothing new raises no notification, which is exactly the '
    + 'message the owner needs');
});

when('a finished job is distinguishable from a detail captured mid-conversation', () => {
  const core = read('runtime-core', 'server-core.js');
  assert.match(core, /taskComplete,/, 'the entry does not carry whether the job finished');
  assert.match(core, /completedMessage\(/,
    'a finished job is described with the same words as a half-captured detail, so the owner '
    + 'cannot tell which one means start cooking');

  const main = read('main.js');
  assert.match(main, /KIND_TITLE_DONE/, 'a confirmed order and a captured detail share a title');
  assert.match(main, /urgency: entry\.taskComplete \? 'critical' : 'normal'/,
    'a confirmed order raises the same quiet notification as any other capture');
});

/* =====================================================================
   3. THE REMAINING LINKS, END TO END
===================================================================== */
when('the app pushes a finished job to the window and the bridge exposes it', () => {
  const main = read('main.js');
  const preload = read('preload.js');
  const renderer = read('renderer', 'renderer.js');

  /* The channel name has to be identical in all three files. Nothing
     errors if it is not — the event is simply never delivered. */
  assert.match(main, /webContents\.send\('task-complete'/,
    'main never pushes a completed job to the window');
  assert.match(preload, /ipcRenderer\.on\('task-complete'/,
    'the preload bridge does not listen for task-complete, so the push is dropped silently');
  assert.match(preload, /onTaskComplete/, 'the bridge exposes no onTaskComplete');
  assert.match(renderer, /window\.hirealien\.onTaskComplete/,
    'the renderer never subscribes, so nothing is ever spotlighted');
});

when('the spotlight carries the details, not just a headline', () => {
  const main = read('main.js');
  /* "Urgently notified with ALL the details" — a headline alone would
     mean opening the app to find out what was ordered. */
  for (const field of ['details', 'reference', 'channel', 'summary', 'agentName']) {
    assert.match(main, new RegExp('\\b' + field + ':'),
      `the spotlight payload carries no ${field}, so the owner cannot act without opening the app`);
  }
});

when('the spotlight exists in the markup and the styles', () => {
  const html = read('renderer', 'index.html');
  const css = read('renderer', 'style.css');

  assert.match(html, /id="spotlight-veil"/, 'there is nowhere for the spotlight to draw');
  assert.match(html, /id="spotlight-stack"/);
  /* Announced to a screen reader as well as shown. */
  assert.match(html, /role="alert"/, 'the spotlight is invisible to a screen reader');
  assert.match(html, /aria-live="assertive"/);

  assert.match(css, /\.spot-card\s*\{/, 'the spotlight has no styling, so it would draw unstyled');
  assert.match(css, /\.spot-card\.is-complaint/,
    'a complaint is dressed up exactly like a sale');
  assert.match(css, /prefers-reduced-motion/,
    'the spotlight animates regardless of the viewer\'s motion preference');

  /* THE NEWEST CARD MUST NEVER BE THE CLIPPED ONE.
     The stack was column-reverse, which put the newest card at the top
     — and the top is exactly where a stack taller than the window is
     cut off. On a busy night the card that mattered most was the one
     with its header sliced away. */
  assert.ok(!/\.spotlight-stack\s*\{[^}]*column-reverse/.test(css),
    'the spotlight stacks newest-first, so an overflowing stack clips the newest card');
  assert.match(css, /\.spot-card:not\(:last-child\)[^{]*\{[^}]*display:\s*none/,
    'every card is shown in full, so four of them push the newest off the screen');
});

when('the spotlight stays until acknowledged rather than timing out', () => {
  const renderer = read('renderer', 'renderer.js');
  /* The whole reason it exists: a desktop notification already
     disappears on its own, and that is what was missing the order. */
  /* Matched loosely on purpose: the first version of this test used
     [^)]* and so could not see past the parentheses of an arrow
     function, which let `setTimeout(() => close(card), 6000)` through
     — the exact mutation it was written to catch. */
  assert.ok(!/setTimeout\((?:(?!\bgo\b)[\s\S]){0,60}?close\(\s*card\s*\)/.test(renderer),
    'the spotlight dismisses itself on a timer, which is the behaviour it was built to replace');
  assert.match(renderer, /spot-ack/, 'there is no way to acknowledge a spotlight');
  assert.match(renderer, /MAX_SHOWN/,
    'a busy night would fill the screen with cards and none would be readable');
});

when('the spotlight opens the real record, using controls that exist', () => {
  const renderer = read('renderer', 'renderer.js');

  /* Instructions and code that name a control which does not exist
     have cost this project several releases. selectAgent and the CRM
     tab button are the real ones. */
  assert.match(renderer, /selectAgent/,
    'the spotlight calls something other than selectAgent to open an agent');
  assert.match(renderer, /tab-btn\[data-tab="crm"\]/,
    'the spotlight does not open the Customers tab the way the app opens it');

  assert.ok(!/typeof openAgent|showTab\(/.test(renderer),
    'the spotlight still calls openAgent/showTab, which do not exist in this app');
});
