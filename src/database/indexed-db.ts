/**
 * Camada de persistência local. No navegador usa o cache persistente
 * (IndexedDB/localStorage/memória); em Node/testes usa memória.
 */
import { createCacheManager, type CacheManager } from "../services/cache-manager.js";

let instance: CacheManager | null = null;
let warning: string | undefined;

export async function getDb(): Promise<CacheManager> {
  if (!instance) {
    if (typeof indexedDB === "undefined" && typeof localStorage === "undefined") {
      const { MemoryCache } = await import("../services/cache-manager.js");
      instance = new MemoryCache();
    } else {
      const res = await createCacheManager();
      instance = res.cache;
      warning = res.warning;
    }
  }
  return instance!;
}

export function getDbWarning(): string | undefined { return warning; }
