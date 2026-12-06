import { afterEach, describe, expect, it, vi } from "vitest";
import { getAncestorPaths, MemoryStorageDriver } from "../../src/services/storage-driver.js";
import { LocalSimDriver } from "../../src/services/local-sim-driver.js";
import { LocalDriveDriver } from "../../src/services/local-drive-driver.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

afterEach(() => vi.unstubAllGlobals());

describe("StoredFile ancestry metadata", () => {
  it("returns each containing folder from root through the immediate parent", () => {
    expect(getAncestorPaths("perguntas/ciencia/espaco.json")).toEqual([
      "perguntas",
      "perguntas/ciencia"
    ]);
    expect(getAncestorPaths("versao.json")).toEqual([]);
  });

  it.each([
    ["memory", () => new MemoryStorageDriver()],
    ["local simulator", () => new LocalSimDriver()]
  ] as const)("separates direct listing from recursive descendants in %s", async (_name, createDriver) => {
    const driver = createDriver();
    const folder = `teste-${crypto.randomUUID()}`;
    const direct = await driver.writeFile(`${folder}/direto.json`, "{}");
    const nested = await driver.writeFile(`${folder}/tema/nested.json`, "{}");

    expect(direct.ancestors).toEqual([folder]);
    expect(nested.ancestors).toEqual([folder, `${folder}/tema`]);
    await expect(driver.list(folder)).resolves.toMatchObject([
      expect.objectContaining({ path: direct.path, ancestors: direct.ancestors })
    ]);
    await expect(driver.listDescendants(folder)).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ path: direct.path, ancestors: direct.ancestors }),
      expect.objectContaining({ path: nested.path, ancestors: nested.ancestors })
    ]));
  });

  it("fills ancestry metadata when loading older local simulator records", async () => {
    const oldRecord = {
      id: "legacy",
      name: "espaco.json",
      path: "perguntas/ciencia/espaco.json",
      content: "{}",
      modifiedTime: "2026-01-01T00:00:00.000Z",
      parentPath: "perguntas/ciencia"
    };
    vi.stubGlobal("localStorage", {
      getItem: () => JSON.stringify([oldRecord]),
      setItem: vi.fn()
    });
    const driver = new LocalSimDriver();

    await expect(driver.listDescendants("perguntas")).resolves.toMatchObject([
      { path: oldRecord.path, ancestors: ["perguntas", "perguntas/ciencia"] }
    ]);
  });

  it("lists LocalDrive direct children separately from recursive descendants", async () => {
    const root = await mkdtemp(join(tmpdir(), "quiz-storage-list-"));
    try {
      const driver = new LocalDriveDriver(root);
      const direct = await driver.writeFile("perguntas/direto.json", "{}");
      const nested = await driver.writeFile("perguntas/ciencia/nested.json", "{}");

      await expect(driver.list("perguntas")).resolves.toMatchObject([
        expect.objectContaining({ path: direct.path, ancestors: direct.ancestors })
      ]);
      await expect(driver.listDescendants("perguntas")).resolves.toEqual(expect.arrayContaining([
        expect.objectContaining({ path: direct.path, ancestors: direct.ancestors }),
        expect.objectContaining({ path: nested.path, ancestors: nested.ancestors })
      ]));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
