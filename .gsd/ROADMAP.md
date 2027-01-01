# UniSync — Prioritized Product & Engineering Roadmap

> Prioritized according to: Security → Data Loss & Authorization → Reliability & Compatibility → UX → Performance → Scalability → New Product Features.
> Goal: Evolve UniSync from an LPU-focused launch into a reliable, university-independent student coordination SaaS while preserving Firebase + Vercel Hobby (12-function limit).

---

## P0 — Launch Readiness & Deployment Blockers

### 1. Coordinated Production Rules & Environment Rollout
- **Problem:** Hardened `firestore.rules` (server-only `meetings`, `notifications`, `groupCodes`, `groupRateLimits`, `groups` creation, and `users` schema checks) must be deployed alongside the new `/api/groups` and `/api/meetings/*` endpoints.
- **User impact:** Prevents client-side permission errors on stale clients and closes squad/notification/meeting security gaps in production.
- **Priority:** P0 (Critical Security)
- **Proposed solution:** Verify all required Vercel environment variables (`CRON_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `NEXT_PUBLIC_APP_URL`, `FIREBASE_ADMIN_*`, `GEMINI_API_KEY`), deploy `firestore.rules` with user approval, and deploy Vercel production build.
- **Dependencies:** Explicit user approval for production Firebase rules & Vercel deployment.
- **Acceptance criteria:** `firestore.rules` live in `unisynclive`; unauthenticated `/api/*` calls return `401`; smoke test create/join/regenerate/delete squad and meeting create/RSVP/cancel in production.
- **Verification status:** Unit tested (`tests/security.test.js` 13/13); pending production deployment approval.

---

## P1 — Reliability, Data Integrity & Testing

### 2. Firebase Emulator Integration for Security Rules & E2E Tests
- **Problem:** `firebase.json` has no `emulators` configuration; `firestore.rules` is currently verified via static regex assertions rather than runtime rules evaluation.
- **User impact:** Catches subtle Firestore rule regressions (e.g., legacy document shapes, cross-collection `get()`/`exists()` checks) before production deploy.
- **Priority:** P1 (Authorization & Reliability)
- **Proposed solution:** Add `emulators.firestore` to `firebase.json` and an optional emulator test suite (`@firebase/rules-unit-testing`) covering `users`, `groups`, `members`, `schedules`, `messages`, `meetings`, `notifications`, and `fcmTokens`.
- **Dependencies:** Local Java runtime & `firebase-tools`.
- **Acceptance criteria:** Automated emulator tests pass for both positive member flows and negative unauthorized access/mutation cases.
- **Verification status:** Not yet started.

### 3. Offline / Poor-Network & Conflict Handling
- **Problem:** Campus Wi-Fi/cellular connections drop frequently; failed Firestore/API mutations need consistent retry/recovery feedback without leaving partial UI state.
- **User impact:** Prevents lost timetable edits, missed squad messages, and confusing silent errors.
- **Priority:** P1 (Reliability)
- **Proposed solution:** Add explicit offline banner detection (`navigator.onLine`), optimistic/disabled button states during in-flight `/api/*` calls, and clear retry actions.
- **Dependencies:** None.
- **Acceptance criteria:** Disconnecting network in Chrome DevTools shows offline indicator and disables/recovers mutation buttons cleanly.
- **Verification status:** Not yet started.

---

## P2 — Performance & Mobile UX

### 4. Dynamic Code-Splitting for SheetJS (`xlsx`) & Heavy Modules
- **Problem:** `vite build` currently emits a `946.89 kB` main JS bundle (`>500 kB` Rollup warning), largely because `xlsx` is statically imported in `timetable-parser.js` even for users who never open the upload view.
- **User impact:** Significantly faster initial page load and lower mobile data usage on first visit.
- **Priority:** P2 (Performance)
- **Proposed solution:** Lazy-load `xlsx` via `await import('xlsx')` inside the Excel file upload handler, and code-split secondary views (`meetings.js`, `assistant.js`) if beneficial.
- **Dependencies:** None.
- **Acceptance criteria:** `dist/assets/main-*.js` drops below `500 kB`; Excel timetable upload still parses `.xlsx` files identically.
- **Verification status:** Not yet started.

### 5. Universal Ingestion Preview & Landing Polish
- **Problem:** In the landing page's Universal Ingestion preview card, the `Excel Parse` / `Manual Edit` preview pills are static and do not toggle preview state when clicked.
- **User impact:** Improves interactive polish and clarity of the landing page demo.
- **Priority:** P2 (UX)
- **Proposed solution:** Wire lightweight click handlers on the preview card pills to toggle between Excel parse preview and manual edit preview.
- **Dependencies:** None.
- **Acceptance criteria:** Clicking `Excel Parse` / `Manual Edit` updates active pill and preview content with keyboard accessibility.
- **Verification status:** Observed in browser verification; not yet implemented.

---

## P3 — Scalability (University-Independent SaaS)

### 6. Institution-Agnostic Timetable & Timezone Configuration
- **Problem:** Assistant defaults to `Asia/Kolkata` (`IST`) and `api/reminders/cron.js` hardcodes IST (`UTC+5:30`) offset math when checking meeting reminder windows; `timetable-parser.js` is tuned primarily for LPU Excel layouts.
- **User impact:** Enables students at any university globally to use UniSync accurately across timezones and varied timetable formats.
- **Priority:** P3 (Scalability)
- **Proposed solution:** Store optional `timezone` (IANA string, e.g., `Intl.DateTimeFormat().resolvedOptions().timeZone`) on meetings/users so `cron.js` computes UTC timestamps using IANA timezone offsets instead of hardcoded `-5h30m`; add institution-configurable parser profiles (CSV/ICS/Excel column mapping + `.ics` calendar import).
- **Dependencies:** Backward-compatible default (`Asia/Kolkata`) for existing meetings without `timezone`.
- **Acceptance criteria:** Meetings created in non-IST timezones trigger reminders at the correct local time; `.ics` and generic CSV/Excel imports work alongside LPU Excel sheets.
- **Verification status:** Not yet started.

### 7. Multi-University Tenant Metadata & Academic Calendars
- **Problem:** Squads and users have no optional `institution` / `campus` / `semester` metadata for future campus-wide discovery or term rollovers.
- **User impact:** Supports multi-campus growth and clean semester transitions without mixing university data.
- **Priority:** P3 (Scalability)
- **Proposed solution:** Add optional `institutionId` / `timezone` fields to `groups` and `users` (non-authoritative, backward-compatible) and semester archive/reset workflows for timetables.
- **Dependencies:** Item 6 (Timezone & generic import).
- **Acceptance criteria:** Existing LPU squads continue working unchanged; new squads can specify institution/timezone.
- **Verification status:** Not yet started.

---

## P4 — Product Maturity & Monitoring

### 8. Privacy-Safe Error Monitoring & Operational Runbooks
- **Problem:** Serverless errors are only logged to `console.error` in Vercel logs; no structured health check or alerting exists for cron failures or quota exhaustion.
- **User impact:** Faster detection and resolution of production outages.
- **Priority:** P4 (Launch Maturity)
- **Proposed solution:** Document deployment, rollback, and cron-monitoring procedures; add structured error logging (without PII/tokens) across `api/*`.
- **Dependencies:** None.
- **Acceptance criteria:** Runbook documented; zero PII/secrets in serverless logs.
- **Verification status:** Not yet started.
