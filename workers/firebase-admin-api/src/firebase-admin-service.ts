import {
  createRemoteJWKSet,
  importPKCS8,
  jwtVerify,
  SignJWT
} from "jose";
import { snapshotHash } from "../../../src/core/question-engine.js";
import type { ResultFile, Snapshot } from "../../../src/types/index.js";
import { HttpError } from "./errors.js";
import type {
  AdminIdentity,
  AdminWorkerServices,
  MemberAccount,
  RoomManifestMutation,
  RoomIdentity,
  RoomWorkerServices,
  WorkerEnv
} from "./handler.js";

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const FIREBASE_JWKS = createRemoteJWKSet(new URL(
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"
));
const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/identitytoolkit",
  "https://www.googleapis.com/auth/datastore"
].join(" ");
const MAX_ROOM_SNAPSHOT_BYTES = 800 * 1024;

interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

interface FirebaseAdminEnv extends WorkerEnv {
  ADMIN_EMAIL: string;
  FIREBASE_PROJECT_ID: string;
  FIREBASE_API_KEY: string;
  GOOGLE_SERVICE_ACCOUNT_JSON: string;
}

interface GoogleTokenResponse {
  access_token?: string;
  expires_in?: number;
}

interface ToolkitErrorResponse {
  error?: { message?: string };
}

interface FirestoreListResponse {
  documents?: FirestoreDocument[];
  nextPageToken?: string;
}

interface FirestoreDocument {
  name?: string;
  updateTime?: string;
  fields?: Record<string, FirestoreValue>;
}

interface FirestoreValue {
  stringValue?: string;
  booleanValue?: boolean;
  integerValue?: string;
}

export interface FirebaseTokenClaims {
  uid: string;
  email: string;
  emailVerified: boolean;
  authTime: number;
}

export type FirebaseTokenVerifier = (token: string, projectId: string) => Promise<FirebaseTokenClaims | null>;

interface RoomManifest {
  matchId?: unknown;
  status?: unknown;
  createdBy?: unknown;
  roster?: unknown;
  rounds?: unknown;
  snapshotHash?: unknown;
  tiebreakerRoundId?: unknown;
  tiebreakerActive?: unknown;
  activeRoundIndex?: unknown;
  resultsFinalized?: unknown;
}

const accessTokens = new Map<string, { token: string; expiresAt: number }>();

function requiredEnv(env: WorkerEnv): FirebaseAdminEnv {
  const value = env as Partial<FirebaseAdminEnv>;
  if (!value.ADMIN_EMAIL || !value.FIREBASE_PROJECT_ID || !value.FIREBASE_API_KEY || !value.GOOGLE_SERVICE_ACCOUNT_JSON) {
    throw new HttpError(503, "admin-service-not-configured");
  }
  return value as FirebaseAdminEnv;
}

function parseServiceAccount(env: FirebaseAdminEnv): ServiceAccount {
  let account: ServiceAccount;
  try { account = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON) as ServiceAccount; }
  catch { throw new HttpError(503, "admin-service-not-configured"); }
  if (!account.client_email || !account.private_key || account.project_id !== env.FIREBASE_PROJECT_ID) {
    throw new HttpError(503, "admin-service-not-configured");
  }
  return account;
}

async function getGoogleAccessToken(env: FirebaseAdminEnv, fetcher: typeof fetch): Promise<string> {
  const cached = accessTokens.get(env.FIREBASE_PROJECT_ID);
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;

  const serviceAccount = parseServiceAccount(env);
  let key;
  try { key = await importPKCS8(serviceAccount.private_key.replace(/\\n/g, "\n"), "RS256"); }
  catch { throw new HttpError(503, "admin-service-not-configured"); }
  const assertion = await new SignJWT({ scope: GOOGLE_SCOPES })
    .setProtectedHeader({ alg: "RS256", typ: "JWT" })
    .setIssuer(serviceAccount.client_email)
    .setAudience(GOOGLE_TOKEN_URL)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(key);
  const body = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion
  });
  let response: Response;
  try {
    response = await fetcher(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body
    });
  } catch { throw new HttpError(502, "google-auth-unavailable"); }
  if (!response.ok) throw new HttpError(502, "google-auth-unavailable");
  const result = await response.json() as GoogleTokenResponse;
  if (!result.access_token) throw new HttpError(502, "google-auth-unavailable");
  accessTokens.set(env.FIREBASE_PROJECT_ID, {
    token: result.access_token,
    expiresAt: Date.now() + Math.max(1, (result.expires_in ?? 3600) - 60) * 1000
  });
  return result.access_token;
}

