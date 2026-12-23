# Hire Alien

An AI employee for small businesses. It answers your customers on WhatsApp, Instagram, Messenger, your website and your phone, from your own menu and price list.

## Setting it up

**Read [`COMPLETE-MANUAL.md`](COMPLETE-MANUAL.md).** It walks through everything in order, written for someone who has never deployed a website: putting it online, connecting a domain, taking payments, switching on the AI, connecting each channel, and checking it all works.

**Start with the manual's first decision section — "How WhatsApp, Instagram and Messenger connect".** There are two routes. Setting one key (`FIWANO_API_KEY`) connects those three channels today through an already-approved Meta Tech Provider, skipping Meta's App Review and Business Verification entirely; the alternative is your own Meta app, which works but waits days to weeks on Meta. Both are built and tested, and the manual is honest about what each one costs you.

## What is in this folder

| Folder | What it is |
|---|---|
| `backend/` | The server: accounts, plans, payments, channels, the admin panel |
| `website/` | Every page customers see |
| `desktop-app/` | The app a business installs on their computer to run their AI employee |
| `runtime/` | The engine inside the app that answers customers |
| `widget/` | The chat bubble a business adds to their own website |
| `docs/` | Background reading: research, test walkthroughs, updating a live site |

## Checking it works

The desktop app has dependencies of its own, so install both halves:

```
cd desktop-app && npm install
cd ../backend && npm install && npm test
```

All 786 should pass, in about four minutes. Installing only `backend/` leaves
198 of them unable to run — the ones that test the app itself. Those skip with
the command above rather than failing, so a clean pass of 588 with a skip note
is also correct.

---

## Deploying: the server is in `backend/`, not at the top of this repo

If a host runs `npm install` at the repository root and fails with

```
npm error path /opt/render/project/src/package.json
npm error enoent Could not read package.json
```

it is looking in the wrong folder. There are two ways to fix it, and
either is enough:

**On Render — set the root directory (the proper fix).**
Settings → Build & Deploy → **Root Directory** → `backend` → Save.
Build Command stays `npm install`, Start Command stays `npm start`;
Render runs both inside `backend/` once this is set. If you deployed
from `render.yaml` instead, it already carries `rootDir: backend`.

**Or rely on the root `package.json` in this folder.**
It delegates to `backend/`: a root `npm install` installs the server's
dependencies, and a root `npm start` starts the server. It exists so a
host with no root directory configured still works.

Setting the root directory is better — it keeps everything in one place
and makes the logs easier to read.
