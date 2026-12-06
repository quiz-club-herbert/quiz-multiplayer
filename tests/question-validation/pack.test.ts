import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { validateQuestionPackText, detectPackConflicts } from "../../src/services/file-validator.js";

const validPack = JSON.parse(
  readFileSync(resolve("public/packs/mitologia_deuses_gregos.json"), "utf-8")
);
const geralPack = JSON.parse(
  readFileSync(resolve("public/packs/conhecimentos_gerais.json"), "utf-8")
);

describe("validação de pacotes de perguntas", () => {
  it("aceita os pacotes de exemplo do repositório", () => {
    const r1 = validateQuestionPackText("gregos.json", JSON.stringify(validPack));
    expect(r1.ok, r1.errors.join("\n")).toBe(true);
    expect(r1.questionCount).toBe(10);
    const r2 = validateQuestionPackText("gerais.json", JSON.stringify(geralPack));
    expect(r2.ok, r2.errors.join("\n")).toBe(true);
  });

  it("rejeita JSON malformado", () => {
    const r = validateQuestionPackText("ruim.json", "{invalido,,}");
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toContain("malformado");
  });

  it("rejeita schemaVersion incompatível com mensagem clara", () => {
    const pack = { ...validPack, schemaVersion: "2.0.0" };
    const r = validateQuestionPackText("v2.json", JSON.stringify(pack));
    expect(r.ok).toBe(false);
    expect(r.errors.join(" ")).toContain("incompatível");
  });

  it("rejeita IDs de pergunta duplicados", () => {
    const pack = structuredClone(validPack);
    pack.questions[1].id = pack.questions[0].id;
    const r = validateQuestionPackText("dup.json", JSON.stringify(pack));
    expect(r.ok).toBe(false);
    expect(r.errors.join(" ")).toContain("duplicado");
  });

  it("rejeita alternativas vazias ou duplicadas após normalização", () => {
    const pack = structuredClone(validPack);
    const mq = pack.questions.find((q: any) => q.type === "multiple_choice");
    mq.options[1].text = "   " + mq.options[0].text.toUpperCase() + "  ";
    const r = validateQuestionPackText("opt.json", JSON.stringify(pack));
    expect(r.ok).toBe(false);
    expect(r.errors.join(" ")).toMatch(/duplicadas|vazia/);
  });

  function cleanTypeFields(pack: any, idx: number) {
    const q = pack.questions[idx];
    if (q.type === "multiple_choice") { delete q.correctAnswer; }
    else { delete q.options; delete q.correctOptionId; }
    return pack;
  }

  it("rejeita URLs de exemplo evidentes", () => {
    const pack = cleanTypeFields(structuredClone(validPack), 0);
    pack.questions[0].sources[0].url = "https://example.com/fonte";
    const r = validateQuestionPackText("url.json", JSON.stringify(pack));
    expect(r.ok).toBe(false);
    expect(r.errors.join(" ")).toContain("URL de exemplo");
  });

  it("rejeita perguntas textualmente repetidas", () => {
    const pack = structuredClone(validPack);
    pack.questions[1].question = pack.questions[0].question;
    pack.questions[1].sources = pack.questions[0].sources.map((s: any) => ({ ...s }));
    const r = validateQuestionPackText("rep.json", JSON.stringify(pack));
    expect(r.ok).toBe(false);
    expect(r.errors.join(" ")).toContain("repetida");
  });

  it("rejeita número errado de alternativas (3 em vez de 4)", () => {
    const pack = structuredClone(validPack);
    const mq: any = pack.questions.find((q: any) => q.type === "multiple_choice");
    mq.options = mq.options.slice(0, 3);
    const r = validateQuestionPackText("three.json", JSON.stringify(pack));
    expect(r.ok).toBe(false);
  });

  it("detecta conflitos de packId entre arquivos", () => {
    const conflicts = detectPackConflicts([
      { file: "a.json", pack: { packId: "x.y", packVersion: 1 } },
      { file: "b.json", pack: { packId: "x.y", packVersion: 2 } }
    ]);
    expect(conflicts.length).toBe(1);
    expect(conflicts[0]).toContain("Conflito");
  });
});
