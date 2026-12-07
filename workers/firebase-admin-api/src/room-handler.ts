import type { RoomManifestMutation, RoomNamespaceBinding, RoomWorkerServices, WorkerEnv } from "./handler.js";
import { HttpError } from "./errors.js";

const MAX_TOKEN_LENGTH = 8192;
const MAX_BODY_LENGTH = 2048;
const MAX_START_BODY_LENGTH = 900 * 1024;

function allowedOrigins(env: WorkerEnv): Set<string> {
  return new Set((env.ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean));
}

function jsonResponse(body: unknown, status: number, origin: string): Response {
  const headers = new Headers({
    "access-control-allow-origin": origin,
    "access-control-allow-headers": "authorization,content-type",
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-max-age": "600",
    "cache-control": "no-store",
    "content-type": "application/json; charset=utf-8",
    vary: "Origin"
  });
  if (status === 204) return new Response(null, { status, headers });
  return new Response(JSON.stringify(body), { status, headers });
}

async function readJson(request: Request, maxBytes = MAX_BODY_LENGTH): Promise<Record<string, unknown> | null> {
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > maxBytes) return null;
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > maxBytes) return null;
  try {
    const body: unknown = JSON.parse(text);
    return body && typeof body === "object" && !Array.isArray(body)
      ? body as Record<string, unknown>
      : null;
  } catch { return null; }
}

function parseMutation(action: string, body: Record<string, unknown>): RoomManifestMutation | null {
  const playerId = body.playerId;
  if (typeof playerId !== "string" || !/^jogador_[A-Za-z0-9_-]{1,120}$/.test(playerId)) return null;
  if (action === "join") {
    const raw = body.participant;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const participant = raw as Record<string, unknown>;
    if (participant.playerId !== playerId || typeof participant.displayName !== "string" ||
        !participant.displayName.trim() || participant.displayName.length > 80 ||
        (participant.avatarId !== undefined &&
          (typeof participant.avatarId !== "string" || participant.avatarId.length > 40)) ||
        (participant.team !== undefined &&
          (typeof participant.team !== "string" || participant.team.length > 40))) return null;
    return {
      type: "join", playerId,
      participant: {
        playerId,
        displayName: participant.displayName,
        ...(typeof participant.avatarId === "string" ? { avatarId: participant.avatarId } : {}),
        ...(typeof participant.team === "string" ? { team: participant.team } : {})
      }
    };
  }
  if (action === "start" && Array.isArray(body.rounds) && typeof body.startsAtIso === "string" &&
      body.snapshot && typeof body.snapshot === "object" && !Array.isArray(body.snapshot)) {
    return { type: "start", playerId, rounds: body.rounds, snapshot: body.snapshot, startsAtIso: body.startsAtIso };
  }
  if (action === "tiebreaker") return { type: "tiebreaker", playerId };
  return null;
}

function roomRoute(pathname: string): { matchId: string; action: string } | null {
  const segments = pathname.replace(/\/+$/, "").split("/").filter(Boolean);
  if (segments.length !== 3 || segments[0] !== "rooms" ||
      !/^partida_[A-Za-z0-9-]{1,80}$/.test(segments[1])) return null;
  return { matchId: segments[1], action: segments[2] };
}

