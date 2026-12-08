import { afterEach, describe, expect, it, vi } from "vitest";
import { QuizRoom } from "../../workers/firebase-admin-api/src/quiz-room.js";
import type { RoomIdentity, RoomStorage } from "../../workers/firebase-admin-api/src/room-state.js";

class MemoryRoomStorage implements RoomStorage {
  private readonly values = new Map<string, unknown>();
  get<T>(key: string): T | undefined { return this.values.get(key) as T | undefined; }
  put<T>(key: string, value: T): void { this.values.set(key, structuredClone(value)); }
  delete(key: string): boolean { return this.values.delete(key); }
  has(key: string): boolean { return this.values.has(key); }
}

class FakeSocket {
  readonly sent: string[] = [];
  private attachment: unknown;
  serializeAttachment(value: unknown) { this.attachment = structuredClone(value); }
  deserializeAttachment() { return this.attachment; }
  send(value: string) { this.sent.push(value); }
  close = vi.fn();
}

function attach(socket: FakeSocket, identity: RoomIdentity, leaseExpiresAt = Date.now() + 120_000) {
  socket.serializeAttachment({ identity, leaseExpiresAt });
}

function makeRoom() {
  const sockets: FakeSocket[] = [];
  const storage = new MemoryRoomStorage();
  const setAlarm = vi.fn(async (_time: number | Date) => undefined);
  const state = {
    storage: { kv: storage, setAlarm },
    acceptWebSocket(socket: FakeSocket) { sockets.push(socket); },
    getWebSockets() { return sockets; }
  };
  return { room: new QuizRoom(state as never, {} as never), sockets, storage, setAlarm };
}

const ana: RoomIdentity = { uid: "uid-ana", playerId: "jogador_uid-ana", displayName: "Ana" };
const matchId = "partida_abc123";

afterEach(() => vi.useRealTimers());

