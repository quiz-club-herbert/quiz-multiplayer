import "./styles/main.css";
import { createApp, persistSettings, type App } from "./app.js";
import { sfx } from "./audio/sfx.js";

const renderHome = async (root: HTMLElement, app: App) => {
  const { homeScreen } = await import("./screens/home.js");
  await homeScreen(root, app);
};
const renderDriveSetup = async (root: HTMLElement, app: App) => {
  const { driveSetupScreen } = await import("./screens/drive-setup.js");
  await driveSetupScreen(root, app);
};

/** Bootstrap: canvas de partículas, app context e primeira tela. */
async function bootstrap() {
  const root = document.getElementById("app")!;
  root.replaceChildren();

  const canvas = document.createElement("canvas");
  canvas.id = "particles-canvas";
  document.body.prepend(canvas);

  // Expõe sfx para o overlay de contagem regressiva (components/ui.ts).
  (window as any).__sfx = sfx;

  const app = await createApp(canvas);
  await persistSettings(app);

  if (app.mode === "google-drive" && app.auth && !app.auth.accessToken) {
    // Tela de login Google antes de entrar.
    const screen = document.createElement("div");
    screen.className = "screen auth-screen";
    const header = document.createElement("header");
    header.className = "app-topbar";
    const brand = document.createElement("div");
    brand.className = "brand-lockup";
    brand.innerHTML = '<span class="brand-mark" aria-hidden="true">Q</span><span class="brand-name">quiz club</span>';
    header.append(brand);
    const card = document.createElement("div");
    card.className = "card auth-card";
    card.innerHTML = `
      <p class="eyebrow">A TUA PRÓXIMA RODADA COMEÇA AQUI</p>
      <h1 class="hero-title">Liga-te ao teu grupo.</h1>
      <p class="hero-description">Entra com o Google para encontrar partidas e sincronizar os resultados no Drive.</p>
      <div class="center mt"><button class="play-button" id="btn-login"><span>Entrar com Google</span><span class="button-arrow" aria-hidden="true">↗</span></button></div>
      <p class="muted center mt" id="login-status" role="status" aria-live="polite"></p>`;
    screen.append(header, card);
    root.replaceChildren(screen);
    root.append(screen);
    card.querySelector("#btn-login")!.addEventListener("click", async () => {
      const status = card.querySelector("#login-status")!;
      try {
        status.textContent = "Autenticando...";
        await app.auth!.signIn();
        status.textContent = "Conectado! Carregando...";
        await app.navigate(app.driveRootFolderId ? renderHome : renderDriveSetup);
      } catch (e) {
        status.textContent = `Erro: ${(e as Error).message}`;
      }
    });
    return;
  }

  await app.navigate(renderHome);
}

bootstrap().catch((e) => {
  console.error(e);
  const root = document.getElementById("app");
  if (root) {
    root.innerHTML = `<div class="screen"><div class="card">
      <h2>Falha ao iniciar</h2><p class="error-text">${String(e)}</p>
      <p class="muted">Verifique o console e as configurações VITE_GOOGLE_CLIENT_ID, VITE_GOOGLE_API_KEY e VITE_GOOGLE_PROJECT_NUMBER.</p>
    </div></div>`;
  }
});
