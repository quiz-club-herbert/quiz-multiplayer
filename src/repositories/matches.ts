import type { MatchManifest, Snapshot } from "../types/index.js";

export { SyncManager } from "../services/sync-manager.js";

export function createManifest(input: {
  matchId: string;
  matchType: "individual" | "teams";
  title: string;
  createdBy: string;
  roster: MatchManifest["roster"];
  rounds: MatchManifest["rounds"];
  snapshotHash: string;
  syncWindowMs?: number;
  tiebreakerRoundId?: string;
}): MatchManifest {
  return {
    schemaVersion: "1.0.0",
    matchId: input.matchId,
    matchType: input.matchType,
    title: input.title,
    createdBy: input.createdBy,
    createdAtIso: new Date().toISOString(),
    roster: input.roster,
    rounds: input.rounds,
    snapshotHash: input.snapshotHash,
    status: "open",
    syncWindowMs: input.syncWindowMs ?? 120000,
    ...(input.tiebreakerRoundId ? { tiebreakerRoundId: input.tiebreakerRoundId, tiebreakerActive: false } : {})
  };
}

export function newMatchId(): string {
  const uuid =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID().slice(0, 8)
      : String(Date.now());
  return `partida_${uuid}`;
}

export type { Snapshot };
