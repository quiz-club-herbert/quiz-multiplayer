# Quiz Club Durable Live Rooms Implementation Plan

> **Execution:** Inline in this session as explicitly requested by the user. Follow test-first development and keep the existing vanilla TypeScript/Vite, Firebase Spark, and Workers Free setup.

**Goal:** Move live match chat and activity onto one authenticated WebSocket room per match without adding a paid service.

**Architecture:** Firebase Auth and Firestore remain the identity and durable-data layers. The existing Cloudflare Worker verifies Firebase tokens and member/roster access, then routes a one-time ticket to a SQLite-backed Durable Object; the object coordinates presence, votes, reactions, and uncapped-but-rate-limited chat. LocalSim remains the development fallback.

**Tech Stack:** TypeScript, Cloudflare Workers, SQLite Durable Objects, Firebase Admin REST, Vite, Vitest, Wrangler local simulator, Playwright.

---

### Task 1: Worker authorization and one-time room tickets

**Files:**
- Create: `workers/firebase-admin-api/src/room-handler.ts`
- Modify: `workers/firebase-admin-api/src/handler.ts`
- Modify: `workers/firebase-admin-api/src/firebase-admin-service.ts`
- Modify: `workers/firebase-admin-api/src/index.ts`
- Test: `tests/workers/room-worker.test.ts`
- Test: `workers/firebase-admin-api/src/firebase-admin-service.test.ts` (or the existing root Worker service test)

- [ ] Add failing tests for unauthenticated, revoked, mismatched player UID, non-roster, and valid member ticket requests.
- [ ] Run `npm.cmd test -- tests/workers/room-worker.test.ts` and confirm authorization assertions fail because room endpoints are absent.
- [ ] Verify Firebase ID tokens, active membership, password-reset `validAfter`, canonical `jogador_<uid>` identity, and Firestore match roster in the service layer.
- [ ] Add `POST /rooms/:matchId/tickets`; validate Origin, Bearer token, request size, match ID, canonical player ID, and roster before asking the room binding to store a single-use 30-second ticket.
- [ ] Add `GET /rooms/:matchId/connect?ticket=...`; require WebSocket upgrade and route to the same named Durable Object as ticket creation.
- [ ] Re-run the targeted Worker tests and `npm.cmd --prefix workers/firebase-admin-api run check`.

### Task 2: Durable Object state and WebSocket protocol

**Files:**
- Create: `workers/firebase-admin-api/src/quiz-room.ts`
- Modify: `workers/firebase-admin-api/src/index.ts`
- Modify: `workers/firebase-admin-api/wrangler.toml`
- Test: `tests/workers/quiz-room.test.ts`

- [ ] Add failing tests for ticket expiry/reuse, initial snapshot, presence, category-vote replacement, reaction replacement, chat sanitation/rate limiting, and more than ten messages.
- [ ] Run `npm.cmd test -- tests/workers/quiz-room.test.ts` and confirm the expected protocol failures.
- [ ] Implement a SQLite-backed room state with a maximum of 100 stored chat messages, 240-character validation, 1.2-second per-player throttle, and authenticated socket attachments.
- [ ] Broadcast state snapshots and activity changes; clear presence on socket close and safely reject malformed or oversized frames.
- [ ] Add the SQLite Durable Object binding and sequential `new_sqlite_classes` migration without changing Worker name, existing secrets, or log settings.
- [ ] Re-run targeted tests and Worker type-check.

### Task 3: Frontend room client and stable player identity

**Files:**
- Create: `src/services/live-room-client.ts`
- Modify: `src/app.ts`
- Modify: `src/main.ts`
- Modify: `src/services/firebase-config.ts`
- Modify: `src/vite-env.d.ts`
- Modify: `src/services/sync-manager.ts`
- Modify: `src/screens/lobby.ts`
- Modify: `src/screens/game.ts`
- Modify: `.env.example`
- Test: `tests/services/live-room-client.test.ts`
- Test: relevant `tests/screens/lobby-lifecycle.test.ts` and `tests/screens/game-lifecycle.test.ts`

- [ ] Add failing tests for ticket acquisition, initial state delivery, chat acknowledgement, rejection feedback, reconnection, and UID-based player IDs.
- [ ] Run targeted tests and confirm missing live-room behavior.
- [ ] Add a room client using the existing Worker URL and Firebase ID token provider; maintain one socket per match, retry with bounded exponential backoff, and expose connection status.
- [ ] Delegate Firebase-mode vote/reaction/chat state to the room client; keep LocalSim behavior in memory and leave Firestore manifest/results unchanged.
- [ ] Bind Firebase profiles to `jogador_<uid>` before entering multiplayer, preserve display name/avatar, and remove the ten-message total ceiling while retaining server sanitation/throttle.
- [ ] Re-run targeted tests and root type-check.

### Task 4: Verification, docs, and zero-cost release

**Files:**
- Modify: `docs/ARCHITECTURE.md`
- Modify: `docs/FIREBASE_SETUP.md`
- Modify: `README.md`
- Modify: `progress.md`
- Modify: `.github/workflows/deploy.yml` only if a new public Vite variable is required

- [ ] Run `npm.cmd test`, `npm.cmd run build`, `npm.cmd run validate:questions`, `npm.cmd run smoke:ui`, and Worker type-check.
- [ ] Run Wrangler local preview with SQLite Durable Objects; verify two clients share chat/votes/reactions and that reconnect restores the snapshot.
- [ ] Inspect browser screenshots and console output for the lobby/game flow.
- [ ] Run `npx.cmd wrangler deploy --dry-run` from the Worker directory; do not upgrade plans or enable observability.
- [ ] Deploy the Worker only if the existing account is authenticated and remains Workers Free; publish Pages only through the already configured GitHub workflow, then verify both endpoints.
- [ ] Review the final diff and `git status`; do not include `.env`, service-account JSON, Wrangler credentials, generated builds, or existing unrelated untracked files.
