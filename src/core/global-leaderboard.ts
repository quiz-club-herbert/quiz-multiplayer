import type { MatchManifest, ResultFile, Snapshot } from "../types/index.js";
import { computeRanking } from "./scoring-engine.js";

export interface LeaderboardMatch {
  manifest: MatchManifest;
  snapshot: Snapshot;
  results: ResultFile[];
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

interface MutableStats extends Omit<GlobalLeaderboardEntry, "position" | "accuracyPercent"> {
  accuracyPercent: number;
  latestNameAt: string;
}

function completedResults(match: LeaderboardMatch): ResultFile[] | null {
  if (!match.manifest.resultsFinalized || match.manifest.status === "cancelled" || match.manifest.status === "open") return null;
  const byPlayer = new Map(match.results
    .filter((result) => result.matchId === match.manifest.matchId && result.status === "finished")
    .map((result) => [result.playerId, result]));
  if (!match.manifest.roster.length || !match.manifest.roster.every((player) => byPlayer.has(player.playerId))) return null;
  return [...byPlayer.values()];
}

function answeredCount(snapshot: Snapshot, results: ResultFile[]): Map<string, number> {
  const questions = new Map<string, { limit: number }>();
  for (const round of snapshot.rounds) {
    for (const question of round.questions) questions.set(question.questionInstanceId, { limit: round.timeLimitMs });
  }
  const counts = new Map<string, number>();
  for (const result of results) {
    const seen = new Set<string>();
    for (const answer of result.answers) {
      const question = questions.get(answer.questionInstanceId);
      if (!question || answer.status !== "answered" || answer.responseTimeMs == null ||
          answer.responseTimeMs < 0 || answer.responseTimeMs > question.limit || seen.has(answer.questionInstanceId)) continue;
      seen.add(answer.questionInstanceId);
    }
    counts.set(result.playerId, seen.size);
  }
  return counts;
}

/** Aggregate only fully completed matches and expose game statistics, never profile credentials. */
export function computeGlobalLeaderboard(matches: readonly LeaderboardMatch[]): GlobalLeaderboardEntry[] {
  const stats = new Map<string, MutableStats>();
  for (const match of matches) {
    const results = completedResults(match);
    if (!results || match.snapshot.matchId !== match.manifest.matchId) continue;
    const maxRoundReached = Math.max(match.snapshot.rounds.length, ...results.map((result) => result.currentRound));
    const ranking = computeRanking({
      snapshot: match.snapshot, results, roster: match.manifest.roster, maxRoundReached
    });
    const answered = answeredCount(match.snapshot, results);
    for (const entry of ranking) {
      const member = match.manifest.roster.find((player) => player.playerId === entry.playerId);
      if (!member) continue;
      const current = stats.get(entry.playerId) ?? {
        playerId: entry.playerId,
        displayName: member.displayName,
        ...(member.avatarId ? { avatarId: member.avatarId } : {}),
        gamesPlayed: 0,
        points: 0,
        roundWins: 0,
        correctAnswers: 0,
        answeredQuestions: 0,
        accuracyPercent: 0,
        podiums: 0,
        latestNameAt: ""
      };
      current.gamesPlayed += 1;
      current.points += entry.points;
      current.roundWins += entry.roundWins;
      current.correctAnswers += entry.correctCount;
      current.answeredQuestions += answered.get(entry.playerId) ?? 0;
      if (entry.position <= 3) current.podiums += 1;
      if (match.manifest.createdAtIso >= current.latestNameAt) {
        current.displayName = member.displayName;
        if (member.avatarId) current.avatarId = member.avatarId;
        current.latestNameAt = match.manifest.createdAtIso;
      }
      stats.set(entry.playerId, current);
    }
  }

  const entries = [...stats.values()].map(({ latestNameAt: _latestNameAt, ...entry }) => ({
    ...entry,
    accuracyPercent: entry.answeredQuestions > 0
      ? Math.round(entry.correctAnswers / entry.answeredQuestions * 100)
      : 0,
    position: 0
  }));
  entries.sort((a, b) =>
    b.points - a.points || b.roundWins - a.roundWins || b.correctAnswers - a.correctAnswers ||
    b.accuracyPercent - a.accuracyPercent || a.displayName.localeCompare(b.displayName)
  );
  entries.forEach((entry, index) => {
    const previous = entries[index - 1];
    entry.position = previous && previous.points === entry.points &&
      previous.roundWins === entry.roundWins && previous.correctAnswers === entry.correctAnswers &&
      previous.accuracyPercent === entry.accuracyPercent ? previous.position : index + 1;
  });
  return entries;
}
