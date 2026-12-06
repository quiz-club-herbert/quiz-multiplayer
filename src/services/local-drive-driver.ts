import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, stat, unlink, writeFile } from "node:fs/promises";
import { join, dirname, basename } from "node:path";
import { getAncestorPaths, type StorageDriver, type StoredFile } from "./storage-driver.js";

/**
 * Simulador local do Google Drive para testes e demonstracao sem internet:
 * mapeia a arvore logica do Drive (secao 3) para uma pasta local em disco.
 * NAO e usado no bundle do navegador (import apenas em Node/testes/CLI).
 */
export class LocalDriveDriver implements StorageDriver {
  readonly kind = "local-simulator" as const;

  constructor(private rootDir: string) {}

  private abs(path: string): string {
    return join(this.rootDir, ...path.split("/").filter(Boolean));
  }

  async list(folderPath: string): Promise<StoredFile[]> {
    return this.listFiles(folderPath, false);
  }

  async listDescendants(folderPath: string): Promise<StoredFile[]> {
    return this.listFiles(folderPath, true);
  }

  private async listFiles(folderPath: string, recursive: boolean): Promise<StoredFile[]> {
    const dir = this.abs(folderPath);
    if (!existsSync(dir)) return [];
    const out: StoredFile[] = [];
    const visit = async (absoluteFolder: string, logicalFolder: string): Promise<void> => {
      const entries = await readdir(absoluteFolder, { withFileTypes: true });
      for (const entry of entries) {
        const logicalPath = [logicalFolder, entry.name].filter(Boolean).join("/");
        const fullPath = join(absoluteFolder, entry.name);
        if (entry.isDirectory()) {
          if (recursive) await visit(fullPath, logicalPath);
          continue;
        }
        if (!entry.isFile()) continue;
        const [content, fileStat] = await Promise.all([readFile(fullPath, "utf-8"), stat(fullPath)]);
        out.push({
          id: logicalPath,
          name: entry.name,
          path: logicalPath,
          content,
          modifiedTime: fileStat.mtime.toISOString(),
          parentPath: logicalFolder,
          ancestors: getAncestorPaths(logicalPath)
        });
      }
    };
    await visit(dir, folderPath);
    return out;
  }

  async readFile(path: string): Promise<string | null> {
    const full = this.abs(path);
    if (!existsSync(full)) return null;
    return readFile(full, "utf-8");
  }

  async writeFile(path: string, content: string): Promise<StoredFile> {
    const full = this.abs(path);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, content, "utf-8");
    return {
      id: path, name: basename(path), path, content,
      modifiedTime: new Date().toISOString(),
      parentPath: dirname(path).split("\\").join("/").replace(this.rootDir, "") || "",
      ancestors: getAncestorPaths(path)
    };
  }

  async deleteFile(path: string): Promise<void> {
    const full = this.abs(path);
    if (existsSync(full)) await unlink(full);
  }
}
