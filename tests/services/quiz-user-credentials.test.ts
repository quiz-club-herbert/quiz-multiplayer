import { describe, expect, it } from "vitest";
import {
  isAdminEmail,
  normalizeUsername,
  usernameToAuthEmail
} from "../../src/services/quiz-user-credentials.js";

describe("Quiz Club account identifiers", () => {
  it("normalizes account names without changing their visible spelling elsewhere", () => {
    expect(normalizeUsername("  Herbert.Quiz_2  ")).toBe("herbert.quiz_2");
  });

  it("accepts only safe 3–20 character login names", () => {
    expect(() => normalizeUsername("ab")).toThrow();
    expect(() => normalizeUsername("this-name-is-far-too-long")).toThrow();
    expect(() => normalizeUsername("dois nomes")).toThrow();
    expect(() => normalizeUsername("ana/../admin")).toThrow();
  });

  it("maps usernames to a reserved internal email domain", () => {
    expect(usernameToAuthEmail("Herbert_2")).toBe("herbert_2@members.quiz-club.invalid");
  });

  it("recognizes only the configured admin email, case-insensitively", () => {
    expect(isAdminEmail(" QQuizHerbert@gmail.com ", "qquizherbert@gmail.com")).toBe(true);
    expect(isAdminEmail("friend@gmail.com", "qquizherbert@gmail.com")).toBe(false);
    expect(isAdminEmail(null, "qquizherbert@gmail.com")).toBe(false);
  });
});
