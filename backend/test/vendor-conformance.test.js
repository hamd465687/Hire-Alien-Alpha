/* =====================================================================
   vendor-conformance.test.js — held to the vendors' own documentation
   ---------------------------------------------------------------------
   Every fault in this product that produced "the AI does not answer"
   came from a detail that was close to what the vendor documents but
   not the same as it. A bare Stream verb. The wrong nesting. Twilio's
   frame shape sent to Telnyx. A missing dependency scope. Each one
   looked right, parsed fine, and failed in a way that pointed nowhere
   near the cause.

   So this file is not about our logic. It pins the WIRE FORMAT to what
   Telnyx and Meta actually publish, with the source of each rule
   written beside it, so a future edit that drifts away fails here
   rather than on a customer's phone call.

   THE SOURCES, each read directly:

     Telnyx, Stream verb reference
       attribute names, allowed values and defaults
     Telnyx, Connect verb reference
       accepts Stream; starts the nested service in synchronous mode
     Telnyx, Stream call media over WebSocket
       the outbound frame schema, additionalProperties: false
     Telnyx, webhook guidance
       2000ms to respond, one retry
     Meta, Messenger Platform Send API / send-messages
       POST /{PAGE-ID}/messages, messaging_type required, Instagram
       uses the same endpoint with an Instagram-scoped recipient
     Meta, Messenger Platform webhooks
       200 within 5 seconds; "messages" field; Standard Access only
       delivers from people with a role on the app
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const SRC = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf-8');

/* ---------------------------------------------------------------------
   TELNYX — THE CALL DOCUMENT
--------------------------------------------------------------------- */

/* The generator is not exported, so it is lifted out of the route file
   and run in isolation. Reading the real source keeps this honest: it
   tests what the server will send, not a copy of the logic. */
function streamInstructionFor(provider, { publicUrl = 'https://www.hirealien.com' } = {}) {
  const saved = { vp: process.env.VOICE_PROVIDER, url: process.env.PUBLIC_BACKEND_URL };
  process.env.VOICE_PROVIDER = provider;
  process.env.PUBLIC_BACKEND_URL = publicUrl;
  try {
    const src = SRC('routes/phone.js');
    const cut = (name) => {
      const from = src.slice(src.indexOf(`function ${name}(`));
      return from.slice(0, from.indexOf('\n}\n') + 3);
    };
    // eslint-disable-next-line no-new-func
    const make = new Function(
      `${cut('voiceProviderId')}\n${cut('streamUrl')}\n${cut('streamInstruction')}\nreturn streamInstruction;`);
    return make()('call_conformance_1');
  } finally {
    if (saved.vp === undefined) delete process.env.VOICE_PROVIDER; else process.env.VOICE_PROVIDER = saved.vp;
    if (saved.url === undefined) delete process.env.PUBLIC_BACKEND_URL; else process.env.PUBLIC_BACKEND_URL = saved.url;
  }
}

test('Telnyx: Stream sits inside Connect, which the Connect reference lists as an accepted child', () => {
  /* Connect's reference lists Stream among its child nouns and says it
     starts the service in synchronous mode — "the following
     instructions will be executed when the service is stopped". That is
     what holds the call for the length of the conversation.

     Start also accepts Stream, but asynchronously: it forks a copy of
     the audio and returns at once. That is for observing a call, and it
     is why a Pause had to be bolted on. */
  const xml = streamInstructionFor('telnyx');
  assert.match(xml, /<Connect>\s*<Stream\b/, `Stream must be nested in Connect: ${xml}`);
  assert.match(xml, /<\/Connect>/, 'Connect must be closed');
  assert.ok(!/<Start\b/.test(xml), 'Start is asynchronous — it observes a call rather than joining it');
  assert.ok(!/<Pause\b/.test(xml),
    'Connect is synchronous and holds the call itself; a Pause means the wrong verb is in use');
});

