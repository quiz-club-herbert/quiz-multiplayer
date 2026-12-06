import { normalizeUsername } from "../../../src/services/quiz-user-credentials.js";
import { HttpError } from "./errors.js";

export interface NewMemberCredentials {
  username: string;
  password: string;
}

function record(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new HttpError(400, "invalid-request");
  }
  return input as Record<string, unknown>;
}

function requirePassword(input: unknown): string {
  if (typeof input !== "string" || input.length < 10 || input.length > 128) {
    throw new HttpError(400, "invalid-password");
  }
  return input;
}

export function normalizeMemberInput(input: unknown): NewMemberCredentials {
  const data = record(input);
  if (typeof data.username !== "string") throw new HttpError(400, "invalid-username");
  let username: string;
  try { username = normalizeUsername(data.username); }
  catch { throw new HttpError(400, "invalid-username"); }
  return {
    username,
    password: requirePassword(data.password)
  };
}

export function normalizePasswordInput(input: unknown): string {
  return requirePassword(record(input).password);
}
