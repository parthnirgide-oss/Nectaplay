# NectaPlay — Full-Stack Multiplayer UNO-Style Card Game

NectaPlay is a production-ready, real-time multiplayer UNO-style tabletop card game designed to support **1,000+ concurrent players** on a **single Vercel project** and a **single Firebase project** (Google Auth + Firebase Realtime Database). Zero WebRTC, zero peer-to-peer services, zero third-party backends, and zero hardcoded credentials.

---

## 1. Project Overview

**Key Features**
- **2–8 Player Horizontal Oval Tabletop:** Dynamically positions seats around a woven emerald baize, royal blue, or velvet red felt table with mahogany rail and gold trim (zero blurry black vignette).
- **Visible Opponent Mini-Fans & Live Card Badges:** Every opponent seat renders a compact fanned mini-stack (capped at 6 overlapping cards), numeric count badge, and pulsing red/gold `1`-card alert. Teammates (when enabled) and spectators (winners/eliminated players) see face-up cards.
- **Game Modes:** `Normal` (Classic 108-card deck) and `No Mercy` (high-stakes deck with extra `+2`, `+4`, Skip, Reverse, `0`, and `7` cards).
- **House-Rule Toggles:** Stacking (`+2` on `+2`, `+4` on `+4`), `7–0` Rule (swap on `7`, rotate on `0`), Mercy Limit (25+ cards auto-elimination), Jump-In (exact match out of turn), and Turn Timer (`10s`, `15s`, `20s`, `Off`).
- **Teams & Bots:** `Off`, `2`, `3`, or `4` teams with optional *"Teammates can see each other's cards"*. Up to **3 lightweight server-side bots** per lobby (max **8 total seats**).
- **QR Code Invites & Built-in Scanner:** Waiting rooms generate downloadable QR codes (`index.html?code=ABC123`), and the hub includes a camera QR scanner (`BarcodeDetector` with automatic `jsQR` fallback).
- **Ephemeral Chat:** Messages POST to `/api/chat` and overwrite a single `lobbies/{code}/lastChat` object — zero chat history is saved in the database.
- **GPU-Only 3D Card Flight & Stereo Audio:** Separate pre-blurred shadow layer animated purely via `transform: translate3d(...)` and `opacity` inside `requestAnimationFrame`, paired with a `StereoPannerNode` pink-noise cardstock foley engine and a drop-in `REAL_AUDIO` Base64 slot.
- **Compulsory Fullscreen & In-Game Rules:** Fullscreen entry gate with pause/resume prompt and a plain-English `? Rules` modal in both `index.html` and `game.html`.

**How It Scales for 1,000+ Concurrent Players**
- **Compact Card Strings:** Cards are encoded as 2–3 character strings (`r7`, `bS`, `gR`, `y+2`, `wW`, `w4`) to minimize bandwidth and RTDB payload size.
- **Zero Serverless Polling:** Active players stream live updates straight from Firebase Realtime Database WebSocket listeners (`gameState/public`, `gameState/playerViews/{uid}`, `players`, `lastChat`). Vercel Functions only execute on actual player mutations.
- **Atomic Transactions:** Every play, draw, Jump-In, Catch, bot turn, and timer tick runs inside a Firebase RTDB `transaction()` with `seq` guards to eliminate race conditions and duplicate bot moves.
- **Zero Frontend Build Step:** Just two pure HTML files (`public/index.html` and `public/game.html`) served directly by Vercel's global CDN.

---

## 2. Architecture & Tech Stack

