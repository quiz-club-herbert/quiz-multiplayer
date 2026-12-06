import {
  createRemoteJWKSet,
  importPKCS8,
  jwtVerify,
  SignJWT
} from "jose";
import { HttpError } from "./errors.js";
import type {
  AdminIdentity,
  AdminWorkerServices,
  MemberAccount,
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
  fields?: Record<string, FirestoreValue>;
}

interface FirestoreValue {
  stringValue?: string;
  booleanValue?: boolean;
  integerValue?: string;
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

export function createFirebaseAdminServices(fetcher: typeof fetch = fetch): AdminWorkerServices {
  return {
    async verifyAdmin(token, rawEnv): Promise<AdminIdentity | null> {
      const env = requiredEnv(rawEnv);
      try {
        const { payload } = await jwtVerify(token, FIREBASE_JWKS, {
          issuer: `https://securetoken.google.com/${env.FIREBASE_PROJECT_ID}`,
          audience: env.FIREBASE_PROJECT_ID,
          algorithms: ["RS256"]
        });
        if (typeof payload.sub !== "string" || typeof payload.email !== "string" ||
            payload.email.toLowerCase() !== env.ADMIN_EMAIL.trim().toLowerCase() ||
            payload.email_verified !== true) return null;
        return { uid: payload.sub, email: payload.email };
      } catch { return null; }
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
