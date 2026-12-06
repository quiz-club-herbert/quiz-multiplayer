import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { importQuestionPack } from "../../src/services/question-pack-import.js";
import { seedBundledQuestionPacks } from "../../src/services/question-pack-seed.js";
import { MemoryStorageDriver } from "../../src/services/storage-driver.js";

const validPack = readFileSync(resolve("public/packs/mitologia_deuses_gregos.json"), "utf-8");
const validPackData = JSON.parse(validPack) as { packId: string };

describe("local question pack import", () => {
  it("validates and stores a JSON pack through the storage driver", async () => {
    const driver = new MemoryStorageDriver();

    await expect(importQuestionPack(driver, "novo-pacote.json", validPack)).resolves.toEqual({
      path: "perguntas/novo-pacote.json",
      packId: validPackData.packId
    });
    await expect(driver.readFile("perguntas/novo-pacote.json")).resolves.toBe(validPack);
  });

  it("rejects malformed or unsupported files before writing", async () => {
    const driver = new MemoryStorageDriver();

    await expect(importQuestionPack(driver, "ruim.json", "{oops")).rejects.toThrow(/malformado/i);
    await expect(importQuestionPack(driver, "notas.txt", validPack)).rejects.toThrow(/\.json/i);
    await expect(driver.listDescendants("perguntas")).resolves.toEqual([]);
  });

  it("rejects a packId that already exists in the catalog", async () => {
    const driver = new MemoryStorageDriver();
    await driver.writeFile("perguntas/existente.json", validPack);

    await expect(importQuestionPack(driver, "copia.json", validPack)).rejects.toThrow(/packId/i);
    await expect(driver.readFile("perguntas/copia.json")).resolves.toBeNull();
  });

  it("rejects a packId reserved by an existing pack that is currently invalid", async () => {
    const driver = new MemoryStorageDriver();
    const invalidExisting = JSON.parse(validPack) as Record<string, unknown>;
    invalidExisting.title = "";
    await driver.writeFile("perguntas/em-revisao.json", JSON.stringify(invalidExisting));

    await expect(importQuestionPack(driver, "copia.json", validPack)).rejects.toThrow(/packId/i);
    await expect(driver.readFile("perguntas/copia.json")).resolves.toBeNull();
  });

  it("rejects a duplicate filename even if its packId differs", async () => {
    const driver = new MemoryStorageDriver();
    await driver.writeFile("perguntas/mitologia_deuses_gregos.json", "user content");
    const differentPack = JSON.parse(validPack) as Record<string, unknown>;
    differentPack.packId = "outro.pack";

    await expect(importQuestionPack(
      driver,
      "mitologia_deuses_gregos.json",
      JSON.stringify(differentPack)
    )).rejects.toThrow(/nome/i);
    await expect(driver.readFile("perguntas/mitologia_deuses_gregos.json")).resolves.toBe("user content");
  });
});

describe("bundled question pack seeding", () => {
  it("writes missing packs, preserves existing files, and is idempotent", async () => {
    const driver = new MemoryStorageDriver();
    await driver.writeFile("perguntas/mitologia_deuses_gregos.json", "user-edited content");
    const packs = [
      { path: "perguntas/mitologia_deuses_gregos.json", content: "bundled content" },
      { path: "perguntas/conhecimentos_gerais.json", content: "another pack" }
    ];

    await expect(seedBundledQuestionPacks(driver, packs)).resolves.toEqual([
      "perguntas/conhecimentos_gerais.json"
    ]);
    await seedBundledQuestionPacks(driver, packs);

    await expect(driver.readFile("perguntas/mitologia_deuses_gregos.json")).resolves.toBe("user-edited content");
    await expect(driver.readFile("perguntas/conhecimentos_gerais.json")).resolves.toBe("another pack");
  });
});
