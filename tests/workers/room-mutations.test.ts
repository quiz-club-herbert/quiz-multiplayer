import { generateKeyPairSync, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createFirebaseAdminServices } from "../../workers/firebase-admin-api/src/firebase-admin-service.js";
import { snapshotHash } from "../../src/core/question-engine.js";

const projectId = `quiz-room-mutation-${randomUUID()}`;

function fileId(path: string) {
  return encodeURIComponent(path).replaceAll(".", "%2E");
}

function documentIdFromUrl(url: URL) {
  return decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
}

function makeMutationService(
  status: "open" | "in_progress" = "open",
  options: { createdBy?: string; roster?: { playerId: string; displayName: string }[]; snapshot?: Record<string, unknown>; results?: Record<string, Record<string, unknown>> } = {}
) {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" }
  });
  const env = {
    ADMIN_EMAIL: "qquizherbert@gmail.com",
    FIREBASE_PROJECT_ID: projectId,
    FIREBASE_API_KEY: "test-api-key",
    GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({
      project_id: projectId,
      client_email: "quiz-worker@test-project.iam.gserviceaccount.com",
      private_key: privateKey
    })
  };
  let manifest: Record<string, unknown> = {
    schemaVersion: "1.0.0",
    matchId: "partida_abc123",
    matchType: "individual",
    title: "Teste",
    createdBy: options.createdBy ?? "jogador_host-uid",
    createdAtIso: "2026-12-06T12:00:00.000Z",
    roster: options.roster ?? [{ playerId: "jogador_host-uid", displayName: "Host" }],
    rounds: [],
    snapshotHash: options.snapshot ? snapshotHash(options.snapshot as never) : "initial-hash",
    status,
    syncWindowMs: 120000,
    tiebreakerRoundId: "round_02",
    tiebreakerActive: false
  };
  let updateCounter = 1;
  const writes: { path: string; method: string; body: Record<string, any> }[] = [];
  const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (url.hostname === "oauth2.googleapis.com") {
      return Response.json({ access_token: "google-token", expires_in: 3600 });
    }
    if (url.hostname !== "firestore.googleapis.com") return Response.json({}, { status: 404 });
    if (url.pathname.endsWith("/documents:commit")) {
      const body = JSON.parse(String(init.body)) as { writes: Record<string, any>[] };
      writes.push({ path: url.pathname, method: "POST", body });
      const manifestWrite = body.writes.find((write) =>
        write.update?.name?.endsWith(`/files/${fileId("partidas/partida_abc123/partida.json")}`)
      );
      if (manifestWrite) manifest = JSON.parse(manifestWrite.update.fields.content.stringValue) as Record<string, unknown>;
      return Response.json({ writeResults: body.writes.map(() => ({ updateTime: "2026-12-06T12:00:01.000001Z" })) });
    }
    if (url.pathname.endsWith("/members/guest-uid")) {
      return Response.json({ fields: {
        username: { stringValue: "guest" },
        active: { booleanValue: true },
        validAfter: { integerValue: "0" }
      } });
    }
    if (url.pathname.includes("/files/") && init.method !== "PATCH") {
      const id = documentIdFromUrl(url);
      if (id === fileId("partidas/partida_abc123/partida.json")) {
        return Response.json({
          updateTime: "2026-12-06T12:00:00.000001Z",
          fields: { content: { stringValue: JSON.stringify(manifest) } }
        });
      }
      if (id === fileId("partidas/partida_abc123/perguntas_snapshot.json")) {
        return Response.json({
          updateTime: "2026-12-06T12:00:00.000002Z",
          fields: { content: { stringValue: JSON.stringify(options.snapshot ?? {}) } }
        });
      }
      for (const [playerId, result] of Object.entries(options.results ?? {})) {
        const path = `partidas/partida_abc123/resultados/${playerId}.json`;
        if (id === fileId(path)) {
          return Response.json({
            updateTime: "2026-12-06T12:00:00.000003Z",
            fields: { content: { stringValue: JSON.stringify(result) } }
          });
        }
      }
      return Response.json({}, { status: 404 });
    }
    if (init.method === "PATCH") {
      const body = JSON.parse(String(init.body)) as Record<string, any>;
      writes.push({ path: url.pathname, method: init.method, body });
      const encodedManifestId = encodeURIComponent(fileId("partidas/partida_abc123/partida.json"));
      if (url.pathname.endsWith(`/files/${encodedManifestId}`)) {
        manifest = JSON.parse(body.fields.content.stringValue) as Record<string, unknown>;
      }
      updateCounter += 1;
      return Response.json({ updateTime: `2026-12-06T12:00:00.${String(updateCounter).padStart(6, "0")}Z` });
    }
    return Response.json({}, { status: 404 });
  }) as unknown as typeof fetch;
  const tokenVerifier = vi.fn(async () => ({
    uid: "guest-uid", email: "guest@members.quiz-club.invalid", emailVerified: false, authTime: 100
  }));
  return {
    env,
    writes,
    getManifest: () => structuredClone(manifest),
    services: createFirebaseAdminServices(fetcher, tokenVerifier)
  };
}

