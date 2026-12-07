import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  where,
  writeBatch,
  type Firestore
} from "firebase/firestore";
import { getAncestorPaths, type StorageDriver, type StoredFile } from "./storage-driver.js";

export const MAX_FIRESTORE_CONTENT_BYTES = 900 * 1024;
const FILES_COLLECTION = "files";
const OPEN_MATCHES_COLLECTION = "openMatches";

export interface FirestoreFilter {
  field: string;
  operator: "==" | "array-contains";
  value: unknown;
}

export interface FirestoreRecord {
  id: string;
  data: Record<string, unknown>;
}

export interface FirestoreWrite {
  collection: string;
  id: string;
  data: Record<string, unknown>;
}

/** Small gateway keeps the storage protocol testable without an emulator. */
export interface FirestoreGateway {
  getDocument(collection: string, id: string): Promise<FirestoreRecord | null>;
  queryDocuments(collection: string, filter?: FirestoreFilter): Promise<FirestoreRecord[]>;
  writeBatch(writes: FirestoreWrite[]): Promise<void>;
  listenQuery(
    collection: string,
    filter: FirestoreFilter,
    next: (records: FirestoreRecord[]) => void,
    error: (error: unknown) => void
  ): () => void;
}

/** Adapter over the modular Firebase Web SDK. */
export function createFirestoreGateway(db: Firestore): FirestoreGateway {
  return {
    async getDocument(collectionName, id) {
      const snapshot = await getDoc(doc(db, collectionName, id));
      return snapshot.exists() ? { id: snapshot.id, data: snapshot.data() } : null;
    },
    async queryDocuments(collectionName, filter) {
      const collectionRef = collection(db, collectionName);
      const target = filter
        ? query(collectionRef, where(filter.field, filter.operator, filter.value))
        : collectionRef;
      const snapshot = await getDocs(target);
      return snapshot.docs.map((item) => ({ id: item.id, data: item.data() }));
    },
    async writeBatch(writes) {
      const batch = writeBatch(db);
      for (const write of writes) batch.set(doc(db, write.collection, write.id), write.data);
      await batch.commit();
    },
    listenQuery(collectionName, filter, next, error) {
      const target = query(
        collection(db, collectionName),
        where(filter.field, filter.operator, filter.value)
      );
      return onSnapshot(
        target,
        (snapshot) => next(snapshot.docs.map((item) => ({ id: item.id, data: item.data() }))),
        error
      );
    }
  };
}

function normalizedPath(path: string, allowRoot = false): string {
  if (allowRoot && path === "") return "";
  if (!path || path.trim() !== path || path.startsWith("/") || path.includes("\\")) {
    throw new Error("Caminho lógico inválido.");
  }
  const segments = path.split("/");
  if (segments.some((part) => !part || part === "." || part === "..")) {
    throw new Error("Caminho lógico inválido.");
  }
  return path;
}

/** Firestore document IDs cannot contain `/`; escaping the whole path is stable and reversible. */
function documentId(path: string): string {
  const id = encodeURIComponent(path).replaceAll(".", "%2E");
  if (new TextEncoder().encode(id).byteLength > 1500) {
    throw new Error("O caminho do arquivo é longo demais para o Firestore.");
  }
  return id;
}

function pathMetadata(path: string) {
  const segments = path.split("/");
  const name = segments.pop()!;
  const parentPath = segments.join("/");
  const ancestors = getAncestorPaths(path);
  return { name, parentPath, ancestors };
}

function logicalPathFromDocumentId(id: string): string | null {
  try {
    const path = decodeURIComponent(id);
    normalizedPath(path);
    return documentId(path) === id ? path : null;
  } catch { return null; }
}

function asError(error: unknown): Error {
  const value = error as { code?: string; message?: string } | null;
  if (value?.code === "resource-exhausted" || value?.code === "quota-exceeded") {
    return Object.assign(
      new Error("A cota gratuita do Firebase Spark foi atingida. A sincronização está pausada sem cobrança e pode voltar quando a cota renovar."),
      { code: value.code }
    );
  }
  if (value?.code === "permission-denied") {
    return Object.assign(
      new Error("O Firebase recusou esta operação. Confirma que entraste com uma conta Google autorizada."),
      { code: value.code }
    );
  }
  return error instanceof Error ? error : new Error(value?.message ?? String(error));
}

function storedFile(record: FirestoreRecord): StoredFile | null {
  const data = record.data;
  const path = logicalPathFromDocumentId(record.id);
  if (!path || typeof data.content !== "string" || typeof data.modifiedTime !== "string") return null;
  const metadata = pathMetadata(path);
  return {
    id: record.id,
    path,
    name: metadata.name,
    content: data.content,
    parentPath: metadata.parentPath,
    modifiedTime: data.modifiedTime,
    ancestors: metadata.ancestors
  };
}

/** Stores logical files and a small index for realtime discovery of open matches. */
export class FirebaseStorageDriver implements StorageDriver {
  readonly kind = "firebase" as const;

  constructor(private readonly firestore: FirestoreGateway) {}

