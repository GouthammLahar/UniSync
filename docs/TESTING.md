# UniSync Testing & Firebase Emulator Guide

## Test Architecture

UniSync separates tests into two layers so unit tests stay fast and isolated while security rules are verified against the real Firestore Rules engine:

1. **Unit & Mocked Admin SDK Tests (`npm test`)**
   - `tests/schedule.test.js` — deterministic timetable parsing, busy-window, and common free-slot intersection tests.
   - `tests/security.test.js` — static `firestore.rules` checks plus mocked-DB tests for `/api/groups` (`create`, `join`, `check-code`, `regenerate-code`, `delete`, rate limiting, legacy `CLA-XXXX` normalization), `isAuthError()`, Gmail OAuth signed state, and `/api/reminders/cron` fail-closed `401`.
   - Does **not** require Java or Firebase Emulators.

2. **Runtime Firestore Security Rules Tests (`npm run test:rules`)**
   - `tests/firestore.rules.test.js` — uses `@firebase/rules-unit-testing` against the actual `firestore.rules` file inside the local Firebase Firestore Emulator (never connects to production Firebase).

---

## Prerequisites for Firebase Emulators

- **Node.js** (v18+ / v20+)
- **Firebase CLI** (`firebase --version`)
- **Java Runtime (JDK 11+ or 17+)** — required by the Firestore Emulator:
  ```bash
  # macOS (Homebrew)
  brew install openjdk@21
  ```

---

## Running Emulator Security Tests (Recommended)

Run the one-shot emulator wrapper, which starts the Auth & Firestore emulators, executes `tests/firestore.rules.test.js`, and stops the emulators automatically:

```bash
npm run test:rules
```

---

## Manually Starting & Stopping Emulators

Start the Auth (port `9099`), Firestore (port `8080`), and Emulator UI (port `4000`) emulators:

```bash
npm run emulators:start
```

In a second terminal, run the rules test suite against the running emulator (`FIRESTORE_EMULATOR_HOST=127.0.0.1:8080`):

```bash
FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 node --test tests/firestore.rules.test.js
```

To stop the emulators, press `Ctrl+C` in the terminal running `npm run emulators:start`.

---

## Lint & Production Build

```bash
npm run lint
npm run build
```
