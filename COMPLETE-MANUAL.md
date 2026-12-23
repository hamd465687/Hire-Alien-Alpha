# Hire Alien — test it, then go live

You have the site deployed on Render's free tier with your domain connected. Good. This guide takes you from there, in the order you asked for:

| Stage | What you prove | Part |
|---|---|---|
| **1** | Billing — a card payment activates a plan | 2 |
| **2** | Meta — WhatsApp, Instagram, Messenger connect and reply | 3 |
| **3** | Twilio — a real phone call is answered out loud | 4 |
| **4** | Website chat — the bubble on a real site | 5 |
| **5** | Your admin panel — usage, control, and the key that guards it | 6 |
| **5b** | The CRM — every conversation recorded as it happens | 6b |
| **6** | Switch everything from testing to production | 7 |

Do them in order. Each one proves something the next depends on.

Every step says **what to click**, **what to copy**, **where to paste it**, and **why it exists** — so you are never pasting something you do not understand.

---

# NEW IN THIS RELEASE — START HERE

**In THIS release there are two optional settings**, both in PART 10n §8: `INSTAGRAM_APP_ID` and `INSTAGRAM_APP_SECRET`, which switch Instagram to its own sign-in so your customers never need a Facebook Page. Without them nothing changes. Every Instagram account already connected keeps working either way.

**From the previous release, also optional:** while you are still testing, add `PHONE_NUMBERS=reuse-only` in Render → Environment so a new AI employee is given a spare number you already own instead of buying another one. Delete the variable to revert. **PART 10e, section 7.**

Everything else in this release needs nothing from you.

| If you saw this | Read |
|---|---|
| The chat bubble said "Could not reach us just now" | PART 10d §1 — it was our origin policy, not your website. Leave `ALLOWED_ORIGIN` as it is. |
| The website card stuck on "Finishing setup" | PART 10d §2 — it corrects itself next time anyone loads a page with the chat on it. |
| It heard "medium" when the caller said "small" | PART 10e §1 |
| It read back the wrong phone digits | PART 10e §2 — it now offers the number they are already calling from |
| The CRM showed cards that were not real conversations | PART 10e §4 — the agent's own lookups were being filed as customer messages |
| The call did not feel live | PART 10e §5 — a lookup could hold the line silent for 45 seconds |
| "I do not have permission to maintain records" | PART 10e §6 — the figures were there; it was refusing to read them |
| You want the website chat proved end to end | PART 10e §8 |
| You want to pick a male or female voice | **PART 10f** — new in this release |
| The bubble says "this chat is not switched on for this site" | **PART 10g §1** — load any page with the chat on it and it fixes itself |
| The call greets and then never listens or replies | **PART 10g §2** — my regression, now fixed |
| The call greets and **still** never listens or replies | **PART 10h §1** — measured this time: your voice was being discarded as echo. Fixed and held by tests. |
| **The chat bubble does not appear at all** | **PART 10h §2** — the snippet's address is now tested before you are given it, and the dashboard tells you if it will not load |
| The call speaks **half words, a pause, then an unrelated line** | **PART 10i** — four faults in the interruption handling, including one requirement of the API I had never implemented |
| It does not hear you **right after you interrupt** | **PART 10i §3** |
| The greeting **cuts off by itself**, then an unrelated sentence | **PART 10j** — both sides of the call were being fed to the model, so it heard itself. The worst bug in the product's history and the most completely fixed. |
| A card in **Orders with nothing in it**, titled `phone:call_...` | **PART 10k §1** — the agent's own document lookup was being filed as a customer |
| "I am not keeping a record — **turn on the permission**" | **PART 10k §2** — there is no such permission. It now answers from your own records |
| Bubble appears but says **could not reach us**, card stuck on *Finishing setup* | **PART 10k §3** — your address redirects, and a browser refuses to send a chat message through a redirect |
| The agent says it **cannot reach the business** and offers a call back | **PART 10l §1** — its job is to place the order; that instruction was mine and is gone |
| An order taken while your **computer was off** never appeared | **PART 10l §1** — it is now held and delivered when your app comes back |
| Connect says **"please fill in"** your own address, card stays on *Finishing setup* | **PART 10l §2** — one button was running two handlers at once |
| "That website is **not on this connection's list**" on your builder's preview | **PART 10m §1** — your builder makes a new address every session; one click now allows the whole family |
| Asked **"what do you have?"**, the agent answers vaguely | **PART 10m §2** — it was told not to *invent*, which it wasn't doing. It is now told to look it up first, every time. |
| The **junk CRM card is still there** after I said it was fixed | **PART 10n §1** — nothing ever cleaned up what was already on your computer. It is gone from your file now, and real conversations are kept. |
| "I **don't have access** to my own stats" | **PART 10n §2** — a list of words decided whether your question counted. "chats" was not on it. And the per-channel closed figure did not exist anywhere in the product. |
| The call still **pauses noticeably** | **PART 10n §3** — measured: the pause was the turn-detection wait, almost one for one. And a lookup was running a second AI on your computer while the caller waited. |
| A **PDF or Word menu** does nothing | **PART 10n §4** — only four file types were ever read, and a dropped file was not even checked. All twelve of your types are read now, locally. |
| Instagram wants a **Facebook Page** | **PART 10n §5** — it signs in at Instagram now. Two settings on Render, and existing connections are untouched. |
| The website | **PART 10n §6** — rebuilt to your specification in white, emerald and mint |
| **After signing up, everything is dark green again** | **PART 10o §1** — the new design had only ever reached the pages a visitor sees *before* signing up. Every page behind the sign-in, and the whole app, is now on it. |
| The **app** looks nothing like the website | **PART 10o §2** — the app now carries a byte-for-byte copy of the site's own stylesheet, and a test compares the two every run |
| I **started the employee** and the website says it is not connected | **PART 10o §3** — whether it is up was written down twice and only the pessimistic copy was read. One decision now, and both screens ask it. |
| There is **grey everywhere** after signing up | **PART 10p §1** — the body colour had a green hue on paper and 17 of 255 chroma, which the eye calls grey. All three text tiers are properly green now, and more readable than before. |
| It looks **flat**, not glowy | **PART 10p §3** — several panels had no shadow at all. Every card on the site and in the app now carries a soft green bloom, never a grey one. |
| **Is it ready for a real client?** | **PART 10q §2** — one business is now walked through the whole thing in order, and §3 lists the five things only your live deployment can settle. |
| **An order taken on a call never reached the app** | **PART 10r §1** — the queue was flushed one line before the app was registered as present, so the one moment it existed for was the one moment it did nothing. |
| The app is started but the site still says **not connected** | **PART 10r §1** — your network may not allow the long connection it listens on. The heartbeat now carries the work instead, and the page says which of the two problems it is. |
| Still **grey** in the sidebar, the history card, the comparison boxes or the app | **PART 10r §2** — all of them were a see-through black, which reads as ink until you lay it over the white it actually sits on. |
| The app says started, the website says **not connected** (the real answer) | **PART 10u** — the address in every settings file had no `www` and answered nothing. Set `PUBLIC_BACKEND_URL` to `https://www.hirealien.com` and re-download the settings file. |
| The app says started, the website says **not connected** | **PART 10t** — the app's heartbeat discarded every failure into an empty catch block, so nothing anywhere could say why. It now names the address and the exact reason, on screen. |
| Channels says **connected** but the chat widget says **we are not available** | **PART 10s** — the banner asked "is it up?" and delivery asked "is a request parked this instant?". Both ask the first question now, and the app stops hammering a connection its network will not allow. |
| You set `MANAGED_AI_MODEL=gpt-5-mini` | PART 10g — it does not affect calls either way |

> **If you deployed before this release, check one thing:** Render → your service → Environment. If `MANAGED_AI_MODEL` is there and set to `gpt-4o-mini`, delete it and redeploy — a line in the old blueprint was pinning your AI to the previous model. PART 10d covers why.

---

# IF RENDER SAYS "Could not read package.json" — FIX IT HERE

**What you saw:**

```
==> Running build command 'npm install'...
npm error path /opt/render/project/src/package.json
npm error enoent Could not read package.json
==> Build failed
```

**What it means:** Render looked for the project's `package.json` at the **top** of your repository. The server lives in **`backend/`**, so there is nothing at the top to find. The build stops before any of your code runs. Nothing is wrong with the code.

**Fix it in the dashboard, in about thirty seconds:**

1. Render → your service → **Settings**
2. Scroll to **Build & Deploy**
3. Next to **Root Directory**, click **Edit**
4. Type exactly: `backend`
5. **Save Changes** → when it asks about the commands, leave them as `npm install` and `npm start`, then **Update Fields**
6. **Manual Deploy** → **Deploy latest commit**

That is the whole fix. Render's own documentation puts it plainly: *"Render runs commands and interacts with files relative to your service's root directory."* Once it is `backend`, `npm install` and `npm start` run in the right folder and need no `cd` in front of them.

> **Do not** change the Build Command to `cd backend && npm install` *as well* as setting the Root Directory. With both, Render would look for `backend/backend` and fail again. Pick one — the Root Directory is the better one.

### It will also work now without that setting

This version adds a small `package.json` at the top of the project whose only job is to hand both steps to `backend/`. So a root `npm install` installs the server's dependencies and a root `npm start` starts the server, even with no Root Directory configured.

**Verified both ways** on a clean copy of the deploy zip: built and started from the repository root, and built and started from inside `backend/`. In each case the server came up and served every page and the chat widget.

Setting the Root Directory is still worth doing — the logs are easier to read and there is one less moving part — but you are no longer blocked without it.

### If you deployed from `render.yaml` rather than by hand

It now carries `rootDir: backend`, so a fresh Blueprint deploy is correct with no dashboard changes. Note that a service you created **by hand** ignores `render.yaml` completely, which is why the dashboard steps above exist.

### ⚠️ "A Blueprint file was found, but there was an issue — Additional services & databases will exceed limit of 25"

**There is nothing wrong with `render.yaml`, and nothing to fix in the code.** This is Render refusing on account limits, and it is the one deploy error that gets worse every time you retry it.

**What it means.** Render's **Hobby** plan allows **25 services per workspace** (Pro and above are unlimited — that is Render's own published limit). `render.yaml` asks for exactly **one** web service. Your workspace is already holding 25, so adding one more would make 26, and Render stops before creating anything.

**Why you have 25.** Almost certainly from this deployment, attempted repeatedly. **"New → Blueprint" is a create button, not a deploy button.** It does not update the service you already have; it makes a new one. So each attempt after a failure left another `hirealien` behind — and an abandoned service keeps its slot, and its disk, until it is deleted. A handful of retries over a few sessions reaches 25 easily.

#### The fix, in order

**1. Look at what is actually there.** Open [dashboard.render.com](https://dashboard.render.com) and look at your list of services. If you see several named `hirealien`, `hirealien-1`, `hirealien-2` and so on, that is the problem in front of you.

**2. Work out which one to keep.** The one to keep is the one that is **live and holds your data** — click each and look for:

| Keep the one that | How to tell |
|---|---|
| Is actually running | Status says **Live**, not *Failed* or *Suspended* |
| Has your accounts on it | **Disks** shows `hirealien-data` with something used |
| Is the address you have been using | Its `.onrender.com` URL is the one in your Telnyx and Fiwano settings |

If more than one looks live, keep the one whose URL you have already given to Telnyx and Fiwano. Changing that address means re-pointing both.

**3. Delete the rest.** On each abandoned service: **Settings** → scroll to the bottom → **Delete Service**. Render asks you to type the service name to confirm.

> **Before you delete anything, be certain it is not the live one.** Deleting a service deletes its disk, and the disk is your customer database. There is no undo. If you are not sure, leave it and instead use the "simplest path" below, which needs no deletion at all.

**4. Then deploy — without the Blueprint.** Once you are under 25 you *could* re-run the Blueprint, but you almost certainly should not. Read the next part first.

#### The simplest path: you probably do not need the Blueprint at all

If a working `hirealien` service already exists, **the Blueprint has done its job and you never need it again.** Its only purpose is creating the service the first time. From then on, you deploy by:

- pushing to the `main` branch, which Render picks up automatically; or
- opening the service → **Manual Deploy** → **Deploy latest commit**.

Both of those deploy your newest code to the service you already have, use **no** new service slot, and cannot hit this limit. If you are stuck at 25 and unsure what is safe to delete, this is the route to take: ignore the Blueprint error entirely and deploy from the existing service.

#### If you genuinely have 25 services you need

Then the Hobby limit is simply too small, and the answer is Render's **Pro** plan, which removes the service cap. That is a billing decision, not a fault in this product — and for a single Hire Alien deployment you should never need it.

> **One service is all this ever asks for.** `render.yaml` defines a single web service and no databases, and a test (`test/render-blueprint.test.js`) fails if that ever changes — so this product can never quietly become the reason you run out of slots.

---

# WHICH FILE IS WHICH

Three packages, and only one of them goes on your server. Using the wrong one is the easiest mistake to make here, so this is what each contains and what it is for.

### `hirealien-deploy.zip` — **this is the one you deploy**

| Inside | What it is |
|---|---|
| `backend/` | The server itself: the API, the webhooks, the admin panel's endpoints |
| `website/` | Everything your customers see |
| `widget/` | A reference copy of the chat-bubble script |
| `render.yaml` | The hosting setup: the paid plan, the persistent disk, the environment variables, and `rootDir: backend` |
| `package.json` | A small file whose only job is to hand the build to `backend/`, so a host that builds from the top of the repository still works |
| `START-SERVER.bat` | Starts the server on a Windows machine, for testing locally |
| `COMPLETE-MANUAL.md` | This document |
| `README.md` | A short orientation |

**Verified: the server runs from this package alone.** Unzipped on its own with nothing else present, it starts and serves every page and the chat widget. There is nothing missing from it.

> **The Windows app is deliberately NOT inside this zip.** It is about 105 MB and GitHub refuses any file of 100 MB or more, so including it made the whole project unpushable. It ships as its own file and belongs in a GitHub Release — Part 8 has the steps, including what to do if a push is already failing.

### `HireAlien-Windows.zip` — the app your customers install

The desktop app: the AI, the document reading, and the CRM, all on the business's own computer. **It is not part of the server deployment** and must not be put in your repository — at 105 MB it would stop you pushing to GitHub entirely.

Upload it as a **GitHub Release asset** and set `APP_DOWNLOAD_URL` in Render to its address. Your download buttons then point straight at it. Part 8 has the steps.

### `hirealien-full.zip` — the whole project, for keeping

Everything above **plus** `desktop-app/` (the app's source code), `runtime/` and `docs/`. You do not deploy this. Keep it as your master copy: it is what you would need to change the app, and it is the only package the complete test suite can run from.

### Why `npm test` behaves differently in the two

Six test files drive the real desktop app — a phone call answering from a real `menu.txt` is only proven by a real agent runtime reading a real file. The app's source is not in the server package, so those six cannot run there.

They used to **fail** with `Cannot find module '../../desktop-app/...'`, which looks exactly like a broken product at the worst moment — right after deploying. Now they are skipped with an explanation, and `npm test` on a deployed server passes cleanly:

| Where you run it | What happens |
|---|---|
| `hirealien-full.zip` | All **940** tests run and pass — **but only after both halves are installed**, see below |
| `hirealien-deploy.zip` | **699** server tests run and pass; the **241** tests that need the desktop app are skipped, with a note saying why, and it exits successfully |

Nothing is wrong when you see that note.

#### To run all 940 from the full zip, install BOTH halves

The desktop app has dependencies of its own, in its own folder. Installing only the server leaves 241 tests unable to run — they test the app itself. From the unzipped folder:

```
cd desktop-app
npm install
cd ../backend
npm install
npm test
```

**`cd backend && npm install && npm test` on its own is not enough** — that was the instruction here before, and it produced four failures reading `Cannot find module 'express'`, which looks like a broken product and is really one missing command. If you run the short version now, the tests skip with the exact command to use rather than failing.

### What you actually do with them

1. Deploy **`hirealien-deploy.zip`** to Render.
2. Install **`HireAlien-Windows.zip`** on the computer that runs the AI employee.
3. Keep **`hirealien-full.zip`** somewhere safe.

> **Both halves have to match.** The server and the app talk to each other over a link whose behaviour changes between versions. When a new version changes the app — the file cards say when it does — install the new app as well as redeploying, or a fault that was fixed will still be there.

---

# FIRST DECISION: HOW WHATSAPP, INSTAGRAM AND MESSENGER CONNECT

There are two routes, and this is the only decision in the manual that changes how much waiting you do. **Read this before you start anything on Meta**, because Route 1 lets you skip most of the next thirty pages.

| | **Route 1 — through Fiwano** | **Route 2 — directly to Meta** |
|---|---|---|
| Your own Meta app | not needed | required |
| Meta App Review | not needed | required, per permission |
| Meta Business Verification | not needed | required — bank statement, tax document |
| Data Use Checkup / Data Protection Assessment | not needed | both required |
| How long before a real customer gets a reply | about an hour | **days to weeks**, sometimes longer |
| What it costs | a Fiwano subscription, and **it grows with your customers** — see below | Meta charges per conversation either way |
| Who holds the Meta credential | Fiwano | you |
| If they have an outage | **every one of your customers' channels stops** | only Meta can stop you |

**Both are built and tested.** Setting `FIWANO_API_KEY` switches Route 1 on; leaving it blank uses Route 2. Nothing else changes — the same Connect button, the same Meta consent screen your customer sees, the same AI, the same CRM.

### What Fiwano actually is, and why it removes the waiting

Meta requires the *app* that touches customer messages to be reviewed and verified — not the business using it. Fiwano is a **Meta Tech Provider**: they hold an app that has already been through App Review and Business Verification. When your customer connects through Fiwano, they are giving permission to Fiwano's approved app, so there is nothing of yours left for Meta to review.

That is what removes the business bank statement and tax document you were stuck on.

### The four things you must know before you rely on it

I am telling you these plainly because none of them are visible until they bite.

1. **The cost grows with every customer.** Fiwano plans carry a fixed number of channel **slots**. One business connecting WhatsApp *and* Instagram uses **two** slots. Twenty businesses on two channels each is forty slots. **Before you sign up, ask Fiwano directly what forty or a hundred slots cost**, and check that against what you charge per month. The direct Meta route has no such per-channel cost, which is the one real argument for doing the paperwork eventually.
   *When slots run out, the Connect button says so in those words — it does not fail silently.*

2. **You cannot verify their Tech Provider status yourself.** I checked their site, their documentation and their published API, and it is all consistent and real. But "we are an approved Meta Tech Provider" is a claim only Meta can confirm. **Ask Fiwano for their Meta App ID or their Tech Provider listing** before you put paying customers on it.

3. **They become a sub-processor, and your privacy policy must say so.** Your customers' customers' messages pass through Fiwano. That is a legal disclosure, not a technicality — and if you ever do apply for Meta's Data Protection Assessment, the honest answer to "who else processes this data" now includes them. Add a line naming Fiwano to your privacy policy before the first real business connects.

4. **It is a single point of failure.** One third-party service sits between every one of your customers and their customers. If Fiwano goes down, nobody's AI answers anywhere. The direct Meta route is spread across each business's own connection.

### What I recommend

**Start on Route 1, and do the Meta paperwork in the background anyway.** You get a working product and paying customers this week instead of next month, and the direct route is ready for when either the slot cost or the single-point-of-failure risk stops being acceptable. Both routes stay in the product; you are not choosing one forever.

**If you take Route 1, you can skip the whole of "START TODAY" below and Part 3's Meta app setup (Steps 8–15).** Go to **Part 3F — Connecting through Fiwano** instead, then come back for the rest of the manual, which is identical either way.

---

# START TODAY — the things that have waiting times

> **Taking Route 1 (Fiwano)? Skip this entire section.** None of it applies — there is no app of yours for Meta to review. It is kept here because you will want it eventually, and because you may decide the slot cost makes the direct route worth the paperwork.

Everything else in this manual you control. These you do not: somebody else has to approve them, and that takes days to weeks. **Start them today, before you test anything**, because the testing can happen while they are in progress.

> **There are five gates to going live on Meta, not three.** Two of them are data-protection reviews that are easy to miss until they block you. The full list and what each one asks is in **Appendix D**, and the two new ones are **items 5 and 6** below.

### 1. Meta Business Verification — start this first, it is the longest

Nothing about real customers on WhatsApp, Instagram or Messenger can happen without it.

**Business Manager → Business Settings → Security Centre → Start Verification**

#### You do NOT need a bank statement or audited accounts

Meta's screen lists several things and it reads as though you need all of them. You do not. From Meta's own accepted-document list, **any one** of these is enough on its own:

| Document | Enough by itself? |
|---|---|
| Business registration / incorporation certificate | **Yes** |
| Business licence | **Yes** |
| **Tax registration certificate** | **Yes** ← the easy one |
| Articles of incorporation | **Yes** |
| Partnership agreement (partnerships only) | **Yes** |
| Utility bill or bank statement | **No — supplementary only** |

So the bank statement is the *least* useful thing on the list. What you actually need is **one official document that shows your business name, its registration number, and its address.**

Requirements for the file itself: PDF, PNG, JPG or JPEG, under 10 MB, legible, unexpired, not cropped and not blurry. A phone photo is fine if the whole page is in frame and readable.

#### In Pakistan, the fastest valid document is an FBR NTN certificate — free, a few days

You do not need to incorporate a company. A **sole proprietorship** needs no SECP registration at all: you add the business to your existing NTN and the certificate that comes out *is* your business registration, and it is a tax registration certificate, which is exactly what Meta accepts.

**What to do:**

1. **Choose your business name first.** Do not skip this — see the warning below. Whatever you pick is what must appear on the certificate, in Meta, and on your website's legal pages.
2. Get a **business letterhead** printed with that name, your address and your contact details, plus a **business stamp**. A print shop does this in a day or two for very little.
3. Log in to the **FBR IRIS portal** (`iris.fbr.gov.pk`) with your existing account and submit **Form 181** — "Registration / change in particulars". Add the business: its name, start date, address and principal activity.
4. Attach: your **CNIC**, the **letterhead**, **proof of the business address** (ownership document or a tenancy agreement), and a **recent utility bill** for that address.
5. Use a **mobile number and email that are not already attached to another FBR account** — a duplicate is a common cause of rejection.

It is **free** and usually processed in a few working days. You receive the NTN certificate electronically, showing the business name against your CNIC. **Upload that to Meta.**

> **A business bank account is not needed for Meta.** It takes 1–3 working days afterwards (CNIC, the NTN certificate, a sole-proprietorship declaration on letterhead, proof of address, a small opening deposit) and you *will* want it for Safepay payouts — but do not wait on it to start verification.

**If you would rather have a limited company**, SECP incorporation gives you a certificate of incorporation, which Meta also accepts. It costs more and takes longer. For getting verified quickly, the NTN route is the one.

#### ⚠️ The mistake that causes most rejections — and it is live on your site right now

**One legal name, written identically in three places.** A mismatch is the usual rejection, and the match is checked character for character.

| Where | What it must say |
|---|---|
| Your FBR NTN certificate | Your business name |
| Meta → Business Settings → Business Info | **The same**, exactly |
| Your website's Privacy Policy and Terms | **The same**, exactly |

That third one matters because your Privacy Policy URL is part of your App Review submission and a reviewer opens it.

**Right now your site says `Hire Alien, Inc.` with no address and `[Your State/Country]` as the jurisdiction.** Those are placeholders I left for you to fill in. "Inc." implies a US corporation, which will not match a Pakistani NTN certificate — and an empty address on a privacy policy is a rejection risk on its own.

Fix it in one file before you submit — **`website/js/site-config.js`**:

```js
companyLegalName: 'Your Real Business Name',      // exactly as on the NTN certificate
companyAddress:   'Your registered address',      // the same address as on the certificate
companyJurisdiction: 'Pakistan',
```

Those values appear across your privacy policy, terms, support page and footer, so changing them here updates every page at once. `npm test` will warn you if any are still placeholders.

> **`supportEmail` is already done — it is `support@hirealien.com`**, as you asked, and it is now the address on every page of the site. See the section below for where it appears and what was wrong with it before.

#### While you wait for the certificate

**Website chat and telephone need no Meta verification at all.** A business whose phone is answered by an AI and whose website has a chat bubble is a complete product you can sell this week. That is revenue while the paperwork runs, and it means a slow verification does not stop your launch.

### 2. Fill in your Meta app's basic settings

**App Dashboard → Settings → Basic.** App Review is refused outright without these, and four of them are addresses your server already answers:

| Field | What to paste |
|---|---|
| Privacy Policy URL | `https://www.hirealien.com/privacy.html` |
| Terms of Service URL | `https://www.hirealien.com/terms.html` |
| Data Deletion Request URL | `https://www.hirealien.com/api/meta/data-deletion` |
| Deauthorize Callback URL | `https://www.hirealien.com/api/meta/deauthorize` |
| App Icon | 1024×1024 PNG, no transparency |
| Category | Business and Pages |

Then switch the app from **Development** to **Live** using the toggle at the top of the dashboard.

> Those last two URLs are new in this version. Meta will not review an app that cannot answer them, so a submission before this would have been refused.

### 3. Request Advanced Access, and record the screencast

**App Review → Permissions and Features.** Request Advanced Access for:

| Channel | Permissions |
|---|---|
| Messenger | `pages_messaging`, `pages_manage_metadata`, `pages_show_list`, `pages_read_engagement` |
| Instagram | `instagram_basic`, `instagram_manage_messages` |
| WhatsApp | `whatsapp_business_messaging`, `whatsapp_business_management` |
| All three | `business_management` |

The screencast is where most submissions fail. Full instructions are in Part 3; the short version is that it must show a **real customer journey** — sign up, connect, message from a different account, show the reply arriving — not your admin panel.

### 4. WhatsApp only: apply for Tech Provider status

Onboarding *other businesses'* WhatsApp numbers requires it. Messenger and Instagram do not.

**https://business.whatsapp.com/partners/become-a-partner**

### 5. Data Use Checkup — this one BLOCKS going Live

Meta's documentation is explicit: an app **"can't be switched to Live mode until the checkup is done"**. It applies to apps that are live with a use case or have advanced access, it is **annual**, and it is the gate most people discover at the moment they try to flip the switch.

In the App Dashboard it appears as a task in your **Alert Inbox** / **Requests**. It asks you to review your approved permissions, certify that you use them only as allowed, confirm you comply with the Platform Terms and Developer Policies, answer questions about how you handle data, and provide testing instructions.

**Appendix D has the answers**, written out for this product.

### 6. Data Protection Assessment — 60 days, or you lose access

Meta sends this to apps with advanced permissions, which is what you are applying for. Their announcement says it covers *"how you use, share, protect and delete Platform Data"*, your privacy policy, how users request deletion, and — for higher-sensitivity apps — how people can report vulnerabilities in your app.

You get **60 days** from being asked, or you *"risk the loss of platform access"*. It arrives by email and in the Alert Inbox, so **check that inbox weekly once you submit for review**. Missing it is how an approved app quietly stops working.

Everything it asks about is built and documented. **Appendix D maps each question to the answer.**

### While you wait, you can already sell

**Website chat and telephone need no Meta approval at all.** A pizza shop whose phone is answered by an AI and whose website has a chat bubble is a complete product. That is revenue during the review, and it means a slow or rejected Meta submission does not stop your launch. (And with a Fiwano key, the three Meta channels need no approval either — see the decision section above.)

---

# Is the product ready for your first business? Honestly

You asked directly, so here is a direct answer rather than reassurance.

| | Ready? |
|---|---|
| Website chat | **Yes.** No third-party approval needed, and proven end to end: a visitor on the business's own domain is answered from the documents, and another domain is refused. |
| Telephone (Telnyx) | **Yes, once you are on a paid Render plan.** On free, the first call after 15 idle minutes cannot be answered — see Part 1. |
| Meta channels — **via Fiwano** | **Yes, the day you have a Fiwano key.** No Meta app, no App Review, no Business Verification. Settle the slot cost with Fiwano first, and add them to your privacy policy. See the decision section above. |
| Meta channels — **direct to Meta** | **The software is ready. Your Meta app is not yet approved**, and only Meta can change that. Until Advanced Access is granted, only accounts with a role on your app can reach you. |
| Taking payment | **Yes in sandbox; switch to live keys in Part 7.** |
| **Onboarding a paying business** | **NOT on the free tier.** Their account is deleted on your next deploy. This is the one blocker that is entirely in your hands, and it costs $7.25 a month to remove. |

**The single thing standing between you and your first paying customer is the Render plan**, not the code and not Meta. With a Fiwano key, all five channels work the day you upgrade. Without one, phone and website chat work immediately and the three Meta channels wait on Meta's approval.

### What I have proven, and what only you can prove

I want to be exact about this, because "tested" has meant different things in this project.

**Every channel this product sells is now driven end to end by a test that behaves like a real customer** — not a mocked pass, and not an endpoint returning 200. One test file (`test/every-channel-real-customer.test.js`) walks each one: a customer's message arrives at the provider's webhook signed the way that provider really signs it, it is handed to a **real agent runtime** running as it does on your computer, that runtime reads a **real `menu.txt`** off a real folder, and the answer goes back out in the exact shape the provider's own documentation specifies. Every price asserted appears only in that menu file, so an answer carrying the right number proves the document was actually read.

| Channel | What is proven, as a customer experiences it |
|---|---|
| **WhatsApp** | A customer asks the price of a margherita. Reply leaves for Meta from the business's own phone number id, addressed to that customer, carrying `$11.50` from the menu. |
| **Messenger** | A customer asks about the quattro formaggi. Reply goes out via `POST /{PAGE-ID}/messages` with `messaging_type: "RESPONSE"`, to their PSID, carrying `$14.75`. |
| **Instagram** | A customer asks about Sunday hours. Reply goes to their IGSID and says the shop is closed — read from the menu, not guessed. |
| **Website chat** | A visitor on the business's own domain is answered with `$11.50`. A visitor from any other domain is refused, an invented session is refused, and two visitors never share a session. |
| **Phone** | Driven end to end in `voice-end-to-end.test.js` against a real Telnyx-shaped media socket, with audio frames returning in the exact shape Telnyx accepts. Here it is also proven that a call to an unowned number is refused inside Telnyx's 2-second deadline rather than leaving the caller in silence. |
| **All three Meta channels via Fiwano** | The same proof again through the provider route: signed message in, menu read, answer out through Fiwano's own API. |

**The vendor stand-ins refuse anything off-contract.** Each one enforces its vendor's published shape — Meta's `messaging_product` and `messaging_type`, the documented `POST /{PAGE-ID}/messages` rather than `/me`, the `override_callback_uri` 200-character limit on a WhatsApp account subscribe versus form-encoded `subscribed_fields` on a Page, Telegram's allowed characters for a webhook secret, WooCommerce's base64 HMAC over the raw body, Fiwano's five-second deadline. A lenient stand-in would let a wrong request pass here and fail in front of a paying customer.

**And each claim was checked by deliberately breaking the code.** Seventeen mutations were applied and every one was caught: addressing the Send API at `/me`, dropping `messaging_type`, dropping `messaging_product`, advertising a channel that cannot be connected, removing the widget's domain check, accepting any session string, sending our own channel name to Fiwano instead of theirs, skipping Fiwano's redirect registration, accepting any Fiwano signature, **putting the `OpenAI-Beta` header back** (which fails six tests, including the two that check audio reaches the caller), **removing `session.type`**, **adding `rate: 8000` to the audio format**, **restoring the over-broad error retry that answered a transcriber fault with a withdrawn session shape**, **renaming the notification channel on one side only**, **announcing a finished job only when something new was captured**, **giving the spotlight a self-dismiss timer**, and **restoring the field list that defined `items` twice**. A test that has never been seen to fail is not evidence.

One of those mutations exposed a fault in the test itself rather than in the product: the first version of the self-dismiss check could not match across an arrow function's parentheses, so it passed while the bug was present. It was rewritten and the mutation re-run. A test that cannot fail is the same as no test.

**940 tests pass in total** from a clean unzip of the full package, and **699** from a clean unzip of the deploy package — the difference being the tests of the desktop app, which that package does not contain. Both were run from the zips I am handing you, not from my working copy.

**What I cannot prove, because I have no access to your accounts:** that your real Meta app is configured and approved; that Fiwano's live service behaves as their documentation says and that they are genuinely an approved Tech Provider — ask them for the App ID; that your real Telnyx balance and numbers behave as the sandbox does; that your real Safepay keys work; and that audio quality on a real call over a real network is good. Those need you, with your credentials. Every other claim in this manual is backed by a test you can run yourself with `npm test`.

---

# PART 1 — READ THIS FIRST (the free tier)

Three things about Render's free tier will confuse you during testing if nobody warns you.

### 1. The site falls asleep after 15 minutes

**Why it matters:** the first visit after a quiet spell takes **30–60 seconds** to load. Nothing is broken. Wait.

**What it breaks during testing:** Twilio gives up waiting after about 15 seconds. So **the first phone call after a quiet spell will fail**. Before any call test, open your site in a browser first and wait for it to load. Then call within 15 minutes.

### 2. Your data is wiped every time it sleeps or redeploys

**Why:** free services have no permanent disk. The database is a file, and that file lives on a disk that is thrown away.

**What this means:**

- Test accounts, plans and payments **disappear** when the service sleeps
- So **complete each stage in one sitting**. If you come back tomorrow, sign up again.
- **Never onboard a real paying customer on the free tier.** Their account would vanish. Part 7 fixes this permanently.

> This is not a fault in your site. It is what "free" means on Render.

#### This is also why your Telnyx number "disappears" — and why it costs you money

You reported having to buy a number again after every deploy. That is this same problem, and the number is only the visible part of it. Here is what actually happens:

1. You buy a number. Telnyx charges you about **$1.15 a month, from then on, forever.**
2. You deploy. The database is wiped, so **the record** of that number is gone.
3. The **number itself is not gone.** It is still on your Telnyx account, still billed every month — now attached to nothing and answering nobody.
4. You buy another. Now two numbers are billed. Deploy again: three.

**The money leak is now fixed.** Before buying anything, the server asks Telnyx what numbers your account already owns, finds one that no business here is using, points it at your server, and reuses it. So a wiped database costs you nothing but a few seconds.

- It will **never** take a number another business is already answering calls on. That is tested harder than the reuse itself, because quietly moving a working number off a paying customer would be far worse than wasting a dollar.
- It prefers a number in the business's own area code.
- The screen tells you which happened — reused (no extra cost) or newly bought.

> **Clean up the numbers you have already paid for.** Go to **Telnyx → Numbers → My Numbers**. Any number there that you are not using is costing you about $1.15 a month. Delete all but one, keep that one, and the server will reuse it from now on. Do this today — it is money leaving your account every month until you do.

#### Before every deploy, take a backup

Until you move off the free tier, this is how you avoid losing everything:

1. **Before deploying:** open your admin panel and press **Download backup**. You get a `.json` file.
2. Deploy.
3. **After deploying:** press **Restore backup** and choose that file.

The restore refuses a half-downloaded or wrong file rather than destroying what is there, and it keeps a copy of the database it replaced. It accepts backups up to 64MB, which is far more than you will have.

> Your startup log now tells you where you stand. If the database is on storage that gets erased, the log prints a **DATA LOSS WARNING** block naming exactly what will be lost and how to fix it. If you have the persistent disk set up correctly, it prints one quiet line saying the data survives. Check it after your next deploy — Render → your service → **Logs**.

**The permanent fix is in Part 7**, and it is worth reading now rather than later: it is a $7/month Render Starter plan plus a $0.25/month disk. That single change fixes three separate problems at once — data loss on deploy, the 15-minute sleep, and the first-call-after-idle silence on the phone. You cannot take a paying customer without it.

### 3. You get 750 hours a month

Plenty for testing. You will not hit it.

### Keep this to hand

Your site: `https://yourdomain.com`
Render dashboard: **https://dashboard.render.com**

Everything you paste goes in the same place:

> **Render → your service → Environment → Add Environment Variable → Save Changes**

Render restarts itself after each save, which takes about a minute. Then do a hard refresh in your browser (**Ctrl+Shift+R**).

### Before Stage 1, check these two exist

Render → Environment. If either is missing, add it now:

| Key | Value | Why |
|---|---|---|
| `JWT_SECRET` | 40+ random characters you make up | Signs the login tokens. Without it the server will not start. |
| `ADMIN_KEY` | 30+ different random characters | Your own password to the admin panel. You will need it in Stage 5. |

**Write both down somewhere safe.** Changing `JWT_SECRET` later signs out every customer at once.

And one more:

| Key | Value | Why |
|---|---|---|
| `PUBLIC_BACKEND_URL` | `https://yourdomain.com` | The address Twilio and Meta call. Wrong here and phones and channels go silent with no error. |

### The one thing to get right about `PUBLIC_BACKEND_URL`

This is the single setting that causes the most confusing failure in the
whole system, so it is worth two minutes now.

Meta does not know your domain. When a customer presses **Continue** on
Meta's own login screen, Meta sends their browser to whatever address
this setting contains. If that exact address does not answer over
HTTPS, the browser stops there and shows:

```
This site can't provide a secure connection
yourdomain.com uses an unsupported protocol
ERR_SSL_VERSION_OR_CIPHER_MISMATCH
```

Nothing is wrong with Meta, with the customer, or with the software. The
browser was refused before it ever reached your server.

**The usual cause is a one-word difference.** Your certificate covers
`www.yourdomain.com` but this setting says `https://yourdomain.com`, or
the other way round. You browse the version that works, so the site
looks perfectly fine — and only the Meta return, the one request that
uses this setting instead of your address bar, ever hits the broken one.

**Check it before Stage 2, not during it.** Open your site in a browser
and look at the address bar after it loads:

- It says `https://www.yourdomain.com` → set `PUBLIC_BACKEND_URL` to
  `https://www.yourdomain.com`
- It says `https://yourdomain.com` → set it to `https://yourdomain.com`

Whatever the browser shows with a padlock is the value to use. Both
spellings only work if Render lists **both** as custom domains with
certificates issued.

> In Render: **Settings → Custom Domains**. Each domain must say
> **Certificate issued**. "Pending" means the DNS record Render asked for
> is missing or wrong at your registrar, and until it is fixed every Meta
> connection will fail at the return step.

The admin panel now checks this for you by actually opening the address —
**Check channels (Meta)**, Step 27b. It is the first thing to click if a
channel will not connect.

---

# PART 2 — STAGE 1: TEST BILLING

**What you are proving:** a customer can choose a plan, pay by card, and have the plan switch on by itself.

## ⚠️ FIXED: paying signed you out and asked you to log in again

**Your report: "when billing is done successfully the transaction, it signs out and asks you to log in again."**

**Nothing ever signed you out.** You were handed to a page that had never held your login.

A browser keeps a session **per origin**, and an origin is the scheme and host together. These are three different origins, each with its own completely separate, private store:

- `https://hirealien.com`
- `https://www.hirealien.com`
- `https://hirealien.onrender.com`

Log in on one and the session exists **only** there. The other two have never heard of you.

The address we gave Safepay to return a customer to was built from `PUBLIC_SITE_URL` — a value typed into the Render dashboard, possibly weeks earlier, possibly before the custom domain existed. When it named a different origin than the one you were actually browsing, you were returned to a page with no session in it. The dashboard looked for one, found none, and did the only correct thing it can: sent you to log in.

**From the outside that is indistinguishable from being signed out by the payment — and it arrives seconds after a card is charged, which is the worst possible moment for a customer to doubt that their money went anywhere.**

There was a worse version of the same fault. With neither `PUBLIC_SITE_URL` nor `PUBLIC_BACKEND_URL` set, the address came out **empty**, and Safepay was handed the relative `"/dashboard.html?welcome=1"` — which a payment provider resolves against **its own** domain. The customer was returned to Safepay after paying you.

**What changed:**

| | Before | Now |
|---|---|---|
| Where the return address comes from | `PUBLIC_SITE_URL`, set by hand | **The request the customer's own browser just made** — by definition the origin holding their session |
| Behind Render's proxy | Not considered | The forwarded host and scheme are read, because those are what the browser used |
| With nothing configured at all | A relative address, resolved against Safepay's domain | **Refused**, with the setting named in the log |
| Arriving back with no session anyway | Dropped on a bare login form | Told *"Your payment went through — thank you. Please log in once more to see your new plan. Nothing was charged twice and nothing was lost."* and returned to the page they were going to |
| Arriving back successfully | **Nothing happened at all** — no message, same page | *"Payment received — thank you. Setting up your plan now."* and the plan appears without a manual refresh |

That last row was its own fault, and worth naming: every payment route already returned the customer with `?subscribed=1`, `?welcome=1` or `?credit=1` in the address, and **no page read any of them.** A successful payment ended on a dashboard that looked exactly as it had before. Combined with the sign-out, a customer had no evidence whatsoever that their money had done anything.

> **The plan itself is still switched on by the signed webhook, not by the browser's return.** A browser arriving with a parameter in its address proves nothing about a payment and anybody can type one. So the message says *"received"*, not *"active"*, and the plan appears a moment later when the webhook — the only thing that decides — has landed.

**You still want `PUBLIC_SITE_URL` set correctly**, because webhooks and provider callbacks genuinely need a fixed, canonical address. It just no longer decides where a paying customer lands, so a stale value can no longer sign anybody out.

### One security control came with this

Bringing somebody back to "where they were going" means reading a page name out of the address bar, and anything in an address bar is controllable by whoever sent the link. An unchecked one is an **open redirect**: a link that performs a real login on your real site and lands the customer on somebody else's copy of it.

So the destination must be a plain page name on this site — nothing with a scheme, a host, a backslash or a path separator in it. Seven hostile forms are tested by name, including `https://evil.example/steal.html`, `//evil.example/steal.html` and `javascript:alert(1)`. Each must fall back to the dashboard, and the test fails if the check is ever loosened.

### Step 1. Create the Safepay test account

**Why two accounts:** Safepay's test and live systems are completely separate. Keys from one never work on the other. You test on one, take real money on the other.

1. Go to **https://sandbox.api.getsafepay.com/dashboard/login**
2. Click **Sign up** and create the account
3. Verify your email

> This is the **sandbox** dashboard. Bookmark it separately from the live one — mixing them up is the commonest cause of a checkout that fails for no visible reason.

### Step 2. Copy your three keys

1. In the sandbox dashboard, find **Developers** in the left menu
2. Click **API keys**

You will see two values. Copy them one at a time:

| On the Safepay page | Copy into Render as |
|---|---|
| The key starting `sec_` | `SAFEPAY_API_KEY` |
| The **Secret key** (click the eye or Reveal) | `SAFEPAY_SECRET_KEY` |

> **The confusing bit:** the one starting `sec_` is the **public** key, despite looking secret. Safepay names it that way. It goes in the request we send; the other stays on your server and is never sent to a browser. **Swapping these two is the single commonest cause of a broken checkout.**

3. Still under **Developers**, click **Webhooks**
4. Copy the **signing secret** shown there

| On the Safepay page | Copy into Render as |
|---|---|
| Webhook signing secret | `SAFEPAY_WEBHOOK_SECRET` |

### Step 3. Paste all four into Render

Render → your service → **Environment** → add these four, one at a time:

```
SAFEPAY_API_KEY         sec_........ (the public key)
SAFEPAY_SECRET_KEY      ............ (the secret key)
SAFEPAY_WEBHOOK_SECRET  ............ (from the Webhooks tab)
SAFEPAY_ENVIRONMENT     sandbox
```

**Save Changes.** Wait for the restart.

> **Why `sandbox`:** this tells the server to talk to Safepay's test system. Forgetting it, with test keys, produces a checkout that loads and then errors.
>
> **Leave `SAFEPAY_HOST` unset.** The server works out the right address from `SAFEPAY_ENVIRONMENT`.

### Step 4. Tell Safepay where to confirm payments

**Why this exists:** when a customer pays, Safepay tells **your server** directly. That message — not the customer arriving back at your site — is what switches the plan on. If the customer closes the tab after paying, the plan still activates.

1. Safepay sandbox dashboard → **Developers** → **Webhooks**
2. Click **Add endpoint**
3. In the URL box paste **exactly**:

```
https://yourdomain.com/api/billing/safepay/webhook
```

4. Tick **payment.succeeded** (tick everything if unsure — extras are ignored)
5. Save

> The message is signed, and the server checks that signature. Nobody can activate a plan by pretending to be Safepay.

### Step 5. Check your setup before spending a test card

Open this in your browser, replacing the key with your real `ADMIN_KEY`:

```
https://yourdomain.com/api/billing/safepay/selfcheck?key=YOUR_ADMIN_KEY
```

**Why:** this performs a **real** checkout against Safepay and reports exactly what is wrong. It saves you burning the test card on a setup problem.

You want to see `"ready": true`. If not:

| It says | What to do |
|---|---|
| `SAFEPAY_API_KEY is not set` | You missed the public key — the one starting `sec_` |
| "did not return a payment tracker" | Your two keys are from different accounts, or you used live keys with `sandbox` |
| "Safepay is not configured" | A variable name is misspelled. They are case-sensitive. |

> **If the page takes a minute to load,** the service was asleep. That is Part 1, point 1. Reload.

### Step 6. Make a test payment

1. Open `https://yourdomain.com` in a **private/incognito window** (so you are a fresh visitor)
2. Click **Try it free**
3. Sign up with any email and a password of 12+ characters
4. You land on your **Dashboard**
5. Click **Billing** in the left menu
6. Pick **Standard — $160**
7. Click **Choose this plan**

Safepay's payment page opens. Enter their test card:

```
Card number   5200 0000 0000 1096
Expiry        03/28
CVC           111
```

Any name, any address.

> **This card allows about 7–8 uses a day.** If it starts refusing, that is usually the limit, not your setup. Wait a day or use a different plan.

8. Submit

### Step 7. What should happen

Within a few seconds you are back on your site and **Billing** shows:

```
Standard  $160 a month
Call minutes this month      0 of 3,500
Text replies this month      0 of 6,000
```

**That is Stage 1 passed.** The plan activated by itself, from Safepay's message to your server.

### If the plan did not switch on

| What you see | What it means | Fix |
|---|---|---|
| Payment succeeded, Billing still says "No plan" | The webhook is not reaching you | Re-check Step 4's URL character by character |
| Checkout page says "error loading your checkout experience" | Keys swapped, or keys from the live account | Re-do Steps 2 and 3 |
| Nothing happens when you click the plan | The service was asleep and timed out | Reload the page and try again |
| "Your payment could not be verified" | `SAFEPAY_WEBHOOK_SECRET` does not match | Copy it again from the Webhooks tab |

**Check the log:** Render → your service → **Logs**. Search for `safepay`. The server says in plain words what it received and what it did with it.

---

# PART 2P — SETTING UP PADDLE (this replaces Safepay)

Safepay refused the account, so **Paddle** is the merchant of record now. Paddle is not a payment gateway like Safepay — it is the legal **reseller** of your product. It charges your customer, pays the sales tax and VAT in their country, and pays you out. Your customer's card statement will say Paddle, not your business name. That is normal and it is written into your Terms.

Everything above the payment provider is unchanged. A plan still covers one AI employee, a payment made for a named employee still lands on that employee, your webhook is still the authority. Only the company charging the card is different.

## Before you can take a single payment

Paddle reviews your website before approving the account, so do these in order.

### Step 1 — fill in your legal name

Open `website/js/site-config.js` and set:

```js
companyLegalName: 'Your Registered Business Name',
companyJurisdiction: 'Pakistan',
companyAddress: ', Karachi, Pakistan',   // optional, but helps the review
```

**This is the one thing nobody else can do for you.** It was `'Hire Alien, Inc.'` — a placeholder that reads like a real registered company, which is the dangerous kind, because it goes into your Terms and your Terms are the page Paddle's reviewer reads.

If you have no registered company, apply to Paddle as a **sole trader** and put your own legal name here. Paddle does not require business verification for individuals or sole traders — only identity verification.

Your server now prints a warning at every boot until this is set. The app works fine without it; the application does not.

### Step 2 — sign up and submit your domain

1. Create an account at **paddle.com**. It is free and commits you to nothing.
2. In the Paddle dashboard go to **My account → Settings → Website approval** and add `www.hirealien.com`.
3. Paddle gives you a code to add as a **TXT record** in your DNS (wherever your domain is managed). That proves you own it.

Paddle checks three things in this phase: **domain review**, **business verification** (skipped for sole traders) and **identity verification**. It takes a few days and cannot be skipped.

Your site already has what domain review looks for — pricing page, Terms, Refund Policy, Privacy Policy in the footer, a contact address, HTTPS. The Refund Policy was added for this; it is at `/refunds.html`.

### Step 3 — ask about the phone side before you build

Paddle's Acceptable Use Policy lists **"Phone services"** as prohibited under *Advertising and marketing*, next to telemarketing and SMS marketing. In that context it reads as aimed at telemarketing rather than at an AI receptionist — but you are provisioning real phone numbers, so get it in writing before relying on it. Use the support chat in the Paddle dashboard. The description to send is in your conversation; it covers the three points that matter: phone services, voice impersonation, and automated decisions about people.

## Setting up the catalogue

Paddle holds its own list of products and prices. Each of your plans needs a price in Paddle, and the server needs to know which is which.

### Step 4 — create one price per plan, and copy the PRICE id

> **Read this before you copy anything.** Paddle shows you two ids and they look alike. The one it puts at the top of the product page, in large type, is the **product** id and begins `pro_`. **It is not the one you want.** Paddle charges a *price*, never a product, because one product can carry several prices — monthly, yearly, other currencies.
>
> The id you need begins **`pri_`** and lives further down the same page, in the **Prices** table, on the row for the price itself.
>
> | What you see | Begins | Use it? |
> |---|---|---|
> | Product id, top of the product page | `pro_` | **No** |
> | Price id, in the Prices table below | `pri_` | **Yes** |
>
> Paste a `pro_` id and Paddle refuses the payment with a wall of schema text that never once mentions products. The site now checks the shape before calling Paddle and tells you plainly, but it is easier not to copy the wrong one.

In the Paddle dashboard, **Catalog → Products**, create a product (for example "Hire Alien — Standard") and give it a **recurring monthly price** matching your pricing page:

| Your plan | Monthly price | Environment variable |
|---|---|---|
| Basic | $89 | `PADDLE_PRICE_BASIC` |
| Standard | $160 | `PADDLE_PRICE_STANDARD` |
| Pro | $299 | `PADDLE_PRICE_PRO` |
| Max | $499 | `PADDLE_PRICE_MAX` |
| AI credit top-up | one-off | `PADDLE_PRICE_AI_CREDIT` |

Open each product, scroll to its **Prices** table, and copy the id beginning **`pri_`** from the price row — not the `pro_` id at the top of the page. Set each one in Render under the variable named in the table above.

**The prices in Paddle must match the prices on your pricing page.** Paddle's review checks this, and a customer who sees $160 and is charged $299 is a chargeback.

There is no fallback if a price is missing: a plan with no `PADDLE_PRICE_*` set refuses at the checkout with a message naming the variable to set. That is deliberate — the quiet version of that bug sells somebody the wrong plan.

### Step 5 — set the Default Payment Link (this one is not optional)

**Paddle hosts no payment page.** This is the single most surprising thing about it, and getting it wrong is what made the Pay button appear to do nothing.

When your server creates a transaction, Paddle hands back a `checkout.url`. That URL is **your own page** with `?_ptxn=txn_...` on the end. The payment form appears only because **Paddle.js, loaded on your page**, sees that parameter and opens an overlay. If the page it points at does not load Paddle.js, the customer is sent to a page that does nothing — which looks exactly like a broken button.

Your site now has that page: **`/checkout.html`**. It loads Paddle.js, opens the payment form for whatever transaction is named in the URL, and sends the customer back to billing when it is paid.

In the Paddle dashboard go to **Checkout → Checkout settings** and set:

```
Default payment link:   https://www.hirealien.com/checkout.html
```

Without it Paddle refuses to create a payment at all, with the error `transaction_default_checkout_url_not_set`. **This applies to the sandbox as well as to a live account** — Paddle's own documentation is explicit that you must set a default payment link before you can create transactions. (An earlier version of this manual said the sandbox was lenient about it. That was wrong, and I was wrong to write it.) The sandbox does not require the domain to be approved first; a live account does, under **My account → Settings → Website approval**.

### Step 6 — get your keys

In the Paddle dashboard, **Developer tools → Authentication**:

- **API key** (starts `pdl_live_apikey_` or `pdl_sdbx_apikey_`) → `PADDLE_API_KEY`
- **Client-side token** (starts `live_` or `test_`) → `PADDLE_CLIENT_TOKEN`

In **Developer tools → Notifications**, create a notification destination:

- URL: `https://www.hirealien.com/api/billing/paddle/webhook`
- Copy the **secret key** it gives you → `PADDLE_WEBHOOK_SECRET`
- Subscribe to these events, and only these:
  - `transaction.completed`
  - `subscription.created`
  - `subscription.activated`
  - `subscription.canceled`
  - `subscription.past_due`

### Step 7 — put them in Render

In your Render dashboard → your service → **Environment**:

```
PADDLE_API_KEY          pdl_live_apikey_........
PADDLE_WEBHOOK_SECRET   pdl_ntfset_........
PADDLE_CLIENT_TOKEN     live_........
PADDLE_ENVIRONMENT      production        (or: sandbox, while testing)
PADDLE_PRICE_BASIC      pri_........
PADDLE_PRICE_STANDARD   pri_........
PADDLE_PRICE_PRO        pri_........
PADDLE_PRICE_MAX        pri_........
PADDLE_PRICE_AI_CREDIT  pri_........
```

Then **leave the `SAFEPAY_*` variables empty**. The server prefers Paddle whenever Paddle is configured; Safepay is only used where it is the only one set up, so a deployment mid-switch keeps taking money instead of going dark on its customers.

Redeploy.

## The button that tells you what is wrong

Before you spend any time guessing, know that the site can check its own payment setup and tell you in plain words what is missing.

Sign in, open **Billing**, and press **"Why is Pay not working?"** at the bottom of the plans.

It checks every setting a payment needs — the API key, the client token, the webhook secret, which environment you are in, which company would take the money, and whether every plan has a Paddle price — and then **makes a real call to Paddle with your real key** and reports what Paddle said. A green tick means that part is fine. A red cross tells you which setting is wrong and what to do about it.

It never shows a key, a token or a secret, not even partially. It reports only whether each one is set.

The last line it checks is the important one: **"Paddle will actually open a payment"**. That one does not read a setting — it makes the same call to Paddle that pressing Pay makes, with the same keys and the same plan, and tells you what Paddle said. A test payment created this way is never paid for and costs nothing; pressing Pay creates one exactly like it.

If every line is green and Pay still does nothing, the fault is in the browser rather than the setup: open the developer console on the billing page (F12, then Console) and look for a red line.

## Testing it before real money

Set `PADDLE_ENVIRONMENT=sandbox` and use your Paddle **sandbox** keys, with sandbox prices. Paddle's sandbox takes test cards (`4242 4242 4242 4242`, any future expiry, any CVC) and fires real webhooks at your real server.

Then:

1. Sign up on your own site, create a second AI employee.
2. On the Billing page, press **Give it a plan** on that second employee and buy one.
3. Watch for three things:
   - you land back on the billing page and it says the plan is active;
   - **that employee's card** shows the plan, and the other employee's does not;
   - in Paddle → **Notifications → Logs**, the webhook shows `200`.

If the webhook shows anything other than 200, the log there gives the reason. The most common one is a mismatched `PADDLE_WEBHOOK_SECRET`.

## If pressing Pay seems to do nothing

| What you see | What it is |
|---|---|
| **Start here** | Press **"Why is Pay not working?"** on the billing page. It asks Paddle with your own keys and names the fault. Everything below is what it will tell you. |
| The page does not change at all | Your **Default payment link** is not `https://www.hirealien.com/checkout.html`. Paddle built the payment link from whatever is in that field, so the customer was sent somewhere that cannot open a payment form. Step 5. |
| You land on `/checkout.html` and it says *"The payment form could not load"* | `cdn.paddle.com` was blocked — usually an ad blocker or a network filter on your own machine. Try another browser. |
| You land there and it says *"Payments are not finished being set up"* | `PADDLE_CLIENT_TOKEN` is not set in Render. It is the token that starts `test_` or `live_`, not the API key. |
| The form opens and immediately refuses the transaction | The environment does not match the keys. Sandbox keys need `PADDLE_ENVIRONMENT=sandbox`; live keys need `production`. A sandbox transaction handed to the live checkout is simply rejected. |
| A red banner says a payment setting needs fixing | Read the second line of it — it names the setting and where to change it. This is a permanent fault, not a hiccup; trying again will not help. |
| The self-test says *Who takes the money: Safepay* | `PADDLE_API_KEY` is not set in Render, so the site fell back to the old Safepay keys still sitting there. Set the Paddle key, or delete the `SAFEPAY_*` ones. |
| The error mentions `price_id: Does not match pattern '^pri_...'` | You pasted a **product** id (`pro_...`) where a **price** id (`pri_...`) belongs. Paddle charges a price, not a product. Catalog → Products → open the product → **Prices** table → copy the `pri_` id from the price row. Step 4. |
| **Paddle replied 400: Invalid request.** | Paddle refuses a field that is set to nothing — it wants the field left out. A plan bought without first choosing an AI employee used to send one, and every such payment failed. Fixed in the code; if you see it again it means a price id belongs to the other environment (a sandbox `pri_...` against the live account, or the reverse). |
| The form opens blank, or tiny | A Content-Security-Policy problem. Your site already allows Paddle's hosts; if you have put anything else in front of it (Cloudflare, a proxy) that adds its own policy, it needs `cdn.paddle.com` for scripts and `buy.paddle.com` for frames. |

Whatever the symptom, open your browser's developer console on `/checkout.html` first — every one of these says what it is there, in a line beginning "Refused to…" or in the page's own message.

When all three work, switch the keys to live and set `PADDLE_ENVIRONMENT=production`.

## What changed in the code, in case you need to know

| | |
|---|---|
| `backend/paddle.js` | Creates the checkout, reads transactions back, maps plans to Paddle prices. Signature verification was already here and is unchanged. |
| `backend/billing/provider.js` | **New.** Decides who is taking the money. The plan routes ask this rather than naming a provider, so the next switch does not mean rewriting them again. |
| `backend/routes/billing.js` | The Paddle webhook now grants a **plan to an AI employee**. It used to add an account **seat** — that was written before plans belonged to employees, and is the pooled model that was removed two rounds ago. |
| `backend/routes/plans.js` | Asks the provider for a checkout and for a payment's status, instead of calling Safepay by name. |
| `backend/billing/provider.js`, `backend/routes/billing.js` | **The fault behind the second report.** Two places decided who takes the money and they disagreed: the plans routes preferred Paddle, the page's provider endpoint preferred Safepay. On your deployment — Paddle added, the old Safepay keys still in Render as this manual told you to leave them — the page was being sent to the company that had refused the account. The question is asked in one place now. |
| `backend/paddle.js` | "Set up" used to mean the API key **and** the webhook secret. That made a site with working payments and no notification destination yet count as having no payments at all, silently. Taking a payment needs the API key; believing what comes back needs the webhook secret; they are asked separately. Paddle's refusals are also translated into instructions now rather than logged and swallowed. |
| `backend/paddle.js` — nulls | **The fault behind the third report.** Paddle rejects a field set to `null`, and answers only "Invalid request." without naming it. Buying a plan without choosing an employee sent `agent_id: null`. Nothing now leaves for Paddle set to null — a field with no value is left out, which is what Paddle means by no value. Paddle's field-level complaints and its request id are also repeated now instead of discarded. |
| `website/billing.html`, `website/js/app.js` | A failed payment is announced in a red banner that stays on the page, not a message that fades after three seconds. The self-test button lives here too. |
| `website/checkout.html` | **New.** The page the Default Payment Link points at. It loads Paddle.js, opens the payment form for the transaction named in the URL, and returns the customer to billing when it is paid. Without this page there is nowhere for a Paddle payment to happen. |
| `backend/server.js` | The site's Content-Security-Policy now allows Paddle's hosts: its script from `cdn.paddle.com`, its payment form's frame from `buy.paddle.com` and `sandbox-buy.paddle.com`. A policy that does not name them blocks the form silently — nothing appears, and nothing is said. |
| `website/terms.html` | Names Paddle as the merchant of record, and Telnyx as the carrier. It said Safepay and Twilio. |
| `website/refunds.html` | **New.** Required by Paddle's domain review and linked from every page's footer. |

## Three things that would have gone wrong quietly

**The employee has to travel with the payment.** Paddle's `custom_data` is the only thing that survives the trip out to the checkout and back on every webhook, so the AI employee's id goes in it. Without that the money lands on the account, which is the pooled pot that took two rounds to remove. There is a test that fails if it stops being sent.

**A retry must not pay twice.** Paddle retries a webhook it did not get a clean answer to. Every grant is recorded against the event id, so a retry is recognised and acknowledged without granting anything again.

**A cancellation has to reach the employee.** When a business cancels at Paddle, Paddle stops collecting the money — so the AI employee comes off its plan and stops working. If that did not happen, the product would be free to anyone who cancelled.

---

# PART 3F — CONNECTING THROUGH FIWANO (Route 1)

**What you are proving:** a real business connects its own WhatsApp, Instagram or Messenger, a real customer messages it, and the AI answers — today, with no Meta app of your own.

> **Taking Route 2 instead?** Skip this part and go to **Part 3** below.
> **Taking Route 1?** Do this part, then skip Part 3's Steps 8–15 and rejoin the manual at **Part 4**.

### Step F1. Make a Fiwano account and get your key

1. Go to **https://fiwano.com** and create an account.
2. Subscribe to a plan. **Before you pay, ask them the slot question** from the decision section above: how many channel slots the plan includes, and what more cost. One business on WhatsApp and Instagram uses two.
3. Find your API key. A paid key begins `mip_live_`; a trial key may begin something else. Either is accepted — the product does not care about the prefix.

> **⚠️ A FREE TRIAL MAY NOT BE ENOUGH, and this is the single most likely reason Connect does not work.**
>
> Two things a trial often lacks:
> - **API access.** Fiwano's API is how this product talks to them. A trial that excludes it gives you a key that is real but refused on every call.
> - **Channel slots.** Each connected channel of each business occupies one. A trial may include none, in which case nothing can be connected even though the key is valid.
>
> **Ask Fiwano directly, before you spend time on setup: "does my plan include API access, and how many channel slots do I have?"** If the answer to either is no, Connect cannot work no matter what you paste — and the screen will now tell you exactly that rather than asking for the key again.

**Also ask them, in writing, for their Meta App ID or Tech Provider listing.** You are about to put your customers' conversations through them, and this is the one claim you cannot check yourself.

### Step F2. Put the key into Render

In Render → your service → **Environment**:

| Key | Value |
|---|---|
| `FIWANO_API_KEY` | the key starting `mip_live_` |

**That is the only setting you need.** Leave `FIWANO_API_BASE` unset unless Fiwano tells you otherwise, and set no Meta credentials at all — on this route there is nothing of Meta's to set.

Press **Save, rebuild, and deploy**. Wait for it to go live.

> **An earlier version of this manual said `PUBLIC_BACKEND_URL` had to be set as well. It no longer does.** The server now works out its own public address from the request — your browser reached it on that address a moment ago, which is better evidence than a value typed in weeks earlier. You can still set it, and it wins when you do, which is what you want for a custom domain like `www.hirealien.com`. Spaces or a trailing slash in it are tolerated.

#### If Connect asks for a key you have already pasted, or for a Meta app id

**Both were bugs, and both are fixed.** They are worth understanding because the advice you were given was wrong, and the screen now tells you the real reason.

**What was happening.** `/status` reported Fiwano as *available* no matter what Fiwano actually said — a refused key, a trial without API access, no subscription, all of them looked fine. So the dashboard went ahead, the connection failed, the page fell back to the direct Meta route, and *that* route's message asked you to set `FIWANO_API_KEY` or Meta credentials. Circular advice: paste the key you had already pasted. Earlier still, an unset `PUBLIC_BACKEND_URL` triggered the same fallback.

**What changed.** A key that does not work is no longer called available. Each failure now has its own words and its own fix, and **once a Fiwano key is present the screen never falls back to Meta** — a Fiwano problem is reported as a Fiwano problem.

**What you will now see, and what each one means:**

| The screen says | What is actually wrong | What to do |
|---|---|---|
| *Fiwano refused this key: …* | The key is reaching Fiwano and being rejected, **or your plan has no API access** | Re-copy the key whole from fiwano.com, then **redeploy** — a key saved without a redeploy is not picked up. If it persists, ask Fiwano whether your plan includes API access. |
| *…has no free channel slots left* | The key works and the plan is live, but every slot is in use | Disconnect a channel you are not using, or add slots on fiwano.com. |
| *Your Fiwano subscription is expired* | The key works; the plan has lapsed | Renew it on fiwano.com. |
| *plan details could not be read* | Fiwano answered in a shape this version does not recognise | **Nothing. Connecting still works** — Fiwano decides if a slot is missing. |
| *accepted the key but … no active subscription* | The key is fine; there is no live plan | Start or renew the plan on fiwano.com. |
| *This platform has no Fiwano key* | **The server genuinely cannot see the variable** | Check it is named exactly `FIWANO_API_KEY` on the right Render service, then **Save, rebuild and deploy**. Adding a variable without redeploying does nothing. |
| *could not work out its own public address* | Only on an unusual host | Set `PUBLIC_BACKEND_URL` to your site's address. |

> **A note on the slot numbers.** The screen shows what Fiwano reports per channel type. **Your plan's overall limit may be lower than those numbers suggest** — a Starter plan showing one slot against WhatsApp, Instagram and Messenger usually means one channel in total, not three. Fiwano is the authority on this: if you try to connect one too many, they refuse it and the screen says so. Ask them what your plan's total is if it matters to your pricing.
>
> **This check can only ever warn you — it will never stop you connecting.** If Fiwano's reply cannot be read, the product carries on and lets Fiwano decide. An earlier version did the opposite, and it refused a paid Starter plan: the reply was read as if each channel's slot figure were a plain number, when Fiwano sends an object, and the arithmetic turned a real plan into zero. That is fixed, and the rule that prevents its like — never block on a reply we did not understand — is now held in place by tests.

#### If Fiwano answers with "Field required" or names a field you have never heard of

**That was a bug in this product, and the class of bug is now closed.** You would have seen something like:

```
Fiwano refused that: [{"type":"missing","loc":["body","uri_pattern"],
"msg":"Field required", ...}]
```

Fiwano is saying our request was missing a field **it** requires. Nothing was wrong with your account, your key or your plan.

**Why it happened three times.** Three of Fiwano's field names were guessed rather than read from their published specification: their subscription reply was read as if it held plain numbers where it holds objects (which reported your paid Starter plan as empty), a `plan` field was invented where theirs is `tier` (hence "(current plan)"), and the redirect endpoint was sent `redirect_uri` where their schema requires `uri_pattern`. **The test mocks had been written from the same guesses, so they agreed with the bugs** — the whole suite passed while your live deployment failed. That is the part that mattered.

**What closes it.** Fiwano's published schema is now held in the test suite as data, transcribed from their OpenAPI document, and **every request this product sends is validated against it**: required fields present, no invented fields, correct types, and their documented limits (a 500-character redirect, a 64-character webhook secret, a 100-character recipient). A missing, misspelled or invented field now fails a test here instead of failing at your customer. A further test refuses to let a new Fiwano call be added without a schema entry, so nothing can go unchecked again.

If you ever do see a message like this, it means Fiwano has changed their API. Send me the exact text — it names the field, which is all I need.

#### If connecting ends with "This connection link has expired or was already used"

**That was a bug in this product, and it is fixed.** It happened on all three channels, *after* the customer had already approved on Meta — so every approval was wasted.

The cause: the returning customer was matched by a `session_id` query parameter. Fiwano's documentation is explicit that they do **not** send one. They send `code`, `status` and `channel_type`, and they preserve a `state` value that **we** put on the return address. The key therefore never arrived, and every return looked like an expired link. The return address now carries our own `state` nonce, which is what their documentation specifies.

You will still see this message in the one case it really describes: a setup link is good for a few minutes only. If you start Connect, walk away, and come back later, press Connect again and finish in one go.

#### If Connect fails for a reason Fiwano gives

Fiwano defines four failures, and each needs a different action. They now get their own explanation instead of one flat error:

| Fiwano says | What to do |
|---|---|
| `access_denied` | The permission screen was cancelled or a permission was declined. Press Connect again and accept everything Meta asks for. |
| `slot_occupied` | A **different** Meta account already holds this slot. Connect that same account, or free the slot in Fiwano first. |
| `session_expired` | It took longer than the setup link allows. Press Connect again and finish without pausing. |
| `setup_failed` | Meta offered no account this could connect to. See the Instagram and Messenger requirements below. |

#### ⚠️ WhatsApp: "Limit Reached For The Number Of Businesses" (error 1690114)

**This one is not a fault in this product, and nothing in the software can fix it.** It is Meta refusing to create another Business Portfolio on your Meta account.

WhatsApp's signup creates a **new Meta Business Portfolio** for the business unless you pick an existing one. Meta caps how many you can create, and repeated test connections each try to create another — which is the usual way people hit it.

**Meta's own documented fixes**, in the order to try them:

1. **Pick an existing Business Portfolio instead of creating one.** In the signup popup, when it offers to create a business, choose the existing portfolio. This is the fix in almost every case, and it is instant.
2. **Delete a Business Portfolio you are not using.** Go to **business.facebook.com → Business Settings → Business Info → Permanently Delete Business**. Meta's error documentation names this as the resolution for 1690114. Check first that nothing live depends on it.
3. **Wait.** The message says "at this time" — the cap is not necessarily permanent, but Meta does not publish a reset period, so do not rely on this.

Meta does **not** list business verification as a fix for this particular limit, so do not start verification expecting it to help.

> **While you are testing, connect and disconnect the SAME business rather than creating new ones.** That avoids this limit entirely, and this product now handles a reconnection correctly (see below).

#### Instagram and Messenger: three requirements, and one that is easy to miss

From Fiwano's own documentation. The first two cause `setup_failed`; the third lets a channel connect and then silently fail to reply.

1. **The account must belong to a Meta Business Portfolio.** For Instagram, a **Business or Creator** account linked to a Facebook Page owned by that portfolio.
2. **You must sign in as a full admin** of both the portfolio and the account. Without full admin rights, the option is greyed out in the popup and nothing can be selected.
3. **Fiwano must be the Default routing app.** Any other app's *"Take control of conversations"* must be turned off or disconnected — and **nobody should be working those chats from Meta Business Suite, the Page inbox, or Meta AI.** If that is not set, messages still arrive but **replies fail**. Check this before you hand the channel to a business, because it looks exactly like the AI ignoring customers.

#### Reconnecting a business that was connected before

Fiwano returns the existing channel and **keeps the webhook secret it already had**. Storing a fresh one would have meant every message from that business failing verification — arriving, being discarded as unproven, and nobody answering. Silent and total, and it would have hit on any reconnection.

This now resets the secret through Fiwano's documented update call, so your copy is the one in force. If that reset ever fails, you are told plainly to disconnect the channel inside Fiwano and press Connect again — rather than being left with a channel that looks connected and answers nobody.

#### If a channel says "Connected" at the end of setup but the page still shows "Not connected"

**That was a bug, and it is fixed.** The deploy page read one store and the Fiwano route wrote to another — the OAuth route creates a *connection record*, while the Fiwano route and the paste-your-credentials route create a *channel binding*. Both are real and both work; the page only ever looked at the first. So a working channel showed as not connected, which is indistinguishable from a failed setup — and reconnecting costs a Fiwano slot.

The page now reads both, and says which route carried the channel.

#### ⚠️ If a customer messages and the AI never answers

**This is the most common cause of silence, and it is not a channel problem.** Your AI employee runs on **your own computer** and reaches this site through a connection it opens outward. While that connection is down, every channel can be perfectly connected — showing in Fiwano, showing connected here — and still answer nobody.

The deploy page now shows a **red banner** at the top whenever your AI employee is not reachable, including the time a customer went unanswered. Previously this was recorded only in the channel's activity log, where nobody thinks to look. If you see that banner, no amount of channel setup will help until it is green.

**Work through these in order:**

1. **Is the app actually running?** Open the Hire Alien app on the computer where it lives, choose the AI employee in the sidebar, and press **Start**. That is the only button you need — there is no separate "go live" step, and the app opens anything else it needs by itself.
2. **Is it pointing at the right address?** The banner shows the address the app should be calling. The app saved that address in its settings file when you added the AI employee, so **if this site has moved since** — a new Render URL, or you added your own domain — the app is still calling the old one. It looks perfectly "Started" on your screen while being unreachable here.

   **To re-point it:** on the website press **Download settings**. Then in the app, open that AI employee, press **Remove this agent from Hire Alien**, press **Add an agent** in the sidebar, and pick the file you just downloaded. *(Adding it again without removing it first is refused — the app says it is already imported. Removing deletes only the app's settings file: your documents folder and past conversations are untouched.)*
3. **Is the computer awake?** A sleeping or closed laptop is an AI employee that is not there. For a real paying customer, that computer has to stay on.
4. **Is your Render service asleep?** On the free tier it sleeps after 15 minutes and takes about a minute to wake. Fiwano waits 5 seconds, then retries — so the first message after a quiet spell may be delayed by several minutes, or lost. **This alone is a reason not to put a paying customer on the free tier.**
5. **Instagram and Messenger only:** check Fiwano is the **Default routing app** (see above). If it is not, messages arrive and replies fail — which looks exactly like the AI ignoring people.

#### ⚠️ If Fiwano's event log shows HTTP 307 (or any 3xx) and "Dropped after 8 attempts"

**This was a real fault and it lost every customer message. It is fixed, and there is one setting you should add to make certain it never returns.**

Fiwano's log looked like this:

```
could not deliver to https://hirealien.com/api/channels/fiwano/webhook
HTTP 307 — Dropped after 8 attempts
```

**What it means.** Your site answers properly on **one** address — `https://www.hirealien.com` — and your host redirects the bare `hirealien.com` to it with a 307. **Fiwano does not follow redirects, and it is right not to:** following one on a signed message would mean re-sending the message and its signature to a different address. So every delivery bounced, was retried for about twelve minutes, and was dropped.

Your channels looked perfectly connected throughout, because they were. Only the delivery address was wrong.

**Why it happened.** The address is worked out from whichever host your browser was using when you pressed Connect. You were on the bare domain, so the bare domain is what Fiwano was given. Deriving it removed a setting nobody could get right — but deriving an address that redirects is worse than useless.

**What changed.** Before any address is given to Fiwano it is now **tested**: if it answers with a redirect, the redirect's own target is used instead. And **a channel already pointed at a redirecting address is corrected automatically** — just open the Channels page once and it is re-pointed through Fiwano's own update call. You do not need to reconnect, which matters because reconnecting costs a subscription slot.

**✅ Do this anyway — it is one line and it removes all guessing.** In Render → Environment, add:

| Key | Value |
|---|---|
| `PUBLIC_BACKEND_URL` | `https://www.hirealien.com` |

Use the address your site actually serves on, with no trailing slash. When this is set it always wins, so nothing is ever derived from a browser's host again. Save, rebuild and deploy.

> **How to confirm it worked.** After deploying, open the Channels page, then look at your Fiwano event log. New deliveries should show 200, not 307. If you want to force a test, message the account from an ordinary phone.

#### If "Why no reply?" talks about Meta app tokens and App Review on a Fiwano channel

**That was wrong and is fixed.** The check was the one written for a Meta app of your own, and on a Fiwano channel its advice was actively harmful — it reported *"This channel has no saved access token… disconnect the channel and connect it again"*. On this route there is **no token of ours by design**, Fiwano holds the Meta credential, and reconnecting would have spent another paid slot to fix nothing. It also explained Meta's Standard Access and App Review rules, which **do not apply at all** when the app in use is Fiwano's already-approved one.

A Fiwano channel now gets its own check, which looks at what can actually stop a message on this route: whether the delivery address redirects, whether Fiwano still holds the channel, whether your AI employee is reachable, and — for Instagram and Messenger — the Default routing app requirement. It also says plainly that no App Review is needed.

#### ⚠️ If the call connects but there is only SILENCE, then it ends after a few seconds

This is a **different** fault from the application-error announcement above. Here the call gets through and is answered — so Telnyx did receive its instructions — and then no audio flows and the line drops. **Three causes, and all three are now checked.** Press **"Why no answer?"** on the Phone channel and it will name whichever applies.

**Cause 0 — OpenAI refused the voice connection. This was the real one, and it is fixed in this version.**

A phone call has three hops, not one:

| Hop | What happens | What a failure sounds like |
|---|---|---|
| Caller → Telnyx | the phone rings and is answered | an announcement, or nothing |
| Telnyx → this server | the audio socket opens | silence, then the line drops |
| This server → OpenAI | the AI joins the call | **silence, then the line drops** |

The last two sound identical from the handset, which is why this took several attempts to find. The call **picking up was never evidence that the AI connected** — Telnyx answers the call itself, and only afterwards do we reach the model.

What was wrong: the connection to OpenAI's voice model sent a header, `OpenAI-Beta: realtime=v1`, that reached the old beta interface. **OpenAI switched that interface off in May 2026**, and their documentation now says in as many words: *"Remove the `OpenAI-Beta: realtime=v1` header when calling the GA interface."* With it still attached, OpenAI refused the connection at the handshake — before a single byte of audio moved. Every call answered, sat in silence, and dropped.

It is removed, and the session is now sent in the shape the current API defines (`session.type`, audio formats as objects, `audio/pcmu` for the G.711 audio both carriers send). The model name is current too: the old `gpt-4o-realtime-preview` names were withdrawn at the same time, and asking for a withdrawn model is a 404 that sounds exactly the same. If the first model name is unavailable on your account, the next is tried rather than the call being dropped.

> **Why no test caught this.** Every voice test mocked OpenAI with a plain WebSocket server, and a plain server accepts whatever headers you send it — so the mock was more permissive than the real thing and agreed with the bug. The mock now **refuses what OpenAI refuses**: the beta header, a withdrawn model, and the old flat audio fields. Remove the fix and those tests fail, including the two that check audio actually reaches the caller.

**You can now check this without calling.** "Why no answer?" opens a real connection to OpenAI, holds it for a moment and hangs up, then tells you in plain words whether a call would be answered. Nothing is billed, because billing starts with audio and none is sent. If OpenAI refuses, the most common reason by far is **an account with no payment on it** — the Realtime API needs at least one, even when you have free credit — and the check says so rather than showing a status code.

**Cause 1 — `TELNYX_PUBLIC_KEY` is not set. This is the most likely one.**

Telnyx signs every call webhook. Without its public key this server **cannot tell a real call from a forged one, so it refuses them all** — correctly, because otherwise anyone who found the address could place calls on a business's account and speak in its name. But the refusal is an HTTP 403 and a line in a server log, so from the outside the number simply does not work.

**Fix:** Telnyx portal → **Account → Keys** → copy the **Public Key**. In Render add:

| Key | Value |
|---|---|
| `TELNYX_PUBLIC_KEY` | the public key from Account → Keys |

Save, rebuild and deploy. Nothing else about your setup needs to change.

**Cause 2 — the audio address was built from the wrong setting. Fixed in this version.**

The call's audio travels over a WebSocket, whose address was built straight from `PUBLIC_BACKEND_URL`, while the instruction address had already been fixed to resolve through your host's redirect. So on a site that answers on `www` while the bare domain redirects to it, Telnyx was handed **a working address for the instructions and a redirecting address for the audio**. A WebSocket cannot follow a redirect, so the stream never opened, there was nothing holding the call, and the line dropped after a few seconds of silence.

The audio address is now taken from **the request Telnyx just made** — which is proof rather than configuration, since Telnyx reached us on it a moment earlier. Nothing for you to set.

> **Why the fix deliberately does no checking.** Telnyx allows about **two seconds** to answer a call. Probing an address over the network inside that window would spend the budget and cause the very silence it was meant to prevent, so the address is read from the request's own headers — which costs nothing.

**If both are right and it is still silent**, the remaining causes are, in order of likelihood:

1. **Your AI employee is not running.** The call is answered and then has nobody to talk to. Open the app on that computer, select the AI employee, press **Start**. The check reports this.
2. **The free-tier cold start.** See the box below — this is why your own test call often fails.
3. **No AI is connected to the account.** In that case the caller hears a short spoken message rather than silence, so you would know.

#### ⚠️ If you call the number and hear "an application error has occurred"

**That announcement is Telnyx's, not ours**, and it is almost always the same fault that silenced your Meta channels: **an address that redirects.**

Telnyx fetches the instructions for every incoming call from an address on its TeXML application. If it does not get a valid TeXML document back, it plays *"We are sorry. An application error has occurred. Goodbye!"* and hangs up. **Telnyx does not follow redirects** — so if that address 307-redirects, as the bare `hirealien.com` does to `www.hirealien.com`, it never receives any instructions and every single call fails. Nothing on any screen said so, which is the part that was unforgivable.

**What changed.** The address is now resolved through its redirect before Telnyx is given it, exactly as it is for Fiwano. **And a number you already bought is re-pointed automatically** — that is a free configuration change at Telnyx, not another purchase. The Phone channel now has a **"Why no answer?"** button that runs a real check and names the cause.

**The one setting that removes all of this:** set `PUBLIC_BACKEND_URL` to `https://www.hirealien.com` — the address your site actually serves on — as described above. It is used for both calls and messages.

**What the check tells you, and what each answer means:**

| It says | What is wrong |
|---|---|
| *The address Telnyx uses redirects* | The blocker above. Set `PUBLIC_BACKEND_URL` to the non-redirecting address and redeploy. |
| *Telnyx can reach this site for call instructions* | Good. A refusal shown here is **correct** — an unsigned test request is not a real call, and being refused proves the address reaches us. |
| *The number has been re-pointed* | It was aimed at an old address and has been corrected. Call again. |
| *Your AI employee is not connected* | The call would be answered with nobody to talk to. Open the app and press **Start**. |
| *A sleeping free-tier site cannot answer the first call* | Not a fault. See below — and it is the single most likely reason your own test call fails. |

> **⚠️ Read this before you test a call on the free plan.** Telnyx waits about **two seconds** for call instructions. A Render free-tier site sleeps after 15 minutes and takes about **a minute** to wake. So **the first call after any quiet spell fails even when everything is perfect** — and you will hear the same application-error announcement, for a completely different reason.
>
> **To test properly:** open your site in a browser, wait for it to finish loading, then call within 15 minutes. **Before a real customer ever calls, move to a paid Render plan.** This is not something the software can work around.

#### ⚠️ "(#131031) Business Account locked" — and the good news hiding inside it

**Read this first: if you saw that error, your product worked.** A real customer messaged from an ordinary phone, your AI read your documents, wrote an answer, and sent it. Every part of the chain this manual describes did its job. Meta then refused to *deliver* it, for a reason that has nothing to do with this software, Fiwano, or your setup.

**What the error means.** Meta has locked that business's WhatsApp account. Per Meta's own documentation it has two causes, and Meta does not tell you which:

1. **An enforcement action** — spam or unsolicited messages, a high rate of blocks and reports, prohibited content, or a business identity Meta considers misleading.
2. **Meta cannot verify the business's details** — inconsistent business information across the Meta portfolio, the WhatsApp account and the number's profile; business verification pending or rejected; or incomplete payment or tax details.

**It cannot be fixed by retrying, reconnecting, or buying anything.** Reconnecting would also cost you a Fiwano slot for nothing.

**What to do, in order:**

1. **Look at Account Quality.** business.facebook.com → your business → **Account Quality**, and select the WhatsApp account. A clean page does not rule out a lock — the restriction can be invisible there.
2. **If a violation is listed, appeal it.** In WhatsApp Manager select the account → **View details in Business Support Home** → select the violation → **Request review**. Explain plainly how customers opted in to being messaged. It usually takes **24–48 hours**, and the outcome is either Reversed or Unchanged.
3. **If nothing is listed**, check **Business Manager → Business info** — legal name, address, phone, website and category should match everywhere — and **Security Centre → Business verification**. Then open a case through Business Support Home.
4. **Do not appeal repeatedly without changing anything.** Meta rejects those.

> **One likely contributing factor, given what came before.** You hit *"Limit Reached For The Number Of Businesses"* earlier, which happens when repeated connection attempts each try to create a new Business Portfolio. A pattern of repeated portfolio creation and reconnection on a new account is exactly the kind of thing Meta's automated checks act on. From here, **connect and disconnect the same business** rather than creating new ones, and keep the business details identical everywhere.

**What changed in the product because of this.** Two things were wrong on our side — not the lock, but what you were told about it:

- **We had only asked Fiwano for `message.received`.** A delivery Meta refuses *after* accepting the send arrives as `message.failed`, which we were not subscribed to. So this was invisible here: the reply looked sent and the customer simply never heard back. We now subscribe to it, and **a channel connected before this change is updated automatically** when you open the Channels page. (We still do not subscribe to `sent`, `delivered` or `read` — they need no action and would bury the failures that do.)
- **Meta's sentence was repeated back at you.** "Business account has been locked" tells an owner nothing about whether to wait, retry, reconnect or appeal. Meta's common send failures are now translated into what happened, why, and what to do — with the code kept so you can search it. **Press "Why no reply?" on the channel** for the full explanation; the activity log carries the short version.

| Meta says | What it really means |
|---|---|
| `131031` Business Account locked | The above. Appeal via Account Quality. |
| `131047` Message undeliverable | **Nothing is broken.** More than 24 hours passed since the customer wrote (7 days from a click-to-message ad). They can message again to reopen it. |
| `131026` Message undeliverable | That number may not have WhatsApp, or may have blocked the business. |
| `131042` | A billing problem on the Meta account. Fix the payment method. |
| `133010` | The number was never fully registered with Meta. |
| `10` Permission denied | Instagram/Messenger only: Fiwano is not the **Default routing app**. Messages arrive, replies fail. |

**To check the server is seeing the key you think it is**, the status reply includes a safe fingerprint — the prefix, the length and the last four characters, never the key itself. Match those against fiwano.com. It also flags the two invisible paste faults: **surrounding spaces** and **quotation marks**, both of which are now stripped automatically rather than breaking the key.

### Step F3. Check it is switched on

Open your dashboard, go to **Deploy an agent → Channels**. Nothing visible changes — that is correct. The check is this: press **Connect** on WhatsApp.

- If the page opens **Meta's own permission screen**, Fiwano is working.
- If it asks you for a Meta App ID, the key did not take. Check for a typo and that the deploy finished.

### Step F4. Connect a real business and test it properly

1. Press **Connect** on WhatsApp (or Instagram, or Messenger).
2. Meta's permission screen opens. Sign in as the business and approve.
3. You land back on a page that says **Channel connected**.
4. **Now message that account from an ordinary phone — any phone, not a tester account.**

**A reply should come back within a few seconds.**

This is the difference that matters. On Route 2, that message from an ordinary phone is dropped by Meta before it reaches you until App Review is granted. On Route 1 it arrives, because the app it is going through is already approved.

### Step F5. If no reply comes back

Open **Channels → the channel → Activity**. Every outcome is recorded there, with the reason in plain words. The ones you might see:

| What it says | What it means | What to do |
|---|---|---|
| *your AI employee was not running* | the desktop app is closed or the computer is asleep | open the app on that computer |
| *could not be proved genuine* | a message arrived that was not signed correctly | if this appears repeatedly, disconnect and connect again |
| *only allows a free reply within 24 hours* | Meta's rule, not a fault | the customer must message again |
| *no free slot* | your Fiwano plan is full | buy more slots |
| *no longer connected at Fiwano* | the business revoked permission on Meta, or the subscription lapsed | press Connect again |
| **nothing at all** | the message never reached this server | check your Render service is awake (free tier sleeps after 15 minutes), then that the channel still shows as connected |

### Step F6. Before the first paying business — the two things you owe them

1. **Add Fiwano to your privacy policy.** One line naming them as a processor of message data is enough, but it has to be there.
2. **Decide what happens if Fiwano stops.** Every customer's channels are behind them. Doing the Meta paperwork in the background is the answer, and the direct route is already built and tested — you would set `META_APP_ID` and the rest, and new connections would go direct.

### What Fiwano does NOT cover

- **Phone calls.** Those are Telnyx, and unchanged. Part 5.
- **Your website widget.** Unchanged. (Telegram and WooCommerce adapters exist but are not offered by the product — see Part 3.)
- **Meta's own charges.** Meta bills per conversation whichever route you take. Fiwano's subscription is on top of that, not instead of it.

---

# PART 3 — STAGE 2: TEST THE CHANNELS (Meta, Route 2)

**What you are proving:** a business can connect its own WhatsApp, Instagram and Messenger, and the AI answers real messages there.

> **Using Fiwano (Route 1)? Skip Steps 8–15 of this part.** You do not need a Meta app. The rest of the manual is the same for both routes. This part is kept in full because you will likely want the direct route eventually — and because everything in it still works.

> **Start Step 8 today even if you are not ready to test.** Meta's review takes days to weeks and nothing else waits on it.

---

## ⚠️ READ THIS BEFORE YOU TEST FROM ANOTHER ACCOUNT

**If you message your connected account from a second personal account and no reply comes back, the message never reached this server. Meta did not send it. Nothing in this software can fix that, and this is almost certainly what has been happening.**

Meta's own Messenger Platform documentation says it plainly:

> *"Standard Access delivers notifications only from people with a role on your app, such as admins, developers, and testers."*

Receiving messages from **ordinary customers** requires **Advanced Access**, which requires **App Review**.

Until your app has been reviewed, it has Standard Access. That means:

| Who messages your business | Does Meta deliver it? |
|---|---|
| You, from the account that owns the app | Yes |
| An account you added as **Admin, Developer or Tester** | Yes |
| **Any other personal account** | **No. Silently.** |

A second personal account is not on that list. Meta drops the message before it ever leaves their servers, so:

- nothing arrives here,
- nothing appears in the integration log — because there is nothing to log,
- and the dashboard correctly keeps saying **Connected**, because the connection is fine.

That combination is why this looked like a bug on our side for so long. It was not. There was no message to answer.

### To test it RIGHT NOW (five minutes)

1. Go to **https://developers.facebook.com/apps** and open your app
2. In the left menu, open **App Roles** → **Roles**
3. Click **Add People** → choose **Tester**
4. Enter the second account you want to test from → **Add**
5. **Log in as that second account** and go to **https://developers.facebook.com/requests** — accept the invitation. *This step is required. An invitation that has not been accepted does nothing.*
6. Now message the business from that account. The reply will come.

---

## THE REAL ANSWER: App Review, once, and then every customer works

**You cannot add your customers' customers as testers, and you should not try.** Testers exist so *you* can test. The product requires **Advanced Access**, and Advanced Access requires **App Review**.

The important thing — and the reason this is worth doing properly rather than dreading — is that **you do this once, for your app, not once per customer.** After approval:

- any business can connect their own Page, Instagram or WhatsApp number through the normal Connect button,
- **anybody at all** can message that business,
- and their AI answers.

Nothing per-customer. No testers. No invitations. The connect flow you already have is the whole onboarding.

### What Meta requires, in the order you should do it

**1. Business Verification** — this is the long pole; start it today.

Meta's documentation is explicit that verification applies "if your app is used by people without a Role on the app", which is exactly your product. You will need your registered business name, address, and a document proving both (certificate of incorporation, tax registration, or a utility bill in the business name).

**Business Manager** → **Business Settings** → **Security Centre** → **Start Verification**.

**2. Switch the app to Live mode** — the toggle at the top of the app dashboard. In Development mode the app serves nobody but your own roles.

**3. Fill in the app's basic settings.** App Review is refused outright without these, and three of them are URLs you now have:

| Setting | What to put |
|---|---|
| Privacy Policy URL | `https://www.hirealien.com/privacy.html` |
| Terms of Service URL | `https://www.hirealien.com/terms.html` |
| **Data Deletion Request URL** | `https://www.hirealien.com/api/meta/data-deletion` |
| **Deauthorize Callback URL** | `https://www.hirealien.com/api/meta/deauthorize` |
| App Icon | 1024×1024, no transparency |
| Category | Business and Pages |

> **Those two callback endpoints did not exist before this version.** Meta will not review an app that cannot answer them, so a submission would have been refused. They are built, signature-verified, and tested — including tests that try to forge them, because they disconnect channels and delete conversations and are protected by nothing but that signature. There is also a page at `/data-deletion.html` where a person can check a request using the code Meta gives them.

**4. Request Advanced Access** for the permissions you actually use.

**App Review** → **Permissions and Features**, then **Request Advanced Access** on:

| Channel | Permissions |
|---|---|
| Messenger | `pages_messaging`, `pages_manage_metadata`, `pages_show_list`, `pages_read_engagement` |
| Instagram | `instagram_basic`, `instagram_manage_messages` |
| WhatsApp | `whatsapp_business_messaging`, `whatsapp_business_management` |
| All three | `business_management` |

`business_management` is a **dependency** of `pages_messaging`, `pages_show_list` and `instagram_manage_messages`. Meta's own documentation says to call it out in the submission. **It was missing from the Messenger and Instagram login requests in previous versions and is now included** — see the box below, because that bug has a nasty shape.

**5. Record a screencast.** This is where most submissions fail. Meta wants to see a *real user journey*, not your admin panel:

1. Start logged out, on `www.hirealien.com`
2. Sign up as a new business
3. Press Connect on Messenger (or Instagram), and go through the real Facebook permission screen
4. Show the channel reporting Connected
5. **Send a message from a different account and show the AI's reply arriving**
6. Show where the business reads that conversation

Narrate what each permission is for as you use it. Submit with test credentials for a working account.

**6. Expect days to weeks,** and expect at least one rejection. The usual reasons are a screencast that does not show the permission in use, missing business verification, or a privacy policy that does not mention what you do with message data.

> ### The scope bug that works for you and fails for your first customer
>
> `business_management` was requested for WhatsApp but not for Messenger or Instagram. This is the most deceptive class of bug in the whole system, so it is worth understanding:
>
> When the person connecting is **an admin of your Meta app** — which is you, every single time you tested — Meta does not enforce the dependency. When the person connecting is **not** an admin of your app — which is every real customer, always — it is enforced.
>
> So it worked perfectly in every test you ever ran, and would have failed for the first business that paid you. It is fixed, and there is a test that reads the live source and fails if any channel ever loses it again.

### WhatsApp has one extra requirement the other two do not

To onboard *other businesses'* WhatsApp numbers, Meta requires you to be a **Tech Provider** or **Solution Partner**. Messenger and Instagram have no equivalent — App Review alone is enough for those.

Apply at **https://business.whatsapp.com/partners/become-a-partner**. If that approval is slow, launch Messenger, Instagram and the website chat first, and add WhatsApp when it comes through. Nothing in the product depends on the channels arriving together.

> You are **not** affected by the Embedded Signup v2/v3 deprecation of 15 October 2026. That applies to the JavaScript SDK signup flow, and your WhatsApp connection uses server-side Facebook Login for Business with a `config_id`, which is not versioned that way.

### Until approval comes through, you can still sell

These work with no App Review at all, and they are a real product on their own:

- **Website chat** — your own widget on the customer's own site. No Meta, no review, no waiting.
- **Telephone** — your Telnyx numbers. Nothing to do with Meta.

Several businesses would be happy with a phone-answering AI and a website chat. That is revenue while the review runs, and it de-risks the launch: if Meta is slow, you are still trading.

> **An earlier version of this manual also listed Telegram here. That was wrong and has been corrected.** A Telegram adapter is written and works, but the product does not offer it: it is not on the Connect screen, and the server refuses it. Nothing about Telegram is sellable today. If you want it, say so — switching it on is a one-line change plus a tile on the Connect screen, and it genuinely needs no review. The same is true of WooCommerce.

### Instagram has two more requirements, both easy to miss

1. The account must be a **Professional** account **connected to a Facebook Page**.
2. **"Allow Access to Messages" must be switched on**, and it is **off by default**:

   Instagram app → **Settings** → **Messages and story replies** → **Message controls** → **Connected Tools** → **Allow Access to Messages**

   With this off, Instagram forwards nothing at all, no matter how correct everything else is.

### The button that tells you which of these it is

On the agent's **Channels** page, each connected Meta channel now has a **"Why no reply?"** button. It asks Meta directly and reports:

- whether the saved token is still valid, and when it expires
- whether the token actually carries the messaging permission (a permission granted in the dashboard but never re-authorised is **not** on the token — this looks completely healthy and does not work)
- whether your app is subscribed to the **`messages`** webhook field
- whether Meta is delivering to **this** server or to an old address
- whether the account is still subscribed to your app
- and the access-level requirement above, every time, because it is the one thing no check can detect

Press it before you spend another evening testing.

---

### What you need before you start

- A **Facebook account** (your own is fine)
- A **Facebook Page** for a test business — free to create at https://facebook.com/pages/create
- For Instagram: an Instagram account switched to **Professional** and linked to that Page
- For WhatsApp: a phone number **not already on WhatsApp**

### Step 8. Create the Meta app

**Why:** your customers authorise *your app* to answer messages on their behalf. One app serves every customer.

1. Go to **https://developers.facebook.com/apps**
2. Click **Create app**
3. "What do you want your app to do?" → choose **Other** → **Next**
4. App type → **Business** → **Next**
5. App name: `Hire Alien` (your customers see this when they authorise)
6. Contact email: yours
7. Business portfolio: pick yours, or create one
8. **Create app** → enter your Facebook password

### Step 9. Add the three products

1. On the app dashboard, scroll to **Add products to your app**
2. Find **WhatsApp** → click **Set up**
3. Find **Messenger** → click **Set up**
4. Find **Instagram** → click **Set up**

> You do **not** connect your own Page or number here. Your customers connect theirs.

### Step 10. Copy the App ID and App Secret

1. Left menu → **App settings** → **Basic**
2. Copy **App ID**
3. Next to **App secret**, click **Show**, enter your password, copy it

Render → Environment:

```
META_APP_ID       ............ (App ID)
META_APP_SECRET   ............ (App secret)
```

> **Why the secret:** every message Meta sends you is signed with it. The server refuses anything unsigned — so nobody can send your AI fake customer messages.

### Step 10b. Register your domain — three fields on the same page

**Why:** Meta keeps three separate allow-lists, and all three must know your domain. Miss any one and Connect fails with *"Can't load URL: the domain of this URL isn't included in the app's domains"* — even though everything else is correct.

Stay on **App settings → Basic**:

**1. App Domains**

Find the **App Domains** field and type your bare domain, then press Enter:

```
yourdomain.com
```

> **No `https://`, no `www`, no slash, no path.** Just the domain. If you also serve `www.yourdomain.com`, add that as a second entry.

**2. Privacy Policy URL**

Meta will not let you save without it:

```
https://yourdomain.com/privacy.html
```

Add the terms link too while you are here:

```
https://yourdomain.com/terms.html
```

**3. A Website platform**

Scroll to the very bottom of the page → **+ Add Platform** → choose **Website**. A **Site URL** box appears:

```
https://yourdomain.com/
```

> **This one DOES need `https://` and the trailing slash** — unlike App Domains above. Meta is inconsistent here, and it catches everybody.

Click **Save changes** at the bottom right.

> **Why a Website platform at all:** without it Meta has no record that your app is a website, so it refuses the connection even when the domain is on the allow-list.

**The three lists, so you can tell them apart:**

| List | Where | Format | What it does |
|---|---|---|---|
| **App Domains** | Settings → Basic | `yourdomain.com` | Which domains the app may use |
| **Site URL** | Settings → Basic → Add Platform → Website | `https://yourdomain.com/` | Declares the app is a website |
| **Valid OAuth Redirect URIs** | Facebook Login for Business → Settings | three full callback URLs (Step 12) | Where Meta may send a customer back |

All three are separate. Setting only the redirect URIs — which is easy to assume is enough — produces exactly the "Can't load URL" error.

### Step 10c. Check what Meta actually receives — do this before anything else

**Why:** the error *"Can't load URL: the domain of this URL isn't included in the app's domains"* is Meta objecting to the address **your server sends it**, not the address in your browser bar. If those two differ, adding your domain to App Domains cannot help, and the error repeats no matter how many times you try.

Open this, with your admin key:

```
curl -H "X-Admin-Key: YOUR_ADMIN_KEY" https://yourdomain.com/api/admin/meta/selfcheck
```

It prints **the exact strings to paste**, generated from your own server:

```
"pasteIntoMeta": {
  "App Domains":                 "yourdomain.com",
  "Site URL":                    "https://yourdomain.com/",
  "Privacy Policy URL":          "https://yourdomain.com/privacy.html",
  "Valid OAuth Redirect URIs": [
     "https://yourdomain.com/api/oauth/meta/whatsapp/callback",
     "https://yourdomain.com/api/oauth/meta/instagram/callback",
     "https://yourdomain.com/api/oauth/meta/messenger/callback" ],
  "Webhook Callback URL":        "https://yourdomain.com/api/channels/meta/webhook"
},
"whatMetaReceives": {
  "redirect_uri": "https://yourdomain.com/api/oauth/meta/whatsapp/callback"
}
```

**Copy from this output, not from this manual.** It uses your real domain, so there is nothing to adapt and nothing to mistype.

#### The one that catches almost everybody

```
FIX  PUBLIC_BACKEND_URL is your own domain, not onrender.com
     -> It is currently "yourapp.onrender.com". Meta is given that
        domain, so adding your own domain to App Domains cannot help.
```

If you see that, **this is your problem.** You connected your domain to Render but `PUBLIC_BACKEND_URL` is still the `onrender.com` address, so your server tells Meta to come back to `onrender.com` — a domain that is not on your allow-list.

**The fix:** Render → Environment → set

```
PUBLIC_BACKEND_URL   https://yourdomain.com
```

Save, wait for the restart, run the check again until it says `"ready": true`, then try Connect.

> **Either domain works**, but it must be the *same one* everywhere. If you would rather allow-list the Render address instead, put `yourapp.onrender.com` in App Domains and use that in all three lists. Mixing them is what fails.

### Step 11. Create the login configuration

**Why:** this defines what a customer is asked to grant when they press Connect. **Without it, the Connect button opens a Meta page that errors immediately.**

1. Left menu → **Facebook Login for Business** → **Configurations**
2. Click **Create configuration**
3. Name: `Hire Alien channels`
4. **Login variation** → choose **Business login**
5. Click **Next** to **Assets** and tick:
   - WhatsApp accounts
   - Pages
   - Instagram accounts
6. Click **Next** to **Permissions** and tick exactly these eight:

```
whatsapp_business_management
whatsapp_business_messaging
pages_messaging
pages_manage_metadata
pages_show_list
instagram_basic
instagram_manage_messages
business_management
```

7. **Create**
8. The list now shows your configuration with an **ID** — copy it

Render → Environment:

```
META_CONFIG_ID    ............ (the configuration ID)
```

### Step 12. Add the three redirect addresses

**Why:** after a customer approves, Meta sends them back to your site. Meta will only send them to an address you have listed in advance.

1. Left menu → **Facebook Login for Business** → **Settings**
2. Find **Valid OAuth Redirect URIs**
3. Paste these three, **one per line**, replacing the domain:

```
https://yourdomain.com/api/oauth/meta/whatsapp/callback
https://yourdomain.com/api/oauth/meta/messenger/callback
https://yourdomain.com/api/oauth/meta/instagram/callback
```

4. **Save changes**

> **A missing one breaks only that channel.** This is exactly why WhatsApp can work while Instagram shows "URL blocked". Add all three now.

### Step 13. Two more settings, then the webhook

First, in Render → Environment, add a phrase you invent:

```
META_WEBHOOK_VERIFY_TOKEN   pick-any-phrase-and-remember-it
```

> **Why:** Meta calls your server to check the address is really yours, and expects this exact phrase back. It is a password between you and Meta, nothing more.

Second, you need 64 random characters. Easiest way without any tools: open **https://www.random.org/strings/** and ask for 4 strings of 16 characters, digits and lowercase letters, then join them together. Or if you have Node on your computer:

```
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

```
WHATSAPP_TOKEN_KEY   ................................................................
```

> **Why:** this encrypts the access tokens your customers grant you. **Never change it after a real customer connects** — their connection would stop working.

**Save Changes** and wait for the restart.

### Step 14. Set the webhook — the same address three times

**Why one address:** Meta gives an app a single callback address. Its messages say only which Page, Instagram account or WhatsApp number they belong to, and your server looks that up to find the right AI employee.

Do this in **three places**. The values are identical each time.

**Place 1 — WhatsApp:**
1. Left menu → **WhatsApp** → **Configuration**
2. Next to **Webhook**, click **Edit**
3. Callback URL: `https://yourdomain.com/api/channels/meta/webhook`
4. Verify token: the exact phrase from Step 13
5. Click **Verify and save**
6. Under **Webhook fields**, click **Manage** and tick **messages**

**Place 2 — Messenger:**
1. Left menu → **Messenger** → **Messenger API Settings**
2. Scroll to **Webhooks** → **Configure**
3. Same Callback URL and Verify token
4. **Verify and save**
5. **Add subscriptions** → tick **messages** and **messaging_postbacks**

**Place 3 — Instagram:**
1. Left menu → **Instagram** → **API setup** (or **Webhooks**)
2. Same Callback URL and Verify token
3. **Verify and save**
4. Tick **messages**

> **If "Verify and save" fails:** the token does not match, or your service was asleep. Open your site in a browser first, wait for it to load, then try again immediately.

### Step 15. Give yourself permission to test

**Why:** while the app is in Development mode, only people with a role on it can connect. That is what you want now — it means nobody else can.

1. Left menu → **App roles** → **Roles**
2. **Add people** → add yourself as **Administrator** if not already
3. Accept the invitation (check your Facebook notifications)

### Step 16. Connect WhatsApp and test it

1. On your site, sign in and go to **Dashboard**
2. Click **Channels** in the left menu
3. Find **WhatsApp** → click **Connect**
4. Click **Continue** in the panel that appears
5. Meta's window opens — click through: choose your business, choose or create a WhatsApp Business account, choose the phone number
6. **Allow** the permissions
7. The window closes and the page should say **Connected**, naming the business

> **If Meta opens in the same tab instead of a small window, that is fine.** Some browsers refuse pop-ups whatever you allow, and every phone browser does. It takes you to Meta and brings you back to your channels on its own. Nothing is lost.

**Now the actual test:**

8. First set up the AI employee that will answer. Go to **Dashboard** → **+ New AI employee** → choose **Order Taker** → fill in the business details → create
9. Click **Get the app**, download and install it (see Part 8 if the download is not working yet)
10. In the app, drag in the `config.json` from your download
11. Go to the **Documents** tab and drag in a text file with something to answer from, for example:

```
MENU
Pepperoni pizza  $12.00
Margherita       $10.00
Open 11am to 10pm, Monday to Saturday.
```

12. Press **Start** in the app header
13. **From a different phone**, send a WhatsApp message to the connected number: *"what time do you close?"*

The AI should reply within a few seconds, from your file.

**That is WhatsApp passed.** Repeat Steps 3–7 for **Instagram** and **Messenger**, then message those accounts from a different account.

### If a channel does not connect

| What you see | What it means | Fix |
|---|---|---|
| Meta window opens then errors instantly | `META_CONFIG_ID` is missing or from a different app | Re-do Step 11 |
| "URL blocked" on Meta's page | That channel's redirect address is missing | Step 12, all three |
| "Can't load URL: the domain of this URL isn't included in the app's domains" | The address your server sends Meta is not the one you allow-listed — usually `PUBLIC_BACKEND_URL` is still the onrender.com address | **Step 10c** — run the check; it names the exact mismatch |
| **"This site can't provide a secure connection" / "uses an unsupported protocol" / `ERR_SSL_VERSION_OR_CIPHER_MISMATCH`** after pressing **Continue** on Meta's screen | Meta sent the browser to `PUBLIC_BACKEND_URL` and that hostname has no working certificate. Nearly always `www` versus no-`www`: your certificate covers one spelling and the setting names the other | Click **Check channels (Meta)** in the admin panel. It opens the address itself and, if the other spelling works, tells you to use that one. Then fix `PUBLIC_BACKEND_URL`, redeploy, and update the three redirect addresses in Meta to match. See **"The one thing to get right about `PUBLIC_BACKEND_URL`"** in Part 1 |
| You press **Connect** and our own page says *"the address Meta would send you back to is not responding securely"* | The same problem, caught before you left the page this time | Same fix. The code in that message is `return_url_unreachable` |
| **"Meta could not connect — Error validating client secret"** after you log in and approve | `META_APP_SECRET` does not belong to `META_APP_ID`. Note this means the certificate problem above is now **solved** — the browser reached your server and your server reached Meta | See the box below |

### "Error validating client secret"

This one arrives at the very end — after the login, after the
permissions — so it looks like the connection failed. It did not. Meta
accepted everything and then refused your two app credentials as a pair.

There are only four causes:

1. **The secret came from a different app than the App ID.** If you ever
   created more than one Meta app, this is almost certainly it.
2. **You copied the Client token instead of the App secret.** They sit on
   the same page, two rows apart, and both look like a random string.
   Only **App secret** works.
3. **The secret was reset in Meta after you pasted it.** Resetting
   invalidates the old one instantly.
4. **It was cut short when copied.** Click **Show**, then select the
   whole value.

**To fix it:**

1. Meta dashboard → pick the app whose **App ID** matches your
   `META_APP_ID` — check the ID digit for digit, not the name
2. **App settings → Basic**
3. Click **Show** next to **App secret** and copy the whole value
4. Render → Environment → update `META_APP_SECRET` → **Save Changes**
5. Wait for the restart, then try connecting again

**Confirm it without involving a customer:** admin panel → **Check
channels (Meta)**. It asks Meta directly whether the two values belong
together, and when they do it prints the app's name back to you — so if
it says the wrong app name, you now know which app to copy from. This
needs no customer, no login and no permissions screen, so you can
repeat it as often as you like until it reads `ok`.

### "(#2200) callback verification failed — HTTP status code 404"

If you saw this on an earlier version, **it was a bug in this software,
not your setup.** It is fixed in this release and needs nothing from you.

What happened: Meta does not take a webhook address on trust. The moment
we subscribe your WhatsApp account, Meta immediately calls that address
to check it is really ours and waits for a specific reply — all inside
the same request. Our webhook needed a record that was being written
*after* the subscription, twenty lines too late, so Meta asked, got "not
found", and reported it as a permissions problem.

The old message made that worse by telling you the app needed its
messaging permission reviewed or that you were not a Page admin. That
advice was wrong for this error, and following it could not have helped.

Two things changed:

- The record is written **before** we subscribe, which is the order Meta
  requires.
- The error messages are now told apart. A 404 is reported as our
  configuration problem; only an actual permissions refusal mentions App
  Review or Page admin rights.

**You only need to redeploy this version and press Connect again.**

> If you still see a 404 after redeploying, it means something else: the
> address in `PUBLIC_BACKEND_URL` is serving your website but not this
> application — for example the domain is attached to a static site while
> the API runs elsewhere. Test it by opening `PUBLIC_BACKEND_URL` +
> `/health` in a browser. You should get a short machine reply. If you
> get your website's "page not found", that is the cause, and
> `PUBLIC_BACKEND_URL` must point at the service running this backend.
| WhatsApp works, Instagram does not | Instagram's redirect address is the missing one | Step 12 |
| "No Instagram professional account was found" | The Instagram account is still personal | Instagram app → Settings → Account type → Professional, then link it to your Page |
| "No Facebook Page was found" | You have no Page | Create one free at facebook.com/pages/create |
| Says **Connected**, but no reply arrives | **Fixed in this version** — see the box below. If it persists: the webhook is not set, or the agent is not started | Check Step 14 in all three places; check the app says **Running**, and check **Able to receive messages** in the admin panel |
| Instagram says "switch your account to Professional" and it already is | Your Instagram account is Professional but not **linked to your Facebook Page** — Instagram messaging works through a Page | In your Facebook Page: **Settings → Linked accounts → Instagram → Connect**. The message now says this instead of blaming the account type |
| WhatsApp connected, but it shows a **test number** | Meta gives every new app a free test number and it used to be the one we picked. **Fixed** — your own verified number is now chosen | Redeploy. If your real number is not yet added in Meta: **WhatsApp Manager → Phone numbers → Add phone number**, verify it, then connect again |
| Clicking **Channels** in the menu lands on the Dashboard | **Fixed.** The menu link carried no agent, and the page used to bounce. It now opens your agent, or asks which one if you have several | Redeploy |
| The agent says it cannot access your documents | **Fixed.** See "The trial now includes the AI" below | Redeploy, then restart the agent in the app |
| **Managed AI** will not switch on in the app during the trial | **Fixed.** Same cause as the documents | Redeploy |
| The **Connect AI** tab has disappeared from the app | **Fixed.** It was hidden whenever the AI was included, and the trial now includes the AI — so it vanished for everyone, including Basic customers whose whole plan is pasting their own key | Install the new app. The tab is never hidden now; it simply says nothing is needed when your plan covers the AI |
| Channels say **Connected** but still no reply, after redeploying | **The app on your computer is the old build.** The server hands the message over; the app collects it, and that half ships in the app | Install the new **HireAlien-Windows.zip** — see the box below |

### THE ONE SETTING THAT BREAKS EVERYTHING — read this first

If you are seeing **any** of these, they are almost certainly the same
single cause:

- the agent says it cannot access documents you uploaded
- asking your agent a question as the boss gets nothing useful
- WhatsApp, Instagram, Messenger or the website never reply
- a phone call is answered but you hear a robot, or silence

**Your server has no OpenAI key.** Two settings control it, and without
both, no customer's AI can work no matter what their plan says:

```
Render → your service → Environment
  MANAGED_AI_ENABLED = true
  MANAGED_AI_KEY     = sk-...   (your own OpenAI API key)
```

This is **your** key. It pays for the AI on every plan that includes it,
and customers never see it. Get one at platform.openai.com → API keys,
and put some credit on that OpenAI account.

**Why this was so hard to spot:** every screen said the AI was on,
because the *business's* setting was on. Nothing distinguished "this
customer is entitled to the AI" from "this server can actually provide
it". So one missing variable produced four complaints that looked
completely unrelated.

That is fixed in two ways. The app is no longer told the AI is on when
the server cannot serve it — it is told the reason instead, and shows it
in the agent's log. And a phone call that cannot be answered now says a
sentence rather than connecting you to silence.

> **Check it in one click:** admin panel → **Check the AI**. It names
> both settings, makes a real request to OpenAI with your key, confirms
> the models are priced, and lists exactly which of the four complaints
> above this one setting causes.

### Paying from the Billing page

The Billing page now lists the four plans with a Pay button on each.
Pick one, pay on Safepay's page, and you come back to Billing with the
plan active, its minutes allocated, and the AI switched on if the plan
includes it.

**If you saw "Payments are not finished being set up on this site — the
plan has not been created", that was a bug and it is fixed.** The one
button on that page called an older route that needed a Safepay plan
created by hand from a terminal — which the free hosting tier does not
even provide — and it ignored which plan you had chosen anyway. Nothing
for you to create; just redeploy.

**Your plan activates two ways, and you only need one:**

- **The webhook**, which is authoritative. Configure it when you can
  (Part C) — it is what keeps renewals and failures correct.
- **On return**, because a webhook only fires once it is configured. We
  ask Safepay directly whether your payment completed and switch the
  plan on if it did. The browser only says which payment to check;
  Safepay's own answer decides, so this is not trusting the browser.

> Either way the plan is granted once. Reloading the page, or the
> webhook arriving late, cannot grant it twice.

### You must install the new app — this is the step people miss

**The server fix alone does nothing.** Answering a customer takes two
halves: the server hands the message over, and the app on your computer
collects it. The collecting half is in the app, so an app installed
before this release cannot collect anything, and WhatsApp stays silent
no matter how many times you redeploy the server.

**Do this once, on the computer where your AI employee runs:**

1. Close the Hire Alien app completely (check the tray icon — closing the
   window leaves it running)
2. Download the new **HireAlien-Windows.zip** and unzip it over the old
   folder, or into a fresh folder
3. Start `HireAlien.exe`
4. Your agents, documents and keys are untouched — they live in your
   own folders, not inside the app
5. Make sure each agent says **Running**

**Then confirm it:** admin panel → the agent should show **receiving**.
If it says **not receiving**, the app is still the old one or the agent
is stopped.

> **How to tell which app you have:** the new one answers customers
> without you ever clicking "open to the internet". If your app still
> requires that to make WhatsApp work, it is the old build.

### Why "Connected" used to mean no reply ever came

This was the most important bug in the system and it is worth
understanding, because it explains several symptoms at once.

Your AI employee runs **on your own computer** — that is the privacy
promise, and your documents never leave it. But a WhatsApp message
arrives at the Hire Alien **server**. To get an answer, the server had
to reach *into* your computer.

It cannot. Your computer sits behind a router, and nothing should be
listening on it. The only way it ever worked was if you clicked **"open
to the internet"** in the app, which starts a tunnel — and almost nobody
did, because nothing told them to. So every WhatsApp, Instagram and
Messenger message failed on the server, in a log line you never saw,
while the dashboard cheerfully said **Connected**.

**It now works the other way round.** The app asks the server for
messages and the server holds the question open until one arrives —
one quiet outbound connection, the same direction as the heartbeat it
already makes. Nothing listens on your computer, no tunnel, no port, no
router setting. Messages arrive in about the time it takes the AI to
think.

**What you need to do:** nothing beyond redeploying and opening the app.
No tunnel. If you previously turned one on, you can leave it — it is
still used as a fallback — but it is no longer needed.

> **How to confirm it:** admin panel → each agent now shows
> **receiving** or **not receiving**, and the totals show **Able to
> receive messages**. "Running now" only proves the app was open; this
> proves a customer's message can actually be delivered. If an agent
> says **not receiving**, open the app on that computer and make sure
> the agent says **Running**.

### If a reply was written but never arrived

There is one more way "no reply comes back" can happen, and it has
nothing to do with the connection: the message arrived, your AI read it,
wrote a good answer — and **Meta refused to deliver it.**

Meta does that for ordinary, fixable reasons:

- **The 24-hour window.** On WhatsApp a business may only reply freely
  within 24 hours of the customer's last message. After that, only an
  approved template can be sent.
- **An expired token.** Page and WhatsApp access tokens are reissued.
  Reconnect the channel and a fresh one is stored.
- **A recipient Meta will not accept** — a test number, or an account
  that has blocked the business.

Until now this left **no trace anywhere**. The connection showed
healthy, the integration log showed only "Connected", and the answer
your AI had written was discarded in silence. It was the hardest failure
in the system to diagnose precisely because there was nothing to find.

**Every outcome of every message is now recorded.** Open the agent's
integration log and each customer message shows one of:

| What you see | What it means |
|---|---|
| **Answered a whatsapp message** | It went through. The customer has your AI's reply |
| **Your AI answered, but whatsapp refused to deliver the reply: …** | The reason, in Meta's own words. Usually the 24-hour window or a stale token |
| **A customer messaged … but your AI employee was not running** | The app was closed on your computer. Nobody was there to answer |

The middle row is the one that used to be invisible. If you see it, the
text after the colon tells you which of the causes above it was.

### The trial now includes the AI

The 15-day trial used to grant a seat and no AI. Three things broke
because of it, and none of them looked related:

- the app's **Managed AI** switch could not be turned on at all
- with no AI connected, documents could not be indexed, so the agent
  answered **"I cannot access your documents"** while the file sat in
  the Documents list
- "Talk to your agent" failed outright with *"No AI connected yet"*

The trial is now a real plan with the AI included and small hard caps
(60 voice minutes, 200 text replies, and a few dollars of AI). It is
never sold or listed — it exists so a trial can actually demonstrate the
product. When the trial ends, the AI stops being free.

**After redeploying, stop and start the agent in the app once** so it
re-reads your documents with the AI now available.
| "Your browser blocked the pop-up" | **Fixed in this version.** If you still see it, your browser is caching the old page — press **Ctrl+Shift+R** |
| Meta's page opens in the same tab, not a pop-up | Normal. Some browsers and all phones refuse pop-ups, so it uses the tab and brings you back afterwards. |
| "Meta would not let us receive its messages" — **with `(#2200) ... HTTP status code 404`** | A sequencing bug in older versions of this software, now fixed | Redeploy this version and press Connect again. See the box above |
| "Meta would not let us receive its messages" — with a permissions or admin message | You have no role on the app, or the permission needs review | Step 15 |
| The AI replies but unhelpfully | No documents added | Step 11 above |

---

# PART 4 — STAGE 3: TEST THE PHONE (Telnyx)

**What you are proving:** a customer's existing phone number can be forwarded to their AI employee, and the AI answers out loud.

## ⭐ NEW: every AI employee is born with its own phone number

**You asked for this: "every new agent created, a number is bought for it and assigned to it."** It now happens as part of creating the employee, so the owner never presses Connect to get a line — they already have one.

What they see, in the creation sequence itself:

> Writing the employment contract
> Sealing it with your signature
> **Its own phone number: +1 628 555 0142**
> Packing your download

**This spends money on its own, so read the four rules it follows.** Each one is the difference between a feature and a bill that grows without explanation.

| Rule | Why it exists |
|---|---|
| **Nothing is bought for an account not entitled to calls** | A number is about **$1.15 a month, every month**. An account whose free trial has ended with no plan is paying nothing, and the refusal is made by us before the carrier is even contacted |
| **Nothing is bought twice for one employee** | A create request can arrive twice — a double click, a retry, a dropped connection. The second one would be a second monthly charge for the same employee |
| **What this account already owns is reused first** | The carrier is asked what is already on the account and an unused number is taken before anything is bought. This is what stops a lost database from costing money, and it is the same step the Connect button has always used |
| **A deleted employee gives its number back** | Deleting employees used to leave their numbers owned, pointed at nothing, and billing monthly. Now that numbers arrive automatically, that would be the fastest way on the platform to accumulate paid-for lines answering nobody |

**And buying can never stop an employee from existing.** A carrier with no funds, an unverified carrier account or a missing key is not the customer's fault. The employee is created, the creation sequence says *"Phone number: we will set this up shortly"* instead of claiming a line, and **nothing is saved** — so the Phone card still offers Connect exactly as it did before, and a retry genuinely retries.

### What this changes about the forwarding flow

Nothing, from the owner's side — but one thing had to change underneath, and it is the expensive kind.

Forwarding matches a connection on **the business's own number**, which an automatically bought connection does not have. Left alone, an owner choosing to forward would have had a **second** number bought and billed for the same employee, and been handed instructions pointing at the new one while the first sat answering nobody.

So the connection is now **adopted**: their own number and carrier are written onto the line the employee already owns, and that is the number they are told to forward to. One connection, one charge. The reply says `reusedOwnNumber` so this is visible rather than assumed, and a test fails if adoption is ever removed.

### What the Phone card shows now

It needed a third state, because neither of the two it had was honest about an employee that owns a line it has never used:

| State | When | What the owner can do |
|---|---|---|
| ○ **Not connected** | No number — a carrier problem, or a plan without calls | Connect |
| ◐ **Number ready** | It has its own number and has never taken a call | **The number is shown.** Ring it, or set up forwarding from their existing line |
| ● **Connected** | A real call has come through | Check it works · Why no answer? · Manage · Disconnect |

"Not connected" was hiding a number the business already owns and pays for — the only way to discover it was to press Connect and be told that something you did not know existed was being reused. And it is deliberately **not** called connected until a real call arrives: a phone line is proved by a call, never by a number existing. That rule has cost this project several rounds and it has not changed.

> **What this costs you at scale, stated plainly.** One number per AI employee means your Telnyx bill grows with the number of employees your customers create, not with the number of businesses. Ten customers with three employees each is thirty numbers — about **$34 a month** before a single call is made. That is the right trade (a shared number cannot tell two businesses' calls apart, and minutes are billed per business from the number dialled), but it is a real line in your costs and it belongs in your pricing.

> **Why Telnyx and not Twilio:** about **35% cheaper** for the inbound calls this product makes, and it runs its own network rather than renting one. Twilio is still in the code as a fallback — if the call audio ever disappoints you, set `VOICE_PROVIDER=twilio` and fill in the Twilio variables instead. Nothing else changes.

### Step 17. Create the Telnyx account

1. Go to **https://telnyx.com/sign-up**
2. Sign up and verify your email
3. Telnyx asks a few questions about your use case — answer honestly: *"AI phone assistant for small businesses"*

### Step 18. Copy two values

Both are in the portal, and they are **different keys** — mixing them up is the commonest mistake here.

**The API key** — this lets your server buy numbers and manage calls:

1. Portal → **Account** (bottom left) → **API Keys**
2. Click **Create API Key**
3. Copy it. It starts with **`KEY`**.

**The public key** — this lets your server prove an incoming call really came from Telnyx:

1. Portal → **Account** → **Keys** → find **Public Key**
2. Copy it

Render → **Environment**:

```
VOICE_PROVIDER       telnyx
TELNYX_API_KEY       KEY............
TELNYX_PUBLIC_KEY    ............
```

> **The public key is not optional.** Without it, every incoming call webhook is refused — because a webhook that cannot be verified cannot be trusted. Anyone who found your webhook address could otherwise post fake calls and spend a customer's minutes.

### Step 19. Add money

Portal → **Billing** → **Add funds**. **$20** is plenty.

> **This step is not optional, and the $5 you already see does not
> count.** A new Telnyx account displays about $5 of promotional trial
> credit. It cannot be spent on phone numbers. Telnyx will still let the
> number *search* work and will refuse only at the moment of purchase,
> so everything looks fine until a business presses Connect and gets
> "we cannot buy a phone number yet".
>
> You also need to **complete the account verification Telnyx prompts
> you for**. An unverified account cannot buy a number at any balance.
> Do both now and Stage 3 will work first time.

> **Costs:** a US number is about **$1.00 a month**. Inbound calls are about **$0.0055 a minute** — that is Telnyx's $0.002 API fee **plus** about $0.0035 SIP origination. Their headline "$0.002 a minute" is only half the charge; budget for the real figure.

### Step 19b. What the server does with your two Telnyx keys

Worth understanding, because every failure below maps to one of these:

| Step | Which key | What it does |
|---|---|---|
| 1 | API key | Looks up the customer's carrier — so the dial code is the right one for Verizon, AT&T, T‑Mobile and so on |
| 2 | API key | Finds a free US number **in the customer's own area code** |
| 3 | API key | Creates a TeXML application holding your webhook, once, and reuses it |
| 4 | API key | Buys the number and attaches it to that application |
| 5 | **Public key** | Checks every incoming call really came from Telnyx |

> **Telnyx does not configure numbers one at a time** like Twilio. A number points at an *application*, and the application holds the webhook. The server creates that application for you — there is nothing to set up in the portal.

### Step 20. Check your setup before involving anyone

```
curl -H "X-Admin-Key: YOUR_ADMIN_KEY" https://yourdomain.com/api/admin/carrier/selfcheck
```

You want:

```
carrier: telnyx | ready: true
  ok  TELNYX_API_KEY is set
  ok  TELNYX_API_KEY looks like a real one
  ok  TELNYX_PUBLIC_KEY is set
  ok  PUBLIC_BACKEND_URL is an https address
  ok  Telnyx accepts this key
  ok  There is money on the Telnyx account
  ok  US numbers are available to buy
```

| It says | Fix |
|---|---|
| "looks like a real one" fails | You copied the public key into `TELNYX_API_KEY`. The API key starts with `KEY`. |
| "Telnyx accepts this key" fails | The key is wrong or was deleted. Create a new one. |
| "There is money" fails | Step 19. |

### Step 20b. What the self-check does NOT cover

Three things only a real call proves, because they depend on Telnyx's side:

| What | Why it can only be tested live |
|---|---|
| The audio actually flows both ways | The self-check can buy a number; it cannot hear |
| Your webhook signature matches | Telnyx signs with a key only it holds |
| Call quality | The thing Telnyx is criticised for — judge it yourself |

**So make one test call before you trust it**, and listen carefully to whether the AI sounds clear.

### Step 21. Wake the site first — this matters on the free tier

Telnyx waits only seconds for your server to answer. A sleeping free-tier service takes 30–60 seconds to wake, so **the first call after a quiet spell will fail.**

Immediately before testing: open your site, wait for it to load, then test **within 15 minutes**.

### Step 22. Connect a phone number

You need a **US phone number** belonging to someone who will help.

1. On your site: **Channels** → **Phone** → **Connect**
2. Type their number in full: `+14155551234`
3. **Continue**

The page shows:

```
Carrier detected: Verizon Wireless (mobile)
Your AI's number: +1 415 555 4001
Dial this from your phone:  *724155554001
```

**What happened:** your server looked up their carrier (because the forwarding code differs by carrier), bought a Telnyx number **in their own area code**, attached it to this server's call handler, and produced the exact code their carrier uses for "forward my calls".

### Step 22b. How the AI answers, and the voice it uses

**What the caller hears first**, automatically:

> *"Thank you for calling Maria's Pizza Cafe. How can I help you today?"*

Then it stops and listens. One breath, no scripted speech — people talk over long greetings.

**If you name your AI employee after a person** — "Maria", "Sam" — the greeting uses it: *"Thank you for calling Pizza Cafe, this is Maria."* **If you name it after the job** — "Order Taker", "Reception Bot" — the name is left out, because "this is Order Taker" tells every caller instantly that nobody is there.

> It never claims to be human. Ask it directly and it says it is an AI, then carries on helping.

**The voice** is `marin` — OpenAI's own recommendation for phone calls, and the one they describe as professional and clear. It is instructed to sound like an experienced receptionist in their thirties or forties: calm, warm, unhurried. Not bubbly, not robotic. American English throughout, with American words and number patterns.

To change it, set `VOICE` on the agent. Realtime calls accept only these:

```
marin (default)   cedar    alloy    ballad
echo              sage     shimmer  verse
```

> **`ash`, `coral`, `onyx`, `nova` and `fable` do NOT work on calls**, even though they exist elsewhere in OpenAI. Setting one used to kill the call with silence; the server now falls back to `marin` and says so in the log.

### Step 22c. What a correct connection looks like

```
Carrier detected: Verizon Wireless (mobile)
Your AI's number: +1 415 555 7001
On your Verizon phone, open the keypad and dial: *724155557001
```

**Check the carrier line says a real carrier name.** If it says *unknown*, the dial code falls back to a generic one that works on most carriers but not all — and the usual cause is no funds on Telnyx, since the lookup costs $0.0015.

### Step 23. The test

1. Send your friend the code, for example `*724155554001`
2. They dial it **from the phone with that number** and hear a confirmation tone. Nothing is installed.
3. Make sure the AI employee is **Started** in the app and has documents
4. Ask **someone else** to call your friend's number

The AI should answer out loud, from your menu.

5. To turn it off, your friend dials `*73` (varies by carrier; the page shows theirs)

**One test costs about $1.10.**

### If the call is not answered

**First, if no number was bought at all.** You typed the business number,
pressed Connect, and nothing was provisioned. There are only three
causes, and the message tells you which:

| The message you get | The cause | Fix |
|---|---|---|
| *"Phone numbers are not available on this platform yet. The owner needs to add Telnyx credentials (TELNYX_API_KEY)."* | `TELNYX_API_KEY` is not set in Render | Step 18. The key starts with `KEY`. Save, wait for the restart, try again |
| *"We cannot set up phone calls yet because this platform is still being configured."* | `PUBLIC_BACKEND_URL` is not set. A number is useless until Telnyx has an address to send the call to, so none is bought | Add it (Part 1). Your Render log also prints this in plain words |
| *"We cannot buy a phone number for your AI yet. Please contact support."* | Telnyx refused the purchase because of the **account**, not the number — nearly always the trial-credit trap below | See **"The $5 that is not money"** |
| *"We could not get a phone number just now. Try again in a moment."* | Genuinely nothing available, or a one-off hiccup. This message now only appears when trying again might actually work | Try once more, then click **Check phone (Telnyx)** |

### If the call is answered by a robot saying something about an "application"

That voice is Telnyx, not us, and it means Telnyx could not understand
the instructions we sent it. **It was our bug and it is fixed.**

We were sending the audio-stream instruction bare, with nothing around
it. Telnyx rejected the whole document, so the AI was never attached to
the call, and Telnyx played its own "an application error has occurred"
instead.

Redeploy the server and call again. Nothing to change in Telnyx.

### ⚠️ If the AI talks over itself — "thank you", a pause, then nonsense

**This is the fault that appears once calls are finally getting through, and it looks like the AI is broken when in fact it was listening to itself.** Both halves of it are fixed in this version.

Your connection log showed this, over and over:

```
phone  call_voice_model_failed
Voice model error: Cancellation failed: no active response found
```

Twelve of those in ninety seconds, right after `First call received`.

**Cause 1 — the AI was hearing its own voice.**

Telnyx's `track` setting decides what gets streamed *to us*:

| Value | What it sends us |
|---|---|
| `inbound_track` | documented as "the caller" — and Telnyx's default. **On a real inbound call to this number it delivered nothing at all** |
| `outbound_track` | documented as the audio *we* are playing into the call |
| `both_tracks` | both of the above — **this is what is used** |

Early on we asked for `both_tracks` and passed every frame to the speech model as though the caller had said it — so **the model heard itself talking.** Its voice-activity detector decided someone had started speaking over it, and it stopped mid-sentence to listen. To itself. That is the "thank you, then a pause, then nonsense" exactly: a greeting, cut off by its own echo, followed by the model trying to reply to a garbled transcript of its own voice.

**Six builds went to a real phone line. The table matters more than any one of them, because the conclusion only appears when you read them together — and two of my own earlier conclusions in this manual were wrong.**

| Build | Asked the carrier for | Echo removed by | What happened |
|---|---|---|---|
| 1 | `both_tracks` | nothing | Caller heard — **and the AI heard itself** |
| 2 | `inbound_track` | a filter keeping frames labelled `inbound` | **Nothing heard** |
| 3 | `both_tracks` | a filter dropping frames labelled `outbound` | **Nothing heard** |
| 4 | `both_tracks` | matching the exact bytes we played | Caller heard — **and the AI heard itself** |
| 5 | `inbound_track` | nothing at all — no filter in the way | **Greeted, then total silence until you hung up** |
| 6 | `both_tracks` | **not listening while we speak** | Caller heard, no echo — *this build* |

**Build 5 is the decisive one, because it is the only clean experiment.** It asked the carrier for the caller's track alone and then filtered *nothing* — so there was no code of mine left to blame. It greeted and then heard nothing for the whole call. That is the symptom you reported, and it settles the question: **on an inbound TeXML call to this number, `inbound_track` does not carry the caller.** The label in the spec and the audio on the wire do not agree.

That also corrects what this manual said last round. I had decided build 2's silence was caused purely by my own filter; build 5 shows the setting is enough to cause it by itself.

**What the official Telnyx material actually says, read carefully:**

| Source | What it gives us |
|---|---|
| TeXML `<Stream>` reference | Confirms the attribute names and that `track` defaults to `inbound_track` — **and contains no two-way example at all** |
| TeXML `<Connect>` reference | Documents only `action` and `method`. Nothing about track direction |
| Telnyx's own OpenAI voice-agent guide | Uses **Call Control, not TeXML** — `POST /v2/calls` with `stream_track: "inbound_track"` — and describes that value as *"the audio spoken by the called party"*, on an **outbound** call it places itself |

That last row is the whole trap. The only worked example Telnyx publishes is an *outbound* call, where the "called party" is the human. Our calls are *inbound*, where the human is the **calling** party — so the same value points at the wrong side of the line. There is no published TeXML example of a two-way inbound stream to copy, which is why this took six builds on a live number instead of one reading of a page.

**Build 4 showed why removing the echo afterwards cannot be made to work by recognising it:** the echo comes back **re-encoded**, so it is not byte-for-byte what we played and no amount of matching will catch it. Builds 2 and 3 showed the track *labels* on the frames cannot be trusted either.

**So the stream now asks for the track set that is proven to carry the caller, and the echo is removed by not listening while we speak.** That needs no label and no matching — only the clock.

#### The whole call is now tested as one sequence

**This is the test that should have existed five rounds ago.**

Every part of a call already had its own test, and they all passed while real calls were broken — because **a call is not a set of parts, it is a sequence**, and every failure so far lived in the joins between them: audio arriving before the session was applied, the AI hearing its own voice, a greeting racing the settings, a reference spoken that was not the one saved.

One test now drives a complete call through the real server over a real WebSocket, in order, and checks what a business would check:

| Step | What is asserted |
|---|---|
| The call is answered | `<Connect>`, the tracks that carry the caller, two-way audio |
| The model is configured | GA session shape, telephone audio both ways, auto-reply on |
| It greets | **exactly once**, and every frame is a shape the carrier accepts |
| The caller speaks | the audio reaches the model |
| It answers | the reply reaches the caller |
| It takes the order | recorded under **the same reference it read out** |
| The shop receives it | **one** activity card, on the phone channel, pending |
| The call ends | the minutes are counted against the plan |
| Nothing failed quietly | no cancellation errors, no "caller cannot be heard" |

Reintroduce any of the bugs from the last six rounds and this test fails.

> **It earned its place this round.** When the track setting was changed back, four assertions in three other files had to change with it — and I found three of them by hand and missed the fourth. The whole-call test found it: the run came back `714 tests, 1 fail`, and the one that failed was this one, naming the exact attribute. That is what a test of the sequence is for — it does not need to be told which setting changed.

> **It also caught a flaw in the test harness itself.** The fake model never sent the `session.updated` confirmation that the real API sends, so the whole suite had only ever exercised the two-second fallback path — not the path real calls take. A mock that is easier to satisfy than the real thing has cost this project several releases, and that one is now fixed too.

#### The guard that removes the echo — and why it cannot cause silence

This is now the *only* thing standing between the AI and its own voice, so it is worth understanding. It does not try to *recognise* anything:

> **While the AI is actually being played to the caller, and for 250ms afterwards, nothing is passed to the model.**

It does not matter how an echo is labelled, encoded or re-chunked — if we are talking, the line is ours.

**The subtle part is the word "played", and getting it wrong was a real bug.** The model does not generate speech in real time; it sends a whole sentence in a burst, far faster than a phone line can play it. An earlier version of this guard timed itself from when we *sent* the audio, so after a one-second sentence it reopened almost immediately — while the carrier still had nine-tenths of that sentence left to play into the caller's ear. The echo walked straight through the open gate.

So the guard now counts **playing time, not sending time.** Telephone audio is 8,000 single-byte samples per second, which makes the arithmetic exact: every 160 bytes we hand to the carrier is 20 milliseconds of speech. Those milliseconds are added up as the sentence is sent, and the gate stays shut until the last one has been heard.

**The cost is honest: you cannot interrupt the AI mid-sentence.** It will finish its sentence before it listens. That is a real loss, and it is the right way round: a conversation with strict turns works, while a conversation where the AI argues with itself does not.

**And it provably cannot cause the silence that cost four rounds**, because the gate is opened by the clock and nothing else — it opens the moment playout ends, with no event, label or confirmation needed. There is also one extra safeguard behind it: anything the caller says in the moment before the model's settings are confirmed is **held and then delivered**, not discarded, so the first words of the call are never lost. A test asserts both properties, and a one-second burst is played through the guard to prove it stays shut for the full second and opens after it.

**Cause 2 — cancelling a reply that had already ended.**

Each of those false interruptions told the model to stop speaking. But the code only tracked that audio *had been played at some point*, never that a reply was **still in progress** — so once the AI had finished a sentence, the next thing the caller said still sent a "stop talking" for a reply that had already ended. OpenAI answers that with `Cancellation failed: no active response found`.

The reply's lifecycle is now tracked properly, so the AI is only ever interrupted while it is genuinely still speaking. And the one case that can still happen honestly — the caller speaking in the instant a reply finishes — **is no longer shown to you as an error.** Nothing is wrong when that happens, and a column of red entries naming something you cannot act on is worse than no log at all: it hides the faults that do matter.

**Cause 3 — the greeting could arrive before the audio settings did.**

The AI speaks first so your customer does not have to say hello twice. That greeting used to be requested on a fixed 300-millisecond timer after the call connected — which is a race. The settings we send are what tell the model to speak telephone audio (G.711 μ-law at 8kHz); until they are applied, its default is studio audio at 24kHz. A greeting generated in that gap comes back in the wrong format and is handed to the phone network as though it were telephone audio. The caller does not hear silence — they hear **garble.**

The greeting now waits for the model to confirm the settings are in force. If that confirmation never arrives, it still greets after two seconds, because a caller listening to nothing is worse than a greeting in a doubtful format. Either way it greets **exactly once**.

### A call now says whether the caller is being heard at all

**Three separate faults have produced the same symptom: the AI greets, then never speaks again.** From the outside they are identical, and each one cost a round of guessing. They are not identical from inside the call.

Eight seconds in, the call now records one of two things in your connection log:

> *"The caller is being heard (412 audio frames so far)."*

> *"The caller cannot be heard: the carrier has sent no audio from them at all. The AI will greet them and then appear to ignore everything they say. This is a carrier streaming setting, not the AI."*

That single line separates "the carrier is not sending us the caller" from "the AI received the audio and did not reply" — two completely different problems that look the same on a handset.

**And one more piece of insurance.** Whether the model replies by itself when a caller stops speaking is governed by a setting called `create_response`, and OpenAI's own documentation states no default for it. A phone line should not depend on an undocumented default: if it were ever `false`, the AI would hear every word and never answer — invisible from the outside, and indistinguishable from everything above. It is now set explicitly, along with the setting that lets a caller talk over the AI.

### Why your log said "First call received on null"

Not a fault in the call — a fault in the message. A connection can hold two numbers: `phone_number` is the business's **own existing** number, which is correctly empty when they have not got one, and the number we bought for the AI is held separately. Six messages read the first one directly, so they all said "null" for the ordinary case. One of them was the instruction telling you to test your own line: *"Call null from a different phone now."*

Every one of those now names the number a customer would actually dial.

### If the call is answered but nobody speaks

Two separate bugs produced this exact silence, and both are fixed. They
are written down here because the first fix caused the second, and the
pattern is worth recognising if a call ever goes quiet again.

**First: the wrong element held the audio.** The repair for the robot
voice above put the stream inside `<Start>`. The document then parsed
and the call was answered — but `<Start>` *forks a copy* of the call's
audio off to a listener. It is for observing a call, not for being one
side of it. The AI could hear the caller perfectly and nothing it said
ever became sound on the line. The correct element is `<Connect>`, which
hands the call's audio to the AI and holds the line there for as long as
the conversation lasts. It also needs no `<Pause>` after it — the
`<Pause>` that used to be there was a symptom, not a fix, because
`<Start>` returned at once and the call would have ended immediately
without it.

> The lesson: a document that **parses** is not a document that does the
> right thing.

**Second: the audio frames were addressed to the wrong carrier.** With
`<Connect>` in place, the AI's voice was being sent back — in Twilio's
format. Twilio requires a `streamSid` field on every frame of audio.
Telnyx rejects any frame carrying a field it does not expect, so every
single frame of the AI's speech was discarded as malformed. The caller
heard silence again, from a completely different cause. The bridge now
sends each carrier its own frame format.

Both fixes are on the server. Redeploy and call again.

### If the call picks up and is silent only SOMETIMES

"Sometimes" is the clue, and it points at time rather than logic. Two
separate timing faults caused this, and both are now addressed.

**Telnyx allows 2000 milliseconds.** Its documentation is explicit: it
waits two seconds for an answer to a call webhook, retries once, and
then gives up. A call it has given up on has already been answered, so
the caller is connected to nothing.

**Fault one: we were too slow as the database grew.** Answering a call
read the database five times and wrote to it three times *before*
replying, and every read re-parsed the entire database file while every
write re-serialised it. On a database holding six thousand calls — a few
months for one busy shop — ten simultaneous calls took **2890ms**, so
the callers at the back of that queue were past Telnyx's window and
heard silence. At lunchtime, which is exactly when a pizza shop gets ten
calls at once.

Now the server answers the carrier first and saves afterwards, and the
parsed database is held in memory instead of being re-read for every
lookup. The same ten simultaneous calls now take **410ms**, and a single
call on that same database **40ms** instead of 206ms. There are tests
that measure real elapsed time against a deliberately grown database and
fail if this ever regresses.

**Fault two: a sleeping server cannot answer in two seconds.** A free
instance sleeps after 15 minutes without traffic and takes about a
minute to wake. Against a two-second limit, the first call after a quiet
spell could never be answered — the caller got silence, and the next
call minutes later worked perfectly, which is precisely what
"sometimes" felt like.

The server now keeps itself awake by touching its own public address
every ten minutes. For this to work **`PUBLIC_BACKEND_URL` must be
set** — without it the server cannot reach itself, and it will say so
in your log on startup.

> **The trade-off, stated honestly:** a free instance that never sleeps
> uses its free hours continuously. One always-on service fits inside a
> month's allowance with very little spare, and a second one will not.
> A phone line that does not answer is worth less than the hours saved,
> so this is on by default. Set `KEEP_AWAKE=false` to turn it off.
>
> Chat messages were never affected by the sleeping problem the way
> calls were: Meta retries a webhook for a while, so a WhatsApp message
> survives a cold start and simply arrives late. **A phone call gets no
> second chance.**

> If instead the call answers and you hear **"we are not able to take
> your call right now"**, that is us, deliberately — it means there is no
> AI available to put on the call. See **THE ONE SETTING THAT BREAKS
> EVERYTHING** above. Previously this case connected you to silence,
> which was indistinguishable from a broken phone.

### If "we could not get a phone number" persists on a funded account

If your Telnyx account is active with real money on it and this still
happened, **it was a bug and it is fixed.** You do not need to change
anything in Telnyx.

Every number is attached to a TeXML application that holds our webhook
address. The code looked that application up by the wrong field name —
Telnyx returns `friendly_name`, we matched on `application_name` — so it
never recognised the application it had already created, tried to make a
second one with the same name, and Telnyx refused it because the name
must be unique. That refusal became "could not set up call handling",
which was then retried against every candidate number and collapsed
into the generic "try again in a moment".

Which means: the very first attempt on a brand-new account succeeded and
created the application, and **every attempt after that failed forever.**
Adding credit could never have helped.

Three things changed: both field names are accepted, the application is
reused and repointed when your address changes (which is what happened
when the site moved to `www`), and a duplicate-name refusal is recovered
from instead of being reported as a dead end.

> **To see exactly what Telnyx says at each step**, open the admin panel
> and visit `/api/admin/carrier/provision-test?key=YOUR_ADMIN_KEY`. It
> runs the four real steps — key, number search, call handling, purchase
> — and prints Telnyx's own answer for each. Nothing is bought unless you
> add `&buy=1`.

### Two ways to connect a phone — the choice is the business's

When connecting a phone there are two routes, and a business can take
either:

**The number comes first now.** Pressing **Connect my number** buys your
AI employee its own number and shows it to you straight away — you no
longer have to type an existing number before anything happens. Then you
choose:

**1. Keep your existing number (forwarding).** Press *Forward my
existing number to it* and enter the number your customers already call. We buy an AI number, detect your carrier, and
give you a ready-to-dial code. Your calls then arrive at the AI. Your
customers notice nothing and your printed number stays correct.

**2. Just take the AI number.** Press **Done — I'll give customers this
number** and that is the end of it. No forwarding, no carrier, no code.
Call the number from any phone or app (Yolla, for instance) and your AI
employee answers it directly, greets the business by name, and takes the
call.

Either way the AI answers, greets the business by name, and the first
real call is what marks the connection verified — not a button.

> Both routes need the Telnyx account to be verified and funded first.
> That is the next section, and it is the one thing that blocks this.

### The $5 that is not money

**This catches almost everyone, so read it before you add a card.**

A brand-new Telnyx account shows a balance of about **$5**. It looks
like money. It is a promotional trial credit, and **Telnyx will not let
it buy a phone number.**

What makes it confusing is how Telnyx refuses. It happily lets us
*search* for numbers — searching is free — and only refuses at the
moment of **purchase**. So nothing looks wrong anywhere until a business
owner types their phone number and presses Connect.

**To fix it, both of these, in the Telnyx portal:**

1. **Complete the account verification Telnyx asks for.** It will prompt
   you; an unverified account cannot buy numbers at any balance.
2. **Add real funds under Billing.** $20 is plenty — a US local number
   is about $1 a month plus roughly half a cent a minute.

Trying again before both are done will fail in exactly the same way
every time.

> **Check it first:** admin panel → **Check phone (Telnyx)**. If your
> balance is $5 or less it now says so outright and explains this, rather
> than passing you as "ok" and letting you discover it at the Connect
> button. It also now says that Telnyx answers with an *empty list*
> rather than an error when an account may not buy — so "no numbers
> available" is usually about your account, not about stock.

**Where the real reason appears.** The customer-facing message stays
calm and names no provider. The carrier's own words, plus what to do
about them, now go to your Render log and come back in the response as
`operatorFix` — so you no longer have to guess which of several causes
you are looking at. Previously every one of them produced the same
"try again in a moment", which could never have worked.

> **Click "Check phone (Telnyx)" in the admin panel before anything
> else.** It uses your real key against Telnyx and tells you the
> balance, whether numbers are available, and whether Telnyx can reach
> your server when a call arrives. It answers this whole table in one
> click.

Then, if a number was bought but the call still fails:

| What happens | What it means | Fix |
|---|---|---|
| "Could not get a phone number" | No funds on Telnyx | Step 19 |
| Caller hears silence then an error | Telnyx could not reach your server | Your site was asleep (Step 21), or `PUBLIC_BACKEND_URL` is wrong |
| Call connects but there is total silence both ways | The audio stream did not open | Check `PUBLIC_BACKEND_URL` is **https** — the audio uses `wss://`, built from it |
| Every call is refused, log says signature | `TELNYX_PUBLIC_KEY` is missing or wrong | Step 18 — copy the **public** key, not the API key |
| Call connects, both sides silent | The audio stream never opened | `PUBLIC_BACKEND_URL` must be **https** — the audio address is built from it |
| Call answers then drops after a second | The call was not held open | Should not happen; if it does, check the log for `Pause` |
| "We cannot take calls on this line right now" | Minutes used up, or the agent is stopped | Check the app says **Running** |
| Rings your friend's phone, not the AI | The forwarding code was not accepted | Dial it again, listen for the tone |
| AI answers but cannot help | No documents in the app | Add a menu file in **Documents** |

**Check the log:** Render → **Logs**, search for `voice` or `telnyx`.

### If you want to go back to Twilio

Set `VOICE_PROVIDER=twilio`, add `TWILIO_ACCOUNT_SID` and `TWILIO_AUTH_TOKEN`, and redeploy. Everything else — the call handling, the audio, the billing — works identically. You lose about 35% on minutes.

# PART 5 — STAGE 4: TEST THE WEBSITE CHAT

**What you are proving:** a business can paste one line into their own website and get a working chat bubble.

## ⚠️ FIXED: the snippet did nothing when you pasted it

**Your report: "the code snippet doesn't work — I paste it in Bolt where I created my website and it doesn't work."**

**You were right, and it was not about Bolt.** The website chat could not work for *anybody*, on *any* site. I reproduced it in a real browser before changing anything, and found four faults stacked on top of each other. The first one is the whole story.

### Fault 1 — connecting the website never switched the chat on

There are two ways a channel can be connected in this codebase:

| The route | What it creates |
|---|---|
| `/api/channels/website/connect/...` | The **channel binding** — the record the public widget asks about when it wants to know "is this chat switched on?" |
| `/api/agents/:id/connections` + `/configure` | The **connection record** — the row the dashboard lists |

**The website card in your dashboard used the second one.** It wrote the connection record, generated your snippet, showed you "Configuring"... and never created the binding. So the bubble loaded on your page, asked the server for a session, and the server looked for a binding, found none, and answered **"This chat is not switched on."**

Every install. Every domain. Every customer.

> **And the test suite passed throughout**, because the website test connects through the *first* route. Both halves worked perfectly in isolation and nothing exercised the half a customer actually uses. That is the same shape of fault as a mock easier to satisfy than the real thing, which has now cost this project several releases — so this round's test drives **a real browser against the real dashboard path**, which is the only kind of test that could have caught it.

### Fault 2 — the snippet's address could be relative

The address came straight from `PUBLIC_BACKEND_URL` with no fallback. With that variable unset, the snippet read:

```html
<script src="/hirealien.js" ...>
```

A relative address in a snippet is resolved **against the page it is pasted into** — so your own website was asked for `/hirealien.js`, answered 404, and nothing was reported to anybody. It is now built from the request if the variable is missing, resolved through any redirect, and **refused outright rather than handed over relative**.

### Fault 3 — one domain allowed, and a site is built in one place and lives in another

The chat was allowed on exactly one domain. But almost nobody builds a site on the domain it finally lives on:

- **Bolt, Lovable and v0** preview on a generated address
- **Netlify and Vercel** give you `*.netlify.app` or `*.vercel.app` first
- a developer works on `localhost`
- a shop has a staging site before a live one

In every one of those the bubble loaded perfectly and was refused, because the page was not on the one domain you typed.

**Now:** several domains per connection, the connect form asks for your preview address as well, you can add more later without disconnecting, **subdomains are included**, and `localhost` always works so you can test before going live. The check itself stays — it is what stops a stranger pasting your customer's snippet onto their own site and spending their allowance.

### Fault 4 — all of it failed in silence

The session used to be opened lazily, on the first message. So a wrong install looked perfect until a real customer typed something, and then told *that customer* "could not reach us just now" — a sentence that is wrong in three ways: it is not the visitor's connection, it is not intermittent, and it will never fix itself.

**Now, three things speak up:**

| Where | What it says |
|---|---|
| **The browser console** — where somebody who just pasted a snippet is looking | Names the domain the page is on, the domains that are allowed, and exactly what to add |
| **Your dashboard**, in the connection's own activity list | *"The chat bubble loaded on sparkly-pizza-a1b2.bolt.host, but that website is not on this connection's list… add it and it will work immediately"* |
| **The visitor**, if it ever gets that far | "This chat is not switched on for this website yet" — true, instead of blaming their internet |

And the session is now opened **the moment the bubble is drawn**, so the connection turns **Connected by itself** as soon as you load your own site. You no longer have to chat to it to find out whether your paste worked.

---

### Step 24. Get the snippet

1. On your site: **Channels** → find **Your website** → **Connect**
2. Type your website address. **Add your builder's preview address too, separated by a comma** — for example `joepizza.com, sparkly-pizza-a1b2.bolt.host`
3. Click **Continue**

You get a line like:

```html
<script src="https://www.hirealien.com/hirealien.js"
  data-agent-id="agt_xxxxxxxx"
  data-connection-id="conn_xxxxxxxx"
  defer></script>
```

The panel also has **"Where exactly does this go?"** and a field for adding another website later. **Manage** on the website card reopens that same panel — it used to navigate to a page that was never built.

### Step 25. Where it goes, by builder

**This is the part that went wrong.** The snippet has to become a real `<script>` tag on the page. In a React-style project that means the HTML file — **not a component**, because a component renders a tag without making it run.

| You built your site with | Paste it in |
|---|---|
| **Bolt**, Lovable, v0, Vite, plain React | `index.html`, just before `</body>` |
| **Next.js** | `app/layout.tsx`, at the end of `<body>` |
| **WordPress** | Appearance → Theme File Editor → `footer.php`, or any "insert header and footer code" plugin |
| **Shopify** | Online Store → Themes → Edit code → `theme.liquid`, before `</body>` |
| **Wix / Squarespace / Webflow** | The custom-code or footer-code setting |
| **A plain HTML file** | Before `</body>` |

> **If your builder strips the attribute** off script tags — a few do — set it in a global instead, before the script loads:
> ```html
> <script>window.HIREALIEN_CONFIG = { agentId: "agt_xxxxxxxx" };</script>
> <script src="https://www.hirealien.com/hirealien.js" defer></script>
> ```

### Step 26. What should happen

1. A chat bubble appears in the bottom corner
2. **The channel turns Connected by itself** — you do not have to chat to it first
3. Click it, type *"what are your opening hours?"*
4. The AI answers from your documents, in a few seconds

**That is Stage 4 passed.**

### If the bubble does not appear

**Open the browser console first — press F12, then the Console tab.** Every failure now prints there, in words naming what to do. Then:

| What the console says | What it means | Fix |
|---|---|---|
| *"not on your connection's allowed list"* | The bubble loaded, but this page's domain is not allowed. It names the domain. | Add that domain: website card → **Manage** → *Add this website*. Your dashboard's activity list says the same thing. |
| *"no data-agent-id was found"* | The tag is on the page but carries no agent id — a builder stripped it, or it was pasted into a component | Move it into `index.html` as in Step 25, or use `HIREALIEN_CONFIG` |
| **Nothing at all, and no bubble** | The script never loaded | Check the Network tab for `hirealien.js`. A 404 against *your own* domain means the snippet's address is relative — regenerate it from the dashboard |
| *"could not start a session"* | The chat is switched off, or the agent was deleted | Reconnect the website channel |
| Bubble appears, AI does not answer | The AI employee is not running on the owner's computer | Check the app says **Running** and has documents |

> **Testing without owning a website.** Put your snippet in an HTML file, serve it on `localhost` — `npx serve` in that folder does it — and open `http://localhost:3000`. `localhost` is always allowed. Opening the file directly with `file://` will not work, and that is the browser's rule, not ours: a `file://` page has no domain to check.

---

# PART 6 — STAGE 5: TEST YOUR ADMIN PANEL

**What you are proving:** you can see what every business is using and costing you, and switch any AI employee off.

### Step 27. Open it

```
https://yourdomain.com/admin-panel.html
```

Paste your `ADMIN_KEY` when it asks.

> **Why it is not linked from anywhere:** no customer should ever find this page. It is reachable only by knowing the address and the key.

> **One key for the whole panel.** Support tickets used to demand a second, differently named variable (`ADMIN_TOKEN`) and sent you off to set it even though you were already logged in. They read the same `ADMIN_KEY` as everything else now, and they are shown in the panel itself — see Part 10c.

**What is in the panel:** the control centre, AI usage by business, **Support tickets**, **Send a notification** (to one business or all of them), setup health, your data, and the admin activity log.

### The control centre — every business, what it costs, and the stop button

The first section of the panel is **Businesses — the control centre**. It is the screen you open to answer "what is happening on my platform right now".

**Four totals across the top:** how many businesses, how many AI employees between them, **AI spend this period**, and **voice minutes this period**.

**Then one row per business**, showing its name and email, its plan, how many AI employees it runs against how many seats it pays for, its **AI spend** (with the percentage of its allowance used), its **voice minutes**, and its conversation count. The figures **refresh themselves every 15 seconds**, so you can watch a call consume minutes while it is happening. There is a *Keep refreshing* tickbox if you would rather they held still.

**Click any business** to open its AI employees. Each one shows its role, whether it is running, which channels it is connected to, how many messages it has handled, and the real licence verdict — the same one the app is being given, so this screen cannot tell you something different from what the customer is experiencing.

### Freezing and unfreezing an AI employee

Each employee has a **Freeze** button, and a frozen one has **Unfreeze**. Freezing asks for a reason and records it; you cannot freeze without one, because a frozen business will ask why and an unexplained freeze is unanswerable a week later.

**A freeze takes effect on the very next customer, on every channel.** WhatsApp, Instagram, Messenger, the website widget, and the phone all stop. The caller hears a short spoken message rather than silence. The desktop app also stops the employee the next time it checks in, but the freeze does not wait for that or depend on it.

> **This was previously a button that did nothing.** Freezing wrote a flag and asked the desktop app to stop itself on its next poll. The function that answers "is this agent allowed to run" was written, exported — and called from nowhere at all. So between pressing Freeze and the app noticing, a frozen employee kept answering customers; an app that never checked in kept answering indefinitely; and the button itself appeared on no screen. Both halves are fixed: the server now refuses to hand work to a frozen employee, and the control above is how you do it.

### The one thing the admin panel cannot reach

**Documents.** A business's uploaded files, and the conversations its AI has, live on **that business's own computer** and never arrive at your server — so there is nothing here to show, and the panel has no way to ask for it. Everything else about a business is on this screen: its account, its agents, its billing, its usage, and its on/off switch.

That boundary is deliberate and it is worth being able to state plainly to a customer: you can switch their AI employee off, and you cannot read their files.

### The admin key is the most valuable secret you have

Not "a password for a dashboard". Behind that one key sits every business on your platform: their accounts, their customers' conversations, and — through **Download backup** — every Meta access token you hold, in one file. If it leaks, someone can read every business's customers and impersonate their AI.

So the door is built as a door. Each of these follows published security guidance, and each has tests that try to get past it:

| Rule | Why | Source |
|---|---|---|
| The key is accepted **in a header only**, never in a URL | A key in a URL is written into Render's own request log, your browser history, and the Referer header sent to any third party. OWASP states plainly that "simply using HTTPS does not resolve this vulnerability" | OWASP, *Information exposure through query strings in URL* |
| The key is compared in **constant time**, after hashing both sides | A plain `===` returns faster on an early mismatch, which is enough to recover the key one character at a time | Standard practice for secret comparison |
| **Lockout after repeated failures**, 15 minutes | A long key is only as strong as the number of guesses allowed per second | OWASP, brute-force guidance |
| A wrong key is told **nothing** — not "too short", not "close" | Any hint turns guessing into a guided search | — |
| Keys shorter than the minimum are **refused outright** | A six-character admin key that "works" is a false sense of safety | — |
| Every response is marked **`no-store, private`** and `noindex` | Otherwise a browser, CDN or proxy may keep a copy, and on a shared computer the next person reaches it with the back button, having never had the key | OWASP, caching of sensitive data |
| Every action that **changes something or takes data out** is logged | A door with no record of who came through is not a security door | OWASP, logging and monitoring |

**Two things that were wrong and are now fixed.** The payments self-check had its own copy of the authorisation that accepted the key **in the query string** and compared it with `!==` — so it wrote your admin key into Render's logs and leaked it through response timing. A second, weaker door into the same house is worth less than no second door; it now uses the real gate, lockout included. An existing test had been asserting that insecure behaviour, which is exactly how it survived.

### Step 27b. The three panels to check

| Panel | What it tells you | Check it |
|---|---|---|
| **Your data** | Whether your next deploy deletes every account | Should say *"The database survives a deploy."* If it warns instead, see Part 1 |
| **Admin activity** | Every backup, restore and change made behind your key, with the time | Press **Show activity**. Plain page views are deliberately not logged, so the entries that matter are not buried |
| **Is everything set up?** | Asks the AI, Telnyx, Meta and Safepay directly | Run it before any test |

> **Why the "From" column is a hash and not an address.** A network address is personal data. The only question that log needs to answer is whether two entries came from the same place, and a short one-way hash answers it without keeping an identifier for every visit.

**If you ever think the key has leaked:** change `ADMIN_KEY` in Render and save. That invalidates it immediately. Then press **Show activity** and look for a `GET /backup` you did not do — that is the entry that tells you whether anything was actually taken.

**If it says "The admin panel is not switched on for this deployment"**,
`ADMIN_KEY` is not set in Render, or is shorter than 24 characters. The
page now tells you this and what to do, but to save you the trip:

```
Render → your service → Environment → Add Environment Variable
  Key:    ADMIN_KEY
  Value:  (32 random characters — generate with: openssl rand -hex 32)
```

Save, wait for the restart, reload the page. **Everything on this page
is behind that key, including the three setup checks** — so if the key is
missing, none of the diagnostics in this manual are reachable. Set it
first.

> Five wrong keys from the same place locks that address out for fifteen
> minutes. That is deliberate. If you lock yourself out, wait or change
> `ADMIN_KEY` and redeploy.

### Step 27b. Check your setup from the panel, not a terminal

At the top of the panel, **Is everything set up?** has three buttons:

| Button | Asks |
|---|---|
| **Check phone (Telnyx)** | Is the key right, is there money, are numbers available — **and can Telnyx actually reach your server when a phone rings** |
| **Check channels (Meta)** | Are all five Meta settings right, **does the address Meta returns customers to actually answer over HTTPS** — and it prints the exact strings to paste into Meta |
| **Check payments (Safepay)** | Performs a real checkout and reports what is wrong |

Each shows `ok` or `fix` per item, and a `fix` line says exactly what to do.

> **Use the Meta one before touching the Meta dashboard.** It generates the App Domains, Site URL and all three redirect addresses from your own server, so there is nothing to adapt and nothing to mistype. Copy from there, not from this manual.

These used to need a terminal command with a header. They are buttons now.

**Two of these checks open a real connection rather than reading a
setting.** The Meta one opens `PUBLIC_BACKEND_URL` over HTTPS from the
server, and the Telnyx one does the same plus a live call to Telnyx with
your key. That is the difference between "the variable is set" and "it
works" — and it is what catches the certificate problem that produces
`ERR_SSL_VERSION_OR_CIPHER_MISMATCH` on Meta's screen. If the apex and
`www` spellings disagree, the check says which one to use.

### Step 28. What you should see

```
Pay OpenAI this month: $0.0044        Plan revenue: $160

Pizza Cafe      Standard   15/3500 min   0/6000 texts   AI $0.0044 of $45.00
  └ Order Taker   active    15 min        AI $0.0044     8 chats
```

Check each of these:

| Check | Why it matters |
|---|---|
| Your test business is listed with the right plan | Confirms billing wrote the plan correctly |
| Minutes match your call test | Confirms call billing works |
| Text replies match your message tests | Confirms text metering works |
| **AI cost is shown in dollars** | This is what you owe OpenAI — the number you top up against |
| Each AI employee is listed under its business | So you can see which one is costing what |

It refreshes every ten seconds. Send another WhatsApp message and watch the numbers move.

### Step 29. Test switching an agent off

**Why this exists:** if a customer's payment fails or they abuse the service, you need to stop their AI without touching their computer.

1. Find your test AI employee in the panel
2. Click **Suspend** (or **Switch off**)
3. Watch the app on your computer — **within about a minute** it stops and says it was switched off
4. Click **Approve** in the panel to switch it back on
5. The app lets it run again

**That is Stage 5 passed.** You now have everything proved.

### Step 30. One more thing to check — the AI key

If you have not yet set your own OpenAI key, do it now, because Stages 2–4 will have been using whatever was configured:

1. Go to **https://platform.openai.com/signup**, create an account, verify email and phone
2. **Settings → Billing → Add payment method**, add **$20**
3. **https://platform.openai.com/api-keys** → **Create new secret key** → name it `Hire Alien` → **copy it immediately** (OpenAI never shows it again)

Render → Environment:

```
MANAGED_AI_ENABLED   true
MANAGED_AI_KEY       sk-........
```

> **Why:** on Standard, Pro and Max **you** pay for the AI and customers never see a key. On Basic they paste their own OpenAI key into the app, and nothing of theirs touches your account.
>
> **Without credit on this account, nothing answers anywhere.** This is the single commonest reason a working setup suddenly goes silent.

**Which models are used** — set automatically, the same on every plan:

| Job | Model |
|---|---|
| Thinking: reading documents, deciding what to say | GPT-6.1 Sol |
| Holding the conversation on a call | `gpt-realtime-2.1` |
| Writing down what the caller said | `gpt-4o-transcribe` (the full one, not the mini) |

The thinking model moved up from GPT-5 mini in this release, deliberately
and at a real cost — about half a cent more per conversation. **PART 10d**
explains why, what it costs, and how to choose a different one.

---

# PART 6b — THE CRM: every conversation, recorded as it happens

**What you are proving:** every customer who writes or calls appears in the CRM straight away, under the right channel, with both sides of what was said — and that it is still there tomorrow.

This is what turns the AI from a chatbot into an employee. A chatbot answers and forgets. An employee leaves you a note about who called, what they wanted, and what was promised.

### Where it lives, and why

The CRM is on **the business's own computer**, in the app — not on your server. That is the privacy promise working as designed: customer conversations never leave the premises, and you as the platform owner cannot read them. It also means the CRM keeps working if your server is asleep or redeploying.

Open it in the app. **The tab is named after the job** — an order taker's says **Orders**, a complaint handler's says **Complaints**.

### Activity — the CRM as a list of things to deal with

**This is now its own section in the app, in the sidebar directly under Overview, and it covers every AI employee rather than living inside one of them.**

It replaces a screen that was accurate and the wrong shape. The old Customers view showed every conversation with its transcript open underneath, and nobody wants to read forty messages to work out that two pizzas need making.

**One card per piece of work.** Not per message — four messages from one customer are one card that grows, and two calls from the same number are two cards, because that is two pieces of work. The card carries:

| On every card | |
|---|---|
| **What kind of work it is** | Orders, Complaints, Appointments — the job of the employee that took it |
| **Which channel, and when** | *Today, 7:20 PM* — not "20 minutes ago" |
| **The headline** | What it actually is, in one line: *"2× Large pepperoni, 1× Garlic bread"* |
| **The customer** | Name, phone, email — on one line, because that is what you reach for |
| **The role's own details** | What was ordered and where it goes; or what the complaint is and how serious; or what is booked and when |
| **Notes** | Anything the AI noticed, and anything you wrote |
| **One action** | **Mark done** |

The detail rows come from the same role declaration the AI is told to capture from and your spreadsheet takes its columns from — so a card can never show a field the AI was never asked for, and the three cannot drift apart.

**And no conversation log.** The transcript is still kept in the record — it is the agent's memory, and the per-agent Customers screen still has it — but it is deliberately never drawn on an activity card.

#### An activity is an outcome, not a conversation

> *"No order is placed on this call, then why in the activity section does it show pending — it should work intelligently."*

Quite right, and the rule now matches your own description of this screen: *"one structured activity card based on the agent's role and **the outcome of the interaction**."* No outcome, no card.

A call where nothing was ordered is **not an order waiting to be fulfilled.** Putting it in Pending asks you to action something that does not exist, and buries the orders that are real among cards that say nothing.

| Counts as an outcome | Does not |
|---|---|
| What was ordered, what the complaint is, when the booking is | **Knowing who called.** A name and a number are how to reach somebody, not a thing to do |
| A reference the customer is holding — they may quote it | A conversation where nothing was captured at all |
| A note the AI wrote, or one you wrote | The AI answering "no" to a question |
| The AI flagging that a person is needed — that *is* the action | |

**Nothing is hidden by this.** Every conversation is still on the per-agent **Customers** screen, and the Activity section says plainly how many came to nothing:

> *"2 conversations produced nothing to action — no order, booking or complaint came of them. You can read them under each AI employee, in Customers."*

That line is deliberate. Quietly dropping those would also hide the failure they point to: a run of calls that produced nothing is exactly how you notice the AI is not getting anywhere with the calls it is taking — which is precisely the fault that produced this release.

#### Pending, then Completed

Everything lands in **Pending** and stays there until **a person** marks it done. Not the AI: it can take an order, but only you know whether the pizza was made.

Marking it done records **who** did it and **when** — *"done by the business, Today, 7:23 PM"* — because "who marked this done" is the first question asked when an order turns out not to have been made. Completed work moves to the Completed tab and stays fully readable there. Pressed by mistake? **Reopen** puts it back, changing nothing else about it.

> **The five statuses the AI writes** — new, in progress, waiting on the customer — still exist and still drive the per-agent screen. They are simply not what this list is sorted by, because at eight on a Friday evening a business owner needs two buckets, not five.

#### It keeps itself current

| Where | What updates |
|---|---|
| **Overview** | **Needs action** and **Completed today**, as tiles you can click straight through to the work |
| **The sidebar** | A badge on Activity, so work arriving while you are on another screen is noticed |
| **The Activity list** | Refreshes every 4 seconds while you are looking at it |

The list only redraws when something has actually changed, so it does not flicker or lose your place under your cursor every few seconds. A finished job also refreshes it the moment its spotlight notification appears.

If one of your AI employees is stopped, the list **says so** — *"Order Taker is not running, so anything it took is not shown here"* — rather than quietly leaving a day's orders out. A list silently missing work is worse than an empty one.

> **One fault found while building this, by driving the real app in a browser rather than reading the code:** startup chose which page to open *after* reading your agent list, so clicking **Activity** while the app was still loading bounced you back to the default page under your own cursor. Startup now defers to a page you have already chosen.

### Each job gets its own record — designed for that role

**This is the part that makes it a CRM rather than a chat log.** The screen is named after the job and shows what that job actually needs. An order taker's panel is called **Orders** and shows what was ordered; a complaint handler's is called **Complaints** and shows what the complaint is. Four things are on every record, whatever the role:

| Every record carries | Why it is always right |
|---|---|
| **Received on** | WhatsApp, Instagram, Messenger, website or phone. Never guessed — we already know it |
| **Time received** | An exact date and time, not only "20 min ago". A shop reconciling its day needs the clock |
| **Customer** | Name, phone, email and address as a labelled block — the name they *gave*, preferred over their account name |
| **Notes** | Anything that fits no field. The AI writes what it noticed; you can add your own at any time |

And then the role's own fields, in the order you would read them:

| Role | Panel | What it records |
|---|---|---|
| **Order Taker** | Orders | What they ordered (each item and quantity), order total, delivery or pickup, deliver-to address, wanted for, paying by, confirmed by customer |
| **Complaint Handler** | Complaints | What the complaint is, how serious, what happened, when it happened, order or account number, what was offered, what they want |
| **Customer Support** | Questions | What they asked, whether it was answered from your documents, what it was about, why it could not be answered, whether a person must follow up |
| **Receptionist** | Callers and messages | What it is about, who they want, where they are from, the message to pass on, what to call back on, whether it is urgent |
| **Appointment Booker** | Appointments | What they booked, date and time, with whom, how many people, confirmed, special requests |
| **Hiring Assistant** | Applicants | Applying for, experience, available from, allowed to work here, pay expectation, next step |
| **Custom** | Conversations | No fixed job, so no fixed fields: it shows whatever the AI captured |

> **Why this matters more than it sounds.** The record used to be the same shape for every role, built by turning the AI's own field names into words — so an order read `delivery_or_pickup delivery` and `order_complete true`. That is data, not a record of an order. Each role now declares its own record once, and that single declaration drives three things that used to be written separately: **what the AI is asked to capture, what the panel shows, and what a spreadsheet row carries.** They cannot drift apart, because they come from the same place.

### ⚠️ Why your call minutes read zero, and why they do not any more

**This was a one-line hole with a large consequence: a business could talk all month and their dashboard would show nothing.**

Minutes were counted in exactly **one** place — the carrier's "call completed" webhook. That webhook only arrives if a **Status Callback URL** is configured on the TeXML Application, and for a number attached by hand it usually is not. So calls were answered, the carrier billed them, and this product counted zero. Nothing errored, because nothing ran.

**The call itself knows how long it lasted the moment it ends.** That is now where minutes are counted, with no webhook involved and nothing to configure. The webhook path still counts too, for a call that somehow never reached the audio bridge.

> **Two sources could bill one call twice**, so both go through a single once-only write keyed on the call's own record, with the count and the "already counted" flag written together. A carrier that retries its webhook four times — and they do retry — cannot multiply your bill.

Minutes are counted the way every carrier bills them: **whole minutes, rounded up.** A 61-second call is two minutes. A call that never connected is zero, not one.

They land in three places at once, all of which already refreshed on their own and were simply being given nothing to show:

| Where | What you see | Refreshes |
|---|---|---|
| Your dashboard | Call minutes this month, what is left, and a breakdown per AI employee | every 10 seconds |
| The admin panel | Voice minutes per business and per agent, beside AI spend | every 10 seconds |
| **The app, Connect AI tab** | Phone minutes, replies and AI usage against your plan | every 4 seconds while open |

### The app's Connect AI tab was showing you something that did not apply

You were right that it had nothing to do with anything. That panel showed **prepaid credit** — "credit left", "used so far", and a button to buy more. Prepaid credit is the old pay-as-you-go pot from before plans included the AI. A business on a plan has never bought any, so it read as blank figures and an offer to sell them something they did not need.

It now shows **this month's actual usage against your plan**: phone minutes used and left, replies used and left, and how much of the AI allowance is gone — as bars that turn amber at 80% and red when spent, so you find out you are near the limit from the app rather than from a customer. The prepaid credit panel still exists, but only for an account that genuinely bought credit.

AI usage is shown as a **percentage, not in dollars**. The owner of a pizza shop does not know what a token costs and should not have to; what they need to know is whether they are about to run out.

### Your AI employee now knows what it did today

> *"When I ask it as a boss how many calls it picked up today, it gives a wrong answer, like it does not know."*

It was not answering badly — it had no data. The briefing handed to it when you open **Talk to your agent** carried messages handled, average reply time, tokens and documents indexed. It carried **nothing about the phone at all**, nothing broken down per channel, and nothing scoped to a day. "Today" was unanswerable, so the honest "I don't know" was the only correct answer available to it.

Two things were missing underneath that:

- **The app was never told a call had ended**, or how long it ran. Every line of every call arrived as it was spoken, but a transcript that stops looks exactly like a call still in progress — and with no duration there was nothing to add into minutes. The platform now tells the app the moment a call ends and how long it lasted.
- **The figures came from counters in memory**, which reset whenever the agent restarts. An employee that forgets its morning because it was restarted at lunch is no use to anybody. They now come from the records on your own machine.

So it can now answer, from its own records, across **three windows**:

```
- TODAY (since midnight):
    Conversations: 5
    Phone calls answered: 3, about 5 minute(s) on the phone in total
    By channel — Instagram: 1, WhatsApp: 1, the phone: 3
    Finished and recorded: 1 (1 order)
    Still going right now: 1
```

…plus the last hour and all time. Zero is stated rather than left out — *"Phone calls answered: 0"* — because a missing line is exactly what makes an employee say it does not know instead of saying "none today". And it is told plainly to answer from those figures rather than describing its own limitations when the number is sitting in front of it.

### On the phone, your AI now knows what job it has

**This was the biggest gap of the lot, and it explains a lot of what you heard on calls.**

On WhatsApp an Order Taker knew it was an order taker: what to collect, that it must take a name and a phone number, what counts as finished, and how to close properly. On the **phone**, the same business's AI employee got a *generic receptionist prompt* with none of that. It did not know its own job.

So the same employee was competent in writing and vague out loud — pleasant for two minutes, then hanging up with no name, no number, and never having said the order was confirmed.

The phone now gets the same conduct, written for speech:

- **Its actual job**, by role, and what to find out — one thing at a time, because a list of questions cannot be answered out loud.
- **The details the business cannot act without** — name, phone number, delivery address — and it **reads a phone number back** to check it heard it, because one wrong digit means nobody can call back.
- **A proper close**: it says plainly that the order is confirmed, gives a reference, reads it **slowly, letter by letter** and offers to repeat it, because somebody is writing it down while holding a phone.
- **Never repeating itself**, never asking twice for something already said, and saying "I didn't catch that" instead of guessing.

> **The reference the caller is read is now the reference the record is saved under.** It used to mint a *separate random one* — so the customer wrote down one number and your record carried another, and quoting it found nothing. Both are now derived from the call, so a customer who orders by phone and then messages about it quotes one number and you find one record. References avoid characters that are misheard out loud: no 0/O, no 1/I.

The two halves ship in two different packages — the server and the app — so neither can import the other. A conformance test (`test/voice-role-conduct.test.js`) reads **both** and fails if they ever disagree about what a role is, what it must collect, or what its references look like. Duplication without a test is how two halves of one idea quietly stop agreeing.

### Finishing a job properly — what changed, and why it was wrong

Until this version your AI employee was taught how to **gather** and never taught what **done** looks like. Every role said: ask for the next missing thing, read the order back, ask them to confirm. Not one of them said what to do once the customer said yes.

So at the moment of confirmation the AI had no instruction to follow, and fell back on the most recent thing it had written: its own summary. The customer said *"yes, that's right"* and got the summary again. It reads as not listening, which is the one thing a customer will not forgive.

Two more faults sat behind the same complaint:

- **It did not ask for name and phone.** The order role was told to collect contact details *"only if the business's documents indicate these are needed"*. A menu never says "we need the customer's phone number" — it is too obvious to write down. So the condition was almost never met, the AI almost never asked, and you were handed orders you could not fulfil. **Contact details are now required by the job, not by your documents.** (The one exception is Customer Support: demanding a phone number from someone asking what time you close would be obstructive, so it only collects them when the matter is being handed to a person.)
- **There was no reference to give.** Left to itself a model invents one, and an invented reference is worse than none — the customer quotes it back and nobody can find it. **The reference is now generated by the app** and handed to the AI to use word for word, so the one the customer was told is the one in your record. The same conversation always produces the same reference, and they avoid characters that are misheard out loud (no 0/O, no 1/I), because somebody is going to read one back over the phone.

Now, the moment a customer confirms, every role closes the same way:

1. Says plainly that it is done — *your order is confirmed and has gone through* — as a fact that has happened, not something about to happen.
2. Gives the reference, and says it is theirs to quote.
3. Says what happens next — that the kitchen is preparing it, when someone will call back, what to bring to the appointment.
4. Thanks them, and leaves one short opening in case they need anything else.

And explicitly does **not**: repeat the itemised summary, ask them to confirm twice, or ask a new question about a job that is finished.

| Role | Calls it | Reference |
|---|---|---|
| Order Taker | order | `ORD-…` |
| Complaint Handler | complaint | `CMP-…` |
| Appointment Booker | booking | `APT-…` |
| Receptionist | message | `MSG-…` |
| Hiring Assistant | application | `APP-…` |
| Customer Support / Custom | question / request | `REF-…` |

Three rules apply to every role, in every message, not only at the end: **never repeat a message already sent**, **never ask again for something already given**, and **ask one thing at a time** — a list of questions in one message reads as a form, not a conversation.

> **Written once, not seven times.** You said *"same for every other role"*, so this lives in one shared file that every role uses. Seven copies drift, and a fix applied to six of them reads, from where you are sitting, exactly like the bug never being fixed.

### When a job is done, the app says so — loudly

> *"When an order has been taken, or a complaint is registered successfully, or any other task is done by any agent of any role, the business gets a notification on the app, spotlighted, so the business is urgently notified with all the details."*

The moment any role finishes a job, a card appears in the app — bottom-right, over whatever you are doing — and **stays there until you acknowledge it**. That is the whole point: the desktop notification that existed before disappears by itself, can be suppressed by Windows focus settings, and on a busy shop computer slides past behind whatever is open. A pizza going cold because nobody looked up for ten seconds is the exact failure this product exists to prevent.

The card carries what you need to act without opening anything else:

- **What was finished**, as a headline you can read at a glance — *Order confirmed*, *Complaint registered*, *Booking confirmed*.
- **One plain sentence** describing it, written by the AI that took it.
- **Who it was** — name and phone together, because that is what you reach for when you need to call back.
- **The details** — every item and quantity, the total, delivery or pickup, the address, when they want it, how they are paying. A complaint shows what it is, how serious, and what they are asking for.
- **Which channel** it came in on, and **the reference** the customer is holding.

Two buttons: **Open in Customers** jumps straight to the full record, and **Got it** dismisses the card. `Esc` dismisses the newest. A complaint is drawn in amber rather than blue, because colouring a complaint like a sale reads as the app not understanding your business.

If several jobs finish at once — a Friday night — the newest four are shown and the rest are counted beneath them (*"and 3 more in Customers"*), because a screen covered in cards is as unreadable as no card at all.

> **A finished job is now a different event from a captured detail.** Before this, every detail the AI picked up mid-conversation — an item here, a phone number there — raised the same quiet notification as a confirmed order, so you could not tell which one meant *start cooking*. Details stay quiet; **finished jobs are urgent and spotlighted.** A closing *"yes, confirmed"* often captures nothing new at all, so a completed job is announced even when that final message added no new field — which is exactly the message that used to be missed.

### Notes, and where they are not

The notes box is on every record and always present. The AI writes into it when it notices something that fits no field — *"gate buzzer is broken, call on arrival"*, *"second complaint from this customer this month"*. You can type your own and press Enter.

Notes are deliberately **not** part of the conversation. An owner's note used to be pushed in among the customer's messages, where it was buried and scrolled away during a long call. They are their own list now, each stamped with who wrote it and when.

### What is recorded, and when

| | |
|---|---|
| **When** | On the customer's **first message**, not when an order completes. Someone who asks a price and goes quiet is exactly who you want to chase |
| **Channel** | The real one — whatsapp, instagram, messenger, website or phone. Filed under the wrong channel, a record is worse than missing, because it is confidently wrong |
| **Who** | Their WhatsApp number, Instagram id, or phone number, so there is somebody to call back |
| **Both sides** | The customer's words *and* the AI's replies. A business that cannot see what its AI promised cannot stand behind it |
| **Calls** | Recorded like any message, carrying the call id so it matches the recording |
| **Status** | `new` → `in_progress` → `waiting_on_customer` → `done`, or `needs_attention`. A fresh enquiry is never created as `done` |

One customer is **one record**, updated — not a new row per message. Two customers on the same channel never share a record.

### Step 28. Test it in four minutes

1. Message the business from your tester account on WhatsApp. Ask a price.
2. Open **Customers** in the app. The enquiry should be there **within a second or two**, under **whatsapp**, showing your number.
3. Open it. You should see **both** your question and the AI's answer.
4. Send a second message. It must join the **same** record, not create a new one.
5. Mark it **Done**. It should stay done.
6. **Close the app completely and reopen it.** The record must still be there — the CRM is read back from disk on start.

If step 6 loses the record, stop and tell me: that is the CRM's one job.

### Google Sheets, and a trap worth understanding

If a business connects a Google Sheet, each record is also appended there as a row.

That path had a real security hole, and it is fixed. The Sheets API is called with `valueInputOption=USER_ENTERED`, which Google's own reference defines as *"the values will be parsed as if the user typed them into the UI"*. Typing `=IMPORTRANGE(...)` into a cell does not store that text — **it runs**. So a customer messaging the business could have placed a live formula in the owner's spreadsheet: pulling data out of their other sheets, or showing a link that appeared to come from the business. OWASP calls this formula injection.

Every value is now neutralised before it becomes a cell. The characters OWASP lists as dangerous at the start of a cell — `=` `+` `-` `@`, tab, carriage return, line feed, and the full-width variants `＝＋－＠` — are marked as text with a leading apostrophe, which Sheets does not display.

> **Why not just use Google's `RAW` option, which stores everything unparsed?** Because then every number arrives as text, and the owner's own `SUM` over their order totals silently returns zero. A CRM whose figures cannot be added up is not much of a CRM. So values are neutralised individually and genuine numbers are left alone — including negative ones, since a `-50` refund is a number the owner wants to total, while `-=1+1` is not a number at all.

**The CRM itself always shows exactly what the customer typed**, unaltered — including, if it ever happens, an attempt at this. The neutralising happens only at the spreadsheet boundary, because the owner needs to see the truth of what was sent.

---

# PART 7 — STAGE 6: GO TO PRODUCTION

Everything is proved. Now make it real and permanent.

### Step 31. Upgrade Render — this is not optional

**Why:** on the free tier your customers' accounts are deleted every time the service sleeps. A paying customer would lose everything.

1. Render → your service → **Settings**
2. Scroll to **Instance Type** → **Change**
3. Choose **Starter — $7/month** → confirm

### Step 32. Add a permanent disk

**Why:** even on a paid plan, the files in your app folder are replaced on every deploy. The database needs a disk that survives.

1. Render → your service → **Disks** → **Add Disk**
2. Name: `data`
3. Mount path: `/var/data`
4. Size: **1 GB** (about $0.25/month — room for thousands of accounts)
5. Save

Then Render → **Environment**:

```
DB_FILE   /var/data/db.json
```

> **Do this before your first customer.** Moving the database later means copying it by hand.

### Step 33. Turn on HTTPS enforcement

Only once the padlock shows in your browser:

```
FORCE_HTTPS   true
```

### Step 34. Switch Safepay to real money

1. Go to **https://getsafepay.com/dashboard/login** — the **live** dashboard. Sign up if you have not.
2. Complete whatever business verification they ask for
3. **Developers → API keys** — copy the live public and secret keys
4. **Developers → Webhooks → Add endpoint** — the same URL as Step 4, and copy the new signing secret

Render → Environment — **replace all four**:

```
SAFEPAY_API_KEY         sec_... (LIVE public key)
SAFEPAY_SECRET_KEY      ....... (LIVE secret key)
SAFEPAY_WEBHOOK_SECRET  ....... (LIVE webhook secret)
SAFEPAY_ENVIRONMENT     production
```

5. Run the self-check again (Step 5) — it must say ready
6. **Make one real payment with your own card.** Refund yourself afterwards from the Safepay dashboard.

> **Do this real payment from the exact address your customers will use** — `https://www.hirealien.com`, not the Render address and not the bare domain. Not because it would break (the return address is now taken from whichever address you are browsing, which is what fixed the sign-out), but because paying once from the real address is the only way to confirm the whole journey end to end: checkout, the signed webhook, the plan switching on, and the dashboard saying so.

**Two things to check on this live run, because they are the ones that only show up with real money:**

| Check | What right looks like |
|---|---|
| You stay logged in on the way back | The dashboard appears with *"Payment received — thank you"*. If you are asked to log in, you will be told your payment went through and brought back to the same page — which still works, but means the webhook address wants checking |
| The webhook arrived | The plan appears within a few seconds without you refreshing. The webhook is the only thing that grants a plan; the browser's return never does |

### Step 35. Take Meta live

**Why:** until this is done, only people with a role on your app can connect. No real customer can.

1. Meta app dashboard → **App Review** → **Permissions and features**
2. For each of the eight permissions from Step 11, click **Request advanced access**
3. Each asks for:
   - **How you use it** — write plainly, for example: *"Businesses connect their own WhatsApp Business account so our AI assistant can reply to their customers' messages on their behalf."*
   - **A screen recording** — record yourself pressing Connect on your site, going through Meta's window, and showing the message being answered. Any screen recorder works.
4. Complete **Business Verification** — Meta checks your company documents. Have your registration papers ready.
5. When approved, top of the dashboard → toggle **Development** to **Live**

> **This takes days to weeks.** Nothing you do speeds it up. Start it the moment Stage 2 passes.

### Step 36. Turn on renewal reminder emails

**Why:** a plan payment covers 31 days and Safepay does not recharge the card. Without reminders, a customer's AI goes quiet mid-week and they find out from a complaint.

Pick any email provider with a free tier — **Brevo**, **Mailgun** or **Resend**. Create an account, verify your domain, and find their SMTP details.

Render → Environment:

```
SMTP_HOST   smtp.yourprovider.com
SMTP_PORT   587
SMTP_USER   your-smtp-username
SMTP_PASS   your-smtp-password
MAIL_FROM   "Hire Alien <noreply@yourdomain.com>"
```

Your customers then get three emails automatically: seven days before, two days before, and on the day the plan ends. Each is sent once.

> **Until this is set, nothing is sent** — and the server says so in its log. Nothing is marked as sent either, so the moment email works the pending reminders go out properly.

### Step 37. Make the app download work

See **Part 8** — it needs one setting and one upload.

### Step 38. The final checklist

- [ ] Render is on **Starter**, not Free
- [ ] A **1 GB disk** is mounted at `/var/data` and `DB_FILE` points at it
- [ ] `FORCE_HTTPS` is `true` and the padlock shows
- [ ] Safepay is on **live** keys with `SAFEPAY_ENVIRONMENT=production`
- [ ] You have made **one real card payment** and refunded it
- [ ] That payment was made **from the address your customers use**, and you stayed logged in on the way back
- [ ] Telnyx has enough balance for **one number per AI employee** your customers create — about $1.15 each a month, bought automatically at creation and given back when an employee is deleted
- [ ] Meta app is **Live** and all eight permissions approved
- [ ] OpenAI has credit, and `MANAGED_AI_KEY` is set
- [ ] Twilio has funds
- [ ] SMTP is set and you have received one reminder email
- [ ] The app download works from your site
- [ ] A lawyer has read `terms.html` and `privacy.html`
- [ ] You have signed up as a customer yourself, end to end, on the live system

When every box is ticked, you can onboard your first real customer.

---

# PART 8 — MAKING THE APP DOWNLOAD WORK

## If GitHub is refusing your push right now — read this first

**Symptom:** GitHub Desktop says a file is over 100 MB and the push fails.

**Cause:** the Windows app, about 105 MB, ended up in `website/downloads/`. GitHub refuses any single file of 100 MB or more. That was my mistake — I put it there in an earlier version so your site would always serve the current app, and it made the project unpushable. **The deploy zip no longer contains it.**

### Fix it in two minutes

**Step 1 — delete the file from the folder.** In your project, delete:

```
website/downloads/HireAlien-Windows.zip
```

Keep your own copy somewhere else first — you need it for Step 3. Nothing breaks: the server never needed it there.

**Step 2 — if the push STILL fails, git is already tracking it.**

This is the part that catches people. `.gitignore` only ignores files git is **not yet tracking**. If the app was added to the repository before the ignore rule existed, git keeps carrying it and the push keeps failing even after you delete it — because the old version is still in the history of your pending commit.

In GitHub Desktop: **Repository** menu → **Open in Command Prompt** (or Terminal), then:

```
git rm --cached website/downloads/HireAlien-Windows.zip
git commit -m "Stop tracking the app installer"
```

Then push again from GitHub Desktop. `--cached` matters: it tells git to stop tracking the file **without deleting your copy**.

> **If the push still fails after that,** the file is in an *earlier commit* that has never been pushed. The simplest honest fix is to start the repository's history fresh: in GitHub Desktop, create a **new** repository from your project folder (with the file already deleted) and push that. You lose the local commit history, which for a project that has never been pushed costs you nothing.

**Step 3 — put the app where it belongs:** a GitHub Release, as below. Your site then points straight at it, and your repository stays small and fast to deploy.

### Checking you are safe before you push

Your `.gitignore` already contains `website/downloads/*.zip`, so a fresh clone cannot hit this again. There is also a test that fails if any file in the project reaches GitHub's limit:

```
cd backend && npm test
```

It reports the offending file by name and size, so this can never silently come back.

---

**The problem:** the Windows app is about **105 MB**. GitHub refuses any file over 100 MB, so it cannot live in your repository — which is why the download button on your site does nothing until you do the steps below.

**The fix:** host it as a GitHub **Release**, which is free and has no such limit, then tell your server its address.

### Step 39. Upload the app as a Release

1. Go to your repository on GitHub
2. Click **Releases** on the right, then **Create a new release** (or **Draft a new release**)
3. **Choose a tag** → type `v1.0.0` → **Create new tag on publish**
4. Release title: `Hire Alien 1.0.0`
5. Drag **`HireAlien-Windows.zip`** (provided separately with this manual) into the **Attach binaries** box
6. Wait for the upload bar to finish — it is 103 MB, give it a few minutes
7. Click **Publish release**

### Step 40. Copy the download address

1. On the published release, **right-click** the `HireAlien-Windows.zip` file
2. Choose **Copy link address**

It looks like:

```
https://github.com/YOURNAME/hirealien/releases/download/v1.0.0/HireAlien-Windows.zip
```

### Step 41. Tell your server

Render → Environment:

```
APP_DOWNLOAD_URL       https://github.com/YOURNAME/hirealien/releases/download/v1.0.0/HireAlien-Windows.zip
APP_DOWNLOAD_SIZE_MB   103
```

**Save Changes.**

> **Why the size:** it is only shown on the button, so a customer on a phone knows what they are about to download.

### Step 42. Check it

1. Open `https://yourdomain.com/deploy.html` (or **Get the app** from the dashboard)
2. You should see **Download for Windows — 103 MB**
3. Click it. The file should download.

> **Windows will warn about an unrecognised publisher.** This is expected — the app is not code-signed yet. Your customers click **More info** → **Run anyway**. The page tells them this. Code signing costs a few hundred dollars a year and can wait.
>
> **If it still says "not set up yet":** the variable name is misspelled, or Render has not finished restarting. The page names the variable it is looking for.

### Updating the app later

Publish a new release with a new tag, copy the new link, update `APP_DOWNLOAD_URL`. Customers always get the newest version.

---

# PART 9 — EVERY SETTING, IN ONE LIST

For when you need to check what is set. All go in **Render → Environment**.

### Needed from the start

```
JWT_SECRET                40+ random characters
ADMIN_KEY                 30+ random characters — your admin panel password
PUBLIC_BACKEND_URL        https://yourdomain.com
```

`PUBLIC_BACKEND_URL` does more than you might expect. Besides telling
Meta and Telnyx where to deliver, it is the address the server uses to
keep itself awake — so without it a free instance sleeps after 15
minutes and **the first call after a quiet spell is never answered**,
because a carrier waits about two seconds and waking takes about a
minute.

```
KEEP_AWAKE                true (default) — set to false to let the server sleep
```

### Three settings to add before you take a customer

```
CHANNEL_SECRET_KEY        openssl rand -hex 32   — the key to the token vault
SECURITY_CONTACT_EMAIL    security@yourdomain.com — where vulnerability reports go
FORCE_HTTPS               not needed: now on by default on a live https deployment
```

`CHANNEL_SECRET_KEY` is what encrypts every business's Meta access tokens. Without it the vault falls back to `JWT_SECRET`, which works but ties the two together — rotating your login secret would then make every stored token unreadable at the same time, and every business would have to reconnect.

> **It is now safe to add this at any point, including with customers already connected.** That was not true before this release: adding it changed the key out from under everything already encrypted, and every channel went unreadable the moment you redeployed — silently, because an unreadable token returns nothing rather than raising an error. A token is now read with the key in use and, failing that, with the others, so it keeps working and is re-encrypted under the new key by itself. **Once set, never change it again.**

`FORCE_HTTPS` no longer needs setting. Unencrypted connections are redirected automatically whenever `NODE_ENV=production` and your public address is `https://`, because Meta's security requirements call for redirecting or blocking them. Set `FORCE_HTTPS=false` only if a certificate is still being issued and the redirect would send visitors to a certificate warning.

```
META_GRAPH_VERSION        v26.0 (default) — only change this if Meta retires it
VOICE_VAD_EAGERNESS       auto (default) — how long a call waits before replying
```

**`VOICE_VAD_EAGERNESS` is the one number worth trying on a real line.** It caps how long turn detection waits through silence before deciding the caller has finished, and that wait is the pause almost one for one: 800 ms of waiting is 869 ms before the caller hears anything. `auto` is the default and lands inside the 300–700 ms band. Set it to `low` if your callers tend to pause mid-sentence and you would rather wait than risk a fragment; `high` if you want the fastest possible reply. It takes effect on the next call, with no redeploy.

**Why that last one exists.** Meta retires each Graph API version about two years after it ships, and when it goes, *every* Meta call stops at once — messages stop arriving and replies stop being delivered, together, with no warning. The version used to be written into eleven different files. It is now one setting, so if Meta ever emails you a retirement notice you change this one value in the Render dashboard and save. No new zip, no redeploy, no code.

### Stage 1 — billing

```
SAFEPAY_API_KEY           sec_... (the PUBLIC key)
SAFEPAY_SECRET_KEY        the secret key
SAFEPAY_WEBHOOK_SECRET    from the Webhooks tab
SAFEPAY_ENVIRONMENT       sandbox   →   production when live
```

### Stage 2 — channels

**Route 1 — Fiwano.** One setting, and you are done. No Meta app.

```
FIWANO_API_KEY            starts with mip_live_
FIWANO_API_BASE           leave blank unless Fiwano says otherwise
```

**Route 2 — directly to Meta.** Needs App Review and Business Verification first.

```
META_APP_ID               from App settings → Basic
META_APP_SECRET           from App settings → Basic
META_CONFIG_ID            from the login configuration
META_WEBHOOK_VERIFY_TOKEN any phrase you choose
WHATSAPP_TOKEN_KEY        64 random characters — never change this
```

If both are set, Fiwano is used for new connections and Meta is the fallback. Channels already connected one way keep working that way.

**Route 3 — Instagram on its own, with no Facebook Page.**

```
INSTAGRAM_APP_ID          App Dashboard → App settings → Basic → Instagram app ID
INSTAGRAM_APP_SECRET      the same page → Instagram app secret
```

These are **not** `META_APP_ID` and `META_APP_SECRET`. Different values, on a different page of Meta's dashboard, and mixing them up costs an afternoon — so when either is missing the app tells you which one by name and warns that they differ.

Add the redirect address in the App Dashboard too, under the Instagram product's Business Login settings, exactly as written, with no trailing slash:

```
https://yourdomain.com/api/oauth/instagram/callback
```

With these set, **Connect Instagram** sends the business to Instagram's own sign-in screen. No Facebook Page, no Facebook Login, no linking two Meta products in a settings screen on a third. Without them, Instagram keeps using the Facebook-Page route exactly as it does today — and every Instagram account already connected that way keeps working either way, because which route a connection used is written on the connection itself.

```
INSTAGRAM_GRAPH_VERSION   follows META_GRAPH_VERSION unless you set it
```

**The sixty-day clock, which the server winds for you.** An Instagram Login token lasts sixty days and, once expired, **cannot be renewed** — the business has to connect again. The server checks every six hours and renews any token past thirty days old, which leaves a full month of further chances. If renewals keep failing and a token is within ten days of expiring, it appears in that agent's connection log while there is still time to act.

### Stage 3 — phone

```
VOICE_PROVIDER            telnyx
TELNYX_API_KEY            starts with KEY
TELNYX_PUBLIC_KEY         from Account → Keys
```

**Two optional dials, only if you ever need them:**

```
VOICE_HALF_DUPLEX_TAIL_MS  250   (the default; leave it unset)
MANAGED_AI_STT_MODEL       gpt-4o-transcribe   (the default; leave it unset)
VOICE_TURN_DETECTION       unset (the default; leave it unset)
```

The second is which speech model writes down what your callers say. The full one is the default on purpose — see Part 10b — and `gpt-4o-mini-transcribe` is the cheaper, less accurate alternative if you ever want it.

The third decides **how the AI knows you have finished speaking**, which turns out to be the single setting that most affects whether a call feels intelligent — see **PART 10d**. Left unset it uses semantic turn detection and falls back by itself if your OpenAI account cannot. Set it to `server` to force the older silence-based detection, or `semantic` to insist on the better one and be told loudly if it is refused.

This is how long the AI keeps the line to itself *after* it has finished speaking, to cover the carrier's own audio buffer. Leave it alone unless one of two things happens on real calls: if the AI still catches a little of its own voice at the end of a sentence, raise it (to `400`); if callers find they have to pause a beat before the AI hears them, lower it (to `150`). Every millisecond of it is time a caller can speak and not be heard, which is why the default is as short as it is.

### The AI

```
MANAGED_AI_ENABLED        true
MANAGED_AI_KEY            sk-... your OpenAI key
```

### Production only

```
DB_FILE                   /var/data/db.json   (after adding the disk)
FORCE_HTTPS               true                 (after the padlock appears)
SMTP_HOST / SMTP_PORT / SMTP_USER / SMTP_PASS / MAIL_FROM
APP_DOWNLOAD_URL          your GitHub Release link
APP_DOWNLOAD_SIZE_MB      103
```

### The one setting to add while you are still testing

```
PHONE_NUMBERS             reuse-only
```

A new AI employee is given a spare Telnyx number your account already
pays for, and if there is no spare it **does not buy one** — it refuses
and names every number it looked at and why each was passed over.
**Delete the variable and redeploy to revert.** That is the whole undo.
See PART 10e.

### Settings you will probably never need, listed so you know they exist

```
MANAGED_AI_MODEL          gpt-6.1-sol (default). gpt-6-astra for the
                          flagship at five times the price;
                          gpt-6.1-terra to go cheaper. See PART 10d.
VOICE_LOOKUP_TIMEOUT_MS   6000 (default). How long a caller waits in
                          silence while the agent checks your documents
                          before it gives up and says so. Raise it only
                          if your computer is genuinely slow — every
                          millisecond of it is dead air on a live call.
VOICE_NOISE_REDUCTION     unset (default: handset). Set to far_field for
                          a business whose callers are mostly hands-free,
                          or off to send the audio through untouched.
VOICE_TURN_DETECTION      unset (default). Calls use semantic turn
                          detection and fall back by themselves if your
                          OpenAI account cannot. Set to "server" to force
                          silence-based detection, or "semantic" to insist.
WEBSITE_RECONFIRM_MS      60000 (default). How often a website connection
                          card is re-checked against the database while
                          the chat is being used. Lower costs more reads;
                          there is no reason to change it.
ALLOWED_ORIGIN            https://www.hirealien.com — LEAVE THIS SET.
                          It locks the dashboard API to your own site.
                          The website chat widget is exempt by design and
                          does not need you to loosen it. See PART 10d.
```

### Do not set

```
TWILIO_* variables        only needed if you switch VOICE_PROVIDER back to twilio
SAFEPAY_HOST              worked out from SAFEPAY_ENVIRONMENT
SAFEPAY_PLAN_ID           no longer used
```

---

# PART 10 — THE PLANS

All four live in one file, `backend/plans.js`. Change them there and the website, the checkout and the payment confirmation all follow.

| Plan | Price | Voice minutes | Text replies | AI |
|---|---|---|---|---|
| **Basic** | $89 | 3,500 | 5,000 | **not included** — their own OpenAI key |
| **Standard** | $160 | 3,500 | 6,000 | included |
| **Pro** | $299 | 7,500 | 11,000 | included |
| **Max** | $499 | 11,000 | 16,000 | included |

Every plan includes one phone number and all five channels.

### When an allowance runs out

| Runs out | What the customer sees |
|---|---|
| Voice minutes | Callers hear a short polite message; the AI does not answer calls until next month |
| Text replies | *"Your plan includes 6,000 text replies a month and they are now used up. Your AI employee starts answering again next month, or upgrade your plan to carry on now."* |

Counted separately — running out of one leaves the other working. Both meters are on the customer's Dashboard and Billing pages and turn red past 90%.

### What you earn

Per customer per month, if they use the whole allowance:

| Plan | They pay | OpenAI costs you | Twilio costs you | You keep about |
|---|---|---|---|---|
| Basic | $89 | $0 (their key) | $31 | **$58** |
| Standard | $160 | $45 | $31 | **$84** |
| Pro | $299 | $90 | $65 | **$144** |
| Max | $499 | $140 | $95 | **$264** |

Most customers use a fraction of their allowance, so real margins are higher. **Watch the admin panel** — it shows the real OpenAI cost as it accrues and flags anyone at 80% of budget.

---

# PART 10c — THE DASHBOARD, THE APP, AND THE TWO ADMIN SETTINGS

## 1. Your two admin questions, answered

### "Support tickets says: set admin token in the backend .env"

**You had already set a key. There were two names for it.**

Every other part of the admin panel authenticates with **`ADMIN_KEY`** — that is what the manual tells you to set and what the panel's own login box asks for. The support-tickets route alone demanded a *second, different* variable called `ADMIN_TOKEN`. So an owner who had set the panel up correctly, and was logged into it, hit a dead end telling them to go and configure something they had never heard of.

**What you need to do now: nothing.** Tickets read the same `ADMIN_KEY` as everything else, and they are shown **inside the control panel** — a *Support tickets* section with a *Show tickets* button, using the key you already typed. There is nothing to enter twice and no second secret to keep. (`ADMIN_TOKEN` still works if you ever set it, and the old `admin.html` page still works too.)

### "Rotating your channel secret does not make every business sign up again — set something in the backend env"

That is the admin panel's **Your data** section advising you to set **`CHANNEL_SECRET_KEY`**. Here is the whole of it.

Your customers' Meta access tokens are encrypted before they are stored. The key for that comes from the first of these that is set:

```
CHANNEL_SECRET_KEY   →   WHATSAPP_TOKEN_KEY   →   JWT_SECRET
```

With only `JWT_SECRET` set, one secret is doing two jobs: signing logins *and* protecting tokens. The day you ever want to rotate `JWT_SECRET` — to sign everyone out, say, or because it leaked — **every stored channel token becomes unreadable in the same moment**, and every business has to reconnect WhatsApp, Instagram and Messenger.

**What to do:**

1. Generate a value: `openssl rand -hex 32`
2. Render → your service → **Environment** → Add Environment Variable
3. Name it `CHANNEL_SECRET_KEY`, paste the value, **Save Changes**
4. Let it redeploy

**Then leave it alone forever.** It is the key to your customers' tokens; changing it later is the exact thing it exists to prevent.

> **This was dangerous advice until this release, and following it would have broken your product.** Adding the variable changed the key out from under everything already encrypted, so every connected channel went unreadable the instant you redeployed — **silently**, because an unreadable token returns nothing rather than raising an error. The channels would have carried on *looking* connected and simply stopped working.
>
> Now a token is read with the key in use and, failing that, with the others. So a token written under `JWT_SECRET` is still readable after you add a dedicated key, and is re-encrypted under the new one by itself. Nothing is weakened: each candidate still has to produce a valid authentication tag, which a wrong key cannot. A test adds the variable to a running deployment and fails if a single token stops being readable.

---

## 2. The dashboard

### The usage cards were not the only problem — they could not load at all

**Your report: "the layout of the AI usage card, voice minutes etc is not professional, the text you can see is not professional."**

Both true. The five cards were five identical boxes in one row, so at laptop width "1,240 of 3,500" wrapped onto two lines inside a box the same size as the one holding an email address — and a figure that wraps looks broken however correct it is.

**But underneath that was something worse.** The route the dashboard calls to draw those cards, `/plans/mine`, returned **HTTP 500 for every business inside its free trial**. A trial is deliberately an *active allowance* — that is what lets a trial demonstrate the product — but there is no plan *record* during one, and three lines read fields off that missing record without checking. So every brand-new customer, for their whole first fifteen days, saw **"Could not load right now"** where their figures should be.

Every test created a plan first, which is why nobody caught it. It was found by opening the real dashboard in a real browser as a brand-new signup.

**What the top of your dashboard looks like now:**

| | What changed |
|---|---|
| **Call minutes** and **Message replies** | The two things that *run out* are now the primary pair: a large figure, the allowance beside it in smaller type, a percentage, and a bar. These are what you open the page to check |
| **Your plan** and **AI employees** | Secondary and narrower, because they are facts rather than meters. A trial now says **"Free trial · 11 days left"** instead of inventing a renewal date |
| **Your account** | Gone from the row — an email address is not a statistic |
| Every label | Says what the number *is*, without "this month" repeated four times down the row |

### The bell

**Your request: "there is no notifications alarm-type icon in which notifications from the admin or other regarding account come into."**

There was nowhere to tell a business anything at all. It is at the **top right of your dashboard**, with a count on it when something is unread.

| What arrives there | When |
|---|---|
| **Your call minutes are 90% used** / **used up** | Raised automatically as you approach the limit — once, not once per page load |
| **Your replies are 90% used** / **used up** | The same |
| **Anything you send from the admin panel** | A new *Send a notification* section: one business by id, or every business at once |

Opening the panel marks them read. A repeat of the same warning updates the existing one instead of stacking up, because a bell that repeats itself is a bell nobody reads.

### The activity graph

**Your request: "there is no AI activity graph shown anywhere — it should be real, up-to-date daily activity performance, and its goal is to improve every second, every response, every functionality."**

It is under the usage cards, switchable between **14 and 30 days**.

Every bar is counted from records that survive a restart — messages from each employee's own per-day counters, calls from the call records. A day with no work is drawn as a **zero**, not skipped, because a gap in a graph reads as missing data.

And it carries the part that makes it about *improving* rather than about volume: each headline figure is shown **against the same figure for the period before it**.

| Figure | What it tells you |
|---|---|
| Messages answered | With ▲/▼ against the previous period of equal length |
| Calls answered | The same |
| Minutes on calls | How much phone time it actually took |
| **Average reply** | With the trend **flipped so up always means better** — a reply time that halved reads as ▲50%, not ▼50% |
| **Handled without a person** | The percentage it coped with alone. The one figure that says whether it is working, rather than how busy it was |

---

## 3. The app

### The stats were not stale — they were being thrown away

**Your report: "in the stats section the stats are wrong, they are not updated in real time, like tokens in and tokens out"; and "in the overview the daily report it plays is wrong."**

Both figures lived in a plain object created when the runtime started:

```js
const stats = { totalMessages: 0, totalInputTokens: 0, totalOutputTokens: 0 };
```

So messages handled, tokens in, tokens out and average reply time all went back to **zero** every time you closed the app or stopped and started the employee. You were not looking at stale numbers; you were looking at numbers that had been discarded. The daily report had the same cause — it was built from an in-memory list that emptied on restart — **and it never contained phone calls at all**, because calls arrive on a different route. A day of twenty phone orders reported no activity.

**Now:**

- Every figure is kept on your own computer, in your own data folder, beside your CRM. Closing the app no longer resets anything, and the Stats screen says **"Counting since 3 November"** so you know what the total covers.
- **Calls are counted as work**, with their length — there is a new **Calls answered** tile.
- Each lifetime total shows **today's figure underneath it**, because a number with no period attached is one you cannot act on.
- The daily report counts from those same durable figures, so it survives a restart and includes the phone.

### Talking to your employee as the boss

**Your report: "when asked how many calls it says first 'I don't know' then tells 'I handled N calls'... it should answer like a real employee does to a boss, and it should have a record of previous conversations with the boss so it also improves in that part with time."**

Two separate things, and the second was a missing feature rather than a bug.

**The hedge.** A model told both to be careful and to be helpful will hedge, look, then answer — out loud, in front of its employer. The figures are already in front of it before your question is read, so there is nothing to be unsure about. It is now told, by name, not to open with *"I don't know"*, *"I'm not sure"*, *"let me check"* or *"unfortunately"* and then produce the figure anyway, and never to correct itself inside one reply. "Be confident" does nothing to a model; naming the exact sentence pattern does.

**The memory.** Every question used to be sent **completely on its own** — no record of anything either of you had said. So *"and how many yesterday?"* was unanswerable, and a correction had to be repeated every single time. It was a new employee on its first day, every time you spoke to it.

It now keeps the conversation, **on your own computer**, beside your CRM:

- the recent exchanges are put in front of it, so a follow-up question follows
- it knows how many times you have spoken before
- a correction you give it **stays given** — "it should improve in that part with time" is exactly what this is for

It is bounded on purpose: the recent exchanges are kept in full, older ones are counted rather than kept, so the history can never crowd out the figures it is supposed to be reporting.

---

## 4. The green

**Your request: "give website and app a glowy green colour too attractive marvelous and text a little bit more glowy a bit dark background both on website and app."**

Done on both, from one palette. The base is **darker than before and tinted green** rather than navy, so the accent reads as light coming off the surface rather than paint sitting on it. Headings and large figures carry a soft glow; body text does not, because a halo at paragraph size is a blur at paragraph size.

**Every colour was measured before it went in**, exactly as the previous palette was:

| | Contrast on the new base |
|---|---|
| Body text `#EAFFF6` | **18.6:1** — AAA |
| Secondary text `#A8C8BC` | **10.8:1** — AAA |
| Accent green `#3DFFD0` | **15.2:1** — AAA |
| Emerald `#10B981` | **7.7:1** — AAA |

> **The one place a green theme fights itself:** bright green with white text on it is about 1.3:1 — invisible. So buttons run **deep emerald to teal** (7.7:1 and 5.5:1 with white) and the bright greens are kept for text, bars and indicators, where they sit *on* the dark base rather than under white type.
>
> **And warning colours stayed warning colours.** The "needs a human" badge is still warm amber, not green: meaning has to stay distinguishable from decoration. Its text was also white on pink at 2.4:1 — unreadable — and is now dark on amber at 11.2:1.

---

# PART 10d — THE WEBSITE CHAT, AND THE PHONE CALL

## 1. "Could not reach us just now. Please check your connection."

**Your report: the chat bubble shows that message, and the widget's own script loads fine.**

Both halves of that sentence were true, and together they are the diagnosis.

**It was our origin policy, and it only ever broke on real customers' websites.**

A `<script src="...">` tag is not a cross-origin data request. The browser fetches it with no permission check at all, which is why the widget file downloaded perfectly onto your site and why you reasonably concluded the snippet was fine.

The widget then has to *post* to us to open a chat session. That **is** a cross-origin request, so before making it the browser sends a quick permission question — a "preflight" — and refuses to go further unless the answer names your website.

That question was being answered by the policy that guards the **dashboard**. Your deployment sets `ALLOWED_ORIGIN` to `https://www.hirealien.com`, which is correct and should stay: it is what stops any other website calling our API with one of your customers' logins. But the library that enforces it answers the permission question itself and stops there — so a pizza shop's website asked "may I talk to you?" and was told "only www.hirealien.com may". The browser blocked the request, the widget's call failed with no reason attached, and the only honest thing it could say was "could not reach us".

Measured in a real browser against a real server before the fix:

```
Access to fetch at '.../api/channels/website/session/...' from origin
'http://shop.example.com' has been blocked by CORS policy: the
'Access-Control-Allow-Origin' header has a value
'https://www.hirealien.com' that is not equal to the supplied origin.
```

**So the widget worked perfectly on a test machine, passed every test, and could not work on a single customer's website.**

There *was* a correct policy for the widget's two addresses already in the code. It was simply written further down the file than the dashboard's, and the permission question never got that far. There was a third copy further down still, which could never run at all.

**What to do: nothing.** Keep `ALLOWED_ORIGIN` exactly as it is. The widget's two public addresses are now cleared before the dashboard policy runs, and the dashboard policy is skipped for those two addresses so it cannot overwrite them. Everything else on the server still answers only your own domain — there is a test that tries to call the dashboard API from a customer's website and fails if it gets through.

### Why no test caught it

This is worth your knowing, because it is the same shape as every expensive fault in this product.

There was already a thorough test for the website chat. It starts a real server, serves a real customer website on a real domain, drives a real Chrome, pastes the snippet four different ways and chats through the bubble. It passed throughout.

It passed because it never set `ALLOWED_ORIGIN`. With that variable unset the server accepts every website, so the test was running a configuration **no deployment uses**. Nothing it asserted was wrong; it was asking the right questions of the wrong server.

That test now runs with the production origin policy in force. With the fault put back deliberately, **six of its ten tests fail.** It also now notices a request the browser refused to make, which previously left no trace at all — only a slightly shorter list, which read as "the widget didn't ask" rather than "the browser wouldn't let it".

---

## 2. "The website channel code does not show connected — it says Finishing setup"

**Separate fault, same area, and it would have persisted even after the fix above.**

There are two places a channel can be recorded as connected:

- the **binding**, which the public widget checks to decide whether your chat may answer; and
- the **connection record**, which is what the card in your dashboard reads.

Website setup writes both, leaving the card on *Finishing setup…* — meaning "we have given you the snippet, we haven't seen it anywhere yet". When the bubble then loaded on your site, the binding was marked installed and **nothing ever advanced the connection record**. So the card sat on *Finishing setup…* permanently, on a chat that was live and answering.

Verified before the change: the widget was loaded from the connected domain against a real server, and the card still read `configuring`.

An owner cannot tell that apart from a setup that genuinely failed, so the reasonable thing to do is tear the snippet out and paste it again — which is what you did.

**What to do: nothing, and it fixes itself.** Both records are now updated at the same moment, which is the moment the bubble is first seen on a real page. **Your existing card will correct itself the next time anyone loads a page with the chat on it** — you do not need to reconnect anything.

> Getting that last part right took two attempts. The first version of the fix skipped every business that already had the chat installed, because a once-per-page-view shortcut returned before reaching the new code. So the exact people affected would have kept the wrong card forever. The card is now re-checked once a minute per employee until it is right, then left alone.

---

## 3. The phone call: listening, understanding, and the record

**Your report: "on call it does not understand correctly, it is not smart according to its role, and the chat history of the call conversation it writes on the app orders section is totally incorrect."**

Those read as three faults. Most of it is one, and it is not the model's intelligence.

### Where a sentence gets cut

Everything on a call depends on deciding **when the caller has finished speaking**. The setting that did that was listening for *silence*, and silence cannot tell the difference between someone who has finished and someone who is thinking. So:

```
"I'd like two large pepperoni ... and"      [turn ends here]
"a garlic bread"                            [turn ends here]
```

The AI was handed half a sentence. It answered the half — competently, which from the outside is **indistinguishable from a stupid employee** — and your orders card filled with fragments that genuinely were not what anybody said. Every natural pause in an address, a name being spelled out, or a phone number read in groups did this. The brisker and more polite the agent was, the worse it got, because it replied into the gap.

**It now uses semantic turn detection**, which OpenAI's own voice guide describes as the setting for when you want "fewer interruptions or transcripts that aren't chunked before the user finishes" — it uses a model to judge whether the caller has finished a *thought*, and waits longer when their speech trails off. It is set to the patient end of the scale on purpose: someone giving you an address or a card number needs to be allowed to pause. The cost is a slightly longer gap before the agent replies, which is what a thoughtful person sounds like anyway.

If your OpenAI account cannot do that, the call is **not** dropped and **not** left with no turn detection — it falls back to tuned silence detection and says so in the log. The fallback is not the old setting:

| | Before | Fallback now |
|---|---|---|
| How long a pause ends a turn | 600 ms | 800 ms |
| Noise treated as speech | at 0.5 | at 0.6 |
| Audio kept from *before* speech started | **none** | 300 ms |

That last row was a fault in its own right. With no padding, the audio sent to be written down **begins at the moment speech was detected** — so the first consonant is already gone. "Burgess" arrives as "urgess", "fifty" as "ifty". On names, street names and digits the first sound is the one you cannot guess from context, and those are most of what matters on an order.

The call agent's sampling temperature also came down from 0.8 to 0.6. High temperature is a feature for creative writing; for an employee reading your own prices and hours it means improvising around the brief, and saying something different the second time you ask.

And one rule was added to the conduct every employee follows, on the phone and in writing: **if what you heard is not a complete thought, do not answer it.** Wait, or ask about the missing piece only — "deliver to where?" — and never assemble a request out of guesses about what someone was going to say.

### Why the saved conversation was wrong

Two further faults, both in the record rather than the call.

**One.** Your words and the agent's are known at different times. The agent's are known as it finishes speaking; yours have to be written down by a separate transcriber and arrive hundreds of milliseconds later — routinely *after* the agent has already replied. Each turn therefore takes its place in the conversation at the moment it is spoken, and its words are filled in when they arrive. That much was already true. But when a turn's place could not be found, the old code gave it **the next number** — and on a phone call that is the one answer that is always wrong, because your words are late by definition. "Next" meant after the reply they prompted. **Your question was filed below its own answer.** A caller's line with no reserved place now goes immediately before the agent's most recent turn, because that is what actually happened.

**Two.** A single spoken reply can reach us in two pieces. The first piece claimed the reply's place and then *released* it, so the second piece found nothing and was filed at the end of the call — below your next question. Both pieces now share the one place.

That second fix then exposed a third fault on the app's side: the app treated two lines with the same place as a duplicate and **threw the second away**, so you would have read a reply that stopped mid-thought. The app now compares the words too. A genuine duplicate is still dropped once.

None of these could be caught from one side alone: the platform sent both lines correctly and the app discarded one of them. There are now tests on both sides, and nine deliberate re-breaks of the call fixes are each caught by one.

---

## 4. The quality of the models

**Your instruction: "use quality models of AI — if it raises the cost a bit, let it be, but do not compromise on quality."**

Taken literally in both halves.

**The thinking model** — the one that reads your documents, decides what to say and pulls the order out — was GPT-5 mini: the cheap member of the previous generation, chosen when this was a cost-first product. An employee that has to answer your customers correctly is the wrong place to economise, and "not smart according to its role" is what economising there sounds like.

It is now **GPT-6.1 Sol**, OpenAI's current model for balancing intelligence with cost.

**It is deliberately not their flagship.** GPT-6 Astra is five times the price and is documented for complex reasoning and coding. Answering a customer about delivery times does not need it, and paying five times as much to be no better at this particular job is not quality — it is waste, and it would land on your bill.

The cost, plainly: on the typical conversation this platform measures, the thinking goes from about **$0.0009 to about $0.0054** — roughly half a cent more per conversation. A business handling a thousand conversations a month goes from about 90 cents to about $5.40.

If you want the flagship anyway, set `MANAGED_AI_MODEL=gpt-6-astra` in Render and redeploy. `gpt-6.1-terra` is the cheaper current model if you would rather go the other way. All of them are priced correctly, so your costs and quotes stay right whichever you choose.

**The call models were already the good ones** and have not changed: `gpt-realtime-2.1` for the conversation and the **full** `gpt-4o-transcribe` for writing it down, not the mini transcriber that mis-hears exactly what a business needs — names, street names and digits.

### Three things found while doing that

**The price table could have billed the new model as free.** Rates are seeded into your database on first run and then your own edits win, which is right. The consequence nobody had met: a deployment seeded months ago holds only the models that existed then, so moving to a better one would find no rate, record no cost, and leave the platform paying OpenAI while businesses were charged nothing — silently, and in the most expensive possible direction. A model missing from your table now falls back to the rate shipped with the release, and says so in the log. Your own edits still win.

**Which model this platform uses was written down in six places, and they disagreed.** Conversations ran on one model while every price, quote, conversation estimate and admin health check was calculated for a *different* one. With the variable unset — the normal case, since the point of a default is not having to set it — the figures were not approximately right, they were right about a model the platform was not using. It is now written down once, in `backend/ai/models.js`, and everything else asks.

**And `render.yaml` would have cancelled the whole upgrade.** The blueprint carried the line `MANAGED_AI_MODEL: gpt-4o-mini`, and a value set in Render **wins over the application's own default**. So every deployment made from that blueprint — including yours — would have gone on running the old cheap model while the code asked for the better one and this manual told you that it had. Nothing would have errored and nothing would have logged it; the only symptom would be your AI being slightly worse than the documentation claimed. The line is gone, and a test now fails if anyone pins a model there again.

> **If you deployed before this release, check it anyway.** Render keeps the environment variables your service already has; removing the line from the blueprint does not remove it from a service that was created with it. Go to **Render → your service → Environment** and look for `MANAGED_AI_MODEL`. If it is there and set to `gpt-4o-mini`, **delete the variable** and let it redeploy — then you are on the new model. If it is not listed, you already are.

**A dead branch was guessing a model, and guessing a nonsensical one.** There is an Anthropic code path in the app's AI connection. If it were reached without a model name, the fallback used was `gpt-5-mini` — an *OpenAI* name, copied from the function above it, which Anthropic has never heard of. **No customer could hit this**, because the app does not offer Anthropic in its AI connection screen: Basic is deliberately OpenAI-only. So this was a latent fault rather than a live one, and I am noting it as such rather than claiming to have fixed something you were suffering from.

It is **not** fixed by writing in a Claude model name. Doing that would quietly turn an unsupported path into a half-supported one — not tested, not described in this manual, and not what the product is. The guess is removed instead: that branch now says plainly that Anthropic is not a supported provider here and names what to do. A test fails if a Claude model name ever appears there, which is how the OpenAI-only decision stays made.

> This one was caught by the test suite rather than by me. My first attempt *did* write in a Claude model name, and a test that exists to keep this product OpenAI-only failed on it. That is the test doing its job, and the record of it belongs here rather than being tidied away.

---

# PART 10e — THE CALL, THE CRM, AND YOUR OWN EMPLOYEE'S RECORDS

## 1. "When a caller says small, it hears medium"

**Two different faults, and it is worth knowing which is which, because they have different answers.**

On a call the AI hears your caller's audio **directly** — it is not reading a transcript. So when it says "medium" back, the AI itself misheard or guessed. The written transcript that lands in your CRM is produced by a **second, separate** model. Fixing one does not fix the other, and both needed work.

### What a model does when it is unsure

It fills in the plausible one. The middle size, the usual quantity, the common spelling. That instinct is useful when writing prose and ruinous when taking an order, because the result is confidently wrong and reads as though your caller said it.

"Be accurate" does nothing about this — the model already believes it is being accurate. So the pattern is now named and forbidden:

- **Never substitute a word they did not say.** Not a size, not a quantity, not a name, not a time.
- If it is not certain which of two things it heard, it must **ask and name both**: *"was that small or large?"*
- It must never fill in the usual or middle option because it is likely. One more question is cheaper than a wrong order.
- When it confirms, it must use **your caller's word**, not its own paraphrase — a paraphrased confirmation hides the very error it is supposed to catch.

### The audio itself

The caller's audio is now cleaned before anything tries to understand it, using the setting built for a handset rather than the one built for a conference-room microphone. That choice matters: far-field processing applied to a phone held against someone's face over-suppresses, and the first thing to go is the quiet leading consonant of a name or a digit — exactly what we are trying to protect.

The call agent's sampling temperature also came down. Higher temperature is where a model starts improvising around its brief rather than following it.

---

## 2. Dictated phone numbers

**The best fix turned out to be not dictating them.**

We already know the number your caller is ringing from. A real employee says *"is this the best number for you?"* and almost nobody then reads out ten digits. That number is now given to the agent, written out the way it is spoken, and the agent is told to **offer it first**. Every digit not dictated is a digit that cannot be misheard.

For the callers who do want a different number, two things changed.

**A number that cannot be right is refused rather than saved.** A large share of mis-heard numbers are *visible*: a dropped digit, a doubled one, or a run of words transcribed as two numbers all produce something that is not a US phone number. Before this, any string at all was written into your CRM as a callback number and the first anyone knew was a dead line. Now:

| What arrives | What happens |
|---|---|
| Not ten digits | Refused. The agent is told to re-check it digit by digit. |
| Area code or exchange starting 0 or 1 | Refused — not a possible US number, so a digit was misheard. |
| Ten good digits, in any shape | Accepted. |
| No number at all | Fine. Plenty of calls end without one. |

**And the agent is told not to "correct" it.** This matters more than it sounds: a model asked to fix a nine-digit number will happily pad it to ten, and the result *looks right*, which is worse than refusing. It is told to say it wants to make sure it has it right, ask again slowly, and read it back in three groups before recording anything.

> **An order could not record a phone number at all.** The order-taker's brief requires "a phone number the business can reach them on", and the tool that records an order had **no field for one**. So the agent collected a number, had nowhere to put it, and either dropped it or pushed it into another field. You got a delivery order you could not call back about — which is most of an order's value on a delivery. It has a field now.

---

## 3. The written transcript in your CRM

**Your transcriber was on a model with a shutdown date.** It was `gpt-4o-transcribe`, chosen in an earlier round as the full model rather than the cheap one — correct then, and no longer the best available. OpenAI has since marked that whole family deprecated and published replacements.

It is now **`gpt-transcribe`**, and the reason is the shape of a call rather than a preference. Voice detection commits your caller's speech as a completed turn, and that is the case `gpt-transcribe` is documented as most accurate on. (The other new model, `gpt-live-transcribe`, is for continuous streaming and requires turn detection to be switched off — and a call with no turn detection is an agent that never decides you have finished and never replies. It belongs in a transcription-only session, which this is not.)

**And it is now told what to expect.** The new models accept a list of literal terms. On a phone line the words that get mangled are the ones a general-purpose model has no reason to expect: your business's own name, a street suffix, the sizes on your menu. Those are now sent with every call — your company name first, then the vocabulary of the job this employee does, then the words every phone caller says (sizes, payment, street types, days, spoken digits).

> **Your documents are not used for this and never leave your computer.** The hints are built only from what the platform already knows: your business name, your employee's name, and its role. That is deliberate — the privacy design is the point of the product.

> **One sharp edge, handled.** The API rejects an entire session for an invalid keyword, and a rejected session is a call with no turn detection — a caller listening to silence. So a stray character in a business name could have taken down every one of that business's calls. Every term is cleaned and then re-checked, and anything still questionable is dropped rather than sent. A missing hint costs a slightly worse transcript; a rejected session costs the call.

If your OpenAI account cannot use the current transcriber, the call is **not** dropped and does not silently lose its record. It tries the previous model without hints, and only then goes without. Three attempts, each cheaper than the last.

---

## 4. The CRM's stray cards

**Your report: "the CRM displays unnecessary and irrelevant cards, such as random incoming-call addresses or other unrelated information alongside the actual card representing a call made to the AI agent."**

**This was not a layout problem.** It was one endpoint being asked to do two different jobs.

Your app has a single door that answers messages. Two quite different things arrive at it:

- a real customer message from WhatsApp or your website, which should absolutely open a CRM card; and
- the **agent asking its own documents something mid-call** — "what sizes do we do?" — because your documents are on your computer and the call is bridged on our platform.

It could not tell them apart. So one phone call produced **two cards**: the real one, keyed to the call, and a second one keyed to the conversation id — holding **the agent's own question filed as your customer's words**, and the answer from your menu filed as the reply. Not what anybody said, sitting next to the card that was.

The same lookup also counted as a message handled, so a call that checked three prices reported four conversations. That is part of why your figures have been reading wrong.

Internal lookups are now marked as internal and recorded nowhere: no card, no count. The tokens are still counted as real spending, because they are. **What you will see:** one card per real conversation, and your daily figures no longer inflated by the agent talking to itself.

> **A guard that breaks the thing it guards is worse than the fault.** My first version of this returned early from the lookup — which skipped sending the answer back, so the agent would have told your caller it could not check anything. Caught before it shipped, and the test now asserts the lookup still gets its answer.

---

## 5. "It does not feel like a real-time interaction"

**A large part of this was a number, not a subtlety: 45 seconds.**

When the agent looks something up, the question goes to your computer, and until it answers the agent has nothing to say — so your caller hears **nothing**. The deadline for that was the same 45 seconds used for WhatsApp, where a customer is not holding a phone and a slow reply is merely slow.

Four seconds of silence on a call is already wrong. Fifteen is a hang-up. **Nobody waits forty-five** — which means that deadline was never actually reached by a real caller. They left, and the call was logged as a hang-up rather than as the timeout it was.

A lookup on a live call now has **six seconds**: long enough for a laptop on home broadband to search its own documents, short enough that the agent is still in the conversation when it gives up. Then it says something honest straight away, which is what a person does. Tunable with `VOICE_LOOKUP_TIMEOUT_MS` if your computer is genuinely slow.

One rule was also added to how every employee speaks, on the phone and in writing: **if what it heard is not a complete thought, it must not answer it.** Wait, or ask about the missing piece only — "deliver to where?" — and never assemble a request out of guesses about what someone was going to say.

---

## 6. "I do not have permission to maintain records"

**The figures were never missing. Your employee was refusing to read something it had.**

I drove the real app and captured the exact briefing it sends itself. The answer was sitting in it in plain words: *"Phone calls answered: 1, about 2 minute(s) on the phone in total."*

The cause was a contradiction in that briefing, and the **order** of it. A grant of permission existed, but it came near the end — and three lines above it stood:

> "If you are asked something you cannot know, say you do not know. A wrong answer to your employer is worse than an admission."

Given a question and two instructions pulling opposite ways, a model takes the cautious one, because refusing cannot be wrong. So it refused, in the least useful register available: a claim about its own permissions.

**Three changes:**

1. **The permission comes first now.** It is the frame everything after it is read inside.
2. **The honesty rule is scoped.** It now says explicitly that it applies only to things genuinely absent — next month's takings, what a customer is thinking — and **never** to its own figures, call history or tasks.
3. **The refusals are forbidden by shape, not by sentence.** The old rule said "never say you lack access". That is exactly why it failed: "I do not have permission to maintain records" is a claim about *permission* and record-*keeping*, which a rule about *access* never covered. A model will find the one phrasing a rule did not name. It is now forbidden from claiming it lacks permission to keep records, that it cannot track or remember calls, that it has no access to its call history or CRM, that it cannot check how many tasks it handled, or that it is "just an AI" and cannot hold this.

It is also told that **zero is an answer**: "no calls yet today" is real and useful, and without saying so the model reads a quiet day as nothing to report and goes back to hedging.

---

## 7. Phone numbers during testing

**Your request: stop buying a new Telnyx number for every agent while we are testing.**

First, the honest part: **reuse already ran before buying**, and has for several releases — there is a test proving a free spare on your account gets reassigned rather than re-bought. So something specific to your account was defeating it, and I cannot see your account from here.

So rather than guess, two things.

**One: you can now forbid buying outright.** In Render → Environment, add:

```
PHONE_NUMBERS = reuse-only
```

With that set, a new AI employee is given a spare number your account already pays for, and if there isn't one it **does not buy** — it refuses, and the employee simply has no phone line yet. That is what someone counting numbers during a test wants.

**To revert after testing: delete the variable and redeploy.** That is the entire undo. Nothing else changes behaviour based on it, so there is no second thing to remember.

**Two: a refusal now tells you why.** Every spare that was passed over is named along with the reason — already assigned to an employee, the account listing could not be read, calls to it could not be pointed at this deployment. "It bought another one" is undiagnosable; "it found +1 628 555 1050 and skipped it because it is already assigned" is a morning's work saved. If reuse is still not happening on your account, set `PHONE_NUMBERS=reuse-only`, create an agent, and the refusal will name the cause.

> **The one thing this will never do is take a number away from an employee that is using it.** A line that is answering calls for one business must not be moved to another, so a number in use is always passed over even when that means refusing.

---

## 8. The website chat, verified properly this time

**Your request: "the complete integration must be verified rather than simply assuming that the connection is successful."**

Fair, and it was not being verified. There were two tests, each missing the other's half:

- The **browser** test drove a real Chrome against a real server on a real domain — with **no agent attached**. So a visitor's message correctly came back "this AI employee is not online", and the test accepted that as proof the install worked. It proved the plumbing and never once saw an answer.
- The **end-to-end** test attached a real agent with real documents and got the menu price back — over plain HTTP, with no browser, so it never met the origin policy that was actually broken in production.

Neither could catch a fault in the other's half. That is how a widget that could not work on any customer's website passed both.

There is now one test that drives the whole journey at once, with nothing stubbed between the visitor and your documents: a real browser, on a real domain, cross-origin → the snippet loaded as a page loads it → the bubble drawn → a signed session past the origin check → the message endpoint past the production origin policy → the open link to your computer → your own menu file read from disk → **and the price back on the page.**

The price exists only in a file on the owner's computer, so that single assertion covers the entire chain being connected — a stubbed or short-circuited route cannot produce it.

> **What it deliberately does not claim.** The chat bubble lives in a *closed* shadow root, on purpose, so no page script — including a test — can read the rendered text out of it. The answer is therefore checked where it genuinely arrives in the browser: the response to the widget's own request, observed by the browser itself. Reading the rendered bubble would have meant weakening the shadow root for a test, which is a worse product for a better-looking assertion.

> **The stand-in model was made to answer from what it is given.** It used to return one fixed sentence whatever it was asked, which made the whole test meaningless — the sentence came back whether or not your documents had travelled. It now reads the price out of the briefing it receives, so if the menu does not make it all the way through, there is nothing to quote and the test fails.

---

# PART 10f — CHOOSING THE VOICE YOUR AI EMPLOYEE SPEAKS WITH

## What you asked for

A Male / Female choice when you hire an AI employee, saved on that employee, and used on every call it handles.

## What was actually there

Nothing. The calling code read "use this employee's chosen voice, or `marin` if it has none" — and **nothing in the entire product ever set a chosen voice.** No form offered it, no part of the API accepted it, and no employee record carried it. So every AI employee, for every business on the platform, answered the phone in the same voice.

The line of code that looked like it supported a choice is precisely why nobody noticed there wasn't one.

---

## Where to choose it

**When you hire one.** The creation wizard now has a **Voice on the phone** field, directly under Tone:

| | |
|---|---|
| **Female voice** | the default |
| **Male voice** | |

Your choice is shown back to you on the confirmation card before the employee is created, next to its name, job and tone.

**And afterwards.** On the employee's own page (Manage), the same field. It applies to the next call it takes — there is nothing to restart and nothing to reconnect.

---

## Which voices these actually are

The Realtime API offers exactly ten built-in voices and does not label them by gender. A name that is not one of those ten makes the call fail to start, which a caller hears as silence and then a dropped line — so this is not a cosmetic setting, and the two had to be chosen from the real list:

| Your choice | The voice | How it is described |
|---|---|---|
| Female voice | `marin` | natural, crisp, high-quality |
| Male voice | `cedar` | natural, lucid, high-fidelity |

These are also the two **OpenAI itself recommends** for Realtime quality. That is a happy coincidence rather than the reason: you asked for voices that sound natural and professional rather than robotic, and the recommended pair is the best available answer to that.

---

## Your existing employees do not change

This is the part worth being explicit about, because it was the main risk in the change.

Every AI employee you already have has been answering in `marin` — the old hardcoded default. `marin` is the **female** voice, so:

- an employee created before this release **keeps the exact voice it has always had**; and
- its Manage page shows **Female voice** already selected, because that is genuinely what it speaks with — not an arbitrary first option.

**Nobody's phone voice changes under them.** A release that silently swapped a business's voice would have been a worse surprise than not shipping the feature.

---

## Three details you will never see, which is the point

**If you ever set a specific voice by hand**, it is kept rather than normalised. An employee on `shimmer` stays on `shimmer`, and its page shows Female selected — because `shimmer` is a female voice.

**Your choice is the authority when something disagrees with it.** If an employee ever ended up carrying both "male" and a female voice name, it answers in the male voice you chose — not in the name. Nothing writes that combination today, but "nothing writes it today" is how a latent fault waits.

**A nonsense value leaves your voice alone.** The choice is read generously — "male", "Male Voice" and a real voice name all work — but anything unrecognised is treated as *no choice given* rather than as the default. On an update that is the difference between leaving your employee's voice alone and silently resetting it.

---

## Outgoing calls, and one honest limitation

You asked for this to apply to "an incoming or outgoing phone call", so it does.

Nearly every word on a call is spoken by the realtime model using the voices above. There is also an older code path that speaks through the **carrier** instead — used by the outbound dialer and by a few spoken fallbacks such as "sorry, that is taking longer than expected" — and it had no voice setting at all. It now follows your choice too.

> **It uses the carrier's plain `man` / `woman` voices there, deliberately.** Those two have been valid since this kind of call-handling existed and cannot be refused by any account. A better-sounding neural voice that a carrier account does not have enabled is *rejected*, and a rejected line is a caller hearing nothing — far worse than a plainer voice on a path that speaks one sentence.

> **The honest limitation:** outbound dialling is not one of the five channels this product sells (WhatsApp, Instagram, Messenger, website, phone). The route exists and now respects your choice, but it is not a feature you can switch on from your dashboard today. I would rather say that than let you discover it.

---

## Making it sound like a person, not a recording

You also asked that it sound "natural, conversational and human-like, with appropriate tone, pauses and responsiveness, rather than robotic or like a pre-recorded message."

The brief already asked for a *manner* — calm, warm, unhurried, competent, not bubbly, not robotic. What it did not cover is **delivery**, and those are different failures: a model can hit exactly the right tone and still sound pre-recorded, because it says every sentence at the same even pace and opens every turn the same way. That evenness is what makes a caller ask whether they are talking to a machine.

So it is now told what to **vary**: not to open every turn the same way, not to deliver every sentence at the same pace, to leave a natural beat before answering something that deserves a moment of thought, and to react to what was said — sounding pleased at good news, dropping the brightness when someone is annoyed.

Written as things to vary rather than as "sound natural", because "sound natural" is an adjective a model already believes it is satisfying. And deliberately **not** repeating "not robotic", which is already in the brief: a rule given twice in two wordings is not emphasis — it makes the model choose between versions instead of following either.

---

# PART 10g — THE TWO THINGS THAT CAME BACK

Both of these were faults I had previously told you were fixed. One was never fixed for an account in your situation; the other I broke myself in the last release. Here is what was actually wrong.

---

## 1. "This chat is not switched on for this site"

**And the card said Finishing setup, even after you pasted the URL and clicked Add this website.**

Two symptoms, one cause, and it is a shape of fault this product keeps producing: **a website is recorded in two places.**

| | |
|---|---|
| The **connection record** | what the card in your dashboard reads |
| The **binding** | what the public chat widget reads to decide whether it may answer at all |

A business that set its website up on an **older release** has the first and not the second. So the widget refuses every visitor with "this chat is not switched on", and the card never moves past *Finishing setup* — because the thing that advances the card is the widget successfully getting a session, which it cannot.

**And it could not be repaired.** "Add this website" wrote the connection record and then called the function that updates the binding, which began:

```js
if (!binding) return null;
```

No binding, so it did nothing — and the route then answered **200, with your new domain listed**. You were told it had worked. Every single time.

I reproduced this before changing anything: removed the binding from an account, added a website through the real endpoint (200, domains listed), then asked for a widget session — **403, "This chat is not switched on."**

### What changed

**Adding a website now creates the binding** when there isn't one. Your intent is unambiguous: you typed a website into the website channel and pressed a button called *Add this website*.

**And it repairs itself without you doing anything.** Before refusing a visitor, the widget rebuilds the binding from your own connection record. So a business already stuck in this state is fixed by **someone loading a page with the chat on it** — which is what you were already trying to do.

> **It invents nothing.** The allow-list is rebuilt from the domains you configured, so a stranger's website is refused exactly as before. It only acts when a website connection already exists and has an address, and a channel you deliberately **disconnected stays off**. There are tests for each of those, because a repair that switched the chat on for everybody would be far worse than the fault.

**What you need to do: nothing.** Load any page with your chat bubble on it and the card will say Connected.

---

## 2. The call greets, then never listens or replies

**This one is mine, and it is worth being exact about how it happened.**

That symptom — a polite hello, then nothing — is the signature of **the session being refused**. The greeting is requested on a timer so a slow connection isn't dead air, so it plays. But the message carrying **turn detection** was rejected, and turn detection is what tells the AI you have finished speaking. Without it, it never decides it is your turn to be answered, so it never answers, and never appears to listen.

### Why it was refused

The last two releases added four new things to that session: semantic turn detection, a newer transcriber, keyword hints, and **noise reduction**.

The code decided *which* of those to give up by **reading the error message and pattern-matching it**. There was a matcher for the transcriber, one for the keyword hints, one for semantic turn detection — and **none for noise reduction**, because I added that field without one.

A refusal of noise reduction says *"Unknown parameter"*. That phrase matched a different, older rule further down, whose answer was to re-send the session in the **previous API format** — which the current API refuses outright. So the call ended with no working session at all, and the logged reason named the wrong thing entirely.

### The fix is to stop guessing

Pattern-matching only works while you have anticipated every possible refusal, and that is not a property you can maintain. **Any refusal now steps down to a simpler session and tries again:**

| Step | What it gives up |
|---|---|
| 0 | nothing — the full session |
| 1 | noise reduction, and the keyword hints |
| 2 | semantic turn detection (falls back to silence-based), and the previous transcriber |
| 3 | the written transcript entirely — you lose the CRM record of that call, not the call |
| 4 | tools — it can no longer look things up or record an order on that call |

**Every step keeps turn detection**, including the last, because a session without it is precisely the fault being fixed. If all five are refused it tries the older session format once, and only then gives up — saying so plainly in the log instead of leaving you to guess.

Each step also now **says what it cost you** in the connection log, so a quietly degraded call is visible rather than silent.

> **There is a test for every one of those fields being refused, plus one for a refusal nobody has anticipated** — a field no matcher was ever written for. That last test is the point: writing one more matcher would only have postponed the next occurrence of this exact bug.

---

## About `MANAGED_AI_MODEL=gpt-5-mini`

You mentioned setting that. It is worth knowing what it does and does not do.

That setting controls the **thinking** model — the one that reads your documents and decides what to say on WhatsApp, the website chat and so on. It has **no effect on phone calls**, which use a separate speech-to-speech model (`gpt-realtime-2.1`) that this setting does not touch. So it was not the cause of the silent calls, and changing it will not fix or break them.

It is a valid value and billing for it is correct — `gpt-5-mini` is priced in the table, so your costs are still recorded properly. It is, however, the **previous generation's cheap model**: the default is now `gpt-6.1-sol`, which is the one PART 10d describes and the one the per-conversation costs there are based on. If you set `gpt-5-mini` to save money that is a legitimate choice; if you set it while diagnosing the call problem, you can **remove the variable** and get the better model back, because it was never related to the calls.

---

# PART 10b — THE EMPLOYEES GOT BETTER AT THEIR JOB

Five changes, all of them from things you reported. None of them needs any setting from you — they are how the employees behave now.

## 1. Your official contact address is live everywhere

`support@hirealien.com`, as you asked.

**What it was: `support@hirealien.example`.** That matters more than a typo, because `.example` is a **reserved domain** — RFC 2606 sets it aside precisely so that it can never be registered and can never receive mail. So every "email us" link on your site was a dead end, and nothing about it looked wrong: an address looks like an address.

It now appears, from the one value in `website/js/site-config.js`:

| Where | What changed |
|---|---|
| The footer of **every page that has one** — eight of them | **New.** The footer carried links and no way to reach you |
| Support page, About page, Security page | Address corrected |
| Privacy Policy, Terms | Address corrected |
| The data-deletion status page | **New.** It said "email us" with no address at all |
| `security.txt`, which vulnerability scanners read | Now falls back to your real address instead of a guessed one |

Four tests pin it: the configured address is the official one, **no reserved or placeholder domain ships anywhere a customer can read**, every page with a footer carries the address, and every page that shows it also loads the file that holds it — that last one because a page using the address without the config renders an **empty link** with no error anywhere to explain it.

## 2. They talk like an experienced employee, not a chatbot

**Your instruction: understand intent quickly, answer accurately, and stop wasting the caller's time.**

The employees already knew their jobs — what an order taker collects, when a complaint is closed. Nothing told them about **pace**, and pace is what a caller actually experiences. A correct, thorough, slow employee still wastes your customer's time, and on a phone call the caller cannot skim.

**Fourteen rules now govern how they talk, and they are written as specific things NOT to say.** That is deliberate: "be concise" does almost nothing to a language model, because it is an adjective and the model already believes it is obeying it. Naming the exact sentence patterns to omit works, because each one is a thing it can check itself against.

| Instead of | It now does |
|---|---|
| "Great! Absolutely! I'd be happy to help with that!" | Says the useful thing first |
| "Let me just check that for you… one moment…" | Looks it up and tells you what it found |
| "So what I'm hearing is you'd like two margheritas…" | Reads back only a number, a name spelling or an address — once, to check it |
| Walking you back through your own order step by step | Takes the whole thing from your first sentence and asks only for what is missing |
| Three questions in one breath | One question, and only if the job needs the answer |
| A paragraph per turn | One or two sentences, then stops |
| Asking if there's anything else, twice | Closes the job and stops |

**Both the phone and the written channels get this**, in wording fitted to each — a caller cannot skim, a reader can. The doctrine lives in one file that is carried in both packages **byte for byte**, and a test fails if the two copies differ by a single character. A business whose AI is brisk on the phone and waffly on WhatsApp is one employee behaving like two.

## 3. It no longer announces that it is transferring you

**Your instruction: handle the job and close it, without saying it will pass the call to someone else.**

This was a **tools** problem rather than a wording problem, which is why telling it not to would not have worked.

The transfer tool was handed to **every role on every call**, whatever you had configured, and its own description told the model to use it *"when you cannot help"* and to **announce it first**. A model holding a tool reaches for it, and "cannot help" is a judgement a model makes far earlier than a person would. So callers were promised a person who, on most of these businesses, does not exist and was never going to pick up.

| | Before | Now |
|---|---|---|
| Who gets the tool | Every call | Only a business that has switched transferring on **and** given a number to transfer to |
| When it is used | Whenever the model judged it could not help | **Only when the caller themselves asks for a person** |
| What the caller hears | "Let me transfer you to someone who can help" | The employee finishing the job |
| If a fact genuinely is not in the documents | Offered to put them through | Says it does not have that to hand, takes their number, and tells them the business will confirm |

Transferring switched on with no number counts as **off**, because that is a call sent nowhere — from the caller's side, being promised a person and then cut off mid-sentence.

> The one exception left, deliberately: an HR assistant still refers a genuinely sensitive matter — a dismissal, a disciplinary case, anything involving someone's pay record — to a person. That is a safeguard, not padding, and the pace rules are written so they do not contradict it.

## 4. The saved conversations are now in the order they were spoken

**Your report: the conversations in each task card's Conversations section are frequently inaccurate — "not what I spoke and not what the agent spoke".**

Reading them back, **the words were mostly right and the order was wrong.** That reads far worse than a mis-heard word, because a reply appearing above the question it answers makes the AI look as though it answered something nobody asked.

**The cause was two clocks being treated as one, and it is not a fault in the speech API:**

- What **you** say is transcribed by a separate speech model. The text arrives when that model finishes — hundreds of milliseconds after you stopped speaking, and routinely **after** the AI has already begun, and often finished, replying.
- What the **AI** says is known the moment it finishes speaking.

The record was written in the order the **text arrived**, so a quick reply overtook the question that prompted it. And the faster and shorter the conversation — exactly what change 2 above produces — the more often it happened.

**Now a turn's place is taken at the moment it happens, in real time, and its words are filled in whenever they arrive.** The sequence number travels with the turn all the way to your app, because the network is one more place order can be lost.

Three more faults in the same area, found while fixing it:

| Fault | What it looked like | Fixed |
|---|---|---|
| A line delivered twice — a retried push, or one line arriving under two event names | The AI appearing to repeat itself in the record | One line, one entry, matched on position and speaker. A genuine second "yes" is still kept — a test checks both |
| A transcription that **failed** was silently dropped | The AI replying to a question that is not in the record | The line is kept and marked *"this line could not be transcribed"*, shown greyed and italic. A gap you can see is worth far more than one you cannot |
| The **cheap transcriber** was the default | Mis-heard names, street addresses and digits | The full `gpt-4o-transcribe` is used. It costs more per minute of audio and it is worth it: on a callback number, a wrong digit is the difference between a record you can act on and one you cannot |

> **Why the mini transcriber was the wrong saving.** A phone line is the hardest audio there is — 8 kHz, one byte a sample, compressed for the network, often a speakerphone in a noisy room. And the transcript **is** the product for you: it is what you read in the CRM when you decide what to do about a call. Set `MANAGED_AI_STT_MODEL=gpt-4o-mini-transcribe` if you ever want the cheaper one back.

## 5. Your employee can answer questions about its own work

**Your report: asked how many calls it had made or what tasks it had completed, it claimed it did not have access.**

**Three separate causes, and only the first was obvious.**

**It had counts and no history.** It knew how many calls it took and nothing about any of them — so "who called?", the question that always follows "how many?", was answered honestly with "I don't know". To you, looking at those very records on the next screen of the same app, that is indistinguishable from having no access at all.

It now holds every job from today, most recent first: the time, the channel, who it was, what they wanted, the reference it read out, how long the call lasted, and whether the task is done. So *"the second one was a delivery to Oak Street, still waiting"* is now an answer it can give.

**It had its own definition of "completed".** It counted a job as finished if it had a reference or had said it was done. The Activity screen **you are looking at while you ask** counts a task as completed only once a person has marked it so. Both numbers were honestly counted and they disagreed — which is worse than not knowing, because you cannot tell which to trust. The employee now calls the app's **own** functions rather than copies of their logic, so its figures and your screen are the same figures.

**And it had no permission to claim any of it.** The prompt said *"if you are asked something you cannot know, say you do not know"* and then handed over a block of statistics **without ever saying they were its own**. A model that is unsure whether it may claim something hedges, because hedging is the safe answer. So it hedged — about its own work.

It is now told plainly: everything below is your own record of your own work, you have access to all of it, and *"I do not have access to that"* when the figure is in front of you is not caution — it is wrong.

**What it can now answer, from the records rather than from memory:**

| Ask it | It answers from |
|---|---|
| "How many calls did you pick up today?" | Every call recorded on this machine, counted since midnight — and it survives a restart |
| "How long were you on the phone?" | The real length of every finished call, added up |
| "Who called?" / "What did the third one want?" | The job list, with the time, the number, and what they asked for |
| "What have you completed today?" | The same completed figure your Activity screen shows |
| "How many are still waiting on me?" | The pending figure, the same one on your screen |
| "How many conversations came to nothing?" | Counted on its own — a run of those is how you notice calls arriving and the AI getting nowhere |
| "How fast are you replying?" | Its own average reply time |
| "What's the price of the quattro formaggi?" | Your uploaded documents, the same ones it answers customers from |

---

# PART 10h — THE CALL THAT GREETED AND WENT DEAF, AND THE BUBBLE THAT NEVER APPEARED

You reported both of these twice. That matters, because it means my previous two answers were wrong, and being wrong twice in the same place usually means I was fixing something I had not measured. That is exactly what happened on the call. Here is the truth of both.

---

## 1. The call greeted you, then heard nothing

**What you reported:** it answers, it greets you, you speak, and nothing comes back. Not a wrong answer — *nothing*, until you hang up.

### What I had been doing wrong

Across three releases I "fixed" this by changing the AI model, then the session settings, then the transcriber, then the voice-detection sensitivity. **Not one of those was ever the cause.** I was changing the things that are easy to change and easy to write a confident paragraph about, and shipping them.

So this time I did not change anything until I could watch it fail. I ran the real call bridge — the actual file your server runs — fed it audio labelled and timed exactly the way a real call arrives, and counted how many of those frames reached the AI.

```
you spoke 50 frames at ~0.5s after the greeting started  ->   0 reached the AI
you spoke 50 frames at ~2s                                ->   0 reached the AI
you spoke 50 frames at ~4s                                ->  50 reached the AI
```

**There it is.** For the first few seconds after the greeting began, every single thing you said was thrown away before the AI ever saw it. Not misheard — discarded.

### Why it was being discarded

A phone call on Telnyx sends us **both sides of the conversation down one connection** — you, and our own voice coming back. That is forced, not chosen: the "caller only" setting is documented to carry just you, and on an incoming call it delivers complete silence. Six separate real-line tests established that. (The reason is a genuine trap in the documentation, written up at the top of `routes/phone.js` if you ever want it.)

So the bridge has to separate you from our own echo, or the AI hears itself and answers itself — a mess you have also already seen from me.

The way I separated them was: **stop listening while we are speaking.** Our own echo can only exist while our own voice is playing, so that removes it perfectly.

It also removes **you.** Everything you said while the greeting was still finishing went into the same bin as the echo. A greeting takes a few seconds, so a normal person — who answers a greeting the moment they hear one — was silenced completely. The log did not even record it as dropped.

### And my first attempt at fixing it was still wrong

I want to be plain about this, because it is the reason you reported the same fault twice.

My first fix was to **learn which side you were arriving on**, using a fact that is true and sound: before we have played a single sound, nothing coming back can be an echo. So whatever arrives in that window must be you.

Correct in principle. **Empty in practice.** I measured it: in that window the carrier sends nothing at all. Nothing was ever learned, so you were silenced exactly as before. And the test I wrote passed — because its audio was the same byte repeated, which has no shape for anything to recognise. **Two wrongs that cancelled out.** A fix that depends on winning a race is not a fix, and a test that cannot fail proves nothing.

### What it actually does now

We know, to the millisecond, what we played and when it is audible in your ear. An echo of it is **the same sound arriving a moment later** — quieter, re-encoded by the carrier, but the same sound. Your voice has no reason to resemble our sentence at all.

So the bridge now compares **the actual waveform** of each incoming side against the audio we played, at every plausible delay, and measures how alike they are. It does this in quarter-second pieces, because our playout clock and the carrier's delivery clock drift apart over a second — far enough to wreck the comparison — while inside a quarter-second they cannot. The verdict is the **middle** score of those pieces, so one lucky match cannot swing it.

Measured on deliberately unfair audio — a "caller" built by the same synthesiser as our own voice, so the two genuinely share a rhythm:

| | our own echo | an awkward caller |
|---|---|---|
| middle score | **0.77** | **0.21** |
| best single piece | 1.00 | 0.53 |

The thresholds sit in that gap. Note the best single piece overlaps between the two — which is exactly why the middle one is used.

**And where it cannot tell, it says so instead of guessing.** A score between the two thresholds means "not yet known", and that audio is then *held* rather than dropped or passed on. Nothing is lost: the moment our own voice stops, any side still speaking is you beyond argument — an echo cannot outlive the sound it echoes — and everything held goes to the AI in the order you said it.

| | |
|---|---|
| You speak while the AI is talking | **heard** — and it counts as an interruption, so you can cut it off mid-sentence like you would a person |
| Our own voice coming back | **kept out**, completely |
| A moment where it cannot tell | held for a few hundred milliseconds, then delivered in order — never dropped, never guessed |
| A moment it can *never* tell — you said one short word and stopped | **delivered.** A word is exactly what must not be lost, and there is no evidence against it |

### How I know it is fixed

The same measurement, with real telephone audio delivered at the rate a carrier delivers it, and our own voice echoing back the entire time:

```
you spoke 50 frames at ~0.5s after the greeting started  ->  50 reached the AI
you spoke 50 frames at ~2s                                ->  50 reached the AI
you spoke 50 frames at ~4s                                ->  50 reached the AI
you spoke 50 frames at ~6s                                ->  50 reached the AI

our own voice: 325 frames came back, 0 reached the AI
```

**And your call log now tells you which is which**, in plain words — `Listening to the caller on track "outbound"` and `Our own voice comes back on track "inbound" and is being kept out`. Three releases were spent inferring that from symptoms. One line ends it.

It is held in place by sixteen tests that run on every build — eight driving the real bridge end to end, eight on the comparison itself. The ones that matter:

- **you speak only after the greeting has started and you are heard** — the precise case my previous fix got wrong
- **our own re-encoded voice is still kept out** — so deafness was not cured by bringing back the AI arguing with itself
- **both at once**, interleaved, as a real socket delivers them
- **the two track names are swapped and everything still works** — nothing depends on Telnyx's labels, which are already known to be the opposite of its documentation
- **you say one short word over the greeting and then wait** — too little sound for the comparison to judge at all. It is delivered anyway, because a word is exactly what must not be lost. This case was a real hole, found by deleting the code that releases held audio and watching every test stay green: nothing had ever asserted that held words are actually *delivered*, only that later words flow — straight past the ones still waiting.
- **silence is never judged either way** — the old probe used `0xff` repeated, which is *digital silence*, and was therefore measuring whether silence gets through. That is how a fault was reported where there was none.
- **a half-match is reported as "cannot tell"** — proving the two thresholds have not collapsed into a single confident guess, which is how both faults happened.

I deleted each fix in turn and confirmed the tests fail without it.

## 2. The chat bubble never appeared

**What you reported:** you paste the code into your site, and no bubble shows up at all.

That is a **different fault from every website fault before it**, and I did not treat it as one for too long. "The bubble appears and says it cannot reach us" is a server problem. "The bubble does not appear" has exactly one cause:

> **the browser could not load the script.**

The entire installation is one line — `<script src="https://…/hirealien.js">`. If that one request fails, your page shows **nothing**. No bubble, no error message anywhere on the page, nothing in your HireAlien dashboard. The only trace in the world is a single line in a browser console you have no reason to open.

### I tested the widget itself first, properly

Before changing anything I built the real deploy package, ran it, and loaded a genuine third-party web page in a real browser with your snippet pasted in. **The bubble appeared and the chat worked.** Then I pointed the same snippet at an address that would not load: no bubble, no message, nothing — identical to your report.

So the widget code is not the problem. **The address in the snippet is.** And there are several ordinary ways for that to be wrong on a live deployment:

| What is wrong | What you see |
|---|---|
| `PUBLIC_BACKEND_URL` is unset, or points somewhere else | no bubble |
| Its certificate is not live yet | no bubble |
| Your hosting plan put the service **to sleep**, so the request takes most of a minute | no bubble — and only *sometimes*, which is the worst kind |
| The address answers, but with a web page instead of the widget (a parked domain, a site-builder placeholder) | no bubble — the browser downloads it, finds it is not a script, and silently does nothing |

Every one of those is invisible from your dashboard, and every one looks exactly like the others.

### What it does now

**The address is tested before you are given it.** When you add a website, the platform now fetches its own widget from the exact address that is about to go into your snippet — the same request your visitor's browser will make — and tells you what happened, right above the code you are copying.

If it works, you get a tick, and you can paste the code knowing it will load.

If it does not, you get a bordered warning that says **"This code will not work yet"**, what went wrong in plain words, and what to change. For example:

> *`https://…/hirealien.js` answered, but what came back is not the chat widget — so a visitor's browser downloads it, finds it is not a script it can run, and no bubble appears.*
> **Fix:** `PUBLIC_BACKEND_URL` is almost certainly pointing at your own website rather than at this platform. Set it to the address this dashboard is served from.

Two deliberate decisions in there:

- **It still gives you the code**, even when the check fails. You may be setting up before your DNS has finished propagating, and a snippet you cannot copy is worse than one with a warning on it.
- **It checks what came back, not just whether something came back.** A parked domain answers "200 OK" with a web page. A check that only looked at the status code would have passed it and told you everything was fine, while your bubble stayed missing.

The failure is also written to your connection log as `widget_unreachable`, so it is on record rather than only on screen.

### And a test now looks at the bubble, instead of reasoning about it

There was a gap in how I had been checking this, and it is worth telling you about because it is why I could keep saying "the widget works" while you kept seeing nothing.

The existing test drove the whole chain in a real browser — snippet loaded, session granted, question asked, your own menu read off disk, price back on the page — and it was right about all of it. But it **never looked at whether anything was drawn on the screen.** It said so in its own notes: the chat panel is built inside a *closed* shadow root, deliberately, so that no script on your website can interfere with it — and that also means no test script can read what was rendered. Rather than weaken that protection for the sake of a test, it checked the answer where it arrives in the browser instead.

That was the right call about the shadow root and the wrong call about the gap: it left **your** symptom — nothing appears — proven by reasoning rather than by looking.

It can be checked by looking, without weakening anything. The browser's own inspector sees what it rendered, closed shadow roots included, because that is the browser reporting on itself rather than a script reaching in. So the test now asks it:

- is the launcher button really laid out, at a real size, at coordinates a thumb could hit?
- when it is clicked **at those coordinates**, like a person clicks, does the panel open with a message box?
- when the question is **typed on the keyboard**, does the answer appear painted in the panel?

It passes, with your own menu price on screen. And a bubble that renders at zero size, off-screen, or paints no reply now fails — I shrank it to nothing to be sure the test noticed, and it did.

### One message that is not a fault

If the bubble appears and answers **"We are not available right now. Please try again shortly."**, the widget, your website and the platform are all working — the install is fine. That sentence means the AI employee itself was not running on your computer at that moment.

That is by design, and it is the price of the one thing you said could never be compromised: **your business documents never leave your computer.** The answer has to be composed where the documents are, so the Windows app has to be open with that employee switched on. Open it, make sure the employee shows as running, and ask again.

It is also the reason the automated proof of this channel runs from `hirealien-full.zip` and not from the server package: the full project contains the agent runtime, so the test can put a real employee behind the bubble, have it read a real price off a real file, and check that the price arrives on screen. The server-only package has no runtime to attach, so it can only prove everything up to that point — which is exactly what it does.

### What to do if you see that warning

Set `PUBLIC_BACKEND_URL` in Render to the **https address this dashboard is served from** — for you, `https://www.hirealien.com` — and redeploy. Then click **Add this website** again. The check runs fresh, and the tick is your proof that the code will work before you go anywhere near your site.

If the warning says the widget was **too slow**, that is a hosting plan putting the service to sleep. Setting `PUBLIC_BACKEND_URL` is also what keeps it awake; if it persists, the plan needs to be one that does not sleep.

---

## What I changed, in one place

| File | What |
|---|---|
| `backend/voice/echo-classifier.js` | **new** — decides whose voice a track is by comparing its waveform against the audio we played |
| `backend/voice/realtime-bridge.js` | uses that verdict; holds audio while it is still unknown instead of dropping it |
| `backend/test/helpers/ulaw.js` | **new** — real telephone audio for tests, so no test can pass on a flat tone or on silence again |
| `backend/test/echo-classifier.test.js` | **new** — 7 tests on the decision itself |
| `backend/routes/phone.js` | the comment explaining the audio tracks, which was now wrong — it described the fix that caused this fault |
| `backend/channels/widget-reachable.js` | **new** — fetches our own widget from the snippet's address and reports why it failed |
| `backend/routes/connections.js` | runs that check when you add a website, logs it, returns it with the snippet, and never blocks the snippet |
| `website/deploy-agent.html` | shows the verdict above the code you copy |
| `backend/test/call-hears-the-caller.test.js` | rewritten — 7 tests driving the real bridge with real audio |
| `backend/test/widget-address-is-checked.test.js` | **new** — 8 tests, including the parked-domain case that a status check would miss |
| `backend/test/website-widget-on-a-real-site.test.js` | one test added: the bubble is really drawn on screen, at a size you can click, and the answer is painted in it |

---

# PART 10i — HALF WORDS, A PAUSE, AND THEN A LINE THAT MADE NO SENSE

**What you reported:** on the call the agent "speaks half words, pause then other random line, does not listen to correctly to what I say."

That is one experience with **four** separate causes, and all four lived in the few lines of code that run when a caller talks over the agent. I had got the first of them right and never written the other three. Reading the official specification for the API we use is what found them — this is not a matter of taste or tuning, it is a requirement I had not implemented.

---

## What is supposed to happen when you talk over the agent

Four things, together:

| | | |
|---|---|---|
| 1 | **Stop the sound** | drop whatever the phone network still has queued, so you don't hear the agent finish a sentence you already interrupted |
| 2 | **Tell the model what you actually heard** | so the words you never heard are removed from its memory |
| 3 | **Stop believing we are still talking** | so your reply is heard immediately |
| 4 | **Throw away the tail of the abandoned sentence** | cancelling isn't instant; frames of the old sentence are still arriving |

**Only the first was happening.** Here is what each of the missing three did to your call.

---

## 2. The model was never told what you heard — this is the "random line"

This is the important one, and it is a plain requirement of the API rather than a nicety. OpenAI's own guide says that over a WebRTC or telephone (SIP) connection the server keeps the outgoing audio itself and can trim it, but:

> "With a WebSocket connection the client manages audio playback, and thus must stop playback and handle truncation."

We use a WebSocket connection, because that is how Telnyx streams a call. So **the model has no idea how much of its own sentence reached you.** You have to tell it, by sending the duration you actually played, which — in the guide's words — *"removes the unplayed portion from the conversation."*

We never sent it. Not once.

So picture what was happening. The agent begins a six-second sentence. Two seconds in you start speaking. We correctly stop the sound — and the model goes on believing **it said all six seconds.** Four seconds of speech that, to you, never existed are sitting in its memory as something it definitely said. Its next line then follows on from those four seconds.

**That is your "random line".** It was never random. It was a perfectly sensible reply to a conversation that only one of the two of you had had.

It is now sent on every interruption, with the real figure:

```
you hear 1.2s of a 6s sentence
  -> the model is told: this sentence ended at 1,200ms
  -> the rest is removed from its memory
  -> its next line follows on from what you ACTUALLY heard
```

And the figure is measured from the moment the audio **started playing in your ear**, not from the moment we handed it to the phone network — those are seconds apart, because the model can push six seconds of speech down the wire in a fraction of one. A test deliberately reports the wrong one of those two figures and fails.

---

## 3. For seconds after you interrupted, you were still not being heard

This is the "does not listen to correctly to what I say" part, and it is almost funny in hindsight.

When you interrupt, we throw away the queued audio. But the part of the system that decides *"is that the caller talking, or our own voice echoing back?"* was still counting those discarded seconds as **our voice being in the air.** For every one of them, your reply was held back as possible echo.

So: you interrupt. The agent goes quiet. You speak into a silent line. And you are not heard — for as long as the audio nobody will ever play would have lasted. Up to five or six seconds.

It now stops the clock the instant the audio is discarded, because that is the truth: we are not speaking any more. A test interrupts a six-second sentence and then checks that the next half-second of your speech reaches the model — it used to lose almost all of it.

---

## 4. A stray fragment after the line went quiet — the "half words"

Cancelling a reply is not instantaneous. Frames of the sentence you cut off are already in flight and keep arriving for a moment afterwards — and they were being played to you, **just after** we had cleared the queue to stop that very sentence.

So you heard: the line cut off, a gap, and then half a word out of nowhere. Exactly as you described it.

Anything belonging to a sentence you cut off is now dropped. And because a guard like that can easily go too far, there is a test for the opposite case: the agent's **next** sentence must play normally, or interrupting would leave you in silence.

---

## And the written record now matches the call

The same specification notes a limitation worth knowing about:

> "This solves the problem of removing unplayed audio but doesn't provide a truncated transcript."

In other words, trimming the model's memory does **not** trim the transcript it reports — it still sends the text of everything it generated. So your call history in the app was recording whole sentences that you cut off a second into. Read back, the agent appeared to have said things you never heard, with its next line answering them.

The words are kept, because they are what the agent was saying, and the interruption is now marked:

> *"Good afternoon, you have reached Tony's Pizzeria, we are open until eleven tonight and our specials this week are… **… (the caller cut in here, so they did not hear the rest)**"*

Guessing which exact word you got to would be inventing a detail nobody has. Marking where it happened is honest and makes the record readable.

---

## What I deliberately did NOT change

In the three releases before this one I "fixed" the call by changing the AI model, the session settings, the transcriber and the voice-detection sensitivity — none of which was ever the cause. So this time I checked our voice-detection settings against the official guide instead of adjusting them on a hunch, and they are already what that guide recommends:

| Setting | Ours | What the guide says |
|---|---|---|
| Detection mode | semantic, "low" eagerness, falling back to silence-based | semantic VAD is "less likely to interrupt the user", and `low` lets the user "take their time to speak" |
| Loudness threshold | 0.6 (their example uses 0.5) | a higher value "might perform better in noisy environments" — a phone line is one |
| Silence before the turn ends | 800ms (their example uses 500) | shorter values end the turn sooner; longer protects a pause mid-sentence |

So nothing there was touched. The faults were in the interruption handling, and that is where the work went.

---

## How I know

Measured against the real call bridge before and after, and held by **ten new tests**, each of which I confirmed fails when its fix is removed:

| What a test checks | What it caught |
|---|---|
| the model is told how much you heard | nothing was sent at all |
| the figure is the audio you *heard*, not what we *sent* | reporting the sent figure fails the test |
| the sound stops at the same moment | — |
| the tail of the cut-off sentence is never played | fragments were played after the line went quiet |
| but the agent's **next** sentence plays normally | the guard must not swallow fresh audio |
| you are heard immediately after interrupting | you were lost for seconds |
| nothing is trimmed when nobody interrupted | would delete words you *did* hear |
| no trim when the agent had said nothing | would log an API error you cannot act on |
| the call log records that you took the floor | it was silent about it |
| the written record marks the interruption | it claimed sentences you never heard |

---

# PART 10j — WHY THE CALL KEPT BREAKING, AND WHAT WAS ACTUALLY WRONG

**What you reported:** *"it greets, I hear half greeting, it then pause, say some other sentence with no purpose, does not listen to exactly, nor the receiving end is working properly nor the speaker end."*

Four releases in a row I told you the call was fixed. You found it broken each time. Before anything else in this part, here is why that kept happening — because the cause is not in the product, it is in how I was testing it.

---

## My tests were kinder than a phone line

Two specific ways, and both of them hid this fault completely.

**One — the carrier in my tests stayed quiet until I told it to speak.** A real one opens the audio stream and then streams **continuously, on both sides of the call, from that moment**, whether anybody is talking or not.

That single difference is the whole fault. My previous fix identified which side of the call you were on by using the quiet window before the greeting — anything arriving before we have played a sound cannot be our own echo, which is true and needs no measurement. But on a real line **that window is full of frames, on both sides**. So both sides were branded "the caller", permanently. The check that recognises our own voice then never ran on either of them.

**Two — the model in my tests never did anything on its own.** The real one *listens*. It decides for itself when it has heard speech, and it cancels its own sentence when it believes you have started talking.

Put those together and your call is explained exactly:

| What happened | What you heard |
|---|---|
| Both sides branded "the caller", so our own voice was fed back to the model | — |
| The model heard the agent's own voice and took it for you starting to speak | **the greeting cuts off mid-word** |
| It cancelled its own sentence | **a pause** |
| It then answered what it thought it had heard — itself | **a sentence with no purpose** |
| Meanwhile your voice was arriving interleaved with the other side, 40ms of audio for every 20ms of real time | **"does not listen to exactly"** |

That last row is worth its own line. The model listens to **one** stream. Both sides of your call were being appended to it, so your words arrived chopped between frames of the other side. Measured on the real bridge: of seventy frames you spoke, it could make out speech in **forty-two**, and never once decided a turn had happened. You talked; nothing came back.

**So before fixing anything, I rebuilt the test harness to behave like a phone call** — a carrier that streams both sides continuously from the moment it connects, with an echo of our own audio coming back re-encoded and late, and a model that listens and cuts itself off if it hears its own voice. Then I asked it for the only thing that matters: **one whole call that works.** It failed, in exactly the way you described. That is the first time my tests and your phone agreed.

---

## What was fixed

### 1. Silence no longer brands a side of the call

The rule — *an echo cannot precede the sound it echoes* — is sound. The mistake was accepting **any** frame as proof, including a frame of pure silence. It now takes a quarter-second of real **speech** before the greeting to establish a side as yours. Silence tells you nothing about whose line it is.

### 2. The model is given one voice, not two

Exactly one side of the call now reaches the model, and never two. Which one is decided like this:

- a side proven to be **our own voice** is never forwarded;
- a side proven to be **yours** — because it spoke before we played anything, or because it is speaking while we are silent — is locked on to, and anything held for it is delivered in the order you said it;
- until there is proof, the first side seen is used, because the model's own turn detection needs an unbroken stream: starve it and it never decides you have finished, so it never answers at all;
- an unproven side is **not** forwarded while our own voice is playing — that is exactly when it might be an echo. It is held, and released the moment the side is proven.

### 3. An echo stops when we stop. You don't.

This is the rule that makes the rest safe, and it needs no measurement, no threshold and no luck.

Recognising our own voice by its shape is best-effort: it works when the clocks line up and degrades when the server is busy. For a while the code released held audio whenever recognition had not *proven* it ours — and on a loaded server that meant our own greeting reached the model after all. It showed up as my own tests failing about one run in three, and **it was the product failing, not the test.**

But the moment our audio ends, the two become trivially different:

| | |
|---|---|
| A side **still speaking** into our silence | you — everything held for it is delivered |
| A side that **fell quiet exactly when we did** | our own voice — what is held for it is dropped unheard |
| A side that held only **a brief word** | you. An echo of a five-second greeting lasts five seconds; a word does not |

### 4. A wrong verdict can no longer deafen the agent

Writing a side off as "our own voice" used to be final: never listened to again, nothing in the log, the agent simply deaf for the rest of the call. Now the rule above **overrides any previous verdict.** Whatever the audio comparison gets wrong, the call itself takes it back.

This is the single most important change in this release. It means that no mistake in the hardest part of the system can produce the fault you have reported four times.

### 5. If the side we are listening to goes dead, the call carries on

A carrier can stop sending one side mid-call — a leg put on hold, a renegotiated stream. Without a guard the agent would go deaf for the rest of the call with nothing in the log to say why. It now notices within 400ms and switches, and says so in your call log. I found this by accident while testing a mirrored line, which is exactly the kind of thing that only turns up when the harness is honest.

### 6. And the interruption handling from the last release still holds

When you really do talk over the agent, all four of these happen together: the sound stops, the model is told how many milliseconds you actually heard, we stop believing we are still speaking, and the tail of the abandoned sentence is thrown away. PART 10i has the detail.

---

## What I did NOT change, again

Nothing in the voice-detection settings, the model, the session or the transcriber. I checked them against the official guides rather than adjusting them on a hunch, and they are already what those guides recommend. Three earlier releases were spent changing exactly those things, and not one of them was ever the cause.

I also want to record one thing I got wrong *during* this work, because it is the same trap in a new coat. Partway through I spent two rounds adjusting thresholds to tell our echo from a caller's voice, and could not get a clean margin. The reason was my test audio: both "voices" came from one generator with a different seed — far more alike than a person and a synthesised agent ever are. I was tuning an algorithm against audio that does not exist, at the cost of the audio that does. With two genuinely different voices — different pitch, syllable rate and harmonics — the separation is not marginal at all:

| | our own echo | a different person |
|---|---|---|
| match score | **1.00** | **0.07** |
| segments agreeing on one delay | 12 of 12, at a steady 160ms | 3 of 12, scattered |

The adversarial pair is still in the tests, but it now asserts only the thing that matters on any audio: **the caller is never declared to be our own voice.**

---

## How I know, this time

| | |
|---|---|
| **907** tests pass in the full project, **686** from a clean unzip of the deploy package | run from the zips in this message |
| **One whole-call test** drives greeting, two exchanges and a close, against a carrier and a model that behave like the real ones | it failed before this work, in your exact words |
| The same call is run **with the carrier's track names swapped**, **on a line with no echo**, **on a line that mirrors you onto both sides**, and **with the side we are listening to going dead** | nothing depends on labels or on luck |
| Every fix was **deleted in turn** to confirm a test fails without it | six of the seven are caught. The seventh turned out to be a redundant backstop — deleting it changed nothing, because every path already stops a second side. Rather than leave code that reads as though it were doing the work, it now reports if it ever fires, and this manual says plainly that it is not a tested fix. |
| The voice tests were run **three times in a row** before shipping | a test that fails one run in three gets ignored, and an ignored test is worse than none |

**If the call is still wrong after this**, the one thing worth sending me is the connection log for the call, from your dashboard. It now names which side of the call the model is listening to, which side our own voice came back on, how many frames of it were kept out, how many times you took the floor, and whether a side stopped sending. Three releases were spent inferring those from symptoms.

---

# PART 10k — THE JUNK CARD, THE PERMISSION THAT DOES NOT EXIST, AND THE REDIRECT

Three faults, three different causes, and two of them are the same shape as faults this product has had before: **one idea written down twice, with the copies drifting apart.**

---

## 1. The card in Orders with nothing in it

**What you sent:** a card titled `phone:call_4J-pM05Yk9IP`, saying *"Do this: Read and reply if needed"*, whose customer was that same id, and whose "customer message" was a question about delivery and the menu.

**That message was not from a customer. It was the agent talking to itself.**

When the agent needs a price or a menu detail mid-call, it asks your documents a question. That lookup takes **one of two routes**: over the open link to your computer, or — for an installation that is directly reachable — a plain request to the same endpoint a website chat uses.

The first route marks itself `internal`. The second marks itself `lookup_only`. **Nothing on the receiving side ever read `lookup_only`.** So every lookup that took the second route opened a card in your Orders section, holding the agent's own question filed as a customer's words, with nothing in it anyone could act on.

There was already a guard against exactly this, and a test for it — and the test used the name that worked. That is the same fault as the two copies of the widget file and the two places a website was recorded: one idea, two names, one of them ignored.

**Now:** both names are read, the platform sends both, and a test sends each of them separately. Calls from real numbers still appear, as they should — that part was right.

**And a card never shows one of our own ids as a person again.** `phone:call_...`, `conv_...`, `whatsapp:wamid...` are this system's internal references. Where there is no real name or number, the card says so in words instead. An id tells you nothing except that the software is confused.

---

## 2. "I am not keeping a record — turn on the permission in the app"

You asked your employee how many calls it had answered today, and it said that.

**There is no such permission anywhere in the app.** The setting it was talking about is read in two places and set in none — there is no switch, no checkbox, nothing. You were sent to look for a control that was never built, to fix a problem you did not have.

And the figures were there the whole time. "How many calls today" is recognised as a question about the employee's own work and answered **directly from the records**, without going near the AI — which is right, because a fact should not be paraphrased. But that shortcut was reading from an *optional* separate file, off by default, instead of from the records your Activity and Stats screens are built from. The employee had the answer and was looking in the wrong drawer.

**Now** it answers from the same records you can see, in the same numbers:

> *"Today I have answered 2 calls (about 2 minutes in total) and handled 1 written conversation. Of those, 1 still waiting on someone. 1 came to nothing — questions answered with no job to do."*

A test asserts the reply contains the real figure, matches what your own screen says, and never contains the words "permission" or "turn on".

---

## 3. The bubble that appears and cannot speak

**What you reported:** the website card never leaves *Finishing setup*, and a message in the bubble answers *"Could not reach us just now. Please check your connection."*

That sentence is shown for exactly one thing: **the browser refused to make the request at all.** Not a server error — those have their own messages. The request never happened.

Here is the mechanism, and it is one that every check I had would miss:

> Before a cross-origin message carrying JSON, a browser sends a **preflight**. **A preflight answered with a redirect fails.** Not follows — *fails*. Meanwhile a `<script src="...">` follows redirects perfectly happily.

So on an address that redirects — **a bare domain sending you to its www one is the ordinary case** — every symptom follows in order:

| | |
|---|---|
| `hirealien.js` loads | the script tag follows the redirect |
| the bubble appears | correctly, and looks installed |
| the first message is refused by the browser | **"could not reach us just now"** |
| so no session is ever granted | **the card sits on "Finishing setup" for ever** |
| and last release's address check reported everything fine | it fetched the file *with redirects followed* |

Every one of those is in your report, including the last one.

**Two things changed.**

The check now asks whether the address redirects **before** following it, and if it does, it tells you the address it ends at — because that is the one that belongs in your settings.

And more usefully: **the snippet is corrected for you.** If the address in your settings redirects, the code you are given is built from the address it ends at instead, and the correction is recorded in your connection log as `widget_address_corrected`. You get a snippet that works while you fix the setting, rather than a warning and a broken paste.

A browser test proves the mechanism rather than describing it: the same page, the same code, one address that redirects and one that does not — the script loads through both, and only the direct one can send a message.

**What you should still do:** set `PUBLIC_BACKEND_URL` in Render to `https://www.hirealien.com` — the address that does *not* redirect. Everything else that reads that setting (the phone call's audio address, links in emails) wants the same thing, and only the snippet can correct itself.

---

## And an ordering fault found while fixing it

The snippet was being **stored before** the check that can correct its address. So the dashboard would have handed you a corrected snippet while the saved copy kept the broken one — and reopening the card would have shown the bad address again. One snippet, settled first, written once. There is a test that fails if those three steps are ever put back in the wrong order.

---

## How I know

| | |
|---|---|
| **934** tests pass in the full project | run from the zips in this message |
| Each of the three faults was **reproduced first** | the junk card, the dead permission, and the redirect each have a test that failed before the fix |
| The redirect is proved **in a real browser** | script loads through it; message refused — and the direct address works |
| Every fix was **deleted in turn** to confirm a test catches it | five of five, after two gaps were closed: one test checked a helper without checking that the record used it, and one read the source for text a disabled branch still contained |
| The full suite was run **twice over** before shipping | the first cold run caught a real weakness in the call — a *short* agent reply makes a short echo, and the rule that releases a caller's brief word was releasing that too. Short bursts are now judged on whether they sound like us, not only on their length. |

---

# PART 10l — THE AGENT'S JOB, AND THE BUTTON THAT REFUSED YOUR OWN ADDRESS

---

## 1. "It's the agent's job to place the order"

You are right, and the instruction that made it behave otherwise was mine.

**What you heard:** the agent saying it could not reach the business because the system was not connected, then asking for your details so someone could call you back to confirm an order it was perfectly capable of taking itself.

**Two things were wrong, and the second is worse than the first.**

### The words

When a single document lookup failed — one price, one detail — the agent was instructed, in so many words, to *"apologise briefly, offer to take a message and their number, and say someone will call them back."*

One lookup failing is a narrow thing. That instruction turned it into the end of the conversation. It also handed the caller an internal detail — *"their computer is not connected"* — which means nothing to a customer and makes the business sound broken.

**It now reads the opposite way:**

> You could not look that particular detail up. Do **not** mention systems, computers, connections or anything technical — the caller does not know or care what is behind you. Do **not** offer a call back and do **not** end the conversation. Say only that you cannot confirm that one detail right now, and **carry on with the job**: take the order, write down what they want, and give them their reference. Never invent a price you could not look up — if it matters, tell them someone will confirm that one thing.

And the priority you described is now stated **first**, before anything about how to do the job, on **both** voice and chat — because it is the same employee:

> **FINISHING THIS ORDER IS THE POINT OF THE CALL.** You are the person who handles this, not a message service. Do not offer to take a message, do not promise that someone will call back, and do not end the call with the order unfinished, unless the caller themselves decides not to go ahead.

A complaint handler gets the same sentence about the complaint, an appointment taker about the booking. Tests check every role, on both channels.

### And the deed, which was worse

**An order taken while your computer was off never reached you.**

The order was saved on the platform and pushed to your app over the open link. If that link was down — laptop shut, wifi gone, app not started — the push answered "offline" and **that was the end of it.** Nothing ever delivered it. The caller was told out loud that their order was placed, the platform had it, and your Orders screen was simply missing a customer.

That is not a message failing to arrive. That is the business not knowing about an order it accepted.

**Now:** anything the agent *did* — an order, a complaint, a booking — is held on the platform until your computer collects it, and handed over the moment your app asks for work. It is forgotten only once your app has actually taken it, so a laptop that drops off mid-handover gets it again rather than losing it. Tests prove all three: it is queued when you are offline, delivered when you come back, delivered **once**, and never dropped while undelivered.

So the chain you asked for now holds end to end: **the agent places the order → the platform records it with the reference the caller was read → it is delivered to your computer → it appears in Orders with its notification**, whether or not anything was connected at the moment the call happened.

---

## 2. The button that told you to fill in your own address

**What you reported:** click Connect, paste your Bolt URL, click the button below it — and a red line says *"please fill in [that bolt url]"*. Close it, and the card stays on *Finishing setup*.

This is real, and here is exactly why it says your own address back at you.

The connect dialog is shared by every channel and every panel. Its one button was given a handler **once**, when the page loads, using `addEventListener` — while each panel that reuses that button also set `.onclick`. **Setting `.onclick` does not replace a listener added with `addEventListener`.** Both ran, on every click.

So pressing **Copy code** on the install panel *also* ran the connect form's validation. That validation looks at every input in the fields area — on that panel, the "add another website" box, normally empty — and names the missing one by reading the element just above it. The element just above it is **the list of addresses you have already added.** Hence:

> Please fill in: my-site.bolt.host

Your own address, in red, telling you to fill in what you had just filled in.

**And it was worse than a wrong message.** If anything *was* typed in that box, the same stray handler ran the whole connect flow again and opened a **second** website connection — one with no address on it, which never finishes. The card you were watching then sat on *Finishing setup* for ever, because the connection being set up was no longer the one in front of you.

**Now** the button has exactly one handler, set together with its label, through one function that every panel uses. A test drives the real page in a real browser: pastes an address, connects, presses **Copy code**, and fails if a red line appears or if a second connection is opened behind it. Another test fails if any panel ever sets that button's behaviour directly again.

---

## 3. And one more way the bubble could not speak

While proving the above end to end, one more silent killer turned up, and it is worth knowing because it is invisible from your side.

**A page served over https is not allowed to talk to an http address.** The browser blocks it before anything is sent, and the chat reports it as *"could not reach us just now"* — the same sentence it shows for a broken connection. Nothing reaches the platform, so nothing here can notice.

Almost every site builder's preview is https, so this is fatal on your customer's site while your own http test works perfectly. The address check now catches it by name and tells you to set `PUBLIC_BACKEND_URL` to the https address. Local addresses are exempt, because a browser treats `localhost` as secure and you must still be able to test before going live.

---

## How I know

| | |
|---|---|
| **934** tests pass in the full project | run from the zips in this message |
| The connect button is driven **in a real browser**, as you drive it | it failed before this fix with your exact red line, naming your own address |
| An order is taken with the computer **switched off**, then delivered when it returns | queued, delivered once, never dropped |
| Every fix was **deleted in turn** to confirm a test catches it | — |
| One existing test **required the fault** and was rewritten | it asserted the agent should "offer to take a message" when a lookup failed. That seemed kind, and it is what produced the call you heard. A test that pins the wrong behaviour is worse than no test, and it is recorded here rather than quietly changed. |

---

# PART 10m — THE BUILDER'S SANDBOX ADDRESS, AND READING THE DOCUMENTS FIRST

---

## 1. "That website is not on this connection's list"

You quoted our own log back at us, and the refusal in it was correct. The address the chat loaded on really was not on your list — and that list is the thing that stops a stranger embedding your agent on their site and spending your credit.

**The advice that followed it was useless, though.** It said to add the address. Look at what it was asking you to add:

```
zp1v56uxy8rdx5ypatb0ockcb9tr6a-oci3--5173--0df13572
    .local-credentialless.webcontainer-api.io
```

That is a session id, a port and a hash. Your site builder runs your site in a sandbox and **generates a new one of those every time you open your project.** By the time you had finished reading the message, the address had already changed. Telling you to add it was telling you to chase something that no longer exists — and your live address (`ai-agent-chat-websit-l773.bolt.host`) is a different family altogether, so adding one never covers the other.

### What happens now

The platform recognises the sandbox families of the builders people actually use — Bolt and StackBlitz's WebContainers, Lovable, v0, CodeSandbox, Replit, Codespaces, Gitpod, Netlify, Vercel, Cloudflare and others — and the refusal in your connection log now comes with **buttons**:

| | |
|---|---|
| **Allow** *(that exact address)* | for a one-off: a staging site, a new domain |
| **Allow all Bolt / StackBlitz previews (webcontainer-api.io)** | for the one that actually helps: your chat works in your builder from now on, however many times the sandbox address changes |

One click. It goes into your allowed list where you can see it and remove it, and the message explains plainly what allowing a family means. Your live website is unaffected either way.

**What it does not do is open the door.** A test allows the preview family and then checks that an unrelated website is still refused — because the whole point of the list is that it keeps saying no to everyone else.

### Why the buttons were not there the first time I tried

Worth recording, because it was silent. I first marked the allowable addresses inside the message text and had the dashboard pick them out. The message is trimmed to 300 characters for storage, the markers were at the end, and they were cut off — so no buttons appeared and nothing said why. Data belongs in a field, not in prose that something else is allowed to shorten. It is a field now.

---

## 2. "It does not read the documents"

You asked the agent on a call **"what pizza do you have?"** and it did not answer properly. You are right about the priority: every question about the business has to go to the documents first.

Here is why that one failed, and it is a specific and avoidable mistake on my part.

The instruction the agent had said:

> NEVER INVENT ANYTHING ABOUT THIS BUSINESS. Prices, hours, what is available, where they deliver — always look these up before you say them.

That is a **prohibition on lying.** And a model does not experience *"what pizza do you have?"* as lying. **It knows what pizzas are.** So it answers warmly and plausibly — "we have a range of classic pizzas, the usual favourites" — without ever calling the lookup, and without believing it has broken any rule it was given. The rule was about prices; the question was not about a price.

**A prohibition on lying is not an instruction to look something up.** So now it is one:

> **LOOK IT UP BEFORE YOU ANSWER. THIS IS YOUR FIRST STEP, EVERY TIME.**
> The moment a caller asks ANYTHING about this business, look it up before you reply. That includes:
> - *"what do you have?"*, *"what is on the menu?"*, *"what kinds do you do?"*
> - what anything costs, what sizes or options there are
> - opening hours, whether you are open now, how long something takes
> - whether you deliver somewhere, the delivery charge or minimum
> - whether something is available, in stock, or can be booked
> - any policy: refunds, allergies, parking, payment, bookings
>
> You already know what pizzas, haircuts or repairs are in general. **THAT IS NOT WHAT YOU WERE ASKED.** You were asked what THIS business has, and only its own documents know that. Answering from your own knowledge is wrong even when it sounds reasonable — especially then, because nobody can tell.

The question you asked is named in it, in the wordings people actually use. "Always look up prices" was never going to cover it.

The same now applies on **chat**, where the documents are fetched for every message but nothing told the agent to prefer them over what it already knew. And the old line there — offering to fetch a human whenever the documents fell short — is gone, because one missing detail is not a reason to stop taking the order.

### Proved against a real document

There was already a test proving a **price** reaches the agent from a real `menu.txt`. A price is the easy case: the agent plainly cannot know it.

There is now one for **your** question. The same call, the same file, asked "what pizzas do you have?" — and it requires the business's own three items to come back from the document. A general answer about pizza cannot contain them.

Finding it also exposed a weak test of my own: the stand-in AI in that test answered *"a margherita is $11.50"* whatever it was asked, which was fine while the only question asked was about a margherita. Asked what was on the menu it said the same thing — so the test could not have told a real answer from the stub's one trick. It now reads the documents out of the prompt it is given, as a real model would.

---

## How I know

| | |
|---|---|
| **940** tests pass in the full project | run from the zips in this message |
| The sandbox refusal is driven **end to end** | refused → one click in the real dashboard → the same address chats → **tomorrow's different sandbox address chats too** → a stranger's site is still refused |
| The menu question is driven **end to end** | a real call, a real `menu.txt`, and the business's own items must come back |
| Every fix was **deleted in turn** to confirm a test catches it | — |
| Two existing tests pinned wording I had replaced | both were right about what they wanted — one about never inventing facts, one about never promising a transfer. Each sentence was restored where it belongs rather than the tests being loosened. |

---

# PART 10n — THE FIVE THINGS, AND WHAT WAS ACTUALLY WRONG WITH EACH

---

## 1. The CRM card you photographed twice

You sent the same screenshot again: a card whose customer was `phone:call_4J-pM05Yk9IP`, holding one line, with nothing in it anybody could act on.

Last round I stopped new ones being written, and tested it. **You were still looking at the same card because nothing ever cleaned up what was already on your computer.** Your CRM file still held every card written before the fix, and it is read on every start. A fix that only applies to future data leaves a screenshot exactly as it was.

Three separate causes, each reproduced as a failing test before it was fixed.

**The old cards are gone from your file, not hidden.** Removed on load and written out, once. The rule is structural rather than a guess: a real phone conversation always has a call id, so a phone record with none did not come from a call. It is kept anyway if it carries a reference, an outcome, or any real idea of who it was — so **a withheld-number call and a phone order with no call id both survive.** There is a test for exactly that, because careless cleanup costs you real conversations.

**Your own test chat was opening customer cards.** `/test-chat` exists so that trying your agent out "never gets confused with real customer traffic". It shares its handler with the live one, and nothing in the request said which door it came in by — so every message you typed into the test box opened a card in your Orders section, titled with a conversation id.

**A conversation id can no longer become a person.** `/chat` used one value for two jobs: keying the record *and* naming the customer. Mutation testing showed that putting the old line back broke nothing — because every id this app generates for itself starts `conv_`, which the display already screened out. **Meta's thread ids are plain numbers.** `17841412345678` sails through any such screen, gets printed as your customer, and looks enough like a phone number to be dialled by somebody trying to ring them back. There is now a test for that exact case, and the fix is structural, so there is no shape left to miss.

Cards now read **"A caller"**, "Someone on WhatsApp", "Someone on the website" when nobody told us — never an id.

---

## 2. "The agent says it has no access to its own stats"

You have reported this three times. The employee was not being evasive: **the access really was missing, in two different places.**

### A list of words decided whether your question counted as a question

Before anything was looked up, a function called `looksLikeBossQuestion` demanded one word from this list:

```
order · lead · booking · call · message · conversation
customer · capture · today · this week · so far
```

That list does not contain **"chats"**. Your own example — *"how many chats come in through meta and how many of them are closed successfully"* — failed that test and **was never looked up in your records at all.** Nor does it contain *meta, WhatsApp, Instagram, closed, completed, successfully* or *updates*.

Every round I added words to that list. There is always a next word. That is why this kept coming back.

So the shape is inverted. The list of **things this employee does** is a fact about your product, not about English, so it can be complete. The list of **ways to ask** no longer has to be. And some words only a manager ever says — *stats, pending, closed, Meta, updates* — settle it on their own, because *"what updates do you have for me"* contains "do you have", which is how a customer asks for a vegetarian option. A customer asking "how much is a large pepperoni" still gets a price, and there is a test in both directions.

### The figure you asked for did not exist anywhere in the product

Having failed the gate, your question went to the model with its briefing — which carried per-channel **conversation counts** and nothing else per channel. There was **no per-channel completed figure anywhere in the code.** So "how many of them closed successfully" had no number in front of it, and a model with no number says it has no access. It was telling you the truth.

Every channel is now counted by outcome in the same pass, with the **same definitions the Activity screen uses**, so the number it tells you and the screen you are looking at while you ask cannot disagree. Both figures sit on **one line per channel**, because a model asked to assemble an answer from three places gets it wrong often enough to matter, and a confident wrong number is worse than a hedge.

**"Meta" is defined once** as WhatsApp + Instagram + Messenger, and rolled up, so the spoken answer and the briefing cannot come to mean different things by it. Windows added: yesterday, the last 7 days, the last 30 days — you could not ask "how was yesterday" before, because there was no yesterday in there.

And the answer **leads with the number you asked for.** Ask about Instagram and you get Instagram, not the total for every channel. Anything it cannot place falls through to the full day's figures. The one outcome ruled out entirely is it telling you it cannot tell you.

---

## 3. The call, measured instead of guessed

You asked for "minimal to zero noticeable pauses" and set a target: under a second from the end of your speech to the first sound back, ideally 300–700 ms.

**Nothing in the call code measured anything.** "It feels slow" and "it is slow" were the same report, which is how two earlier rounds of tuning were lost.

So the first thing added was a measurement. Driving a whole call through a test harness and varying only one thing — how long turn detection waits through silence:

| Turn-detection wait | Caller hears a reply after |
|---|---|
| 200 ms | **263 ms** |
| 500 ms | **566 ms** |
| 800 ms | **869 ms** |

**Our own handling: under a millisecond.** The audio path was never the problem, and there is now a test that fails if it ever starts buffering. The wait *is* the pause, almost one for one. Three real causes, none of them in the audio.

### Turn detection was set to the slowest value there is

`semantic_vad` with `eagerness: 'low'`. OpenAI's own voice-activity guide: low *"lets the user take their time"*, high *"chunks audio as soon as possible"*, auto is medium. It was chosen in a round when your complaint was the opposite one — being cut off.

Now at `auto`, their documented default, which by the table above lands inside your 300–700 ms band. Tunable on your live line with one setting, `VOICE_VAD_EAGERNESS`, with no deploy.

Crucially: **eagerness is not what stops you being cut off — semantic detection is.** It scores whether the words sound *finished*, so a complete sentence is answered at once either way and only trailing-off speech waits at all. The silence-based fallback was deliberately **not** sped up, because silence is all it has to judge by, and there is a test that fails if somebody speeds it up later.

The residual risk is real, so the other half of the change: the agent is now told that if it is handed half a phone number or half an address, it says *"sorry, go on"* rather than reading a fragment back as though it were complete. Three hundred milliseconds is not worth a wrong delivery address.

### A document lookup was running a second language model

This is the big one, and **it was my own doing last round.** When the agent asks what is on the menu, the question crosses to your computer — and your computer then called **its own AI** to compose a sentence about your documents, while the caller listened to silence.

None of that work is needed. The voice model is the one that has to speak and is already told to answer from the documents: it wants the sections, not a paraphrase. Now one local file search, no model call. There is a test that counts model calls and fails if any happen — and checks the real `11.50` from the real file comes back, because a price that passes through two models is a price that can change on the way.

### The same question was asked twice

A caller asks what is on the menu, then the price of one item, and the agent paid the round trip again — and a model re-checking itself can pay it three times in one turn. Answers are now remembered for the length of the call.

Mutation testing found something nasty here: caching **order-taking** broke no test, because a second guard happened to block it. Two guards where one is dead weight means the live one is untested, and "order two margheritas and get one" is not a bug to find out about later. Rebuilt as one tested guard.

### And a fault found while looking — this is probably why the junk card kept coming back

The `internal` flag that stops a lookup opening a CRM card is set correctly, and there is a test proving it reaches the **websocket**. Your app also has a **long poll**, used whenever that socket is not up — and that route builds its reply field by field and **never listed `internal`**. On that transport, every lookup on every call still opened the card you photographed. The guard was real, the test was real, and it covered one of the two ways the question travels.

### What your log now says

```
Reply speed: 566ms typical, 571ms worst, over 5 replies;
no document lookups were needed. Our own handling added 0ms at worst.
```

The figures go onto the call record too, so releases can be compared instead of argued about.

---

## 4. Every document type, read properly

You listed PDF, DOCX, DOC, XLSX, XLS, CSV, PPTX, TXT, JPG, JPEG, PNG and WEBP.

**The indexer read four kinds of file:** `.txt`, `.md`, `.csv`, `.json`. Everything else hit this line and vanished:

```
console.warn(`[indexer] Skipping unsupported file type: ...`)
```

A console warning inside a packaged desktop app is a message to nobody. And drag-and-drop had **no check at all** — so a PDF menu could be dropped on the window, copied into your documents folder, listed as a document, and never read. Your agent then told your customers it had no menu, with the menu sitting right there.

All of them are now read, **locally, with no new dependencies.** Your documents are the one thing that must never leave your computer; a parser is a dependency with a supply chain, and one that reads every business document on the machine is the highest-value place in this product to hide something. There is a test that fails if that file ever gains a way to reach the network, run a command, or import anything beyond Node's own zip and inflate.

### The PDFs were the hard part

Three different producers were tested, and that is where this round's two worst bugs were hiding. One producer would have passed and shipped.

| Producer | What it does that breaks a careless reader |
|---|---|
| **reportlab** | writes a *filter chain* — ASCII85 then Flate. The first version read only a single filter and reported a perfectly readable menu as **"this is a scan"**. A wrong diagnosis is worse than none: you would have gone off to re-photograph a file that was fine. |
| **LibreOffice** (and Word, Chrome, Pages) | subsets its fonts, so the byte on the page is a *glyph number*, not a letter. Without reading each font's own ToUnicode table the page comes out as `" " !" "" # $ !!`. |
| **LaTeX** | writes **no space characters at all** — the gap between words is a *number* inside the array. Without that, your menu is `Margherita11.50` and no search for "quattro formaggi" can ever match it. |

### DOC and XLS are read exactly, not fobbed off

My first attempt scanned for readable characters and returned Word's built-in **style names** — "Heading 1", "Default Paragraph Font" — as your document, and your spreadsheet as several thousand `ÿ` characters. That would have gone into the index and been answered out of. Worse than refusing. Both now go through the real compound-file container, the Word piece table and the Excel BIFF records: your second sheet, your real numbers, exact.

### What cannot be read says so

A scanned PDF holds pictures of words and no text at all. It is now named as a scan, with the thing to do about it: take a photo of the same page instead, because photos **are** read. And a file that cannot be read appears in your log, naming the file and what the AI does read — instead of a console warning. One broken download no longer costs you every other document.

**End to end:** a real PDF menu in the documents folder, a caller asking *"what pizzas do you have and how much is the quattro formaggi?"*, and `14.75` comes back from `menu.pdf`. No stand-in model anywhere in that test.

---

## 5. Instagram, signed in at Instagram

You asked to remove the Facebook Page dependency and use Meta's own Instagram Login.

The error message this replaces was **thirteen lines long**, and it had to be, because the Page route fails in three ways that look identical from outside: no Page came back, a Page came back with no Instagram attached, or the account really is still personal. One owner was told repeatedly to switch their Instagram account to Professional. It already was. The actual problem was a link between two Meta products, in a settings screen on a third.

Now: **Connect Instagram → sign in on Instagram's own screen → approve two permissions → connected.** No Page, no Facebook Login, no linking.

| Step | What happens |
|---|---|
| 1 | You go to `instagram.com/oauth/authorize`, with `enable_fb_login=0` |
| 2 | The code is exchanged at `api.instagram.com` for a short-lived token |
| 3 | That is exchanged at `graph.instagram.com` for a **60-day** token |
| 4 | Your account is subscribed to message webhooks |
| 5 | The token is **renewed automatically**, every 30 days |

**One parameter is the whole feature.** `enable_fb_login` defaults to *true*. Left alone, Instagram offers a "continue with Facebook" choice — and anyone who takes it is back in the Page-linked flow this exists to remove, holding a token that does not work on Instagram's API. Turned off explicitly, with a test.

**Step 5 is the step a careless implementation leaves out.** Meta is blunt about it: a token not refreshed within sixty days expires **and cannot be refreshed**. Without that job, Instagram messages simply stop arriving two months after a business connects — no error, nothing in the product to say why, and the owner long since forgotten they connected anything. It is checked every six hours, renewed once a token is past thirty days, and if renewals keep failing within ten days of expiry you are told while you can still do something about it.

**Only two permissions are requested:** `instagram_business_basic` and `instagram_business_manage_messages`. An employee that answers DMs has no business holding permission to post to your feed, and every extra permission is one more thing App Review asks about.

**We never see an Instagram password.** The sign-in happens on Instagram's own page; we receive an authorisation code. There is a test asserting nothing in that file posts to a login endpoint.

### Your existing connections are untouched

This was the part that needed the most care. An Instagram account connected the old way keeps its Page token and keeps going through `graph.facebook.com` exactly as before. **Which route a connection used is written on the connection**, not guessed from the shape of a token — a guess there would work for a year and then break for one customer.

Mutation testing caught a real case: an account connected through a Page and later **reconnected** with Instagram Login can hold both credentials, and sending the stale Page token to Instagram's API fails as "Invalid OAuth access token", which reads as a disconnected account. There is a test for that now.

### Two settings to add

| Setting | Where it comes from |
|---|---|
| `INSTAGRAM_APP_ID` | App Dashboard → App settings → Basic → **Instagram app ID** |
| `INSTAGRAM_APP_SECRET` | the same page → **Instagram app secret** |

**These are not `META_APP_ID` and `META_APP_SECRET`.** Different values, different page of Meta's dashboard, and mixing them up costs an afternoon — so when either is missing the app says which one, by name, and warns that they differ.

Add the redirect address in the App Dashboard, under the Instagram product's Business Login settings:

```
https://www.hirealien.com/api/oauth/instagram/callback
```

Without `INSTAGRAM_APP_ID` set, Instagram keeps using the old Facebook route exactly as it does today. Switching this on is adding two settings; switching it off is removing them.

---

## 6. The website

Built from your written specification: 70% pure white, 20% vibrant emerald, 10% soft mint, glassmorphism throughout.

| What you asked for | Where it is |
|---|---|
| Frosted-glass navigation, logo left, links centred, rounded emerald **Get Started** right | the floating pill at the top |
| Large bold black headline with emerald-highlighted words | *"Your business answers **every customer.** Even when you can't."* |
| **Explore Solutions** and **Watch Video** | under the description |
| A transparent glass sphere holding a green tree, with a curved glass ribbon around it | the right of the hero |
| Four equally styled translucent glass cards, green icons, circular arrow buttons | below the hero |
| Customer trust section bottom left, scroll indicator bottom right | the foot of the hero, on one line |

### Three decisions worth knowing about

**The sphere is drawn, not photographed.** A photograph would be one fixed resolution, several hundred kilobytes, and impossible to tint to your palette. It is SVG and CSS: a few kilobytes, sharp on any screen, and every green in it comes from your three colours. The glass has a bright rim where its edge turns away, a specular highlight, a bounce light from below and a shadow it casts — leaving any one of those out is what makes a "glass" element read as a grey circle.

**The ribbon is two paths with the sphere painted between them**, so it passes behind the glass and comes back out in front. One path drawn on top is a sticker, not a ribbon.

**The design is a separate stylesheet, loaded after the existing one.** The shared stylesheet is 4,593 lines and is used by your dashboard, the admin panel and a dozen other screens. Rewriting it would restyle all of them at once with no way to check them. A page without the new line is untouched, byte for byte.

### Three things that went wrong while building it, and what they teach

**The page shipped blank once.** The entrance animation hid every element in CSS and waited for a script that had not been written yet — a navigation bar above a blank white screen, which is also what a visitor gets whenever that script is blocked or broken. The hiding now depends on the script having run. There is a test that loads the page **with JavaScript switched off** and fails if anything is invisible.

**Two thirds of the headline were invisible.** The old stylesheet paints `.hero-title` with a gradient using `-webkit-text-fill-color`, and that property **wins over `color`** — so setting a colour looked right in the stylesheet and left pale mint type on a white page.

**"Basic is $89 a month" could not be read at all.** A price you advertise, written as `#3DFFD0` on white: 1.3 to 1. Found by *measuring* every piece of text on every page, not by looking — pale-on-white is exactly what a screenshot does not show you at a glance. There is now a test that measures the contrast of every piece of text on eleven pages and fails under 3:1.

The same measuring approach caught the rest: the mobile menu opened on a class the shared script never sets (a phone visitor could not navigate at all), the "Most popular" tag hung six pixels off the left edge of a 360-pixel screen, and the numbered step markers were painted in **amber** — a colour your specification rules out by name, hiding inside a gradient where a check that reads only background colours never sees it.

---

## 7. What was proved, and how

| Claim | How |
|---|---|
| The junk card is gone and real ones survive | a seeded CRM file with four records, including a withheld-number call and an order with no call id |
| "How many chats came through Meta, and how many closed?" | the real runtime, a real day of records, the real answer: 6 and 2 |
| The call's reply speed | measured end to end, three turn-detection settings, real figures |
| A lookup makes no model call on your computer | the stand-in AI counts every request and the count must stay at zero |
| Every document format | real files written by python-docx, openpyxl, python-pptx, reportlab, LibreOffice and LaTeX |
| A PDF menu answers a caller | a real PDF in a real documents folder, no stand-in model anywhere |
| Instagram's 60-day token is renewed | a binding aged forty days, swept, and the new token read back from storage |
| Existing Instagram connections still work | a Page-connected binding must still reach `graph.facebook.com` with its Page token |
| The website | sixteen tests: layout, palette by hue, contrast on eleven pages, five screen widths, no-JavaScript, reduced-motion |
| Every fix was **deleted in turn** to confirm a test catches it | mutation testing on each of the five tasks |

Mutation testing found weaknesses in my own tests every single time, and each one is worth recording:

- a spreadsheet fixture that used **inline strings**, so the shared string table — which is what Excel and LibreOffice actually use — was never tested at all
- a **two-slide** deck that could not detect slides sorting as text rather than numbers, which puts slide 10 after slide 1
- a **word list that was a redundant copy** of another word list, so emptying either changed nothing
- a window of figures that was **passing on prose** while the figures had been deleted
- a Page-connection fixture **kinder than reality**, missing a field the real code writes
- a design check that counted elements that were **present but hidden**

### And one intermittent test, tracked down rather than re-run

The dashboard's browser test failed about one run in three — but only inside the full suite, never on its own. It waited a flat **1,200 milliseconds** after pressing "Copy code", which is plenty on a quiet machine and sometimes not when a hundred other tests are competing for the same cores. It then read the status line while the request behind it was still in flight.

It now waits for the page to **go quiet** — no requests outstanding and the status unchanged across two reads — with a deadline far longer than the old sleep. On a fast machine it returns sooner than before.

An intermittent failure is worse than a steady one. It teaches everybody to re-run until green, and that is how a real fault eventually gets waved through.

### And then the same test failed again, for a different reason

The timing fix was right, and it was not the whole story. Repeating that one test on its own, it still failed about one run in ten — this time with "connection refused" on the very first page load.

The cause was **a port number written into the file**: 4479. The test opened its own server there every time. If anything else was holding that port — the previous run's server a moment from dying, or a second copy of the suite — one of two things happened, and both lie:

- our server could not start, and the first page load was refused, which reads exactly like the dashboard being broken; or, worse,
- the start-up health check was answered by **the other server**, the test sailed straight past it, and then ran the whole way through against a different database.

The second shape is the dangerous one. It is this project's oldest fault wearing new clothes: a check that passes for a reason that has nothing to do with the thing being checked.

So the port is no longer written down. The test **asks the operating system for a free port** at the moment it needs one and builds every address from that, so there is nothing left to collide over. And the start-up check now confirms the server that answered is *ours*: if our own process has died, an answer on that port came from a stranger, and the test stops there rather than carrying on against somebody else's data.

### And underneath that, a real fault — on five pages

With the port out of the way the test *still* failed about one run in six, and this time it was not the harness.

When somebody who is not signed in opens a page behind the sign-in, the guard sends them to the login screen by setting the browser's address. That only **starts** the move. The page's own script carries straight on while the browser is still on its way, and fires requests that need a sign-in it does not have. The server refuses every one — correctly; **nothing leaked, and nothing was ever shown to anybody who should not see it.** But it is a poor first second for a visitor, and on the Channels page a half-drawn page could try to write into an element that had already gone, which is a visible script error.

Once I knew what to look for, I checked every page behind the sign-in. Four had it:

| Page | What it fired on the way out |
|---|---|
| Channels | the employee's connections, its phone status, its log — and, with no employee named, the list of employees |
| Billing | the customer's plan, and then again every ten seconds |
| Settings | the account, and the plan |
| Set-up | the employee being set up |

Dashboard, Analytics and Manage already stopped properly. The wizard asks the server for nothing as it loads, so there was nothing to stop.

All four now stop. Each asks the one question **once** and both of its starting points read that one answer — rather than each carrying its own copy, which is the mistake that has cost this project more releases than any other.

The visitor this actually affects is not a stranger. It is one of your customers coming back to a tab whose session has quietly run out.

It is a small fault and it was never dangerous. It is worth writing down because of how it was found: a test dismissed as "flaky" had been reporting it every time the refusals happened to come back before the browser finished leaving. **The test was right and the re-running was wrong.**

Proof rather than assertion: each of the five fixes was deleted in turn and a test failed every time — **five for five**. The test now opens **nine** signed-out pages, because the first version of it covered one page and sailed straight through a deliberate undo. The test was corrected before it was trusted.

And that one file was then run **fifteen times in a row, on its own** — every run green.

One note for whoever runs these tests next: **run the suite once at a time.** Most of the other tests still open their servers on fixed port numbers, so two copies of the suite running together fight over them and produce a page of failures that look alarming and mean nothing. That is the harness colliding with itself, not the product. One run at a time, and the suite is green from end to end.

---

## 8. What is in the four files

| File | What it is |
|---|---|
| `hirealien-deploy.zip` | the server, the website and the chat widget — what goes on Render |
| `hirealien-full.zip` | everything, including the desktop app's source and all the tests |
| `HireAlien-Windows.zip` | the Windows app. **Rebuilt this round**, because the document reading, the CRM cleanup and the figures all live in the app rather than on the server |
| `COMPLETE-MANUAL.md` | this file |

The Windows package keeps the same Electron shell it has always had; only the app's own code inside it was repacked, against **the identical set of dependencies** that shipped before — no new library was added to the machine your documents sit on.

### Two settings to add on Render, if you want them

```
INSTAGRAM_APP_ID          to switch Instagram to its own sign-in
INSTAGRAM_APP_SECRET      (both, or neither — the Facebook route stays otherwise)
VOICE_VAD_EAGERNESS       auto — only if you want to tune the call's pause by hand
```

Nothing else changes. Every existing setting, every connected channel and every record stays exactly as it is.


---

# PART 10o — THE HALF OF THE PRODUCT THAT NEVER GOT THE NEW DESIGN, AND THE EMPLOYEE THAT WAS RUNNING ALL ALONG

Two things this round. One of them had been quietly frightening customers.

---

## 1. "After signup everything is dark green — the old theme"

That was exactly right, and the measurement is blunt about it. Every page behind the sign-in was `rgb(2, 16, 12)`: the old near-black green, untouched.

The new design — white, emerald, soft mint — was built, measured and shipped for **the fourteen pages a visitor sees before signing up**. The pages a paying customer actually lives in were never converted, and neither was the app:

| Left on the old design | What it is |
|---|---|
| Dashboard | the first thing you see after signing in |
| Billing | your plan and your payments |
| Settings | your account |
| Set-up | getting an employee going |
| Channels | connecting WhatsApp, Instagram, the phone |
| Analytics | your figures |
| Manage | editing an employee |
| Wizard | creating one |
| **The desktop app** | all nine of its screens |

So the site changed character the moment somebody became a customer. That is worse than either design on its own, because it reads as two products wearing one name — and the half they paid for was the old one.

### Why nobody noticed from the outside

Because the old design is *good*. Nothing looked broken. It looked like a different, perfectly finished product. A screenshot of the dashboard would have been reassuring. It took asking the browser what colour it had actually painted, page by page, to see it at all.

### What turning the lights on exposed

Making a dark page light is the single most reliable way to make text vanish, and it did:

**The wizard's six role cards came out black writing on a black box — 1.00:1. Identical colours. Invisible.**

The cause is this project's oldest fault wearing a new hat. A colour named `--ink` means "the dark page colour" in the old design, where style.css uses it as the **background** of seven things — the role cards, text inputs, code blocks, the terminal panels. The new stylesheet re-pointed it to near-black on the entirely reasonable reading that ink is the colour of *type*. One name, two ideas, and six cards a new customer has to click became invisible on the very first screen after signing up.

It now keeps the meaning it has where it is *used* — a surface — and the colours for type have their own names.

**And "Delete my account" measured 1.90:1.** A warning nobody can read, on the one button in this product that cannot be undone. The reds throughout were pale ones chosen to glow on near-black; they are now deep enough to read on white. One red survives the palette, because something has to say "this will delete your account" and saying it in green would be worse design, not better.

---

## 2. The app and the website cannot drift apart again

The app and the site ship as two separate packages, so they cannot share one file. **This is exactly how the mismatch happened**: the app's stylesheet still says, in a comment, "the app wears the same world as the website — same tokens, same measured contrast". The token *names* were the same. The values were two years of the old design.

So the app now carries a **byte-for-byte copy of the website's own stylesheet**, and a test compares the two every single run. If the site's design changes and the copy is not refreshed, that test fails and names the one command that fixes it. The app can no longer wander off quietly; it can only fail loudly.

What the app needed beyond that is one small file of its own — its sidebar, its panels, its status pills, the things the website does not have. Two of those were found only by measuring:

- the **sidebar** was `rgb(20, 16, 10)`: a near-black with a warm cast that is not in either palette. It comes from a blurred gradient laid over a colour token, so re-pointing the token left the layer sitting on top of it.
- the big figure on the Overview screen, **"Tokens used (in / out)"**, was bright mint on white at **1.7:1** — the number you check most often was the one you could not read.

All nine of the app's screens are measured, not just the one that opens. A check of the visible screen would have passed while the other eight stayed dark, which is precisely the shape of test this project has been bitten by before.

---

## 3. "I started the employee but the website says it is not connected"

This is the one that matters, because of what it costs you when it happens.

You pressed Start. The app said the employee was running. The website said, in red:

> **Your AI employee is not connected — nobody is being answered.**

One of the two was lying and there was no way to tell which — and the honest worry is the worse one, that customers are being ignored right now. So the reasonable thing to do is exactly what you did: press Start again, remove the employee, add it back, re-download the settings file. All of it useless. The employee was running the whole time.

### The two stores, again

Whether an employee is up was written down **twice**:

| Where | What it is | Who read it |
|---|---|---|
| The database | a heartbeat your app posts **every twenty seconds**, with whether the employee is running | the admin panel |
| One server process's memory | the long-held request the app parks to collect work | **your own page** |

Both are real signals. But the held request lives only in the memory of the single server process holding it, and it disappears for reasons that have nothing to do with your app:

- this server restarting, or any deploy
- a hosting proxy that will not hold a request open for twenty-five seconds
- a second web instance answering your browser while the first holds the poll

Any of those put the two stores into disagreement, and you were shown the frightening half.

### One decision, asked by every screen

There is now a single function that answers "is this employee up?", and it reads **both** signals. Your page asks it. The admin panel asks it. They cannot disagree about one employee any more, which also matters for support: nobody has to work out which of two screens to believe while you are on the phone.

Before relying on the heartbeat I checked the claim was **honest rather than merely convenient**: work for an app that is up but not currently holding a request is *queued* and handed over on its next collection. So "messages arriving on your channels will be answered" is true, not a comforting guess.

### And it still says the worrying thing when it is true

A banner that can never say "nobody is being answered" is furniture. So:

- press **Stop** and it reports stopped, with what to do about it
- **shut the computer, close the app, lose the broadband** — none of which send anything to say so — and it reports the employee gone **within a minute**

That last one needed saying out loud in the code: a heartbeat is evidence that **expires**. A stale one must never keep the banner green, because catching a shop that has silently gone quiet is the entire reason the banner exists.

---

## 4. How each fix was proved

Every fix in this round was deleted on purpose, one at a time, to confirm a test failed. **Twelve for twelve** — but only after two of my own tests had to be fixed first, and both are worth recording, because in both cases the test passed while the product was broken:

**The app's delete-account red.** Undoing half the fix changed nothing on screen, because I had written the same colour out **twice** — once as `color`, once as `-webkit-text-fill-color`, and the fill wins. The fix itself had the two-stores fault in miniature. It is now written once and read twice.

**The admin-panel comparison.** The test worked the admin figure out *for itself* and compared the page against that — so it was comparing the page against a **third** copy of the rule, living in the test. Putting the panel's own duplicate back survived it completely untouched. The panel is now asked through its real route, with its real key, the way a person opens it.

That is the lesson this project keeps teaching: a test that re-derives what it is checking is not checking anything.

---

## 5. What a customer sees now

Signing up no longer changes the furniture. The dashboard, the billing page, the settings, the set-up screens, the channels, the figures and the app are the same white, emerald and mint as the page that sold it to them — every surface measured for lightness, every word measured for contrast, and nothing left that is readable only because somebody knew where to look.

And when an employee is running, the website says so.


---

# PART 10p — THE GREY THAT HAD A GREEN HUE, AND WHAT "GLOWY" ACTUALLY MEANS

> "After signup and in the app remove the grey colour everywhere — the colour theme after signup and in the app needs to be glowy white and green. Grey colour is not good."

Right on both counts, and the grey was mine.

---

## 1. Why it was grey when the stylesheet said green

The colour was `#3c4d45`. Its hue is **152 degrees** — green, on paper, and that is how it got written down and how it survived review. But hue is only one of three things a colour has, and the one that decides whether a person calls it grey is **chroma**: the distance it sits from grey, out of 255.

`#3c4d45` has a chroma of **17**.

At 17 there is nothing to see. The eye calls it grey, and it was the colour of nearly every word behind the sign-in and in the app — **276 places across the eight pages and all nine of the app's screens**. A second one, `#74857c`, was the same mistake at the next size down.

So the test that guards this measures **chroma, not hue**. That distinction is the whole lesson:

> A hue check passes a colour that is 1.7% green. A person does not.

| Tier | Was | Chroma | Now | Chroma | On white |
|---|---|---|---|---|---|
| Body copy | `#3c4d45` | 17 | `#176b49` | **84** | 6.5:1 |
| Secondary | `#74857c` | 17 | `#3a8466` | **74** | 4.5:1 |
| Faintest | `#6b7d74` | 18 | `#35795c` | **68** | 5.2:1 |

Every contrast figure there is measured, not estimated. Turning a colour greener is the easiest way to make it unreadable, and the readability of the three tiers actually *improved* — the old faint tier was the worst of them at 3.9:1.

What is deliberately **not** treated as grey: white and the near-whites, which are the paper, and the near-black ink, because black headlines were asked for by name and black is not grey. Everything between those is a colour somebody chose, and it now has to be a colour.

---

## 2. Two things the scan found that nobody had reported

A measurement sweeps everything, so it finds what you were not looking for.

**The wizard's seven role dots.** On the very first screen a new customer sees, the dots beside Customer Support, Order Taker, Receptionist, Appointment Setter, Complaint Taker, HR Agent and Custom were written straight into the page as inline styles:

```
#00E5FF  #2E7BFF  #4DA8FF  #5CC8FF  #FF6B8A  #6FB8FF  #E8E8E8
```

Six blues, a pink and a grey, in a product whose palette is white and green. They are now seven steps of one green ramp — from bright mint to deep emerald — so they are still seven dots a person can tell apart, which is their entire job.

They had been missed by the check that exists to catch exactly this, because that check stepped over anything smaller than 24 by 12 pixels and the dots are 9 by 9. Which is backwards: **a dot is nothing but colour.** The check now looks at anything 6 pixels or larger.

**The figures chart.** The "calls" bar was `#A3FF7D` — hue 102, a yellow-green that sits visibly outside the family. Both series are greens now, told apart by **lightness** rather than hue, which has the side benefit of surviving a black-and-white print and being readable by somebody who does not separate hues easily.

The legend key beside each bar is a separate rule from the bar itself, and the lime one **survived the first pass of this fix** because it was a second copy of the same decision. Each series is now named once and read by both.

---

## 3. "Glowy" is an instruction, not a decoration

It is the difference between a white page and a white page that looks lit, and the pages behind the sign-in had been turned white and left flat — several panels had no shadow at all.

Every card and panel, on both the website and in the app, now carries:

- a soft **green** bloom underneath, never a grey one
- a white inner edge along the top, which is what makes glass look like glass
- a lift on hover, so the glow reads as light rather than as a printed shadow
- two faint green lights behind the page for the white to glow from

There is no grey in any of those shadows, and the test measures the shadow's **colour** rather than merely checking one exists. A grey shadow beneath green glass is the single thing that makes a design look like a template.

---

## 4. The threshold that let through the thing it was hunting

Worth recording, because it is the same shape of fault as everything else in this manual.

The no-grey check first said "chroma of 18 or more counts as a colour". Then one of the three fixes was deleted on purpose, as every fix here is, and **the test passed** — because the old `#6b7d74` measures *exactly* 18. The borderline waved past the very colour it existed to catch, in all 86 places it is used, and reported success.

A borderline that lets through what it is hunting for is worse than no borderline at all, because it tells you the job is done.

The bar is now **30**, which is where a mid-tone starts to read as a colour rather than a tinted grey, with the reasoning written beside it. Every colour this theme uses is far above it, so nothing is balanced on the edge. All seven fixes then failed on cue when deleted — **seven for seven**.

---

## 5. One thing left alone, on purpose

The alien-head logo is blue. It is the **same** blue on the public pages as behind the sign-in, so it is consistent rather than a mismatch, and a brand mark is not something to change without being asked. It can be green in a minute if you want it to be.


---

# PART 10q — THE ROBOT, AND WHETHER THIS IS READY FOR A REAL CLIENT

Two things: a new face on the homepage, and an honest answer to "is it ready".

---

## 1. The robot

The glass sphere and its tree are gone. In their place is a robot, drawn rather than fetched: it is SVG in the page itself, so it is sharp on any screen, costs no extra request, and needs no image file to go missing.

He wears a **headset**, because the one thing a visitor needs to understand in the first second is that this employee answers the telephone. Two small message bubbles say he answers chat as well. His eyes blink about once every seven seconds and the light in his chest breathes slowly — enough to read as switched on, not enough to be a distraction on a page somebody is trying to read.

The test that guarded the old hero has been rewritten rather than deleted. It no longer asks "is there a tree inside the sphere"; it asks the things that make a drawing look *built* rather than sketched — that the shell is lit from one side like everything else on the page, that the eyes have catchlights, that he casts a shadow so he is standing somewhere, and that something on him moves. It also checks the **old sphere is really gone** rather than hidden behind the new one, because a leftover is weight in every page load.

---

## 2. "Is it ready for a first real client?"

The suite was at 1049 tests and all of them passing, and that is not the same question. So the checklist was mapped against the tests, looking for what **nothing** proved. Two gaps, both real.

### Gap one: ninety-five files, ninety-five fixtures

Every test file signs up its own business, creates its own employee and tests its own corner. That is the right way to test a part, and it has a blind spot shaped exactly like this product's worst bugs. This manual already records one, in PART 10 — *"Both halves worked perfectly in isolation and nothing exercised the half a customer actually uses."*

A part that passes on its own fixture can still be handed something the previous step never produced.

So there is now **one business, walked through the whole thing in order**, where every step runs against what the step before it actually produced — the real employee id, the real runtime key, the real session:

| | The step | What it proves |
|---|---|---|
| 1 | They sign up | the account works, and they are signed in rather than sent to log in again |
| 2 | They create their AI employee | it comes back with the runtime key the app cannot work without |
| 3 | They press Start | the website says *connected* — not the red banner |
| 4 | They connect their website | and the screen they are looking at agrees |
| 5 | A customer asks a real question | answered with the price out of their own menu |
| 6 | The CRM | exactly one card, for that one conversation, and nothing else |
| 7 | The figures | the same number in the app, on the dashboard **and** in the admin panel |
| 8 | More customers arrive | all three move together, live |
| 9 | They ask the employee itself | and it was handed the same number |

It passed **eight of those nine on the first run**, which is the honest measure of where this product actually was.

### Gap two: nothing compared your three screens

The conversation count is kept in two places **on purpose**:

- the **app** counts its own work on your computer, because that is where the conversations happen and they never leave it
- the **platform** counts what the app reports, because your dashboard and the admin panel cannot see your computer

That is the correct design. It also means the two copies **must** be compared, or they drift and nobody finds out — and nothing compared them. Now the same work is checked in all three places at once, and checked again after more work, so a count that drifts *as it goes* is caught too, rather than one that was simply wrong from the start.

### The one that failed

Step 9 — you asking your employee directly — came back with "I could not find that in the documents."

That turned out to be the **test's** fault, not the product's: a stand-in model cannot be asked to "understand" a figure, and pretending it does would have tested nothing. So the test now checks the thing the product is genuinely responsible for: whether the employee was **handed** its own figures. If the number is not in the prompt, no model on earth could answer correctly. It is there, and it matches the other three.

### Proved by breaking it

Four deliberate breaks, to be sure the journey would catch a real one:

| Break | Caught |
|---|---|
| the app stops reporting its work | yes |
| the platform stops counting what the app reports | yes |
| the admin panel invents its own number | yes |
| the website never says *connected* | yes |

---

## 3. What this still cannot prove, and what you should check yourself

This is the part worth reading twice, because every number above is green and some of them would be green anyway.

Everything in this container runs against **the real code** — the real platform, the real desktop runtime, the real document reader, the real routes. What it cannot have is the outside world: a real telephone network, Meta's real servers, a real payment, a real model. Those are stood in for. A stand-in can be made to agree with anything, which is why this manual keeps returning to the same lesson, and it is why the list below exists instead of a claim.

**Five things only your live deployment can settle.** Each takes a few minutes, and together they are the real go-live test.

**1. A real phone call.** Ring the number and listen. You are checking three things a test cannot hear: that it picks up, that the voice is the one you chose, and that the gap after you stop speaking does not feel like a wait. Ask it something that is only in your documents — a price, your Sunday hours. Then hang up and check the call appears in the app's CRM with the right details.

**2. A real WhatsApp message**, from an actual phone that is not yours, to your business number. Then the same on Instagram and Messenger if you sell those. You are checking the reply arrives, that it used your menu, and that it came back on the same channel.

**3. A real payment.** Take one plan through checkout with a real card and confirm the seat appears on the account afterwards. Then cancel it and confirm the seat goes.

**4. Your own documents.** Not a test menu — the actual files you will give a client. Drop all of them into the app and watch the log. Anything it cannot read, it will **say so**, by name. A scanned PDF with no text layer is the one that catches people out: it is a photograph of a document, and nothing can read it without OCR.

**5. The settings that have to exist on Render.** `MANAGED_AI_ENABLED` and `MANAGED_AI_KEY` if you are providing the AI; `ADMIN_KEY` for the admin panel; and the Instagram pair from PART 10n if you want the new sign-in. Without the first two, everything will say it is on and nothing will answer — that exact failure is written up in PART 10e, and it is the most expensive one to debug live.

If those five are good, you are ready. If any of them is not, it will be in the first ten minutes rather than in front of your client.


---

# PART 10r — THE ORDER THAT NEVER ARRIVED, AND THE LAST OF THE GREY

The important one first, because it was a real fault and the second time of asking.

---

## 1. "On a call the order is taken, but it was not logged onto the app"

An order taken on the telephone is handled by **this server**, because the call arrives here. The order then has to reach **your computer**, because that is where your records live and where you will look for it.

If your computer is not collecting at that instant, the order goes into a queue and is handed over the next time the app comes back for work. That design is right. Two things were wrong with it, and together they are exactly what you saw.

### The flush that ran a line too early

The route that hands over work did two things in this order:

```
agentLink.flushPending(db, agentId)        // hand over the queue
const work = await agentLink.waitForWork(agentId)   // register the app as present
```

`flushPending` stops at the first item if the agent is not registered as present — and that flag is set on the line **below** it.

So on the first request after any gap — your app starting, your laptop lid opening, this server redeploying, a network cutting the held connection — the flush ran while the app still counted as absent, decided it was absent, and handed over nothing.

The gap is the only time there is anything in the queue. **The one moment the flush existed for was the one moment it did nothing.**

Registering now happens first, and it is its own small function so that nothing can quietly put it back in the wrong order.

### The app that could never collect at all

Your app listens by parking a request here for twenty-five seconds and waiting. That is the efficient way to listen, and it needs a network that will hold a request open for twenty-five seconds.

Plenty of office networks will not. Some home routers will not. On such a network your app heartbeats perfectly every twenty seconds — so you see it running, and we see it running — and its collection **never once completes**. Orders pile up in a queue nobody can see.

Two changes, so that cannot happen again:

- the **heartbeat** now answers with how much work is waiting. It is the one request that always gets through on such a network.
- an app that is told there is work collects it with **short requests** instead — ask, get whatever is ready, done. Chattier than holding the line open, and it works everywhere.

### And the website stops saying one sentence for two problems

"Your AI employee is not connected" covered two completely different situations, and they need **opposite** actions:

| What is actually wrong | What helps |
|---|---|
| the app is not running | press Start |
| the app is running and reaching us, but its collection never completes | nothing about Start — something on the network is cutting the connection it holds open |

An owner given the first message for the second problem restarts a working employee over and over. The page now says which it is, and when it is the second one it also says, in plain words, that **anything taken on a call is being kept safely and will be handed over the moment it can collect** — because the thing you actually want to know at that moment is whether you have lost an order.

Each of these four was proved by deleting it and watching a test fail.

---

## 2. The last of the grey

Four surfaces, all written the same way, all missed for the same reason:

| Where | What it was |
|---|---|
| the sidebar, on every page after signing in | `rgba(11, 9, 6, 0.4)` |
| the connection history card on Channels | `rgba(20, 16, 9, 0.5)` |
| the two comparison boxes on the home page | a near-black gradient at 60–80% |
| the app's order sheet status, and its AI balance tiles | `rgba(0, 0, 0, 0.35)` |

Every one is a near-black at partial opacity. On the old black design that was a barely-there tint. On a white page it is a flat mid grey.

### Why the sweep that exists to catch grey did not catch them

Because it judged each colour **by its own numbers**. An `rgba(11, 9, 6, 0.4)` looks like ink that way, and ink is deliberately left alone — black headlines were asked for by name, and black is not grey.

But that is not what the screen does. The screen lays the colour **over what is behind it**, and over white that same value is a mid grey. The sweep now does the same before judging, and found all four at once — plus a fifth nobody had reported, the AI balance tiles in the app, which is the same grey written twice in the same stylesheet. Fixing only the reported one would have left the other to be reported next.

### The greens, and why not the usual one

White text on the brand emerald is **2.2:1** — unreadable. On the deeper `#00975a` it is 3.8:1, which passes for a heading and fails for the small print these surfaces are full of. So they use deeper members of the same family:

| Fill | White text on it |
|---|---|
| `#00754d` | 5.9:1 |
| `#00603f` | 7.7:1 |
| `#005537` | 8.9:1 |

Measured, not guessed.

### And one I broke while fixing it

Painting the sidebar's text white turned the "Change plan" button inside it **white on white**.

`-webkit-text-fill-color` inherits, and it beats `color` wherever both are set — so setting it on the container painted every descendant, including a button whose own background is pale. The contrast sweep measured it at **1.00:1** and named it, which is precisely why that sweep reads the fill colour rather than `color`.

The fix is to name the text elements one by one rather than painting the container, and to give buttons that now sit on green the same treatment as the ones on the history card.

---

## 3. "Watch Video", when there is no video

The second button on the home page said **Watch Video**, behind a play triangle, and scrolled to a section of prose.

Pressing play and getting an essay is a small dishonesty that costs more trust than the button is worth. It now says **See it answer** and goes to the live demo further down the page — the one thing on that page that actually does something — and the play triangle has gone with it.


---

# PART 10s — "CONNECTED" ON ONE SCREEN AND "WE ARE NOT AVAILABLE" ON THE OTHER

> "For the website connection it shows connected on connection history in channels section, but when I message that chatbot on the other website it says we are not available right now, try again shortly."

Both of those sentences are this server talking. They contradicted each other, and the contradiction was introduced by the previous release — by me. That is worth saying plainly, because it is the second time this particular pairing has had to be fixed and the reason is instructive.

---

## 1. Two questions that sound like one

"Is the AI employee available?" can be asked two ways, and they are not the same question:

| The question | What it actually tests |
|---|---|
| **Is it up?** | a request is parked here waiting for work, **or** a heartbeat arrived in the last minute saying the app is running |
| **Is a request parked here right now?** | only the first of those |

PART 10o widened the **banner** to the first question, because an app whose network will not hold a connection open for twenty-five seconds is still perfectly alive and the old banner called it dead.

Delivery was left asking the second.

So on exactly the network that change was made for, the owner now saw a green **connected** — and every visitor who typed on their website was told nobody was available. The widget shows that sentence for an HTTP 503, and a 503 is what the website route returned once it fell past its narrow gate to an older path that expects the owner's computer to be reachable from the internet. A home or office computer is not.

**That pairing is worse than the fault it replaced.** Before, the two screens at least agreed with each other and the owner knew something was wrong.

## 2. The windows are not rare

It would be comforting if "no request parked at this instant" were a once-a-week event. It is not:

- the moment after a twenty-five second hold expires and before the app's next request arrives
- the half-minute after this server redeploys, while every app reconnects
- **permanently**, on a network that cuts a held connection — which is what the owner's is doing

On the third one, every single website visitor is turned away while the owner watches a healthy-looking dashboard.

## 3. Both halves

**The server** now asks the first question everywhere, not just on the banner. A customer's question is work like any other: if the employee is up, it goes in the queue and is collected on the app's next request. It waits with a budget of twenty seconds rather than the link's usual forty-five, because somebody is watching a typing indicator and twenty seconds of that is already a long time to look at. An employee that is genuinely not running still gets refused immediately, which matters — a visitor left waiting for a reply that is never coming is worse served than one told plainly.

**The app** stops hammering at a connection its network will not allow. Every held request that is cut used to double its backoff, so within a couple of minutes it was asking for work once a **minute** — and a visitor does not wait a minute. After three cut-offs in a row it switches to short requests every couple of seconds instead, says so in the log in plain words, and tries the efficient way again every few minutes in case the network has changed.

## 4. Two notes on the testing, both unflattering

**My first reproduction passed before the fix.** Its stand-in app polled every tenth of a second, so a request was always parked and the narrow gate was never reached. A test that cannot fail proves nothing, and this one would have let the whole release through. The real case — the visitor types *before* the app has ever polled — is now test four in that file, and it fails without the fix. Four deliberate breaks after that, all four caught.

**And I ran the test harness out of memory.** The fake "sleep" I handed the collector returned instantly, so its loop spun as fast as the machine allowed. The collector was working correctly; the harness was the thing that failed. It now yields a millisecond, and it stops itself after two hundred attempts rather than trusting that it will be stopped.

## 5. What you should see now

On a network that blocks held connections, your app's log will say, once:

> This network will not hold a listening connection open, so your AI employee will check for new messages every couple of seconds instead. Nothing is lost either way.

That is not an error. It is the app telling you it has taken the slower road, and customers are answered either way.


---

# PART 10t — THE EMPTY CATCH BLOCK THAT COST THREE RELEASES

This one is worth reading even if you skip everything else, because the lesson is larger than the bug.

---

## 1. What I was doing wrong

Three times you reported the same thing: the app says the employee is started, the website says it is not connected. Three times I went into the delivery machinery — how work is queued, how it is collected, which signal the banner reads — and improved it. Each of those changes was a real improvement. **Not one of them was your problem.**

Your problem was that the app could not tell anybody anything. Around the heartbeat that runs every twenty seconds sat this:

```js
} catch {
  // Offline or the backend is down — try again next time round.
}
```

A wrong address in the settings file. No network. A server still waking up. A refused key. A certificate problem. **Every one of them landed in that empty block.** The app carried on looking perfectly healthy, and the only symptom anywhere in the entire product was a sentence on a website that the owner can do nothing about.

An error that is caught and discarded is worse than one that was never caught at all. An uncaught error at least stops and says where. A discarded one lets the program carry on, confidently, while the person in front of it guesses. Three rounds of guessing is what this one cost, and no further cleverness in the delivery machinery would ever have ended it — I could have rewritten that layer five more times.

## 2. What the app does now

Every conversation with the platform is recorded and reported — a line at the top of the employee's page, and in its own log:

| What happened | What you are told |
|---|---|
| It worked | **Connected to Hire Alien** (with the address) — said once, not three times a minute |
| The settings file has no address | It can never connect; download the settings file again and re-add the employee |
| This computer cannot reach that address | The address it tried and the **exact reason**, repeated verbatim — "ENOTFOUND" tells you the address is wrong, and no friendly rewording carries that |
| The key was refused | The employee was probably removed from the account, or the file belongs to a different one |
| The server answered with an error | Which error, and that customers are being turned away until it clears |

Every one of those also says what it means for your customers, because "could not reach" on its own does not tell you that people are being turned away right now.

It will not repeat the same news every twenty seconds — a log that talks three times a minute is a log nobody reads, which is the same failure as saying nothing, arrived at from the other end. It says it when it changes, and again every five minutes while it lasts. Recovery is announced once.

## 3. Why this is the fix and not another patch

Because it ends the guessing on both sides.

If your app now shows a green **Connected to Hire Alien** and the website still disagrees, that is a platform fault and there will be evidence to find it with. If it shows a red line, the line names the cause. Either way the next message about this will contain the answer rather than a symptom.

The logic lives in `runtime-core/link-health.js` rather than in `main.js`, for the same reason the message collector was moved there: **main.js cannot be loaded without Electron, so anything written in it has no tests.** The one piece of code deciding whether a business's customers are ever answered should not be the piece with no tests. That lesson was already written down in this project, in the file next to it, and this bug was in the part that had not learned it.

## 4. What I checked rather than assumed

Render's HTTP timeout is **100 minutes**, not thirty seconds — so the twenty-five second held connection is not being cut at their end. That rules out the platform and points squarely at the app not reaching it, which is exactly what the silent catch was hiding.

## 5. And one more thing the measuring found

While fixing the cards you listed, the contrast sweep turned up something nobody had reported: **the main green button across the entire product had white text on bright mint at 1.7:1.** Unreadable.

It had survived every sweep because they all skip an element with a background *image* — a gradient has no single colour to measure a word against, so every gradient-filled button in the product was quietly exempt from being checked at all. They are not exempt from being read. The gradient is now deep enough to carry white type along its whole length: 5.0:1 at the lightest point, 6.3:1 at the darkest.

The cards you did list — the role cards in the wizard, the "ready" bar, the confirmation, the screen that waits while it is built, the two download cards, and the save bar in the app — are green with white type or creamy white with ink, as asked. And the sweep now **opens the panels that are hidden until a button is pressed**, which is why they had stayed black so long after everything around them turned white: nobody had ever opened them.


---

# PART 10u — THE ADDRESS THAT DID NOT EXIST

This is the answer. Four rounds of looking, and the cause was one character.

---

## 1. What was actually wrong

Your dashboard is at **www.hirealien.com**. The deployment's `PUBLIC_BACKEND_URL` said **hirealien.com** — no `www` — and that hostname answers nothing.

Every settings file ever downloaded carried that address. Every app installed from one called it. The call failed, and until the release before this one it failed in **silence**, inside the empty catch block described in PART 10t. The only symptom anywhere in the product was a sentence on the website saying the employee was not connected.

You proved it yourself without knowing. In the app, under Connect your AI, **"let Hire Alien AI handle it" opens that same hostname in a browser — and the browser says the site cannot be reached.** No app involved, no machinery, no theory. The hostname does not work.

Three rounds were spent improving how work is queued and collected, on a connection that was never being made.

## 2. The fix in the product

A settings file no longer copies that setting in blindly.

When the configured address disagrees with the address the owner is actually on — which is proof of an address that works, since their browser is on it — the configured one is **tried, once**. If it answers, it is used: the setting exists so a deployment behind a proxy, or reachable on several hostnames, can name its canonical address, and overruling a correct one would break those deployments to fix a broken one. If nothing answers, the file gets the address that is known to work, and the deployment's log says plainly what happened and what to fix.

The result is checked rather than assumed, and remembered for a few minutes so downloading several files does not set off several checks.

**A setting that nobody verifies is a setting that is eventually wrong** — and this one was wrong in the worst available way: silently, in a file, on somebody else's computer.

## 3. What you still have to do once

The product now works around a wrong setting. It cannot reach back into files you already downloaded.

1. On Render, set `PUBLIC_BACKEND_URL` to **`https://www.hirealien.com`** — with the `www`.
2. Download the settings file for your AI employee again, and add it again in the app. Any file made before this release still has the dead address baked into it.

After that the app's banner should turn green and read **Connected to Hire Alien**, with the address. If it does not, it will say exactly why.

## 4. And a second, separate reason a visitor saw "not available"

Worth keeping apart from the above, because the symptom is identical and the cause is not.

Your connection history shows the chat bubble loading on `sparkling-creponne-64c8f7.netlify.app` while the allowed list held only the Bolt address and `webcontainer-api.io`. The widget refused to answer, correctly, and said so in the log. Netlify hands out a new address per deploy, which is why **Allow all Netlify previews** exists — pressing that covers every future one.

So two independent faults produced the same sentence on the screen. One was ours and is fixed; the other is a list that needed one entry.

## 5. What the measuring found while this was going on

Closing one blind spot in the contrast checks turned up **nine** real faults, all at once.

Every sweep in this project skipped any element whose background is an *image* — and a gradient is an image. So every gradient-filled surface in the entire product had been exempt from being checked at all. What was hiding there:

| Where | Measured |
|---|---|
| The app's **connection banner** | **1.00:1** — the words were exactly the colour of the box |
| **"Most popular"** on the pricing cards | 1.7:1 |
| The **price** inside that tag | 1.6:1 |
| The app's filled **buttons** | 2.6:1 |
| The **CRM filter chips** | 1.7:1 |
| The **flow diagram** on the privacy section | 1.1:1, on a near-black panel |
| The **support and pricing page cards** | 1.8:1, on a near-black fill |
| **"Launch at startup"** in the app | 1.00:1 — white on white |
| The app's **sidebar footer** | 1.00:1 — white on white |

The banner is the one that stings. It is the single message the app exists to deliver, it finally said something useful, and the owner could not read a word of it.

Three smaller things were fixed in the checks themselves along the way: a background is now laid over the white it sits on before being judged, a gradient clipped to the letterforms is no longer mistaken for a panel behind them, and a regular expression written inside a template literal needed its backslash doubled — without it the helper silently returned every colour unchanged while looking perfectly correct in the file.


---

# PART 10v — A PLAN BELONGS TO AN AI EMPLOYEE

*Five corrections: the website chat that recorded the question and never answered it, the loading card, per-employee billing, the chat that was still dark, and a daily report that said nothing had happened on a day the phone rang.*

## 1. "The message is recorded by the CRM and no reply goes back"

This is the one worth reading, because the cause is a single wrong number and the symptom described it exactly.

When a visitor types on your website and your app is not holding a request open at that instant, the platform writes the question down and waits for the app to come and collect it. Creating that waiting slot filled in a field called "last seen" with `0` — the first of January 1970.

The sweeper that clears out dead links removes anything unseen for ninety seconds and runs every twenty-five. So a slot created with a timestamp from 1970 was already thirty-five years stale the instant it existed. On the sweeper's next tick it threw the waiting question away and deleted the slot.

And because the app usually collected the question *before* that tick, the result was precisely what you reported: **the customer's message arrived in your CRM, and the answer came back to a slot that no longer existed.** The reply was produced. It had nowhere to go.

Two things were changed:

- the waiting slot is stamped with the time it is actually created;
- the pull route registers the app as present **before** it hands over anything waiting, so a question that arrives in the gap is not orphaned.

The test that proves it is written the awkward way round on purpose: the visitor types **before the app has ever polled**. An earlier version of this test polled every 120 milliseconds, which meant a request was always parked and the test passed without the fix. A test that cannot fail proves nothing, and that is the second time that mistake has been caught in this project.

## 2. The loading card

The card that appears after "Create my AI employee" is now the same cream and the same green as everything around it, measured rather than eyeballed.

# DISCONNECTING A CHANNEL, AND THE FIWANO SLOT

## What you reported

> "Channels, once connected, can't be disconnected — if for instance a user connects the wrong account, the user is unable to disconnect and connect the correct one. Also update the Fiwano slots accordingly, automatically."

Three separate faults produced that one experience, and any one of them was enough to trap somebody.

**The button was only on the cards that said "Connected."** Connecting the wrong Facebook Page is exactly the case that does not get there — it finishes as *Action needed* or *Error*, and those cards offered only **Reconnect** and **Try again**, which run the same flow against the same wrong account. There was no way out that was not the way back in. Disconnect is now offered wherever there is a connection to remove, whatever state it is in.

**Disconnecting left half the connection behind.** A channel can have both a connection record and a channel binding; only the record was being removed. The binding went on receiving and answering after the screen said the channel was off. Both go now, binding first, so nothing can arrive in the gap.

**Fiwano was never told.** No channel adapter had a disconnect step that reached Fiwano, so a channel removed here stayed connected there and went on holding its slot for ever. On a small Fiwano plan, two wrong connections leave you unable to connect the right one, with nothing on screen explaining why.

## What happens now when you disconnect

1. The channel is deleted at Fiwano, which frees the slot immediately.
2. The binding and the connection record are both removed here.
3. The event is written to the channel log, saying whether the slot came back.

The slot count you see is read live from Fiwano every time it is shown, so it is correct the moment you look — there is no cache to wait for.

**If Fiwano cannot be reached**, the disconnection goes ahead anyway and the log says so. Being unable to disconnect is the fault being fixed; making it depend on a third party being up would hand you the same trap on a worse day. If that happens, the slot may need freeing by hand on fiwano.com.

---

# THE OVERVIEW REPORT COUNTS ORDERS AS ORDERS

## What you reported

> "In the overview section, the report it plays is a bit wrong — like 'agent handled 6 conversations and 6 orders'. My agent had handled 6 conversations but not 6 orders."

Both numbers came from the same place. "Captured" counted any conversation in which the AI returned a field of **any** kind — a name, a phone number, a flag — so on a day of ordinary enquiries it equalled the conversation count exactly. The report then put your agent's noun on it and said "orders".

Two figures that are always equal are one figure wearing two hats, and the second hat was a false claim about your day.

## The two numbers now

| Figure | What it means |
|---|---|
| **Conversations** | How many people it spoke to. Unchanged — this was always right. |
| **Completed** | Jobs that actually finished: the order confirmed, the appointment booked, the complaint registered. **This is what the report calls orders.** |
| **Details taken** | Conversations where something worth keeping was picked up. Useful, and never called a sale. |

A day of six enquiries that produced nothing now reads: *"took 6 conversations, and took down details from all of them."* A day with two real orders reads: *"took 6 conversations, and completed 2 orders."*

The finished-job signal was already there — it is what makes the app raise an urgent notification when an order lands. It simply never reached the figures.

The same correction applies to the per-employee report in the conversation view, and to the summary line under the Overview's play button.

---

# THE "WHY NO REPLY" PANEL CAN BE READ

## What you reported

> "In channels, when you click on 'Why no reply', the section appears, but it is not visible to see the text because of the background colour."

The dialog this opens in was a near-black card, written when the whole app was near-black. The theme changed to cream and white around it and nothing re-pointed the card. On its own that would have been survivable.

What made it invisible is that the light theme redefines the app's ink to near-black — correct for a cream page — and the panel inside reads that ink. **Near-black text on a near-black card.** Measured before the fix, the finding titles came out at **1.29:1**. One to one is invisible.

The dialog has joined the theme it lives in: a light card, dark ink, and every colour inside it re-chosen against the card it actually sits on — including the pale mint and amber marks, which were right for the old design and nearly invisible on white.

**Why no test caught it.** The suite sweeps every page for unreadable text, and it passed. This panel does not exist until you press the button and the server answers — the markup is built in JavaScript from the reply — so there was no text on the page to measure. There is now a test that builds the panel the way the page builds it and measures what is actually painted.

---

# THERE IS NO FREE TRIAL

## The rule

**A business buys a plan, and then its AI employees work. Before that they do not.**

Creating an account, making an AI employee, uploading documents and setting it up all cost nothing. It does not answer a single customer, rent a phone number or get any AI until a plan is chosen.

## What this means on the day you deploy it

**Any business currently inside its fifteen-day trial stops answering customers immediately.** There is no grace period. If you have signups from the last two weeks who have not paid, their AI employees go quiet and their dashboard tells them to choose a plan.

That is what "no free trial" means. If you would rather give those particular accounts a few days, say so and a one-off cutoff date can be added — accounts created before it keep working until a date you choose — without bringing the trial back.

## How to let an account work without a payment

Removing the trial removed the only way an account could ever work unpaid, and there are honest reasons to want one:

- a customer whose card failed, while you sort it out
- a business you have agreed to comp
- someone you want to let evaluate the product properly
- a payment that arrived but did not land

So there is now an admin action for it:

```
POST /api/admin/accounts/<userId>/plan
X-Admin-Key: <your admin key>
{ "planId": "pro", "reason": "comped while card is fixed" }
```

Send `"planId": null` to take it away again. It grants a **real** plan, so every limit, meter and renewal behaves exactly as it does for a paying customer, and it is written into the account's plan history with your reason. There is deliberately no separate "comped" state — that would be a second billing model to keep in step with the first, and this project has paid for that mistake before.

## Where the trial used to be written

Removed from all of these, so nothing promises what the software refuses:

| Where | What it said |
|---|---|
| Home page | "Try it free for 15 days", and the same in the page's search-engine description |
| Every page | The **Try it free** button in the top corner — now **Get started** |
| FAQ | "Your first AI employee is free for 15 days" |
| Guide | "Click Try it free", and the closing button |
| New employee wizard | "Cost: Free for 15 days, then your chosen plan" |
| Terms of service | The clause granting a free first 15 days |
| Refund policy | A whole section headed "Your free trial" |
| Dashboard | The trial badge and the countdown note |
| Billing page | The "free trial" label beside the plan name |
| The app | "Your free trial includes this" |

## And it cannot come back by accident

The trial was `FREE_TRIAL_DAYS`, read from the environment with a default of fifteen. **That variable is gone, not set to zero.**

A trial that can be switched on by typing a number into Render is one that will be switched on eventually, by somebody who does not know that ten places have had the word removed from them — and the software would start giving away something nothing on the site mentions. Turning it back on now means editing `backend/db.js` on purpose, which is where the list above is written down. A test sets `FREE_TRIAL_DAYS=30` and fails if it has any effect.

---

# WHAT CHANGED THIS ROUND

## Usage figures that no longer round away to nothing

**What you reported:** an AI employee with conversations behind it showing 0%, 0%, 0% on the dashboard.

Nothing was broken. That employee had taken two conversations, sent two replies and spent about four tenths of a US cent on AI. Against a plan with eleven thousand replies in it, two replies is 0.018% — and rounding turned it into a zero. Every figure on the card was arithmetically correct and told you the opposite of the truth.

Three changes:

- **Real usage never reports as 0%.** Anything above nothing shows as at least 1%, marked **<1%** so the bar is legible without claiming a whole percent that was not used.
- **A zero still means zero.** An employee that has genuinely done nothing reads 0%, so the figure keeps its meaning.
- **The counts are shown beside the bars** — "2 of 11,000" — because a count never rounds, and on a quiet week it is the number you actually want.

**And they now update while you watch.** The cards were painted once when the page opened and never again, while a timer ticked every ten seconds refreshing the greeting. They redraw on that same ten seconds now, with figures freshly asked for rather than repainted.

## Phone numbers are now counted — read this one

Every plan has always advertised "1 phone number", and nothing ever enforced it. It did not need to: one plan covered one AI employee, so the employee limit was the number limit by accident.

Making AI employees unlimited removed that accident. A business on the cheapest plan could have created twenty employees and rented twenty numbers — **twenty real monthly bills on your side, for one subscription**.

The plan's allowance is now counted across the whole business. A second employee asking for a phone number on a one-number plan is told the number is already in use and offered an upgrade. Nothing changes for a business that has one.

If you want more than one number per plan, raise `phoneNumbers` on that plan in `backend/plans.js`; the pricing page and the billing page both read it, so the promise and the limit stay in step on their own.

## The Windows warning is gone from "Get the app"

The block explaining SmartScreen — *this is expected*, **More info**, **Run anyway**, and how to **Unblock** a downloaded zip — has been removed at your request. It was the largest thing on the page and it met a new customer with a paragraph about a security warning before they had downloaded anything. The instructions are still in this manual for anyone who hits it.

## The Live order sheet is gone from the app

The Google Sheet panel in the app's customers tab — the link box, Connect / Send a test row / Open sheet, and the five-step how-to — has been removed.

**Only the panel.** The machinery that writes rows to a sheet is untouched, so any business that already had one connected keeps getting its rows. There is simply no longer a card inviting people to set one up.

## The pricing page

It still said "each plan covers one AI employee" after the billing underneath it had become one plan per business. It now says one plan covers the business and the AI employees share it — and every plan's own feature list says the same thing, so the pricing page, the billing page and the app cannot drift apart again.

---

# BILLING: ONE PLAN, SHARED BY EVERY AI EMPLOYEE

> **This chapter supersedes "3. Billing is now per AI employee" further down.** That section describes the previous model and is kept for the history, because knowing what a thing used to do is how you understand the comments in the code. Where the two disagree, this chapter is what the software does.

## What you asked for

> "a business bought any plan like Pro — then it's up to that business how much employees it creates. Each employee doesn't have its own plan, and each employee collectively uses the plan. Usage and stats are updated accordingly: agent A uses 6 mins of voice and agent B uses 7 mins of voice, then accordingly 13 mins are total used from the plan."

That is now exactly how it works.

## The rule, in one line

**A business buys one plan. It decides how many AI employees to run. They all share the plan's allowance.**

| | |
|---|---|
| Who holds the plan | The business |
| How many AI employees it may create | As many as it wants |
| Whose minutes they spend | The plan's — one pot |
| Six minutes by Sales plus seven by Support | **13 minutes used**, once |
| When the allowance runs out | It runs out for all of them, together |
| When the plan is cancelled | Every AI employee stops |

## Why this cannot be gamed

The obvious worry about "create as many as you like" is that an employee is a way of minting allowance. It is not, and this is tested directly: a new AI employee arrives with **no allowance of its own**. It joins the month already in progress. Four employees on a 300-minute plan have 300 minutes between them, not 1,200.

The limit did not disappear when employees stopped being counted. It moved to the thing that actually costs money — usage — and usage is counted once, for the business, no matter which employee spent it.

## What you can still see per employee

Pooling the allowance would be a poor trade if it cost you the ability to tell who is spending the month. It does not. Every employee reports its own **share** of the pot — its minutes, its replies, its AI spend, its conversations — alongside the one figure for the business. The shares always add up to the total; a test enforces that, because a breakdown that disagrees with the bill is worse than no breakdown.

## Businesses that already paid under the old rule

The per-employee model shipped, so there are live subscriptions recorded against *employees* rather than accounts. Read literally, "the business has no plan" would have switched every one of those customers off on the day this deployed.

So a plan found on an employee is honoured as the business's plan, and the largest one wins if there is more than one. You do not need to do anything, and your customers will not notice. As those subscriptions renew, the plan records move to the account on their own.

## The one thing that is still refused

A business with **no plan and no live trial** cannot rent a phone number. That guard matters more now, not less: a number is a real monthly bill on your side, and ten employees on an unpaid account would be ten numbers. Employees being unlimited is a promise to paying customers.

## What this means for your pricing

Your plans are now priced per *business*, not per employee, whatever the pricing page said before. Check that the page agrees with it: a customer on Pro who creates four AI employees is paying once. If your minute and reply allowances were sized for one employee, they are now what a whole business gets, and that is a pricing decision only you can make — the software will do either.

---

## 3. Billing is now per AI employee *(superseded — kept for the history)*

**What you reported:** "a plan is bought, you can create as many agents as you want, the usage is calculated overall and deducted from that billing package."

That was true, and it was true in a specific way worth naming. The *counters* were already kept per employee — the billing page could already tell you which of your employees had used the minutes. What was pooled was the **allowance**: one plan's minutes, replies and AI measured against the sum of everything every employee had done.

Two consequences, both bad:

- a busy employee silently ate a quiet one's allowance, and the quiet one stopped answering customers for a reason that had nothing to do with it;
- a business paid for one plan and ran several employees on it, which is not what either side agreed to.

An AI employee is the thing you are hiring, so an AI employee is the thing that has a plan. What changed:

| Before | Now |
|---|---|
| One allowance per account | One allowance per AI employee |
| Minutes, replies and AI credit shared | Each employee's own, never touched by a sibling |
| Licensing handed out "seats" to the oldest employees | A plan bought for an employee licenses **that** employee |
| Paying put the plan on the account | Paying puts the plan on the employee it was bought for |
| The billing page showed one plan | Every employee is listed with its own plan, and a button to give it one |

**Nothing switches off when this ships.** Every business already running has its plan on the account and employees carrying none. The account's plan carries them — and says so on the page, with an offer to give each one a plan of its own. It carries them as far as the seats it paid for, oldest first, and no further: carried without a limit, "buy one plan, run as many as you like" would have come back the day after it was closed.

Two details that were deliberate:

- **A plan bought for a named employee is not also written onto the account.** If it were, every sibling would be carried by it and the loophole would reopen immediately.
- **A payment cannot name somebody else's employee.** The order is checked against the account that paid before anything is granted.

### The chicken-and-egg this created, and what had to change with it

A plan is bought *for* an AI employee — so the employee has to exist before there is anything to buy a plan for. Creation was capped at the seats already paid for, which meant a business wanting a second employee was told to add a seat and had no way to pay for one. That ends in a support email.

So creating and paying are now two separate acts:

- **Creating an AI employee is free to do**, up to a ceiling of 25 per account, which is there only so a script cannot create ten thousand.
- **It answers nobody until it is paid for.** The licence check refuses it, and your billing page lists it as *"no plan of its own — this one is not answering"*, with a button to give it one.
- **And it cannot spend anything either.** This was the part that mattered: an uncovered employee used to be able to rent its own phone number, because the channel check asked about the *account* and a sibling was on a plan. A phone number is a real monthly bill on our side. It now asks about the employee.
- **The free trial still covers exactly one.** Handed out per employee, a trial would have covered all of them, and a business inside its trial could have created five, each renting a number. The trial seat and a paid plan are now carried by one rule.

Your dashboard's usage card changed with it. It used to say "2 / 3 AI employees used", counting a pool of seats. It now says **"2 of 3 AI employees working"**, and names any that are not, because an employee that is answering nobody is the thing you need to see.

There was also a fault inside the fix, found by the tests rather than by reading: the first version wrote an employee's plan record with different field names for its dates than an account's plan record uses. The function that decides whether a plan is current reads one of those names, found neither, and treated every freshly bought plan as having expired in 1970 — so the employee quietly fell back to the free trial. One idea written twice in two spellings is this project's oldest fault class. Both records are now built by one function.

## 4. The chat in "Talk to your agent"

Cream, like the rest of the app.

## 5. "Play report" said nothing had happened

The spoken report is assembled from one summary per employee. For an employee with no running instance at that moment, the app did not go and look — it substituted a made-up summary of zeros, and the report read it out as a claim: *"it has not handled any conversations in the last twenty-four hours."* An employee that took calls all morning and was stopped before the report was played was described as having done nothing.

The real figures were never lost. They are written to a file in your own data folder as the work happens, precisely so that closing the app cannot erase the day. The report simply never learned to read it. It does now, and calls are counted as conversations, because a day of phone orders is not an empty day.

A genuinely quiet day is still reported as a quiet day. That matters: an employee that really did nothing is usually the first sign something is wrong, and a fix that always claims some work happened would hide it.

## 6. The blind spot the colour checks had all along

While measuring the new billing page, something embarrassing turned up. Every colour sweep in this project serves the pages with **no API behind them** — so every panel drawn *from data* never renders, and has never been measured. Those sweeps were measuring the empty state and reporting the page was fine.

It was fine. The figures in it were not. "3,080 min left" was being written in a near-white mint left over from the old dark theme, on a cream card: **1.08:1**, which is not faint, it is invisible. The explaining line under it measured 1.68:1. And the faint-ink token sat at 4.49:1 — a hair under the 4.5:1 that ordinary eyesight needs, which is the same "sitting exactly on the threshold" mistake that was caught once before in the grey sweep.

All three are fixed, and there is now a check that puts the server's own answer in front of the page before measuring anything, so a panel that only appears when there are figures in it can no longer hide from the measuring.

## 7. What was run

- The full suite, serially: **1,098 tests before this round, all passing**, plus 15 new ones for these five corrections, and one older test rewritten. That one asserted a second AI employee could not be *created*, which was a proxy for "a second one is not free". Once a plan belongs to an employee the proxy became a trap, so the guarantee moved to where it can be enforced honestly: the employee can be created, and it answers nobody and spends nothing until it holds a plan.
- Every fix mutation-tested: the fix is deleted, the suite is re-run, and a test must fail. Three mutations found tests that were passing for the wrong reason — including one billing test that used the only plan with no AI in it, so the part it was meant to prove never ran.
- And the packaging check earned its keep. A build was refused because an account database — `backend/data/db.json` — was sitting in the working tree, and it had already been copied into the staged deploy package. It was empty, but a database is not configuration and must never be inside a zip.

  Deleting it was not the fix, because it came back on the next test run. One test file talks to a server it starts itself, but also loads a few backend modules directly, and one of those reached the database layer with no test database configured — so it opened the real path and wrote an empty database there. Nothing in the suite went wrong because of it; what went wrong was downstream, in the build. A test that quietly creates the very thing another test exists to forbid is worse than no test. That file now uses the test database for its own process too.

- One voice test failed on an intermediate run and passed on its own. The cause was my own doing: I had a second job running on the same machine, and that test measures whether an AI interrupts itself to within a few hundred milliseconds. It is the second time in this project that running two things at once has produced a failure that looked like the product's. The suite is run on its own.
- A real server, a real signup, two real AI employees, a real browser on the billing page: separate plans, separate minutes (3,500 against 60), the purchase naming the employee, a payment naming a stranger's employee refused with a 404, and no console errors.

---

# PART 10w — WHY THE WEBSITE CHAT HAD NOTHING TO ANSWER WITH

*Three corrections: the reply that never came, the last dark screen in the app, and a billing page that still taught the old model.*

## 1. "The message is received but no reply goes back"

This has been reported three times. Each time I repaired the delivery machinery — the parked request, the queued question, the stale timestamp — and each time delivery was already working. Your three photographs settle it:

- the visitor's "hello" **is** in your CRM;
- the chat shows **"Something went wrong. Please try again."**;
- the app says **"Connect your AI in the Connect AI tab first."**

The question arrived. The employee read it and filed it. Then it had nothing to compose an answer **with** — no AI key on that computer, and Hire Alien's own AI not switched on for that account either. There was never going to be a reply, and no amount of work on delivery was ever going to produce one.

Everything after that point was the product being dishonest about it, in four places:

| Where | What it did | What it does now |
|---|---|---|
| The app's collector | Threw on the status code alone, so the only thing that travelled back was *"the agent replied 502"* | Reads the body, so the real sentence travels: *"Could not get a response from your configured AI endpoint"* |
| The website route | Turned every failure into HTTP 504 | Answers the visitor in the normal chat bubble, and writes the real reason to your connection history |
| The widget | Printed its own apology without reading what the server said | Shows what the server said |
| Your channels page | Had two things to say — connected, or not | Has a third: **connected, with no AI to answer with** |

**The visitor now gets the truth:** *"Thanks for your message — I cannot answer it myself just now, but it has been passed on and somebody will get back to you shortly."* That is accurate: their message is in your CRM, which is the whole point of the employee taking it. Telling a stranger to "try again" at something that cannot work is the one thing that helps nobody.

**And you now find out before a customer does.** The app is the only thing that can know whether it has an AI — the key lives on that computer — so it now says so on every heartbeat, and your channels page shows an amber banner: *"Your AI employee is connected, but it has no AI to answer with."* It names what is missing and what to do, and says that messages arriving meanwhile are still being kept.

### What you have to do once, for replies to actually come back

The employee needs an AI. There are two ways and you need exactly one:

1. **Your own key** — in the app, open the AI employee, go to **Connect AI** and paste an OpenAI or Anthropic key. Nothing passes through Hire Alien.
2. **Hire Alien AI** — included with the AI-included plans. For this to work on your own deployment, `MANAGED_AI_ENABLED=true` and `MANAGED_AI_KEY` must be set in Render. Your admin panel checks both and tells you if either is missing — that check is in **Part C**.

Until one of those is true, the employee will keep taking messages into your CRM and keep saying it cannot answer them. That is now the honest behaviour rather than a silent failure, but it is still not a working employee.

## 2. The last dark screen

"Talk to your agent" → **Open the conversation** was still a night sky: deep navy, a starfield, green monospace down the side. Everything else in the app had been cream for a round.

It survived for the same reason the command centre did, one screen over: the panel is hidden until a button is pressed, so no colour sweep ever opened it. **The sweep opens it now, with real content in it** — the briefing figures, the chat bubbles, the captured card — which is the part that keeps this fixed rather than fixing it once. It is cream with the same greens as everything else, and the orb stays; it reads well in daylight.

## 3. Billing, as the page rather than as the rules

The rules were already right: each AI employee has its own plan, its own minutes, its own replies, its own AI. The **page** was not. It still opened with one plan name and one pair of meters under the heading "Your plan", with the employees listed underneath as a footnote — so anybody reading it came away believing in exactly the shared pot that had just been removed.

The billing page is now a card per AI employee:

- its plan and what that plan costs;
- **its own** call minutes for the month, with a meter;
- **its own** text replies, with a meter;
- its own AI status and its own channels;
- a button that buys a plan **for that employee**.

An employee with no plan of its own is shown in amber: *"No plan of its own — it has no plan, so it is answering nobody."* And the page says, at the top, the thing you asked it to say: **a plan covers one AI employee, and each new AI employee needs a plan of its own.**

There is no account-wide meter on the page any more, and there is a test that fails if one comes back.

## 4. One of my own tests disagreed with this change, and it was right to

A test written two rounds ago asserted that a website question nobody could collect ends in HTTP 503 or 504. That spelling became wrong the moment the visitor stopped being shown an apology: a message that cannot be answered is still **kept**, so the honest reply is a normal chat bubble saying so, which is a 200.

The guarantee the test existed for has not changed — the visitor is not left watching a typing indicator, and is not told to retry something that cannot work. Both are still checked. The status code is no longer part of the promise, because it never was the promise.

This is the third time in this project that a test has had to be relaxed from a spelling to a contract, and each time it was a test of mine breaking on a change of mine. It is worth saying plainly rather than quietly editing.

---

# PART 10x — THE MODEL THAT WOULD NOT ANSWER, AND USAGE THAT BELONGS TO SOMEBODY

*Five corrections: the text channels that could not reach the AI while calls worked, the dashboard's account-wide meters, a Usage section per employee in the app, token counts that were always zero, and saying which phone numbers were reused rather than bought.*

## 1. "Managed AI is enabled and the key is set — why does it still fail?"

Your connection history answered this, and the answer was in the pattern rather than in any one line:

| | |
|---|---|
| **Phone** | verified · minutes counted · **working** |
| **Website** | reply_failed |
| **Whatsapp** | reply_failed |

Calls worked. Every text channel failed. Those two take **different routes to OpenAI**, and only one of them knew how to cope with a refusal.

- A **call** goes through the realtime path. It asks for a model, and if the account cannot use that model it moves on to the next candidate and says so.
- A **text reply** goes through `/managed-ai/complete`. It asked once and gave up.

The demote-and-retry was written for the realtime path, and again for the picture-reading path, and never wired into the one route that every website, WhatsApp, Instagram and Messenger reply uses. One idea written three times, correct in two of them — which is this project's signature fault and the exact reason your AI could hold a phone conversation and could not answer "hello" on your own website.

**There is a second shape of the same failure**, and it is live in OpenAI's API right now: newer models reject two things the request had always sent.

```
Unsupported parameter: 'max_tokens' is not supported with this model.
Use 'max_completion_tokens' instead.

Unsupported value: 'temperature' does not support 0.7 with this model.
Only the default (1) is supported.
```

Both come back as a plain 400. A 400 is not "busy, try again" and it is not "that model does not exist", so neither existing mechanism caught it, and every text conversation died on a parameter name. Each refusal names its own fix in its own sentence, so the request is now made again the way the model asks for — at most twice, and only for a refusal that says this.

**And the sentence that would have ended this in a minute was invisible.** The provider's own words went to the server console, which nobody reads on Render, while your connection history said "the AI service could not answer that" and nothing else. That sentence now travels: through the platform, through the app, into your connection history. Not the prompt — never the prompt, because a provider error can echo your documents back — just what OpenAI said.

**One more thing was wrong in the same area, and it would have bitten every trial customer.** The heartbeat decides whether an app may use Hire Alien AI from the employee's allowance *or* the account setting. `/managed-ai/complete` decided it from the account setting alone. Nothing sets that flag during a free trial — nobody has bought anything — so a trial business had an app correctly told to use Hire Alien AI, routing every reply to a route that refused all of them. Both now ask the same question.

**Your admin panel now asks the model to speak.** Every check there passed while every one of your text replies was failing, because "the key works" is not "a customer gets a reply". It now makes one real completion, costing a fraction of a penny, and shows you whatever OpenAI says back, verbatim.

## 2. The dashboard is about employees now

Gone: the account-wide **Call minutes** meter, the **Message replies** meter and the **Your plan** card. All three were statements about a pooled allowance that no longer exists.

The activity graph stays, as you asked.

## 3. What each AI employee has used, in percent

The same three figures now sit on **each employee's own card** on the dashboard, and in a new **Usage** tab in the app:

- **Call minutes** — as a percentage of that employee's own plan;
- **Text replies** — the same;
- **AI** — worked out from the tokens that employee's own conversations actually used.

One employee can sit at 80% while a sibling on the identical plan sits at nothing, which is the whole point. In the app these had existed, buried at the bottom of Connect AI where you would find them by accident if at all; they are their own tab now, per employee, and an employee with no plan is told so there rather than shown an empty panel.

## 4. Tokens in and tokens out were always zero

For every customer on a plan that includes the AI — which is every customer this platform is for — the Stats tab and the Overview showed **0 / 0** however much work the employee had done.

The platform deliberately returned the reply and nothing else to those customers, reasoning that token counts are our cost to manage rather than theirs. Half of that was right. A token **price** is ours; a token **count** is a measure of the employee's own work and belongs to the owner. The counts now come back, and the charge and the balance still do not.

## 5. Phone numbers: which were reused, and which were bought

Reusing a spare before buying has been the behaviour for several rounds — a number already on your Telnyx account is always tried first, and only if every one of them is in use is a new one bought.

What was wrong is what you were **told**. The line written into your connection history said:

> +1628… (bought automatically with the AI employee)

whether it had been bought or reused. So an owner watching their carrier bill had no way to tell the two apart, and every new employee read as another monthly charge. It now says which:

> +1628… — a number already on your carrier account, reassigned to this AI employee. Nothing new was bought, so this costs no more than it did yesterday.

or, when there genuinely was no spare:

> +1628… — bought for this AI employee, because every number already on the account was in use.

If you want purchases stopped outright while you test, `PHONE_NUMBERS=reuse-only` in Render does that: a new employee with no spare available gets no line and a sentence explaining why, rather than a surprise on the bill. Remove the variable to let buying resume.

---

# PART 11 — WHAT YOUR CUSTOMER SEES

### In their browser — four sections

| Section | What it is for |
|---|---|
| **Dashboard** | Minutes and text replies used, their plan, and a section for each AI employee |
| **Channels** | Connecting WhatsApp, Instagram, Messenger, their website, their phone |
| **Billing** | Choosing and paying for a plan, both meters, billing history |
| **Settings** | Business details, changing their password |

### In the app — five sections

| Section | What it is for |
|---|---|
| **Talk to your agent** | Asking how the day went, by voice or typing |
| **Orders** / **Complaints** / **Appointments** &hellip; | Every conversation as a live record, designed for that employee's role, plus the Google Sheet connection. The tab is named after the job, so an order taker's app says Orders |
| **Documents** | The menu, prices and policies it answers from |
| **Connect AI** | **Only appears on Basic**, where they paste their own OpenAI key |
| **Stats** | Live figures, activity log, removing the AI employee |

Starting and stopping sits in the header, next to the status, on every screen.

### Which AI employee for which business

| Business | Agent | Where records go |
|---|---|---|
| Cafe, restaurant, shop | Order Taker | Orders |
| Salon, barber, clinic | Appointment Booker | Appointments |
| Any front desk | Receptionist | Appointments |
| Utilities, councils, schools | Complaint Taker | Complaints |
| Any business | Customer Support | Complaints |
| Anyone hiring | HR & Hiring | Leads |
| Anything else | Custom | Orders |

---

# PART 12 — KEEPING IT RUNNING

### Checking it is alive

```
https://yourdomain.com/health
```

Should return `{"status":"ok", ...}`.

### Reading the logs

Render → your service → **Logs**. Search for `safepay`, `twilio`, `meta`, `voice` or `renewals` depending on what you are chasing. The server writes plain sentences, not codes.

### Updating the code

Upload changed files to GitHub the same way you first did. Render redeploys in about two minutes. Customers stay signed in.

### Your monthly routine

1. Open the admin panel. Read **Pay OpenAI this month**.
2. Top up your OpenAI account by at least that.
3. Check Twilio's balance.
4. Look at anyone flagged **near limit** — they may need a bigger plan.

### Running the tests

On your own computer, in the project folder:

```
npm install
npm test
```

All should pass in about a minute. A failure names what broke.

---

## Appendix A — every rule checked against the vendors' own documentation

You asked for this to be verified against what Meta and Telnyx actually publish, with no guesses. It was, page by page. This table is the result: the rule, where it comes from, and what the product now does. **Four mismatches were found and fixed**, marked **FIXED**; the rest were already correct and are now pinned by tests that fail if anyone drifts away from them.

### Telephone — Telnyx

| What the documentation says | What we do |
|---|---|
| `<Connect>` accepts `<Stream>` and starts it in **synchronous** mode: "the following instructions will be executed when the service is stopped" | `<Connect><Stream/></Connect>`, with **no** `<Pause>` — Connect itself holds the call. Settled from the Connect reference, after I had this wrong twice |
| `track`: `inbound_track` / `outbound_track` / `both_tracks`, **default `inbound_track`** | `both_tracks` — settled by live calls, not by the page. The documented "caller only" value delivered **no caller audio at all** on a real inbound TeXML call, twice, once with no filtering whatsoever in the way. The only two-way example Telnyx publishes is a **Call Control** one on an **outbound** call, where `inbound_track` is described as "the audio spoken by the called party" — which on our *inbound* calls is the wrong side of the line. The TeXML `<Stream>` page has no two-way example to copy. So we ask for the tracks proven to carry the caller and remove the echo by **not listening while we speak** — never by the frame's track label (failed twice; on this stream the caller's frames carry the other label) and never by matching bytes (failed once; the echo returns re-encoded) |
| `bidirectionalMode`: `mp3` or `rtp`, **default `mp3`** | `rtp`. The default cannot carry live speech back into a call, so leaving it unset is one of the ways this ends in silence |
| `bidirectionalCodec`: PCMU/PCMA/G722/OPUS/AMR-WB | `PCMU` |
| `bidirectionalSamplingRate`: 8000/16000/24000 | `8000` |
| `codec`: PCMU/…/`default`, **default `default`** (whatever the call negotiates) | **FIXED** — now set explicitly to `PCMU`. We tell the speech model the audio is G.711 μ-law 8kHz; an unstated codec meant a call could negotiate G722 and feed the model a format it was not told about. That is not silence, it is noise |
| Outbound audio frame is exactly `{"event":"media","media":{"payload":"…"}}`, with `additionalProperties: false` | Exactly that. **No** `stream_id`, **no** `sequence_number`. Twilio needs `streamSid` on every frame; sending that to Telnyx invalidated every frame — the silent-call bug |
| Flush is `{"event":"clear"}` | Exactly that |
| Telnyx waits **2000 ms**, retries once, then gives up | The call is answered before any database write. Measured at 64 ms, and 524 ms for ten simultaneous calls, on a 7 MB database |

### Messages — Meta

| What the documentation says | What we do |
|---|---|
| Send a reply with `POST /{PAGE-ID}/messages` | **FIXED** — was `/me/messages`. That works only while the token is a Page token; otherwise Meta answers "(#100) No profile can be found", which reads as though *the customer* does not exist |
| `messaging_type` must be included; `RESPONSE` for a reply | `messaging_type: "RESPONSE"` |
| Instagram uses **the same endpoint and body**, with the Instagram-scoped id as recipient | Replies go through the **Page** id; incoming messages are matched on the **Instagram** id, because that is what a webhook puts on `entry[].id`. **FIXED** — both were stored as the Page id, so an Instagram message could only be routed through a secondary record, and on the manual connect path matched nothing at all |
| Instagram must be a Professional account **linked to a Facebook Page**, with Connected Tools → "Allow Access to Messages" on | Required in Part 3, and the "Why no reply?" check names it |
| WhatsApp Cloud API: `POST /{phone-number-id}/messages` with `messaging_product: "whatsapp"` | Exactly that — a different shape from the Send API, and the two are not interchangeable |
| Webhook must return **200 within 5 seconds** | 200 is returned before any work |
| `X-Hub-Signature-256` is HMAC-SHA256 over the **raw** body | Verified over the raw bytes, compared in constant time. Parsing first changes the bytes and fails every genuine webhook |
| Subscribe to the **`messages`** field | Checked by "Why no reply?", at both app and account level |
| Reply window: 24 hours, **up to 7 days** from a click-to-message advert | **FIXED** — the error said a flat "24 hours", which sent me hunting for a fault that did not exist |
| `business_management` is a **dependency** of `pages_messaging`, `pages_show_list`, `instagram_manage_messages` | Requested on all three channels. **Fixed last round** — it was missing from Messenger and Instagram, and Meta does not enforce the dependency for an admin of the app, so it worked in every test and would have failed for your first paying customer |
| Standard Access delivers notifications **only from people with a role on your app** | Stated every time "Why no reply?" runs, because no API call can detect it |
| Graph versions are retired about two years after release | One setting, `META_GRAPH_VERSION`, default `v26.0` — the version Meta's current Send API examples use. Was hardcoded in eleven files |

> **All of the above are now held in place by tests** (`test/vendor-conformance.test.js`). They read the real source files and fail if an attribute is renamed, a frame gains a field Telnyx forbids, the order of answering and saving is reversed, or a Graph version is hardcoded again. 940 tests pass in total.

---

## Appendix B — the exact run-through, and what each step proves

Do these in order. Each step says what you should see, and what it means if you do not. If every step passes, the AI answers on voice and on all three Meta channels.

### Before you start

| Check | Where | Must say |
|---|---|---|
| Data survives a deploy | Admin panel → **Your data** | "The database survives a deploy." If it warns instead, see Part 1 — on free hosting your next deploy deletes everything |
| The AI is configured | Admin panel → **Check the AI** | OK. If not, no channel and no call can ever answer |
| `PUBLIC_BACKEND_URL` is set | Render → Environment | Your real `https://` address. Wrong here and Meta and Telnyx both deliver nowhere |

### Voice

1. **Connect the number.** Agent → Channels → Local phone → Connect. You should see a number on screen. If the log says *"Reusing …, which this account already owns"*, that is the money-saving reuse working — no new charge.
2. **Press Done** (not Forward). The number is yours to call directly.
3. **Open your website first** and wait for it to load. On free hosting this wakes the server; a sleeping server cannot answer within Telnyx's two seconds. On a paid plan, skip this.
4. **Call the number** from any phone, or Yolla.
5. **What you must hear:** the call answers, then the AI greets you and introduces itself, in a clear voice.
6. **Ask it a question from the menu you uploaded** — "how much is a margherita?" It should answer from the document, not generically.

| If instead you hear | It means | Fix |
|---|---|---|
| A robot voice mentioning an "application" | Telnyx could not parse our document | Should be impossible now; send me the Render log |
| Answered, then silence | The server was asleep, or had no AI | Do step 3; then **Check the AI** |
| "We are not able to take your call" | Deliberate — there is no AI to put on the call | **Check the AI** in the admin panel |
| Nothing, rings forever | The number is not pointed here | **Check phone (Telnyx)** in the admin panel |

### Messages — and the one thing to do first

7. **Add your test account as a Tester** and accept the invitation from that account. Until your app has Advanced Access, Meta delivers nothing from an account with no role — see the warning at the start of Part 3. **Skipping this is why no reply ever came.**
8. **Connect the channel.** Agent → Channels → WhatsApp / Instagram / Messenger → Connect, and accept every permission Meta asks for.
9. **Press "Why no reply?"** on that channel. Everything checkable should be green. Fix anything marked with a red ✕ before testing — each one tells you exactly what to do.
10. **Message the business from the tester account**, asking something from your document.
11. **What you must see:** the AI's reply arrives in that chat within a few seconds.
12. **Check the log.** Agent → the integration log should show **"Answered a whatsapp message"** (or instagram/messenger).

| If the log shows | It means | Fix |
|---|---|---|
| Nothing at all | The message never reached us — Meta did not send it | Step 7. This is the access-level rule, nine times out of ten |
| "Your AI answered, but … refused to deliver the reply: …" | We answered; Meta declined to deliver | Read the reason — usually the 24-hour window or a stale token. Reconnect the channel |
| "A customer messaged … but your AI employee was not running" | The desktop app was closed | Open it on the computer that runs the agent and check it says **Running** |

### What this does and does not guarantee

If all twelve steps pass, the AI responds correctly in voice and in text, and the wire formats are the ones Meta and Telnyx document. What it cannot promise is **Meta's approval** — until Advanced Access is granted, only accounts with a role on your app can reach you, and that is Meta's decision, not a setting. Everything on our side of the wire is verified; that one gate is not ours to open.

---

## Appendix D — the five gates, and your answers to Meta's assessments

### The five gates to going live

| # | Gate | What it is | How long | Blocks what |
|---|---|---|---|---|
| 1 | **Business Verification** | Prove your business exists, with a document | Days to weeks | Everything. Required because your app is used by people with no role on it |
| 2 | **App Review** | Advanced Access for the messaging permissions, with a screencast | Days to weeks | Real customers messaging you |
| 3 | **Data Use Checkup** | Annual certification of how you use the permissions | Hours of your time | **Switching the app to Live** |
| 4 | **Data Protection Assessment** | How you protect and delete Platform Data | 60-day deadline once asked | Continued platform access |
| 5 | **Tech Provider** (WhatsApp only) | Status needed to onboard other businesses' numbers | Weeks | WhatsApp only |

Do them in that order, except that 1 and 5 should both be started today because they are the slowest and nothing else waits on them.

### Your answers, written out

These are the questions both assessments ask, with this product's actual answers. **Read each one before you paste it** — you are certifying it, and if you later change how the product works, these answers have to change too.

#### How is Platform Data protected?

> Access tokens for each business's Facebook Page, Instagram account and WhatsApp number are encrypted with **AES-256-GCM** (random 96-bit IV, authentication tag verified on read) before being written to storage, and are decrypted only in memory at the moment a message is sent or received. The encryption key is derived from a dedicated deployment secret. **If no key of sufficient length is configured, the service refuses to store a token at all** rather than storing it under a weak key.
>
> All traffic is over TLS, and unencrypted connections are redirected by default on any live deployment.
>
> Access to the administrative surface requires a key presented in a request header (never in a URL), compared in constant time, rate-limited with lockout after repeated failures. Administrative responses are marked `no-store, private` so no intermediary retains them. Every administrative action that changes data or exports it is recorded in an audit log.

#### What Platform Data do you store, and for how long?

> **We do not store the content of customers' messages or calls on our servers at all.** The AI runs on the business's own computer and the conversation records live there, under the business's control. Our servers hold only what is needed to route a message: the business's account, the identifiers of the connected Page/Instagram/WhatsApp account, and the encrypted access token.
>
> Our diagnostic log deliberately records *what happened* to each message — delivered, refused by Meta, agent offline — and never the message body, and it strips anything resembling a credential before storage. Call records are capped and oldest-first pruned.

> **Why this answer is strong, and worth not weakening.** Meta's security guidance says to minimise where User Data is held and to "remove unnecessary storage". "We never store it" is the best possible answer to several questions at once. There is a test that sends a message through the real webhook and then searches the entire database for its text — so if anyone ever adds a convenient message cache, that test fails rather than this answer becoming untrue.

#### How can a person request deletion of their data?

> Four routes, all implemented:
>
> 1. **Meta's Data Deletion Request callback** at `/api/meta/data-deletion`, which verifies Meta's signed request, deletes the channels and conversations belonging to that person, and returns a status URL and confirmation code as Meta requires. The person can check the status at `/data-deletion.html`.
> 2. **Meta's Deauthorize callback** at `/api/meta/deauthorize`, so removing the app in Facebook or Instagram settings immediately marks those channels as revoked and stops us using the token.
> 3. **The business owner** can delete their account, their AI employees and all connected channels from Settings. Channels are unsubscribed from Meta first, while the tokens still work.
> 4. **By email**, to the address published on our security and privacy pages.
>
> Deletion records retain only a one-way hash, so a request can be confirmed later without keeping an identifier for the person who made it.

#### How can people report vulnerabilities in your app?

> Published at **`/.well-known/security.txt`** (RFC 9116) with a contact address and expiry, and described in full on our security page: what to report, how, what we commit to, and the limits we ask researchers to stay within.

#### Who has access, and how is it controlled?

> This is the one answer **you** must make true rather than the software. Be honest, because it is checkable:
>
> - Keep the number of people with Render dashboard access to the minimum, and remove them the day they stop needing it.
> - **Turn on two-factor authentication** on your Render account, your GitHub account and your Meta Business account. Meta's security requirements ask for two or more authentication factors for access to systems holding Platform Data.
> - Never paste `ADMIN_KEY`, `JWT_SECRET`, `CHANNEL_SECRET_KEY` or any Meta secret into a chat, an email, a screenshot or a commit. They belong only in the hosting dashboard.
> - If a secret is ever exposed, change it in Render and save. For `ADMIN_KEY` that is instant. For `CHANNEL_SECRET_KEY`, see the warning below.

> ### The one rotation that has a cost
>
> `CHANNEL_SECRET_KEY` is the key to the token vault. **Changing it makes every stored access token unreadable, and every business has to reconnect their channels.** If you never set it, the vault falls back to `JWT_SECRET` — which means rotating your login secret to sign everyone out would *also* break every channel. The admin panel warns you about this.
>
> **Set a separate `CHANNEL_SECRET_KEY` now, before you have customers**, and the two can be rotated independently:
>
> ```
> CHANNEL_SECRET_KEY        openssl rand -hex 32
> ```

#### Do you share Platform Data with third parties?

> Only with the AI provider used to generate a reply, and only the message being answered. If the business supplies their own AI key, the data goes directly from their own computer to their own provider and never passes through us. Describe your AI provider by name in this answer, and keep it current if you change provider.

### Before you submit, run this

| Check | Where | Must say |
|---|---|---|
| Token vault is keyed properly | Admin panel → **Your data** | A dedicated `CHANNEL_SECRET_KEY` is set |
| Data survives a deploy | Admin panel → **Your data** | "The database survives a deploy" |
| Vulnerability contact is live | `https://yourdomain.com/.well-known/security.txt` | Your real address, expiry in the future |
| Deletion callbacks answer | Both URLs pasted into the App Dashboard | No error when Meta validates them |
| Account deletion works | Settings → Delete your account, on a test account | The account and its channels disappear |
| HTTPS is enforced | Visit `http://yourdomain.com` | It redirects to `https://` |

All six are covered by automated tests (`test/meta-data-protection.test.js`), but check them on your real deployment too — these answers are about *your* deployment, not the code in general.

---

## Appendix C — what was tested for you, and what only you can test

**Tested automatically** — run `npm test`: plan prices and allowances, the exact moment a text or minute allowance runs out, payment session creation, webhook signature checking, agent licensing, per-agent usage, the call audio handshake, account settings, renewal reminders, and that each role's captured details reach the right column of the sheet.

**Tested against faithful copies** of Safepay, Twilio, Meta and OpenAI: the full connect flows, carrier detection, number purchase, call answering, and message delivery on all three Meta channels.

**Only you can test these**, because they need real accounts — and that is exactly what Parts 2 to 6 walk you through:

1. A real card payment (Stage 1)
2. A real WhatsApp, Instagram and Messenger connection (Stage 2)
3. A real phone call (Stage 3)
4. A real chat bubble on a real page (Stage 4)
5. Your admin panel against real usage (Stage 5)