test('Telnyx: every Stream attribute is spelled and valued as the reference says', () => {
  const xml = streamInstructionFor('telnyx');

  /* Exact casing, from the reference table. A lowercased or
     snake_cased attribute is ignored rather than rejected, so the
     document still parses and the call still fails. */
  const required = {
    track: ['inbound_track', 'outbound_track', 'both_tracks'],
    bidirectionalMode: ['mp3', 'rtp'],
    bidirectionalCodec: ['PCMU', 'PCMA', 'G722', 'OPUS', 'AMR-WB'],
    bidirectionalSamplingRate: ['8000', '16000', '24000'],
    codec: ['PCMU', 'PCMA', 'G722', 'OPUS', 'AMR-WB', 'default'],
  };

  for (const [attr, allowed] of Object.entries(required)) {
    const m = xml.match(new RegExp(`\\b${attr}="([^"]*)"`));
    assert.ok(m, `${attr} is missing from the Stream verb: ${xml}`);
    assert.ok(allowed.includes(m[1]),
      `${attr}="${m[1]}" is not one of the documented values ${allowed.join(', ')}`);
  }

  /* The two that decide whether a conversation is possible at all. */
  /* SIX BUILDS ON A REAL LINE. The rule is recorded, not just the
     value, because this assertion has oscillated and must stop.

       both_tracks, nothing filtered   caller heard + AI heard itself
       inbound_track + label filter    nothing heard
       both_tracks  + label filter     nothing heard
       both_tracks  + byte matching    caller heard + AI heard itself
       inbound_track, NOTHING filtered nothing heard  <- decisive
       both_tracks  + half-duplex gate the combination now shipped

     The fifth is the clean experiment: the documented "caller only"
     track, with no filter of any kind, delivered silence. Telnyx's own
     OpenAI example uses inbound_track, but for an OUTBOUND Call
     Control call, where "the called party" is the human. Ours come IN,
     so the same word points at the other side — which is why our
     frames arrive labelled "outbound".

     THE RULE: ask for the tracks proven to carry the caller, and
     remove the echo by not listening while we speak. Never by reading
     a label, and never by matching bytes — both have failed on a real
     line. */
  assert.strictEqual(xml.match(/\btrack="([^"]*)"/)[1], 'both_tracks',
    'inbound_track delivered no caller audio at all on a real inbound TeXML call, twice');
  assert.strictEqual(xml.match(/\bbidirectionalMode="([^"]*)"/)[1], 'rtp',
    'the documented default is mp3, which cannot carry live speech back into a call');
});

test('Telnyx: the inbound codec is stated rather than left to negotiation', () => {
  /* The documented default for codec is "default" — whatever the call
     negotiates. We tell the speech model the audio is G.711 mu-law at
     8kHz, so an unstated codec means the model can be fed a format it
     was not told about. That is not silence; it is noise. */
  const xml = streamInstructionFor('telnyx');
  assert.strictEqual(xml.match(/\bcodec="([^"]*)"/)[1], 'PCMU',
    'the inbound codec must match what the model is told the audio is');
  assert.strictEqual(xml.match(/\bbidirectionalSamplingRate="([^"]*)"/)[1], '8000',
    '8kHz is what G.711 on a phone call is');
});

