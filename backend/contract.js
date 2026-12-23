/* =====================================================================
   contract.js
   Produces the ownership contract a business gets when they create an
   AI employee, carrying an RSA signature that proves it is genuine.

   WHY RSA HERE
   Elsewhere in this product licence verdicts are signed with Ed25519,
   which is faster and produces far shorter signatures. For a contract
   document RSA is the better fit: it is what document-signing tooling,
   legal software and enterprise verification stacks expect, and a
   third party can verify it with standard tools without needing to
   know anything about this system.

   WHAT THE SIGNATURE ACTUALLY PROVES
   That this exact document — this business, this agent, this date,
   this agent id — was issued by the holder of the private key. Change
   a single character of the contract and the signature stops matching.
   Somebody can copy the file, but they cannot produce a NEW one that
   verifies, because that needs the private key, which never leaves the
   server.

   WHAT IT DOES NOT PROVE
   It is not a legal signature under eIDAS or the US ESIGN Act, and it
   does not replace a lawyer reading the terms. It is proof of origin
   and integrity, which is a real and useful thing, but it is not the
   same as a witnessed legal instrument. Saying otherwise would be
   dishonest.
===================================================================== */

const crypto = require('crypto');
const planInfo = require('./plan');

function getPrivateKey() {
  const raw = process.env.CONTRACT_PRIVATE_KEY;
  if (!raw) return null;
  try {
    const pem = Buffer.from(raw, 'base64').toString('utf-8');
    return crypto.createPrivateKey(pem);
  } catch (err) {
    console.error('[contract] CONTRACT_PRIVATE_KEY is set but could not be parsed:', err.message);
    return null;
  }
}

function isConfigured() {
  return !!getPrivateKey();
}

function generateKeypair() {
  // 3072 bits: the level NIST considers good beyond 2030. 2048 would
  // work today but is a weaker promise to make on a document meant to
  // outlive the subscription.
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 3072 });
  return {
    privateKeyBase64: Buffer.from(privateKey.export({ type: 'pkcs8', format: 'pem' })).toString('base64'),
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}

/* Builds the contract text and signs it.

   The signature covers a canonical JSON of the facts — not the prose —
   so that reformatting the letter later does not invalidate contracts
   already issued, while changing any actual FACT does. */
/* Canonical JSON: every key sorted, at every depth, with nothing
   dropped.

   This replaced `JSON.stringify(facts, Object.keys(facts).sort())`,
   which looked like it sorted keys but does something quite different:
   an array as the second argument is an ALLOWLIST applied at every
   level. Passing only the top-level names silently emptied every
   nested object, so the signature covered the document title and
   version and nothing else — the company name, the agent id and the
   dates were never signed at all. Tampering with any of them went
   undetected. */
function canonicalise(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalise).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalise(value[k])).join(',') + '}';
}

function buildContract({ user, agent, plan }) {
  const issuedAt = new Date();

  const facts = {
    document: 'Hire Alien AI EMPLOYEE OWNERSHIP CONTRACT',
    version: 1,
    contractId: 'FB-' + crypto.randomBytes(6).toString('hex').toUpperCase(),
    issuedAt: issuedAt.toISOString(),
    licensee: {
      company: user.company || user.name,
      contact: user.name,
      accountId: user.id,
    },
    agent: {
      id: agent.id,
      name: agent.name,
      role: agent.role,
      createdAt: agent.createdAt,
    },
    plan: {
      price: plan?.price || `${planInfo.priceLabelProse()} per AI employee`,
      firstAgentFree: 'The first AI employee is free for 30 days from account creation.',
    },
  };

  const canonical = canonicalise(facts);

  const key = getPrivateKey();
  let signature = null;
  let algorithm = 'none';
  if (key) {
    signature = crypto.sign('sha256', Buffer.from(canonical, 'utf-8'), {
      key,
      padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
      saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST,
    }).toString('base64');
    algorithm = 'RSA-PSS-SHA256-3072';
  }

  const fingerprint = crypto.createHash('sha256').update(canonical).digest('hex').toUpperCase();

  return { facts, canonical, signature, algorithm, fingerprint, issuedAt };
}

/* Verifies a contract against a public key — used by the shipped test
   and available to anyone who wants to check a document is genuine. */
function verifyContract(canonical, signature, publicKeyPem) {
  try {
    return crypto.verify(
      'sha256',
      Buffer.from(canonical, 'utf-8'),
      {
        key: crypto.createPublicKey(publicKeyPem),
        padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
        saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST,
      },
      Buffer.from(signature, 'base64')
    );
  } catch {
    return false;
  }
}

