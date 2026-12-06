import { getAncestorPaths, type StorageDriver, type StoredFile } from "./storage-driver.js";

/**
 * Simulador do Drive no navegador: a mesma árvore lógica do Drive (seção 3)
 * persistida em localStorage. Permite jogar e demonstrar TODO o fluxo
 * descentralizado sem credenciais Google (útil no GitHub Pages e offline).
 * Pacotes de exemplo em public/packs/ são pré-carregados sob perguntas/.
 */
const STORE_KEY = "quiz:drive-sim";

export class LocalSimDriver implements StorageDriver {
  readonly kind = "local-simulator" as const;
  private files = new Map<string, StoredFile>();

  constructor() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) {
        const arr = JSON.parse(raw) as (Omit<StoredFile, "ancestors"> & { ancestors?: string[] })[];
        for (const f of arr) {
          this.files.set(f.path, {
            ...f,
            ancestors: Array.isArray(f.ancestors) ? f.ancestors : getAncestorPaths(f.path)
          });
        }
      }
    } catch { /* storage indisponível: segue em memória */ }
  }

  private persist() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify([...this.files.values()])); }
    catch { /* quota/bloqueio: mantém em memória e avisa via cache-manager */ }
  }

  async list(folderPath: string): Promise<StoredFile[]> {
    return [...this.files.values()].filter((f) =>
      f.parentPath === folderPath
    );
  }

  async listDescendants(folderPath: string): Promise<StoredFile[]> {
    return [...this.files.values()].filter((f) =>
      folderPath ? f.ancestors.includes(folderPath) : true
    );
  }

  async readFile(path: string): Promise<string | null> {
    return this.files.get(path)?.content ?? null;
  }

  async writeFile(path: string, content: string): Promise<StoredFile> {
    const parts = path.split("/");
    const name = parts.pop()!;
    const file: StoredFile = {
      id: `sim_${path.replace(/[^a-zA-Z0-9]+/g, "_")}`,
      name, path, content,
      modifiedTime: new Date().toISOString(),
      parentPath: parts.join("/"),
      ancestors: getAncestorPaths(path)
    };
    this.files.set(path, file);
    this.persist();
    return file;
  }

  async deleteFile(path: string): Promise<void> {
    this.files.delete(path);
    this.persist();
  }

  /** Pré-carrega pacotes de demonstração empacotados no build. */
  async seedDemoPacks(packFiles: { path: string; content: string }[]): Promise<void> {
    for (const pf of packFiles) {
      if (!this.files.has(pf.path)) await this.writeFile(pf.path, pf.content);
    }
  }
}