async function firebaseAdminFetch(
  path: string,
  env: FirebaseAdminEnv,
  fetcher: typeof fetch,
  init: RequestInit = {}
): Promise<Response> {
  const token = await getGoogleAccessToken(env, fetcher);
  const response = await fetcher(path, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      ...init.headers
    }
  });
  return response;
}

async function parseToolkitError(response: Response): Promise<string> {
  try {
    const body = await response.json() as ToolkitErrorResponse;
    return body.error?.message ?? "";
  } catch { return ""; }
}

function identityToolkitUrl(env: FirebaseAdminEnv, method: string): string {
  return `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(env.FIREBASE_PROJECT_ID)}/${method}?key=${encodeURIComponent(env.FIREBASE_API_KEY)}`;
}

async function identityToolkitPost<T>(
  method: string,
  data: Record<string, unknown>,
  env: FirebaseAdminEnv,
  fetcher: typeof fetch,
  options: { missingIsOk?: boolean } = {}
): Promise<T | null> {
  const response = await firebaseAdminFetch(identityToolkitUrl(env, method), env, fetcher, {
    method: "POST",
    body: JSON.stringify(data)
  });
  if (response.ok) return await response.json() as T;
  const detail = await parseToolkitError(response);
  if (options.missingIsOk && /USER_NOT_FOUND|USER_NOT_EXIST/i.test(detail)) return null;
  if (/EMAIL_EXISTS/i.test(detail)) throw new HttpError(409, "username-already-exists");
  if (/USER_NOT_FOUND|USER_NOT_EXIST/i.test(detail)) throw new HttpError(404, "member-not-found");
  if (response.status === 401 || response.status === 403) throw new HttpError(502, "firebase-admin-permission-denied");
  throw new HttpError(502, "firebase-auth-operation-failed");
}

