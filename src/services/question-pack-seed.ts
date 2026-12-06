import type { StorageDriver } from "./storage-driver.js";

/** Adds packaged starter packs without replacing any file already in storage. */
export async function seedBundledQuestionPacks(
  driver: StorageDriver,
  packs: { path: string; content: string }[]
): Promise<string[]> {
  const seeded: string[] = [];
  for (const pack of packs) {
    if (await driver.readFile(pack.path) !== null) continue;
    await driver.writeFile(pack.path, pack.content);
    seeded.push(pack.path);
  }
  return seeded;
}
