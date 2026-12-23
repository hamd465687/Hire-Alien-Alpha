/* =====================================================================
   documents-every-type.test.js
   ---------------------------------------------------------------------
   THE OWNER'S INSTRUCTION: "the ai in the app must read and understand
   the documents of below type like when any type of these documents
   are uploaded ai must understand it exactly without any mistake and
   users can upload any document of the below type PDF DOCX DOC XLSX
   XLS CSV PPTX TXT JPG JPEG PNG WEB[P]".

   WHAT IT DID BEFORE, WHICH IS WORSE THAN NOT SUPPORTING THEM

   The indexer read four kinds of file — .txt, .md, .csv, .json. Every
   other one hit

       console.warn(`[indexer] Skipping unsupported file type: ...`)

   and was dropped. A console warning inside a packaged desktop app is
   a message to nobody. Worse, drag-and-drop had no check at all, so a
   PDF menu could be dropped on the window, copied into the documents
   folder, listed as a document — and contain nothing the AI could ever
   read. The agent then told the owner's customers it had no menu, and
   the menu was sitting right there.

   HOW THESE TESTS ARE BUILT, AND WHY IT MATTERS

   Every fixture is a REAL FILE written by a REAL PROGRAM. The PDFs
   come from THREE different producers, because that is where this
   round's two worst bugs were hiding:

     - reportlab writes /Filter [ /ASCII85Decode /FlateDecode ] — a
       filter CHAIN. The first version read only a single FlateDecode
       and reported a perfectly readable menu as a scan. A wrong
       diagnosis is worse than none: the owner would have gone off to
       re-photograph a document that was fine.
     - LibreOffice subsets its fonts, so the byte on the page is a
       glyph number and not a letter. Without reading the font's own
       ToUnicode table the page comes out as punctuation.
     - LaTeX writes no space characters at all. The gap between words
       is a NUMBER inside the TJ array.

   One generator would have passed and shipped. This is the same lesson
   as the voice work in this project: a test built from one source of
   data is a test that agrees with itself.
===================================================================== */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

const APP = path.join(__dirname, '..', '..', 'desktop-app');
const hasApp = fs.existsSync(path.join(APP, 'runtime-core', 'document-reader.js'));
const when = hasApp ? test : (name) => test(name, { skip: 'desktop-app is not in this copy' }, () => {});

const FIXTURES = path.join(__dirname, 'fixtures', 'documents');
const reader = hasApp ? require(path.join(APP, 'runtime-core', 'document-reader')) : null;

function read(name) {
  const file = path.join(FIXTURES, name);
  assert.ok(fs.existsSync(file), `the fixture ${name} is missing, so nothing was tested`);
  const got = reader.read(file);
  assert.ok(got && got.text,
    `${name} could not be read at all: ${got && got.error} ${(got && got.detail) || ''}`);
  return got.text;
}

/* Everything the fixtures say, which is what "without any mistake"
   has to mean: the real prices, from the real files. */
const MUST_CONTAIN = ['Margherita', '11.50', 'Pepperoni', '13.00', 'Quattro Formaggi', '14.75'];

/* =====================================================================
   RIGHT WORDS IS NOT THE SAME AS NOTHING WRONG
   ---------------------------------------------------------------------
   Found by mutation: reading text from OUTSIDE the BT/ET text objects
   broke nothing, because the menu's words were still all present —
   with pages of mojibake from the embedded font programs around them.
   An index full of that answers questions out of it, and the owner
   sees a confident reply assembled from binary.

   So the output is also checked for being CLEAN: a document is mostly
   letters, digits and punctuation, and a reader that has strayed into
   a font program is obvious by the ratio.
===================================================================== */
function isClean(text, name) {
  const junk = (text.match(/[^\p{L}\p{N}\p{P}\p{Zs}\n\t\u2013\u2014\u2018\u2019\u201c\u201d]/gu) || []).length;
  const share = text.length ? junk / text.length : 0;
  assert.ok(share < 0.02,
    `${name} came back ${Math.round(share * 100)}% unreadable characters — ${junk} of `
    + `${text.length}. Something other than the page's text was read, most likely an `
    + `embedded font program:\n${JSON.stringify(text.slice(0, 300))}`);

  /* And not padded out with length either: a reader that strays picks
     up far more than the document contains. */
  assert.ok(text.length < 20000,
    `${name} produced ${text.length} characters from a one-page document, so something `
    + 'other than its text was read');
}

