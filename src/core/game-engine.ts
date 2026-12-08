import type {
  AnswerRecord, MatchManifest, ResultFile, Snapshot, SnapshotQuestion
} from "../types/index.js";
import { isCorrectAgainstSnapshot } from "./question-engine.js";

export type AttemptStatus = "pending" | "answered" | "timeout" | "invalidated";

export interface Attempt {
  questionInstanceId: string;
  status: AttemptStatus;
  selectedOptionId?: string;
  selectedAnswer?: boolean;
  responseTimeMs?: number;
}

export interface QuestionSession {
  snapshotQuestion: SnapshotQuestion;
  roundId: string;
  timeLimitMs: number;
  attempt: Attempt;
}

export type GamePhase =
  | "idle" | "countdown" | "question_active" | "question_feedback"
  | "round_summary" | "match_finished" | "awaiting_sync";

/**
 * Máquina de estados do fluxo de jogo de UM jogador. Pura e determinística:
 * todas as transições são comandos explícitos; a UI e a sincronização
 * observam o estado resultante.
 */
export class GameEngine {
  phase: GamePhase = "idle";
  currentRoundIndex = 0;
  currentQuestionIndex = 0;
  readonly attempts = new Map<string, Attempt>();
  private snapshot: Snapshot;
  private manifest: MatchManifest;

  constructor(manifest: MatchManifest, snapshot: Snapshot) {
    this.manifest = manifest;
    this.snapshot = snapshot;
  }

  get currentRound() { return this.snapshot.rounds[this.currentRoundIndex]; }

  get currentQuestion(): SnapshotQuestion | null {
    return this.currentRound?.questions[this.currentQuestionIndex] ?? null;
  }

  private get tiebreakerRoundIndex(): number {
    const roundId = this.manifest.tiebreakerRoundId;
    return roundId ? this.snapshot.rounds.findIndex((round) => round.roundId === roundId) : -1;
  }

  get totalRounds() {
    const hiddenTiebreaker = this.tiebreakerRoundIndex >= 0 && !this.manifest.tiebreakerActive;
    return this.snapshot.rounds.length - (hiddenTiebreaker ? 1 : 0);
  }

  startCountdown(): void { this.phase = "countdown"; }

  beginQuestion(): void {
    const q = this.currentQuestion;
    if (!q) { this.finishMatch(); return; }
    if (this.attempts.has(q.questionInstanceId)) {
      // Questão já revelada em sessão anterior (recarga/retomada) — pular.
      this.advanceQuestion();
      return;
    }
    this.attempts.set(q.questionInstanceId, {
      questionInstanceId: q.questionInstanceId, status: "pending"
    });
    this.phase = "question_active";
  }

  /** Primeira seleção válida encerra a tentativa imediatamente. */
  submitAnswer(selectedOptionId: string, responseTimeMs: number): { ok: boolean; reason?: string } {
    if (this.phase !== "question_active") return { ok: false, reason: "fora de estado ativo" };
    const q = this.currentQuestion;
    if (!q) return { ok: false, reason: "sem pergunta ativa" };
    const att = this.attempts.get(q.questionInstanceId)!;
    if (att.status !== "pending") return { ok: false, reason: "tentativa já encerrada" };
    if (q.question.type === "multiple_choice") {
      const ids = (q.question.options ?? []).map((o) => o.id);
      if (!ids.includes(selectedOptionId as any)) return { ok: false, reason: "opção inválida" };
      att.selectedOptionId = selectedOptionId;
    } else {
      att.selectedAnswer = selectedOptionId === "true";
    }
    att.status = "answered";
    att.responseTimeMs = responseTimeMs;
    this.phase = "question_feedback";
    return { ok: true };
  }

  timeout(): void {
    const q = this.currentQuestion;
    if (!q || this.phase !== "question_active") return;
    const att = this.attempts.get(q.questionInstanceId);
    if (att && att.status === "pending") {
      att.status = "timeout";
      // Não inventar tempo nem opção (contrato da seção 13.2).
    }
    this.phase = "question_feedback";
  }

  invalidate(): void {
    const q = this.currentQuestion;
    if (!q) return;
    const att = this.attempts.get(q.questionInstanceId);
    if (att && att.status === "pending") att.status = "invalidated";
    this.phase = "question_feedback";
  }

