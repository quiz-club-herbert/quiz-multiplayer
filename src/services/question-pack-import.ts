import type { StorageDriver } from "./storage-driver.js";
import { validateQuestionPackText } from "./file-validator.js";

/** Validates a browser-selected JSON pack and stores it under perguntas/. */
export async function importQuestionPack(
  driver: StorageDriver,
  fileName: string,
  content: string
): Promise<{ path: string; packId: string }> {
  const name = fileName.split(/[\\/]/).pop()?.trim() ?? "";
  if (!name.toLowerCase().endsWith(".json") || name.length <= ".json".length) {
    throw new Error("O ficheiro selecionado precisa terminar em .json e ter um nome válido.");
  }
  if (name.toLowerCase() === "manifest.json") {
    throw new Error("Esse nome está reservado para o manifesto do catálogo.");
  }

  const validation = validateQuestionPackText(name, content);
  if (!validation.ok || !validation.packId) {
    throw new Error(validation.errors.slice(0, 3).join(" · ") || "Pacote de perguntas inválido.");
  }

  const path = `perguntas/${name}`;
  if ((await driver.readFile(path)) !== null) {
    throw new Error("Já existe um ficheiro com esse nome no catálogo.");
  }

  const files = driver.listDescendants
    ? await driver.listDescendants("perguntas")
    : await driver.list("perguntas");
  if (files.some((file) => file.name.toLowerCase() === name.toLowerCase())) {
    throw new Error("Já existe um ficheiro com esse nome no catálogo.");
  }

  const hasDuplicatePackId = files.some((file) => {
    if (!file.path.toLowerCase().endsWith(".json")) return false;
    try {
      const existing = JSON.parse(file.content) as { packId?: unknown };
      return existing?.packId === validation.packId;
    } catch { return false; }
  });
  if (hasDuplicatePackId) {
    throw new Error("Já existe um pacote com este packId no catálogo.");
  }

  await driver.writeFile(path, content);
  return { path, packId: validation.packId };
}
