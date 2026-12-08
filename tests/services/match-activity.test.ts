import { describe, expect, it, vi } from "vitest";
import { MemoryStorageDriver } from "../../src/services/storage-driver.js";
import { SyncManager } from "../../src/services/sync-manager.js";

const player = { playerId: "jogador_ana", displayName: "Ana" };

describe("atividade sincronizada da partida", () => {
  it("mantém o voto e a reação separados por jogador", async () => {
    const sync = new SyncManager(new MemoryStorageDriver());

    await sync.voteCategory("partida_teste", player, "historia");
    await sync.sendReaction("partida_teste", player, "👏");
    await sync.voteCategory("partida_teste", { playerId: "jogador_bia", displayName: "Bia" }, "ciencia");

    const activity = await sync.loadMatchActivity("partida_teste");
    expect(activity.votes.map((vote) => [vote.playerId, vote.categoryId])).toEqual([
      ["jogador_ana", "historia"], ["jogador_bia", "ciencia"]
    ]);
    expect(activity.reactions).toHaveLength(1);
    expect(activity.reactions[0]).toMatchObject({ playerId: "jogador_ana", emoji: "👏" });
  });

  it("valida o texto, limita a 240 caracteres e impede spam local", async () => {
    const sync = new SyncManager(new MemoryStorageDriver());
    await expect(sync.sendChat("partida_teste", player, "   ")).rejects.toThrow(/vazia/i);
    await expect(sync.sendChat("partida_teste", player, "x".repeat(241))).rejects.toThrow(/240/);
    await sync.sendChat("partida_teste", player, "Boa sorte!");
    await expect(sync.sendChat("partida_teste", player, "Vamos!")).rejects.toThrow(/aguarda/i);
    expect((await sync.loadMatchActivity("partida_teste")).messages).toHaveLength(1);
  });

  it("publica mensagens com IDs distintos e devolve as 40 mais recentes", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-06T12:00:00.000Z"));
    const sync = new SyncManager(new MemoryStorageDriver());

    for (let index = 0; index < 42; index++) {
      const sender = { playerId: `jogador_${index % 5}`, displayName: `Jogador ${index % 5}` };
      await sync.sendChat("partida_teste", sender, `Mensagem ${index}`);
      vi.advanceTimersByTime(1600);
    }

    const activity = await sync.loadMatchActivity("partida_teste");
    expect(activity.messages).toHaveLength(40);
    expect(activity.messages[0].text).toBe("Mensagem 2");
    expect(activity.messages.at(-1)?.text).toBe("Mensagem 41");
    vi.useRealTimers();
  });

  it("não impõe um teto de dez mensagens por jogador no simulador", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-06T12:00:00.000Z"));
    const sync = new SyncManager(new MemoryStorageDriver());
    const sender = { playerId: "jogador_ana", displayName: "Ana" };

    for (let index = 0; index < 12; index++) {
      await sync.sendChat("partida_teste", sender, `Mensagem ${index}`);
      vi.advanceTimersByTime(1300);
    }

    expect((await sync.loadMatchActivity("partida_teste")).messages).toHaveLength(12);
    vi.useRealTimers();
  });

  it("delega atividade para a sala ao vivo quando configurada", async () => {
    const player = { playerId: "jogador_ana", displayName: "Ana" };
    const liveRoom = {
      loadActivity: vi.fn(async () => ({ votes: [], messages: [], reactions: [], onlinePlayers: [] })),
      subscribeActivity: vi.fn(() => () => undefined),
      voteCategory: vi.fn(async () => undefined),
      sendReaction: vi.fn(async () => undefined),
      sendPowerUse: vi.fn(async () => "b"),
      sendChat: vi.fn(async () => ({ id: "m1", ...player, text: "oi", createdAtIso: new Date().toISOString() })),
      publishResult: vi.fn(async () => ({ responseOrder: null, nextQuestionInMs: null })),
      syncResult: vi.fn(async () => undefined),
      retryConnection: vi.fn(),
      joinMatch: vi.fn(async () => ({ matchId: "partida_teste" } as never)),
      startMatch: vi.fn(async () => ({ matchId: "partida_teste" } as never)),
      advanceRound: vi.fn(async () => ({ matchId: "partida_teste" } as never)),
      activateTiebreaker: vi.fn(async () => ({ matchId: "partida_teste" } as never))
    };
    const sync = new SyncManager(new MemoryStorageDriver(), liveRoom);
    const listener = vi.fn();
    const onError = vi.fn();
    const onStatus = vi.fn();

    await sync.loadMatchActivity("partida_teste", player);
    sync.subscribeMatchActivity("partida_teste", listener, onError, player, onStatus);
    await sync.voteCategory("partida_teste", player, "Ciência");
    await sync.sendReaction("partida_teste", player, "👏");
    await sync.sendChat("partida_teste", player, "oi");

    expect(liveRoom.loadActivity).toHaveBeenCalledWith("partida_teste", player);
    expect(liveRoom.subscribeActivity).toHaveBeenCalledWith("partida_teste", player, listener, onError, onStatus);
    expect(liveRoom.voteCategory).toHaveBeenCalledWith("partida_teste", player, "Ciência");
    expect(liveRoom.sendReaction).toHaveBeenCalledWith("partida_teste", player, "👏");
    expect(liveRoom.sendChat).toHaveBeenCalledWith("partida_teste", player, "oi");
  });

  it("delegates roster, start, and tiebreaker mutations to the authenticated room service", async () => {
    const manifest = {
      schemaVersion: "1.0.0", matchId: "partida_teste", matchType: "individual",
      title: "Teste", createdBy: player.playerId, createdAtIso: "2026-12-06T12:00:00.000Z",
      roster: [player], rounds: [], snapshotHash: "hash", status: "in_progress", syncWindowMs: 120000,
      activeRoundIndex: 0,
      tiebreakerRoundId: "round_02", tiebreakerActive: false
    } as never;
    const snapshot = { schemaVersion: "1.0.0", matchId: "partida_teste", rounds: [] } as never;
    const advanceRounds = [
      { roundId: "round_01", theme: { packIds: ["p"] }, type: "mixed", mode: "normal", difficulty: "mixed", quantity: 1, timeLimitMs: 15000 },
      { roundId: "round_02", theme: { packIds: ["p"] }, type: "mixed", mode: "normal", difficulty: "mixed", quantity: 1, timeLimitMs: 15000 }
    ] as never;
    const advanceSnapshot = {
      schemaVersion: "1.0.0", matchId: "partida_teste",
      rounds: [{ roundId: "round_01", mode: "normal", timeLimitMs: 15000, questions: [] },
        { roundId: "round_02", mode: "normal", timeLimitMs: 15000, questions: [] }]
    } as never;
    const participant = {
      schemaVersion: "1.0.0", ...player, avatarId: "lume",
      createdAt: "2026-12-06T12:00:00.000Z", updatedAt: "2026-12-06T12:00:00.000Z"
    } as never;
    const liveRoom = {
      loadActivity: vi.fn(async () => ({ votes: [], messages: [], reactions: [], onlinePlayers: [] })),
      subscribeActivity: vi.fn(() => () => undefined),
      voteCategory: vi.fn(async () => undefined),
      sendReaction: vi.fn(async () => undefined),
      sendPowerUse: vi.fn(async () => "b"),
      sendChat: vi.fn(async () => ({ id: "m1", ...player, text: "oi", createdAtIso: new Date().toISOString() })),
      publishResult: vi.fn(async () => ({ responseOrder: null, nextQuestionInMs: null })),
      syncResult: vi.fn(async () => undefined),
      retryConnection: vi.fn(),
      joinMatch: vi.fn(async () => manifest),
      startMatch: vi.fn(async () => manifest),
      advanceRound: vi.fn(async () => manifest),
      activateTiebreaker: vi.fn(async () => manifest)
    };
    const sync = new SyncManager(new MemoryStorageDriver(), liveRoom);

    await sync.joinMatch(manifest, participant);
    await sync.startMatch(manifest, snapshot, [player], "2026-12-06T12:00:03.000Z");
    await sync.advanceRound(manifest, advanceRounds, advanceSnapshot, 1, "2026-12-06T12:00:03.000Z");
    await sync.activateTiebreaker(manifest);

    expect(liveRoom.joinMatch).toHaveBeenCalledWith("partida_teste", {
      playerId: player.playerId, displayName: player.displayName, avatarId: "lume"
    });
    expect(liveRoom.startMatch).toHaveBeenCalledWith(
      "partida_teste", player.playerId, [], snapshot, "2026-12-06T12:00:03.000Z"
    );
    expect(liveRoom.advanceRound).toHaveBeenCalledWith(
      "partida_teste", player.playerId, advanceRounds, advanceSnapshot, 1, "2026-12-06T12:00:03.000Z"
    );
    expect(liveRoom.activateTiebreaker).toHaveBeenCalledWith("partida_teste", player.playerId);
  });

  it("assina os arquivos descendentes da pasta da partida", () => {
    let publish!: (files: Awaited<ReturnType<MemoryStorageDriver["listDescendants"]>>) => void;
    const driver = Object.assign(new MemoryStorageDriver(), {
      subscribeDescendants: vi.fn((_path: string, listener: typeof publish) => {
        publish = listener;
        return () => undefined;
      })
    });
    const listener = vi.fn();
    const sync = new SyncManager(driver);

    const stop = sync.subscribeMatchFiles("partida_teste", listener);
    const files = [] as unknown as Awaited<ReturnType<MemoryStorageDriver["listDescendants"]>>;
    publish(files);

    expect(stop).toBeTypeOf("function");
    expect(driver.subscribeDescendants).toHaveBeenCalledWith("partidas/partida_teste", expect.any(Function), undefined);
    expect(listener).toHaveBeenCalledWith(files);
  });

  it("sincroniza um novo countdown quando o anfitrião ativa o desempate", async () => {
    const sync = new SyncManager(new MemoryStorageDriver());
    const match = {
      schemaVersion: "1.0.0" as const, matchId: "partida_teste", matchType: "individual" as const,
      title: "Teste", createdBy: "jogador_ana", createdAtIso: "2026-12-06T12:00:00.000Z",
      roster: [player], rounds: [{ roundId: "round_02", theme: { packIds: "all" as const }, type: "mixed" as const, mode: "normal" as const, difficulty: "mixed" as const, quantity: 3, timeLimitMs: 5000 }],
      snapshotHash: "deadbeef", status: "in_progress" as const, syncWindowMs: 120000,
      tiebreakerRoundId: "round_02", tiebreakerActive: false
    };
    const now = Date.now();

    const activated = await sync.activateTiebreaker(match);

    expect(activated.tiebreakerActive).toBe(true);
    expect(Date.parse(activated.startsAtIso ?? "")).toBeGreaterThanOrEqual(now + 2500);
  });
});