function firestoreBase(env: FirebaseAdminEnv): string {
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(env.FIREBASE_PROJECT_ID)}/databases/(default)/documents`;
}

function memberDocumentUrl(env: FirebaseAdminEnv, uid: string): string {
  return `${firestoreBase(env)}/members/${encodeURIComponent(uid)}`;
}

function memberFieldUrl(env: FirebaseAdminEnv, uid: string, field: string): string {
  const url = new URL(memberDocumentUrl(env, uid));
  url.searchParams.set("updateMask.fieldPaths", field);
  return url.toString();
}

function roomManifestUrl(env: FirebaseAdminEnv, matchId: string): string {
  const path = `partidas/${matchId}/partida.json`;
  const documentId = encodeURIComponent(path).replaceAll(".", "%2E");
  return `${firestoreBase(env)}/files/${encodeURIComponent(documentId)}`;
}

function logicalDocumentId(path: string): string {
  return encodeURIComponent(path).replaceAll(".", "%2E");
}

function roomFileFields(path: string, content: string): Record<string, unknown> {
  const segments = path.split("/");
  const name = segments.at(-1)!;
  const parentPath = segments.slice(0, -1).join("/");
  const ancestors = segments.slice(0, -1).map((_, index) => segments.slice(0, index + 1).join("/"));
  return {
    id: { stringValue: logicalDocumentId(path) },
    path: { stringValue: path },
    name: { stringValue: name },
    content: { stringValue: content },
    parentPath: { stringValue: parentPath },
    modifiedTime: { stringValue: new Date().toISOString() },
    ancestors: { arrayValue: { values: ancestors.map((value) => ({ stringValue: value })) } }
  };
}

function fileDocumentUrl(env: FirebaseAdminEnv, path: string): string {
  return `${firestoreBase(env)}/files/${encodeURIComponent(logicalDocumentId(path))}`;
}

async function patchFile(
  path: string,
  content: string,
  env: FirebaseAdminEnv,
  fetcher: typeof fetch,
  updateTime?: string
): Promise<boolean> {
  const url = new URL(fileDocumentUrl(env, path));
  if (updateTime) url.searchParams.set("currentDocument.updateTime", updateTime);
  const response = await firebaseAdminFetch(url.toString(), env, fetcher, {
    method: "PATCH",
    body: JSON.stringify({ fields: roomFileFields(path, content) })
  });
  if (response.status === 409 || response.status === 412) return false;
  if (!response.ok) throw new HttpError(502, "membership-store-failed");
  return true;
}

async function readRoomFile(
  env: FirebaseAdminEnv,
  path: string,
  fetcher: typeof fetch
): Promise<{ content: string; updateTime: string } | null> {
  const response = await firebaseAdminFetch(fileDocumentUrl(env, path), env, fetcher);
  if (response.status === 404) return null;
  if (!response.ok) throw new HttpError(502, "room-file-unavailable");
  const document = await response.json() as FirestoreDocument;
  const content = document.fields?.content?.stringValue;
  if (typeof content !== "string" || typeof document.updateTime !== "string") return null;
  return { content, updateTime: document.updateTime };
}

async function commitRoomStart(
  env: FirebaseAdminEnv,
  matchId: string,
  snapshotContent: string,
  manifestContent: string,
  manifestUpdateTime: string,
  snapshotUpdateTime: string | null,
  fetcher: typeof fetch
): Promise<boolean> {
  const snapshotPath = `partidas/${matchId}/perguntas_snapshot.json`;
  const manifestPath = `partidas/${matchId}/partida.json`;
  const indexFields = {
    matchId: { stringValue: matchId },
    open: { booleanValue: true },
    manifest: { stringValue: manifestContent },
    modifiedTime: { stringValue: new Date().toISOString() }
  };
  const response = await firebaseAdminFetch(`${firestoreBase(env)}:commit`, env, fetcher, {
    method: "POST",
    body: JSON.stringify({ writes: [
      {
        update: {
          name: `${firestoreBase(env)}/files/${logicalDocumentId(snapshotPath)}`,
          fields: roomFileFields(snapshotPath, snapshotContent)
        },
        currentDocument: snapshotUpdateTime ? { updateTime: snapshotUpdateTime } : { exists: false }
      },
      {
        update: {
          name: `${firestoreBase(env)}/files/${logicalDocumentId(manifestPath)}`,
          fields: roomFileFields(manifestPath, manifestContent)
        },
        currentDocument: { updateTime: manifestUpdateTime }
      },
      {
        update: {
          name: `${firestoreBase(env)}/openMatches/${logicalDocumentId(matchId)}`,
          fields: indexFields
        }
      }
    ] })
  });
  if (response.ok) return true;
  const detail = await response.text().catch(() => "");
  if (response.status === 409 || response.status === 412 || /ABORTED|FAILED_PRECONDITION/i.test(detail)) {
    return false;
  }
  throw new HttpError(502, "room-start-commit-failed");
}

async function commitRoomManifestUpdate(
  env: FirebaseAdminEnv,
  matchId: string,
  manifestContent: string,
  manifestUpdateTime: string,
  manifest: Record<string, unknown>,
  fetcher: typeof fetch
): Promise<boolean> {
  const manifestPath = `partidas/${matchId}/partida.json`;
  const indexFields = {
    matchId: { stringValue: matchId },
    open: { booleanValue: manifest.status === "open" || manifest.status === "in_progress" },
    manifest: { stringValue: manifestContent },
    modifiedTime: { stringValue: new Date().toISOString() }
  };
  const response = await firebaseAdminFetch(`${firestoreBase(env)}:commit`, env, fetcher, {
    method: "POST",
    body: JSON.stringify({ writes: [
      {
        update: {
          name: `${firestoreBase(env)}/files/${logicalDocumentId(manifestPath)}`,
          fields: roomFileFields(manifestPath, manifestContent)
        },
        currentDocument: { updateTime: manifestUpdateTime }
      },
      {
        update: {
          name: `${firestoreBase(env)}/openMatches/${logicalDocumentId(matchId)}`,
          fields: indexFields
        }
      }
    ] })
  });
  if (response.ok) return true;
  const detail = await response.text().catch(() => "");
  if (response.status === 409 || response.status === 412 || /ABORTED|FAILED_PRECONDITION/i.test(detail)) {
    return false;
  }
  throw new HttpError(502, "room-manifest-update-failed");
}

async function firestoreRequest(
  url: string,
  env: FirebaseAdminEnv,
  fetcher: typeof fetch,
  init: RequestInit = {}
): Promise<Response> {
  const response = await firebaseAdminFetch(url, env, fetcher, init);
  if (!response.ok) throw new HttpError(502, "membership-store-failed");
  return response;
}

function accountFromDocument(document: FirestoreDocument): MemberAccount | null {
  const uid = document.name?.split("/").at(-1);
  const username = document.fields?.username?.stringValue;
  if (!uid || !username) return null;
  return {
    uid,
    username,
    active: document.fields?.active?.booleanValue === true
  };
}

async function verifyFirebaseToken(token: string, projectId: string): Promise<FirebaseTokenClaims | null> {
  try {
    const { payload } = await jwtVerify(token, FIREBASE_JWKS, {
      issuer: `https://securetoken.google.com/${projectId}`,
      audience: projectId,
      algorithms: ["RS256"]
    });
    if (typeof payload.sub !== "string" || typeof payload.email !== "string" ||
        typeof payload.auth_time !== "number") return null;
    return {
      uid: payload.sub,
      email: payload.email,
      emailVerified: payload.email_verified === true,
      authTime: payload.auth_time
    };
  } catch { return null; }
}