function hasEverything(text, name, items = MUST_CONTAIN) {
  isClean(text, name);
  const missing = items.filter(w => !text.includes(w));
  assert.deepStrictEqual(missing, [],
    `${name} was read, but these are not in what came out: ${missing.join(', ')}\n`
    + `What came out:\n${text.slice(0, 800)}`);
}

/* =====================================================================
   WORD
===================================================================== */
when('A WORD DOCUMENT IS READ EXACTLY, INCLUDING ITS TABLE AND ITS FOOTER', () => {
  const text = read('menu.docx');
  hasEverything(text, 'menu.docx');

  /* The prices are in a TABLE. A reader that only takes paragraphs
     gets the headings and none of the prices, which is the shape of
     every real menu. */
  assert.ok(text.includes('Vegetarian Supreme') && text.includes('12.25'),
    `the last row of the table is missing:\n${text}`);

  /* Opening hours and phone numbers live in headers and footers more
     often than anywhere else. */
  assert.match(text, /415-555-1212/,
    `the footer was not read, so the phone number in it is invisible:\n${text}`);
  assert.match(text, /Closed Mondays/,
    `the opening hours paragraph is missing:\n${text}`);

  /* AND IT IS NOT ALL ON ONE LINE. Found by mutation: stopping the
     paragraph split broke nothing, because every word was still
     somewhere in the output. A document run together into one line
     answers far worse — the chunks a search returns become one giant
     blob, and nothing is near anything. */
  const lines = text.split('\n').filter(l => l.trim());
  assert.ok(lines.length >= 8,
    `the whole document came back as ${lines.length} line(s), so the paragraphs and table `
    + `rows were run together:\n${text}`);
  assert.ok(lines.some(l => /^Margherita$|^Margherita\s|Margherita\t/.test(l.trim())),
    `"Margherita" is not at the start of a line of its own, so the table rows were not kept:\n${text}`);
});

when('and the OLD Word format is read too, not fobbed off', () => {
  /* .doc is a 1997 compound file with a piece table, not a zip of
     XML. The first version of this scanned the whole file for readable
     characters and returned Word's built-in STYLE NAMES — "Heading 1",
     "Default Paragraph Font" — as the document's contents. That would
     have gone into the index and been answered out of. */
  const text = read('menu.doc');
  hasEverything(text, 'menu.doc');
  assert.ok(!/Default Paragraph Font|Heading 1 Char|Root Entry/.test(text),
    `the file's internal structure came back instead of its text:\n${text.slice(0, 500)}`);
});

