import { beforeEach, describe, expect, it, vi } from "vitest";
import { createAdminWorkerHandler } from "../../workers/firebase-admin-api/src/handler.js";

const env = {
  ALLOWED_ORIGINS: "https://quiz-club-herbert.github.io,http://localhost:5173"
};

function makeHandler(isAdmin: boolean) {
  const services = {
    verifyAdmin: vi.fn(async (token: string) => token === "owner-token" && isAdmin
      ? { uid: "owner-uid", email: "qquizherbert@gmail.com" }
      : null),
    listMembers: vi.fn(async () => [{ uid: "member-1", username: "ana" }]),
    createMember: vi.fn(async (username: string, password: string) => ({
      uid: "member-2", username, password
    })),
    resetPassword: vi.fn(async (_uid: string, _password: string) => undefined),
    removeMember: vi.fn(async (_uid: string) => undefined)
  };
  return { handler: createAdminWorkerHandler(services), services };
}

describe("admin account Worker access control", () => {
  it("rejects requests without a valid admin token before listing members", async () => {
    const { handler, services } = makeHandler(false);
    const response = await handler(new Request("https://worker.test/admin/members", {
      headers: { origin: "https://quiz-club-herbert.github.io", authorization: "Bearer owner-token" }
    }), env);

    expect(response.status).toBe(403);
    expect(services.listMembers).not.toHaveBeenCalled();
  });

  it("blocks origins outside the approved Pages and local development URLs", async () => {
    const { handler, services } = makeHandler(true);
    const response = await handler(new Request("https://worker.test/admin/members", {
      headers: { origin: "https://evil.example", authorization: "Bearer owner-token" }
    }), env);

    expect(response.status).toBe(403);
    expect(services.listMembers).not.toHaveBeenCalled();
  });

  it("rejects oversized tokens before running JWT verification", async () => {
    const { handler, services } = makeHandler(true);
    const response = await handler(new Request("https://worker.test/admin/members", {
      headers: {
        origin: "https://quiz-club-herbert.github.io",
        authorization: `Bearer ${"x".repeat(8193)}`
      }
    }), env);

    expect(response.status).toBe(413);
    expect(services.verifyAdmin).not.toHaveBeenCalled();
  });

  it("keeps passwords out of create-account responses", async () => {
    const { handler, services } = makeHandler(true);
    const response = await handler(new Request("https://worker.test/admin/members", {
      method: "POST",
      headers: {
        origin: "https://quiz-club-herbert.github.io",
        authorization: "Bearer owner-token",
        "content-type": "application/json"
      },
      body: JSON.stringify({ username: "ana", password: "secure-password-123" })
    }), env);
    const result = await response.json();

    expect(response.status).toBe(201);
    expect(services.createMember).toHaveBeenCalledWith("ana", "secure-password-123", env);
    expect(result).toEqual({ uid: "member-2", username: "ana" });
    expect(JSON.stringify(result)).not.toContain("secure-password-123");
  });

  it("returns a client error for invalid member credentials", async () => {
    const { handler, services } = makeHandler(true);
    const response = await handler(new Request("https://worker.test/admin/members", {
      method: "POST",
      headers: {
        origin: "https://quiz-club-herbert.github.io",
        authorization: "Bearer owner-token",
        "content-type": "application/json"
      },
      body: JSON.stringify({ username: "bad/name", password: "secure-password-123" })
    }), env);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid-username" });
    expect(services.createMember).not.toHaveBeenCalled();
  });
});
