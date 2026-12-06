import type { ResultFile, AnswerRecord } from "../types/index.js";
import type { CacheManager } from "../services/cache-manager.js";

const key = (matchId: string, playerId: string) => `quiz:result:${matchId}:${playerId}`;

export async function saveLocalResult(cache: CacheManager, result: ResultFile): Promise<void> {
  await cache.set(key(result.matchId, result.playerId), result);
}

export async function loadLocalResult(
  cache: CacheManager, matchId: string, playerId: string
): Promise<ResultFile | null> {
  return cache.get<ResultFile>(key(matchId, playerId));
}

export function emptyAnswerRecord(
  questionInstanceId: string, questionId: string
): AnswerRecord {
  return { questionInstanceId, questionId, status: "timeout" };
}
