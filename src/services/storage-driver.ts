/**
 * Abstração do armazenamento compartilhado. O Firebase é o backend online;
 * os drivers locais permitem exercitar o protocolo sem credenciais.
 */
export interface StoredFile {
  id: string;
  name: string;
  /** Caminho lógico do registro, ex.: "partidas/m_1/resultados/jogador_x.json". */
  path: string;
  content: string;
  modifiedTime: string;
  parentPath: string;
  /** Folder paths from the logical root through the immediate parent. */
  ancestors: string[];
}

/** Returns each folder path that contains this logical file. */
export function getAncestorPaths(path: string): string[] {
  const folders = path.split("/").filter(Boolean);
  folders.pop();
  return folders.map((_, index) => folders.slice(0, index + 1).join("/"));
}

export interface StorageDriver {
  readonly kind: "firebase" | "local-simulator" | "memory";
  /** Lista apenas os arquivos que são filhos diretos da pasta lógica. */
  list(folderPath: string): Promise<StoredFile[]>;
  /** Lista arquivos filhos diretos e de todas as subpastas, quando suportado. */
  listDescendants?(folderPath: string): Promise<StoredFile[]>;
  readFile(path: string): Promise<string | null>;
  /** Cria ou sobrescreve (versionamento por revision fica na aplicação). */
  writeFile(path: string, content: string): Promise<StoredFile>;
  deleteFile(path: string): Promise<void>;
  /** Manifestos serializados do índice de partidas abertas, se suportado. */
  listOpenMatchManifests?(): Promise<string[]>;
  /** Assina atualizações do índice de partidas abertas, se suportado. */
  subscribeOpenMatches?(
    listener: (manifests: string[]) => void,
    onError?: (error: Error) => void
  ): (() => void) | null;
  /** Assina arquivos de uma pasta e de todas as suas subpastas. */
  subscribeDescendants?(
    folderPath: string,
    listener: (files: StoredFile[]) => void,
    onError?: (error: Error) => void
  ): (() => void) | null;
  /** Observes one canonical logical file without loading every descendant. */
  subscribeFile?(
    path: string,
    listener: (file: StoredFile | null) => void,
    onError?: (error: Error) => void
  ): (() => void) | null;
}

/** Implementação em memória — usada nos testes e como fallback seguro. */
export class MemoryStorageDriver implements StorageDriver {
  readonly kind = "memory" as const;
  private files = new Map<string, StoredFile>();
  private descendantsListeners = new Set<{
    folderPath: string;
    listener: (files: StoredFile[]) => void;
    onError?: (error: Error) => void;
  }>();

  async list(folderPath: string): Promise<StoredFile[]> {
    return [...this.files.values()].filter((file) => file.parentPath === folderPath);
  }

  async listDescendants(folderPath: string): Promise<StoredFile[]> {
    return [...this.files.values()].filter((file) =>
      folderPath ? file.ancestors.includes(folderPath) : true
    );
  }

  async readFile(path: string): Promise<string | null> {
    return this.files.get(path)?.content ?? null;
  }

  async writeFile(path: string, content: string): Promise<StoredFile> {
    const parts = path.split("/");
    const name = parts.pop()!;
    const parentPath = parts.join("/");
    const existing = this.files.get(path);
    const file: StoredFile = {
      id: existing?.id ?? `mem_${path.replace(/[^a-zA-Z0-9]+/g, "_")}`,
      name, path, content,
      modifiedTime: new Date().toISOString(),
      parentPath,
      ancestors: getAncestorPaths(path)
    };
    this.files.set(path, file);
    await this.notifyDescendants(path);
    return file;
  }

  async deleteFile(path: string): Promise<void> {
    this.files.delete(path);
    await this.notifyDescendants(path);
  }

  subscribeDescendants(
    folderPath: string,
    listener: (files: StoredFile[]) => void,
    onError?: (error: Error) => void
  ): () => void {
    const subscription = { folderPath, listener, onError };
    this.descendantsListeners.add(subscription);
    void this.listDescendants(folderPath).then(listener).catch((error: unknown) =>
      onError?.(error instanceof Error ? error : new Error(String(error)))
    );
    return () => this.descendantsListeners.delete(subscription);
  }

  private async notifyDescendants(changedPath: string): Promise<void> {
    const changed = this.files.get(changedPath);
    for (const subscription of this.descendantsListeners) {
      const matches = changed
        ? changed.ancestors.includes(subscription.folderPath)
        : changedPath.startsWith(`${subscription.folderPath}/`);
      if (!matches) continue;
      try { subscription.listener(await this.listDescendants(subscription.folderPath)); }
      catch (error) {
        subscription.onError?.(error instanceof Error ? error : new Error(String(error)));
      }
    }
  }
}