export function createRoomWorkerHandler(
  services: RoomWorkerServices,
  boundRooms?: RoomNamespaceBinding
) {
  return async (request: Request, env: WorkerEnv): Promise<Response> => {
    const origin = request.headers.get("origin") ?? "";
    if (!origin || !allowedOrigins(env).has(origin)) {
      return new Response(null, { status: 403, headers: { "cache-control": "no-store" } });
    }
    if (request.method === "OPTIONS") return jsonResponse(null, 204, origin);

    const route = roomRoute(new URL(request.url).pathname);
    if (!route) return jsonResponse({ error: "not-found" }, 404, origin);

    if ((route.action === "join" || route.action === "start" || route.action === "tiebreaker") &&
        request.method === "POST") {
      const authorization = request.headers.get("authorization") ?? "";
      const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
      if (!token) return jsonResponse({ error: "authentication-required" }, 401, origin);
      if (token.length > MAX_TOKEN_LENGTH) return jsonResponse({ error: "invalid-token" }, 413, origin);
      const body = await readJson(request, route.action === "start" ? MAX_START_BODY_LENGTH : MAX_BODY_LENGTH);
      const mutation = body ? parseMutation(route.action, body) : null;
      if (!mutation) return jsonResponse({ error: "invalid-room-mutation" }, 400, origin);
      try {
        const manifest = await services.mutateRoom(token, route.matchId, mutation, env);
        if (!manifest) return jsonResponse({ error: "room-access-denied" }, 403, origin);
        return jsonResponse({ manifest }, 200, origin);
      } catch (error) {
        if (error instanceof HttpError) return jsonResponse({ error: error.code }, error.status, origin);
        return jsonResponse({ error: "room-mutation-failed" }, 502, origin);
      }
    }

    const rooms = boundRooms ?? env.ROOMS;
    if (!rooms) return jsonResponse({ error: "room-service-unavailable" }, 503, origin);
    const stub = rooms.get(rooms.idFromName(route.matchId));

    if (route.action === "ticket" && request.method === "POST") {
      const authorization = request.headers.get("authorization") ?? "";
      const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
      if (!token) return jsonResponse({ error: "authentication-required" }, 401, origin);
      if (token.length > MAX_TOKEN_LENGTH) return jsonResponse({ error: "invalid-token" }, 413, origin);
      const body = await readJson(request);
      if (!body || typeof body.playerId !== "string" ||
          !/^jogador_[A-Za-z0-9_-]{1,120}$/.test(body.playerId)) {
        return jsonResponse({ error: "invalid-player" }, 400, origin);
      }

      try {
        const identity = await services.authorizeRoom(token, route.matchId, body.playerId, env);
        if (!identity) return jsonResponse({ error: "room-access-denied" }, 403, origin);
        const upstream = await stub.fetch(new Request("https://quiz-room.internal/ticket", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            matchId: route.matchId,
            identity: {
              uid: identity.uid,
              playerId: identity.playerId,
              displayName: identity.displayName
            },
            origin
          })
        }));
        const result = await upstream.json().catch(() => null) as { ticket?: unknown; expiresAt?: unknown; error?: unknown } | null;
        if (!upstream.ok) {
          const error = typeof result?.error === "string" ? result.error : "room-ticket-failed";
          return jsonResponse({ error }, upstream.status, origin);
        }
        if (typeof result?.ticket !== "string" || typeof result.expiresAt !== "number") {
          return jsonResponse({ error: "room-ticket-failed" }, 502, origin);
        }
        return jsonResponse({ ticket: result.ticket, expiresAt: result.expiresAt }, 200, origin);
      } catch {
        return jsonResponse({ error: "room-auth-unavailable" }, 503, origin);
      }
    }

    if (route.action === "lease" && request.method === "POST") {
      const authorization = request.headers.get("authorization") ?? "";
      const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
      if (!token) return jsonResponse({ error: "authentication-required" }, 401, origin);
      if (token.length > MAX_TOKEN_LENGTH) return jsonResponse({ error: "invalid-token" }, 413, origin);
      const body = await readJson(request);
      if (!body || typeof body.playerId !== "string" ||
          !/^jogador_[A-Za-z0-9_-]{1,120}$/.test(body.playerId)) {
        return jsonResponse({ error: "invalid-player" }, 400, origin);
      }
      try {
        const identity = await services.authorizeRoom(token, route.matchId, body.playerId, env);
        if (!identity) return jsonResponse({ error: "room-access-denied" }, 403, origin);
        const upstream = await stub.fetch(new Request("https://quiz-room.internal/lease", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            identity: { uid: identity.uid, playerId: identity.playerId, displayName: identity.displayName }
          })
        }));
        if (upstream.status === 204) return jsonResponse(null, 204, origin);
        const result = await upstream.json().catch(() => null) as { error?: unknown } | null;
        return jsonResponse({
          error: typeof result?.error === "string" ? result.error : "room-lease-failed"
        }, upstream.status, origin);
      } catch {
        return jsonResponse({ error: "room-auth-unavailable" }, 503, origin);
      }
    }

    if (route.action === "connect" && request.method === "GET") {
      const ticket = new URL(request.url).searchParams.get("ticket") ?? "";
      if (request.headers.get("upgrade")?.toLowerCase() !== "websocket" ||
          !ticket || ticket.length > 128) {
        return jsonResponse({ error: "invalid-room-connection" }, 400, origin);
      }
      const target = new URL("https://quiz-room.internal/connect");
      target.searchParams.set("ticket", ticket);
      try {
        const upstream = await stub.fetch(new Request(target, request));
        if (upstream.status === 101) return upstream;
        const result = await upstream.json().catch(() => null) as { error?: unknown } | null;
        return jsonResponse({
          error: typeof result?.error === "string" ? result.error : "room-connection-failed"
        }, upstream.status, origin);
      } catch {
        return jsonResponse({ error: "room-service-unavailable" }, 503, origin);
      }
    }

    return jsonResponse({ error: "not-found" }, 404, origin);
  };
}
