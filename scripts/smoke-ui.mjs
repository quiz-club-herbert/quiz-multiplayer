/**
 * Smoke test E2E do build estático com Chromium headless (Playwright).
 * Fluxo: perfil -> lobby -> voto/chat/reação -> contagem sincronizada ->
 * placar/feedback -> partida completa -> resultados -> revanche.
 * Uso: node scripts/smoke-ui.mjs  (precisa de dist/ construído)
 */
import { createServer } from "node:http";
import { mkdir, readFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const DIST = fileURLToPath(new URL("../dist/", import.meta.url));
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".webp": "image/webp" };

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

const installedBrowser = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ??
  (process.platform === "win32"
    ? [
        "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
        "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
        "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
      ].find((candidate) => existsSync(candidate))
    : undefined);
const browser = await chromium.launch(installedBrowser ? { executablePath: installedBrowser } : {});
const page = await browser.newPage();
const reviewDir = process.env.QUIZ_REVIEW_CAPTURE_DIR ? resolve(process.env.QUIZ_REVIEW_CAPTURE_DIR) : null;
if (reviewDir) await mkdir(reviewDir, { recursive: true });
async function captureResponsive(name) {
  const viewport = page.viewportSize() ?? { width: 1280, height: 900 };
  if (reviewDir) {
    await page.waitForTimeout(650);
    await page.screenshot({ path: join(reviewDir, name + "-desktop.png"), fullPage: true });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  let responsiveLayoutProblem = await page.evaluate(() => {
    if (document.documentElement.scrollWidth > window.innerWidth) return "há conteúdo horizontal fora do ecrã móvel";
    const header = document.querySelector(".app-topbar");
    const brand = header?.querySelector(".brand-lockup");
    const tools = header?.querySelector(".topbar-tools");
    if (!brand || !tools) return null;
    const brandBox = brand.getBoundingClientRect();
    const toolsBox = tools.getBoundingClientRect();
    if (brandBox.right > toolsBox.left + 1) return "a marca sobrepõe os controlos do cabeçalho móvel";
    if (toolsBox.right > header.getBoundingClientRect().right - 1) return "os controlos do cabeçalho saem do cartão móvel";
    const brandName = brand.querySelector(".brand-name");
    if (brandName && brandName.scrollWidth > brandName.clientWidth + 1) return "o nome da marca está cortado no cabeçalho móvel";
    if (tools.scrollWidth > tools.clientWidth + 1) return "o texto dos controlos do cabeçalho está cortado no ecrã móvel";
    return null;
  });
  if (reviewDir) {
    await page.screenshot({ path: join(reviewDir, name + "-mobile.png"), fullPage: true });
  }
  await page.setViewportSize({ width: 320, height: 720 });
  const narrowLayoutProblem = await page.evaluate(() => {
    if (document.documentElement.scrollWidth > window.innerWidth) return "há conteúdo horizontal fora do ecrã estreito";
    const header = document.querySelector(".app-topbar");
    const brand = header?.querySelector(".brand-lockup");
    const tools = header?.querySelector(".topbar-tools");
    if (!brand || !tools) return null;
    const brandBox = brand.getBoundingClientRect();
    const toolsBox = tools.getBoundingClientRect();
    const brandName = brand.querySelector(".brand-name");
    if (brandBox.right > toolsBox.left + 1) return "a marca sobrepõe os controlos no ecrã estreito";
    if (toolsBox.right > header.getBoundingClientRect().right - 1) return "os controlos saem do cartão no ecrã estreito";
    if (brandName && brandName.scrollWidth > brandName.clientWidth + 1) return "o nome da marca está cortado no ecrã estreito";
    if (tools.scrollWidth > tools.clientWidth + 1) return "o texto dos controlos está cortado no ecrã estreito";
    return null;
  });
  responsiveLayoutProblem ??= narrowLayoutProblem;
  await page.setViewportSize(viewport);
  if (responsiveLayoutProblem) throw new Error(responsiveLayoutProblem);
}
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
let firebaseLoginMode = false;

const step = async (name, fn) => {
  try { await fn(); console.log(`✅ ${name}`); }
  catch (e) { console.error(`❌ ${name}: ${e.message}`); process.exitCode = 1; }
};

await step("carregar página inicial", async () => {
  await page.goto("http://localhost:4599/");
  await page.waitForFunction(() =>
    Boolean(document.querySelector(".welcome-hero .hero-title") || document.querySelector("#member-login")),
    null,
    { timeout: 10000 }
  );
  firebaseLoginMode = await page.locator("#member-login").count() > 0;
  if (firebaseLoginMode) return;

  const avatars = page.locator(".avatar-option-image");
  if (await avatars.count() !== 10) throw new Error("o elenco não mostra os dez avatares");
  await avatars.evaluateAll((images) => images.forEach((image) => { image.loading = "eager"; }));
  await page.waitForFunction(() => {
    const images = [...document.querySelectorAll(".avatar-option-image")];
    return images.length === 10 && images.every((image) => image.complete && image.naturalWidth > 0);
  }, null, { timeout: 10000 });
  await captureResponsive("profile");
});

if (firebaseLoginMode) {
  await step("renderizar login privado", async () => {
    if (!await page.locator("#account-name").isVisible()) throw new Error("campo de nome ausente");
    if (!await page.locator("#account-password").isVisible()) throw new Error("campo de senha ausente");
    if (!await page.locator("#btn-admin-login").isVisible()) throw new Error("botão do administrador ausente");
    if (/registar|criar conta/i.test(await page.locator("body").innerText())) {
      throw new Error("a tela não pode oferecer cadastro público");
    }
    await captureResponsive("firebase-login");
  });
} else {
await step("respeitar movimento reduzido", async () => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const duration = await page.locator(".hero-mascot").evaluate((image) =>
    getComputedStyle(image).animationDuration.split(",")[0].trim()
  );
  const durationMs = duration.endsWith("ms") ? parseFloat(duration) : parseFloat(duration) * 1000;
  if (durationMs > 0.1) throw new Error("a animação continua ativa com movimento reduzido");
  await page.emulateMedia({ reducedMotion: "no-preference" });
});

await step("criar perfil", async () => {
  await page.fill('input[aria-label="Nome do jogador"]', "Jogador Teste");
  await page.click("text=Entrar no Quiz");
  await page.waitForSelector("text=Jogar / Partidas", { timeout: 5000 });
  await captureResponsive("dashboard");
});

await step("abrir tela de partidas", async () => {
  await page.click("text=Jogar / Partidas");
  await page.waitForSelector(".match-form-card h2", { timeout: 5000 });
  await page.waitForSelector("text=Partidas abertas", { timeout: 5000 });
  await captureResponsive("matches");
});

await step("publicar partida de teste", async () => {
  const quantities = page.locator('.round-builder-card input[type="number"][max="200"]');
  if (await quantities.count() !== 2) throw new Error("a partida de teste deve ter duas rodadas normais");
  await quantities.evaluateAll((inputs) => inputs.forEach((input) => {
    input.value = "1";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }));
  if (!/Total: 2 rodada\(s\), 2 perguntas/.test(await page.locator(".match-form-card").innerText())) {
    throw new Error("a configuração reduzida para o teste não foi aplicada");
  }
  await page.click("text=Publicar partida");
  await page.waitForSelector("text=Votação da categoria", { timeout: 8000 });
  await page.waitForSelector("#start-match", { timeout: 8000 });
  await page.waitForSelector(".connection-status", { timeout: 8000 });
});

await step("votar e usar o chat da sala", async () => {
  const firstCategory = page.locator("button[data-category]").first();
  if (await firstCategory.count() === 0) throw new Error("nenhuma categoria elegível para votação");
  await firstCategory.click();
  if (await firstCategory.getAttribute("aria-pressed") !== "true") throw new Error("voto não ficou selecionado");
  await page.locator('[data-reaction="👏"]').click();
  await page.fill("#match-chat-input", "Vamos nessa!");
  await page.locator("#match-chat-form button[type=submit]").click();
  await page.waitForSelector(".chat-message:has-text('Vamos nessa!')", { timeout: 5000 });
  await captureResponsive("lobby");
});

await step("iniciar com contagem partilhada", async () => {
  await page.click("#start-match");
  await page.waitForSelector(".countdown .num", { timeout: 5000 });
  await page.waitForSelector(".countdown", { state: "detached", timeout: 8000 });
  await page.waitForSelector("text=Rodada 1", { timeout: 8000 });
});

await step("aguardar contagem regressiva e questão", async () => {
  await page.waitForSelector(".question-card", { timeout: 10000 });
  await page.waitForSelector(".option-btn", { timeout: 10000 });
  await page.waitForSelector(".live-scoreboard .live-ranking-row", { timeout: 5000 });
  await page.locator(".game-activity-card [data-reaction='🔥']").click();
  await page.locator("details.game-chat summary").click();
  await page.fill("#match-chat-input", "Boa sorte!");
  await page.locator("#match-chat-form button[type=submit]").click();
  await page.waitForSelector(".chat-message:has-text('Boa sorte!')", { timeout: 5000 });
});

await step("responder via teclado e ver feedback", async () => {
  await page.locator(".option-btn").first().click();
  await page.waitForSelector(".feedback-banner", { timeout: 5000 });
  const txt = await page.textContent(".feedback-banner");
  const state = await page.locator(".feedback-banner").evaluate((el) =>
    el.classList.contains("good") || el.classList.contains("bad")
  );
  if (!state || !/acertaste|quase|tempo esgotado/i.test(txt ?? "")) {
    throw new Error("feedback inesperado: " + txt);
  }
  await page.waitForFunction(() => {
    const self = document.querySelector('.live-ranking-row[data-player-id] .live-rank-points');
    return self && Number(self.textContent) >= 0;
  }, null, { timeout: 5000 });
  await captureResponsive("game-feedback");
});

await step("avançar até ao ranking final", async () => {
  for (let i = 0; i < 28; i++) {
    if (await page.getByText("Pontuação oficial").count()) break;
    const categoryChoices = page.locator(".round-vote-choice");
    if (await categoryChoices.count()) {
      if (await categoryChoices.count() !== 3) throw new Error("a votação deve oferecer três categorias");
      await captureResponsive("round-vote");
      await categoryChoices.first().click();
      await page.waitForSelector(".question-card", { timeout: 8000 });
      continue;
    }
    const next = page.locator(".next-question-button");
    if (await next.isVisible().catch(() => false)) {
      await next.click();
      await page.waitForTimeout(120);
      continue;
    }
    const option = page.locator(".option-btn:not([disabled])").first();
    if (await option.count()) {
      await option.click();
      await page.waitForTimeout(120);
      continue;
    }
    await page.waitForTimeout(200);
  }
  if (!(await page.getByText("Pontuação oficial").count())) {
    const state = await page.evaluate(() => ({
      heading: document.querySelector("main h1")?.textContent,
      body: document.querySelector("main")?.innerText.slice(0, 1800),
      question: document.querySelector(".question-card")?.textContent?.slice(0, 300),
      phase: document.querySelector("[data-phase]")?.getAttribute("data-phase"),
      activeRound: document.querySelector(".round-label")?.textContent
    }));
    throw new Error(`não chegou ao ranking; estado final: ${JSON.stringify(state)}`);
  }
  await page.waitForSelector("text=Pontuação oficial", { timeout: 15000 });
});

await step("ranking exibido", async () => {
  await page.waitForSelector("text=Pontuação oficial", { timeout: 5000 });
  await page.waitForFunction(() => {
    const button = document.querySelector("#rematch-button");
    return button && getComputedStyle(button).display !== "none";
  }, null, { timeout: 8000 });
  await captureResponsive("results");
});

await step("abrir uma revanche sem recriar a sala", async () => {
  await page.click("#rematch-button");
  await page.waitForSelector("text=Votação da categoria", { timeout: 8000 });
  await page.waitForSelector("text=Revanche — Partida dos amigos", { timeout: 8000 });
});
}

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
