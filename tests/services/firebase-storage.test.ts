import { describe, expect, it, vi } from "vitest";
import { FirebaseStorageDriver, type FirestoreGateway } from "../../src/services/firebase-storage.js";

describe("descendant subscription in Firestore", () => {
  it("watches all files under a logical match folder and converts records", () => {
    const stop = vi.fn();
    const record = {
      id: "partidas%2Froom%2Fatividade%2Fchat%2Fana%2Ejson",
      data: {
        path: "partidas/room/atividade/chat/ana.json",
        name: "ana.json",
        parentPath: "partidas/room/atividade/chat",
        content: "{}",
        modifiedTime: "2026-12-06T12:00:00.000Z",
        ancestors: ["partidas", "partidas/room", "partidas/room/atividade", "partidas/room/atividade/chat"]
      }
    };
    const gateway: FirestoreGateway = {
      getDocument: vi.fn(async () => null),
      queryDocuments: vi.fn(async () => []),
      writeBatch: vi.fn(async () => undefined),
      listenQuery: vi.fn((_collection, _filter, next) => {
        next([record]);
        return stop;
      })
    };
    const driver = new FirebaseStorageDriver(gateway);
    const listener = vi.fn();

    const unsubscribe = driver.subscribeDescendants("partidas/room", listener);

    expect(gateway.listenQuery).toHaveBeenCalledWith(
      "files",
      { field: "ancestors", operator: "array-contains", value: "partidas/room" },
      expect.any(Function),
      expect.any(Function)
    );
    expect(listener).toHaveBeenCalledWith([expect.objectContaining({
      path: "partidas/room/atividade/chat/ana.json", content: "{}"
    })]);
    unsubscribe?.();
    expect(stop).toHaveBeenCalledOnce();
  });
});
