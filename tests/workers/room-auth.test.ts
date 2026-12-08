import { generateKeyPairSync, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createFirebaseAdminServices } from "../../workers/firebase-admin-api/src/firebase-admin-service.js";

function makeEnv() {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" }
  });
  const projectId = `quiz-room-${randomUUID()}`;
  return {
    ADMIN_EMAIL: "qquizherbert@gmail.com",
    FIREBASE_PROJECT_ID: projectId,
    FIREBASE_API_KEY: "test-api-key",
    GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({
      project_id: projectId,
      client_email: "quiz-worker@test-project.iam.gserviceaccount.com",
      private_key: privateKey
    })
  };
}

function firestoreFileId(path: string) {
  return encodeURIComponent(path).replaceAll(".", "%2E");
}

function documentIdFromUrl(url: URL) {
  return decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
}

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
}

function makeTestService(options: {
  member?: Record<string, unknown> | null;
  roster?: { playerId: string; displayName: string }[];
  token?: { uid: string; email: string; emailVerified: boolean; authTime: number };
} = {}) {
  const env = makeEnv();
  const matchId = "partida_abc123";
  const calls: URL[] = [];
  const manifest = {
    matchId,
    status: "open",
    roster: options.roster ?? [{ playerId: "jogador_member-uid", displayName: "Ana" }]
  };
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    calls.push(url);
    if (url.hostname === "oauth2.googleapis.com") return jsonResponse({ access_token: "google-token", expires_in: 3600 });
    if (url.hostname !== "firestore.googleapis.com") return jsonResponse({}, 404);

    const id = documentIdFromUrl(url);
    if (id === "member-uid") {
      if (options.member === null) return jsonResponse({}, 404);
      return jsonResponse({ fields: options.member ?? {
        username: { stringValue: "ana" },
        active: { booleanValue: true },
        validAfter: { integerValue: "0" }
      } });
    }
    if (id === firestoreFileId(`partidas/${matchId}/partida.json`)) {
      return jsonResponse({ updateTime: "2026-12-06T12:00:00.000001Z", fields: { content: { stringValue: JSON.stringify(manifest) } } });
    }
    return jsonResponse({}, 404);
  }) as unknown as typeof fetch;
  const verifier = vi.fn(async () => options.token ?? {
    uid: "member-uid", email: "ana@members.quiz-club.invalid", emailVerified: false, authTime: 100
  });
  return {
    env,
    matchId,
    calls,
    verifier,
    services: createFirebaseAdminServices(fetcher, verifier),
    fetcher
  };
}

describe("Firebase-backed live room authorization", () => {
  it("authorizes an active member only for their canonical roster identity", async () => {
    const { env, matchId, services } = makeTestService();
    const result = await services.authorizeRoom("member-token", matchId, "jogador_member-uid", env);

    expect(result).toEqual({
      uid: "member-uid",
      email: "ana@members.quiz-club.invalid",
      playerId: "jogador_member-uid",
      displayName: "Ana",
      isAdmin: false,
      matchStatus: "open"
    });
  });

  it("rejects a player ID that does not match the authenticated Firebase UID", async () => {
    const { env, matchId, services, calls } = makeTestService();
    const result = await services.authorizeRoom("member-token", matchId, "jogador_victim", env);

    expect(result).toBeNull();
    expect(calls.some((url) => url.pathname.includes("/members/"))).toBe(false);
  });

  it("rejects revoked or password-reset-stale membership before reading the room roster", async () => {
    const { env, matchId, services, calls } = makeTestService({
      member: {
        username: { stringValue: "ana" },
        active: { booleanValue: true },
        validAfter: { integerValue: "101" }
      }
    });
    const result = await services.authorizeRoom("member-token", matchId, "jogador_member-uid", env);

    expect(result).toBeNull();
    expect(calls.some((url) => documentIdFromUrl(url) === firestoreFileId(`partidas/${matchId}/partida.json`))).toBe(false);
  });

  it("rejects a valid member who has not joined the requested match", async () => {
    const { env, matchId, services } = makeTestService({
      roster: [{ playerId: "jogador_other", displayName: "Other" }]
    });
    const result = await services.authorizeRoom("member-token", matchId, "jogador_member-uid", env);

    expect(result).toBeNull();
  });

  it("rejects an inactive member even if their Firebase ID token is otherwise valid", async () => {
    const { env, matchId, services, calls } = makeTestService({
      member: {
        username: { stringValue: "ana" },
        active: { booleanValue: false },
        validAfter: { integerValue: "0" }
      }
    });
    const result = await services.authorizeRoom("member-token", matchId, "jogador_member-uid", env);

    expect(result).toBeNull();
    expect(calls.some((url) => documentIdFromUrl(url) === firestoreFileId(`partidas/${matchId}/partida.json`))).toBe(false);
  });
});
