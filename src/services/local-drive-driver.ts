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
    const dir = this.abs(folderPath);
    if (!existsSync(dir)) return [];
    const entries = await readdir(dir, { withFileTypes: true });
    const out: StoredFile[] = [];
    for (const e of entries) {
      if (!e.isFile()) continue;
      const full = join(dir, e.name);
      const [content, st] = await Promise.all([readFile(full, "utf-8"), stat(full)]);
      out.push({
        id: `${folderPath}/${e.name}`,
        name: e.name,
        path: `${folderPath}/${e.name}`,
        content,
        modifiedTime: st.mtime.toISOString(),
        parentPath: folderPath,
        ancestors: getAncestorPaths(`${folderPath}/${e.name}`)
      });
    }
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