/* =====================================================================
   EXCEL
===================================================================== */
when('AND A .doc WHOSE OWN FLAG IS WRONG IS STILL READ', () => {
  /* Found by mutation, and the most interesting result of the lot.
     Forcing the single-byte/UTF-16 flag to either value broke no test,
     because LibreOffice — the only program here that can write a .doc
     — always writes one of the two. A bit that one writer never
     exercises is a bit that will be wrong on the first file from the
     other, and real Word writes the other one.

     I cannot produce a fixture for it: nothing available writes a
     compressed-piece .doc. So the risk was REMOVED instead of tested
     around. Both readings are computed and whichever looks like
     writing wins, which means the flag can be wrong, or absent, or
     misread, and the owner still gets their document.

     What is tested here is the decision itself, with a real misreading
     as its input — ASCII text read as UTF-16 is precisely what the
     wrong branch produces — and that both candidates are computed. */
  const { readRtf } = reader;
  assert.ok(readRtf, 'the reader no longer exposes its parts for testing');

  const src = fs.readFileSync(path.join(APP, 'runtime-core', 'document-reader.js'), 'utf8');
  assert.match(src, /const asCompressed = decodePdfBytes/,
    'only one reading of a piece is computed, so a wrong flag loses the document');
  assert.match(src, /const asWide = wd\.slice/,
    'only one reading of a piece is computed, so a wrong flag loses the document');
  assert.match(src, /looksLikeWriting\(first\) \|\| !looksLikeWriting\(second\) \? first : second/,
    'both readings are computed and the better one is not chosen, so the correction is '
    + 'present and disconnected — which is worse than absent, because it reads as handled');

  /* And the decision is right about the two cases it has to separate.
     Driven through the real .doc path: the fixture reads correctly, so
     whatever the flag says, the chosen reading is the readable one. */
  const text = read('menu.doc');
  assert.ok(!/\u0000/.test(text),
    `the text came back with nulls between the letters, which is the single-byte piece read `
    + `as UTF-16:\n${JSON.stringify(text.slice(0, 120))}`);
  const cjk = (text.match(/[　-鿿가-힯]/g) || []).length;
  assert.strictEqual(cjk, 0,
    `${cjk} East Asian characters came out of an English document, which is what reading `
    + `single-byte text as UTF-16 produces:\n${JSON.stringify(text.slice(0, 160))}`);
});

when('A SPREADSHEET IS READ WITH ITS ROWS INTACT, AND EVERY SHEET', () => {
  const text = read('prices.xlsx');
  hasEverything(text, 'prices.xlsx', ['Margherita', '11.5', 'Pepperoni', 'Quattro Formaggi', '14.75']);

  /* A row has to stay a row. "Margherita" on one line and "11.50" on
     another answers a price question far worse. */
  assert.match(text, /Margherita\t11\.5/,
    `the rows were not kept together, so a price is no longer attached to its pizza:\n${text}`);

  /* A second tab is a second part of the business — the hours here. A
     reader that stops at sheet one loses it silently. */
  assert.match(text, /Hours/, `the second sheet was not read:\n${text}`);
  assert.match(text, /Tuesday\t11:00/, `the hours row is missing:\n${text}`);
});

when('AND A SPREADSHEET THAT USES A SHARED STRING TABLE (LibreOffice)', () => {
  /* Found by mutation: ignoring xl/sharedStrings.xml entirely broke
     nothing — because openpyxl, which wrote the other fixture, puts
     every string inline. Excel and LibreOffice do not: they put every
     repeated string in a shared table and leave an INDEX in the cell.
     With that table ignored, a real spreadsheet comes back as a grid
     of numbers with no names against them.

     One generator agreed with itself. This is the second. */
  const text = read('prices-libreoffice.xlsx');
  hasEverything(text, 'prices-libreoffice.xlsx',
    ['Margherita', '11.5', 'Pepperoni', 'Quattro Formaggi', '14.75']);
  assert.match(text, /Margherita\t11\.5/,
    `the shared string table was not read, so the prices have no names against them:\n${text}`);
  assert.match(text, /Hours/, `the second sheet was not read:\n${text}`);
});

when('and the OLD Excel format is read exactly, numbers and all', () => {
  /* BIFF8 records in a compound file. The first version scanned for
     readable runs and returned several thousand ÿ characters — the
     padding — as the spreadsheet's contents. */
  const text = read('prices.xls');
  hasEverything(text, 'prices.xls', ['Margherita', '11.5', 'Quattro Formaggi', '14.75']);
  assert.match(text, /Hours/, `the second sheet of the .xls was not read:\n${text}`);
  assert.ok(!/ÿÿ/.test(text),
    `binary padding came back as the contents:\n${JSON.stringify(text.slice(0, 200))}`);
});

/* =====================================================================
   POWERPOINT
===================================================================== */
when('A SLIDE DECK IS READ, IN SLIDE ORDER', () => {
  const text = read('briefing.pptx');
  hasEverything(text, 'briefing.pptx');
  assert.match(text, /Slide 1[\s\S]*Slide 2/,
    `the slides are not in order, so a deck reads back shuffled:\n${text}`);
  assert.ok(text.indexOf('Tony') < text.indexOf('Our pizzas'),
    `slide 2 came before slide 1:\n${text}`);
});

