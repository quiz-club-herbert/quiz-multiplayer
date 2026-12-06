import { describe, expect, it } from "vitest";
import { readFirebaseConfig } from "../../src/services/firebase-config.js";

describe("Firebase web configuration", () => {
  it("returns the four trimmed values when configuration is complete", () => {
    expect(readFirebaseConfig({
      VITE_FIREBASE_API_KEY: " api-key ",
      VITE_FIREBASE_AUTH_DOMAIN: "quiz.firebaseapp.com",
      VITE_FIREBASE_PROJECT_ID: "quiz-project",
      VITE_FIREBASE_APP_ID: "app-id"
    })).toEqual({
      status: "ready",
      config: {
        apiKey: "api-key",
        authDomain: "quiz.firebaseapp.com",
        projectId: "quiz-project",
        appId: "app-id"
      }
    });
  });

  it("warns and refuses Firebase mode when only part of the config is present", () => {
    const result = readFirebaseConfig({
      VITE_FIREBASE_API_KEY: "api-key",
      VITE_FIREBASE_PROJECT_ID: "quiz-project"
    });

    expect(result).toMatchObject({ status: "partial", config: null });
    if (result.status !== "partial") throw new Error("expected partial Firebase configuration");
    expect(result.warning).toMatch(/Firebase/i);
    expect(result.warning).toContain("VITE_FIREBASE_AUTH_DOMAIN");
  });

  it("uses local mode without a warning when no Firebase value is configured", () => {
    expect(readFirebaseConfig({})).toEqual({ status: "absent", config: null });
  });
});
