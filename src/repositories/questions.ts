import type { QuestionPack, ValidationResult } from "../types/index.js";
import type { StorageDriver } from "../services/storage-driver.js";
import { validateQuestionPackText, detectPackConflicts } from "../services/file-validator.js";

export interface CatalogEntry {
  pack: QuestionPack;
  sourceFile: string;
  validation: ValidationResult;
}

export interface Catalog {
  valid: CatalogEntry[];
  invalid: { file: string; errors: string[] }[];
  conflicts: string[];
}

/**
 * Descoberta automática de pacotes (seção 3.1): lê a pasta perguntas/,
 * valida cada arquivo com as MESMAS regras do CLI validate:questions,
 * isola inválidos em lista diagnóstica e sinaliza conflitos de packId.
 */
export async function buildCatalog(drive: StorageDriver): Promise<Catalog> {
  const catalog: Catalog = { valid: [], invalid: [], conflicts: [] };
  const files = drive.listDescendants
    ? await drive.listDescendants("perguntas")
    : await drive.list("perguntas");
  const parsed: { file: string; pack: QuestionPack }[] = [];

  for (const f of files) {
    if (!f.path.endsWith(".json")) continue;
    const validation = validateQuestionPackText(f.path, f.content);
    if (validation.ok && validation.packId) {
      try {
        const pack = JSON.parse(f.content) as QuestionPack;
        parsed.push({ file: f.path, pack });
        catalog.valid.push({ pack, sourceFile: f.path, validation });
      } catch {
        catalog.invalid.push({ file: f.path, errors: ["JSON ilegível"] });
      }
    } else {
      catalog.invalid.push({ file: f.path, errors: validation.errors });
    }
  }

  catalog.conflicts = detectPackConflicts(parsed);
  // Conflito de packId: NENHUM dos lados entra no catálogo jogável.
  const conflictedIds = new Set(
    catalog.conflicts.map((c) => c.match(/"([^"]+)"/)?.[1]).filter(Boolean)
  );
  if (conflictedIds.size > 0) {
    catalog.valid = catalog.valid.filter((e) => !conflictedIds.has(e.pack.packId));
  }
  return catalog;
}

export function packsToMap(entries: CatalogEntry[]): Map<string, QuestionPack> {
  return new Map(entries.map((e) => [e.pack.packId, e.pack]));
}