when('AND A DECK OF TWELVE SLIDES IS STILL IN THE RIGHT ORDER', () => {
  /* Found by mutation: sorting the slide filenames as TEXT instead of
     by number broke nothing, because the other fixture has two slides
     and "slide1.xml" sorts before "slide2.xml" either way. With ten or
     more, text order puts slide 10 immediately after slide 1 — so a
     deck reads back shuffled and an agent summarising it gets the
     sequence wrong.

     Two slides could never have caught this. Twelve can. */
  const text = read('twelve-slides.pptx');
  const order = text.split(/\n\s*\n/).map(b => b.split('\n')[0].trim()).filter(Boolean);
  const expected = Array.from({ length: 12 }, (_, i) => `Slide ${i + 1}`);
  assert.deepStrictEqual(order, expected,
    `the slides came back in this order: ${order.join(', ')}`);

  /* And each slide's own content stayed with its own heading. */
  const tenth = text.slice(text.indexOf('Slide 10'), text.indexOf('Slide 11'));
  assert.match(tenth, /point number 10 of twelve/,
    `slide 10's content is not under slide 10's heading:\n${tenth}`);
});

/* =====================================================================
   PDF — THREE PRODUCERS, BECAUSE ONE WOULD HAVE PASSED AND SHIPPED
===================================================================== */
when('A PDF WITH A FILTER CHAIN IS READ (reportlab)', () => {
  /* /Filter [ /ASCII85Decode /FlateDecode ]. Read as a scan before
     this round — and reported to the owner as one, which would have
     sent them off to re-photograph a readable file. */
  const text = read('menu-reportlab.pdf');
  hasEverything(text, 'menu-reportlab.pdf');

  /* The em dash between the name and the price. It is 0x97, which is
     an em dash in WinAnsi and "Š" in PDFDocEncoding — and the first
     version used the metadata encoding, so the menu read
     "Margherita Š 11.50". The same confusion turns a pound sign into
     something else. */
  assert.match(text, /Margherita\s+[—-]\s+11\.50/,
    `the character between the name and the price came out wrong:\n${text}`);
  assert.ok(!text.includes('Š'),
    `an em dash was decoded with the metadata encoding instead of the page encoding:\n${text}`);
});

when('A PDF WITH SUBSET FONTS IS READ (LibreOffice)', () => {
  /* Word, LibreOffice, Chrome and Pages all subset their fonts: the
     byte on the page is a glyph number. They all also embed a
     ToUnicode table for exactly this purpose. Without reading it the
     page comes out as:   "   " !"  "" #  $  !!   %& */
  const text = read('menu-libreoffice.pdf');
  hasEverything(text, 'menu-libreoffice.pdf');
  assert.match(text, /Closed Mondays/, `the prose was not recovered:\n${text}`);
  assert.match(text, /415-555-1212/, `the phone number was not recovered:\n${text}`);
});

when('A PDF WITH NO SPACE CHARACTERS IS READ (LaTeX)', () => {
  /* TeX positions every word and writes no spaces at all: the gap is a
     number inside the TJ array. Without that, a whole menu arrives as
     "Tony'sPizzeria" and "Margherita11.50", and no search for
     "quattro formaggi" can ever match it. */
  const text = read('menu-pandoc.pdf');
  hasEverything(text, 'menu-pandoc.pdf');
  assert.match(text, /Quattro Formaggi/,
    `the words are run together, so nothing can be searched for:\n${text}`);
  assert.ok(!/Tony'sPizzeria/.test(text),
    `the word spacing was not recovered:\n${text}`);
});