  isCorrectNow(): boolean | null {
    const q = this.currentQuestion;
    if (!q) return null;
    const att = this.attempts.get(q.questionInstanceId);
    if (!att || att.status !== "answered") return false;
    return isCorrectAgainstSnapshot(q, {
      selectedOptionId: att.selectedOptionId,
      selectedAnswer: att.selectedAnswer
    });
  }

  /** Avança após feedback; encerra rodada/partida quando couber. */
  advanceQuestion(): void {
    const q = this.currentQuestion;
    if (q) {
      const att = this.attempts.get(q.questionInstanceId);
      if (att && att.status === "pending") att.status = "invalidated";
    }
    this.currentQuestionIndex++;
    if (this.currentQuestion) {
      this.beginQuestion();
      return;
    }
    if (this.currentRoundIndex < this.totalRounds - 1) {
      this.phase = "round_summary";
    } else {
      this.finishMatch();
    }
  }

  nextRound(): void {
    this.currentRoundIndex++;
    this.currentQuestionIndex = 0;
    this.beginQuestion();
  }

  finishMatch(): void { this.phase = "match_finished"; }

  /** Constrói o arquivo de resultado cumulativo (reconciliação completa). */
  buildResult(playerId: string, revision: number): ResultFile {
    const answers: AnswerRecord[] = [];
    for (const round of this.snapshot.rounds) {
      for (const sq of round.questions) {
        const att = this.attempts.get(sq.questionInstanceId);
        if (!att || att.status === "pending") continue;
        answers.push({
          questionInstanceId: sq.questionInstanceId,
          questionId: sq.question.id,
          status: att.status,
          selectedOptionId: att.status === "answered" && sq.question.type === "multiple_choice"
            ? att.selectedOptionId ?? null : null,
          selectedAnswer: att.status === "answered" && sq.question.type === "true_false"
            ? att.selectedAnswer ?? null : null,
          responseTimeMs: att.status === "answered" ? att.responseTimeMs ?? null : null,
          correct: att.status === "answered"
            ? isCorrectAgainstSnapshot(sq, { selectedOptionId: att.selectedOptionId, selectedAnswer: att.selectedAnswer })
            : undefined
        });
      }
    }
    return {
      schemaVersion: "1.0.0",
      matchId: this.manifest.matchId,
      playerId,
      revision,
      currentRound: this.currentRoundIndex + 1,
      status: this.phase === "match_finished" ? "finished" : "playing",
      answers,
      updatedAtIso: new Date().toISOString()
    };
  }

  /** Retomada após recarga: reconstrói tentativas a partir de resultado persistido. */
  restoreFromResult(result: ResultFile): void {
    this.attempts.clear();
    for (const a of result.answers) {
      this.attempts.set(a.questionInstanceId, {
        questionInstanceId: a.questionInstanceId,
        status: a.status,
        selectedOptionId: a.selectedOptionId ?? undefined,
        selectedAnswer: a.selectedAnswer ?? undefined,
        responseTimeMs: a.responseTimeMs ?? undefined
      });
    }
    const savedRoundIndex = Math.max(0, result.currentRound - 1);
    const publishedRoundIndex = Number.isInteger(this.manifest.activeRoundIndex)
      ? Math.max(0, this.manifest.activeRoundIndex ?? 0)
      : 0;
    this.currentRoundIndex = Math.min(
      Math.max(0, this.snapshot.rounds.length - 1),
      Math.max(savedRoundIndex, publishedRoundIndex)
    );
    if (this.manifest.tiebreakerActive && this.tiebreakerRoundIndex >= 0) {
      const tieRound = this.snapshot.rounds[this.tiebreakerRoundIndex];
      const tieHasAttempt = tieRound.questions.some((sq) => this.attempts.has(sq.questionInstanceId));
      if (!tieHasAttempt) {
        this.currentRoundIndex = this.tiebreakerRoundIndex;
        this.currentQuestionIndex = 0;
        this.phase = "idle";
        return;
      }
    }
    const round = this.snapshot.rounds[this.currentRoundIndex];
    if (round) {
      this.currentQuestionIndex = round.questions.findIndex((sq) => !this.attempts.has(sq.questionInstanceId));
      if (this.currentQuestionIndex < 0) this.currentQuestionIndex = round.questions.length;
    }
    this.phase = "idle";
  }
}
