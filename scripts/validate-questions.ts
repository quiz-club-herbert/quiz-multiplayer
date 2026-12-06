/**
 * CLI: valida pacotes de perguntas contra o schema oficial e as regras da
 * seção 4 do plano. MESMAS regras aplicadas pela aplicação (file-validator).
 * Uso: npm run validate:questions -- caminho/arquivo.json [mais arquivos...]
 *      npm run validate:questions -- pasta/   (valida todos os *.json)
 */
import { readFileSync } from "node:fs";
import { validateQuestionPackText, detectPackConflicts } from "../src/services/file-validator.js";
import { collectQuestionPackFiles } from "./question-files.js";

const args = process.argv.slice(2);
if (args.length === 0) {
  console.error("Uso: npm run validate:questions -- <arquivo.json | pasta/> [...]" );
  process.exit(2);
}

const files = args.flatMap((a) => {
  try { return collectQuestionPackFiles(a); }
  catch { console.error(`Caminho não encontrado: ${a}`); return []; }
});

if (files.length === 0) { console.error("Nenhum pacote JSON encontrado."); process.exit(2); }

let failed = 0;
const parsed: { file: string; pack: { packId: string; packVersion: number } }[] = [];

for (const file of files) {
  const text = readFileSync(file, "utf-8");
  const result = validateQuestionPackText(file, text);
  if (result.ok) {
    console.log(`✅ ${file} — válido (${result.questionCount} perguntas)`);
    for (const w of result.warnings) if (!w.includes("stats:")) console.log(`   ⚠️  ${w}`);
    try {
      const pack = JSON.parse(text);
      parsed.push({ file, pack: { packId: pack.packId, packVersion: pack.packVersion } });
    } catch { /* já validado */ }
  } else {
    failed++;
    console.error(`❌ ${file}`);
    for (const e of result.errors) console.error(`   • ${e}`);
  }
}

if (parsed.length > 1) {
  const conflicts = detectPackConflicts(parsed);
  for (const c of conflicts) { console.error(`🚨 ${c}`); failed++; }
}

console.log(`\nResumo: ${files.length - failed}/${files.length} arquivo(s) válido(s).`);
process.exit(failed > 0 ? 1 : 0);
