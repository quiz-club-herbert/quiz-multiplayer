import { normalizeUsername } from "../../../src/services/quiz-user-credentials.js";

export interface NewMemberCredentials {
  username: string;
  password: string;
}

function record(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Dados inválidos.");
  }
  return input as Record<string, unknown>;
}

function requirePassword(input: unknown): string {
  if (typeof input !== "string" || input.length < 10 || input.length > 128) {
    throw new Error("A senha precisa de 10 a 128 caracteres.");
  }
  return input;
}

export function normalizeMemberInput(input: unknown): NewMemberCredentials {
  const data = record(input);
  if (typeof data.username !== "string") throw new Error("Nome de acesso inválido.");
  return {
    username: normalizeUsername(data.username),
    password: requirePassword(data.password)
  };
}

export function normalizePasswordInput(input: unknown): string {
  return requirePassword(record(input).password);
}
