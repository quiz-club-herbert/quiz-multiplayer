import type { PlayerFile } from "../types/index.js";
import type { CacheManager } from "../services/cache-manager.js";

const KEY = "quiz:player";

export async function loadPlayer(cache: CacheManager): Promise<PlayerFile | null> {
  return cache.get<PlayerFile>(KEY);
}

export async function savePlayer(cache: CacheManager, player: PlayerFile): Promise<void> {
  await cache.set(KEY, player);
}

export function bindPlayerToUid(player: PlayerFile, uid: string): PlayerFile {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid)) throw new Error("Identificador Firebase inválido.");
  const playerId = `jogador_${uid}`;
  return player.playerId === playerId
    ? player
    : { ...player, playerId, updatedAt: new Date().toISOString() };
}

export function createPlayer(displayName: string, avatarId: string): PlayerFile {
  const now = new Date().toISOString();
  const uuid =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `tmp-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
  return {
    schemaVersion: "1.0.0",
    playerId: `jogador_${uuid}`,
    displayName,
    avatarId,
    createdAt: now,
    updatedAt: now
  };
}
