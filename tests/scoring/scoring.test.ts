import { describe, it, expect } from "vitest";
import { computeQuestionOutcome, computeRanking } from "../../src/core/scoring-engine.js";
import type { ResultFile, Snapshot, SnapshotQuestion } from "../../src/types/index.js";

/** Cenário EXATO do exemplo da seção 10 do plano. */
function makeSnapshot(): Snapshot {
  const question: SnapshotQuestion = {
    questionInstanceId: "round_01_q001",
    packId: "teste",
    packVersion: 1,
    question: {
      id: "q1", type: "multiple_choice", difficulty: 1,
      question: "Qual deus grego governava os mares?",
      options: [
        { id: "a", text: "Zeus" }, { id: "b", text: "Poseidon" },
        { id: "c", text: "Hades" }, { id: "d", text: "Apolo" }
      ],
      correctOptionId: "b",
      explanation: "Poseidon era associado aos mares.",
      lightningEligible: true,
      sources: [{ title: "Fonte", url: "https://pt.wikipedia.org/wiki/Poseidon" }]
    }
  };
  return {
    schemaVersion: "1.0.0", matchId: "partida_teste",
    rounds: [{ roundId: "round_01", mode: "normal", timeLimitMs: 15000, questions: [question] }]
  };
}

function result(playerId: string, opts: {
  status?: "answered" | "timeout" | "invalidated";
  selectedOptionId?: string; ms?: number; round?: number;
}): ResultFile {
  return {
    schemaVersion: "1.0.0", matchId: "partida_teste", playerId,
    revision: 1, currentRound: opts.round ?? 1, status: "finished",
    answers: [{
      questionInstanceId: "round_01_q001", questionId: "q1",
      status: opts.status ?? "answered",
      selectedOptionId: opts.selectedOptionId ?? null,
      responseTimeMs: opts.ms ?? null
    }],
    updatedAtIso: new Date().toISOString()
  };
}

const roster = ["pedro", "herbert", "joao", "mariana", "carlos"].map((playerId) => ({ playerId }));

describe("regra de pontuação por velocidade (seção 10)", () => {
  it("Herbert vence: Pedro erra rápido, João/Mariana/Carlos acertam mais lentos", () => {
    const snap = makeSnapshot();
    const sq = snap.rounds[0].questions[0];
    const results = [
      result("pedro", { selectedOptionId: "a", ms: 980 }),        // erra
      result("herbert", { selectedOptionId: "b", ms: 1240 }),     // acerta, mais rápido correto
      result("joao", { selectedOptionId: "b", ms: 1580 }),
      result("mariana", { selectedOptionId: "b", ms: 1920 }),
      result("carlos", { selectedOptionId: "b", ms: 2150 })
    ];
    const outcome = computeQuestionOutcome("round_01_q001", sq, results, 15000);
    expect(outcome.correctPlayerIds).toEqual(["herbert"]);
    expect(outcome.fastestMs).toBe(1240);

    const ranking = computeRanking({
      snapshot: snap, results, roster, maxRoundReached: 1
    });
    const pts = Object.fromEntries(ranking.map((r) => [r.playerId, r.points]));
    expect(pts).toEqual({ herbert: 1, pedro: 0, joao: 0, mariana: 0, carlos: 0 });
  });

  it("empate exato em ms dá +1 para cada empatado", () => {
    const snap = makeSnapshot();
    const sq = snap.rounds[0].questions[0];
    const results = [
      result("a1", { selectedOptionId: "b", ms: 1000 }),
      result("a2", { selectedOptionId: "b", ms: 1000 }),
      result("a3", { selectedOptionId: "b", ms: 1001 })
    ];
    const outcome = computeQuestionOutcome("round_01_q001", sq, results, 15000);
    expect(outcome.correctPlayerIds.sort()).toEqual(["a1", "a2"]);
  });

  it("resposta incorreta, timeout e invalidada não pontuam", () => {
    const snap = makeSnapshot();
    const results = [
      result("errado", { selectedOptionId: "c", ms: 500 }),
      result("estourado", { status: "timeout" }),
      result("inativa", { status: "invalidated" })
    ];
    const ranking = computeRanking({
      snapshot: snap, results, roster: [{ playerId: "errado" }, { playerId: "estourado" }, { playerId: "inativa" }],
      maxRoundReached: 1
    });
    expect(ranking.every((r) => r.points === 0)).toBe(true);
  });

  it("resposta além do limite NÃO pontua (decisão sobre tempo não arredondado)", () => {
    const snap = makeSnapshot();
    const results = [result("lento", { selectedOptionId: "b", ms: 15001 })];
    const ranking = computeRanking({
      snapshot: snap, results, roster: [{ playerId: "lento" }], maxRoundReached: 1
    });
    expect(ranking[0].points).toBe(0);
  });

  it("campo `correct` declarado é ignorado — correção recalculada via snapshot", () => {
    const snap = makeSnapshot();
    const res = result("trapaca", { selectedOptionId: "a", ms: 100 });
    // atacante declara correta mesmo errado:
    (res.answers[0] as any).correct = true;
    const ranking = computeRanking({
      snapshot: snap, results: [res], roster: [{ playerId: "trapaca" }], maxRoundReached: 1
    });
    expect(ranking[0].points).toBe(0);
    expect(ranking[0].correctCount).toBe(0);
  });

  it("jogador fora da lista congelada é descartado", () => {
    const snap = makeSnapshot();
    const results = [result("invasor", { selectedOptionId: "b", ms: 100 }),
                       result("herbert", { selectedOptionId: "b", ms: 2000 })];
    const ranking = computeRanking({
      snapshot: snap, results, roster: [{ playerId: "herbert" }], maxRoundReached: 1
    });
    expect(ranking.length).toBe(1);
    // herbert não vence porque o único correto dentro do roster respondeu em 2000ms,
    // mas o invasor (descartado) não conta:
    expect(ranking[0].playerId).toBe("herbert");
    expect(ranking[0].points).toBe(1); // único correto aceito no roster
  });

  it("true_false usa selectedAnswer", () => {
    const snap = makeSnapshot();
    snap.rounds[0].questions[0].question = {
      ...snap.rounds[0].questions[0].question,
      type: "true_false",
      correctAnswer: true,
      options: undefined,
      correctOptionId: undefined
    } as any;
    const res = result("vf_ok", { selectedOptionId: null as any, ms: 1500 });
    res.answers[0].selectedAnswer = true;
    const ranking = computeRanking({
      snapshot: snap, results: [res], roster: [{ playerId: "vf_ok" }], maxRoundReached: 1
    });
    expect(ranking[0].points).toBe(1);
  });
});
