import { describe, expect, it } from "vitest";
import { normalizeMemberInput, normalizePasswordInput } from "../../workers/firebase-admin-api/src/validators.js";

describe("invited account input", () => {
  it("normalizes the login name and accepts a strong initial password", () => {
    expect(normalizeMemberInput({ username: " Ana_7 ", password: "secure-password-123" })).toEqual({
      username: "ana_7",
      password: "secure-password-123"
    });
  });

  it("rejects malformed names and short or oversized passwords", () => {
    expect(() => normalizeMemberInput({ username: "a/b", password: "secure-password-123" })).toThrow();
    expect(() => normalizeMemberInput({ username: "ana", password: "short" })).toThrow();
    expect(() => normalizeMemberInput({ username: "ana", password: "x".repeat(129) })).toThrow();
  });

  it("validates password resets with the same limits as account creation", () => {
    expect(normalizePasswordInput({ password: "safe-new-password-456" })).toBe("safe-new-password-456");
    expect(() => normalizePasswordInput({ password: "tiny" })).toThrow();
    expect(() => normalizePasswordInput(null)).toThrow();
  });
});
