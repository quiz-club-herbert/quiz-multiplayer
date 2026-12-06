/**
 * Smoke test E2E do build estático com Chromium headless (Playwright).
 * Fluxo: carrega app -> cria perfil -> abre partidas -> publica partida
 * -> entra na partida -> joga 1 questão -> vê resultados.
 * Uso: node scripts/smoke-ui.mjs  (precisa de dist/ construído)
 */
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { join, extname } from "node:path";
import { chromium } from "playwright";

const DIST = new URL("../dist/", import.meta.url).pathname.replace(/^\//, "");
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml" };

const server = createServer(async (req, res) => {
  try {
    let path = join(DIST, decodeURIComponent((req.url ?? "/").split("?")[0]));
    const st = await stat(path).catch(() => null);
    if (!st || st.isDirectory()) path = join(DIST, "index.html");
    const content = await readFile(path);
    res.writeHead(200, { "Content-Type": MIME[extname(path)] ?? "application/octet-stream" });
    res.end(content);
  } catch {
    res.writeHead(404); res.end("not found");
  }
});

await new Promise((r) => server.listen(4599, r));
console.log("servidor de teste em http://localhost:4599");

const browser = await chromium.launch();
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });

const step = async (name, fn) => {
  try { await fn(); console.log(`✅ ${name}`); }
  catch (e) { console.error(`❌ ${name}: ${e.message}`); process.exitCode = 1; }
};

await step("carregar página inicial", async () => {
  await page.goto("http://localhost:4599/");
  await page.waitForSelector("h1.logo", { timeout: 10000 });
});

await step("criar perfil", async () => {
  await page.fill('input[placeholder="Seu nome no jogo"]', "Jogador Teste");
  await page.click("text=Entrar no Quiz");
  await page.waitForSelector("text=Jogar / Partidas", { timeout: 5000 });
});

await step("abrir tela de partidas", async () => {
  await page.click("text=Jogar / Partidas");
  await page.waitForSelector("text=➕ Criar partida", { timeout: 5000 });
  await page.waitForSelector("text=Partidas abertas", { timeout: 5000 });
});

await step("publicar partida de teste", async () => {
  await page.click("text=Publicar partida");
  await page.waitForSelector("text=Partida publicada", { timeout: 8000 });
  await page.waitForSelector("text=Partida dos amigos", { timeout: 8000 });
});

await step("entrar na partida publicada", async () => {
  // o criador já está no roster, então o botão é "▶ Entrar"
  const btn = await page.$("text=▶ Entrar") ?? await page.$("text=Entrar na partida");
  if (!btn) throw new Error("botão de entrada não encontrado");
  await btn.click();
  await page.waitForSelector("text=Rodada 1", { timeout: 8000 });
});

await step("aguardar contagem regressiva e questão", async () => {
  await page.waitForSelector(".question-card", { timeout: 10000 });
  await page.waitForSelector(".option-btn", { timeout: 10000 });
});

await step("responder via teclado (1) e ver feedback", async () => {
  await page.keyboard.press("1");
  await page.waitForSelector(".feedback-banner", { timeout: 5000 });
  const txt = await page.textContent(".feedback-banner");
  if (!/acertou|incorreta/.test(txt ?? "")) throw new Error(`feedback inesperado: ${txt}`);
});

await step("avançar e concluir a rodada", async () => {
  for (let i = 0; i < 12; i++) {
    const next = await page.$("button:text-matches('Próxima|→')");
    if (next && await next.isVisible()) { await next.click(); await page.waitForTimeout(300); }
    const opt = await page.$(".option-btn:not([disabled])");
    if (opt) { await opt.click(); await page.waitForTimeout(300); }
    const done = await page.$("text=RESULTADOS");
    if (done) break;
    await page.waitForTimeout(400);
  }
  await page.waitForSelector("text=RESULTADOS", { timeout: 15000 });
});

await step("ranking exibido", async () => {
  await page.waitForSelector("text=Pontuação oficial", { timeout: 5000 });
});

const realErrors = errors.filter((e) => !/favicon|DevTools/i.test(e));
if (realErrors.length > 0) {
  console.error("❌ erros de console/página:", realErrors.slice(0, 5));
  process.exitCode = 1;
} else {
  console.log("✅ sem erros de console");
}

await browser.close();
server.close();
console.log(process.exitCode ? "SMOKE FALHOU" : "SMOKE OK");
