/* =====================================================================
   registry.js — adapters register themselves; core never lists them
   ---------------------------------------------------------------------
   Adding a channel means dropping one file into channels/adapters/ and
   nothing else. No switch statement to extend, no import list to edit,
   no route to add. That is the whole claim of this architecture, and
   test/adapter-architecture.test.js proves it by writing a brand-new
   adapter at runtime and driving a full message through it without any
   core file being touched.

   Discovery is by directory scan rather than a hand-written list,
   because a hand-written list is exactly the thing that has to be
   modified when a channel is added.
===================================================================== */

const fs = require('fs');
const path = require('path');
const { ChannelAdapter, createUniversalEvent } = require('./channel-adapter');

const adapters = new Map();

function register(AdapterClass) {
  if (!(AdapterClass.prototype instanceof ChannelAdapter)) {
    throw new Error(`${AdapterClass.name} must extend ChannelAdapter.`);
  }
  const id = AdapterClass.id;
  if (!id) throw new Error(`${AdapterClass.name} has no static id.`);
  if (adapters.has(id)) {
    throw new Error(`Two adapters both claim the id "${id}". Ids must be unique.`);
  }
  adapters.set(id, AdapterClass);
  return AdapterClass;
}

/* Loads every adapter in the folder. A broken adapter is skipped with a
   loud warning rather than taking the whole server down — one bad
   channel must not stop the other seven working. */
function loadAll(dir = path.join(__dirname, 'adapters')) {
  if (!fs.existsSync(dir)) return [];
  const loaded = [];
  for (const file of fs.readdirSync(dir).sort()) {
    if (!file.endsWith('.js')) continue;
    // A leading underscore marks a shared base class, not a channel.
    // Without this the scan tries to register it and logs a confusing
    // error about a missing id on every startup.
    if (file.startsWith('_')) continue;
    try {
      const mod = require(path.join(dir, file));
      const Adapter = mod.default || mod;
      if (Adapter && Adapter.prototype instanceof ChannelAdapter) {
        if (!adapters.has(Adapter.id)) register(Adapter);
        loaded.push(Adapter.id);
      }
    } catch (err) {
      console.error(`[channels] Skipping ${file}: ${err.message}`);
    }
  }
  return loaded;
}

function get(id) { return adapters.get(id) || null; }
function has(id) { return adapters.has(id); }
function ids() { return [...adapters.keys()]; }

/* What the dashboard renders. Built from the adapters themselves, so a
   new channel appears in the interface the moment its file exists. */
function catalogue() {
  return [...adapters.values()].map(A => ({
    id: A.id,
    label: A.label,
    description: A.description || '',
    icon: A.icon || '',
    setup: A.setup,
    capabilities: A.capabilities || { text: true, voice: false, actions: false },
  }));
}

function create(id, ctx) {
  const A = get(id);
  if (!A) throw new Error(`No adapter is registered for "${id}".`);
  return new A(ctx);
}

/* Only for tests: lets a fixture adapter be removed again. */
function _unregister(id) { adapters.delete(id); }

module.exports = { register, loadAll, get, has, ids, catalogue, create, _unregister, ChannelAdapter, createUniversalEvent };
