/* =====================================================================
   paddle-checkout.js
   The card form, rendered inside our own page.

   HOW THIS KEEPS YOU SAFE
   Paddle.js draws the payment fields in an iframe it controls. The
   customer sees a card form on hirealien.com — same page, same colours —
   but the card number travels from their browser directly to Paddle.
   It never reaches our server, our logs, or our database.

   That is not a technicality. Handling raw card numbers yourself means
   PCI DSS SAQ D: annual on-site audits, quarterly penetration tests,
   and personal liability if you are breached. Using an iframe means
   SAQ A: a short self-assessment you complete yourself. Netflix and
   Spotify do exactly this, for exactly this reason.
===================================================================== */

let paddleReady = false;
let paddleConfig = null;

function loadPaddleScript() {
  return new Promise((resolve, reject) => {
    if (window.Paddle) return resolve();
    const s = document.createElement('script');
    s.src = 'https://cdn.paddle.com/paddle/v2/paddle.js';
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('Could not load the payment form. Check your connection or any ad blocker.'));
    document.head.appendChild(s);
    setTimeout(() => { if (!window.Paddle) reject(new Error('The payment form took too long to load.')); }, 15000);
  });
}

async function initPaddle() {
  if (paddleReady) return paddleConfig;

  paddleConfig = await api('/billing/paddle/config');
  if (!paddleConfig.configured) {
    throw new Error('Payments are not available on this account yet. Please contact support.');
  }

  await loadPaddleScript();

  // Sandbox must be selected BEFORE Initialize, or test cards fail
  // against the live environment with a confusing error.
  if (paddleConfig.environment === 'sandbox') {
    window.Paddle.Environment.set('sandbox');
  }
  window.Paddle.Initialize({
    token: paddleConfig.clientToken,
    eventCallback: (data) => {
      if (data.name === 'checkout.completed') {
        document.dispatchEvent(new CustomEvent('paddle-paid', { detail: data.data }));
      }
    },
  });
  paddleReady = true;
  return paddleConfig;
}

/* Opens the checkout. `plan` is 'monthly' or 'yearly'.

   The account id is passed as custom data so the webhook can tell whose
   seat to credit. Without it a payment arrives with no way to know who
   made it. */
async function openPaddleCheckout(plan = 'monthly', { onStatus } = {}) {
  const say = (m, k) => { if (typeof onStatus === 'function') onStatus(m, k); };

  let cfg;
  try {
    say('Opening the payment form…');
    cfg = await initPaddle();
  } catch (err) {
    say(err.message, 'bad');
    return;
  }

  const priceId = plan === 'yearly' ? cfg.priceYearly : cfg.priceMonthly;
  if (!priceId) {
    say('That plan is not set up yet. Please contact support.', 'bad');
    return;
  }

  const user = getUser();
  if (!user) { say('Please log in first.', 'bad'); return; }

  try {
    window.Paddle.Checkout.open({
      settings: {
        // 'inline' renders inside our own page rather than sending the
        // customer away — the whole point of this integration.
        displayMode: 'inline',
        frameTarget: 'paddle-checkout-frame',
        frameInitialHeight: 460,
        frameStyle: 'width:100%; min-width:312px; background-color:transparent; border:none;',
        theme: 'dark',
        successUrl: `${location.origin}/dashboard.html?paid=1`,
      },
      items: [{ priceId, quantity: 1 }],
      customer: { email: user.email },
      customData: { user_id: user.id },
    });
    say('');
    document.getElementById('paddle-checkout-wrap')?.classList.add('open');
  } catch (err) {
    say('Could not open the payment form: ' + err.message, 'bad');
  }
}

/* After a successful payment the seat is credited by the WEBHOOK, not
   by the browser — a browser can be closed, spoofed, or lose signal at
   the wrong moment. This just waits for the server to confirm, so the
   customer is not left staring at a stale page. */
document.addEventListener('paddle-paid', async () => {
  const note = document.getElementById('paddle-status');
  if (note) {
    note.className = 'paddle-status ok';
    note.textContent = 'Payment received — activating your seat…';
  }
  for (let i = 0; i < 10; i++) {
    await new Promise(r => setTimeout(r, 1500));
    try {
      const b = await api('/agents/_billing-status');
      if (b.billing && b.billing.paidSeats > 0) {
        if (note) note.textContent = 'Done — your seat is active.';
        setTimeout(() => location.reload(), 1200);
        return;
      }
    } catch { /* keep waiting */ }
  }
  if (note) {
    note.textContent = 'Payment received. Your seat will activate shortly — refresh in a moment.';
  }
});
