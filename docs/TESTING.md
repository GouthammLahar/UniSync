# UniSync Testing & Firebase Emulator Guide

## Test Architecture

UniSync separates tests into three layers so unit tests stay fast and isolated while security rules and client-to-backend flows are verified against real Firebase Emulators (never production Firebase):

1. **Unit & Mocked Admin SDK Tests (`npm test`)**
   - `tests/schedule.test.js` — deterministic timetable parsing, busy-window, and common free-slot intersection tests.
   - `tests/security.test.js` — static `firestore.rules` checks plus mocked-DB tests for `/api/groups` (`create`, `join`, `check-code`, `regenerate-code`, `delete`, rate limiting, legacy `CLA-XXXX` normalization), `isAuthError()`, Gmail OAuth signed state, and `/api/reminders/cron` fail-closed `401`.
   - `tests/offline.test.js` — error classification (`AUTH_EXPIRED` vs `NETWORK_OFFLINE`), offline fail-fast checks, and idempotency key generation.
   - Does **not** require Java or Firebase Emulators.

2. **Runtime Firestore Security Rules Tests (`npm run test:rules`)**
   - `tests/firestore.rules.test.js` — uses `@firebase/rules-unit-testing` against the actual `firestore.rules` file inside the local Firebase Firestore Emulator.

3. **Authenticated Client-to-Emulator E2E Tests (`npm run test:e2e`)**
   - `tests/e2e.emulator.test.js` — exercises real Firebase Client SDK (`firebase/auth`, `firebase/firestore`) + Admin SDK API handlers (`/api/groups`, `/api/meetings/create`, `/api/meetings/respond`, `/api/meetings/cancel`) against local Auth (`127.0.0.1:9099`) and Firestore (`127.0.0.1:8080`) emulators.

---

## Prerequisites for Firebase Emulators

- **Node.js** (v18+ / v20+)
- **Firebase CLI** (`firebase --version`)
- **Java Runtime (JDK 11+ or 21+)** — required by the Firestore Emulator:
  ```bash
  # macOS (Homebrew)
  brew install openjdk@21
  ```

---

## Running Emulator Rules & E2E Tests

Run the one-shot emulator wrappers (which start Auth & Firestore emulators, run the tests, and shut down automatically):

```bash
npm run test:rules
npm run test:e2e
```

---

## Local Browser Verification Against Emulators

1. **Terminal 1 — Start Auth & Firestore Emulators:**
   ```bash
   npm run emulators:start
   ```

2. **Terminal 2 — Start Vite Dev Server in Emulator Mode:**
   ```bash
   npm run dev:emulator
   ```
   This sets `VITE_USE_EMULATORS=true` (local dev only; tree-shaken out of production `vite build`), `FIRESTORE_EMULATOR_HOST=127.0.0.1:8080`, and `FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099` so both the browser client and Vite's `/api/*` middleware talk exclusively to the local emulators.

3. Open `http://localhost:5173/` (and Emulator UI at `http://localhost:4000/`).

To stop the emulators or Vite server, press `Ctrl+C` in each terminal.

---

## Workflows That Cannot Run Solely Against Local Emulators

The following integrations depend on external cloud services or OAuth providers and are **not** emulated by Auth/Firestore Emulators:

- **Google OAuth Popup Sign-In (`signInWithPopup`)** in the browser (Auth Emulator uses its own synthetic account picker / email-password flow).
- **Gmail OAuth2 & Email Dispatch** (`/api/auth/gmail/*`, `api/_utils/gmail.js`) — requires Google OAuth consent screen & Gmail REST API.
- **Resend Email Delivery** (`api/_utils/email.js`) — requires `RESEND_API_KEY`.
- **Firebase Cloud Messaging (FCM) Push Delivery** (`fcm.js`, `sendFCMToTokens`) — requires live FCM registration tokens and Google push servers.
- **Google Gemini NLU** (`api/assistant/_nlu.js`) — requires `GEMINI_API_KEY` and external Gemini API access.

---

## Lint & Production Build

```bash
npm run lint
npm run build
```
