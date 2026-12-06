# Quiz Club Live Match Features Implementation Plan

> **For agentic workers:** Execute inline in this session, one task at a time. Keep changes in the existing vanilla TypeScript/Vite and Firestore `files` architecture.

**Goal:** Add a pre-game lobby and polished shared match interactions without introducing any paid service or billing path.

**Architecture:** Add validated activity events and realtime descendant subscriptions to the existing storage protocol. Route match creation and joining through a lobby; persist host start and optional tiebreaker state in the match manifest. Keep rendering, sound, reactions, and position animations in DOM/CSS, and synchronize only bounded activity and result documents.

**Tech Stack:** TypeScript, Vite, Firebase Firestore Web SDK, Firestore Rules Unit Testing, Vitest, Playwright.

---

### Task 1: Activity and realtime storage protocol

**Files:** `src/types/index.ts`, `src/services/storage-driver.ts`, `src/services/firebase-storage.ts`, `src/services/sync-manager.ts`, `tests/synchronization/sync.test.ts`, `tests/services/firebase-storage.test.ts` (create if absent).

- [x] Write failing tests for descendant subscriptions, validated per-player votes/reactions, unique bounded chat messages, rate/length validation, and match manifest start/tiebreaker fields.
- [x] Run only the targeted test files and confirm the new cases fail because the protocol is absent.
- [x] Add optional `subscribeDescendants`, match activity types, parse/validation helpers, `sendChat`, `voteCategory`, `sendReaction`, `subscribeMatchActivity`, `subscribeResults`, `startMatch`, `activateTiebreaker`, and `createRematch` methods.
- [x] Implement Firestore subscription with `ancestors array-contains`; implement memory subscription notifications. Keep LocalSim on screen-level polling fallback.
- [x] Re-run target tests and inspect Firestore rule path compatibility for `partidas/{matchId}/atividade/**`.

### Task 2: Lobby, category vote, start countdown, and connection status

**Files:** `src/screens/matches.ts`, new `src/screens/lobby.ts`, `src/repositories/matches.ts`, `src/types/index.ts`, `src/components/ui.ts`, `src/audio/sfx.ts`, `src/styles/main.css`, `tests/screens/matches-lifecycle.test.ts`.

- [x] Add tests showing create/join routes to the lobby, votes are unique per player, only the host control is offered, and countdown starts from shared `startsAtIso`.
- [x] Confirm the new tests fail.
- [x] Add the lobby with roster, category vote totals, bounded chat/reaction controls, host start action, and a live/offline/reconnecting status chip.
- [x] Save the winning vote to the configured open-theme rounds, publish the snapshot before the changed manifest, and use one shared three-second start time.
- [x] Add countdown chimes through `App.sfx`, using the existing mute preference and reduced-motion behavior.
- [x] Re-run target tests and verify LocalSim fallback uses a low-frequency interval.

### Task 3: Live game HUD, feedback, activity, and reconnect

**Files:** `src/screens/game.ts`, `src/services/sync-manager.ts`, `src/components/ui.ts`, `src/styles/main.css`, `src/audio/sfx.ts`, `tests/screens/game-lifecycle.test.ts` (create).

- [x] Add failing tests for correct/wrong explanation visibility, live ranking refresh/position movement, message limit and rate limit, reaction expiry, and reconnect status.
- [x] Confirm the new tests fail.
- [x] Build a two-column game layout with a compact live ranking and a collapsible activity panel; keep all current answer keyboard/touch controls.
- [x] Subscribe to match results and activity, render only the last 40 chat messages, clear reactions after five seconds, and animate rank delta without syncing cosmetic state.
- [x] Add browser online/offline and visibility handling; on online, reload results/activity and retry local pending result writes.
- [x] Re-run target tests and check responsive mobile layout.

### Task 4: Optional tiebreaker and rematch

**Files:** `src/types/index.ts`, `src/core/game-engine.ts`, `src/repositories/matches.ts`, `src/services/sync-manager.ts`, `src/screens/results.ts`, `src/screens/game.ts`, `src/screens/lobby.ts`, `tests/multiplayer/match-flow.test.ts`, `tests/scoring/scoring.test.ts`, `tests/screens/results-lifecycle.test.ts`.

- [x] Add failing tests for hidden reserved tiebreak rounds, one-time host activation only on a tied final first place, resume into the tiebreaker, and a new match ID/clean result set for rematch.
- [x] Confirm the new tests fail.
- [x] Reserve three five-second questions in each snapshot while excluding them from normal play and totals until activated.
- [x] Add a host action on definitive tied results; update the manifest and let participants already on the results screen transition into the reserved round.
- [x] Add a rematch action that republishes a fresh manifest/snapshot with the prior roster/settings and a new open lobby.
- [x] Re-run tests for full normal flow, tiebreak flow, and rematch flow.

### Task 5: Styling, accessibility, verification, and release

**Files:** `src/styles/main.css`, `scripts/smoke-ui.mjs`, `progress.md`, `README.md`, all affected tests.

- [x] Add reduced-motion CSS for countdown, rank movement, reactions, chat entrance, and lobby changes.
- [x] Update smoke automation to vote, start, answer, inspect live score, use chat/reactions, finish, and rematch in local simulation.
- [x] Run targeted tests, full `npm test`, question validation, builds, and Playwright smoke; visually inspect desktop and mobile screenshots and browser errors. Local Firestore emulator testing needs Java 21; GitHub Actions provisions Java 21 and runs rules tests before deployment.
- [x] Update the README and progress notes with the live lobby behavior, write bounds, and no-new-paid-service architecture.
- [x] Review the diff for secrets/generated files, commit only the implementation, tests, and these two design artifacts, push `main`, and confirm the GitHub Pages workflow deployment (`6184258`; workflow `47699723082` passed).
