import { describe, expect, it } from "vitest";
import { canAcceptRoomConnection, RoomStateStore, type RoomIdentity, type RoomStorage } from "../../workers/firebase-admin-api/src/room-state.js";

class MemoryRoomStorage implements RoomStorage {
  private readonly values = new Map<string, unknown>();
  get<T>(key: string): T | undefined { return this.values.get(key) as T | undefined; }
  put<T>(key: string, value: T): void { this.values.set(key, structuredClone(value)); }
  delete(key: string): boolean { return this.values.delete(key); }
  deleteAll(): void { this.values.clear(); }
}

const ana: RoomIdentity = { uid: "uid-ana", playerId: "jogador_uid-ana", displayName: "Ana" };
const bia: RoomIdentity = { uid: "uid-bia", playerId: "jogador_uid-bia", displayName: "Bia" };

describe("persistent live room state", () => {
  it("caps each player at two sockets and each room at twenty sockets", () => {
    expect(canAcceptRoomConnection([{ uid: "uid-ana" }], "uid-ana")).toBe(true);
    expect(canAcceptRoomConnection([{ uid: "uid-ana" }, { uid: "uid-ana" }], "uid-ana")).toBe(false);
    expect(canAcceptRoomConnection(
      Array.from({ length: 19 }, (_, index) => ({ uid: `uid-${index}` })), "uid-new"
    )).toBe(true);
    expect(canAcceptRoomConnection(
      Array.from({ length: 20 }, (_, index) => ({ uid: `uid-${index}` })), "uid-new"
    )).toBe(false);
  });

  it("issues a one-use ticket bound to its Firebase identity and allowed origin", () => {
    let now = 1_000;
    const store = new RoomStateStore(new MemoryRoomStorage(), () => now, () => "ticket-1");
    const issued = store.issueTicket(ana, "https://quiz-club-herbert.github.io", "partida_abc123");

    expect(issued).toEqual({ ticket: "ticket-1", expiresAt: 31_000 });
    expect(store.consumeTicket("ticket-1", "https://quiz-club-herbert.github.io")).toEqual(ana);
    expect(store.consumeTicket("ticket-1", "https://quiz-club-herbert.github.io")).toBeNull();
    now += 500;
  });

  it("rejects expired or origin-mismatched room tickets and consumes them", () => {
    let now = 1_000;
    const store = new RoomStateStore(new MemoryRoomStorage(), () => now, () => "ticket-2");
    store.issueTicket(ana, "https://quiz-club-herbert.github.io", "partida_abc123");
    expect(store.consumeTicket("ticket-2", "https://evil.example")).toBeNull();

    store.issueTicket(ana, "https://quiz-club-herbert.github.io", "partida_abc123");
    now = 31_001;
    expect(store.consumeTicket("ticket-2", "https://quiz-club-herbert.github.io")).toBeNull();
  });

  it("accepts more than ten messages, sanitizes text, and retains only the latest 100", () => {
    let now = 10_000;
    let nextId = 0;
    const store = new RoomStateStore(new MemoryRoomStorage(), () => now, () => `message-${++nextId}`);

    for (let index = 0; index < 105; index += 1) {
      const result = store.applyCommand(ana, { id: `c-${index}`, type: "chat.send", text: `  olá\n${index}  ` });
      expect(result.ok).toBe(true);
      now += 1_200;
    }

    const activity = store.snapshot();
    expect(activity.messages).toHaveLength(100);
    expect(activity.messages[0]).toMatchObject({
      id: "message-6", playerId: ana.playerId, displayName: "Ana", text: "olá 5"
    });
    expect(activity.messages.at(-1)?.text).toBe("olá 104");
  });

  it("enforces chat length and a server-side per-player send interval", () => {
    let now = 10_000;
    const store = new RoomStateStore(new MemoryRoomStorage(), () => now, () => "message-1");
    expect(store.applyCommand(ana, { id: "a", type: "chat.send", text: "oi" }).ok).toBe(true);
    expect(store.applyCommand(ana, { id: "b", type: "chat.send", text: "rápida demais" })).toMatchObject({
      ok: false, error: "chat-rate-limited"
    });
    expect(store.applyCommand(bia, { id: "c", type: "chat.send", text: "outro jogador" }).ok).toBe(true);
    now += 1_200;
    expect(store.applyCommand(ana, { id: "d", type: "chat.send", text: "x".repeat(241) })).toMatchObject({
      ok: false, error: "chat-too-long"
    });
    expect(store.applyCommand(ana, { id: "e", type: "chat.send", text: " \n " })).toMatchObject({
      ok: false, error: "chat-empty"
    });
  });

  it("replaces each player's vote and reaction instead of growing duplicate records", () => {
    let now = 1_000;
    const store = new RoomStateStore(new MemoryRoomStorage(), () => now, () => "message-1");
    expect(store.applyCommand(ana, { id: "v1", type: "vote.set", categoryId: "Ciência" }).ok).toBe(true);
    now += 500;
    expect(store.applyCommand(ana, { id: "v2", type: "vote.set", categoryId: "História" }).ok).toBe(true);
    expect(store.applyCommand(ana, { id: "r1", type: "reaction.send", emoji: "👏" }).ok).toBe(true);
    now += 350;
    expect(store.applyCommand(ana, { id: "r2", type: "reaction.send", emoji: "🔥" }).ok).toBe(true);

    expect(store.snapshot().votes).toEqual([{ playerId: ana.playerId, displayName: ana.displayName, categoryId: "História", updatedAtIso: new Date(now - 350).toISOString() }]);
    expect(store.snapshot().reactions).toEqual([{ playerId: ana.playerId, displayName: ana.displayName, emoji: "🔥", createdAtIso: new Date(now).toISOString() }]);
  });

  it("rate-limits repeated category votes and reactions per player", () => {
    let now = 5_000;
    const store = new RoomStateStore(new MemoryRoomStorage(), () => now, () => "message-1");
    expect(store.applyCommand(ana, { id: "v1", type: "vote.set", categoryId: "Ciência" }).ok).toBe(true);
    expect(store.applyCommand(ana, { id: "v2", type: "vote.set", categoryId: "História" })).toMatchObject({
      ok: false, error: "vote-rate-limited"
    });
    expect(store.applyCommand(ana, { id: "r1", type: "reaction.send", emoji: "👏" }).ok).toBe(true);
    expect(store.applyCommand(ana, { id: "r2", type: "reaction.send", emoji: "🔥" })).toMatchObject({
      ok: false, error: "reaction-rate-limited"
    });
    now += 500;
    expect(store.applyCommand(ana, { id: "v3", type: "vote.set", categoryId: "História" }).ok).toBe(true);
    now += 350;
    expect(store.applyCommand(ana, { id: "r3", type: "reaction.send", emoji: "🔥" }).ok).toBe(true);
  });

  it("keeps authenticated live results per player and replaces answer updates", () => {
    const store = new RoomStateStore(new MemoryRoomStorage(), () => 10_000, () => "ticket");
    const matchId = "partida_abc123";
    store.issueTicket(ana, "https://quiz-club-herbert.github.io", matchId);

    const first = store.applyCommand(ana, {
      id: "answer-1", type: "result.update", matchId, revision: 1, currentRound: 1,
      status: "playing", updatedAtIso: "2026-12-06T12:00:01.000Z",
      answer: { questionInstanceId: "round_01_q001", questionId: "q1", status: "answered", selectedOptionId: "a", responseTimeMs: 500 }
    });
    const replacement = store.applyCommand(ana, {
      id: "answer-2", type: "result.update", matchId, revision: 2, currentRound: 1,
      status: "playing", updatedAtIso: "2026-12-06T12:00:02.000Z",
      answer: { questionInstanceId: "round_01_q001", questionId: "q1", status: "answered", selectedOptionId: "b", responseTimeMs: 900 }
    });

    expect(first.ok).toBe(true);
    expect(replacement.ok).toBe(true);
    expect(store.snapshot().results).toEqual([{
      matchId,
      playerId: ana.playerId,
      displayName: ana.displayName,
      revision: 2,
      currentRound: 1,
      status: "playing",
      answers: [{ questionInstanceId: "round_01_q001", questionId: "q1", status: "answered", selectedOptionId: "b", responseTimeMs: 900 }],
      updatedAtIso: "2026-12-06T12:00:02.000Z"
    }]);
  });
});