describe("Cloudflare quiz room", () => {
  it("creates a short-lived ticket from Worker-authorized identity only", async () => {
    const { room, setAlarm } = makeRoom();
    const response = await room.fetch(new Request("https://room.internal/ticket", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identity: ana, origin: "https://quiz-club-herbert.github.io", matchId })
    }));

    expect(response.status).toBe(200);
    const ticket = await response.json() as { ticket: string; expiresAt: number };
    expect(ticket.ticket).toHaveLength(36);
    expect(ticket.expiresAt).toBeGreaterThan(Date.now());
    expect(setAlarm).toHaveBeenCalledWith(expect.any(Number));
  });

  it("reports socket capacity while still issuing an HTTP ticket, before the browser upgrade", async () => {
    const { room, sockets } = makeRoom();
    for (let index = 0; index < 2; index += 1) {
      const socket = new FakeSocket();
      attach(socket, ana);
      sockets.push(socket);
    }
    const response = await room.fetch(new Request("https://room.internal/ticket", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identity: ana, origin: "https://quiz-club-herbert.github.io", matchId })
    }));

    expect(response.status).toBe(429);
    await expect(response.json()).resolves.toEqual({ error: "room-socket-capacity" });
  });

  it("clears old room history after a day without connected players", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-06T12:00:00.000Z"));
    const { room, storage } = makeRoom();
    await room.fetch(new Request("https://room.internal/ticket", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identity: ana, origin: "https://quiz-club-herbert.github.io", matchId })
    }));
    expect(storage.has("room:tickets")).toBe(true);

    vi.setSystemTime(Date.now() + 24 * 60 * 60 * 1000 + 1);
    await room.alarm();

    expect(storage.has("room:tickets")).toBe(false);
    expect(storage.has("room:state")).toBe(false);
  });

  it("uses socket attachment identity for commands and broadcasts acknowledgements and state", async () => {
    const { room, sockets } = makeRoom();
    const sender = new FakeSocket();
    attach(sender, ana);
    const peer = new FakeSocket();
    attach(peer, { uid: "uid-bia", playerId: "jogador_uid-bia", displayName: "Bia" });
    sockets.push(sender, peer);

    await room.webSocketMessage(sender as never, JSON.stringify({
      id: "chat-1", type: "chat.send", text: "olá", playerId: "jogador_admin", displayName: "Administrador"
    }));

    expect(JSON.parse(sender.sent[0]!)).toMatchObject({
      type: "ack", id: "chat-1", ok: true,
      message: { playerId: ana.playerId, displayName: ana.displayName, text: "olá" }
    });
    expect(JSON.parse(peer.sent[0]!)).toMatchObject({
      type: "activity",
      activity: { messages: [{ playerId: ana.playerId, displayName: ana.displayName, text: "olá" }] }
    });
  });

  it("broadcasts answer updates under the authenticated player identity", async () => {
    const { room, sockets } = makeRoom();
    const sender = new FakeSocket();
    attach(sender, ana);
    const peer = new FakeSocket();
    attach(peer, { uid: "uid-bia", playerId: "jogador_uid-bia", displayName: "Bia" });
    sockets.push(sender, peer);

    await room.fetch(new Request("https://room.internal/ticket", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identity: ana, origin: "https://quiz-club-herbert.github.io", matchId })
    }));
    const contextResponse = await room.fetch(new Request("https://room.internal/context", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        matchId, createdBy: ana.playerId, status: "in_progress", activeRoundIndex: 0,
        requiredRoundCount: 1, startsAtIso: new Date(Date.now() - 1_000).toISOString(),
        roster: [{ playerId: ana.playerId, displayName: ana.displayName }],
        snapshot: { matchId, rounds: [{ roundId: "round_01", timeLimitMs: 15_000, questions: [{
          questionInstanceId: "round_01_q001", packId: "geografia",
          question: { id: "q1", type: "multiple_choice", correctOptionId: "a", options: [{ id: "a" }, { id: "b" }] }
        }] }] }
      })
    }));
    expect(contextResponse.status).toBe(204);
    await room.webSocketMessage(sender as never, JSON.stringify({
      id: "ready-1", type: "question.ready", questionInstanceId: "round_01_q001"
    }));
    await room.webSocketMessage(sender as never, JSON.stringify({
      id: "answer-1", type: "result.update", matchId, playerId: "jogador_admin", revision: 1,
      currentRound: 1, status: "playing", updatedAtIso: "2026-12-06T12:00:01.000Z",
      answer: { questionInstanceId: "round_01_q001", questionId: "q1", status: "answered", selectedOptionId: "a", responseTimeMs: 500 }
    }));

    expect(sender.sent.map((frame) => JSON.parse(frame)).find((frame) => frame.type === "ack" && frame.id === "answer-1"))
      .toMatchObject({ type: "ack", id: "answer-1", ok: true });
    expect(JSON.parse(peer.sent.at(-1)!)).toMatchObject({
      type: "activity",
      activity: { results: [{ playerId: ana.playerId, displayName: ana.displayName, answers: [{ correct: true }] }] }
    });
    expect(JSON.parse(peer.sent.at(-1)!).activity.results[0].answers[0]).not.toHaveProperty("selectedOptionId");
    expect(sender.sent.map((frame) => JSON.parse(frame)).filter((frame) => frame.type === "activity").at(-1)
      .activity.results[0].answers[0]).toHaveProperty("selectedOptionId", "a");
  });

  it("keeps the removed option private to the player who used the power", async () => {
    const { room, sockets, storage } = makeRoom();
    const sender = new FakeSocket();
    attach(sender, ana);
    const bia = { uid: "uid-bia", playerId: "jogador_uid-bia", displayName: "Bia" };
    const peer = new FakeSocket();
    attach(peer, bia);
    sockets.push(sender, peer);
    storage.put("room:match-id", matchId);
    const startsAtIso = new Date(Date.now() - 1_000).toISOString();
    await room.fetch(new Request("https://room.internal/context", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        matchId, createdBy: ana.playerId, status: "in_progress", activeRoundIndex: 0,
        startsAtIso, roster: [ana, bia].map(({ playerId, displayName }) => ({ playerId, displayName })),
        snapshot: { matchId, rounds: [{ roundId: "round_01", timeLimitMs: 15_000, questions: [{
          questionInstanceId: "round_01_q001", packId: "geografia",
          question: { id: "q1", type: "multiple_choice", correctOptionId: "a", options: [{ id: "a" }, { id: "b" }, { id: "c" }] }
        }] }] }
      })
    }));
    const stored = storage.get<Record<string, unknown>>("room:state")!;
    const activity = stored.activity as Record<string, unknown>;
    activity.results = [{
      matchId, playerId: ana.playerId, displayName: ana.displayName, revision: 1,
      currentRound: 1, status: "playing", answers: [], powerCharges: 1,
      powerAwardedRounds: [], updatedAtIso: new Date().toISOString()
    }];
    storage.put("room:state", stored);
    await room.webSocketMessage(sender as never, JSON.stringify({
      id: "ready", type: "question.ready", questionInstanceId: "round_01_q001"
    }));
    await room.webSocketMessage(sender as never, JSON.stringify({
      id: "power", type: "power.use", questionInstanceId: "round_01_q001"
    }));

    const senderFrames = sender.sent.map((frame) => JSON.parse(frame));
    const peerFrames = peer.sent.map((frame) => JSON.parse(frame));
    const ack = senderFrames.find((frame) => frame.type === "ack" && frame.id === "power");
    const senderActivity = senderFrames.filter((frame) => frame.type === "activity").at(-1);
    const peerActivity = peerFrames.filter((frame) => frame.type === "activity").at(-1);
    expect(ack).toMatchObject({ ok: true, removedOptionId: expect.stringMatching(/^[bc]$/) });
    expect(senderActivity.activity.powerUses[0]).toHaveProperty("removedOptionId", ack.removedOptionId);
    expect(peerActivity.activity.powerUses[0]).not.toHaveProperty("removedOptionId");
  });

  it("rejects malformed or oversized socket frames without broadcasting state", async () => {
    const { room, sockets } = makeRoom();
    const sender = new FakeSocket();
    attach(sender, ana);
    const peer = new FakeSocket();
    attach(peer, { uid: "uid-bia", playerId: "jogador_uid-bia", displayName: "Bia" });
    sockets.push(sender, peer);

    await room.webSocketMessage(sender as never, JSON.stringify({ id: "bad", type: "reaction.send", emoji: "💰" }));
    expect(JSON.parse(sender.sent[0]!)).toMatchObject({ type: "ack", id: "bad", ok: false, error: "invalid-reaction" });
    expect(peer.sent).toHaveLength(0);

    await room.webSocketMessage(sender as never, "x".repeat(4097));
    expect(sender.close).toHaveBeenCalledWith(1009, "message-too-large");
    expect(peer.sent).toHaveLength(0);
  });

  it("refuses commands from a socket whose membership lease expired", async () => {
    const { room, sockets } = makeRoom();
    const expired = new FakeSocket();
    attach(expired, ana, Date.now() - 1);
    sockets.push(expired);

    await room.webSocketMessage(expired as never, JSON.stringify({
      id: "expired-1", type: "chat.send", text: "after revocation"
    }));

    expect(expired.close).toHaveBeenCalledWith(1008, "room-lease-expired");
    expect(expired.sent).toHaveLength(0);
  });

  it("renews only the lease for sockets belonging to the revalidated Firebase UID", async () => {
    const { room, sockets } = makeRoom();
    const anaSocket = new FakeSocket();
    attach(anaSocket, ana, Date.now() + 1_000);
    const biaSocket = new FakeSocket();
    attach(biaSocket, { uid: "uid-bia", playerId: "jogador_uid-bia", displayName: "Bia" });
    const biaLeaseBefore = (biaSocket.deserializeAttachment() as { leaseExpiresAt: number }).leaseExpiresAt;
    sockets.push(anaSocket, biaSocket);

    const response = await room.fetch(new Request("https://room.internal/lease", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identity: ana })
    }));

    expect(response.status).toBe(204);
    expect((anaSocket.deserializeAttachment() as { leaseExpiresAt: number }).leaseExpiresAt)
      .toBeGreaterThan(Date.now() + 60_000);
    expect((biaSocket.deserializeAttachment() as { leaseExpiresAt: number }).leaseExpiresAt)
      .toBe(biaLeaseBefore);
  });
});
