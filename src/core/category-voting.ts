import { hashStringToSeed } from "./deterministic.js";

export interface VoteOption {
  id: string;
  label: string;
}

export interface WeightedVote {
  playerId: string;
  categoryId: string;
}

export interface VoteStanding {
  playerId: string;
  points: number;
}

function compareStableText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Same three category options are derived on every device from match + round. */
export function selectCategoryOptions<T extends VoteOption>(
  candidates: readonly T[],
  seed: string,
  count = 3
): T[] {
  const sorted = [...new Map(candidates.map((candidate) => [candidate.id, candidate])).values()]
    .sort((a, b) => compareStableText(a.label, b.label) || compareStableText(a.id, b.id));
  if (sorted.length <= count) return sorted;
  const start = hashStringToSeed(seed) % sorted.length;
  return Array.from({ length: count }, (_, index) => sorted[(start + index) % sorted.length]!);
}

export function categoryVoteWeight(playerId: string, standings: readonly VoteStanding[]): number {
  if (standings.length <= 1) return 1;
  const lowest = Math.min(...standings.map((standing) => standing.points));
  if (!standings.some((standing) => standing.playerId === playerId && standing.points === lowest)) return 1;
  return standings.length >= 6 ? 3 : 2;
}

export function computeWeightedCategoryTally(
  options: readonly VoteOption[],
  votes: readonly WeightedVote[],
  standings: readonly VoteStanding[]
): Map<string, number> {
  const allowed = new Set(options.map((option) => option.id));
  const tally = new Map(options.map((option) => [option.id, 0]));
  const oneVotePerPlayer = new Map<string, string>();
  for (const vote of votes) {
    if (allowed.has(vote.categoryId)) oneVotePerPlayer.set(vote.playerId, vote.categoryId);
  }
  for (const [playerId, categoryId] of oneVotePerPlayer) {
    tally.set(categoryId, (tally.get(categoryId) ?? 0) + categoryVoteWeight(playerId, standings));
  }
  return tally;
}

/** Category ties resolve by displayed name, then stable ID. */
export function chooseWinningCategory<T extends VoteOption>(
  options: readonly T[],
  tally: ReadonlyMap<string, number>
): T | null {
  if (options.length === 0) return null;
  return [...options].sort((a, b) =>
    (tally.get(b.id) ?? 0) - (tally.get(a.id) ?? 0) ||
    compareStableText(a.label, b.label) || compareStableText(a.id, b.id)
  )[0] ?? null;
}
