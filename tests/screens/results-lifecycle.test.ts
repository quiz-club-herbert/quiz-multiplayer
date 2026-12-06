// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { App } from "../../src/app.js";
import type { MatchManifest } from "../../src/types/index.js";
import { resultsScreen } from "../../src/screens/results.js";

function makeManifest(syncWindowMs = 30000): MatchManifest {
  return {
    schemaVersion: "1.0.0",
    matchId: "partida_resultados",
    matchType: "individual",
    title: "Partida de teste",
    createdBy: "jogador_1",
    createdAtIso: "2026-12-06T00:00:00.000Z",
    roster: [{ playerId: "jogador_1", displayName: "Ana", avatarId: "lume" }],
    rounds: [],
    snapshotHash: "hash",
    status: "in_progress",
    syncWindowMs
  };
}

function makeApp(provisional = true) {
  const cleanups: (() => void)[] = [];
  const manifest = makeManifest();
  const snapshot = { rounds: [] };
  const sync = {
    loadMatch: vi.fn(async () => ({ manifest, snapshot })),
    consolidate: vi.fn(async () => ({
      ranking: [], teams: [], provisional,
      pendingPlayers: provisional ? ["jogador_2"] : []
    }))
  };
  const app = {
    sync,
    player: null,
    sfx: { victory: vi.fn() },
    particles: { confetti: vi.fn() },
    navigate: vi.fn(),
    registerScreenCleanup: vi.fn((cleanup: () => void) => cleanups.push(cleanup))
  } as unknown as App;
  return { app, cleanups, manifest, sync };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("results screen polling lifecycle", () => {
  it("polls only through the sync window and then explains that manual refresh remains available", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-06T10:00:00.000Z"));
    const { app, sync } = makeApp(true);
    const root = document.createElement("div");

    await resultsScreen(root, app, "partida_resultados");
    expect(sync.loadMatch).toHaveBeenCalledTimes(1);
    expect(sync.consolidate).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(15000);
    expect(sync.loadMatch).toHaveBeenCalledTimes(1);
    expect(sync.consolidate).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(15000);
    expect(sync.consolidate).toHaveBeenCalledTimes(2);
    expect(root.textContent).toContain("Atualização automática pausada");
    expect(root.querySelector(".polling-paused")?.textContent).toContain("Usa Atualizar");

    root.querySelectorAll("button")[1].click();
    expect(sync.consolidate).toHaveBeenCalledTimes(3);

    await vi.advanceTimersByTimeAsync(60000);
    expect(sync.consolidate).toHaveBeenCalledTimes(3);
  });

  it("shows a readable error when manual consolidation fails", async () => {
    vi.useFakeTimers();
    const { app, sync } = makeApp(true);
    const root = document.createElement("div");

    await resultsScreen(root, app, "partida_resultados");
    sync.consolidate.mockRejectedValueOnce(new Error("falha de rede"));
    root.querySelectorAll("button")[1].click();
    await Promise.resolve();
    await Promise.resolve();

    expect(root.textContent).toContain("Não foi possível atualizar");
    expect(root.textContent).toContain("falha de rede");
  });

  it("stops automatic polling when a manual refresh finds a definitive ranking", async () => {
    vi.useFakeTimers();
    const { app, sync } = makeApp(true);
    const root = document.createElement("div");

    await resultsScreen(root, app, "partida_resultados");
    sync.consolidate.mockResolvedValueOnce({
      ranking: [], teams: [], provisional: false, pendingPlayers: []
    });
    root.querySelectorAll("button")[1].click();
    await Promise.resolve();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(15000);

    expect(sync.consolidate).toHaveBeenCalledTimes(2);
  });

  it("clears its timer when the user leaves the results screen", async () => {
    vi.useFakeTimers();
    const { app, cleanups, sync } = makeApp(true);
    const root = document.createElement("div");

    await resultsScreen(root, app, "partida_resultados");
    expect(cleanups).toHaveLength(1);
    cleanups[0]();
    await vi.advanceTimersByTimeAsync(60000);

    expect(sync.loadMatch).toHaveBeenCalledTimes(1);
    expect(sync.consolidate).toHaveBeenCalledTimes(1);
  });

  it("does not start a timer when the ranking is already definitive", async () => {
    vi.useFakeTimers();
    const { app, cleanups, sync } = makeApp(false);
    const root = document.createElement("div");

    await resultsScreen(root, app, "partida_resultados");
    expect(cleanups).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60000);

    expect(sync.loadMatch).toHaveBeenCalledTimes(1);
    expect(sync.consolidate).toHaveBeenCalledTimes(1);
  });
});
