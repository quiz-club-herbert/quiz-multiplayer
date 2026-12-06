import type { MatchManifest, RoundConfig, Snapshot } from "../types/index.js";

/** Consultas de estado sobre rodadas de uma partida. */
export class RoundEngine {
  constructor(
    private manifest: MatchManifest,
    private snapshot: Snapshot
  ) {}

  get rounds(): readonly RoundConfig[] { return this.manifest.rounds; }
  get totalRounds(): number { return this.manifest.rounds.length; }

  roundById(roundId: string) {
    return this.manifest.rounds.find((r) => r.roundId === roundId);
  }

  snapshotRound(roundId: string) {
    return this.snapshot.rounds.find((r) => r.roundId === roundId);
  }

  /** Total estimado de perguntas da partida (para a tela de criação/revisão). */
  totalQuestions(): number {
    return this.manifest.rounds.reduce((acc, r) => acc + r.quantity, 0);
  }

  /** Tempo máximo de resposta estimado (soma dos timeLimitMs por rodada). */
  estimatedAnswerTimeMs(): number {
    return this.manifest.rounds.reduce((acc, r) => acc + r.timeLimitMs * r.quantity, 0);
  }

  /** Progresso máximo permitido (1-based) — resultados acima disso são ignorados. */
  maxRoundReachedFor(currentRound: number): number { return currentRound; }

  isLastRound(roundId: string): boolean {
    const idx = this.manifest.rounds.findIndex((r) => r.roundId === roundId);
    return idx >= 0 && idx === this.manifest.rounds.length - 1;
  }
}
