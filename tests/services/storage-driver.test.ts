import { afterEach, describe, expect, it, vi } from "vitest";
import { getAncestorPaths, MemoryStorageDriver } from "../../src/services/storage-driver.js";
import { LocalSimDriver } from "../../src/services/local-sim-driver.js";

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
  ] as const)("includes required ancestors in %s files", async (_name, createDriver) => {
    const file = await createDriver().writeFile("perguntas/ciencia/espaco.json", "{}");
    expect(file.ancestors).toEqual(["perguntas", "perguntas/ciencia"]);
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

    await expect(driver.list("perguntas")).resolves.toMatchObject([
      { path: oldRecord.path, ancestors: ["perguntas", "perguntas/ciencia"] }
    ]);
  });
});
