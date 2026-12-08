import { describe, it, expect, vi } from "vitest";
import { MemoryStorageDriver, type StorageDriver, type StoredFile } from "../../src/services/storage-driver.js";
import { SyncManager } from "../../src/services/sync-manager.js";
import { buildSnapshot, snapshotHash } from "../../src/core/question-engine.js";
import { createManifest, newMatchId } from "../../src/repositories/matches.js";
import { validateQuestionPackText } from "../../src/services/file-validator.js";
import { buildCatalog, packsToMap } from "../../src/repositories/questions.js";
import { readFileSync } from "node:fs";
import type { QuestionPack } from "../../src/types/index.js";

const packText = readFileSync("public/packs/mitologia_deuses_gregos.json", "utf-8");
const pack = JSON.parse(packText) as QuestionPack;

function makeRounds() {
  return [{
    roundId: "round_01",
    theme: { packIds: ["mitologia.deuses_gregos"] as string[] },
    type: "mixed" as const, mode: "normal" as const,
    difficulty: "mixed" as const, quantity: 5, timeLimitMs: 15000
  }];
}

function makeRoster() {
  return [{ playerId: "j1", displayName: "Jogador" }];
}

describe("protocolo descentralizado via StorageDriver", () => {
  it("retorna ausência de tempo de servidor sem sala ao vivo", async () => {
    const sync = new SyncManager(new MemoryStorageDriver());

    await expect(sync.markQuestionReady(
      "partida_local", { playerId: "j1", displayName: "Jogador" }, "round_01_q001"
    )).resolves.toBeNull();
  });

  it("streams only unique open manifests and exposes listener cleanup/errors", () => {
    const open = createManifest({
      matchId: "partida_aberta", matchType: "individual", title: "Aberta",
      createdBy: "j1", roster: makeRoster(), rounds: makeRounds(), snapshotHash: "deadbeef"
    });
    const inProgress = { ...open, matchId: "partida_rodando", status: "in_progress" as const };
    const closed = { ...open, matchId: "partida_fechada", status: "finalized" as const };
    let publish!: (raw: string[]) => void;
    let reportError!: (error: Error) => void;
    const unsubscribe = vi.fn();
    const driver = Object.assign(new MemoryStorageDriver(), {
      subscribeOpenMatches(listener: (raw: string[]) => void, onError?: (error: Error) => void) {
        publish = listener;
        reportError = onError ?? (() => undefined);
        return unsubscribe;
      }
    });
    const listener = vi.fn();
    const onError = vi.fn();
    const sync = new SyncManager(driver);

    const stop = sync.subscribeOpenMatches(listener, onError);
    expect(typeof stop).toBe("function");
    publish([
      JSON.stringify(open),
      "not json",
      JSON.stringify({ matchId: "partida_manifest-incompleto", status: "open", title: "Sem estrutura" }),
      JSON.stringify({
        matchId: "partida_sem-contrato", title: "Campos de lobby apenas", status: "open",
        matchType: "individual", roster: makeRoster(), rounds: makeRounds()
      }),
      JSON.stringify({
        ...open,
        matchId: "partida_rodada-invalida",
        rounds: [{ roundId: "round_01", theme: { packIds: ["pack"] }, type: "mixed", mode: "normal", difficulty: "mixed", quantity: 5 }]
      }),
      JSON.stringify({ ...open, matchId: "partida_roster-invalido", roster: [{ playerId: 7, displayName: "Inválido" }] }),
      JSON.stringify(inProgress),
      JSON.stringify(closed),
      JSON.stringify(open)
    ]);
    expect(listener).toHaveBeenCalledWith([open, inProgress]);

    const failure = new Error("listener failed");
    reportError(failure);
    expect(onError).toHaveBeenCalledWith(failure);
    stop?.();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("discovers valid manifests with 100 rounds", async () => {
    const round = makeRounds()[0];
    const rounds = Array.from({ length: 100 }, (_, index) => ({
      ...round,
      roundId: `round_${String(index + 1).padStart(2, "0")}`
    }));
    const manifest = createManifest({
      matchId: "partida_cem-rodadas", matchType: "individual", title: "Cem rodadas",
      createdBy: "j1", roster: makeRoster(), rounds, snapshotHash: "deadbeef"
    });
    const driver = Object.assign(new MemoryStorageDriver(), {
      listOpenMatchManifests: vi.fn(async () => [JSON.stringify(manifest)])
    });

    await expect(new SyncManager(driver).listOpenMatches()).resolves.toEqual([manifest]);
    expect(manifest.rounds).toHaveLength(100);
  });

  it("rejects invalid date-time values and extra contract properties", async () => {
    const manifest = createManifest({
      matchId: "partida_schema-valido", matchType: "individual", title: "Schema válido",
      createdBy: "j1", roster: makeRoster(), rounds: makeRounds(), snapshotHash: "deadbeef"
    });
    const invalidRound = { ...manifest.rounds[0], unexpected: true };
    const invalidThemeRound = {
      ...manifest.rounds[0],
      theme: { ...manifest.rounds[0].theme, unexpected: true }
    };
    const invalidRosterMember = { ...manifest.roster[0], unexpected: true };
    const invalidManifests = [
      { ...manifest, matchId: "partida_data-curta", createdAtIso: "2026" },
      { ...manifest, matchId: "partida_extra-raiz", unexpected: true },
      { ...manifest, matchId: "partida_extra-rodada", rounds: [invalidRound] },
      { ...manifest, matchId: "partida_extra-tema", rounds: [invalidThemeRound] },
      { ...manifest, matchId: "partida_extra-roster", roster: [invalidRosterMember] }
    ];
    const driver = Object.assign(new MemoryStorageDriver(), {
      listOpenMatchManifests: vi.fn(async () => [manifest, ...invalidManifests].map((value) => JSON.stringify(value)))
    });

    await expect(new SyncManager(driver).listOpenMatches()).resolves.toEqual([manifest]);
  });

  it("accepts RFC3339 date-time using lowercase t and z", async () => {
    const manifest = createManifest({
      matchId: "partida_data-minuscula", matchType: "individual", title: "Data RFC3339",
      createdBy: "j1", roster: makeRoster(), rounds: makeRounds(), snapshotHash: "deadbeef"
    });
    const lowercaseDateTime = {
      ...manifest,
      matchId: "partida_data-rfc3339",
      createdAtIso: "2026-12-06t00:00:00z"
    };
    const driver = Object.assign(new MemoryStorageDriver(), {
      listOpenMatchManifests: vi.fn(async () => [manifest, lowercaseDateTime].map((value) => JSON.stringify(value)))
    });

    await expect(new SyncManager(driver).listOpenMatches()).resolves.toEqual([manifest, lowercaseDateTime]);
  });

  it("returns null when the storage driver does not support realtime subscriptions", () => {
    const sync = new SyncManager(new MemoryStorageDriver());
    expect(sync.subscribeOpenMatches(vi.fn())).toBeNull();
  });

  it("subscribes to only the canonical match manifest and rejects mismatched updates", () => {
    const manifest = createManifest({
      matchId: "partida_manifest-watch", matchType: "individual", title: "Sala",
      createdBy: "j1", roster: makeRoster(), rounds: makeRounds(), snapshotHash: "deadbeef"
    });
    let publish!: (file: { path: string; content: string } | null) => void;
    const subscribeFile = vi.fn((_path: string, listener: typeof publish) => {
      publish = listener;
      return () => undefined;
    });
    const driver = Object.assign(new MemoryStorageDriver(), { subscribeFile });
    const sync = new SyncManager(driver);
    const listener = vi.fn();

    sync.subscribeMatchManifest(manifest.matchId, listener);
    publish({ path: `partidas/${manifest.matchId}/partida.json`, content: JSON.stringify(manifest) });
    publish({ path: `partidas/${manifest.matchId}/partida.json`, content: JSON.stringify({ ...manifest, matchId: "partida_outra" }) });
    publish({ path: "partidas/partida_manifest-watch/resultados/j1.json", content: JSON.stringify(manifest) });
    publish(null);

    expect(subscribeFile).toHaveBeenCalledWith(`partidas/${manifest.matchId}/partida.json`, expect.any(Function), undefined);
    expect(listener).toHaveBeenCalledOnce();
    expect(listener).toHaveBeenCalledWith(manifest);
  });

  it("reports synchronous realtime setup failures and returns null", () => {
    const setupError = { message: "listener setup failed", code: "unavailable" };
    const drive = Object.assign(new MemoryStorageDriver(), {
      subscribeOpenMatches: vi.fn(() => { throw setupError; })
    });
    const onError = vi.fn();

    const stop = new SyncManager(drive).subscribeOpenMatches(vi.fn(), onError);

    expect(stop).toBeNull();
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({
      message: "listener setup failed",
      code: "unavailable"
    }));
  });

  it("prefers indexed open-match manifests when the driver supports them", async () => {
    const manifest = createManifest({
      matchId: "partida_indexada", matchType: "individual", title: "Indexada",
      createdBy: "j1", roster: makeRoster(), rounds: makeRounds(), snapshotHash: "deadbeef"
    });
    const drive = Object.assign(new MemoryStorageDriver(), {
      list: vi.fn(async () => []),
      listDescendants: vi.fn(async () => []),
      listOpenMatchManifests: vi.fn(async () => [JSON.stringify(manifest)])
    });
    const sync = new SyncManager(drive);

    await expect(sync.listOpenMatches()).resolves.toEqual([manifest]);
    expect(drive.listOpenMatchManifests).toHaveBeenCalledOnce();
    expect(drive.listDescendants).not.toHaveBeenCalled();
    expect(drive.list).not.toHaveBeenCalled();
  });

  it("uses recursive descendants when the driver has no open-match index", async () => {
    const manifest = createManifest({
      matchId: "partida_recursiva", matchType: "individual", title: "Recursiva",
      createdBy: "j1", roster: makeRoster(), rounds: makeRounds(), snapshotHash: "deadbeef"
    });
    const drive = new MemoryStorageDriver();
    await drive.writeFile(`partidas/${manifest.matchId}/partida.json`, JSON.stringify(manifest));
    const directList = vi.spyOn(drive, "list");
    const recursiveList = vi.spyOn(drive, "listDescendants");
    const sync = new SyncManager(drive);

    await expect(sync.listOpenMatches()).resolves.toEqual([manifest]);
    expect(recursiveList).toHaveBeenCalledWith("partidas");
    expect(directList).not.toHaveBeenCalled();
  });

  it("keeps list-only legacy drivers compatible when optional capabilities are absent", async () => {
    const manifest = createManifest({
      matchId: "partida_legacy", matchType: "individual", title: "Legada",
      createdBy: "j1", roster: makeRoster(), rounds: makeRounds(), snapshotHash: "deadbeef"
    });
    const file: StoredFile = {
      id: "legacy-file",
      name: "partida.json",
      path: `partidas/${manifest.matchId}/partida.json`,
      content: JSON.stringify(manifest),
      modifiedTime: "2026-12-06T00:00:00.000Z",
      parentPath: `partidas/${manifest.matchId}`,
      ancestors: ["partidas", `partidas/${manifest.matchId}`]
    };
    const legacyDriver: StorageDriver = {
      kind: "memory",
      list: vi.fn(async () => [file]),
      readFile: vi.fn(async () => null),
      writeFile: vi.fn(async () => file),
      deleteFile: vi.fn(async () => undefined)
    };

    await expect(new SyncManager(legacyDriver).listOpenMatches()).resolves.toEqual([manifest]);
    expect(legacyDriver.list).toHaveBeenCalledWith("partidas");
  });

  it("publica manifesto+snapshot e recarrega com verificação de hash", async () => {
    const drive = new MemoryStorageDriver();
    const sync = new SyncManager(drive);
    const packsById = new Map([[pack.packId, pack]]);
    const matchId = newMatchId();
    const snapshot = buildSnapshot({ matchId, rounds: makeRounds(), packsById });
    const manifest = createManifest({
      matchId, matchType: "individual", title: "Teste", createdBy: "jogador_1",
      roster: [{ playerId: "jogador_1", displayName: "Um" }],
      rounds: makeRounds(), snapshotHash: snapshotHash(snapshot)
    });
    await sync.publishMatch(manifest, snapshot);
    const loaded = await sync.loadMatch(matchId);
    expect(loaded).not.toBeNull();
    expect(loaded!.manifest.matchId).toBe(matchId);
    expect(loaded!.snapshot.rounds[0].questions.length).toBe(5);
  });

  it("rejeita snapshot cujo hash não corresponde ao manifesto", async () => {
    const drive = new MemoryStorageDriver();
    const sync = new SyncManager(drive);
    const packsById = new Map([[pack.packId, pack]]);
    const matchId = newMatchId();
    const snapshot = buildSnapshot({ matchId, rounds: makeRounds(), packsById });
    const manifest = createManifest({
      matchId, matchType: "individual", title: "Teste", createdBy: "jogador_1",
      roster: [], rounds: makeRounds(), snapshotHash: "deadbeef"
    });
    await expect(sync.publishMatch(manifest, snapshot)).rejects.toThrow(/snapshotHash/);
  });

  it("join congelado: roster cresce uma vez só por jogador", async () => {
    const drive = new MemoryStorageDriver();
    const sync = new SyncManager(drive);
    const packsById = new Map([[pack.packId, pack]]);
    const matchId = newMatchId();
    const snapshot = buildSnapshot({ matchId, rounds: makeRounds(), packsById });
    const manifest = createManifest({
      matchId, matchType: "individual", title: "T", createdBy: "j1",
      roster: [{ playerId: "j1", displayName: "A" }],
      rounds: makeRounds(), snapshotHash: snapshotHash(snapshot)
    });
    await sync.publishMatch(manifest, snapshot);
    const player = {
      schemaVersion: "1.0.0" as const, playerId: "j2", displayName: "B",
      avatarId: "x", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    };
    const after1 = await sync.joinMatch(manifest, player as any);
    const after2 = await sync.joinMatch(after1, player as any);
    expect(after2.roster.length).toBe(2);
  });

  it("upload repetido com mesmos dados não duplica (idempotência por revision)", async () => {
    const drive = new MemoryStorageDriver();
    const sync = new SyncManager(drive);
    const r1 = {
      schemaVersion: "1.0.0" as const, matchId: "partida_x", playerId: "jogador_ana",
      revision: 1, currentRound: 1, status: "playing" as const,
      answers: [], updatedAtIso: "2026-01-01T00:00:00.000Z"
    };
    await sync.uploadResult(r1);
    await sync.uploadResult(r1);
    const results = await sync.loadResults("partida_x");
    expect(results.length).toBe(1);
    expect(results[0].revision).toBe(1);
  });

  it("ignora resultados cujo jogador não corresponde ao arquivo de origem", async () => {
    const drive = new MemoryStorageDriver();
    const sync = new SyncManager(drive);
    await drive.writeFile("partidas/partida_x/resultados/jogador_ana.json", JSON.stringify({
      schemaVersion: "1.0.0", matchId: "partida_x", playerId: "jogador_bia",
      revision: 1, currentRound: 1, status: "finished", answers: [], updatedAtIso: "2026-01-01T00:00:00.000Z"
    }));

    await expect(sync.loadResults("partida_x")).resolves.toEqual([]);
  });

  it("catálogo isola pacotes inválidos e detecta conflitos de packId", async () => {
    const drive = new MemoryStorageDriver();
    await drive.writeFile("perguntas/bom.json", packText);
    await drive.writeFile("perguntas/ruim.json", "{ quebra }");
    const clone = JSON.parse(packText);
    clone.packId = "conflito.idem";
    await drive.writeFile("perguntas/conf1.json", JSON.stringify(clone));
    await drive.writeFile("perguntas/conf2.json", JSON.stringify(clone));

    const catalog = await buildCatalog(drive);
    expect(catalog.invalid.length).toBe(1);
    // bom.json + conflito: o pacotes em conflito saem do catálogo jogável
    const ids = catalog.valid.map((c) => c.pack.packId);
    expect(ids).toContain("mitologia.deuses_gregos");
    expect(ids).not.toContain("conflito.idem");
    expect(catalog.conflicts.length).toBe(1);
  });

  it("descobre pacotes em subpastas usando a capacidade recursiva do driver", async () => {
    const drive = new MemoryStorageDriver();
    await drive.writeFile("perguntas/ciencia/astronomia.json", packText);
    const direct = vi.spyOn(drive, "list");
    const descendants = vi.spyOn(drive, "listDescendants");

    const catalog = await buildCatalog(drive);

    expect(catalog.valid.map((entry) => entry.pack.packId)).toContain(pack.packId);
    expect(descendants).toHaveBeenCalledWith("perguntas");
    expect(direct).not.toHaveBeenCalled();
  });

  it("validação do CLI e da aplicação usam as mesmas regras", () => {
    const ok = validateQuestionPackText("x.json", packText);
    expect(ok.ok).toBe(true);
    const bad = validateQuestionPackText("x.json", packText.replace('"1.0.0"', '"9.9.9"'));
    expect(bad.ok).toBe(false);
  });
});
