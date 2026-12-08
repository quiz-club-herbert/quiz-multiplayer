import { describe, expect, it, vi } from "vitest";
import { createRoomWorkerHandler } from "../../workers/firebase-admin-api/src/room-handler.js";
import type { RoomIdentity, RoomManifestMutation } from "../../workers/firebase-admin-api/src/handler.js";

const origin = "https://quiz-club-herbert.github.io";
const env = {
  ALLOWED_ORIGINS: `${origin},http://localhost:5173`
};

type Authorizer = (token: string, matchId: string, playerId: string) => Promise<RoomIdentity | null>;
type Mutator = (token: string, matchId: string, mutation: RoomManifestMutation) => Promise<Record<string, unknown> | null>;
type Finalizer = (token: string, matchId: string, playerId: string, results: any[], env: any) => Promise<any[] | null>;

function makeHandler(
  authorizeRoom = vi.fn<Authorizer>(async (_token: string, _matchId: string, playerId: string) => ({
  uid: "firebase-uid-1",
  email: "ana@example.test",
  playerId,
  displayName: "Ana",
  isAdmin: false
})),
  mutateRoom = vi.fn<Mutator>(async () => ({ matchId: "partida_abc", status: "open" })),
  advanceValidation = Response.json({ ok: true }),
  persistFinalResults?: Finalizer
) {
  const roomFetch = vi.fn(async (request: Request) => {
    const url = new URL(request.url);
    if (url.pathname === "/context-status") return Response.json({ available: true });
    if (url.pathname === "/validate-tiebreaker") return Response.json({ error: "tiebreaker-unavailable" }, { status: 409 });
    if (url.pathname === "/final-results") return Response.json({ ready: true, results: [] });
    if (url.pathname === "/ticket") {
      return Response.json({ ticket: "single-use-ticket", expiresAt: 123456 });
    }
    if (url.pathname === "/validate-advance") return advanceValidation;
    return new Response("socket-upstream", { status: 200 });
  });
  const rooms = {
    idFromName: vi.fn((name: string) => ({ name })),
    get: vi.fn(() => ({ fetch: roomFetch }))
  };
  const handler = createRoomWorkerHandler({
    authorizeRoom, mutateRoom, ...(persistFinalResults ? { persistFinalResults } : {})
  }, rooms);
  return { handler, authorizeRoom, mutateRoom, roomFetch, rooms };
}

