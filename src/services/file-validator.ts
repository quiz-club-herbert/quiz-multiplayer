import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import type { Question, QuestionPack, ValidationResult } from "../types/index.js";
// eslint-disable-next-line import/no-unresolved
import questionPackSchema from "../../public/schemas/question-pack.schema.json";

export const SUPPORTED_SCHEMA_VERSIONS = ["1.0.0"];

const EXAMPLE_URL_HOSTS = ["example.com", "example.org", "example.net", "placeholder", "exemplo.com"];

let ajv: Ajv2020 | null = null;
function getValidator() {
  if (!ajv) {
    ajv = new Ajv2020({ allErrors: true, strict: false });
    addFormats(ajv);
    ajv.addSchema(questionPackSchema as object, "question-pack-v1");
  }
  return ajv.getSchema("question-pack-v1")!;
}

function normalizeText(s: string): string {
  return s.trim().replace(/\s+/g, " ").toLowerCase();
}

const LONG_TEXT_LIMITS_LIGHTNING = { question: 220, option: 80 };

/**
 * Valida um pacote de perguntas: schema oficial (Ajv 2020-12) + regras
 * semânticas da seção 4 (IDs únicos, alternativas a–d exatamente uma vez,
 * vazias/duplicadas após normalização, perguntas repetidas, URLs de exemplo,
 * limites de leitura do modo relâmpago, contagem por tipo/nível).
 * Nunca executa código do arquivo; nunca faz chamadas de rede por fonte.
 */
export function validateQuestionPackText(fileName: string, text: string): ValidationResult {
  const result: ValidationResult = { ok: false, file: fileName, errors: [], warnings: [] };

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    result.errors.push(`[${fileName}] JSON malformado: ${(e as Error).message}`);
    return result;
  }

  const pack = raw as Partial<QuestionPack>;
  if (!pack || typeof pack !== "object" || Array.isArray(pack)) {
    result.errors.push(`[${fileName}] raiz do arquivo não é um objeto JSON`);
    return result;
  }
  result.packId = pack.packId;

  if (typeof pack.schemaVersion !== "string" ||
      !SUPPORTED_SCHEMA_VERSIONS.includes(pack.schemaVersion)) {
    result.errors.push(
      `[${fileName}] schemaVersion "${pack.schemaVersion}" incompatível; suportadas: ${SUPPORTED_SCHEMA_VERSIONS.join(", ")}`
    );
    return result;
  }

  const validate = getValidator();
  const schemaOk = validate(raw);
  if (!schemaOk) {
    for (const err of validate.errors ?? []) {
      const path = err.instancePath || "/";
      result.errors.push(`[${fileName}]${path} ${err.message ?? "erro de schema"}`);
    }
    return result;
  }

  const ids = new Set<string>();
  const normalizedQuestions = new Map<string, Question>();

  for (let i = 0; i < pack.questions!.length; i++) {
    const q = pack.questions![i];
    const where = `[${fileName}] perguntas[${i}] (${q.id})`;

    if (ids.has(q.id)) { result.errors.push(`${where}: id duplicado no pacote`); continue; }
    ids.add(q.id);

    // Texto da pergunta vazio após normalização
    if (normalizeText(q.question).length === 0) result.errors.push(`${where}: enunciado vazio`);

    // Alternativas (múltipla escolha)
    if (q.type === "multiple_choice") {
      const optIds = (q.options ?? []).map((o) => o.id);
      const expected = ["a", "b", "c", "d"];
      if (optIds.length !== 4 || expected.some((e) => !optIds.includes(e as any)) ||
          new Set(optIds).size !== 4) {
        result.errors.push(`${where}: exige exatamente os ids de opção a, b, c, d uma vez cada`);
      }
      const seenTexts = new Map<string, string>();
      for (const o of q.options ?? []) {
        if (normalizeText(o.text).length === 0) {
          result.errors.push(`${where}: alternativa "${o.id}" vazia após trim`);
        }
        const key = normalizeText(o.text);
        if (seenTexts.has(key)) {
          result.errors.push(`${where}: alternativas duplicadas após normalização ("${o.id}" x "${seenTexts.get(key)}")`);
        } else seenTexts.set(key, o.id);
      }
      if (q.correctOptionId && !(q.options ?? []).some((o) => o.id === q.correctOptionId)) {
        result.errors.push(`${where}: correctOptionId "${q.correctOptionId}" não existe nas alternativas`);
      }
      // Limites de leitura do modo relâmpago
      if (q.lightningEligible) {
        if (q.question.length > LONG_TEXT_LIMITS_LIGHTNING.question) {
          result.warnings.push(`${where}: enunciado longo para relâmpago (${q.question.length} chars)`);
        }
        for (const o of q.options ?? []) {
          if (o.text.length > LONG_TEXT_LIMITS_LIGHTNING.option) {
            result.warnings.push(`${where}: alternativa ${o.id} longa para relâmpago (${o.text.length} chars)`);
          }
        }
      }
    }

    // Fontes
    if (!q.sources || q.sources.length === 0) {
      result.errors.push(`${where}: sem fontes`);
    } else {
      for (const s of q.sources) {
        if (!s.title?.trim() || !s.url?.trim()) result.errors.push(`${where}: fonte com título/url vazios`);
        if (EXAMPLE_URL_HOSTS.some((h) => s.url.includes(h))) {
          result.errors.push(`${where}: URL de exemplo evidenciado (${s.url}) — substituir por fonte real`);
        }
      }
    }

    // Duplicidade textual
    const qKey = normalizeText(q.question);
    if (normalizedQuestions.has(qKey)) {
      result.errors.push(`${where}: pergunta textualmente repetida de (${normalizedQuestions.get(qKey)!.id})`);
    } else normalizedQuestions.set(qKey, q);
  }

  // Estatísticas por tipo/nível/elegibilidade (auditoria)
  const stats = { multiple_choice: 0, true_false: 0, byDifficulty: {} as Record<number, number>, lightning: 0 };
  for (const q of pack.questions!) {
    stats[q.type]++;
    stats.byDifficulty[q.difficulty] = (stats.byDifficulty[q.difficulty] ?? 0) + 1;
    if (q.lightningEligible) stats.lightning++;
  }
  result.warnings.push(
    `[${fileName}] stats: MC=${stats.multiple_choice} VF=${stats.true_false} ` +
    `relâmpago=${stats.lightning} níveis=${JSON.stringify(stats.byDifficulty)}`
  );

  result.questionCount = pack.questions!.length;
  result.ok = result.errors.length === 0;
  return result;
}

/** Detecta conflito de packId entre arquivos distintos (regra da seção 3.1/4). */
export function detectPackConflicts(
  packs: { file: string; pack: { packId: string; packVersion: number } }[]
): string[] {
  const byId = new Map<string, typeof packs>();
  for (const p of packs) {
    const list = byId.get(p.pack.packId) ?? [];
    list.push(p);
    byId.set(p.pack.packId, list);
  }
  const conflicts: string[] = [];
  for (const [id, list] of byId) {
    if (list.length > 1) {
      conflicts.push(`Conflito de packId "${id}" em: ${list.map((l) => l.file).join(", ")} — resolver antes de publicar`);
    }
  }
  return conflicts;
}
