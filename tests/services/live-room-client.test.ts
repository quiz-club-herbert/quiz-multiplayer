import { afterEach, describe, expect, it, vi } from "vitest";
import { FirebaseLiveRoomClient, type RoomSocketLike } from "../../src/services/live-room-client.js";
import type { MatchParticipant, RoundConfig, Snapshot } from "../../src/types/index.js";

class MockSocket implements RoomSocketLike {
  readyState = 0;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  readonly sent: string[] = [];
  send(value: string) { this.sent.push(value); }
  close() { this.readyState = 3; this.onclose?.({} as CloseEvent); }
  open() { this.readyState = 1; this.onopen?.(new Event("open")); }
  message(value: unknown) { this.onmessage?.({ data: JSON.stringify(value) } as MessageEvent); }
}

const player: MatchParticipant = {
  playerId: "jogador_uid-ana",
  displayName: "Ana"
};

function makeClient(socket: MockSocket, response?: Response) {
  const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
    response ?? Response.json({ ticket: "one-use-ticket", expiresAt: Date.now() + 30_000 }));
  const tokenProvider = vi.fn(async () => "firebase-id-token");
  const socketFactory = vi.fn((_url: string) => socket);
  return {
    client: new FirebaseLiveRoomClient("https://worker.test", tokenProvider, fetcher as unknown as typeof fetch, socketFactory),
    fetcher,
    tokenProvider,
    socketFactory
  };
}

async function untilSocketCreated(socketFactory: ReturnType<typeof makeClient>["socketFactory"]) {
  await vi.waitFor(() => expect(socketFactory).toHaveBeenCalledTimes(1));
}

afterEach(() => vi.useRealTimers());