export function createFirebaseAdminServices(
  fetcher: typeof fetch = fetch,
  tokenVerifier: FirebaseTokenVerifier = verifyFirebaseToken
): AdminWorkerServices & RoomWorkerServices {
  async function authenticateRoomMember(token: string, playerId: string, rawEnv: WorkerEnv) {
    const env = requiredEnv(rawEnv);
    const identity = await tokenVerifier(token, env.FIREBASE_PROJECT_ID);
    if (!identity || playerId !== `jogador_${identity.uid}`) return null;

    const isAdmin = identity.emailVerified &&
      identity.email.toLowerCase() === env.ADMIN_EMAIL.trim().toLowerCase();
    if (!isAdmin) {
      const memberResponse = await firebaseAdminFetch(memberDocumentUrl(env, identity.uid), env, fetcher);
      if (memberResponse.status === 404) return null;
      if (!memberResponse.ok) throw new HttpError(502, "membership-store-failed");
      const member = await memberResponse.json() as FirestoreDocument;
      const fields = member.fields;
      const validAfter = Number(fields?.validAfter?.integerValue ?? "0");
      if (!fields?.username?.stringValue || fields.active?.booleanValue !== true ||
          !Number.isFinite(validAfter) || identity.authTime <= validAfter) return null;
    }
    return { env, identity, isAdmin };
  }

  async function readRoomManifest(env: FirebaseAdminEnv, matchId: string) {
    const response = await firebaseAdminFetch(roomManifestUrl(env, matchId), env, fetcher);
    if (response.status === 404) return null;
    if (!response.ok) throw new HttpError(502, "room-manifest-unavailable");
    const document = await response.json() as FirestoreDocument;
    const content = document.fields?.content?.stringValue;
    if (typeof content !== "string" || !document.updateTime) return null;
    let manifest: RoomManifest;
    try { manifest = JSON.parse(content) as RoomManifest; }
    catch { return null; }
    if (manifest.matchId !== matchId || !Array.isArray(manifest.roster)) return null;
    return { manifest, updateTime: document.updateTime };
  }

  async function updateRoomManifest(
    env: FirebaseAdminEnv,
    matchId: string,
    update: (current: RoomManifest) => RoomManifest
  ): Promise<RoomManifest> {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const current = await readRoomManifest(env, matchId);
      if (!current) throw new HttpError(404, "room-not-found");
      const updated = update(current.manifest);
      const content = JSON.stringify(updated, null, 2);
      if (await commitRoomManifestUpdate(
        env, matchId, content, current.updateTime, updated as Record<string, unknown>, fetcher
      )) return updated;
    }
    throw new HttpError(409, "room-manifest-conflict");
  }

  return {
    async verifyAdmin(token, rawEnv): Promise<AdminIdentity | null> {
      const env = requiredEnv(rawEnv);
      const identity = await tokenVerifier(token, env.FIREBASE_PROJECT_ID);
      if (!identity || !identity.emailVerified ||
          identity.email.toLowerCase() !== env.ADMIN_EMAIL.trim().toLowerCase()) return null;
      return { uid: identity.uid, email: identity.email };
    },

    async authorizeRoom(token, matchId, playerId, rawEnv): Promise<RoomIdentity | null> {
      if (!/^partida_[A-Za-z0-9-]{1,80}$/.test(matchId)) return null;
      const authenticated = await authenticateRoomMember(token, playerId, rawEnv);
      if (!authenticated) return null;
      const { env, identity, isAdmin } = authenticated;
      const result = await readRoomManifest(env, matchId);
      if (!result) return null;
      const { manifest } = result;
      if (manifest.matchId !== matchId ||
          (manifest.status !== "open" && manifest.status !== "in_progress") ||
          !Array.isArray(manifest.roster)) return null;
      const rosterMember = manifest.roster.find((entry): entry is Record<string, unknown> =>
        !!entry && typeof entry === "object" && !Array.isArray(entry) &&
        (entry as Record<string, unknown>).playerId === playerId);
      if (!rosterMember || typeof rosterMember.displayName !== "string" || !rosterMember.displayName.trim()) return null;
      return {
        uid: identity.uid,
        email: identity.email,
        playerId,
        displayName: rosterMember.displayName,
        isAdmin,
        matchStatus: manifest.status
      };
    },

    async mutateRoom(token, matchId, mutation: RoomManifestMutation, rawEnv): Promise<Record<string, unknown> | null> {
      if (!/^partida_[A-Za-z0-9-]{1,80}$/.test(matchId)) return null;
      const authenticated = await authenticateRoomMember(token, mutation.playerId, rawEnv);
      if (!authenticated) return null;
      const { env, isAdmin } = authenticated;
      const existing = await readRoomManifest(env, matchId);
      if (!existing) throw new HttpError(404, "room-not-found");

      if (mutation.type === "join") {
        const participant = mutation.participant;
        if (participant.playerId !== mutation.playerId || !participant.displayName.trim() ||
            participant.displayName.length > 80 ||
            (participant.avatarId !== undefined && participant.avatarId.length > 40) ||
            (participant.team !== undefined && participant.team.length > 40)) {
          throw new HttpError(400, "invalid-room-participant");
        }
        if (existing.manifest.status !== "open") throw new HttpError(409, "room-not-open");
        const updated = await updateRoomManifest(env, matchId, (current) => {
          if (current.status !== "open") throw new HttpError(409, "room-not-open");
          const roster = current.roster as Record<string, unknown>[];
          const previous = roster.find((entry) => entry.playerId === mutation.playerId);
          const nextParticipant = {
            playerId: participant.playerId,
            displayName: participant.displayName.trim(),
            ...(participant.avatarId ? { avatarId: participant.avatarId } : {}),
            ...(participant.team ? { team: participant.team } : previous?.team ? { team: previous.team as string } : {})
          };
          const nextRoster = previous
            ? roster.map((entry) => entry.playerId === mutation.playerId ? nextParticipant : entry)
            : [...roster, nextParticipant];
          return { ...current, roster: nextRoster };
        });
        const participantPath = `partidas/${matchId}/participantes/${participant.playerId}.json`;
        const participantSaved = await patchFile(participantPath, JSON.stringify(participant), env, fetcher);
        if (!participantSaved) throw new HttpError(502, "membership-store-failed");
        return updated as Record<string, unknown>;
      }

      const canManage = isAdmin || existing.manifest.createdBy === mutation.playerId;
      if (!canManage) return null;

      if (mutation.type === "start") {
        if (!Array.isArray(mutation.rounds) || !mutation.snapshot || typeof mutation.snapshot !== "object" ||
            Array.isArray(mutation.snapshot) || (mutation.snapshot as Record<string, unknown>).matchId !== matchId ||
            !Array.isArray((mutation.snapshot as Record<string, unknown>).rounds) ||
            !Number.isFinite(Date.parse(mutation.startsAtIso))) {
          throw new HttpError(400, "invalid-room-start");
        }
        const snapshot = mutation.snapshot as Snapshot;
        const snapshotContent = JSON.stringify(snapshot, null, 2);
        const nextSnapshotHash = snapshotHash(snapshot);
        if (new TextEncoder().encode(snapshotContent).byteLength >= MAX_ROOM_SNAPSHOT_BYTES) {
          throw new HttpError(413, "snapshot-too-large");
        }
        if (existing.manifest.status === "in_progress" && existing.manifest.activeRoundIndex === 0 &&
            existing.manifest.snapshotHash === nextSnapshotHash &&
            JSON.stringify(existing.manifest.rounds) === JSON.stringify(mutation.rounds)) {
          return existing.manifest as Record<string, unknown>;
        }
        if (existing.manifest.status !== "open") throw new HttpError(409, "room-not-open");
        for (let attempt = 0; attempt < 4; attempt += 1) {
          const current = await readRoomManifest(env, matchId);
          if (!current) throw new HttpError(404, "room-not-found");
          if (current.manifest.status === "in_progress" && current.manifest.activeRoundIndex === 0 &&
              current.manifest.snapshotHash === nextSnapshotHash &&
              JSON.stringify(current.manifest.rounds) === JSON.stringify(mutation.rounds)) {
            return current.manifest as Record<string, unknown>;
          }
          if (current.manifest.status !== "open") throw new HttpError(409, "room-not-open");
          const snapshotFile = await readRoomFile(
            env, `partidas/${matchId}/perguntas_snapshot.json`, fetcher
          );
          const started = {
            ...current.manifest,
            rounds: mutation.rounds,
            snapshotHash: nextSnapshotHash,
            status: "in_progress",
            startsAtIso: mutation.startsAtIso,
            activeRoundIndex: 0,
            tiebreakerActive: false,
            resultsFinalized: false
          };
          const startedContent = JSON.stringify(started, null, 2);
          if (await commitRoomStart(
            env, matchId, snapshotContent, startedContent, current.updateTime,
            snapshotFile?.updateTime ?? null, fetcher
          )) return started;
        }
        throw new HttpError(409, "room-manifest-conflict");
      }

      if (mutation.type === "advance") {
        const currentRoundIndex = Number.isInteger(existing.manifest.activeRoundIndex)
          ? Number(existing.manifest.activeRoundIndex) : 0;
        const rounds = mutation.rounds as Record<string, unknown>[];
        const snapshot = mutation.snapshot as Snapshot;
        const nextSnapshotHash = snapshotHash(snapshot);
        if (existing.manifest.status === "in_progress" && currentRoundIndex === mutation.activeRoundIndex &&
            existing.manifest.snapshotHash === nextSnapshotHash &&
            JSON.stringify(existing.manifest.rounds) === JSON.stringify(rounds)) {
          return existing.manifest as Record<string, unknown>;
        }
        const tiebreakerIndex = rounds.findIndex((round) => round.roundId === existing.manifest.tiebreakerRoundId);
        if (existing.manifest.status !== "in_progress" ||
            mutation.activeRoundIndex !== currentRoundIndex + 1 ||
            mutation.activeRoundIndex >= rounds.length ||
            (tiebreakerIndex >= 0 && mutation.activeRoundIndex >= tiebreakerIndex) ||
            snapshot.matchId !== matchId || snapshot.rounds.length !== rounds.length ||
            !Number.isFinite(Date.parse(mutation.startsAtIso))) {
          throw new HttpError(409, "round-advance-unavailable");
        }
        const snapshotContent = JSON.stringify(snapshot, null, 2);
        if (new TextEncoder().encode(snapshotContent).byteLength >= MAX_ROOM_SNAPSHOT_BYTES) {
          throw new HttpError(413, "snapshot-too-large");
        }
        for (let attempt = 0; attempt < 4; attempt += 1) {
          const current = await readRoomManifest(env, matchId);
          if (!current) throw new HttpError(404, "room-not-found");
          const activeIndex = Number.isInteger(current.manifest.activeRoundIndex)
            ? Number(current.manifest.activeRoundIndex) : 0;
          if (current.manifest.status === "in_progress" && activeIndex === mutation.activeRoundIndex &&
              current.manifest.snapshotHash === nextSnapshotHash &&
              JSON.stringify(current.manifest.rounds) === JSON.stringify(rounds)) {
            return current.manifest as Record<string, unknown>;
          }
          if (current.manifest.status !== "in_progress" || activeIndex + 1 !== mutation.activeRoundIndex) {
            throw new HttpError(409, "round-advance-unavailable");
          }
          const snapshotFile = await readRoomFile(env, `partidas/${matchId}/perguntas_snapshot.json`, fetcher);
          const updated = {
            ...current.manifest,
            rounds,
            snapshotHash: nextSnapshotHash,
            startsAtIso: mutation.startsAtIso,
            activeRoundIndex: mutation.activeRoundIndex,
            resultsFinalized: false
          };
          if (await commitRoomStart(
            env, matchId, snapshotContent, JSON.stringify(updated, null, 2), current.updateTime,
            snapshotFile?.updateTime ?? null, fetcher
          )) return updated;
        }
        throw new HttpError(409, "room-manifest-conflict");
      }

      if (mutation.type === "tiebreaker") {
        if (existing.manifest.status === "in_progress" && existing.manifest.tiebreakerActive === true &&
            typeof existing.manifest.tiebreakerRoundId === "string" && existing.manifest.tiebreakerRoundId) {
          return existing.manifest as Record<string, unknown>;
        }
        if (existing.manifest.status !== "in_progress" ||
            typeof existing.manifest.tiebreakerRoundId !== "string" || !existing.manifest.tiebreakerRoundId ||
            existing.manifest.tiebreakerActive === true) {
          throw new HttpError(409, "tiebreaker-unavailable");
        }
        return await updateRoomManifest(env, matchId, (current) => {
          if (current.status !== "in_progress" || typeof current.tiebreakerRoundId !== "string" ||
              !current.tiebreakerRoundId || current.tiebreakerActive === true) {
            throw new HttpError(409, "tiebreaker-unavailable");
          }
          return {
            ...current, tiebreakerActive: true, resultsFinalized: false,
            startsAtIso: new Date(Date.now() + 3000).toISOString()
          };
        }) as Record<string, unknown>;
      }
      return null;
    },

    async persistFinalResults(token, matchId, playerId, results, rawEnv): Promise<ResultFile[] | null> {
      if (!/^partida_[A-Za-z0-9-]{1,80}$/.test(matchId)) return null;
      const authenticated = await authenticateRoomMember(token, playerId, rawEnv);
      if (!authenticated) return null;
      const { env } = authenticated;
      const initial = await readRoomManifest(env, matchId);
      if (!initial || initial.manifest.status !== "in_progress" ||
          !Array.isArray(initial.manifest.roster) || !Array.isArray(results) ||
          results.length !== initial.manifest.roster.length) {
        throw new HttpError(409, "room-final-results-incomplete");
      }
      const snapshotFile = await readRoomFile(env, `partidas/${matchId}/perguntas_snapshot.json`, fetcher);
      if (!snapshotFile) throw new HttpError(409, "room-final-results-invalid");
      let snapshot: Snapshot;
      try { snapshot = JSON.parse(snapshotFile.content) as Snapshot; }
      catch { throw new HttpError(409, "room-final-results-invalid"); }
      if (snapshot.matchId !== matchId || !Array.isArray(snapshot.rounds) ||
          typeof initial.manifest.snapshotHash !== "string" ||
          snapshotHash(snapshot) !== initial.manifest.snapshotHash) {
        throw new HttpError(409, "room-final-results-invalid");
      }
      const resultByPlayer = new Map(results.map((result) => [result.playerId, result]));
      const roster = initial.manifest.roster.flatMap((entry) => {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
        const member = entry as Record<string, unknown>;
        return typeof member.playerId === "string" && typeof member.displayName === "string"
          ? [{ playerId: member.playerId, displayName: member.displayName }]
          : [];
      });
      if (roster.length !== initial.manifest.roster.length ||
          roster.some((member) => !resultByPlayer.has(member.playerId))) {
        throw new HttpError(409, "room-final-results-invalid");
      }
      const finalizedAt = new Date().toISOString();
      const finalResults: ResultFile[] = roster.map((member) => {
        const result = resultByPlayer.get(member.playerId)!;
        if (result.matchId !== matchId || result.playerId !== member.playerId || result.status !== "finished" ||
            !Number.isInteger(result.revision) || result.revision < 0 || !Number.isInteger(result.currentRound) ||
            !Array.isArray(result.answers) || result.answers.length > 500) {
          throw new HttpError(409, "room-final-results-invalid");
        }
        return {
          schemaVersion: "1.0.0",
          matchId,
          playerId: member.playerId,
          revision: result.revision,
          currentRound: result.currentRound,
          status: "finished",
          answers: result.answers,
          ...(Number.isInteger(result.powerCharges) ? { powerCharges: Math.max(0, Math.min(3, result.powerCharges!)) } : {}),
          ...(Array.isArray(result.powerAwardedRounds)
            ? { powerAwardedRounds: result.powerAwardedRounds.filter(Number.isInteger) } : {}),
          ...(Array.isArray(result.usedPowerQuestionIds)
            ? { usedPowerQuestionIds: result.usedPowerQuestionIds.filter((value): value is string => typeof value === "string") } : {}),
          updatedAtIso: finalizedAt
        };
      });

      await Promise.all(finalResults.map((result) => {
        const suffix = result.playerId.replace(/^jogador_/, "");
        return patchFile(`partidas/${matchId}/resultados/jogador_${suffix}.json`,
          JSON.stringify(result, null, 2), env, fetcher);
      }));
      await updateRoomManifest(env, matchId, (current) => {
        if (current.status !== "in_progress" || current.snapshotHash !== initial.manifest.snapshotHash ||
            current.tiebreakerActive !== initial.manifest.tiebreakerActive) {
          throw new HttpError(409, "room-finalize-conflict");
        }
        return { ...current, resultsFinalized: true };
      });
      return finalResults;
    },

    async listMembers(rawEnv): Promise<MemberAccount[]> {
      const env = requiredEnv(rawEnv);
      const members: MemberAccount[] = [];
      let nextPageToken: string | null = null;
      for (let page = 0; page < 10; page += 1) {
        const url = new URL(`${firestoreBase(env)}/members`);
        url.searchParams.set("pageSize", "100");
        if (nextPageToken) url.searchParams.set("pageToken", nextPageToken);
        const response = await firestoreRequest(url.toString(), env, fetcher);
        const pageResult = await response.json() as FirestoreListResponse;
        for (const document of pageResult.documents ?? []) {
          const member = accountFromDocument(document);
          if (member) members.push(member);
        }
        nextPageToken = pageResult.nextPageToken ?? null;
        if (!nextPageToken) return members.sort((a, b) => a.username.localeCompare(b.username));
      }
      throw new HttpError(502, "member-list-too-large");
    },

    async createMember(username, password, rawEnv): Promise<MemberAccount> {
      const env = requiredEnv(rawEnv);
      const email = `${username}@members.quiz-club.invalid`;
      const created = await identityToolkitPost<{ localId?: string }>(
        "accounts",
        { email, password, displayName: username, emailVerified: false },
        env,
        fetcher
      );
      if (!created?.localId) throw new HttpError(502, "firebase-auth-operation-failed");

      try {
        await firestoreRequest(memberDocumentUrl(env, created.localId), env, fetcher, {
          method: "PATCH",
          body: JSON.stringify({ fields: {
            username: { stringValue: username },
            active: { booleanValue: true },
            validAfter: { integerValue: "0" },
            createdAt: { timestampValue: new Date().toISOString() }
          } })
        });
      } catch {
        try {
          await identityToolkitPost("accounts:delete", { localId: created.localId }, env, fetcher);
        } catch { /* account is unreachable without the membership document */ }
        throw new HttpError(502, "membership-store-failed");
      }
      return { uid: created.localId, username, active: true };
    },

    async resetPassword(uid, password, rawEnv): Promise<void> {
      const env = requiredEnv(rawEnv);
      const current = await firebaseAdminFetch(memberDocumentUrl(env, uid), env, fetcher);
      if (current.status === 404) throw new HttpError(404, "member-not-found");
      if (!current.ok) throw new HttpError(502, "membership-store-failed");
      const currentData = await current.json() as FirestoreDocument;
      if (typeof currentData.fields?.username?.stringValue !== "string") {
        throw new HttpError(404, "member-not-found");
      }
      if (currentData.fields?.active?.booleanValue !== true) {
        throw new HttpError(409, "member-not-active");
      }
      const validAfter = Math.floor(Date.now() / 1000);
      await firestoreRequest(memberFieldUrl(env, uid, "validAfter"), env, fetcher, {
        method: "PATCH",
        body: JSON.stringify({ fields: { validAfter: { integerValue: String(validAfter) } } })
      });
      await identityToolkitPost("accounts:update", {
        localId: uid,
        password,
        validSince: String(validAfter),
        returnSecureToken: false
      }, env, fetcher);
    },

    async removeMember(uid, rawEnv): Promise<void> {
      const env = requiredEnv(rawEnv);
      const current = await firebaseAdminFetch(memberDocumentUrl(env, uid), env, fetcher);
      if (current.status === 404) throw new HttpError(404, "member-not-found");
      if (!current.ok) throw new HttpError(502, "membership-store-failed");
      const currentData = await current.json() as FirestoreDocument;
      if (typeof currentData.fields?.username?.stringValue !== "string") {
        throw new HttpError(404, "member-not-found");
      }
      await firestoreRequest(memberFieldUrl(env, uid, "active"), env, fetcher, {
        method: "PATCH",
        body: JSON.stringify({ fields: { active: { booleanValue: false } } })
      });
      await identityToolkitPost("accounts:delete", { localId: uid }, env, fetcher, { missingIsOk: true });
      const response = await firebaseAdminFetch(memberDocumentUrl(env, uid), env, fetcher, { method: "DELETE" });
      if (!response.ok && response.status !== 404) throw new HttpError(502, "membership-store-failed");
    }
  };
}
