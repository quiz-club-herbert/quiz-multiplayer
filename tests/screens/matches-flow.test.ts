// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { App } from "../../src/app.js";
import type { Catalog } from "../../src/repositories/questions.js";
import type { MatchManifest, Snapshot } from "../../src/types/index.js";
import { matchesScreen } from "../../src/screens/matches.js";

const pack = JSON.parse(readFileSync("public/packs/mitologia_deuses_gregos.json", "utf-8"));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("criação de uma partida", () => {
  it("publica um lobby com desempate reservado e leva o anfitrião para a sala", async () => {
    vi.useFakeTimers();
    const catalog = {
      valid: [{ pack, sourceFile: "mitologia.json", validation: { ok: true, file: "", errors: [], warnings: [] } }],
      invalid: [], conflicts: []
    } as Catalog;
    const state: { published?: { manifest: MatchManifest; snapshot: Snapshot }; lobbyRoot?: HTMLElement } = {};
    const sync = {
      listOpenMatches: vi.fn(async () => []),
      subscribeOpenMatches: vi.fn(() => null),
      publishMatch: vi.fn(async (manifest: MatchManifest, snapshot: Snapshot) => { state.published = { manifest, snapshot }; }),
      loadMatch: vi.fn(async () => state.published ?? null),
      loadParticipants: vi.fn(async () => state.published?.manifest.roster ?? []),
      loadMatchActivity: vi.fn(async () => ({ votes: [], messages: [], reactions: [] })),
      subscribeMatchFiles: vi.fn(() => null),
      subscribeMatchActivity: vi.fn(() => null)
    };
    const app = {
      refreshCatalog: vi.fn(async () => catalog),
      registerScreenCleanup: vi.fn(),
      navigate: vi.fn(async (render: (root: HTMLElement, app: App) => void | Promise<void>) => {
        state.lobbyRoot = document.createElement("main");
        await render(state.lobbyRoot, app as unknown as App);
      }),
      sync,
      catalog,
      player: { schemaVersion: "1.0.0", playerId: "jogador_host", displayName: "Host", avatarId: "lume", createdAt: "2026-12-06T12:00:00.000Z", updatedAt: "2026-12-06T12:00:00.000Z" },
      sfx: { click: vi.fn(), countdownBeep: vi.fn() },
      particles: { burst: vi.fn() },
      settings: { reduceMotion: false, muted: false, quality: "ultra" }
    } as unknown as App;
    const root = document.createElement("main");

    await matchesScreen(root, app);
    [...root.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.includes("Publicar partida"))?.click();
    await vi.waitFor(() => expect(sync.publishMatch).toHaveBeenCalledOnce());
    await Promise.resolve();

    expect(state.published?.manifest.tiebreakerRoundId).toBe("round_03");
    expect(state.published?.manifest.rounds).toHaveLength(3);
    expect(state.published?.snapshot.rounds.at(-1)?.timeLimitMs).toBe(5000);
    expect(app.navigate).toHaveBeenCalledOnce();
    expect(state.lobbyRoot?.textContent).toContain("Votação da categoria");
  });
});
