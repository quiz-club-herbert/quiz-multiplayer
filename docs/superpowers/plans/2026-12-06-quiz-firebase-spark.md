# Quiz Club Firebase Spark Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the Google Drive backend with shared Google-authenticated Firestore multiplayer on Firebase Spark while preserving local demo mode and never enabling billing.

**Architecture:** Keep `StorageDriver` and `SyncManager`, add a Firebase Auth service and Firestore-backed logical-file driver, and keep match discovery on a small realtime open-match index. Import question packs from validated local JSON files. If Firebase config is absent, the game remains in local demo mode.

**Tech Stack:** TypeScript, Vite, Firebase Web SDK, Cloud Firestore, Firebase Authentication, Vitest.

---

### Task 1: Firebase driver and authentication service

**Files:**
- Create: `src/services/firebase-auth.ts`
- Create: `src/services/firebase-storage.ts`
- Modify: `src/services/storage-driver.ts`
- Modify: `package.json`, `package-lock.json`
- Test: `tests/services/firebase-storage.test.ts`, `tests/services/firebase-auth.test.ts`

- [x] Write unit tests first for path metadata, parent/ancestor queries, read/write, document size rejection, open-match index writes, realtime subscription, auth lifecycle, and readable quota errors.
- [x] Run the focused tests and verify the missing Firebase modules/driver behavior fail for the intended reasons.
- [x] Add the Firebase SDK and implement the smallest injectable Firestore gateway and auth wrapper that pass the tests.
- [x] Re-run the focused tests and type-check.

### Task 2: Efficient shared match discovery

**Files:**
- Modify: `src/services/storage-driver.ts`, `src/services/sync-manager.ts`
- Modify: `src/repositories/questions.ts`, `src/screens/matches.ts`
- Test: `tests/synchronization/sync.test.ts`, `tests/services/firebase-storage.test.ts`

- [x] Add a driver capability for indexed open-match manifests and subscriptions.
- [x] Write tests proving indexed discovery avoids listing snapshots, results, and participants; keep a compatible fallback for the memory/local drivers.
- [x] Implement the capability and subscribe/unsubscribe cleanly from the matches screen.
- [x] Run focused synchronization and driver tests.

### Task 3: App bootstrap, Google sign-in, and local pack import

**Files:**
- Modify: `src/app.ts`, `src/main.ts`
- Modify: `src/screens/home.ts`, `src/screens/admin.ts`
- Remove/retire: `src/screens/drive-setup.ts`, `src/services/google-auth.ts`, `src/services/google-drive.ts`, `src/services/google-picker.ts`
- Test: focused app/screen tests where practical

- [x] Write tests for complete/partial/absent Firebase config and validated JSON imports.
- [x] Implement Firebase mode selection, Google auth UI, sign-out, safe local JSON import, and local simulator fallback.
- [x] Seed the packaged example question packs into Firestore after login, only when missing, so a new Spark project can start a match immediately.
- [x] Remove Drive-only controls and update user-visible language to Firebase/local mode.
- [x] Run focused tests and type-check.

### Task 4: Free-only deployment and setup documentation

**Files:**
- Create: `firestore.rules`, `docs/FIREBASE_SETUP.md`
- Modify: `.env.example`, `.github/workflows/deploy.yml`, `README.md`, `docs/GITHUB_PAGES_SETUP.md`
- Retire: `docs/GOOGLE_DRIVE_SETUP.md`

- [x] Document Firebase Spark setup, Auth/Firestore rules, public web config, GitHub Free/Pages, quotas, and pause-on-quota behavior.
- [x] Make rules require authentication, cap document content below 900 KiB, and deny client deletes.
- [x] Ensure deployment uses only the public Firebase web configuration variables and does not request secrets, billing, trials, paid services, or a card.
- [x] Validate rules and workflow syntax with available local tooling. PyYAML parsed the workflow and static rule guards/delimiters were checked; emulator compilation was attempted but Firebase CLI 15.38.1 requires JDK 21, while this machine has JDK 17.

### Task 5: End-to-end local verification

**Files:** existing application, tests, and deployment configuration

- [x] Run the full Vitest suite (89/89), production build, question-pack validation (2/2), and UI smoke test through ranking with no console errors; responsive assertions cover 390px and 320px widths.
- [x] Fix any regressions and repeat verification; none were found in the final pass.
- [x] Inspect the final diff and confirm no credentials or billing configuration were added; internal planning notes remain untracked and excluded from public commits.
- [ ] Configure Firebase Console and GitHub only through free account flows; stop if either site asks for payment/billing or authentication requires a manual user step.

## Cost guardrails

- Never create or link a billing account, add a payment method, accept a trial, or move to Blaze.
- Use only Firebase Spark and GitHub Free with a public repository.
- Treat GitHub Pages as a static frontend; do not enable paid Actions minutes or third-party metered automation.
- If a free setup path requires billing, leave the feature in local mode and report the exact blocker.
