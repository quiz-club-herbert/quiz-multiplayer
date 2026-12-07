import { describe, expect, it } from "vitest";
import { bindPlayerToUid } from "../../src/repositories/players.js";

const profile = {
  schemaVersion: "1.0.0" as const,
  playerId: "jogador_old-local-id",
  displayName: "Ana",
  avatarId: "lume",
  createdAt: "2025-01-01T00:00:00.000Z",
  updatedAt: "2025-01-01T00:00:00.000Z"
};

describe("perfil associado à autenticação", () => {
  it("vincula o identificador ao UID autenticado e preserva nome, avatar e criação", () => {
    expect(bindPlayerToUid(profile, "firebase_uid-123")).toMatchObject({
      playerId: "jogador_firebase_uid-123",
      displayName: "Ana",
      avatarId: "lume",
      createdAt: profile.createdAt
    });
  });

  it("mantém o perfil estável quando já está vinculado ao mesmo UID", () => {
    const alreadyBound = { ...profile, playerId: "jogador_firebase_uid-123" };
    expect(bindPlayerToUid(alreadyBound, "firebase_uid-123")).toBe(alreadyBound);
  });

  it("rejeita UIDs que não podem compor a identidade do jogador", () => {
    expect(() => bindPlayerToUid(profile, "uid with spaces")).toThrow(/inválido/i);
  });
});