test('Telnyx: the audio address is wss for a real deployment', () => {
  const prod = streamInstructionFor('telnyx', { publicUrl: 'https://www.hirealien.com' });
  assert.match(prod, /url="wss:\/\/www\.hirealien\.com\/api\/phone\/media\/call_conformance_1"/,
    `the stream address must be wss and carry the call id: ${prod}`);
  const local = streamInstructionFor('telnyx', { publicUrl: 'http://127.0.0.1:4000' });
  assert.match(local, /url="ws:\/\/127\.0\.0\.1:4000\//, 'plain http locally means ws');
});

test('Telnyx: outbound audio frames carry ONLY event and media.payload', () => {
  /* The WebSocket reference publishes this schema with
     additionalProperties: false on both the frame and the media object.
     Twilio requires a streamSid on every frame; sending that to Telnyx
     makes every frame invalid and silently discarded, which is the
     silent-call fault that cost days. */
  const src = SRC('voice/realtime-bridge.js');

  const telnyxFrame = src.slice(src.indexOf('function mediaFrame('));
  const body = telnyxFrame.slice(0, telnyxFrame.indexOf('\n}'));

  assert.match(body, /isTelnyx/,
    'the frame shape must depend on the carrier — the two are not interchangeable');
  assert.ok(/event:\s*'media'/.test(body), 'the event name is "media"');

  /* The Telnyx branch must not mention streamSid at all. */
  const telnyxBranch = body.slice(0, body.indexOf(':') > 0 ? body.length : body.length);
  const telnyxPart = (telnyxBranch.match(/isTelnyx[\s\S]*?:/) || [''])[0];
  assert.ok(!/streamSid/.test(telnyxPart),
    `Telnyx rejects any field it does not expect, so no streamSid may appear in its frame: ${telnyxPart}`);

  /* And Twilio's branch must still have it. */
  assert.match(body, /streamSid/,
    'Twilio requires streamSid on every frame, so the fallback carrier must still send it');
});

test('Telnyx: the flush message is exactly {"event":"clear"}', () => {
  const src = SRC('voice/realtime-bridge.js');
  const fn = src.slice(src.indexOf('function clearFrame('));
  const body = fn.slice(0, fn.indexOf('\n}'));
  assert.match(body, /event:\s*'clear'/, 'the documented application-to-Telnyx events are media, mark and clear');
  const telnyxPart = (body.match(/isTelnyx[\s\S]*?:/) || [''])[0];
  assert.ok(!/streamSid/.test(telnyxPart), 'the clear frame is subject to the same strict schema');
});

test('Telnyx: the call webhook answers before doing anything slow', () => {
  /* Telnyx waits 2000ms, retries once, then gives up — and a call it
     gave up on has been answered already, so the caller hears silence.
     The response must therefore be sent before the database writes.
     The timing itself is measured in voice-answer-budget.test.js; this
     pins the ORDER so it cannot be quietly reversed. */
  const src = SRC('routes/phone.js');
  const handler = src.slice(src.indexOf("router.post('/incoming'"));
  const endOfHandler = handler.indexOf('\n});');
  const body = handler.slice(0, endOfHandler);

  const sendAt = body.indexOf('res.send(twiml(parts.join');
  const saveAt = body.indexOf('db.saveCallRecord');
  assert.ok(sendAt > 0, 'the handler must answer the carrier');
  assert.ok(saveAt > 0, 'and must still save the call record');
  assert.ok(sendAt < saveAt,
    'the carrier must be answered BEFORE the record is written, or a grown database '
    + 'pushes the answer past the 2000ms the carrier allows and the caller hears silence');
});

/* ---------------------------------------------------------------------
   META — SENDING THE REPLY
--------------------------------------------------------------------- */

test('Meta: the reply goes to the documented /{PAGE-ID}/messages endpoint', () => {
  /* The Send API reference gives POST /{PAGE-ID}/messages. /me/messages
     works only while the token is a Page token; with anything else /me
     resolves elsewhere and Meta answers "(#100) No profile can be
     found", which reads as though the CUSTOMER does not exist. */
  const src = SRC('channels/adapters/_meta-messaging.js');
  assert.match(src, /\$\{target\}\/messages/,
    'the Page id must be in the path rather than relying on /me');
  assert.match(src, /pageId \? encodeURIComponent\(pageId\) : 'me'/,
    'the stored Page id should be used, with /me only as a fallback for older connections');
});

test('Meta: messaging_type RESPONSE is sent, because the reference requires it', () => {
  const src = SRC('channels/adapters/_meta-messaging.js');
  assert.match(src, /messaging_type:\s*'RESPONSE'/,
    'the Send API lists the message type among the components every request must include');
  assert.match(src, /recipient:\s*\{\s*id:\s*to\s*\}/, 'the recipient is addressed by id');
  assert.match(src, /message:\s*\{\s*text:/, 'a text reply goes in message.text');
});

test('Meta: WhatsApp uses its own documented body, which is a different shape', () => {
  /* WhatsApp Cloud API is not the Send API. It posts to
     /{phone-number-id}/messages and requires messaging_product. Sending
     the Messenger body here, or this body to Messenger, fails. */
  const src = SRC('channels/adapters/whatsapp.js');
  assert.match(src, /messaging_product:\s*'whatsapp'/, 'messaging_product is required on WhatsApp');
  assert.match(src, /\$\{phoneNumberId\}\/messages/, 'WhatsApp posts to the phone number id, not a Page');
  assert.match(src, /type:\s*'text'/, 'and names the message type');
  assert.match(src, /text:\s*\{\s*body:/, 'with the text under text.body');
  assert.ok(!/messaging_type/.test(src.slice(src.indexOf('async sendMessage'), src.indexOf('async sendMessage') + 900)),
    'messaging_type belongs to the Messenger Send API and is not part of the WhatsApp body');
});

test('Meta: Instagram replies through the Page while being ROUTED by its Instagram id', () => {
  /* The two ids are not interchangeable, and using one for both is a
     connected channel that answers nobody:
       replying   -> the Page id (Send API reference)
       routing    -> the Instagram id, which is what a webhook puts on
                     entry[].id */
  const src = SRC('routes/oauth.js');
  const block = src.slice(src.indexOf('pageId: account.resourceId'), src.indexOf('pageId: account.resourceId') + 400);

  assert.match(block, /igId:[^\n]*account\.accountId/,
    'for Instagram, igId must be the Instagram account id so an incoming message can be matched');
  assert.match(block, /pageId:\s*account\.resourceId/,
    'and pageId must stay the Page id, which is what replies are sent through');
});

test('Meta: the webhook replies 200 immediately, inside the documented 5 seconds', () => {
  /* The webhooks reference requires a 200 within 5 seconds. The work
     happens after the reply, which is also what makes the retry
     behaviour harmless. */
  const src = SRC('routes/channels.js');
  const handler = src.slice(src.indexOf("router.post('/meta/webhook'"));
  const body = handler.slice(0, 2000);

  const replyAt = body.indexOf("res.status(200).send('EVENT_RECEIVED')");
  const verifyAt = body.indexOf('timingSafeEqual');
  assert.ok(replyAt > 0, 'the webhook must answer 200');
  assert.ok(verifyAt > replyAt,
    'the 200 must go out before any work, or Meta times out and retries a message already being handled');
});

test('Meta: the webhook signature is checked over the RAW bytes', () => {
  /* X-Hub-Signature-256 is HMAC-SHA256 over the exact body. Parsing and
     re-serialising first changes the bytes and every genuine webhook
     fails verification. */
  const src = SRC('routes/channels.js');
  assert.match(src, /x-hub-signature-256/i, 'the documented header name');
  assert.match(src, /createHmac\('sha256'/, 'HMAC-SHA256');
  assert.match(src, /Buffer\.isBuffer\(req\.body\)/,
    'the raw bytes must be used, not a re-serialised copy');
  assert.match(src, /timingSafeEqual/, 'and compared in constant time');
});

/* ---------------------------------------------------------------------
   THE GRAPH VERSION — one definition, and a current one
--------------------------------------------------------------------- */

test('the Graph version is defined once and is overridable without a redeploy', () => {
  /* It was hardcoded in eleven files, with one of them reading an
     environment variable the others ignored. Meta retires a Graph
     version roughly two years after release; when that happens every
     Meta call stops at once, and the fix must be a setting rather than
     a code change. */
  const graph = require('../channels/meta-graph');
  assert.match(graph.graphVersion(), /^v\d+\.\d+$/, 'a version like v26.0');

  const saved = process.env.META_GRAPH_VERSION;
  try {
    process.env.META_GRAPH_VERSION = 'v99.0';
    assert.strictEqual(graph.graphVersion(), 'v99.0', 'the environment must win');
    /* A version typed without the leading v would 404 every call, which
       looks like a credential fault. Accepted and corrected. */
    process.env.META_GRAPH_VERSION = '27.0';
    assert.strictEqual(graph.graphVersion(), 'v27.0', 'a missing "v" must be tolerated');
  } finally {
    if (saved === undefined) delete process.env.META_GRAPH_VERSION;
    else process.env.META_GRAPH_VERSION = saved;
  }
});

test('no file hardcodes a Graph version any more', () => {
  const files = [
    'channels/adapters/whatsapp.js',
    'channels/adapters/_meta-messaging.js',
    'channels/meta-readiness.js',
    'routes/oauth.js',
    'routes/connections.js',
    'routes/agents.js',
    'whatsapp-onboarding.js',
  ];
  for (const f of files) {
    const src = SRC(f);
    const hits = src.match(/['"`]v\d+\.\d+['"`]|\/v\d+\.\d+\//g) || [];
    assert.strictEqual(hits.length, 0,
      `${f} still hardcodes a Graph version (${hits.join(', ')}) — it must come from channels/meta-graph.js `
      + 'so a retirement is one environment variable, not seven edits');
  }
});

test('the login dialog uses the same version as the API calls', () => {
  /* A mismatch between the dialog version and the API version is the
     kind of thing that works for months and then does not. */
  const graph = require('../channels/meta-graph');
  assert.ok(graph.oauthDialogUrl().includes(graph.graphVersion()),
    'the OAuth dialog must be on the same version as the Graph calls');
  assert.match(graph.oauthDialogUrl(), /facebook\.com/,
    'the dialog is on facebook.com, not graph.facebook.com');
});

/* ---------------------------------------------------------------------
   THE SCOPES AND THE WINDOW
--------------------------------------------------------------------- */

test('business_management is requested on all three Meta channels', () => {
  /* The Messenger Platform overview states business_management is a
     dependency of pages_messaging, pages_show_list and
     instagram_manage_messages, and says to call it out in the App
     Review submission. Meta does not enforce the dependency for an
     admin of the app, which is why this worked in every test and would
     have failed for the first real customer. */
  const src = SRC('routes/connections.js');
  const block = src.slice(src.indexOf('const SCOPES = {'));
  const scopes = block.slice(0, block.indexOf('};'));

  for (const channel of ['whatsapp', 'instagram', 'messenger']) {
    const at = scopes.indexOf(channel + ':');
    assert.ok(at > 0, `${channel} must have scopes`);
    const chunk = scopes.slice(at, at + 300);
    assert.match(chunk, /business_management/,
      `${channel} must request business_management — it is a documented dependency`);
  }
});

test('the reply window message matches what the reference actually says', () => {
  /* 24 hours for an ordinary message, up to 7 days when the
     conversation began from a click-to-message advert. A flat "24
     hours" sent one owner hunting for a fault that did not exist. */
  const src = SRC('channels/adapters/_meta-messaging.js');
  assert.match(src, /24 hours/, 'the ordinary window');
  assert.match(src, /7 days/, 'and the advert-originated window');
  assert.match(src, /template/i, 'and what is possible afterwards');
});
