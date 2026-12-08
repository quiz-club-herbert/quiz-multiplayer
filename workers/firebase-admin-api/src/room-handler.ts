import type { RoomManifestMutation, RoomNamespaceBinding, RoomWorkerServices, WorkerEnv } from "./handler.js";
import type { RoomGameContext } from "./room-state.js";
import type { ResultFile } from "../../../src/types/index.js";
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
  if (action === "advance" && Array.isArray(body.rounds) && typeof body.startsAtIso === "string" &&
      Number.isInteger(body.activeRoundIndex) && body.snapshot && typeof body.snapshot === "object" &&
      !Array.isArray(body.snapshot)) {
    return {
      type: "advance", playerId, rounds: body.rounds, snapshot: body.snapshot,
      activeRoundIndex: body.activeRoundIndex as number, startsAtIso: body.startsAtIso
    };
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

async function postRoomJsonWithRetry(
  stub: { fetch(request: Request): Promise<Response> },
  pathname: string,
  value: unknown
): Promise<Response> {
  let lastResponse: Response | null = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await stub.fetch(new Request(`https://quiz-room.internal${pathname}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(value)
      }));
      lastResponse = response;
      if (response.ok || response.status < 500) return response;
    } catch { /* retry transient Durable Object transport failures */ }
  }
  return lastResponse ?? jsonResponse({ error: "room-service-unavailable" }, 503, "");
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

    if (route.action === "activity" && request.method === "GET") {
      const authorization = request.headers.get("authorization") ?? "";
      const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
      if (!token) return jsonResponse({ error: "authentication-required" }, 401, origin);
      if (token.length > MAX_TOKEN_LENGTH) return jsonResponse({ error: "invalid-token" }, 413, origin);
      const playerId = new URL(request.url).searchParams.get("playerId") ?? "";
      if (!/^jogador_[A-Za-z0-9_-]{1,120}$/.test(playerId)) {
        return jsonResponse({ error: "invalid-player" }, 400, origin);
      }
      try {
        const identity = await services.authorizeRoom(token, route.matchId, playerId, env);
        if (!identity) return jsonResponse({ error: "room-access-denied" }, 403, origin);
        const roomNamespace = boundRooms ?? env.ROOMS;
        if (!roomNamespace) return jsonResponse({ error: "room-service-unavailable" }, 503, origin);
        const stub = roomNamespace.get(roomNamespace.idFromName(route.matchId));
        const upstream = await stub.fetch(new Request(
          `https://quiz-room.internal/activity?viewer=${encodeURIComponent(identity.playerId)}`
        ));
        if (!upstream.ok) return jsonResponse({ error: "room-service-unavailable" }, 503, origin);
        const activity = await upstream.json().catch(() => null);
        if (!activity || typeof activity !== "object" || Array.isArray(activity)) {
          return jsonResponse({ error: "room-service-unavailable" }, 503, origin);
        }
        return jsonResponse(activity, 200, origin);
      } catch (error) {
        if (error instanceof HttpError) return jsonResponse({ error: error.code }, error.status, origin);
        return jsonResponse({ error: "room-service-unavailable" }, 503, origin);
      }
    }

    if (route.action === "finalize" && request.method === "POST") {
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
        const roomNamespace = boundRooms ?? env.ROOMS;
        if (!roomNamespace || !services.persistFinalResults) {
          return jsonResponse({ error: "room-service-unavailable" }, 503, origin);
        }
        const stub = roomNamespace.get(roomNamespace.idFromName(route.matchId));
        const response = await stub.fetch(new Request("https://quiz-room.internal/final-results"));
        if (!response.ok) return jsonResponse({ error: "room-service-unavailable" }, 503, origin);
        const state = await response.json().catch(() => null) as {
          ready?: unknown; results?: unknown
        } | null;
        if (state?.ready !== true) {
          return jsonResponse({ ready: false, results: Array.isArray(state?.results) ? state.results : [] }, 200, origin);
        }
        if (!Array.isArray(state.results)) return jsonResponse({ error: "room-final-results-invalid" }, 502, origin);
        const persisted = await services.persistFinalResults(token, route.matchId, identity.playerId,
          state.results as ResultFile[], env);
        if (!persisted) return jsonResponse({ error: "room-access-denied" }, 403, origin);
        return jsonResponse({ ready: true, results: persisted }, 200, origin);
      } catch (error) {
        if (error instanceof HttpError) return jsonResponse({ error: error.code }, error.status, origin);
        return jsonResponse({ error: "room-finalize-failed" }, 502, origin);
      }
    }

    if ((route.action === "join" || route.action === "start" || route.action === "advance" || route.action === "tiebreaker") &&
        request.method === "POST") {
      const authorization = request.headers.get("authorization") ?? "";
      const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
      if (!token) return jsonResponse({ error: "authentication-required" }, 401, origin);
      if (token.length > MAX_TOKEN_LENGTH) return jsonResponse({ error: "invalid-token" }, 413, origin);
      const body = await readJson(request, route.action === "start" || route.action === "advance"
        ? MAX_START_BODY_LENGTH : MAX_BODY_LENGTH);
      const mutation = body ? parseMutation(route.action, body) : null;
      if (!mutation) return jsonResponse({ error: "invalid-room-mutation" }, 400, origin);
      try {
        const roomNamespace = boundRooms ?? env.ROOMS;
        if (mutation.type === "advance") {
          if (!roomNamespace) return jsonResponse({ error: "room-service-unavailable" }, 503, origin);
          const identity = await services.authorizeRoom(token, route.matchId, mutation.playerId, env);
          if (!identity) return jsonResponse({ error: "room-access-denied" }, 403, origin);
          const stub = roomNamespace.get(roomNamespace.idFromName(route.matchId));
          const validation = await stub.fetch(new Request("https://quiz-room.internal/validate-advance", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              playerId: identity.playerId,
              isAdmin: identity.isAdmin,
              rounds: mutation.rounds,
              snapshot: mutation.snapshot,
              activeRoundIndex: mutation.activeRoundIndex,
              startsAtIso: mutation.startsAtIso
            })
          }));
          if (!validation.ok) {
            const result = await validation.json().catch(() => null) as { error?: unknown } | null;
            return jsonResponse({
              error: typeof result?.error === "string" ? result.error : "round-advance-unavailable"
            }, validation.status === 409 ? 409 : 503, origin);
          }
        }
        if (mutation.type === "tiebreaker") {
          if (!roomNamespace) return jsonResponse({ error: "room-service-unavailable" }, 503, origin);
          const identity = await services.authorizeRoom(token, route.matchId, mutation.playerId, env);
          if (!identity) return jsonResponse({ error: "room-access-denied" }, 403, origin);
          const stub = roomNamespace.get(roomNamespace.idFromName(route.matchId));
          const validation = await stub.fetch(new Request("https://quiz-room.internal/validate-tiebreaker", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ playerId: identity.playerId, isAdmin: identity.isAdmin })
          }));
          if (!validation.ok) {
            const result = await validation.json().catch(() => null) as { error?: unknown } | null;
            return jsonResponse({
              error: typeof result?.error === "string" ? result.error : "tiebreaker-unavailable"
            }, validation.status === 409 ? 409 : 503, origin);
          }
        }
        const manifest = await services.mutateRoom(token, route.matchId, mutation, env);
        if (!manifest) return jsonResponse({ error: "room-access-denied" }, 403, origin);
        if ((mutation.type === "start" || mutation.type === "advance") && mutation.snapshot &&
            typeof mutation.snapshot === "object" && !Array.isArray(mutation.snapshot)) {
          if (!roomNamespace) return jsonResponse({ error: "room-service-unavailable" }, 503, origin);
          const updated = manifest as Record<string, unknown>;
          const rounds = Array.isArray(updated.rounds) ? updated.rounds as Record<string, unknown>[] : [];
          const tiebreakerIndex = typeof updated.tiebreakerRoundId === "string"
            ? rounds.findIndex((round) => round.roundId === updated.tiebreakerRoundId)
            : -1;
          const context: RoomGameContext = {
            matchId: route.matchId,
            createdBy: String(updated.createdBy ?? ""),
            status: "in_progress",
            activeRoundIndex: Number(updated.activeRoundIndex ?? 0),
            requiredRoundCount: tiebreakerIndex >= 0 && updated.tiebreakerActive !== true
              ? tiebreakerIndex : rounds.length,
            startsAtIso: String(updated.startsAtIso ?? ""),
            roster: Array.isArray(updated.roster) ? updated.roster as RoomGameContext["roster"] : [],
            snapshot: mutation.snapshot as RoomGameContext["snapshot"]
          };
          const stub = roomNamespace.get(roomNamespace.idFromName(route.matchId));
          const contextResponse = await postRoomJsonWithRetry(stub, "/context", context);
          if (!contextResponse.ok) return jsonResponse({ error: "room-context-unavailable" }, 502, origin);
        }
        if (mutation.type === "tiebreaker") {
          if (!roomNamespace) return jsonResponse({ error: "room-service-unavailable" }, 503, origin);
          const updated = manifest as Record<string, unknown>;
          const rounds = Array.isArray(updated.rounds) ? updated.rounds as Record<string, unknown>[] : [];
          const activeRoundIndex = typeof updated.tiebreakerRoundId === "string"
            ? rounds.findIndex((round) => round.roundId === updated.tiebreakerRoundId)
            : -1;
          if (activeRoundIndex < 0 || typeof updated.startsAtIso !== "string") {
            return jsonResponse({ error: "tiebreaker-unavailable" }, 409, origin);
          }
          const stub = roomNamespace.get(roomNamespace.idFromName(route.matchId));
          const contextResponse = await postRoomJsonWithRetry(stub, "/activate-tiebreaker", {
            activeRoundIndex, startsAtIso: updated.startsAtIso
          });
          if (!contextResponse.ok) return jsonResponse({ error: "room-context-unavailable" }, 502, origin);
        }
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
        if (identity.matchStatus === "in_progress") {
          const status = await stub.fetch(new Request("https://quiz-room.internal/context-status"));
          const value = await status.json().catch(() => null) as { available?: unknown } | null;
          if (!status.ok) return jsonResponse({ error: "room-service-unavailable" }, 503, origin);
          if (value?.available !== true) {
            return jsonResponse({ error: "room-context-unavailable" }, 409, origin);
          }
        }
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