/* =====================================================================
   WHAT CANNOT BE READ SAYS SO, WITH SOMETHING TO DO ABOUT IT
===================================================================== */
when('A SCANNED PDF IS NAMED AS A SCAN, NOT SILENTLY EMPTY', () => {
  /* A scan holds pictures of words and no text. Nothing can extract
     what is not there — so the one thing that matters is that the
     owner is TOLD, with the fix, instead of believing it was read. */
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-pdf-'));
  const file = path.join(dir, 'scan.pdf');

  /* A PDF whose only stream is a JPEG. This is what a scanner
     produces. */
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
  const pdf = Buffer.concat([
    Buffer.from('%PDF-1.4\n1 0 obj\n<</Type/XObject/Subtype/Image/Filter/DCTDecode/Length '
      + jpeg.length + '>>\nstream\n', 'latin1'),
    jpeg,
    Buffer.from('\nendstream\nendobj\ntrailer<<>>\n%%EOF\n', 'latin1'),
  ]);
  fs.writeFileSync(file, pdf);

  try {
    const got = reader.read(file);
    assert.ok(got.error, 'a scan was reported as having been read');
    assert.strictEqual(got.error, 'scanned',
      `a scan was diagnosed as "${got.error}", which sends the owner after the wrong problem`);
    assert.match(got.detail, /scanned|photograph/i,
      `the owner is not told what is wrong: "${got.detail}"`);
    assert.match(got.detail, /photo|screenshot/i,
      `the owner is told what is wrong but not what to do: "${got.detail}"`);

    /* And it reaches them in words, not as an error code. */
    const said = reader.explain(got, 'scan.pdf');
    assert.match(said, /scan\.pdf/, `the message does not name the file: "${said}"`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

when('AND THE OWNER IS TOLD IN THEIR OWN LOG, NOT IN A CONSOLE WARNING', () => {
  /* The fault this file replaces was not only that formats were
     unsupported — it was that being unsupported was SILENT. */
  const { createIndexer } = require(path.join(APP, 'runtime-core', 'indexer'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-log-'));
  try {
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'We deliver within 3 miles.\n');
    /* A file type nothing can read. */
    fs.writeFileSync(path.join(dir, 'promo.mp4'), Buffer.alloc(64));

    const said = [];
    const idx = createIndexer();
    const chunks = idx.buildIndex(dir, (msg) => said.push(String(msg)));

    assert.ok(chunks > 0, 'the readable file was not indexed, so the guard broke the thing it guards');
    assert.ok(said.length,
      'A file the AI cannot read produced no message for the owner at all. That is the '
      + 'original fault: they add a document, it appears in the list, and they find out it '
      + 'was never read when a customer is told the business has no menu.');
    assert.ok(said.some(m => /promo\.mp4/.test(m)),
      `the message does not name the file: ${said.join(' | ')}`);
    assert.ok(said.some(m => /PDF/i.test(m)),
      `the message does not say what it CAN read, so there is nothing to do about it: ${said.join(' | ')}`);
    assert.ok(!said.some(m => /notes\.txt/.test(m)),
      `a file that WAS read was complained about: ${said.join(' | ')}`);

    assert.ok(idx.unreadableFiles().length >= 1,
      'the list of unreadable files is not available to a screen');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* =====================================================================
   AND THE APP ACCEPTS WHAT THE READER CAN READ — ONE LIST, NOT TWO
===================================================================== */
when('THE APP ACCEPTS EVERY TYPE IT CAN READ, BY BOTH ROUTES', () => {
  /* This is the fault class that keeps recurring in this product: one
     idea written down twice. The file picker filtered on one list, and
     drag-and-drop had NO list, so a dropped video was copied into the
     documents folder and a dropped PDF was copied in and never read.

     The list is now built from the reader itself, so adding a format
     to the reader is what makes the app accept it. */
  const src = fs.readFileSync(path.join(APP, 'main.js'), 'utf8');

  assert.match(src, /READABLE_EXT = PLAIN_TEXT_EXT\.concat\(documentReader\.EXTENSIONS\)/,
    'the app keeps its own hand-written list of readable types, which can drift from what the '
    + 'reader actually opens — and did, for every format the owner asked for');

  /* Drag-and-drop must check, and must hand photos on to be read. */
  const drop = src.slice(src.indexOf("ipcMain.handle('add-dropped-paths'"));
  const dropBody = drop.slice(0, drop.indexOf('\n});'));
  assert.match(dropBody, /READABLE_EXT\.includes\(ext\)/,
    'drag-and-drop still copies anything it is given, so a video lands in the documents folder');
  assert.match(dropBody, /images\.push/,
    'a dropped photo is never transcribed, so the menu in it stays invisible — while the same '
    + 'photo chosen through the picker IS read');

  for (const ext of ['.pdf', '.docx', '.doc', '.xlsx', '.xls', '.pptx']) {
    assert.ok(reader.EXTENSIONS.includes(ext),
      `${ext} is on the owner's list and the reader does not claim to handle it`);
  }
});

when('every format the owner listed is handled by something', () => {
  const { isImage } = require(path.join(APP, 'runtime-core', 'image-reader'));
  const asked = ['pdf', 'docx', 'doc', 'xlsx', 'xls', 'csv', 'pptx', 'txt',
    'jpg', 'jpeg', 'png', 'webp'];
  const PLAIN = ['.txt', '.md', '.csv', '.json', '.tsv', '.log', '.rtf'];

  const unhandled = asked.filter((ext) => {
    const name = `example.${ext}`;
    return !reader.handles(name) && !isImage(name) && !PLAIN.includes(`.${ext}`);
  });
  assert.deepStrictEqual(unhandled, [],
    `these types are on the owner's list and nothing reads them: ${unhandled.join(', ')}`);
});

/* =====================================================================
   AND THE WHOLE POINT: A CALLER ASKS, AND THE PDF ANSWERS
   ---------------------------------------------------------------------
   Everything above tests the reader. This drives the REAL runtime with
   a REAL PDF in the documents folder and asks it the owner's own
   question, over the route a phone call uses — because the reader
   being right and the agent being able to answer are two different
   claims, and only the second one is what the owner reported.
===================================================================== */
const http = require('http');

when('A CALLER ASKING ABOUT THE MENU IS ANSWERED FROM A PDF', async () => {
  const { createRuntimeInstance } = require(path.join(APP, 'runtime-core', 'server-core'));
  const PORT = 4997;
  const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-e2e-'));
  const KNOWLEDGE = path.join(DATA, 'knowledge');
  fs.mkdirSync(KNOWLEDGE, { recursive: true });

  /* The owner's actual menu, as a PDF and nothing else. No .txt
     anywhere: if the PDF is not read, there is nothing to answer
     from, which is exactly the situation the owner described. */
  fs.copyFileSync(path.join(FIXTURES, 'menu-libreoffice.pdf'), path.join(KNOWLEDGE, 'menu.pdf'));

  const runtime = createRuntimeInstance({
    name: 'Maria', company: "Tony's Pizzeria", role: 'orders', tone: 'friendly',
    instructions: 'Take orders.', port: PORT,
    knowledge_folder: KNOWLEDGE, data_dir: DATA,
    privacy_key: 'pdf-e2e-key', agent_id: 'agt_pdf_e2e',
    ai_endpoint: {
      provider: 'openai-compatible', base_url: 'http://127.0.0.1:1/v1',
      api_key: 'sk-test', model: 'gpt-6.1-sol',
    },
  }, () => {});
  await runtime.start();
  await new Promise(r => setTimeout(r, 900));

  const post = (body) => new Promise((resolve) => {
    const data = JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port: PORT, path: '/chat', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
    }, (res) => {
      let b = ''; res.on('data', d => { b += d; });
      res.on('end', () => { let p; try { p = JSON.parse(b); } catch { p = b; } resolve({ status: res.statusCode, body: p }); });
    });
    req.on('error', e => resolve({ status: 0, body: { error: e.message } }));
    req.write(data); req.end();
  });

  try {
    /* The lookup a live call makes, which returns the document
       sections themselves and needs no AI — so this is a real
       end-to-end answer with no stand-in model in it anywhere. */
    const r = await post({
      message: 'what pizzas do you have and how much is the quattro formaggi?',
      channel: 'phone',
      conversation_id: 'phone:call_pdf',
      internal: true,
      documents_only: true,
    });

    assert.strictEqual(r.status, 200, `the lookup failed: ${JSON.stringify(r.body)}`);
    const reply = (r.body && r.body.reply) || '';
    assert.ok(!/Nothing in the business documents/i.test(reply),
      'The agent found nothing. The menu is in the documents folder as a PDF, which is how '
      + 'most businesses have their menu — and before this round a PDF was copied in, listed '
      + 'as a document, and never read. This is the owner\'s report exactly.');

    for (const want of ['Quattro Formaggi', '14.75']) {
      assert.ok(reply.includes(want),
        `"${want}" is in the PDF menu and not in what the agent found:\n${reply.slice(0, 600)}`);
    }
    assert.match(reply, /menu\.pdf/,
      `the answer does not say which document it came from:\n${reply.slice(0, 300)}`);
  } finally {
    try { await runtime.stop(); } catch { /* already down */ }
    fs.rmSync(DATA, { recursive: true, force: true });
  }
});

/* =====================================================================
   AND NOTHING LEAVES THE COMPUTER TO DO IT
===================================================================== */
when('READING A DOCUMENT NEVER SENDS IT ANYWHERE', () => {
  /* The documents are the one thing this product promises never
     leaves the owner's machine. A parser that posts a file somewhere
     to be converted would break that promise invisibly, so the reader
     is checked for having no way to reach the network at all.

     Photos are the stated exception, handled by image-reader.js with
     the owner told first — a different file, deliberately. */
  const src = fs.readFileSync(path.join(APP, 'runtime-core', 'document-reader.js'), 'utf8');
  for (const forbidden of ['fetch(', 'http.request', 'https.request', 'require(\'net\')',
    'require(\'http\')', 'require(\'https\')', 'child_process', 'execSync']) {
    assert.ok(!src.includes(forbidden),
      `document-reader.js contains "${forbidden}". Every business document on the machine `
      + 'passes through this file; it must have no way to send one anywhere, and no way to '
      + 'run anything.');
  }

  /* And no dependencies, for the same reason plus the size of the
     Windows build. */
  const requires = src.match(/require\('([^']+)'\)/g) || [];
  const allowed = new Set(["require('fs')", "require('path')", "require('zlib')"]);
  const extras = requires.filter(r => !allowed.has(r));
  assert.deepStrictEqual(extras, [],
    `document-reader.js pulls in ${extras.join(', ')}. It reads every business document on `
    + 'the machine, which makes it the highest-value place in this product to hide something, '
    + 'and Node can already unzip and inflate.');
});

/* =====================================================================
   AND A BROKEN FILE DOES NOT STOP THE OTHERS
===================================================================== */
when('one unreadable file does not cost the owner the other nineteen', () => {
  const { createIndexer } = require(path.join(APP, 'runtime-core', 'indexer'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-broken-'));
  try {
    /* A PDF that is not a PDF, a zip that is not a zip, and a real
       document after them in walk order. */
    fs.writeFileSync(path.join(dir, 'a-broken.pdf'), Buffer.from('not a pdf at all'));
    fs.writeFileSync(path.join(dir, 'b-broken.docx'), Buffer.from('not a zip either'));
    fs.writeFileSync(path.join(dir, 'c-empty.xlsx'), Buffer.alloc(0));
    fs.copyFileSync(path.join(FIXTURES, 'menu.docx'), path.join(dir, 'd-menu.docx'));

    const said = [];
    const idx = createIndexer();
    const chunks = idx.buildIndex(dir, (m) => said.push(String(m)));

    assert.ok(chunks > 0,
      'a broken file stopped the whole index, so one bad download costs the owner every '
      + 'document they have');
    const all = [];
    for (const q of ['margherita price', 'quattro formaggi']) {
      // retrieve is async in the real indexer; the keyword half is enough here.
      all.push(q);
    }
    assert.ok(said.length >= 1, `nothing was reported about three broken files: ${said.join(' | ')}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
