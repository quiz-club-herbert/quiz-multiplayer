import type {
  Question, QuestionPack, RoundConfig, Snapshot, SnapshotQuestion
} from "../types/index.js";
import { fnv1a32, hashStringToSeed, mulberry32, shuffle } from "./deterministic.js";
// shuffle usado também para embaralhar alternativas de forma determinística.

export interface QuestionSelection {
  pool: Question[];
  picked: Question[];
  rejected: { question: Question; reason: string }[];
}

/**
 * Seleciona questões de um pool conforme a configuração da rodada:
 * tipo, modo (relâmpago exige lightningEligible), dificuldade e quantidade.
 * Determinístico: a mesma entrada produz a mesma saída.
 */
export function selectQuestions(
  pool: readonly Question[],
  round: Pick<RoundConfig, "type" | "mode" | "difficulty" | "quantity">,
  seed: string
): QuestionSelection {
  const rng = mulberry32(hashStringToSeed(seed));
  const rejected: { question: Question; reason: string }[] = [];

  const byType = pool.filter((q) => {
    if (round.type === "mixed") return true;
    if (q.type === round.type) return true;
    rejected.push({ question: q, reason: `tipo ${q.type} != ${round.type}` });
    return false;
  });

  const byMode = byType.filter((q) => {
    if (round.mode !== "lightning") return true;
    if (q.lightningEligible) return true;
    rejected.push({ question: q, reason: "não elegível para relâmpago" });
    return false;
  });

  const byDifficulty = byMode.filter((q) => {
    const d = round.difficulty;
    if (d === "mixed" || d === "progressive") return true;
    if (q.difficulty === d) return true;
    rejected.push({ question: q, reason: `dificuldade ${q.difficulty} != ${d}` });
    return false;
  });

  const shuffled = shuffle(byDifficulty, rng);
  const picked = shuffled.slice(0, round.quantity);
  return { pool: pool.slice(), picked, rejected };
}

export interface BuildSnapshotOptions {
  matchId: string;
  rounds: RoundConfig[];
  packsById: Map<string, QuestionPack>;
  seed?: string;
}

/**
 * Constrói o snapshot imutável da partida. Cada rodada usa o seed
 * `matchId + roundId` para que todos os clientes (com os mesmos pacotes)
 * gerem exatamente as mesmas questões na mesma ordem, com as opções
 * já embaralhadas na mesma sequência para todos.
 */
export function buildSnapshot(opts: BuildSnapshotOptions): Snapshot {
  const { matchId, rounds, packsById } = opts;
  const baseSeed = opts.seed ?? matchId;
  const snapshotRounds = rounds.map((round) => {
    const pool: Question[] = [];
    const packIds = round.theme.packIds === "all"
      ? [...packsById.keys()].sort()
      : [...round.theme.packIds].sort();
    for (const pid of packIds) {
      const pack = packsById.get(pid);
      if (!pack) throw new Error(`Pacote não encontrado: ${pid}`);
      pool.push(...pack.questions);
    }
    const selection = selectQuestions(pool, round, `${baseSeed}:${round.roundId}`);
    if (selection.picked.length < round.quantity && round.quantity > 0) {
      // Falha explícita: a tela de criação deve avisar antes de publicar.
      throw new Error(
        `Rodada ${round.roundId}: ${selection.picked.length}/${round.quantity} questões disponíveis`
      );
    }
    const rng = mulberry32(hashStringToSeed(`${baseSeed}:${round.roundId}:options`));
    const questions: SnapshotQuestion[] = selection.picked.map((q, idx) => ({
      questionInstanceId: `${round.roundId}_q${String(idx + 1).padStart(3, "0")}`,
      packId: findPackId(q, packIds, packsById),
      packVersion: findPackVersion(q, packIds, packsById),
      question: cloneQuestionWithShuffledOptions(q, round.type === "mixed" ? rng : rng)
    }));
    return { roundId: round.roundId, mode: round.mode, timeLimitMs: round.timeLimitMs, questions };
  });
  return { schemaVersion: "1.0.0", matchId, rounds: snapshotRounds };
}

function findPackId(q: Question, packIds: string[], packsById: Map<string, QuestionPack>): string {
  for (const pid of packIds) {
    if (packsById.get(pid)?.questions.some((x) => x.id === q.id)) return pid;
  }
  throw new Error(`Pergunta ${q.id} não pertence a nenhum pacote informado`);
}
function findPackVersion(q: Question, packIds: string[], packsById: Map<string, QuestionPack>): number {
  for (const pid of packIds) {
    const pack = packsById.get(pid);
    if (pack?.questions.some((x) => x.id === q.id)) return pack.packVersion;
  }
  return 0;
}

/** Embaralha as 4 opções com RNG da rodada (ordem igual para todos os jogadores). */
export function cloneQuestionWithShuffledOptions(q: Question, rng: () => number): Question {
  if (q.type !== "multiple_choice" || !q.options) return { ...q };
  return { ...q, options: shuffle(q.options, rng) };
}

/** Hash canônico do snapshot — usado no manifesto para detecção de divergência. */
export function snapshotHash(snapshot: Snapshot): string {
  const canonical = snapshot.rounds
    .map((r) => `${r.roundId}|${r.mode}|${r.timeLimitMs}|` +
      r.questions.map((q) => `${q.questionInstanceId}:${q.packId}@${q.packVersion}:${q.question.id}`).join(","))
    .join(";");
  return fnv1a32(canonical);
}

/** Resolve se a resposta registrada está correta, SEMPRE recalculando via snapshot. */
export function isCorrectAgainstSnapshot(
  snapshotQuestion: SnapshotQuestion,
  record: { selectedOptionId?: string | null; selectedAnswer?: boolean | null }
): boolean {
  const q = snapshotQuestion.question;
  if (q.type === "multiple_choice") {
    return !!record.selectedOptionId && record.selectedOptionId === q.correctOptionId;
  }
  // true_false: exige registro booleano real (evita confusão null/undefined com false)
  return typeof record.selectedAnswer === "boolean" && record.selectedAnswer === q.correctAnswer;
}
