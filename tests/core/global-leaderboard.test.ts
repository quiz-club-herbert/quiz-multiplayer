import { describe, expect, it } from "vitest";
import { computeGlobalLeaderboard, type LeaderboardMatch } from "../../src/core/global-leaderboard.js";

function makeMatch(matchId: string, answerOrderAna: number, answerOrderBia: number, complete = true): LeaderboardMatch {
  const question = {
    id: "q1", type: "multiple_choice" as const, difficulty: 1 as const,
    question: "Qual alternativa está certa?",
    options: [{ id: "a" as const, text: "A" }, { id: "b" as const, text: "B" }],
    correctOptionId: "a", explanation: "A é certa.", lightningEligible: true, sources: []
  };
  const snapshot = {
    schemaVersion: "1.0.0" as const, matchId,
    rounds: [{ roundId: "round_01", mode: "normal" as const, timeLimitMs: 15000,
      questions: [{ questionInstanceId: "round_01_q001", packId: "geral", packVersion: 1, question }] }]
  };
  const manifest = {
    schemaVersion: "1.0.0" as const, matchId, matchType: "individual" as const,
    title: "Amigos", createdBy: "jogador_ana", createdAtIso: "2026-12-01T10:00:00.000Z",
    roster: [{ playerId: "jogador_ana", displayName: "Ana", avatarId: "lume" },
      { playerId: "jogador_bia", displayName: "Bia", avatarId: "kiwi" }],
    rounds: [{ roundId: "round_01", theme: { packIds: ["geral"] }, type: "multiple_choice" as const,
      mode: "normal" as const, difficulty: "mixed" as const, quantity: 1, timeLimitMs: 15000 }],
    snapshotHash: "deadbeef", status: "in_progress" as const, syncWindowMs: 120000,
    resultsFinalized: true
  };
  const results = [
    { schemaVersion: "1.0.0" as const, matchId, playerId: "jogador_ana", revision: 1,
      currentRound: 1, status: "finished" as const,
      answers: [{ questionInstanceId: "round_01_q001", questionId: "q1", status: "answered" as const,
        selectedOptionId: "a" as const, responseTimeMs: 10, responseOrder: answerOrderAna }],
      updatedAtIso: "2026-12-01T10:00:00.000Z" },
    { schemaVersion: "1.0.0" as const, matchId, playerId: "jogador_bia", revision: 1,
      currentRound: 1, status: complete ? "finished" as const : "playing" as const,
      answers: [{ questionInstanceId: "round_01_q001", questionId: "q1", status: "answered" as const,
        selectedOptionId: answerOrderBia < answerOrderAna ? "a" as const : "b" as const,
        responseTimeMs: 15000, responseOrder: answerOrderBia }],
      updatedAtIso: "2026-12-01T10:00:00.000Z" }
  ];
  return { manifest, snapshot, results } as unknown as LeaderboardMatch;
}

describe("ranking geral", () => {
  it("soma partidas concluídas e agrega acertos, vitórias e aproveitamento", () => {
    const leaderboard = computeGlobalLeaderboard([
      makeMatch("partida_a", 1, 2),
      makeMatch("partida_b", 2, 1),
      makeMatch("partida_incompleta", 1, 2, false)
    ]);
    const ana = leaderboard.find((entry) => entry.playerId === "jogador_ana")!;
    const bia = leaderboard.find((entry) => entry.playerId === "jogador_bia")!;

    expect(ana).toMatchObject({ gamesPlayed: 2, points: 19, roundWins: 1, correctAnswers: 2, answeredQuestions: 2, accuracyPercent: 100 });
    expect(bia).toMatchObject({ gamesPlayed: 2, points: 11, roundWins: 1, correctAnswers: 1, answeredQuestions: 2, accuracyPercent: 50 });
    expect(ana.position).toBe(1);
    expect(bia.position).toBe(2);
  });

  it("ignora partidas sem resultado final de todos os participantes", () => {
    expect(computeGlobalLeaderboard([makeMatch("partida_incompleta", 1, 2, false)])).toEqual([]);
  });

  it("ignora resultados sem confirmação do Worker mesmo quando todos parecem concluídos", () => {
    const match = makeMatch("partida_nao_validada", 1, 2);
    match.manifest.resultsFinalized = false;
    expect(computeGlobalLeaderboard([match])).toEqual([]);
  });
});