describe("Worker-authorized room mutations", () => {
  it("adds only the authenticated player's profile to an open roster", async () => {
    const { env, services, writes, getManifest } = makeMutationService();
    const manifest = await services.mutateRoom("firebase-token", "partida_abc123", {
      type: "join",
      playerId: "jogador_guest-uid",
      participant: { playerId: "jogador_guest-uid", displayName: "Convidada", avatarId: "lume" }
    }, env);

    expect(manifest?.roster).toEqual([
      { playerId: "jogador_host-uid", displayName: "Host" },
      { playerId: "jogador_guest-uid", displayName: "Convidada", avatarId: "lume" }
    ]);
    expect(getManifest().roster).toEqual(manifest?.roster);
    expect(writes.some((write) => write.path.includes("participantes"))).toBe(true);
    expect(writes.some((write) => JSON.stringify(write.body).includes("/openMatches/"))).toBe(true);
  });

  it("rejects roster changes after the match starts", async () => {
    const { env, services, writes } = makeMutationService("in_progress");
    await expect(services.mutateRoom("firebase-token", "partida_abc123", {
      type: "join",
      playerId: "jogador_guest-uid",
      participant: { playerId: "jogador_guest-uid", displayName: "Convidada" }
    }, env)).rejects.toMatchObject({ status: 409, code: "room-not-open" });
    expect(writes).toHaveLength(0);
  });

  it("commits the final snapshot and in-progress manifest atomically with update preconditions", async () => {
    const { env, services, writes, getManifest } = makeMutationService("open", {
      createdBy: "jogador_guest-uid",
      roster: [{ playerId: "jogador_guest-uid", displayName: "Host" }]
    });
    const snapshot = { schemaVersion: "1.0.0", matchId: "partida_abc123", rounds: [] };
    const started = await services.mutateRoom("firebase-token", "partida_abc123", {
      type: "start",
      playerId: "jogador_guest-uid",
      rounds: [],
      snapshot,
      startsAtIso: "2026-12-06T12:00:03.000Z"
    }, env);

    expect(started).toMatchObject({ status: "in_progress", snapshotHash: expect.any(String) });
    expect(getManifest()).toMatchObject({ status: "in_progress" });
    expect(writes).toHaveLength(1);
    const commit = writes[0]!.body;
    expect(writes[0]!.path).toMatch(/documents:commit$/);
    expect(commit.writes).toHaveLength(3);
    expect(commit.writes[0]).toMatchObject({ currentDocument: { updateTime: "2026-12-06T12:00:00.000002Z" } });
    expect(commit.writes[1]).toMatchObject({ currentDocument: { updateTime: "2026-12-06T12:00:00.000001Z" } });
    expect(commit.writes[2].update.name).toContain("/openMatches/");

    const retried = await services.mutateRoom("firebase-token", "partida_abc123", {
      type: "start", playerId: "jogador_guest-uid", rounds: [], snapshot,
      startsAtIso: "2026-12-06T12:00:03.000Z"
    }, env);
    expect(retried).toEqual(started);
    expect(writes).toHaveLength(1);
  });

  it("writes completed server results through Admin and marks the manifest finalized", async () => {
    const snapshot = {
      schemaVersion: "1.0.0", matchId: "partida_abc123",
      rounds: [{ roundId: "round_01", mode: "normal", timeLimitMs: 15000, questions: [{
        questionInstanceId: "round_01_q001", packId: "geral", packVersion: 1,
        question: { id: "q1", type: "multiple_choice", difficulty: 1,
          question: "Teste", options: [{ id: "a", text: "A" }, { id: "b", text: "B" }],
          correctOptionId: "a", explanation: "A", lightningEligible: true, sources: [] }
      }] }]
    };
    const roster = [
      { playerId: "jogador_guest-uid", displayName: "Host" },
      { playerId: "jogador_bia-uid", displayName: "Bia" }
    ];
    const makeFinalResult = (playerId: string, order: number) => ({
      schemaVersion: "1.0.0", matchId: "partida_abc123", playerId, revision: 1,
      currentRound: 1, status: "finished",
      answers: [{ questionInstanceId: "round_01_q001", questionId: "q1", status: "answered",
        selectedOptionId: "a", responseTimeMs: 250, responseOrder: order,
        answeredAtIso: "2026-12-06T12:00:00.250Z" }],
      updatedAtIso: "2026-12-06T12:00:00.250Z"
    });
    const { env, services, getManifest, writes } = makeMutationService("in_progress", {
      createdBy: "jogador_guest-uid", roster, snapshot
    });
    const results = await services.persistFinalResults!("firebase-token", "partida_abc123", "jogador_guest-uid", [
      makeFinalResult("jogador_guest-uid", 1), makeFinalResult("jogador_bia-uid", 2)
    ] as never, env);

    expect(results).toHaveLength(2);
    expect(getManifest()).toMatchObject({ status: "in_progress", resultsFinalized: true });
    expect(writes.length).toBeGreaterThanOrEqual(3);
    expect(writes.some((write) => JSON.stringify(write.body).includes("resultados"))).toBe(true);
  });

  it("requires every player to finish before activating a real first-place tie-breaker", async () => {
    const snapshot = {
      schemaVersion: "1.0.0",
      matchId: "partida_abc123",
      rounds: [
        { roundId: "round_01", mode: "normal", timeLimitMs: 15000, questions: [{
          questionInstanceId: "round_01_q001", packId: "geral", packVersion: 1,
          question: {
            id: "q1", type: "multiple_choice", difficulty: 1,
            question: "Teste", options: [{ id: "a", text: "A" }, { id: "b", text: "B" }],
            correctOptionId: "a", explanation: "A", lightningEligible: true, sources: []
          }
        }] },
        { roundId: "round_02", mode: "lightning", timeLimitMs: 5000, questions: [] }
      ]
    };
    const makeResult = (playerId: string) => ({
      schemaVersion: "1.0.0", matchId: "partida_abc123", playerId,
      revision: 1, currentRound: 1, status: "finished",
      answers: [{ questionInstanceId: "round_01_q001", questionId: "q1", status: "answered", selectedOptionId: "a", responseTimeMs: 500 }],
      updatedAtIso: "2026-12-06T12:00:01.000Z"
    });
    const roster = [
      { playerId: "jogador_guest-uid", displayName: "Host" },
      { playerId: "jogador_bia-uid", displayName: "Bia" }
    ];
    const { env, services, getManifest, writes } = makeMutationService("in_progress", {
      createdBy: "jogador_guest-uid",
      roster,
      snapshot,
      results: {
        "jogador_guest-uid": makeResult("jogador_guest-uid"),
        "jogador_bia-uid": makeResult("jogador_bia-uid")
      }
    });

    const updated = await services.mutateRoom("firebase-token", "partida_abc123", {
      type: "tiebreaker", playerId: "jogador_guest-uid"
    }, env);

    expect(updated).toMatchObject({ tiebreakerActive: true });
    expect(getManifest()).toMatchObject({ tiebreakerActive: true });
    const writeCount = writes.length;
    const retried = await services.mutateRoom("firebase-token", "partida_abc123", {
      type: "tiebreaker", playerId: "jogador_guest-uid"
    }, env);
    expect(retried).toEqual(updated);
    expect(getManifest()).toMatchObject({ tiebreakerActive: true });
    expect(writes).toHaveLength(writeCount);
  });

  it("does not use player-written Firestore results to decide tie-breaker eligibility", async () => {
    const snapshot = { schemaVersion: "1.0.0", matchId: "partida_abc123", rounds: [] };
    const { env, services, writes } = makeMutationService("in_progress", {
      createdBy: "jogador_guest-uid",
      roster: [
        { playerId: "jogador_guest-uid", displayName: "Host" },
        { playerId: "jogador_bia-uid", displayName: "Bia" }
      ],
      snapshot,
      results: {
        "jogador_guest-uid": {
          schemaVersion: "1.0.0", matchId: "partida_abc123", playerId: "jogador_guest-uid",
          revision: 1, currentRound: 1, status: "finished", answers: [], updatedAtIso: "2026-12-06T12:00:01.000Z"
        }
      }
    });

    const updated = await services.mutateRoom("firebase-token", "partida_abc123", {
      type: "tiebreaker", playerId: "jogador_guest-uid"
    }, env);
    expect(updated).toMatchObject({ tiebreakerActive: true, resultsFinalized: false });
    expect(writes).toHaveLength(1);
  });
});
