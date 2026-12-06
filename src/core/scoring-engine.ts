import type { AnswerRecord, RankedEntry, ResultFile, Snapshot, SnapshotQuestion } from "../types/index.js";
import { isCorrectAgainstSnapshot } from "./question-engine.js";

export interface QuestionOutcome {
  questionInstanceId: string;
  correctPlayerIds: string[];
  fastestMs: number | null;
  pointsPerWinner: number;
}

/**
 * Regra oficial (seção 10 do plano):
 *  - +1 para cada jogador cujo registro local (ms inteiro) seja o MENOR entre
 *    os corretos naquela questão; empate exato em ms => +1 para cada empatado;
 *  - resposta incorreta, timeout, invalidada ou fora do prazo => 0;
 *  - a correção é SEMPRE recalculada com o snapshot; o campo `correct`
 *    declarado no arquivo é ignorado na pontuação.
 */
export function computeQuestionOutcome(
  questionInstanceId: string,
  snapshotQuestion: SnapshotQuestion,
  results: ResultFile[],
  timeLimitMs: number
): QuestionOutcome {
  const candidates: { playerId: string; ms: number }[] = [];
  for (const res of results) {
    for (const a of res.answers) {
      if (a.questionInstanceId !== questionInstanceId) continue;
      if (a.status !== "answered") continue;
      if (a.responseTimeMs == null || a.responseTimeMs < 0) continue;
      if (a.responseTimeMs > timeLimitMs) continue; // decisão sobre o tempo NÃO arredondado
      if (isCorrectAgainstSnapshot(snapshotQuestion, a)) {
        candidates.push({ playerId: res.playerId, ms: a.responseTimeMs });
      }
    }
  }
  if (candidates.length === 0) {
    return { questionInstanceId, correctPlayerIds: [], fastestMs: null, pointsPerWinner: 0 };
  }
  const fastest = Math.min(...candidates.map((c) => c.ms));
  const winners = [...new Set(candidates.filter((c) => c.ms === fastest).map((c) => c.playerId))];
  return {
    questionInstanceId,
    correctPlayerIds: winners,
    fastestMs: fastest,
    pointsPerWinner: 1 // cada vencedor (incluindo empates exatos) recebe +1
  };
}

export interface RankingInput {
  snapshot: Snapshot;
  results: ResultFile[];
  roster: { playerId: string }[];
  /** rodada atual/limite — apenas resultados dentro do progresso permitido valem. */
  maxRoundReached: number;
}

/**
 * Ranking determinístico executado por TODOS os clientes.
 * Resultados fora da lista congelada, duplicados por identidade
 * (matchId+playerId+questionInstanceId) ou com resposta acima do tempo da
 * questão são descartados.
 */
export function computeRanking(input: RankingInput): RankedEntry[] {
  const allowedPlayers = new Set(input.roster.map((r) => r.playerId));
  const sqByInstanceId = new Map<string, SnapshotQuestion>();
  const limitByRound = new Map<string, number>();
  for (const round of input.snapshot.rounds) {
    limitByRound.set(round.roundId, round.timeLimitMs);
    for (const sq of round.questions) sqByInstanceId.set(sq.questionInstanceId, sq);
  }

  const points = new Map<string, number>();
  const correctCount = new Map<string, number>();
  const fastest = new Map<string, number>();

  const valid = new Map<string, ResultFile>();
  for (const res of input.results) {
    if (!allowedPlayers.has(res.playerId)) continue;
    valid.set(res.playerId, res);
  }

  const seen = new Set<string>();
  for (const res of valid.values()) {
    if (res.currentRound > input.maxRoundReached + 1) continue;
    for (const a of res.answers) {
      const key = `${res.playerId}:${a.questionInstanceId}`;
      if (seen.has(key)) continue; // identidade única: primeira tentativa terminal vale
      seen.add(key);

      const sq = sqByInstanceId.get(a.questionInstanceId);
      if (!sq) continue;
      const roundId = a.questionInstanceId.split("_q")[0];
      const limit = limitByRound.get(roundId) ?? Infinity;

      let isCorrect = false;
      let inTime = false;
      if (a.status === "answered" && a.responseTimeMs != null && a.responseTimeMs >= 0) {
        inTime = a.responseTimeMs <= limit;
        isCorrect = inTime && isCorrectAgainstSnapshot(sq, a);
      }
      if (isCorrect) {
        correctCount.set(res.playerId, (correctCount.get(res.playerId) ?? 0) + 1);
        const prev = fastest.get(res.playerId);
        const ms = a.responseTimeMs as number;
        if (prev == null || ms < prev) fastest.set(res.playerId, ms);
      }
    }
  }

  // Pontos por questão: só o mais rápido correto de cada questão.
  for (const round of input.snapshot.rounds) {
    for (const sq of round.questions) {
      const candidates: { playerId: string; ms: number }[] = [];
      for (const res of valid.values()) {
        for (const a of res.answers) {
          if (a.questionInstanceId !== sq.questionInstanceId || a.status !== "answered") continue;
          if (a.responseTimeMs == null || a.responseTimeMs > round.timeLimitMs) continue;
          if (isCorrectAgainstSnapshot(sq, a)) candidates.push({ playerId: res.playerId, ms: a.responseTimeMs });
        }
      }
      if (candidates.length === 0) continue;
      const min = Math.min(...candidates.map((c) => c.ms));
      for (const c of new Set(candidates.filter((c) => c.ms === min).map((c) => c.playerId))) {
        points.set(c, (points.get(c) ?? 0) + 1);
      }
    }
  }

  const entries: RankedEntry[] = input.roster.map((r) => ({
    playerId: r.playerId,
    points: points.get(r.playerId) ?? 0,
    correctCount: correctCount.get(r.playerId) ?? 0,
    fastestCorrectMs: fastest.get(r.playerId) ?? null,
    position: 0
  }));
  // Ordem estável: pontos desc, acertos desc, tempo mais rápido, depois playerId (só exibição).
  entries.sort((x, y) =>
    y.points - x.points ||
    y.correctCount - x.correctCount ||
    (x.fastestCorrectMs ?? Infinity) - (y.fastestCorrectMs ?? Infinity) ||
    x.playerId.localeCompare(y.playerId)
  );
  // Empates exatos em pontos+acertos+tempo compartilham posição (exibição determinística).
  entries.forEach((e, i) => {
    const prev = entries[i - 1];
    e.position = prev && prev.points === e.points && prev.correctCount === e.correctCount &&
      prev.fastestCorrectMs === e.fastestCorrectMs ? prev.position : i + 1;
  });
  return entries;
}
