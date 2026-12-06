// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { resultsScreen } from "../../src/screens/results.js";
import type { App } from "../../src/app.js";
import type { MatchManifest, RankedEntry, Snapshot } from "../../src/types/index.js";

const baseManifest: MatchManifest = {
  schemaVersion: "1.0.0", matchId: "partida_final", matchType: "individual",
  title: "Quiz final", createdBy: "jogador_ana", createdAtIso: "2026-12-06T12:00:00.000Z",
  roster: [
    { playerId: "jogador_ana", displayName: "Ana", avatarId: "lume" },
    { playerId: "jogador_bia", displayName: "Bia", avatarId: "kiwi" }
  ],
  rounds: [
    { roundId: "round_01", theme: { packIds: "all" }, type: "mixed", mode: "normal", difficulty: "mixed", quantity: 1, timeLimitMs: 15000 },
    { roundId: "round_02", theme: { packIds: "all" }, type: "mixed", mode: "normal", difficulty: "mixed", quantity: 3, timeLimitMs: 5000 }
  ],
  snapshotHash: "deadbeef", status: "in_progress", syncWindowMs: 120000,
  tiebreakerRoundId: "round_02", tiebreakerActive: false
};
const snapshot: Snapshot = { schemaVersion: "1.0.0", matchId: "partida_final", rounds: [] };
const tiedRanking: RankedEntry[] = [
  { playerId: "jogador_ana", points: 2, correctCount: 2, fastestCorrectMs: 500, position: 1 },
  { playerId: "jogador_bia", points: 2, correctCount: 2, fastestCorrectMs: 500, position: 2 }
];

function makeApp() {
  const state: { manifest: MatchManifest; published: MatchManifest[] } = { manifest: baseManifest, published: [] };
  const sync = {
    loadMatch: vi.fn(async () => ({ manifest: state.manifest, snapshot })),
    loadResults: vi.fn(async () => []),
    consolidate: vi.fn(async () => ({ ranking: tiedRanking, teams: [], provisional: false, pendingPlayers: [] })),
    subscribeResults: vi.fn(() => null),
    subscribeMatchFiles: vi.fn(() => null),
    activateTiebreaker: vi.fn(async (manifest: MatchManifest) => { state.manifest = { ...manifest, tiebreakerActive: true }; return state.manifest; }),
    publishMatch: vi.fn(async (manifest: MatchManifest) => { state.published.push(manifest); state.manifest = manifest; }),
    listOpenMatches: vi.fn(async () => [])
  };
  const app = {
    sync,
    player: { playerId: "jogador_ana", displayName: "Ana", avatarId: "lume" },
    sfx: { victory: vi.fn() }, particles: { confetti: vi.fn() },
    navigate: vi.fn(async () => undefined),
    registerScreenCleanup: vi.fn()
  } as unknown as App;
  return { app, state, sync };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("resultado, desempate e revanche", () => {
  it("oferece rodada rápida quando o primeiro lugar está realmente empatado", async () => {
    const { app, sync, state } = makeApp();
    const root = document.createElement("main");

    await resultsScreen(root, app, "partida_final");
    const button = [...root.querySelectorAll<HTMLButtonElement>("button")]
      .find((item) => /desempate/i.test(item.textContent ?? ""));
    expect(button).toBeTruthy();
    button!.click();
    await vi.waitFor(() => expect(sync.activateTiebreaker).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(app.navigate).toHaveBeenCalledOnce());

    expect(state.manifest.tiebreakerActive).toBe(true);
    expect(app.navigate).toHaveBeenCalledOnce();
  });

  it("oferece uma revanche que mantém os participantes e cria uma partida nova", async () => {
    const { app, sync, state } = makeApp();
    const root = document.createElement("main");

    await resultsScreen(root, app, "partida_final");
    const button = [...root.querySelectorAll<HTMLButtonElement>("button")]
      .find((item) => /revanche/i.test(item.textContent ?? ""));
    expect(button).toBeTruthy();
    button!.click();
    await vi.waitFor(() => expect(sync.publishMatch).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(app.navigate).toHaveBeenCalledOnce());

    expect(state.published[0].matchId).not.toBe("partida_final");
    expect(state.published[0].roster).toEqual(baseManifest.roster);
    expect(app.navigate).toHaveBeenCalledOnce();
  });
});
