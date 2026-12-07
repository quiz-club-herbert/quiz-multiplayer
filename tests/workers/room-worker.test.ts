import { describe, expect, it, vi } from "vitest";
import { createRoomWorkerHandler } from "../../workers/firebase-admin-api/src/room-handler.js";
import type { RoomIdentity, RoomManifestMutation } from "../../workers/firebase-admin-api/src/handler.js";

const origin = "https://quiz-club-herbert.github.io";
const env = {
  ALLOWED_ORIGINS: `${origin},http://localhost:5173`
};

type Authorizer = (token: string, matchId: string, playerId: string) => Promise<RoomIdentity | null>;
type Mutator = (token: string, matchId: string, mutation: RoomManifestMutation) => Promise<Record<string, unknown> | null>;

function makeHandler(
  authorizeRoom = vi.fn<Authorizer>(async (_token: string, _matchId: string, playerId: string) => ({
  uid: "firebase-uid-1",
  email: "ana@example.test",
  playerId,
  displayName: "Ana",
  isAdmin: false
})),
  mutateRoom = vi.fn<Mutator>(async () => ({ matchId: "partida_abc", status: "open" }))
) {
  const roomFetch = vi.fn(async (request: Request) => {
    const url = new URL(request.url);
    if (url.pathname === "/ticket") {
      return Response.json({ ticket: "single-use-ticket", expiresAt: 123456 });
    }
    return new Response("socket-upstream", { status: 200 });
  });
  const rooms = {
    idFromName: vi.fn((name: string) => ({ name })),
    get: vi.fn(() => ({ fetch: roomFetch }))
  };
  const handler = createRoomWorkerHandler({ authorizeRoom, mutateRoom }, rooms);
  return { handler, authorizeRoom, mutateRoom, roomFetch, rooms };
}

describe("live room Worker access", () => {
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
