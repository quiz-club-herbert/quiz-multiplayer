/** Tipos centrais do Quiz Multiplayer — espelham os schemas JSON em public/schemas/. */

export type Lang = "pt-BR";
export type QuestionType = "multiple_choice" | "true_false";
export type RoundMode = "normal" | "lightning";
export type AnswerStatus = "answered" | "timeout" | "invalidated";
export type MatchType = "individual" | "teams";
export type DifficultyMode = number | "mixed" | "progressive";

export interface Option { id: "a" | "b" | "c" | "d"; text: string; }
export interface Source { title: string; url: string; }

export interface Question {
  id: string;
  type: QuestionType;
  difficulty: 1 | 2 | 3 | 4 | 5;
  question: string;
  options?: Option[];
  correctOptionId?: string;
  correctAnswer?: boolean;
  explanation: string;
  lightningEligible: boolean;
  sources: Source[];
}

export interface QuestionPack {
  schemaVersion: "1.0.0";
  packId: string;
  packVersion: number;
  title: string;
  category: string;
  subcategory: string;
  description: string;
  language: Lang;
  tags: string[];
  questions: Question[];
}

export interface RoundConfig {
  roundId: string;
  theme: { packIds: string[] | "all" };
  type: "multiple_choice" | "true_false" | "mixed";
  mode: RoundMode;
  difficulty: DifficultyMode;
  quantity: number;
  timeLimitMs: number;
}

export interface SnapshotQuestion {
  questionInstanceId: string;
  packId: string;
  packVersion: number;
  question: Question;
}

export interface SnapshotRound {
  roundId: string;
  mode: RoundMode;
  timeLimitMs: number;
  questions: SnapshotQuestion[];
}

export interface Snapshot {
  schemaVersion: "1.0.0";
  matchId: string;
  rounds: SnapshotRound[];
}

export interface PlayerFile {
  schemaVersion: "1.0.0";
  playerId: string;
  displayName: string;
  avatarId: string;
  createdAt: string;
  updatedAt: string;
}

export interface AnswerRecord {
  questionInstanceId: string;
  questionId: string;
  status: AnswerStatus;
  /** multiple_choice: id da opção ("a".."d"); true_false: presente somente como selectedAnswer. */
  selectedOptionId?: string | null;
  selectedAnswer?: boolean | null;
  /** inteiro não negativo, medido localmente; ausente em timeout/invalidated. */
  responseTimeMs?: number | null;
  /** Ordem atribuída pela sala ao receber a resposta; não é tempo nem duração. */
  responseOrder?: number;
  /** informativo — recalculado a partir do snapshot; nunca confiar cegamente. */
  correct?: boolean;
  answeredAtIso?: string;
}

export interface LiveAnswerAcknowledgement {
  responseOrder: number | null;
  /** Tempo restante da pausa curta antes da próxima pergunta desta rodada. */
  nextQuestionInMs: number | null;
}

export interface ResultFile {
  schemaVersion: "1.0.0";
  matchId: string;
  playerId: string;
  revision: number;
  currentRound: number;
  status: "joined" | "playing" | "finished" | "abandoned";
  answers: AnswerRecord[];
  /** Cargas de recuperação persistidas no resultado individual. */
  powerCharges?: number;
  /** Rodadas em que a carga de último lugar já foi concedida. */
  powerAwardedRounds?: number[];
  /** Perguntas em que o jogador já gastou poder. */
  usedPowerQuestionIds?: string[];
  updatedAtIso: string;
}

export interface MatchManifest {
  schemaVersion: "1.0.0";
  matchId: string;
  matchType: MatchType;
  title: string;
  createdBy: string;
  createdAtIso: string;
  /** congelada no início — denomina das equipes e elegibilidade de resultados. */
  roster: { playerId: string; displayName: string; avatarId?: string; team?: string }[];
  rounds: RoundConfig[];
  snapshotHash: string;
  status: "open" | "in_progress" | "consolidating" | "finalized" | "cancelled";
  /** Tempo máximo de atualização automática na tela de resultados, em ms. */
  syncWindowMs: number;
  /** Instante comum de início publicado pelo anfitrião. */
  startsAtIso?: string;
  /** Índice zero-based da rodada comum atualmente publicada. */
  activeRoundIndex?: number;
  /** Rodada reservada e escondida até haver empate no primeiro lugar. */
  tiebreakerRoundId?: string;
  tiebreakerActive?: boolean;
  /** O Worker gravou os resultados validados pelo Durable Object. */
  resultsFinalized?: boolean;
}

export interface MatchParticipant {
  playerId: string;
  displayName: string;
  avatarId?: string;
  team?: string;
}

export interface CategoryVote {
  playerId: string;
  displayName: string;
  categoryId: string;
  /** Rodada de destino; ausente nos votos do lobby inicial. */
  roundIndex?: number;
  updatedAtIso: string;
}

export interface PowerUseEvent {
  playerId: string;
  displayName: string;
  questionInstanceId: string;
  removedOptionId?: string;
  createdAtIso: string;
}

export interface MatchChatMessage {
  id: string;
  playerId: string;
  displayName: string;
  text: string;
  createdAtIso: string;
}

export type QuickReaction = "👏" | "😮" | "😂" | "🔥" | "❤️";

export interface MatchReaction {
  playerId: string;
  displayName: string;
  emoji: QuickReaction;
  createdAtIso: string;
}

export interface MatchActivityState {
  votes: CategoryVote[];
  messages: MatchChatMessage[];
  reactions: MatchReaction[];
  onlinePlayers?: { playerId: string; displayName: string }[];
  /** Resultados de sessão transmitidos pela sala WebSocket, sem leitura repetida no Firestore. */
  liveResults?: ResultFile[];
  powerUses?: PowerUseEvent[];
}

export interface TeamStanding { team: string; score: number; }

export interface RankedEntry {
  playerId: string;
  points: number;
  correctCount: number;
  roundWins: number;
  position: number;
}

export interface GlobalLeaderboardEntry {
  playerId: string;
  displayName: string;
  avatarId?: string;
  gamesPlayed: number;
  points: number;
  roundWins: number;
  correctAnswers: number;
  answeredQuestions: number;
  accuracyPercent: number;
  podiums: number;
  position: number;
}

export interface ValidationResult {
  ok: boolean;
  file: string;
  errors: string[];
  warnings: string[];
  packId?: string;
  questionCount?: number;
}
