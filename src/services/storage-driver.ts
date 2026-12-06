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
}

export interface StorageDriver {
  readonly kind: "firebase" | "google-drive" | "local-simulator" | "memory";
  /** Lista arquivos de uma pasta lógica (não recursivo). */
  list(folderPath: string): Promise<StoredFile[]>;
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
  ): () => void;
  /** ID da pasta raiz escolhida no Google Picker. */
  rootFolderId?: string;
  /** Define a pasta de grupo escolhida no Google Picker. */
  setRootFolderId?(folderId: string): void;
  /** Reads one file explicitly opened through a connected file picker. */
  readSelectedFile?(fileId: string): Promise<string>;
}

/** Implementação em memória — usada nos testes e como fallback seguro. */
export class MemoryStorageDriver implements StorageDriver {
  readonly kind = "memory" as const;
  private files = new Map<string, StoredFile>();

  async list(folderPath: string): Promise<StoredFile[]> {
    const prefix = folderPath.endsWith("/") ? folderPath : folderPath + "/";
    return [...this.files.values()].filter(
      (f) => f.parentPath === folderPath || f.path.startsWith(prefix)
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
      parentPath
    };
    this.files.set(path, file);
    return file;
  }

  async deleteFile(path: string): Promise<void> { this.files.delete(path); }
}
