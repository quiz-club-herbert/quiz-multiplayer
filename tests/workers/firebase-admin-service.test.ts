import { generateKeyPairSync, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createFirebaseAdminServices } from "../../workers/firebase-admin-api/src/firebase-admin-service.js";

function makeEnv() {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" }
  });
  return {
    ADMIN_EMAIL: "qquizherbert@gmail.com",
    FIREBASE_PROJECT_ID: `quiz-test-${randomUUID()}`,
    FIREBASE_API_KEY: "test-api-key",
    GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({
      project_id: "placeholder",
      client_email: "quiz-worker@test-project.iam.gserviceaccount.com",
      private_key: privateKey
    })
  };
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" }
  });
}

function withProject(env: ReturnType<typeof makeEnv>) {
  const account = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON) as Record<string, unknown>;
  account.project_id = env.FIREBASE_PROJECT_ID;
  env.GOOGLE_SERVICE_ACCOUNT_JSON = JSON.stringify(account);
  return env;
}

describe("Firebase admin Worker service", () => {
  it("creates a password account and its active membership without returning a password", async () => {
    const env = withProject(makeEnv());
    const calls: { url: URL; init?: RequestInit }[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      calls.push({ url, init });
      if (url.hostname === "oauth2.googleapis.com") return jsonResponse({ access_token: "google-token", expires_in: 3600 });
      if (url.hostname === "identitytoolkit.googleapis.com") return jsonResponse({ localId: "member-uid" });
      if (url.hostname === "firestore.googleapis.com") return jsonResponse({ name: "members/member-uid" });
      return jsonResponse({}, 404);
    }) as unknown as typeof fetch;

    const result = await createFirebaseAdminServices(fetcher).createMember("ana", "secure-password-123", env);
    const authRequest = calls.find((call) => call.url.hostname === "identitytoolkit.googleapis.com")!;
    const memberRequest = calls.find((call) => call.url.hostname === "firestore.googleapis.com")!;

    expect(result).toEqual({ uid: "member-uid", username: "ana", active: true });
    expect(JSON.parse(String(authRequest.init?.body))).toMatchObject({
      email: "ana@members.quiz-club.invalid",
      password: "secure-password-123",
      displayName: "ana"
    });
    expect(JSON.parse(String(memberRequest.init?.body)).fields).toMatchObject({
      username: { stringValue: "ana" },
      active: { booleanValue: true },
      validAfter: { integerValue: "0" }
    });
    expect(JSON.stringify(result)).not.toContain("secure-password-123");
  });

  it("removes a newly created auth account if writing its membership fails", async () => {
    const env = withProject(makeEnv());
    const calls: URL[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      calls.push(url);
      if (url.hostname === "oauth2.googleapis.com") return jsonResponse({ access_token: "google-token", expires_in: 3600 });
      if (url.hostname === "identitytoolkit.googleapis.com" && url.pathname.endsWith("/accounts")) {
        return jsonResponse({ localId: "member-uid" });
      }
      if (url.hostname === "firestore.googleapis.com") return jsonResponse({}, 403);
      return jsonResponse({});
    }) as unknown as typeof fetch;

    await expect(createFirebaseAdminServices(fetcher).createMember("ana", "secure-password-123", env))
      .rejects.toMatchObject({ code: "membership-store-failed" });
    expect(calls.filter((url) => url.hostname === "identitytoolkit.googleapis.com")).toHaveLength(2);
    expect(calls.some((url) => url.pathname.endsWith("/accounts:delete"))).toBe(true);
  });

  it("sets the Firestore authentication boundary before resetting a member password", async () => {
    const env = withProject(makeEnv());
    const calls: { url: URL; init?: RequestInit }[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      calls.push({ url, init });
      if (url.hostname === "oauth2.googleapis.com") return jsonResponse({ access_token: "google-token", expires_in: 3600 });
      if (url.hostname === "firestore.googleapis.com" && init?.method !== "PATCH") {
        return jsonResponse({ fields: {
          username: { stringValue: "ana" },
          active: { booleanValue: true }
        } });
      }
      if (url.hostname === "firestore.googleapis.com") return jsonResponse({});
      if (url.hostname === "identitytoolkit.googleapis.com") return jsonResponse({ localId: "member-uid" });
      return jsonResponse({}, 404);
    }) as unknown as typeof fetch;

    await createFirebaseAdminServices(fetcher).resetPassword("member-uid", "safe-new-password-456", env);
    const membershipPatch = calls.find((call) => call.url.hostname === "firestore.googleapis.com" && call.init?.method === "PATCH")!;
    const identityPatch = calls.find((call) => call.url.hostname === "identitytoolkit.googleapis.com")!;
    const validAfter = JSON.parse(String(membershipPatch.init?.body)).fields.validAfter.integerValue;

    expect(membershipPatch.url.searchParams.get("updateMask.fieldPaths")).toBe("validAfter");
    expect(JSON.parse(String(identityPatch.init?.body))).toMatchObject({
      localId: "member-uid",
      password: "safe-new-password-456",
      validSince: validAfter
    });
  });

  it("refuses to delete an auth account that has no invited-member document", async () => {
    const env = withProject(makeEnv());
    const calls: URL[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      calls.push(url);
      if (url.hostname === "oauth2.googleapis.com") return jsonResponse({ access_token: "google-token", expires_in: 3600 });
      if (url.hostname === "firestore.googleapis.com") return jsonResponse({}, 404);
      return jsonResponse({});
    }) as unknown as typeof fetch;

    await expect(createFirebaseAdminServices(fetcher).removeMember("admin-uid", env))
      .rejects.toMatchObject({ code: "member-not-found" });
    expect(calls.some((url) => url.pathname.endsWith("accounts:delete"))).toBe(false);
  });
});
