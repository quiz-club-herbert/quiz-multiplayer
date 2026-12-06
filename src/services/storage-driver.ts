/**
 * Abstração de armazenamento remoto. O Google Drive é o backend previsto em
 * produção; o LocalStorageDriver simulador permite testar todo o fluxo
 * descentralizado (manifesto, resultados, consolidação) sem credenciais.
 */
export interface StoredFile {
  id: string;
  name: string;
  /** caminho lógico no Drive, ex.: "partidas/partida_001/resultados/jogador_x.json" */
  path: string;
  content: string;
  modifiedTime: string;
  parentPath: string;
}

export interface StorageDriver {
  readonly kind: "google-drive" | "local-simulator" | "memory";
  /** Lista arquivos de uma pasta lógica (não recursivo). */
  list(folderPath: string): Promise<StoredFile[]>;
  readFile(path: string): Promise<string | null>;
  /** Cria ou sobrescreve (versionamento por revision fica na aplicação). */
  writeFile(path: string, content: string): Promise<StoredFile>;
  deleteFile(path: string): Promise<void>;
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
