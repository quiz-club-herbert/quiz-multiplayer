// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { App } from "../../src/app.js";
import type { MatchManifest, Snapshot } from "../../src/types/index.js";
import { lobbyScreen } from "../../src/screens/lobby.js";

const manifest: MatchManifest = {
  schemaVersion: "1.0.0",
  matchId: "partida_lobby",
  matchType: "individual",
  title: "Quiz com amigos",
  createdBy: "jogador_ana",
  createdAtIso: "2026-12-06T12:00:00.000Z",
  roster: [{ playerId: "jogador_ana", displayName: "Ana", avatarId: "lume" }],
  rounds: [{ roundId: "round_01", theme: { packIds: "all" }, type: "mixed", mode: "normal", difficulty: "mixed", quantity: 1, timeLimitMs: 15000 }],
  snapshotHash: "deadbeef",
  status: "open",
  syncWindowMs: 120000
};

const snapshot: Snapshot = {
  schemaVersion: "1.0.0", matchId: "partida_lobby",
  rounds: [{ roundId: "round_01", mode: "normal", timeLimitMs: 15000, questions: [] }]
};

function makeApp(playerId = "jogador_ana") {
  const cleanups: (() => void)[] = [];
  let publishManifest: ((next: MatchManifest) => void) | null = null;
  const sync = {
    loadParticipants: vi.fn(async () => manifest.roster),
    loadMatchActivity: vi.fn(async () => ({ votes: [], messages: [], reactions: [] })),
    subscribeMatchManifest: vi.fn((_id, listener) => { publishManifest = listener; listener(manifest); return () => undefined; }),
    subscribeMatchFiles: vi.fn(() => () => undefined),
    subscribeMatchActivity: vi.fn((_id, listener) => { listener({ votes: [], messages: [], reactions: [] }); return () => undefined; }),
    voteCategory: vi.fn(async () => undefined),
    sendChat: vi.fn(async () => ({ id: "msg_1", playerId, displayName: "Ana", text: "Olá!", createdAtIso: "2026-12-06T12:00:00.000Z" })),
    sendReaction: vi.fn(async () => undefined),
    startMatch: vi.fn(async (_manifest, _snapshot, roster, startsAtIso) => ({
      ...manifest, roster, status: "in_progress", startsAtIso
    }))
  };
  const app = {
    sync,
    player: { schemaVersion: "1.0.0", playerId, displayName: playerId === "jogador_ana" ? "Ana" : "Bia", avatarId: "lume", createdAt: "2026-12-06T12:00:00.000Z", updatedAt: "2026-12-06T12:00:00.000Z" },
    catalog: { valid: [
      { pack: { packId: "historia", title: "História", category: "historia", questions: [{}, {}, {}] } },
      { pack: { packId: "ciencia", title: "Ciência", category: "ciencia", questions: [{}, {}, {}] } }
    ] },
    sfx: { countdownBeep: vi.fn(), click: vi.fn() },
    particles: { burst: vi.fn() },
    settings: { reduceMotion: false, muted: false, quality: "ultra" },
    navigate: vi.fn(),
    registerScreenCleanup: vi.fn((cleanup: () => void) => cleanups.push(cleanup))
  } as unknown as App;
  return { app, cleanups, sync, publishManifest: (next: MatchManifest) => publishManifest?.(next) };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("lobby da partida", () => {
  it("permite ao anfitrião votar, reagir, conversar e iniciar", async () => {
    const { app, sync } = makeApp();
    const root = document.createElement("main");

    await lobbyScreen(root, app, manifest, snapshot);

    expect(root.textContent).toContain("Votação da categoria");
    expect(root.querySelector("#start-match")).not.toBeNull();
    expect(sync.subscribeMatchManifest).toHaveBeenCalledWith("partida_lobby", expect.any(Function), expect.any(Function));
    expect(sync.loadParticipants).not.toHaveBeenCalled();
    expect(root.textContent).toContain("Ana");
    root.querySelector<HTMLButtonElement>('[data-category="ciencia"]')!.click();
    expect(sync.voteCategory).toHaveBeenCalledWith("partida_lobby", expect.objectContaining({ playerId: "jogador_ana" }), "ciencia");
    root.querySelector<HTMLButtonElement>('[data-reaction="👏"]')!.click();
    expect(sync.sendReaction).toHaveBeenCalledWith("partida_lobby", expect.objectContaining({ playerId: "jogador_ana" }), "👏");
    root.querySelector<HTMLInputElement>("#match-chat-input")!.value = "Olá!";
    root.querySelector<HTMLFormElement>("#match-chat-form")!.requestSubmit();
    await vi.waitFor(() => expect(sync.sendChat).toHaveBeenCalledWith("partida_lobby", expect.objectContaining({ playerId: "jogador_ana" }), "Olá!"));
  });

  it("não oferece controlos de anfitrião a outros participantes", async () => {
    const { app } = makeApp("jogador_bia");
    const root = document.createElement("main");

    await lobbyScreen(root, app, manifest, snapshot);

    expect(root.querySelector("#start-match")).toBeNull();
    expect(root.textContent).toContain("A aguardar o anfitrião");
  });

  it("atualiza participantes diretamente pelo manifesto compartilhado", async () => {
    const { app, publishManifest } = makeApp("jogador_bia");
    const root = document.createElement("main");

    await lobbyScreen(root, app, manifest, snapshot);
    publishManifest({ ...manifest, roster: [
      ...manifest.roster,
      { playerId: "jogador_bia", displayName: "Bia", avatarId: "kiwi" }
    ] });

    expect(root.querySelector("#lobby-player-count")?.textContent).toBe("2 jogadores");
    expect(root.textContent).toContain("Bia");
  });
});
