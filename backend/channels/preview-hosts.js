/* =====================================================================
   channels/preview-hosts.js — the address a site builder is actually
   serving from while you build
   ---------------------------------------------------------------------
   THE OWNER'S REPORT, quoting our own log back at us:

     "The chat bubble loaded on
      zp1v56uxy8rdx5ypatb0ockcb9tr6a-oci3--5173--0df13572.local-
      credentialless.webcontainer-api.io, but that website is not on
      this connection's list (ai-agent-chat-websit-l773.bolt.host)."

   The refusal is correct. The list is what stops a stranger embedding
   somebody else's agent and spending their credit, and that host is
   genuinely not on it.

   IT IS ALSO IMPOSSIBLE FOR THE OWNER TO GET AHEAD OF. A modern site
   builder runs your site in a sandbox whose hostname is generated per
   session — the string above is a session id, a port and a hash. It is
   different tomorrow. Telling the owner "add it to this connection"
   asks them to chase a name that has already changed by the time they
   have read the message.

   So the hostname is useless on its own, and the FAMILY is the thing
   worth knowing: everything under webcontainer-api.io is a sandbox
   belonging to whoever opened it. This file names those families, so
   the dashboard can offer the owner the only choice that actually
   helps — allow the previews from the builder I am using, while I am
   building — and say plainly what that means.

   WHY THIS IS NOT A BACK DOOR. Nothing here allows anything by itself.
   It turns an impossible instruction into a one-click decision that
   the OWNER makes, sees in their allowed list, and can remove. The
   alternative on offer was "paste a new hostname every time you reload
   your builder", which nobody does — they give up and the channel
   stays broken, which is where this started.
===================================================================== */

/* The sandbox and preview domains of the builders people actually use.
   Listed as suffixes. A match means "this is somebody's development
   preview", never "this is safe to answer" — that is the owner's
   decision, made in the dashboard.

   Each entry is the narrowest suffix that still covers the generated
   names, so allowing one does not quietly allow a provider's
   production hosting as well. */
const PREVIEW_FAMILIES = [
  /* StackBlitz WebContainers — what Bolt runs your site in. */
  { suffix: 'webcontainer-api.io', builder: 'Bolt / StackBlitz' },
  { suffix: 'stackblitz.io', builder: 'StackBlitz' },
  /* Bolt's own published previews. */
  { suffix: 'bolt.host', builder: 'Bolt' },
  { suffix: 'lovableproject.com', builder: 'Lovable' },
  { suffix: 'lovable.app', builder: 'Lovable' },
  { suffix: 'vusercontent.net', builder: 'v0' },
  { suffix: 'csb.app', builder: 'CodeSandbox' },
  { suffix: 'codesandbox.io', builder: 'CodeSandbox' },
  { suffix: 'replit.dev', builder: 'Replit' },
  { suffix: 'repl.co', builder: 'Replit' },
  { suffix: 'github.dev', builder: 'GitHub Codespaces' },
  { suffix: 'app.github.dev', builder: 'GitHub Codespaces' },
  { suffix: 'gitpod.io', builder: 'Gitpod' },
  { suffix: 'ngrok-free.app', builder: 'ngrok' },
  { suffix: 'ngrok.io', builder: 'ngrok' },
  { suffix: 'trycloudflare.com', builder: 'Cloudflare Tunnel' },
  /* Deploy previews. The production domain of a site on these is the
     same suffix, so allowing the family is a bigger decision — which
     is exactly why it is shown to the owner rather than assumed. */
  { suffix: 'netlify.app', builder: 'Netlify' },
  { suffix: 'vercel.app', builder: 'Vercel' },
  { suffix: 'pages.dev', builder: 'Cloudflare Pages' },
  { suffix: 'web.app', builder: 'Firebase' },
  { suffix: 'firebaseapp.com', builder: 'Firebase' },
  { suffix: 'surge.sh', builder: 'Surge' },
  { suffix: 'onrender.com', builder: 'Render' },
];

function normalise(host) {
  return String(host || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '')
    .replace(/^www\./, '');
}

/**
 * Which builder's preview family this hostname belongs to, if any.
 * @returns {{suffix:string, builder:string}|null}
 */
function previewFamilyOf(host) {
  const h = normalise(host);
  if (!h) return null;
  /* The longest matching suffix wins, so app.github.dev is reported as
     itself rather than as github.dev. */
  let best = null;
  for (const f of PREVIEW_FAMILIES) {
    if (h === f.suffix || h.endsWith('.' + f.suffix)) {
      if (!best || f.suffix.length > best.suffix.length) best = f;
    }
  }
  return best;
}

/** Is this a generated sandbox name rather than one a person chose?
 *  Used only to word the suggestion: a long random label means the
 *  owner cannot reasonably add it by hand, today or ever. */
function looksGenerated(host) {
  const h = normalise(host);
  const label = h.split('.')[0] || '';
  if (label.length >= 24) return true;
  /* A run of letters and digits with no word in it. */
  return /[a-z0-9]{12,}/.test(label) && /\d/.test(label);
}

/**
 * What to tell the owner about an address that was turned away.
 * Returns the sentence only; the decision stays with them.
 */
function adviceFor(host) {
  const family = previewFamilyOf(host);
  if (!family) return null;

  const generated = looksGenerated(host);
  return {
    family: family.suffix,
    builder: family.builder,
    generated,
    allowFamilyLabel: `Allow all ${family.builder} previews (${family.suffix})`,
    explain: generated
      ? `${family.builder} gives your site a new address every session, so adding this one `
        + 'will not help tomorrow. Allowing the whole preview family lets your chat work '
        + 'while you build. Your live website is unaffected either way, and you can remove '
        + 'this at any time.'
      : `This is ${family.builder}. You can allow this one address, or all of your `
        + `${family.builder} addresses at once.`,
  };
}

module.exports = { previewFamilyOf, adviceFor, looksGenerated, PREVIEW_FAMILIES };