- **Frontend:** Vanilla HTML/CSS/JS — **exactly two HTML files** (`public/index.html` and `public/game.html`), Firebase JS SDK v10 (loaded dynamically after fetching config from `/api/config`), `qrcode` for QR generation, and `jsQR` fallback for camera scanning.
- **Backend:** Node.js Vercel Serverless Functions (`/api/*`) using `firebase-admin`.
- **Database:** Firebase Realtime Database with **exactly two top-level nodes**:
  1. `accounts/{uid}`
     ```json
     {
       "uid": "firebase-uid",
       "displayName": "Player Name",
       "photoURL": "https://...",
       "activeLobbyId": "ABC123",
       "updatedAt": 1735112000000
     }
     ```
  2. `lobbies/{code}`
     ```json
     {
       "code": "ABC123",
       "isPublic": true,
       "status": "waiting | playing | finished",
       "hosts": ["primaryHostUid", "optionalCoHostUid"],
       "settings": { "mode": "normal", "theme": "emerald", "teamCount": 0, "teammatesSeeCards": false, "stacking": true, "rule70": false, "mercyLimit": false, "jumpIn": false, "turnTimer": 15 },
       "teams": { "t1": ["uid1"], "t2": ["uid2"] },
       "players": { "uid1": { "uid": "uid1", "displayName": "...", "photoURL": "...", "isBot": false, "team": 0, "seat": 0, "cardCount": 7, "calledUno": false, "connected": true, "lastHeartbeat": 1735112000000, "status": "playing" } },
       "gameState": {
         "public": { "...": "shared board state (no secret deck or opponent hands)" },
         "secret": { "...": "SERVER-ONLY deck, discardPile, fullHands (clients blocked by rules)" },
         "playerViews": { "uid1": { "hand": [], "visibleHands": {}, "playableCards": [], "canCatchUids": [] } }
       },
       "lastChat": { "id": "hex", "senderUid": "uid1", "sender": "Name", "text": "GLHF!", "ts": 1735112000000 },
       "lastActivityAt": 1735112000000
     }
     ```

**Server-Authoritative Anti-Cheat**
- `firebase-rules.json` sets `.write: false` globally — only Vercel Serverless Functions using the Firebase Admin SDK can mutate data.
- `lobbies/{code}/gameState/secret` is completely unreadable by browsers (`.read: false`).
- `lobbies/{code}/gameState/playerViews/{uid}` is readable **only** when `auth.uid === $uid`.
- Every `/api/*` request (except `/api/config` and `/api/cron/cleanup`) requires a verified Firebase ID Token (`Authorization: Bearer <token>`).

**Lifecycle Mechanics**
- **`?code=` Auto-Fill:** Both `index.html?code=abc` and `game.html?code=abc` trim, strip non-alphanumeric characters, and uppercase the code automatically.
- **Seamless Reconnection:** Refreshing or reopening `game.html?code=ABC123` recognizes the player's Firebase `uid` and reconnects them to their exact seat and hand.
- **3-Minute Host Failover:** Both pages send heartbeats every ~30 seconds. If the primary host (`hosts[0]`) is silent for **3+ minutes**, the backend promotes the co-host (`hosts[1]`) or a random connected human (never a bot).
- **5-Minute Inactivity Auto-Delete:** Any setting change, join, leave, start, move, or chat updates `lastActivityAt`. Inactive lobbies are purged passively on `GET /api/lobbies` reads **and** via `/api/cron/cleanup`.

---

## 3. Complete File & Folder Structure

```text
NectaPlay/
├── public/
│   ├── index.html              # Hub (Google Sign-In, profile, public lobbies, QR scan, waiting room)
│   └── game.html               # Fullscreen 3D oval table, mini-fans, audio engine, rules, chat
├── api/
│   ├── _lib/
│   │   ├── firebase.js         # Admin SDK init, auth verification, host failover, lobby cleanup
│   │   └── gameEngine.js       # Server-authoritative UNO logic, modes, bots, view builder
│   ├── config.js               # Dynamically serves FIREBASE_PUBLIC_CONFIG to browsers
│   ├── account.js              # GET/POST accounts/{uid} (global displayName & photoURL sync)
│   ├── lobbies.js              # Create, list public, join, settings, teams, bots, co-host, start
│   ├── game.js                 # Sync, play, draw, pass, UNO, Catch, 7-swap, botTurn, timerTick
│   ├── chat.js                 # Ephemeral chat relay overwriting lobbies/{code}/lastChat
│   └── cron/
│       └── cleanup.js          # Scheduled purge of lobbies inactive for 5+ minutes
├── firebase-rules.json         # Strict anti-cheat Firebase Realtime Database rules
├── vercel.json                 # Response headers and Vercel Cron configuration
├── package.json                # Node.js dependency manifest (firebase-admin only)
├── .env.example                # Safe placeholder template for local env vars
├── .gitignore                  # Protects .env* and node_modules from being committed
└── README.md                   # Complete setup, architecture, and deployment guide
```

