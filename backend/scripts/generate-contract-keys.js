#!/usr/bin/env node
/* Generates the RSA keypair used to sign ownership contracts.
   Run once: npm run generate-contract-keys                      */
const { generateKeypair } = require('../contract');
const { privateKeyBase64, publicKeyPem } = generateKeypair();

console.log('\n============================================================');
console.log(' Hire Alien CONTRACT KEYPAIR (RSA-3072) — generate once');
console.log('============================================================\n');
console.log('1) Add this to backend/.env  (NEVER share or commit it):\n');
console.log(`CONTRACT_PRIVATE_KEY=${privateKeyBase64}\n`);
console.log('2) Publish this public key so anyone can verify a contract');
console.log('   is genuine — put it on your website or in your terms:\n');
console.log(publicKeyPem);
console.log('------------------------------------------------------------');
console.log('Back the private key up. Lose it and you can still honour');
console.log('existing contracts, but you cannot issue new ones that');
console.log('verify against the public key you already published.');
console.log('------------------------------------------------------------\n');
