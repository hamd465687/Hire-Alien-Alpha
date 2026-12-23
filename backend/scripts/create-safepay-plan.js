#!/usr/bin/env node
/* Creates the $10/month Pro plan at Safepay, once.
   Run:  npm run create-safepay-plan
   Then put the printed id in SAFEPAY_PLAN_ID. */
require('dotenv').config();
const safepay = require('../safepay');

(async () => {
  if (!process.env.SAFEPAY_API_KEY) {
    console.error('\nSAFEPAY_API_KEY is not set. Add it to backend/.env first.\n');
    process.exit(1);
  }
  console.log(`\nCreating the Pro plan on Safepay (${safepay.environment()})…`);
  console.log(`  $${(safepay.PLAN.amountMinor / 100).toFixed(2)} ${safepay.PLAN.currency} every ${safepay.PLAN.intervalCount} ${safepay.PLAN.interval.toLowerCase()}\n`);
  try {
    const { planId } = await safepay.createPlan({ product: 'Hire Alien Pro' });
    console.log('  Done. Add this line to backend/.env:\n');
    console.log(`  SAFEPAY_PLAN_ID=${planId}\n`);
  } catch (err) {
    console.error('  Failed:', err.message);
    console.error('\n  Check your API key, and that your Safepay account has subscriptions enabled.\n');
    process.exit(1);
  }
})();
