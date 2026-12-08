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
  selectedOptionId?: string; ms?: number; round?: number; responseOrder?: number;
}): ResultFile {
  const answer = {
    questionInstanceId: "round_01_q001", questionId: "q1",
    status: opts.status ?? "answered" as const,
    selectedOptionId: opts.selectedOptionId ?? null,
    responseTimeMs: opts.ms ?? null
  } as any;
  if (opts.responseOrder != null) answer.responseOrder = opts.responseOrder;
  return {
    schemaVersion: "1.0.0", matchId: "partida_teste", playerId,
    revision: 1, currentRound: opts.round ?? 1, status: "finished",
    answers: [answer],
    updatedAtIso: new Date().toISOString()
  };
}

const roster = ["pedro", "herbert", "joao", "mariana", "carlos"].map((playerId) => ({ playerId }));

describe("pontuação por ordem de resposta", () => {
  it("dá 10, 8, 6 e 4 pontos pela ordem da sala, sem usar o tempo local", () => {
    const snap = makeSnapshot();
    const sq = snap.rounds[0].questions[0];
    const results = [
      result("pedro", { selectedOptionId: "a", ms: 1, responseOrder: 1 }), // erro não consome lugar
      result("herbert", { selectedOptionId: "b", ms: 15000, responseOrder: 2 }),
      result("joao", { selectedOptionId: "b", ms: 50, responseOrder: 3 }),
      result("mariana", { selectedOptionId: "b", ms: 20, responseOrder: 4 }),
      result("carlos", { selectedOptionId: "b", ms: 10, responseOrder: 5 })
    ];
    const outcome = computeQuestionOutcome("round_01_q001", sq, results, 15000);
    expect(outcome.correctPlayerIds).toEqual(["herbert", "joao", "mariana", "carlos"]);
    expect(outcome.pointsByPlayer).toEqual({ herbert: 10, joao: 8, mariana: 6, carlos: 4 });

    const ranking = computeRanking({
      snapshot: snap, results, roster, maxRoundReached: 1
    });
    const pts = Object.fromEntries(ranking.map((r) => [r.playerId, r.points]));
    expect(pts).toEqual({ herbert: 11, pedro: 0, joao: 8, mariana: 6, carlos: 4 });
    expect(ranking.find((entry) => entry.playerId === "herbert")?.roundWins).toBe(1);
  });

  it("empate na ordem da sala compartilha a pontuação do lugar", () => {
    const snap = makeSnapshot();
    const sq = snap.rounds[0].questions[0];
    const results = [
      result("a1", { selectedOptionId: "b", ms: 5000, responseOrder: 1 }),
      result("a2", { selectedOptionId: "b", ms: 1, responseOrder: 1 }),
      result("a3", { selectedOptionId: "b", ms: 0, responseOrder: 2 })
    ];
    const outcome = computeQuestionOutcome("round_01_q001", sq, results, 15000);
    expect(outcome.correctPlayerIds.slice(0, 2).sort()).toEqual(["a1", "a2"]);
    expect(outcome.pointsByPlayer).toEqual({ a1: 10, a2: 10, a3: 6 });
    const ranking = computeRanking({
      snapshot: snap, results, roster: [{ playerId: "a1" }, { playerId: "a2" }, { playerId: "a3" }], maxRoundReached: 1
    });
    expect(Object.fromEntries(ranking.map((entry) => [entry.playerId, entry.points])))
      .toEqual({ a1: 11, a2: 11, a3: 6 });
  });

  it("resultados antigos sem ordem compartilham o primeiro lugar", () => {
    const snap = makeSnapshot();
    const results = [
      result("a1", { selectedOptionId: "b", ms: 9000 }),
      result("a2", { selectedOptionId: "b", ms: 2 })
    ];
    const outcome = computeQuestionOutcome("round_01_q001", snap.rounds[0].questions[0], results, 15000);
    expect(outcome.pointsByPlayer).toEqual({ a1: 10, a2: 10 });
  });

  it("não dá vantagem de primeiro lugar a uma resposta sem ordem quando há respostas ordenadas", () => {
    const snap = makeSnapshot();
    const results = [
      result("sala-primeiro", { selectedOptionId: "b", ms: 5000, responseOrder: 1 }),
      result("ordem-pendente", { selectedOptionId: "b", ms: 1 })
    ];
    const outcome = computeQuestionOutcome("round_01_q001", snap.rounds[0].questions[0], results, 15000);
    expect(outcome.pointsByPlayer).toEqual({ "sala-primeiro": 10, "ordem-pendente": 8 });
  });

  it("não usa milissegundos para desempatar o ranking geral", () => {
    const snap = makeSnapshot();
    const results = [
      result("a1", { selectedOptionId: "b", ms: 1, responseOrder: 1 }),
      result("a2", { selectedOptionId: "b", ms: 15000, responseOrder: 1 })
    ];
    const ranking = computeRanking({
      snapshot: snap, results, roster: [{ playerId: "a1" }, { playerId: "a2" }], maxRoundReached: 1
    });
    expect(ranking.map(({ position }) => position)).toEqual([1, 1]);
    expect(ranking[0].points).toBe(11);
    expect(ranking[1].points).toBe(11);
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
    // O invasor não entra na ordem nem no placar; o único correto do roster ganha a rodada.
    expect(ranking[0].playerId).toBe("herbert");
    expect(ranking[0].points).toBe(11); // 10 pontos do acerto + 1 ponto completo da rodada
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
    expect(ranking[0].points).toBe(11);
  });
});
