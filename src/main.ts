import "./styles/main.css";
import { createApp, persistSettings } from "./app.js";
import { homeScreen } from "./screens/home.js";
import { sfx } from "./audio/sfx.js";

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
    root.innerHTML = "";
    const screen = document.createElement("div");
    screen.className = "screen";
    const card = document.createElement("div");
    card.className = "card";
    card.innerHTML = `
      <h1 class="logo" style="font-size:2rem">QUIZ MULTIPLAYER</h1>
      <p class="subtitle">Entre com o Google para sincronizar com a pasta do grupo no Drive.</p>
      <div class="center mt"><button id="btn-login">Entrar com Google</button></div>
      <p class="muted center mt" id="login-status"></p>`;
    screen.append(card);
    root.append(screen);
    card.querySelector("#btn-login")!.addEventListener("click", async () => {
      const status = card.querySelector("#login-status")!;
      try {
        status.textContent = "Autenticando...";
        await app.auth!.signIn();
        status.textContent = "Conectado! Carregando...";
        await app.navigate(homeScreen);
      } catch (e) {
        status.textContent = `Erro: ${(e as Error).message}`;
      }
    });
    return;
  }

  await app.navigate(homeScreen);
}

bootstrap().catch((e) => {
  console.error(e);
  const root = document.getElementById("app");
  if (root) {
    root.innerHTML = `<div class="screen"><div class="card">
      <h2>Falha ao iniciar</h2><p class="error-text">${String(e)}</p>
      <p class="muted">Verifique o console e a configuração (VITE_GOOGLE_CLIENT_ID, VITE_DRIVE_ROOT_FOLDER_ID).</p>
    </div></div>`;
  }
});
