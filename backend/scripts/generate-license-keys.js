#!/usr/bin/env node
/* Generates the Ed25519 keypair used to sign licence verdicts.
   Run once: npm run generate-license-keys                      */
const { generateKeypair } = require('../license-signing');
const { privateKeyBase64, publicKeyBase64 } = generateKeypair();

console.log('\n============================================================');
console.log(' Hire Alien LICENCE KEYPAIR — generated once, keep it safe');
console.log('============================================================\n');
console.log('1) Add this line to backend/.env  (NEVER share or commit it):\n');
console.log(`LICENSE_PRIVATE_KEY=${privateKeyBase64}\n`);
console.log('2) Paste this into desktop-app/license-public-key.js,');
console.log('   replacing the placeholder value:\n');
console.log(`LICENSE_PUBLIC_KEY = '${publicKeyBase64}'\n`);
console.log('------------------------------------------------------------');
console.log('If you lose the private key, every installed app will stop');
console.log('trusting your server until you generate a new pair AND ship');
console.log('an app update carrying the new public key. Back it up.');
console.log('------------------------------------------------------------\n');
