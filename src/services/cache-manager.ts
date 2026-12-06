/**
 * Cache local persistente (seção 20): IndexedDB quando disponível, com
 * fallback para localStorage e, por fim, memória. Trata bloqueio (modo
 * anônimo/corporativo), quota e falhas — informando antes de iniciar.
 */
export interface CacheManager {
  get<T>(key: string): Promise<T | null>;
  set<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<void>;
  kind: "indexeddb" | "localstorage" | "memory";
}

export class MemoryCache implements CacheManager {
  kind = "memory" as const;
  private map = new Map<string, string>();
  async get<T>(key: string): Promise<T | null> {
    const v = this.map.get(key);
    return v ? (JSON.parse(v) as T) : null;
  }
  async set<T>(key: string, value: T): Promise<void> { this.map.set(key, JSON.stringify(value)); }
  async delete(key: string): Promise<void> { this.map.delete(key); }
}

class LocalStorageCache implements CacheManager {
  kind = "localstorage" as const;
  constructor(private ls: Storage) {}
  async get<T>(key: string): Promise<T | null> {
    const v = this.ls.getItem(key);
    return v ? (JSON.parse(v) as T) : null;
  }
  async set<T>(key: string, value: T): Promise<void> { this.ls.setItem(key, JSON.stringify(value)); }
  async delete(key: string): Promise<void> { this.ls.removeItem(key); }
}

class IndexedDbCache implements CacheManager {
  kind = "indexeddb" as const;
  private db: IDBDatabase;
  constructor(db: IDBDatabase) { this.db = db; }

  private tx(mode: IDBTransactionMode) {
    return this.db.transaction("kv", mode).objectStore("kv");
  }
  async get<T>(key: string): Promise<T | null> {
    return new Promise((resolve, reject) => {
      const req = this.tx("readonly").get(key);
      req.onsuccess = () => {
        const v = req.result;
        resolve(v == null ? null : (JSON.parse(v as string) as T));
      };
      req.onerror = () => reject(req.error);
    });
  }
  async set<T>(key: string, value: T): Promise<void> {
    return new Promise((resolve, reject) => {
      const req = this.tx("readwrite").put(JSON.stringify(value), key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }
  async delete(key: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const req = this.tx("readwrite").delete(key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }
}

function openIndexedDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("quiz-game-cache", 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains("kv")) req.result.createObjectStore("kv");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function createCacheManager(): Promise<{ cache: CacheManager; warning?: string }> {
  try {
    if (typeof indexedDB !== "undefined") {
      const db = await openIndexedDb();
      return { cache: new IndexedDbCache(db) };
    }
  } catch {
    /* segue para fallback */
  }
  try {
    if (typeof localStorage !== "undefined") {
      const probe = "__quiz_probe__";
      localStorage.setItem(probe, "1");
      localStorage.removeItem(probe);
      return { cache: new LocalStorageCache(localStorage) };
    }
  } catch {
    /* localStorage bloqueado (modo anônimo/corporativo) */
  }
  return {
    cache: new MemoryCache(),
    warning: "Armazenamento local indisponível: os dados desta sessão não serão preservados."
  };
}