/* Renders the contract as a printable page. Deliberately HTML rather
   than a PDF binary: it opens on any device, prints to PDF from the
   browser, and stays readable in fifty years without special software. */
function renderContractHtml(c) {
  const f = c.facts;
  const date = c.issuedAt.toLocaleDateString('en-GB', { year: 'numeric', month: 'long', day: 'numeric' });
  const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8">
<title>Ownership Contract — ${esc(f.agent.name)}</title>
<style>
  @page { margin: 22mm; }
  body { font-family: Georgia, 'Times New Roman', serif; color: #14100A; background: #fff;
         max-width: 780px; margin: 0 auto; padding: 40px 32px; line-height: 1.7; }
  .seal { text-align: center; margin-bottom: 8px; }
  h1 { font-size: 1.5rem; text-align: center; letter-spacing: .04em; margin: 0 0 4px; }
  .sub { text-align: center; color: #6B5836; font-size: .82rem; letter-spacing: .16em;
         text-transform: uppercase; margin-bottom: 34px; }
  h2 { font-size: .82rem; letter-spacing: .13em; text-transform: uppercase; color: #8A6C43;
       margin: 30px 0 10px; border-bottom: 1px solid #E3D6BE; padding-bottom: 6px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 6px; }
  td { padding: 7px 0; vertical-align: top; font-size: .95rem; }
  td:first-child { color: #6B5836; width: 34%; }
  td:last-child { font-weight: 600; }
  ol { padding-left: 20px; } li { margin-bottom: 9px; font-size: .95rem; }
  .token { background: #FBF7EF; border: 1px solid #E3D6BE; border-left: 3px solid #B8792E;
           padding: 14px 16px; font-family: 'Courier New', monospace; font-size: .68rem;
           word-break: break-all; line-height: 1.55; margin-top: 10px; }
  .token b { display: block; font-family: Georgia, serif; font-size: .74rem; letter-spacing: .1em;
             text-transform: uppercase; color: #8A6C43; margin-bottom: 7px; }
  .warn { background: #FFF8E8; border: 1px solid #E8C87A; padding: 13px 16px; font-size: .86rem;
          margin-top: 14px; }
  .stamp-area { display: flex; align-items: center; gap: 30px; margin-top: 46px;
                padding-top: 26px; border-top: 1px solid #E3D6BE; }
  .stamp { flex-shrink: 0; width: 132px; height: 132px; transform: rotate(-8deg); opacity: .88; }
  .stamp-svg { width: 100%; height: 100%; }
  .stamp-note p { margin: 0 0 7px; font-size: .92rem; }
  .stamp-sub { color: #6B5836; font-size: .8rem !important; line-height: 1.6; }
  footer { margin-top: 40px; padding-top: 14px; border-top: 1px solid #E3D6BE;
           font-size: .74rem; color: #8A6C43; text-align: center; }
  @media print { body { padding: 0; } .noprint { display: none; } }
</style></head><body>

<div class="seal">
  <svg width="46" height="46" viewBox="0 0 32 32" fill="none">
    <polygon points="16,2 28,9 28,23 16,30 4,23 4,9" stroke="#B8792E" stroke-width="1.6"/>
    <circle cx="16" cy="16" r="7" stroke="#8A6C43" stroke-width="1.3"/>
    <circle cx="16" cy="16" r="2.6" fill="#E8B15C"/>
  </svg>
</div>
<h1>AI Employee Ownership Contract</h1>
<div class="sub">Hire Alien &middot; Contract ${esc(f.contractId)}</div>

<p>This document records that <strong>${esc(f.licensee.company)}</strong> has created and holds
the right to operate the AI employee described below, under the terms set out here.</p>

<h2>The licensee</h2>
<table>
  <tr><td>Business</td><td>${esc(f.licensee.company)}</td></tr>
  <tr><td>Contact</td><td>${esc(f.licensee.contact)}</td></tr>
  <tr><td>Account reference</td><td>${esc(f.licensee.accountId)}</td></tr>
</table>

<h2>The AI employee</h2>
<table>
  <tr><td>Name</td><td>${esc(f.agent.name)}</td></tr>
  <tr><td>Role</td><td>${esc(f.agent.role)}</td></tr>
  <tr><td>Agent identifier</td><td>${esc(f.agent.id)}</td></tr>
  <tr><td>Created</td><td>${esc(new Date(f.agent.createdAt).toLocaleDateString('en-GB', { year: 'numeric', month: 'long', day: 'numeric' }))}</td></tr>
  <tr><td>Issued</td><td>${esc(date)}</td></tr>
</table>

<h2>Terms</h2>
<ol>
  <li><strong>What you hold.</strong> A licence to operate this AI employee on hardware you control, for as long as the subscription is maintained. ${esc(f.plan.price)}. ${esc(f.plan.firstAgentFree)}</li>
  <li><strong>Where your data lives.</strong> Your documents, your customers' conversations, and the credentials for whichever AI you connect remain on your own computer. Hire Alien receives counts of activity for your dashboard and nothing else. There is no mechanism by which conversation content could reach Hire Alien.</li>
  <li><strong>The AI you choose is your own arrangement.</strong> If you connect OpenAI, Anthropic or another provider, their terms and charges are between you and them. Hire Alien is not party to that relationship.</li>
  <li><strong>If payment stops.</strong> This AI employee ceases to operate. Where several are held and only some seats are paid, the longest-standing continue and the newest stop. Your documents are untouched and remain on your computer.</li>
  <li><strong>What is not promised.</strong> An AI employee can be wrong. It is instructed to say when it does not know and to hand over to a person, but it must not be relied upon for legal, medical or financial advice, and its output should be checked where the consequences matter.</li>
  <li><strong>This contract is not transferable</strong> without written agreement. The identifier above is unique to this AI employee and to this account.</li>
</ol>

<h2>Authenticity</h2>
<p>The block below is a cryptographic signature over the facts in this contract, made with
Hire Alien's private key using ${esc(c.algorithm)}. Anyone holding the Hire Alien public key can
confirm this document is genuine and unaltered. Changing any detail above &mdash; a name, a date,
an identifier &mdash; makes the signature fail.</p>

<div class="token">
  <b>Document fingerprint (SHA-256)</b>${esc(c.fingerprint)}
</div>
<div class="token">
  <b>Signature &mdash; ${esc(c.algorithm)}</b>${esc(c.signature || 'UNSIGNED — this server has no contract key configured. Set CONTRACT_PRIVATE_KEY to issue signed contracts.')}
</div>

${c.signature ? '' : '<div class="warn"><strong>This copy is unsigned.</strong> It records the same facts, but carries no proof of origin and should not be relied on as evidence of authenticity.</div>'}

<div class="stamp-area">
  <div class="stamp">
    <svg viewBox="0 0 200 200" class="stamp-svg">
      <circle cx="100" cy="100" r="94" fill="none" stroke="#B8792E" stroke-width="3"/>
      <circle cx="100" cy="100" r="84" fill="none" stroke="#B8792E" stroke-width="1.2"/>
      <circle cx="100" cy="100" r="52" fill="none" stroke="#B8792E" stroke-width="1.2"/>
      <path id="arcTop" d="M 100,100 m -68,0 a 68,68 0 1,1 136,0" fill="none"/>
      <path id="arcBottom" d="M 100,100 m -60,0 a 60,60 0 1,0 120,0" fill="none"/>
      <text fill="#B8792E" font-family="Georgia, serif" font-size="15.5" letter-spacing="3.4">
        <textPath href="#arcTop" startOffset="50%" text-anchor="middle">Hire Alien &#183; OFFICIAL</textPath>
      </text>
      <text fill="#B8792E" font-family="Georgia, serif" font-size="11.5" letter-spacing="2.2">
        <textPath href="#arcBottom" startOffset="50%" text-anchor="middle">${esc(f.contractId)}</textPath>
      </text>
      <polygon points="100,62 126,77 126,107 100,122 74,107 74,77" fill="none" stroke="#B8792E" stroke-width="2.4"/>
      <circle cx="100" cy="92" r="14" fill="none" stroke="#B8792E" stroke-width="1.8"/>
      <circle cx="100" cy="92" r="5" fill="#B8792E"/>
      <text x="100" y="146" fill="#B8792E" font-family="Georgia, serif" font-size="10.5"
            letter-spacing="2" text-anchor="middle">ISSUED</text>
    </svg>
  </div>
  <div class="stamp-note">
    <p>Issued and sealed by <strong>Hire Alien</strong> on ${esc(date)}.</p>
    <p class="stamp-sub">This document is authenticated by the cryptographic signature above rather than by a handwritten mark. Its validity rests on that signature, which cannot be reproduced without Hire Alien's private key.</p>
  </div>
</div>

<footer>
  Contract ${esc(f.contractId)} &middot; issued ${esc(date)} &middot; generated by Hire Alien<br>
  This is a record of licence and proof of origin. It is not a substitute for legal advice.
</footer>
</body></html>`;
}

module.exports = { buildContract, renderContractHtml, verifyContract, generateKeypair, isConfigured };
