import { describe, expect, it } from "vitest";
import { basename, resolve } from "node:path";
import { collectQuestionPackFiles } from "../../scripts/question-files.js";

describe("descoberta de pacotes JSON", () => {
  it("inclui os pacotes do catálogo e ignora o manifesto", () => {
    const files = collectQuestionPackFiles(resolve("public/packs/"));
    expect(files.map((file) => basename(file)).sort()).toEqual([
      "conhecimentos_gerais.json",
      "mitologia_deuses_gregos.json"
    ]);
  });
});