describe("Firebase live room client", () => {
  it("loads a fresh authenticated room snapshot instead of using stale socket cache", async () => {
    const socket = new MockSocket();
    const serverResult = {
      matchId: "partida_abc123", playerId: player.playerId, revision: 1,
      currentRound: 1, status: "playing", answers: [], updatedAtIso: new Date().toISOString()
    };
    const { client, fetcher, tokenProvider } = makeClient(socket, Response.json({
      votes: [], messages: [], reactions: [], results: [serverResult], powerUses: [], onlinePlayers: []
    }));

    const activity = await client.loadActivity("partida_abc123", player);

    expect(tokenProvider).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0]?.[0]).toBe(
      "https://worker.test/rooms/partida_abc123/activity?playerId=jogador_uid-ana"
    );
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
      method: "GET", headers: { authorization: "Bearer firebase-id-token" }
    });
    expect(activity.liveResults).toMatchObject([{ playerId: player.playerId, revision: 1 }]);
  });

  it("requests an authenticated one-use ticket and applies the initial room snapshot", async () => {
    const socket = new MockSocket();
    const { client, fetcher, tokenProvider, socketFactory } = makeClient(socket);
    const listener = vi.fn();
    const dispose = client.subscribeActivity("partida_abc123", player, listener);
    await untilSocketCreated(socketFactory);

    expect(tokenProvider).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledOnce();
    const request = fetcher.mock.calls[0]!;
    expect(request[0]).toBe("https://worker.test/rooms/partida_abc123/ticket");
    expect(request[1]?.headers).toMatchObject({ authorization: "Bearer firebase-id-token" });
    expect(JSON.parse(String(request[1]?.body))).toEqual({ playerId: player.playerId });
    expect(socketFactory.mock.calls[0]![0]).toBe(
      "wss://worker.test/rooms/partida_abc123/connect?ticket=one-use-ticket"
    );

    socket.open();
    socket.message({ type: "snapshot", activity: {
      votes: [], messages: [{ id: "m1", playerId: "jogador_uid-bia", displayName: "Bia", text: "oi", createdAtIso: new Date().toISOString() }],
      reactions: [], onlinePlayers: [{ playerId: player.playerId, displayName: "Ana" }]
    } });

    expect(listener).toHaveBeenCalledOnce();
    expect(listener.mock.calls[0]?.[0]).toMatchObject({
      messages: [{ id: "m1", text: "oi" }],
      onlinePlayers: [{ playerId: player.playerId, displayName: "Ana" }]
    });
    dispose();
  });

  it("routes lobby membership and host transitions through authenticated Worker endpoints", async () => {
    const responses = [
      { matchId: "partida_abc123", status: "open" },
      { matchId: "partida_abc123", status: "in_progress" },
      { matchId: "partida_abc123", status: "in_progress", tiebreakerActive: true }
    ];
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      Response.json({ manifest: responses.shift() }));
    const client = new FirebaseLiveRoomClient("https://worker.test", async () => "firebase-id-token", fetcher as unknown as typeof fetch);
    const snapshot: Snapshot = { schemaVersion: "1.0.0", matchId: "partida_abc123", rounds: [] };
    const rounds: RoundConfig[] = [{
      roundId: "round_01", theme: { packIds: "all" }, type: "mixed", mode: "normal",
      difficulty: "mixed", quantity: 5, timeLimitMs: 20_000
    }];
    const startsAtIso = "2026-12-06T12:00:00.000Z";

    await client.joinMatch("partida_abc123", { ...player, avatarId: "lume" });
    await client.startMatch("partida_abc123", player.playerId, rounds, snapshot, startsAtIso);
    await client.activateTiebreaker("partida_abc123", player.playerId);

    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      "https://worker.test/rooms/partida_abc123/join",
      "https://worker.test/rooms/partida_abc123/start",
      "https://worker.test/rooms/partida_abc123/tiebreaker"
    ]);
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual({
      playerId: player.playerId,
      participant: { ...player, avatarId: "lume" }
    });
    expect(JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body))).toEqual({
      playerId: player.playerId, rounds, snapshot, startsAtIso
    });
    expect(JSON.parse(String(fetcher.mock.calls[2]?.[1]?.body))).toEqual({ playerId: player.playerId });
    expect(fetcher.mock.calls.every(([, init]) =>
      (init?.headers as Record<string, string>).authorization === "Bearer firebase-id-token"
    )).toBe(true);
  });

  it("resolves chat, vote, and reaction commands only after server acknowledgements", async () => {
    const socket = new MockSocket();
    const { client, socketFactory } = makeClient(socket);
    const dispose = client.subscribeActivity("partida_abc123", player, () => undefined);
    await untilSocketCreated(socketFactory);
    socket.open();
    socket.message({ type: "snapshot", activity: { votes: [], messages: [], reactions: [] } });

    const chat = client.sendChat("partida_abc123", player, "olá");
    const chatCommand = JSON.parse(socket.sent[0]!);
    socket.message({ type: "ack", id: chatCommand.id, ok: true, message: {
      id: "server-message", playerId: player.playerId, displayName: player.displayName,
      text: "olá", createdAtIso: new Date().toISOString()
    } });
    await expect(chat).resolves.toMatchObject({ id: "server-message", playerId: player.playerId });

    const vote = client.voteCategory("partida_abc123", player, "Ciência");
    const voteCommand = JSON.parse(socket.sent[1]!);
    expect(voteCommand).toMatchObject({ type: "vote.set", categoryId: "Ciência" });
    socket.message({ type: "ack", id: voteCommand.id, ok: true });
    await expect(vote).resolves.toBeUndefined();

    const reaction = client.sendReaction("partida_abc123", player, "👏");
    const reactionCommand = JSON.parse(socket.sent[2]!);
    expect(reactionCommand).toMatchObject({ type: "reaction.send", emoji: "👏" });
    socket.message({ type: "ack", id: reactionCommand.id, ok: true });
    await expect(reaction).resolves.toBeUndefined();

    const power = client.sendPowerUse("partida_abc123", player, "round_01_q001");
    const powerCommand = JSON.parse(socket.sent[3]!);
    expect(powerCommand).toMatchObject({
      type: "power.use", questionInstanceId: "round_01_q001"
    });
    socket.message({ type: "ack", id: powerCommand.id, ok: true, removedOptionId: "c" });
    await expect(power).resolves.toBe("c");
    dispose();
  });

  it("sends an answer update through the live room socket", async () => {
    const socket = new MockSocket();
    const { client, socketFactory } = makeClient(socket);
    const dispose = client.subscribeActivity("partida_abc123", player, () => undefined);
    await untilSocketCreated(socketFactory);
    socket.open();
    socket.message({ type: "snapshot", activity: { votes: [], messages: [], reactions: [], results: [] } });

    const result = {
      schemaVersion: "1.0.0" as const,
      matchId: "partida_abc123",
      playerId: player.playerId,
      revision: 1,
      currentRound: 1,
      status: "playing" as const,
      powerCharges: 1,
      powerAwardedRounds: [1],
      answers: [{ questionInstanceId: "round_01_q001", questionId: "q1", status: "answered" as const, selectedOptionId: "a" as const, responseTimeMs: 500 }],
      updatedAtIso: "2026-12-06T12:00:01.000Z"
    };
    const published = client.publishResult("partida_abc123", player, result);
    const command = JSON.parse(socket.sent[0]!);
    expect(command).toMatchObject({
      type: "result.update", matchId: "partida_abc123", revision: 1, currentRound: 1,
      status: "playing", answer: result.answers[0]
    });
    socket.message({ type: "ack", id: command.id, ok: true, responseOrder: 1, nextQuestionInMs: 3_000 });
    await expect(published).resolves.toEqual({ responseOrder: 1, nextQuestionInMs: 3_000 });
    dispose();
  });

  it("reports access denial without opening or retrying a socket", async () => {
    const socket = new MockSocket();
    const { client, socketFactory } = makeClient(socket, Response.json({ error: "room-access-denied" }, { status: 403 }));
    const onError = vi.fn();
    const dispose = client.subscribeActivity("partida_abc123", player, () => undefined, onError);

    await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
    expect(onError.mock.calls[0]?.[0].message).toContain("Acesso à sala recusado");
    expect(socketFactory).not.toHaveBeenCalled();
    dispose();
  });

  it("reports a full room once and waits for an explicit retry", async () => {
    vi.useFakeTimers();
    const socket = new MockSocket();
    const { client, fetcher, socketFactory } = makeClient(
      socket, Response.json({ error: "room-socket-capacity" }, { status: 429 })
    );
    const onError = vi.fn();
    const dispose = client.subscribeActivity("partida_abc123", player, () => undefined, onError);

    await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
    expect(onError.mock.calls[0]?.[0]).toMatchObject({ name: "RoomCapacityError" });
    expect(onError.mock.calls[0]?.[0].message).toContain("demasiados dispositivos");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(socketFactory).not.toHaveBeenCalled();

    client.retryConnection("partida_abc123", player);
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    dispose();
  });

  it("renews the one-use ticket and restores the room snapshot after a socket drop", async () => {
    vi.useFakeTimers();
    const first = new MockSocket();
    const second = new MockSocket();
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      Response.json({ ticket: `ticket-${fetcher.mock.calls.length + 1}`, expiresAt: Date.now() + 30_000 }));
    const tokenProvider = vi.fn(async () => "firebase-id-token");
    const sockets = [first, second];
    const socketFactory = vi.fn(() => sockets.shift()!);
    const client = new FirebaseLiveRoomClient("https://worker.test", tokenProvider, fetcher, socketFactory);
    const listener = vi.fn();
    const dispose = client.subscribeActivity("partida_abc123", player, listener);

    await vi.waitFor(() => expect(socketFactory).toHaveBeenCalledTimes(1));
    first.open();
    first.message({ type: "snapshot", activity: { votes: [], messages: [], reactions: [] } });
    first.close();
    await vi.advanceTimersByTimeAsync(500);
    await vi.waitFor(() => expect(socketFactory).toHaveBeenCalledTimes(2));

    second.open();
    second.message({ type: "snapshot", activity: {
      votes: [], messages: [{ id: "restored", playerId: player.playerId, displayName: player.displayName,
        text: "voltou", createdAtIso: new Date().toISOString() }], reactions: []
    } });
    expect(tokenProvider).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenLastCalledWith(expect.objectContaining({
      messages: [expect.objectContaining({ id: "restored", text: "voltou" })]
    }));
    dispose();
  });

  it("keeps increasing reconnect delay when sockets open and close immediately", async () => {
    vi.useFakeTimers();
    const sockets = [new MockSocket(), new MockSocket(), new MockSocket()];
    const socketFactory = vi.fn(() => sockets.shift()!);
    const client = new FirebaseLiveRoomClient(
      "https://worker.test", async () => "firebase-id-token",
      vi.fn(async () => Response.json({ ticket: "ticket", expiresAt: Date.now() + 30_000 })) as unknown as typeof fetch,
      socketFactory
    );
    const dispose = client.subscribeActivity("partida_abc123", player, () => undefined);

    await vi.waitFor(() => expect(socketFactory).toHaveBeenCalledTimes(1));
    const first = socketFactory.mock.results[0]!.value;
    first.open();
    first.close();
    await vi.advanceTimersByTimeAsync(500);
    await vi.waitFor(() => expect(socketFactory).toHaveBeenCalledTimes(2));

    const second = socketFactory.mock.results[1]!.value;
    second.open();
    second.close();
    await vi.advanceTimersByTimeAsync(500);
    expect(socketFactory).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(500);
    await vi.waitFor(() => expect(socketFactory).toHaveBeenCalledTimes(3));
    dispose();
  });

  it("renews the server socket lease and stops reconnecting after access is revoked", async () => {
    vi.useFakeTimers();
    const socket = new MockSocket();
    let leaseRevoked = false;
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/lease")) {
        return leaseRevoked
          ? Response.json({ error: "room-access-denied" }, { status: 403 })
          : new Response(null, { status: 204 });
      }
      return Response.json({ ticket: "one-use-ticket", expiresAt: Date.now() + 30_000 });
    });
    const socketFactory = vi.fn(() => socket);
    const clientWithLease = new FirebaseLiveRoomClient(
      "https://worker.test", async () => "firebase-id-token", fetcher as unknown as typeof fetch,
      socketFactory
    );
    const dispose = clientWithLease.subscribeActivity("partida_abc123", player, () => undefined);
    await untilSocketCreated(socketFactory);

    socket.open();
    leaseRevoked = true;
    await vi.advanceTimersByTimeAsync(180_000);

    expect(fetcher.mock.calls.some(([input]) => String(input).endsWith("/lease"))).toBe(true);
    expect(socket.readyState).toBe(3);
    expect(fetcher.mock.calls.filter(([input]) => String(input).endsWith("/ticket"))).toHaveLength(1);
    dispose();
  });
});
