import { describe, expect, it, vi } from "vitest";
import { FirebaseAdminApiClient } from "../../src/services/firebase-admin-api.js";

describe("Firebase admin API client", () => {
  it("calls native fetch with the global receiver required by browsers", async () => {
    const browserFetch = function (
      this: unknown,
      _input: RequestInfo | URL,
      _init?: RequestInit
    ): Promise<Response> {
      if (this !== globalThis) throw new TypeError("Illegal invocation");
      return Promise.resolve(new Response("[]", { status: 200 }));
    } as typeof fetch;
    vi.stubGlobal("fetch", browserFetch);

    try {
      const client = new FirebaseAdminApiClient(
        "https://quiz-admin.workers.dev",
        async () => "firebase-id-token"
      );

      await expect(client.listMembers()).resolves.toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("sends admin operations with the current Firebase ID token", async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify({ uid: "uid-1", username: "ana" }), {
        status: 201,
        headers: { "content-type": "application/json" }
      })
    );
    const client = new FirebaseAdminApiClient(
      "https://quiz-admin.workers.dev",
      async () => "firebase-id-token",
      fetcher
    );

    await expect(client.createMember(" Ana ", "secure-password-123")).resolves.toEqual({
      uid: "uid-1",
      username: "ana"
    });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0];
    expect(String(url)).toBe("https://quiz-admin.workers.dev/admin/members");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer firebase-id-token");
    expect(JSON.parse(String(init?.body))).toEqual({ username: " Ana ", password: "secure-password-123" });
  });

  it("does not expose server error bodies to the UI", async () => {
    const fetcher = vi.fn(async () => new Response("private service details", { status: 500 }));
    const client = new FirebaseAdminApiClient(
      "https://quiz-admin.workers.dev",
      async () => "firebase-id-token",
      fetcher
    );

    const error = await client.listMembers().catch((caught) => caught);
    expect(error).toBeInstanceOf(Error);
    if (!(error instanceof Error)) throw new Error("expected a generic client error");
    expect(error.message).toMatch(/não foi possível/i);
    expect(error.message).not.toContain("private service details");
  });
});