  async list(folderPath: string): Promise<StoredFile[]> {
    const folder = normalizedPath(folderPath, true);
    try {
      const records = await this.firestore.queryDocuments(FILES_COLLECTION, folder
        ? { field: "parentPath", operator: "==", value: folder }
        : { field: "parentPath", operator: "==", value: "" });
      return records.map(storedFile).filter((file): file is StoredFile => file !== null);
    } catch (error) {
      throw asError(error);
    }
  }

  async listDescendants(folderPath: string): Promise<StoredFile[]> {
    const folder = normalizedPath(folderPath, true);
    try {
      const records = await this.firestore.queryDocuments(FILES_COLLECTION, folder
        ? { field: "ancestors", operator: "array-contains", value: folder }
        : undefined);
      return records.map(storedFile).filter((file): file is StoredFile => file !== null);
    } catch (error) {
      throw asError(error);
    }
  }

  async readFile(path: string): Promise<string | null> {
    const safePath = normalizedPath(path);
    try {
      const record = await this.firestore.getDocument(FILES_COLLECTION, documentId(safePath));
      return typeof record?.data.content === "string" ? record.data.content : null;
    } catch (error) {
      throw asError(error);
    }
  }

  async writeFile(path: string, content: string): Promise<StoredFile> {
    const safePath = normalizedPath(path);
    if (new TextEncoder().encode(content).byteLength >= MAX_FIRESTORE_CONTENT_BYTES) {
      throw new Error("O conteúdo precisa ter menos de 900 KiB para ser guardado no Firebase.");
    }
    const metadata = pathMetadata(safePath);
    const file: StoredFile = {
      id: documentId(safePath),
      path: safePath,
      name: metadata.name,
      parentPath: metadata.parentPath,
      content,
      modifiedTime: new Date().toISOString(),
      ancestors: metadata.ancestors
    };
    const writes: FirestoreWrite[] = [{
      collection: FILES_COLLECTION,
      id: file.id,
      data: { ...file, ancestors: metadata.ancestors }
    }];

    const matchPath = safePath.match(/^partidas\/([^/]+)\/partida\.json$/);
    if (matchPath) {
      const pathMatchId = matchPath[1];
      let manifest: Record<string, unknown> | null = null;
      try {
        const parsed: unknown = JSON.parse(content);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          manifest = parsed as Record<string, unknown>;
        }
      } catch { /* malformed manifests are indexed closed and can be diagnosed in the app */ }
      const matchId = typeof manifest?.matchId === "string" ? manifest.matchId : pathMatchId;
      const isOpen = matchId === pathMatchId &&
        (manifest?.status === "open" || manifest?.status === "in_progress");
      writes.push({
        collection: OPEN_MATCHES_COLLECTION,
        id: documentId(pathMatchId),
        data: {
          matchId: pathMatchId,
          open: isOpen,
          manifest: content,
          modifiedTime: file.modifiedTime
        }
      });
    }

    try {
      await this.firestore.writeBatch(writes);
      return file;
    } catch (error) {
      throw asError(error);
    }
  }

  async deleteFile(_path: string): Promise<void> {
    throw new Error("A exclusão de arquivos está desabilitada no acesso do jogo.");
  }

  async listOpenMatchManifests(): Promise<string[]> {
    try {
      const records = await this.firestore.queryDocuments(OPEN_MATCHES_COLLECTION, {
        field: "open", operator: "==", value: true
      });
      return records
        .map((record) => record.data.manifest)
        .filter((manifest): manifest is string => typeof manifest === "string");
    } catch (error) {
      throw asError(error);
    }
  }

  subscribeOpenMatches(
    listener: (manifests: string[]) => void,
    onError?: (error: Error) => void
  ): (() => void) | null {
    try {
      return this.firestore.listenQuery(
        OPEN_MATCHES_COLLECTION,
        { field: "open", operator: "==", value: true },
        (records) => listener(records
          .map((record) => record.data.manifest)
          .filter((manifest): manifest is string => typeof manifest === "string")),
        (error) => onError?.(asError(error))
      );
    } catch (error) {
      onError?.(asError(error));
      return null;
    }
  }

  subscribeDescendants(
    folderPath: string,
    listener: (files: StoredFile[]) => void,
    onError?: (error: Error) => void
  ): (() => void) | null {
    const folder = normalizedPath(folderPath, true);
    if (!folder) return null;
    try {
      return this.firestore.listenQuery(
        FILES_COLLECTION,
        { field: "ancestors", operator: "array-contains", value: folder },
        (records) => listener(records.map(storedFile).filter((file): file is StoredFile => file !== null)),
        (error) => onError?.(asError(error))
      );
    } catch (error) {
      onError?.(asError(error));
      return null;
    }
  }

  subscribeFile(
    path: string,
    listener: (file: StoredFile | null) => void,
    onError?: (error: Error) => void
  ): (() => void) | null {
    const safePath = normalizedPath(path);
    const id = documentId(safePath);
    try {
      return this.firestore.listenQuery(
        FILES_COLLECTION,
        { field: "id", operator: "==", value: id },
        (records) => {
          const record = records.find((item) => item.id === id);
          const file = record ? storedFile(record) : null;
          listener(file?.path === safePath ? file : null);
        },
        (error) => onError?.(asError(error))
      );
    } catch (error) {
      onError?.(asError(error));
      return null;
    }
  }

}
