import { getAncestorPaths, type StorageDriver, type StoredFile } from "./storage-driver.js";

/**
 * Driver real do Google Drive (API REST v3). Escopo sugerido: drive.file
 * (a aplicacao enxerga apenas arquivos que criou/abriu). O ID da pasta raiz
 * escolhido pelo utilizador no Google Picker - nomes nao sao chaves.
 */
const API = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3";
const FOLDER_MIME = "application/vnd.google-apps.folder";
const BOUNDARY = "quiz_boundary_8f4e2a1c";

export class GoogleDriveDriver implements StorageDriver {
  readonly kind = "google-drive" as const;
  private folderCache = new Map<string, string>();

  constructor(
    private getToken: () => string | null,
    public rootFolderId: string
  ) {}

  setRootFolderId(folderId: string): void {
    const normalized = folderId.trim();
    if (!normalized) throw new Error("O ID da pasta raiz não pode ficar vazio.");
    this.rootFolderId = normalized;
    this.folderCache.clear();
  }

  private async req(url: string, init: RequestInit = {}): Promise<Response> {
    const token = this.getToken();
    if (!token) throw new Error("Nao autenticado no Google Drive.");
    const res = await fetch(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json; charset=UTF-8",
        ...(init.headers ?? {})
      }
    });
    if (res.status === 401) throw new Error("Sessao expirada - faca login novamente.");
    if (!res.ok) throw new Error(`Drive API ${res.status}: ${await res.text()}`);
    return res;
  }

  private async findFolder(parentId: string, name: string): Promise<string | null> {
    const q = `name = '${name}' and '${parentId}' in parents and mimeType = '${FOLDER_MIME}' and trashed = false`;
    const res = await this.req(`${API}/files?q=${encodeURIComponent(q)}&fields=files(id)&pageSize=2`);
    const json = (await res.json()) as { files?: { id: string }[] };
    return json.files?.[0]?.id ?? null;
  }

  private async createFolder(parentId: string, name: string): Promise<string> {
    const res = await this.req(`${API}/files`, {
      method: "POST",
      body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parentId] })
    });
    return ((await res.json()) as { id: string }).id;
  }

  /** Resolve (criando se necessario) a pasta logica ate o caminho dado. */
  private async ensureFolder(path: string): Promise<string> {
    if (!path) return this.rootFolderId;
    if (this.folderCache.has(path)) return this.folderCache.get(path)!;
    const parts = path.split("/").filter(Boolean);
    let current = this.rootFolderId;
    let walked = "";
    for (const part of parts) {
      walked = walked ? `${walked}/${part}` : part;
      let id = await this.findFolder(current, part);
      if (!id) id = await this.createFolder(current, part);
      current = id;
      this.folderCache.set(walked, id);
    }
    return current;
  }

  private async findFileByName(folderId: string, name: string): Promise<string | null> {
    const q = `name = '${name}' and '${folderId}' in parents and trashed = false`;
    const res = await this.req(
      `${API}/files?q=${encodeURIComponent(q)}&fields=files(id,modifiedTime)&pageSize=2`
    );
    const json = (await res.json()) as { files?: { id: string; modifiedTime: string }[] };
    return json.files?.[0]?.id ?? null;
  }

  private async download(fileId: string): Promise<string> {
    const res = await this.req(`${API}/files/${fileId}?alt=media`);
    return res.text();
  }

  /** Reads a file explicitly selected by the user in Google Picker. */
  async readSelectedFile(fileId: string): Promise<string> {
    const id = fileId.trim();
    if (!id) throw new Error("O Google Picker não devolveu um ID de ficheiro.");
    return this.download(id);
  }

  async list(folderPath: string): Promise<StoredFile[]> {
    const folderId = await this.ensureFolder(folderPath);
    const q = `'${folderId}' in parents and trashed = false`;
    const res = await this.req(
      `${API}/files?q=${encodeURIComponent(q)}&fields=files(id,name,modifiedTime,mimeType)&pageSize=1000`
    );
    const json = (await res.json()) as {
      files?: { id: string; name: string; modifiedTime: string; mimeType: string }[];
    };
    const out: StoredFile[] = [];
    for (const f of json.files ?? []) {
      if (f.mimeType === FOLDER_MIME) continue;
      const content = await this.download(f.id);
      out.push({
        id: f.id, name: f.name, path: `${folderPath}/${f.name}`,
        content, modifiedTime: f.modifiedTime, parentPath: folderPath,
        ancestors: getAncestorPaths(`${folderPath}/${f.name}`)
      });
    }
    return out;
  }

  /** Lists files in a folder and recursively walks its child folders. */
  async listDescendants(folderPath: string): Promise<StoredFile[]> {
    const rootId = await this.ensureFolder(folderPath);
    const out: StoredFile[] = [];
    const visitedFolders = new Set([rootId]);

    const visit = async (folderId: string, logicalFolder: string): Promise<void> => {
      let nextPageToken: string | undefined;
      do {
        const params = new URLSearchParams({
          q: `'${folderId}' in parents and trashed = false`,
          fields: "nextPageToken,files(id,name,modifiedTime,mimeType)",
          pageSize: "1000"
        });
        if (nextPageToken) params.set("pageToken", nextPageToken);
        const res = await this.req(`${API}/files?${params.toString()}`);
        const page = (await res.json()) as {
          nextPageToken?: string;
          files?: { id: string; name: string; modifiedTime?: string; mimeType: string }[];
        };

        for (const entry of page.files ?? []) {
          const logicalPath = [logicalFolder, entry.name].filter(Boolean).join("/");
          if (entry.mimeType === FOLDER_MIME) {
            if (visitedFolders.has(entry.id)) continue;
            visitedFolders.add(entry.id);
            await visit(entry.id, logicalPath);
            continue;
          }
          const content = await this.download(entry.id);
          out.push({
            id: entry.id,
            name: entry.name,
            path: logicalPath,
            content,
            modifiedTime: entry.modifiedTime ?? new Date().toISOString(),
            parentPath: logicalFolder,
            ancestors: getAncestorPaths(logicalPath)
          });
        }
        nextPageToken = page.nextPageToken;
      } while (nextPageToken);
    };

    await visit(rootId, folderPath);
    return out;
  }

  async readFile(path: string): Promise<string | null> {
    const parts = path.split("/").filter(Boolean);
    const name = parts.pop()!;
    const folderId = await this.ensureFolder(parts.join("/"));
    const fileId = await this.findFileByName(folderId, name);
    if (!fileId) return null;
    return this.download(fileId);
  }

  async writeFile(path: string, content: string): Promise<StoredFile> {
    const parts = path.split("/").filter(Boolean);
    const name = parts.pop()!;
    const folderPath = parts.join("/");
    const folderId = await this.ensureFolder(folderPath);
    const existingId = await this.findFileByName(folderId, name);

    let url: string;
    let init: RequestInit;
    if (existingId) {
      url = `${UPLOAD}/files/${existingId}?uploadType=media`;
      init = { method: "PATCH", body: content };
    } else {
      url = `${UPLOAD}/files?uploadType=multipart`;
      const metadata = JSON.stringify({ name, parents: [folderId] });
      const body =
        `--${BOUNDARY}\r\n` +
        "Content-Type: application/json; charset=UTF-8\r\n\r\n" +
        metadata + "\r\n" +
        `--${BOUNDARY}\r\n` +
        "Content-Type: application/json; charset=UTF-8\r\n\r\n" +
        content + "\r\n" +
        `--${BOUNDARY}--`;
      init = {
        method: "POST",
        headers: { "Content-Type": `multipart/related; boundary=${BOUNDARY}` },
        body
      };
    }
    const res = await this.req(url, init);
    const saved = (await res.json()) as { id: string; modifiedTime?: string };
    return {
      id: saved.id, name, path, content,
      modifiedTime: saved.modifiedTime ?? new Date().toISOString(),
      parentPath: folderPath,
      ancestors: getAncestorPaths(path)
    };
  }

  async deleteFile(path: string): Promise<void> {
    const parts = path.split("/").filter(Boolean);
    const name = parts.pop()!;
    const folderId = await this.ensureFolder(parts.join("/"));
    const fileId = await this.findFileByName(folderId, name);
    if (fileId) await this.req(`${API}/files/${fileId}`, { method: "DELETE" });
  }
}
