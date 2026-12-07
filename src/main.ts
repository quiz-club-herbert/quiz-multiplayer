import "./styles/main.css";
import { createApp, persistSettings, type App } from "./app.js";
import { sfx } from "./audio/sfx.js";

const renderHome = async (root: HTMLElement, app: App) => {
  const { homeScreen } = await import("./screens/home.js");
  await homeScreen(root, app);
};

function renderFirebaseLogin(root: HTMLElement, app: App, initialStatus = "") {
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
    <h1 class="hero-title">Entra no teu grupo.</h1>
    <p class="hero-description">Usa o nome e a senha que o administrador criou para ti.</p>
    <form id="member-login" class="auth-form">
      <label class="field-label" for="account-name">Nome de acesso</label>
      <input id="account-name" name="username" type="text" minlength="3" maxlength="20" autocomplete="username" required>
      <label class="field-label" for="account-password">Senha</label>
      <input id="account-password" name="password" type="password" autocomplete="current-password" required>
      <button class="play-button mt" id="btn-login" type="submit"><span>Entrar no Quiz</span><span class="button-arrow" aria-hidden="true">↗</span></button>
    </form>
    <p class="muted center mt">Só o administrador cria contas. Se esqueceres a senha, pede para redefini-la.</p>
    <div class="auth-admin-divider"><span>Administrador</span></div>
    <div class="center"><button class="secondary-button" id="btn-admin-login" type="button">Entrar com a conta Google admin</button></div>
    <p class="muted center mt" id="login-status" role="status" aria-live="polite"></p>`;
  screen.append(header, card);
  root.replaceChildren(screen);

  const status = card.querySelector<HTMLElement>("#login-status")!;
  status.textContent = initialStatus;

  async function completeSignIn(button: HTMLButtonElement) {
    button.disabled = true;
    try {
      status.textContent = "A autenticar...";
      await app.auth!.waitForUser();
      if (!await app.auth!.isCurrentUserAllowed()) {
        await app.auth!.signOut();
        throw new Error("Esta conta ainda não foi convidada. Pede ao administrador para criar o teu acesso.");
      }
      await app.bindPlayerToAuthenticatedUser();
      status.textContent = "A preparar a sala...";
      try { await app.ensureBundledQuestionPacks(); }
      catch (error) {
        app.storageWarning = `Firebase ligado, mas não foi possível preparar os pacotes de exemplo: ${(error as Error).message}`;
      }
      await app.navigate(renderHome);
    } catch (error) {
      const code = (error as { code?: string }).code ?? "";
      const message = ["auth/invalid-credential", "auth/user-not-found", "auth/wrong-password"]
        .includes(code)
        ? "Nome ou senha incorretos."
        : (error as Error).message;
      status.textContent = message;
      button.disabled = false;
    }
  }

  const memberForm = card.querySelector<HTMLFormElement>("#member-login")!;
  memberForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const username = card.querySelector<HTMLInputElement>("#account-name")!.value;
    const password = card.querySelector<HTMLInputElement>("#account-password")!.value;
    const button = card.querySelector<HTMLButtonElement>("#btn-login")!;
    button.disabled = true;
    try {
      await app.auth!.signInWithUsername(username, password);
      await completeSignIn(button);
    } catch (error) {
      const code = (error as { code?: string }).code ?? "";
      status.textContent = ["auth/invalid-credential", "auth/user-not-found", "auth/wrong-password"]
        .includes(code)
        ? "Nome ou senha incorretos."
        : (error as Error).message;
      button.disabled = false;
    }
  });

  const adminButton = card.querySelector<HTMLButtonElement>("#btn-admin-login")!;
  adminButton.addEventListener("click", async () => {
    adminButton.disabled = true;
    try {
      await app.auth!.signIn();
      await completeSignIn(adminButton);
    } catch (error) {
      status.textContent = (error as Error).message;
      adminButton.disabled = false;
    }
  });
}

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

  if (app.mode === "firebase" && app.auth) {
    if (app.auth.currentUser) {
      if (await app.auth.isCurrentUserAllowed()) {
        await app.bindPlayerToAuthenticatedUser();
        try { await app.ensureBundledQuestionPacks(); }
        catch (error) {
          app.storageWarning = `Firebase ligado, mas não foi possível preparar os pacotes de exemplo: ${(error as Error).message}`;
        }
        await app.navigate(renderHome);
      } else {
        await app.auth.signOut();
        renderFirebaseLogin(root, app, "Esta conta ainda não foi convidada. Pede ao administrador para criar o teu acesso.");
      }
    } else {
      renderFirebaseLogin(root, app);
    }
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
      <p class="muted">Verifique o console e as configurações VITE_FIREBASE_API_KEY, VITE_FIREBASE_AUTH_DOMAIN, VITE_FIREBASE_PROJECT_ID e VITE_FIREBASE_APP_ID.</p>
    </div></div>`;
  }
});