*(Note: `uno-multiplayer-lab.html` is kept in the repository root as the original graphics/audio prototype reference.)*

---

## 4. How to Create & Configure the Firebase Project

1. Go to the [Firebase Console](https://console.firebase.google.com/) and click **Add project**. Name it (e.g., `nectaplay-game`) and finish creation.
2. **Enable Google Sign-In:**
   - Open **Build → Authentication → Get started**.
   - Select the **Sign-in method** tab → click **Google** → toggle **Enable**, pick a support email, and click **Save**.
3. **Create the Realtime Database:**
   - Open **Build → Realtime Database → Create Database**.
   - Choose your nearest region and start in **Locked mode**.
   - Copy the Database URL (e.g., `https://your-project-default-rtdb.firebaseio.com`).
4. **Paste Strict Security Rules:**
   - Open the **Rules** tab inside Realtime Database.
   - Replace everything with the exact contents of [`firebase-rules.json`](./firebase-rules.json) and click **Publish**.
5. **Add Authorized Domains:**
   - Go to **Authentication → Settings → Authorized domains**.
   - Ensure `localhost` is listed (default). Once deployed to Vercel, also add your live domain (e.g., `nectaplay.vercel.app`).
6. **Get `FIREBASE_PUBLIC_CONFIG` (Web App Config):**
   - Go to **Project settings** (gear icon) → **General** → **Your apps** → click the **Web (`</>`)** icon.
   - Register the app (no Hosting required).
   - Copy the config fields (`apiKey`, `authDomain`, `databaseURL`, `projectId`, `storageBucket`, `messagingSenderId`, `appId`) into a **single-line JSON string** (making sure `databaseURL` is included!).
7. **Get `FIREBASE_SERVICE_ACCOUNT` (Private Key JSON):**
   - Go to **Project settings → Service accounts → Firebase Admin SDK**.
   - Click **Generate new private key** and download the JSON file.
   - Convert it into a **single-line JSON string** for your environment variable (keep it secret — **never** commit this file to GitHub!).

---

## 5. Environment Variables Reference

Zero Firebase credentials, API keys, or project IDs are hardcoded in the repository. Set these environment variables in `.env.local` (local dev) and in **Vercel → Project Settings → Environment Variables** (production):

| Variable | Required | Where Used | Description |
| --- | --- | --- | --- |
| `FIREBASE_PUBLIC_CONFIG` | Yes | `/api/config` (served to browser) | Safe client Firebase Web App config JSON string |
| `FIREBASE_SERVICE_ACCOUNT` | Yes | Server-side `/api/*` only | Firebase Admin SDK service account JSON string |
| `CRON_SECRET` | Recommended | `/api/cron/cleanup` | Random secret checked via `Authorization: Bearer <CRON_SECRET>` |

**Example Formats (Safe Placeholders):**

```env
FIREBASE_PUBLIC_CONFIG={"apiKey":"YOUR_API_KEY","authDomain":"YOUR_PROJECT_ID.firebaseapp.com","databaseURL":"https://YOUR_PROJECT_ID-default-rtdb.firebaseio.com","projectId":"YOUR_PROJECT_ID","storageBucket":"YOUR_PROJECT_ID.firebasestorage.app","messagingSenderId":"YOUR_SENDER_ID","appId":"YOUR_APP_ID"}

FIREBASE_SERVICE_ACCOUNT={"type":"service_account","project_id":"YOUR_PROJECT_ID","private_key_id":"YOUR_KEY_ID","private_key":"-----BEGIN PRIVATE KEY-----\\nYOUR_PRIVATE_KEY\\n-----END PRIVATE KEY-----\\n","client_email":"firebase-adminsdk-xxxxx@YOUR_PROJECT_ID.iam.gserviceaccount.com","client_id":"YOUR_CLIENT_ID","auth_uri":"https://accounts.google.com/o/oauth2/auth","token_uri":"https://oauth2.google.com/token"}

CRON_SECRET=replace-with-a-long-random-secret
```

> **Tip:** Make sure newlines inside `private_key` remain escaped as `\n` when stored on a single line.

---

## 6. How to Run & Test Locally

1. **Install dependencies:**
   ```bash
   npm install
   ```
2. **Install the Vercel CLI** (if not already installed):
   ```bash
   npm install -g vercel
   ```
3. **Create `.env.local`:**
   ```bash
   cp .env.example .env.local
   ```
   Open `.env.local` and paste your real single-line `FIREBASE_PUBLIC_CONFIG`, `FIREBASE_SERVICE_ACCOUNT`, and optional `CRON_SECRET`.
4. **Start the local server:**
   ```bash
   vercel dev
   ```
   Open `http://localhost:3000/` (or `http://localhost:3000/index.html`).
5. **Test Multiplayer:**
   - Sign in with Google in Tab 1 and create a lobby (try adding 1–3 bots!).
   - Open an Incognito window (or another browser) and visit the invite link (`?code=ABC123`) or enter the code manually.
   - Click **Start Game** — both tabs automatically redirect to `game.html?code=ABC123` and lock into fullscreen on tapping **Play (Fullscreen)**.
   - Refresh one tab during a match to verify seamless reconnection back to your exact seat and hand.

---

## 7. How to Deploy to Vercel

1. **Push to GitHub:**
   Ensure `.env.local` is ignored by `.gitignore`, then commit and push:
   ```bash
   git init
   git add .
   git commit -m "Initial commit: NectaPlay multiplayer UNO"
   git remote add origin https://github.com/YOUR_USERNAME/nectaplay.git
   git push -u origin main
   ```
2. **Import into Vercel:**
   - Go to [vercel.com](https://vercel.com/) → **Add New → Project**.
   - Select your GitHub repository.
   - Framework Preset: **Other** (no build command needed).
   - Output Directory: leave default (`public` is automatically served).
3. **Configure Environment Variables:**
   - Expand **Environment Variables** and add `FIREBASE_PUBLIC_CONFIG`, `FIREBASE_SERVICE_ACCOUNT`, and `CRON_SECRET`.
   - Click **Deploy**.
4. **Add Live Domain to Firebase Authorized Domains:**
   - Copy your deployed URL (e.g., `your-nectaplay.vercel.app`).
   - In **Firebase Console → Authentication → Settings → Authorized domains**, add that domain so Google Sign-In works in production.
5. **Verify `/api/cron/cleanup`:**
   - Open **Vercel Dashboard → Project → Settings → Cron Jobs** to confirm `/api/cron/cleanup` is registered.
   - The default schedule in `vercel.json` is `"0 3 * * *"` (compatible with Vercel Hobby plans). **Passive 5-minute cleanup automatically runs on every `GET /api/lobbies` call** regardless of plan.
   - If you are on **Vercel Pro**, you may change the schedule in `vercel.json` to `"*/5 * * * *"` for automated background sweeps every 5 minutes.

---

## 8. Credits & Links

- Made by [**Parthnirgide**](https://basicportfolio1parthnirgide.netlify.app/), **Antigravity**, and **Gemini**.
- Portfolio: https://basicportfolio1parthnirgide.netlify.app/
