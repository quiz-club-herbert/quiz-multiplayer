import { readdirSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";

function isQuestionPackFile(path: string): boolean {
  return extname(path).toLowerCase() === ".json" &&
    basename(path).toLowerCase() !== "manifest.json";
}

/** Find question packs recursively while excluding the catalogue manifest. */
export function collectQuestionPackFiles(target: string): string[] {
  const stat = statSync(target);
  if (stat.isFile()) return isQuestionPackFile(target) ? [target] : [];

  return readdirSync(target).flatMap((entry) => {
    const fullPath = join(target, entry);
    return statSync(fullPath).isDirectory()
      ? collectQuestionPackFiles(fullPath)
      : isQuestionPackFile(fullPath) ? [fullPath] : [];
  });
}
