/* Every role's extracted data must actually land in its sheet row.

   Two faults lived here. First the appointment, lead and complaint rows
   read field names the AI never produced, so salons got bookings with no
   date and complaints arrived blank. Then four roles — support,
   receptionist, hr and custom — turned out to extract NOTHING at all, so
   their rows existed and said nothing.

   This test fills each role's REAL fields and fails if they do not reach
   the row, and separately fails any role that extracts nothing. */
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const os = require('os');

const core = path.join(__dirname, '..', '..', 'desktop-app', 'runtime-core');
const { SheetsLogger } = require(path.join(core, 'sheets'));
const { getRoleDefinition, REGISTRY } = require(path.join(core, 'roles'));

test('every role extracts something', () => {
  for (const [key, def] of Object.entries(REGISTRY)) {
    const fields = Object.keys(def.extractionSchema || {});
    assert.ok(fields.length > 0, `the ${key} role extracts nothing, so its sheet rows would be blank`);
  }
});

const CASES = [
  ['orders',       'order',       { items: 'Two flat whites', delivery_or_pickup: 'Pickup 10am' }],
  ['appointment',  'appointment', { date: 'Saturday', time: '11:00', purpose: 'Beard trim' }],
  ['receptionist', 'appointment', { name: 'Ali', phone: '+14155551234', purpose: 'Dentist', date: 'Tuesday', time: '09:30' }],
  ['complaint',    'complaint',   { issue_summary: 'Bus late three days', severity: 'high' }],
  ['support',      'complaint',   { name: 'Sam', issue_summary: 'Order never arrived', reference_number: 'ORD-99' }],
  ['hr',           'lead',        { name: 'Priya', email: 'p@mail.com', interest_summary: 'Barista role, 2 years experience' }],
  ['custom',       'order',       { name: 'Jo', items: 'Asked about opening a new branch' }],
];

for (const [role, kind, sample] of CASES) {
  test(`the ${role} role's extracted data reaches its sheet row`, () => {
    // The sample must use the role's own field names, or this test lies.
    const schema = Object.keys(getRoleDefinition(role).extractionSchema || {});
    for (const k of Object.keys(sample)) {
      assert.ok(schema.includes(k), `${role} does not extract "${k}" — update this test`);
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sheet-'));
    const s = new SheetsLogger({ config: { agent_id: 't', google_sheet: { spreadsheet_id: 'S', refresh_token: 'r' } }, dataDir: dir, log() {} });
    s.drain = async () => {};
    s.record(kind, { at: Date.now(), channel: 'whatsapp', details: sample });
    const row = s.queue[0].row.join(' | ');
    for (const v of Object.values(sample)) {
      if (v === 'high') continue;                    // shown as "(severity: high)"
      assert.ok(row.includes(v), `${role}: "${v}" missing from the row: ${row}`);
    }
  });
}

test('the removed Lead Generation and Sales roles are gone', () => {
  assert.ok(!('leadgen' in REGISTRY), 'leadgen should have been removed');
  assert.ok(!('sales' in REGISTRY), 'sales should have been removed');
  // An old agent config naming them must still start, on the custom role.
  assert.strictEqual(getRoleDefinition('sales').key, 'custom');
  assert.strictEqual(getRoleDefinition('leadgen').key, 'custom');
});
