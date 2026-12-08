import { describe, expect, it } from "vitest";
import { GameEngine } from "../../src/core/game-engine.js";
import type { MatchManifest, Snapshot } from "../../src/types/index.js";

const question = (instanceId: string) => ({
  questionInstanceId: instanceId,
  packId: "geral",
  packVersion: 1,
  question: {
    id: instanceId,
    type: "multiple_choice" as const,
    difficulty: 1 as const,
    question: `Pergunta ${instanceId}`,
    options: [
      { id: "a" as const, text: "Correta" }, { id: "b" as const, text: "Outra" }
    ],
    correctOptionId: "a",
    explanation: "Explicação",
    lightningEligible: true,
    sources: []
  }
});

const manifest = (tiebreakerActive: boolean): MatchManifest => ({
  schemaVersion: "1.0.0",
  matchId: "partida_teste",
  matchType: "individual",
  title: "Teste",
  createdBy: "jogador_ana",
  createdAtIso: "2026-12-06T12:00:00.000Z",
  roster: [{ playerId: "jogador_ana", displayName: "Ana" }],
  rounds: [
    { roundId: "round_01", theme: { packIds: "all" }, type: "mixed", mode: "normal", difficulty: "mixed", quantity: 1, timeLimitMs: 15000 },
    { roundId: "round_02", theme: { packIds: "all" }, type: "multiple_choice", mode: "lightning", difficulty: "mixed", quantity: 1, timeLimitMs: 5000 }
  ],
  snapshotHash: "deadbeef",
  status: "in_progress",
  syncWindowMs: 120000,
  tiebreakerRoundId: "round_02",
  tiebreakerActive
});

const snapshot: Snapshot = {
  schemaVersion: "1.0.0",
  matchId: "partida_teste",
  rounds: [
    { roundId: "round_01", mode: "normal", timeLimitMs: 15000, questions: [question("round_01_q01")] },
    { roundId: "round_02", mode: "lightning", timeLimitMs: 5000, questions: [question("round_02_q01")] }
  ]
};

describe("rodada de desempate opcional", () => {
  it("esconde a rodada de desempate da partida normal", () => {
    const engine = new GameEngine(manifest(false), snapshot);
    engine.startCountdown();
    engine.beginQuestion();
    engine.submitAnswer("a", 500);
    engine.advanceQuestion();

    expect(engine.phase).toBe("match_finished");
    expect(engine.totalRounds).toBe(1);
  });

  it("inclui o desempate e retoma nele após a ativação do anfitrião", () => {
    const engine = new GameEngine(manifest(true), snapshot);
    engine.restoreFromResult({
      schemaVersion: "1.0.0",
      matchId: "partida_teste",
      playerId: "jogador_ana",
      revision: 1,
      currentRound: 1,
      status: "finished",
      answers: [{
        questionInstanceId: "round_01_q01", questionId: "round_01_q01", status: "answered",
        selectedOptionId: "a", selectedAnswer: null, responseTimeMs: 500, correct: true
      }],
      updatedAtIso: "2026-12-06T12:00:00.000Z"
    });

    expect(engine.totalRounds).toBe(2);
    expect(engine.currentRound?.roundId).toBe("round_02");
    expect(engine.currentQuestion?.questionInstanceId).toBe("round_02_q01");
  });

  it("retoma na rodada publicada mesmo se o resultado local ainda aponta a anterior", () => {
    const base = manifest(false);
    const roundTwo = { ...base.rounds[1]!, roundId: "round_02", mode: "normal" as const };
    const tiebreaker = { ...base.rounds[1]!, roundId: "round_03" };
    const nextManifest: MatchManifest = {
      ...base, rounds: [base.rounds[0]!, roundTwo, tiebreaker],
      tiebreakerRoundId: "round_03", activeRoundIndex: 1
    };
    const roundTwoSnapshot = { ...snapshot.rounds[1]!, roundId: "round_02", mode: "normal" as const,
      questions: [question("round_02_q01")] };
    const tieSnapshot = { ...snapshot.rounds[1]!, roundId: "round_03",
      questions: [question("round_03_q01")] };
    const nextSnapshot: Snapshot = { ...snapshot, rounds: [snapshot.rounds[0]!, roundTwoSnapshot, tieSnapshot] };
    const engine = new GameEngine(nextManifest, nextSnapshot);
    engine.restoreFromResult({
      schemaVersion: "1.0.0", matchId: "partida_teste", playerId: "jogador_ana",
      revision: 3, currentRound: 1, status: "playing",
      answers: [{ questionInstanceId: "round_01_q01", questionId: "round_01_q01", status: "answered",
        selectedOptionId: "a", responseTimeMs: 500 }],
      updatedAtIso: "2026-12-06T12:00:00.000Z"
    });

    expect(engine.currentRoundIndex).toBe(1);
    expect(engine.currentQuestion?.questionInstanceId).toBe("round_02_q01");
  });
});