describe("live room Worker access", () => {
  it("loads a fresh room snapshot only for an authenticated roster member", async () => {
    const activity = { votes: [], messages: [], reactions: [], results: [], powerUses: [], onlinePlayers: [] };
    const { handler, authorizeRoom, roomFetch } = makeHandler();
    roomFetch.mockImplementation(async (request: Request) =>
      new URL(request.url).pathname === "/activity" ? Response.json(activity) : Response.json({}));

    const response = await handler(new Request(
      "https://worker.test/rooms/partida_abc/activity?playerId=jogador_firebase-uid-1",
      { method: "GET", headers: { origin, authorization: "Bearer valid-token" } }
    ), env);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(activity);
    expect(authorizeRoom).toHaveBeenCalledWith("valid-token", "partida_abc", "jogador_firebase-uid-1", env);
    expect(new URL(roomFetch.mock.calls[0]![0].url).pathname).toBe("/activity");
    expect(new URL(roomFetch.mock.calls[0]![0].url).searchParams.get("viewer")).toBe("jogador_firebase-uid-1");
  });

  it("rejects room-ticket requests without a Firebase bearer token", async () => {
    const { handler, authorizeRoom, roomFetch } = makeHandler();
    const response = await handler(new Request("https://worker.test/rooms/partida_abc/ticket", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ playerId: "jogador_firebase-uid-1" })
    }), env);

    expect(response.status).toBe(401);
    expect(authorizeRoom).not.toHaveBeenCalled();
    expect(roomFetch).not.toHaveBeenCalled();
  });

  it("does not issue a ticket for a revoked, spoofed, or non-roster identity", async () => {
    const authorizeRoom = vi.fn<Authorizer>(async () => null);
    const { handler, roomFetch } = makeHandler(authorizeRoom);
    const response = await handler(new Request("https://worker.test/rooms/partida_abc/ticket", {
      method: "POST",
      headers: { origin, authorization: "Bearer valid-token", "content-type": "application/json" },
      body: JSON.stringify({ playerId: "jogador_someone-else" })
    }), env);

    expect(response.status).toBe(403);
    expect(roomFetch).not.toHaveBeenCalled();
  });

  it("routes a single-use room ticket with the server roster name, ignoring client display names", async () => {
    const { handler, authorizeRoom, roomFetch, rooms } = makeHandler();
    const response = await handler(new Request("https://worker.test/rooms/partida_abc/ticket", {
      method: "POST",
      headers: { origin, authorization: "Bearer valid-token", "content-type": "application/json" },
      body: JSON.stringify({ playerId: "jogador_firebase-uid-1", displayName: "Admin" })
    }), env);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ticket: "single-use-ticket", expiresAt: 123456 });
    expect(authorizeRoom).toHaveBeenCalledWith("valid-token", "partida_abc", "jogador_firebase-uid-1", env);
    expect(rooms.idFromName).toHaveBeenCalledWith("partida_abc");
    expect(await roomFetch.mock.calls[0]?.[0].clone().json()).toEqual({
      matchId: "partida_abc",
      identity: { uid: "firebase-uid-1", playerId: "jogador_firebase-uid-1", displayName: "Ana" },
      origin
    });
  });

  it("rejects reconnects to an old active game without authoritative room context", async () => {
    const authorizeRoom = vi.fn<Authorizer>(async (_token, _matchId, playerId) => ({
      uid: "firebase-uid-1", email: "ana@example.test", playerId, displayName: "Ana",
      isAdmin: false, matchStatus: "in_progress"
    }));
    const { handler, roomFetch } = makeHandler(authorizeRoom);
    roomFetch.mockImplementation(async (request: Request) => {
      const path = new URL(request.url).pathname;
      return path === "/context-status"
        ? Response.json({ available: false })
        : Response.json({ ticket: "single-use-ticket", expiresAt: 123456 });
    });
    const response = await handler(new Request("https://worker.test/rooms/partida_abc/ticket", {
      method: "POST",
      headers: { origin, authorization: "Bearer valid-token", "content-type": "application/json" },
      body: JSON.stringify({ playerId: "jogador_firebase-uid-1" })
    }), env);

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({ error: "room-context-unavailable" });
    expect(roomFetch).toHaveBeenCalledTimes(1);
    expect(new URL(roomFetch.mock.calls[0]![0].url).pathname).toBe("/context-status");
  });

  it("routes a participant join through the authenticated manifest mutation service", async () => {
    const { handler, mutateRoom, roomFetch } = makeHandler();
    const mutation = {
      type: "join" as const,
      playerId: "jogador_firebase-uid-1",
      participant: { playerId: "jogador_firebase-uid-1", displayName: "Ana", avatarId: "lume" }
    };
    const response = await handler(new Request("https://worker.test/rooms/partida_abc/join", {
      method: "POST",
      headers: { origin, authorization: "Bearer valid-token", "content-type": "application/json" },
      body: JSON.stringify(mutation)
    }), env);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ manifest: { matchId: "partida_abc", status: "open" } });
    expect(mutateRoom).toHaveBeenCalledWith("valid-token", "partida_abc", mutation, env);
    expect(roomFetch).not.toHaveBeenCalled();
  });

  it("refuses to publish a round advance when the authoritative room rejects it", async () => {
    const authorizeRoom = vi.fn<Authorizer>(async (_token, _matchId, playerId) => ({
      uid: "firebase-uid-1", email: "ana@example.test", playerId, displayName: "Ana", isAdmin: false
    }));
    const mutateRoom = vi.fn<Mutator>(async () => ({ matchId: "partida_abc", status: "in_progress" }));
    const { handler, roomFetch } = makeHandler(
      authorizeRoom, mutateRoom, Response.json({ error: "round-vote-incomplete" }, { status: 409 })
    );
    const body = {
      playerId: "jogador_firebase-uid-1", activeRoundIndex: 1,
      rounds: [{ roundId: "round_01" }, { roundId: "round_02" }],
      snapshot: { matchId: "partida_abc", rounds: [{}, {}] },
      startsAtIso: new Date().toISOString()
    };
    const response = await handler(new Request("https://worker.test/rooms/partida_abc/advance", {
      method: "POST",
      headers: { origin, authorization: "Bearer valid-token", "content-type": "application/json" },
      body: JSON.stringify(body)
    }), env);

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({ error: "round-vote-incomplete" });
    expect(authorizeRoom).toHaveBeenCalledOnce();
    expect(new URL(roomFetch.mock.calls[0]![0].url).pathname).toBe("/validate-advance");
    expect(mutateRoom).not.toHaveBeenCalled();
  });

  it("does not activate a tie-breaker unless the Durable Object validates the official results", async () => {
    const authorizeRoom = vi.fn<Authorizer>(async (_token, _matchId, playerId) => ({
      uid: "firebase-uid-1", email: "ana@example.test", playerId, displayName: "Ana", isAdmin: false
    }));
    const mutateRoom = vi.fn<Mutator>(async () => ({ matchId: "partida_abc", status: "in_progress" }));
    const { handler, roomFetch } = makeHandler(authorizeRoom, mutateRoom);
    const response = await handler(new Request("https://worker.test/rooms/partida_abc/tiebreaker", {
      method: "POST",
      headers: { origin, authorization: "Bearer valid-token", "content-type": "application/json" },
      body: JSON.stringify({ playerId: "jogador_firebase-uid-1" })
    }), env);

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({ error: "tiebreaker-unavailable" });
    expect(new URL(roomFetch.mock.calls[0]![0].url).pathname).toBe("/validate-tiebreaker");
    expect(mutateRoom).not.toHaveBeenCalled();
  });

  it("persists only the results returned by the room's authoritative finalization endpoint", async () => {
    const result = {
      schemaVersion: "1.0.0", matchId: "partida_abc", playerId: "jogador_firebase-uid-1",
      revision: 3, currentRound: 2, status: "finished", answers: [], updatedAtIso: new Date().toISOString()
    };
    const persistFinalResults = vi.fn<Finalizer>(async (_token, _matchId, _playerId, results) => results);
    const { handler, roomFetch, authorizeRoom } = makeHandler(undefined, undefined, undefined, persistFinalResults);
    roomFetch.mockImplementation(async (request: Request) => new URL(request.url).pathname === "/final-results"
      ? Response.json({ ready: true, results: [result] })
      : Response.json({ ticket: "single-use-ticket", expiresAt: 123456 }));
    const response = await handler(new Request("https://worker.test/rooms/partida_abc/finalize", {
      method: "POST",
      headers: { origin, authorization: "Bearer valid-token", "content-type": "application/json" },
      body: JSON.stringify({ playerId: "jogador_firebase-uid-1" })
    }), env);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ready: true, results: [result] });
    expect(authorizeRoom).toHaveBeenCalledOnce();
    expect(persistFinalResults).toHaveBeenCalledWith(
      "valid-token", "partida_abc", "jogador_firebase-uid-1", [result], env
    );
  });

  it("retries a transient room-context write after the manifest commit", async () => {
    const authorizeRoom = vi.fn<Authorizer>(async (_token, _matchId, playerId) => ({
      uid: "firebase-uid-1", email: "ana@example.test", playerId, displayName: "Ana",
      isAdmin: false, matchStatus: "open"
    }));
    const manifest = {
      matchId: "partida_abc", status: "in_progress", createdBy: "jogador_firebase-uid-1",
      rounds: [{ roundId: "round_01" }], activeRoundIndex: 0,
      startsAtIso: new Date().toISOString(), roster: [{ playerId: "jogador_firebase-uid-1", displayName: "Ana" }]
    };
    const mutateRoom = vi.fn<Mutator>(async () => manifest);
    const { handler, roomFetch } = makeHandler(authorizeRoom, mutateRoom);
    let contextAttempts = 0;
    roomFetch.mockImplementation(async (request: Request) => {
      const path = new URL(request.url).pathname;
      if (path === "/context") {
        contextAttempts += 1;
        return contextAttempts === 1
          ? Response.json({ error: "temporary" }, { status: 503 })
          : new Response(null, { status: 204 });
      }
      return Response.json({ ticket: "single-use-ticket", expiresAt: 123456 });
    });
    const response = await handler(new Request("https://worker.test/rooms/partida_abc/start", {
      method: "POST",
      headers: { origin, authorization: "Bearer valid-token", "content-type": "application/json" },
      body: JSON.stringify({
        playerId: "jogador_firebase-uid-1", rounds: manifest.rounds,
        snapshot: { matchId: "partida_abc", rounds: [{ roundId: "round_01", timeLimitMs: 15_000, questions: [] }] },
        startsAtIso: manifest.startsAtIso
      })
    }), env);

    expect(response.status).toBe(200);
    expect(contextAttempts).toBe(2);
    expect(mutateRoom).toHaveBeenCalledOnce();
  });

  it("rejects origins outside GitHub Pages and localhost", async () => {
    const { handler, authorizeRoom, roomFetch } = makeHandler();
    const response = await handler(new Request("https://worker.test/rooms/partida_abc/ticket", {
      method: "POST",
      headers: { origin: "https://evil.example", authorization: "Bearer valid-token" },
      body: "{}"
    }), env);

    expect(response.status).toBe(403);
    expect(authorizeRoom).not.toHaveBeenCalled();
    expect(roomFetch).not.toHaveBeenCalled();
  });

  it("forwards a ticketed WebSocket upgrade to the named match room", async () => {
    const { handler, roomFetch, rooms } = makeHandler();
    const request = new Request("https://worker.test/rooms/partida_abc/connect?ticket=single-use-ticket", {
      headers: { origin, upgrade: "websocket" }
    });
    const response = await handler(request, env);

    expect(response.status).toBe(200);
    expect(rooms.idFromName).toHaveBeenCalledWith("partida_abc");
    expect(new URL(roomFetch.mock.calls[0]![0].url).pathname).toBe("/connect");
    expect(new URL(roomFetch.mock.calls[0]![0].url).searchParams.get("ticket")).toBe("single-use-ticket");
  });
});
