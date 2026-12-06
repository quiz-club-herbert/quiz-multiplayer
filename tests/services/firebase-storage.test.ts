import { describe, expect, it, vi } from "vitest";
import {
  FirebaseStorageDriver,
  type FirestoreFilter,
  type FirestoreGateway,
  type FirestoreRecord,
  type FirestoreWrite
} from "../../src/services/firebase-storage.js";

class FakeFirestoreGateway implements FirestoreGateway {
  readonly documents = new Map<string, Record<string, unknown>>();
  writes: FirestoreWrite[][] = [];
  listener?: { filter: FirestoreFilter; next: (rows: FirestoreRecord[]) => void; error: (error: unknown) => void };

  private key(collection: string, id: string) { return `${collection}/${id}`; }

  async getDocument(collection: string, id: string) {
    const data = this.documents.get(this.key(collection, id));
    return data ? { id, data } : null;
  }

  async queryDocuments(collection: string, filter?: FirestoreFilter) {
    return [...this.documents.entries()]
      .filter(([key]) => key.startsWith(`${collection}/`))
      .map(([key, data]) => ({ id: key.slice(collection.length + 1), data }))
      .filter(({ data }) => !filter || (filter.operator === "=="
        ? data[filter.field] === filter.value
        : Array.isArray(data[filter.field]) && (data[filter.field] as unknown[]).includes(filter.value)));
  }

  async writeBatch(writes: FirestoreWrite[]) {
    this.writes.push(writes);
    for (const write of writes) this.documents.set(this.key(write.collection, write.id), write.data);
  }

  listenQuery(
    _collection: string,
    filter: FirestoreFilter,
    next: (rows: FirestoreRecord[]) => void,
    error: (error: unknown) => void
  ) {
    this.listener = { filter, next, error };
    return () => { this.listener = undefined; };
  }
}

describe("FirebaseStorageDriver", () => {
  it("stores ancestry metadata and separates direct children from nested descendants", async () => {
    const gateway = new FakeFirestoreGateway();
    const driver = new FirebaseStorageDriver(gateway);
    const nested = await driver.writeFile("perguntas/ciencia/espaco.json", "{}{}");
    const direct = await driver.writeFile("perguntas/geografia.json", "{\"ok\":true}");

    expect(nested).toMatchObject({
      name: "espaco.json",
      path: "perguntas/ciencia/espaco.json",
      parentPath: "perguntas/ciencia",
      ancestors: ["perguntas", "perguntas/ciencia"],
      content: "{}{}"
    });
    expect(gateway.writes[0][0].id).not.toContain("/");
    expect(gateway.writes[0][0].data.ancestors).toEqual(["perguntas", "perguntas/ciencia"]);
    await expect(driver.list("perguntas")).resolves.toEqual([direct]);
    await expect(driver.listDescendants("perguntas")).resolves.toEqual(
      expect.arrayContaining([nested, direct])
    );
  });

  it("reads files by logical path and rejects unsafe paths", async () => {
    const gateway = new FakeFirestoreGateway();
    const driver = new FirebaseStorageDriver(gateway);
    await driver.writeFile("partidas/m_1/partida.json", "manifest");

    await expect(driver.readFile("partidas/m_1/partida.json")).resolves.toBe("manifest");
    await expect(driver.readFile("partidas/../segredo.json")).rejects.toThrow(/caminho/i);
  });

  it("rejects contents at or above the 900 KiB document cap before writing", async () => {
    const gateway = new FakeFirestoreGateway();
    const driver = new FirebaseStorageDriver(gateway);
    await expect(driver.writeFile("perguntas/grande.json", "x".repeat(900 * 1024))).rejects.toThrow(/900 KiB/i);
    expect(gateway.writes).toHaveLength(0);
  });

  it("writes an open match manifest and its discovery index atomically", async () => {
    const gateway = new FakeFirestoreGateway();
    const driver = new FirebaseStorageDriver(gateway);
    const manifest = JSON.stringify({ matchId: "m_1", status: "open" });

    await driver.writeFile("partidas/m_1/partida.json", manifest);

    expect(gateway.writes[0]).toHaveLength(2);
    expect(gateway.writes[0].map((write) => write.collection).sort()).toEqual(["files", "openMatches"]);
    const index = gateway.writes[0].find((write) => write.collection === "openMatches")!;
    expect(index.data).toMatchObject({ matchId: "m_1", open: true, manifest });
    await expect(driver.listOpenMatchManifests()).resolves.toEqual([manifest]);
  });

  it("marks closed manifests as closed and streams index updates", async () => {
    const gateway = new FakeFirestoreGateway();
    const driver = new FirebaseStorageDriver(gateway);
    await driver.writeFile("partidas/m_1/partida.json", JSON.stringify({ matchId: "m_1", status: "finished" }));
    expect(gateway.writes[0][1].data.open).toBe(false);

    const receive = vi.fn();
    const unsubscribe = driver.subscribeOpenMatches(receive);
    gateway.listener!.next([{ id: "m_2", data: { manifest: "{\"matchId\":\"m_2\"}" } }]);
    expect(receive).toHaveBeenCalledWith(["{\"matchId\":\"m_2\"}"]);
    unsubscribe?.();
    expect(gateway.listener).toBeUndefined();
  });

  it("returns null and reports a synchronous listener setup failure", () => {
    const gateway = new FakeFirestoreGateway();
    gateway.listenQuery = () => {
      throw Object.assign(new Error("quota"), { code: "resource-exhausted" });
    };
    const driver = new FirebaseStorageDriver(gateway);
    const onError = vi.fn();

    const unsubscribe = driver.subscribeOpenMatches(vi.fn(), onError);

    expect(unsubscribe).toBeNull();
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({
      code: "resource-exhausted",
      message: expect.stringMatching(/cota gratuita.*Spark.*sem cobran[cç]a/i)
    }));
  });

  it("explains Spark quota pauses without suggesting billing and does not support deletes", async () => {
    const gateway = new FakeFirestoreGateway();
    gateway.writeBatch = async () => { throw Object.assign(new Error("quota"), { code: "resource-exhausted" }); };
    const driver = new FirebaseStorageDriver(gateway);

    await expect(driver.writeFile("perguntas/a.json", "{}"))
      .rejects.toThrow(/Spark.*pausad[ao].*sem cobran[cç]a/i);
    await expect(driver.deleteFile("perguntas/a.json")).rejects.toThrow(/exclus[aã]o.*desabilitada/i);
  });
});
