import type { AnswerRecord, RankedEntry, ResultFile, Snapshot, SnapshotQuestion } from "../types/index.js";
import { isCorrectAgainstSnapshot } from "./question-engine.js";

const POINTS_BY_PLACE = [10, 8, 6, 4] as const;

export interface QuestionOutcome {
  questionInstanceId: string;
  /** Todos os acertos, na ordem recebida pela sala. */
  correctPlayerIds: string[];
  pointsByPlayer: Record<string, number>;
}

function correctAnswerFor(
  questionInstanceId: string,
  snapshotQuestion: SnapshotQuestion,
  results: ResultFile[],
  timeLimitMs: number
): { playerId: string; responseOrder: number | null }[] {
  const seen = new Set<string>();
  const candidates: { playerId: string; responseOrder: number | null }[] = [];
  for (const result of results) {
    for (const answer of result.answers) {
      if (answer.questionInstanceId !== questionInstanceId || seen.has(result.playerId)) continue;
      seen.add(result.playerId);
      if (answer.status !== "answered" || answer.responseTimeMs == null ||
          answer.responseTimeMs < 0 || answer.responseTimeMs > timeLimitMs) continue;
      if (!isCorrectResult(snapshotQuestion, answer)) continue;
      const order = Number.isInteger(answer.responseOrder) && (answer.responseOrder ?? 0) > 0
        ? answer.responseOrder!
        : null;
      candidates.push({ playerId: result.playerId, responseOrder: order });
    }
  }
  return candidates;
}

function isCorrectResult(snapshotQuestion: SnapshotQuestion, answer: ResultFile["answers"][number]): boolean {
  const hasSelection = answer.selectedOptionId != null || answer.selectedAnswer != null;
  if (!hasSelection && typeof answer.correct === "boolean") return answer.correct;
  return isCorrectAgainstSnapshot(snapshotQuestion, answer);
}

/**
 * Pontos por resposta correta: 10, 8, 6 e 4; do quinto acerto em diante,
 * 4 pontos. A sala fornece a sequência compartilhada. Resultados legados
 * sem sequência empatam entre si no primeiro lugar quando todos não têm ordem.
 * Com ordem da sala, respostas sem confirmação ficam depois delas. O tempo local
 * só decide se chegou dentro do limite da pergunta, nunca a colocação.
 */
export function computeQuestionOutcome(
  questionInstanceId: string,
  snapshotQuestion: SnapshotQuestion,
  results: ResultFile[],
  timeLimitMs: number
): QuestionOutcome {
  const candidates = correctAnswerFor(questionInstanceId, snapshotQuestion, results, timeLimitMs);
  candidates.sort((a, b) => {
    if (a.responseOrder == null && b.responseOrder == null) return a.playerId.localeCompare(b.playerId);
    if (a.responseOrder == null) return 1;
    if (b.responseOrder == null) return -1;
    return a.responseOrder - b.responseOrder || a.playerId.localeCompare(b.playerId);
  });

  const pointsByPlayer: Record<string, number> = {};
  let place = 1;
  for (let index = 0; index < candidates.length;) {
    const candidate = candidates[index]!;
    let end = index + 1;
    while (end < candidates.length && candidates[end]!.responseOrder === candidate.responseOrder) end += 1;
    const points = POINTS_BY_PLACE[Math.min(place - 1, POINTS_BY_PLACE.length - 1)]!;
    for (const tied of candidates.slice(index, end)) pointsByPlayer[tied.playerId] = points;
    place += end - index;
    index = end;
  }

  return {
    questionInstanceId,
    correctPlayerIds: candidates.map((candidate) => candidate.playerId),
    pointsByPlayer
  };
}

export interface RankingInput {
  snapshot: Snapshot;
  results: ResultFile[];
  roster: { playerId: string }[];
  /** Rodada atual/limite — só resultados dentro do progresso permitido valem. */
  maxRoundReached: number;
}

/** Deterministic ranking derived only from snapshot-verified answers. */
export function computeRanking(input: RankingInput): RankedEntry[] {
  const allowedPlayers = new Set(input.roster.map((player) => player.playerId));
  const valid = new Map<string, ResultFile>();
  for (const result of input.results) {
    if (allowedPlayers.has(result.playerId)) valid.set(result.playerId, result);
  }

  const points = new Map<string, number>();
  const correctCount = new Map<string, number>();
  const pointsByRound = new Map<string, Map<string, number>>();
  const questionsByRound = new Map<string, SnapshotQuestion[]>();
  const seen = new Set<string>();
  const limitByRound = new Map(input.snapshot.rounds.map((round) => [round.roundId, round.timeLimitMs]));
  const questionById = new Map<string, SnapshotQuestion>();
  for (const round of input.snapshot.rounds) {
    questionsByRound.set(round.roundId, round.questions);
    for (const question of round.questions) questionById.set(question.questionInstanceId, question);
  }

  for (const result of valid.values()) {
    if (result.currentRound > input.maxRoundReached + 1) continue;
    for (const answer of result.answers) {
      const key = `${result.playerId}:${answer.questionInstanceId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const question = questionById.get(answer.questionInstanceId);
      if (!question || answer.status !== "answered" || answer.responseTimeMs == null ||
          answer.responseTimeMs < 0) continue;
      const roundId = answer.questionInstanceId.split("_q")[0]!;
      const timeLimit = limitByRound.get(roundId) ?? Infinity;
      if (answer.responseTimeMs > timeLimit || !isCorrectResult(question, answer)) continue;
      correctCount.set(result.playerId, (correctCount.get(result.playerId) ?? 0) + 1);
    }
  }

  for (const [roundId, questions] of questionsByRound) {
    const roundPoints = new Map<string, number>();
    const timeLimit = limitByRound.get(roundId) ?? Infinity;
    for (const question of questions) {
      const outcome = computeQuestionOutcome(question.questionInstanceId, question, [...valid.values()], timeLimit);
      for (const [playerId, score] of Object.entries(outcome.pointsByPlayer)) {
        points.set(playerId, (points.get(playerId) ?? 0) + score);
        roundPoints.set(playerId, (roundPoints.get(playerId) ?? 0) + score);
      }
    }
    pointsByRound.set(roundId, roundPoints);
  }

  const roundWins = new Map<string, number>();
  for (const scores of pointsByRound.values()) {
    const best = Math.max(0, ...scores.values());
    if (best === 0) continue;
    for (const [playerId, score] of scores) {
      if (score === best) roundWins.set(playerId, (roundWins.get(playerId) ?? 0) + 1);
    }
  }
  for (const [playerId, wins] of roundWins) points.set(playerId, (points.get(playerId) ?? 0) + wins);

  const entries: RankedEntry[] = input.roster.map((player) => ({
    playerId: player.playerId,
    points: points.get(player.playerId) ?? 0,
    correctCount: correctCount.get(player.playerId) ?? 0,
    roundWins: roundWins.get(player.playerId) ?? 0,
    position: 0
  }));
  entries.sort((a, b) =>
    b.points - a.points || b.roundWins - a.roundWins || b.correctCount - a.correctCount ||
    a.playerId.localeCompare(b.playerId)
  );
  entries.forEach((entry, index) => {
    const previous = entries[index - 1];
    entry.position = previous && previous.points === entry.points &&
      previous.roundWins === entry.roundWins && previous.correctCount === entry.correctCount
      ? previous.position : index + 1;
  });
  return entries;
}

export function isCorrectAnswerForScoring(
  question: SnapshotQuestion,
  answer: Pick<AnswerRecord, "selectedOptionId" | "selectedAnswer">
): boolean {
  return isCorrectAgainstSnapshot(question, answer);
}
