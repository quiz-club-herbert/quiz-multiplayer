import { HttpError } from "./errors.js";
import { normalizeMemberInput, normalizePasswordInput } from "./validators.js";
import type { ResultFile } from "../../../src/types/index.js";

export interface WorkerEnv {
  ALLOWED_ORIGINS?: string;
  ADMIN_EMAIL?: string;
  FIREBASE_PROJECT_ID?: string;
  FIREBASE_API_KEY?: string;
  GOOGLE_SERVICE_ACCOUNT_JSON?: string;
  ROOMS?: RoomNamespaceBinding;
}

export interface RoomNamespaceBinding {
  idFromName(name: string): unknown;
  get(id: any): { fetch(request: Request): Promise<Response> };
}

export interface AdminIdentity {
  uid: string;
  email: string;
}

export interface MemberAccount {
  uid: string;
  username: string;
  active?: boolean;
}

export interface AdminWorkerServices {
  verifyAdmin(token: string, env: WorkerEnv): Promise<AdminIdentity | null>;
  listMembers(env: WorkerEnv): Promise<MemberAccount[]>;
  createMember(username: string, password: string, env: WorkerEnv): Promise<MemberAccount>;
  resetPassword(uid: string, password: string, env: WorkerEnv): Promise<void>;
  removeMember(uid: string, env: WorkerEnv): Promise<void>;
}

export interface RoomIdentity {
  uid: string;
  email: string;
  playerId: string;
  displayName: string;
  isAdmin: boolean;
  matchStatus?: "open" | "in_progress";
}

export type RoomManifestMutation =
  | {
      type: "join";
      playerId: string;
      participant: { playerId: string; displayName: string; avatarId?: string; team?: string };
    }
  | { type: "start"; playerId: string; rounds: unknown; snapshot: unknown; startsAtIso: string }
  | { type: "advance"; playerId: string; rounds: unknown; snapshot: unknown; activeRoundIndex: number; startsAtIso: string }
  | { type: "tiebreaker"; playerId: string };

export interface RoomWorkerServices {
  authorizeRoom(token: string, matchId: string, playerId: string, env: WorkerEnv): Promise<RoomIdentity | null>;
  mutateRoom(token: string, matchId: string, mutation: RoomManifestMutation, env: WorkerEnv): Promise<Record<string, unknown> | null>;
  persistFinalResults?(
    token: string, matchId: string, playerId: string, results: ResultFile[], env: WorkerEnv
  ): Promise<ResultFile[] | null>;
}

function originList(env: WorkerEnv): Set<string> {
  return new Set((env.ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean));
}

function response(
  body: unknown,
  status: number,
  origin: string,
  headers: HeadersInit = {}
): Response {
  const responseHeaders = new Headers(headers);
  responseHeaders.set("access-control-allow-origin", origin);
  responseHeaders.set("access-control-allow-headers", "authorization,content-type");
  responseHeaders.set("access-control-allow-methods", "GET,POST,PUT,DELETE,OPTIONS");
  responseHeaders.set("access-control-max-age", "600");
  responseHeaders.set("cache-control", "no-store");
  responseHeaders.append("vary", "Origin");
  if (status === 204) return new Response(null, { status, headers: responseHeaders });
  responseHeaders.set("content-type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(body), { status, headers: responseHeaders });
}

async function jsonBody(request: Request): Promise<unknown> {
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > 4096) throw new HttpError(413, "request-too-large");
  const text = await request.text();
  if (text.length > 4096) throw new HttpError(413, "request-too-large");
  try { return JSON.parse(text) as unknown; }
  catch { throw new HttpError(400, "invalid-json"); }
}

function uidFromPath(value: string | undefined): string {
  if (!value) throw new HttpError(404, "not-found");
  let uid: string;
  try { uid = decodeURIComponent(value); }
  catch { throw new HttpError(400, "invalid-uid"); }
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid)) throw new HttpError(400, "invalid-uid");
  return uid;
}

export function createAdminWorkerHandler(services: AdminWorkerServices) {
  return async (request: Request, env: WorkerEnv): Promise<Response> => {
    const origin = request.headers.get("origin") ?? "";
    if (!origin || !originList(env).has(origin)) {
      return new Response(null, { status: 403, headers: { "cache-control": "no-store" } });
    }

    if (request.method === "OPTIONS") return response(null, 204, origin);

    const url = new URL(request.url);
    const segments = url.pathname.replace(/\/+$/, "").split("/").filter(Boolean);
    if (segments[0] !== "admin" || segments[1] !== "members") {
      return response({ error: "not-found" }, 404, origin);
    }

    const authorization = request.headers.get("authorization") ?? "";
    const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!token) return response({ error: "authentication-required" }, 401, origin);
    if (token.length > 8192) return response({ error: "invalid-token" }, 413, origin);

    let admin: AdminIdentity | null;
    try { admin = await services.verifyAdmin(token, env); }
    catch { return response({ error: "authentication-unavailable" }, 503, origin); }
    if (!admin) return response({ error: "admin-only" }, 403, origin);

    try {
      if (segments.length === 2 && request.method === "GET") {
        const members = await services.listMembers(env);
        return response(members.map(({ uid, username, active }) => ({ uid, username, active })), 200, origin);
      }

      if (segments.length === 2 && request.method === "POST") {
        const { username, password } = normalizeMemberInput(await jsonBody(request));
        const member = await services.createMember(username, password, env);
        return response({ uid: member.uid, username: member.username }, 201, origin);
      }

      if (segments.length === 4 && segments[3] === "password" && request.method === "PUT") {
        const uid = uidFromPath(segments[2]);
        const password = normalizePasswordInput(await jsonBody(request));
        await services.resetPassword(uid, password, env);
        return response(null, 204, origin);
      }

      if (segments.length === 3 && request.method === "DELETE") {
        const uid = uidFromPath(segments[2]);
        await services.removeMember(uid, env);
        return response(null, 204, origin);
      }

      return response({ error: "not-found" }, 404, origin);
    } catch (error) {
      if (error instanceof HttpError) return response({ error: error.code }, error.status, origin);
      return response({ error: "operation-failed" }, 502, origin);
    }
  };
}
