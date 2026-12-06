import type { App } from "../app.js";
import { avatarImage, AVATARS, el, toast } from "../components/ui.js";
import { createPlayer } from "../repositories/players.js";
import { persistSettings } from "../app.js";

/** Inicio, perfil e ajustes rapidos. */
export async function homeScreen(root: HTMLElement, app: App) {
  root.append(appHeader(app));

  if (app.storageWarning) {
    root.append(el("div", { class: "storage-notice", role: "status" }, [app.storageWarning]));
  }

  if (!app.player) {
    renderProfileSetup(root, app);
    return;
  }

  renderDashboard(root, app);
}

function appHeader(app: App): HTMLElement {
  const player = app.player;
  return el("header", { class: "app-topbar" }, [
    el("div", { class: "brand-lockup" }, [
      el("span", { class: "brand-mark", "aria-hidden": "true" }, ["Q"]),
      el("span", { class: "brand-name" }, ["quiz club"])
    ]),
    el("div", { class: "topbar-tools" }, [
      el("span", { class: `connection-pill${app.mode === "google-drive" ? " is-live" : " is-demo"}` }, [
        el("span", { class: "connection-dot", "aria-hidden": "true" }),
        app.mode === "google-drive" ? "Drive conectado" : "Modo demonstração"
      ]),
      player ? el("div", { class: "profile-chip" }, [
        avatarImage(player.avatarId, "profile-chip-avatar"),
        el("span", {}, [player.displayName])
      ]) : null
    ])
  ]);
}

function renderProfileSetup(root: HTMLElement, app: App) {
  let selectedAvatar: string = AVATARS[0].id;
  const nameInput = el("input", {
    type: "text", maxlength: "40", placeholder: "Como te chamam?",
    "aria-label": "Nome do jogador", autocomplete: "nickname"
  });
  const avatarGrid = el("div", { class: "avatar-grid", role: "group", "aria-label": "Escolha um avatar" });
  const heroPortrait = avatarImage(selectedAvatar, "hero-mascot");

  function renderAvatars() {
    avatarGrid.replaceChildren(...AVATARS.map((avatar) =>
      el("button", {
        type: "button",
        class: `avatar-option${avatar.id === selectedAvatar ? " selected" : ""}`,
        "aria-label": `Escolher avatar ${avatar.name}`,
        "aria-pressed": String(avatar.id === selectedAvatar),
        onclick: () => {
          selectedAvatar = avatar.id;
          heroPortrait.src = `./avatars/${avatar.id}.webp`;
          heroPortrait.alt = `Avatar ${avatar.name}`;
          renderAvatars();
          app.sfx.click();
        }
      }, [
        avatarImage(avatar.id, "avatar-option-image"),
        el("span", { class: "avatar-option-name" }, [avatar.name])
      ])
    ));
  }
  renderAvatars();

  const hero = el("section", { class: "welcome-hero onboarding-hero" }, [
    el("div", { class: "welcome-copy" }, [
      el("p", { class: "eyebrow" }, ["QUIZ MULTIPLAYER 2.0"]),
      el("h1", { class: "hero-title" }, ["Pensa rápido. Vence bonito."]),
      el("p", { class: "hero-description" }, [
        "Um quiz de velocidade para jogar com a tua gente. Escolhe um nome, monta o teu avatar e entra."
      ]),
      el("div", { class: "hero-footnote" }, [
        el("span", { class: "hero-footnote-dot", "aria-hidden": "true" }),
        "Sem instalação. Abre e joga."
      ])
    ]),
    el("div", { class: "hero-art", "aria-hidden": "true" }, [
      el("span", { class: "orbit orbit-one" }),
      el("span", { class: "orbit orbit-two" }),
      el("span", { class: "orbit-star star-one" }, ["✦"]),
      el("span", { class: "orbit-star star-two" }, ["✧"]),
      heroPortrait,
      el("span", { class: "hero-sticker" }, ["escolhe a tua equipa"])
    ])
  ]);

  const profileCard = el("section", { class: "card profile-setup-card" }, [
    el("div", { class: "section-heading" }, [
      el("div", {}, [
        el("p", { class: "eyebrow" }, ["PRIMEIRO PASSO"]),
        el("h2", {}, ["Quem vai jogar?"])
      ]),
      el("span", { class: "step-mark" }, ["01 / 01"])
    ]),
    el("label", { class: "field-label", for: "player-name" }, ["O teu nome"]),
    Object.assign(nameInput, { id: "player-name" }),
    el("div", { class: "avatar-heading" }, [
      el("span", { class: "field-label" }, ["Escolhe o teu avatar"]),
      el("span", { class: "muted" }, [`${AVATARS.length} personagens`])
    ]),
    avatarGrid,
    el("div", { class: "profile-submit-row" }, [
      el("p", { class: "muted" }, ["Podes mudar de personagem a qualquer momento."]),
      el("button", {
        class: "play-button",
        onclick: async () => {
          const name = nameInput.value.trim();
          if (!name) {
            nameInput.focus();
            toast("Escreve o teu nome para começar.");
            return;
          }
          const player = createPlayer(name, selectedAvatar);
          await app.setPlayer(player);
          app.sfx.correct();
          await app.navigate((r, a) => homeScreen(r, a));
        }
      }, [el("span", {}, ["Entrar no Quiz"]), el("span", { class: "button-arrow", "aria-hidden": "true" }, ["↗"])])
    ])
  ]);

  root.append(hero, profileCard);
}

function renderDashboard(root: HTMLElement, app: App) {
  const player = app.player!;
  const heroPortrait = avatarImage(player.avatarId, "hero-mascot");

  const hero = el("section", { class: "welcome-hero dashboard-hero" }, [
    el("div", { class: "welcome-copy" }, [
      el("p", { class: "eyebrow" }, ["A SALA É TUA"]),
      el("h1", { class: "hero-title" }, [`Olá, ${player.displayName}.`]),
      el("p", { class: "hero-description" }, [
        app.mode === "google-drive"
          ? "Reúne os teus amigos, escolhe um tema e vê quem responde primeiro."
          : "Cria uma partida de demonstração e experimenta o ritmo do jogo."
      ]),
      el("button", {
        class: "play-button hero-play-button",
        onclick: async () => {
          app.sfx.click();
          const { matchesScreen } = await import("./matches.js");
          await app.navigate(matchesScreen);
        }
      }, [el("span", {}, ["Jogar / Partidas"]), el("span", { class: "button-arrow", "aria-hidden": "true" }, ["↗"])])
    ]),
    el("div", { class: "hero-art", "aria-hidden": "true" }, [
      el("span", { class: "orbit orbit-one" }),
      el("span", { class: "orbit orbit-two" }),
      el("span", { class: "orbit-star star-one" }, ["✦"]),
      el("span", { class: "orbit-star star-two" }, ["✧"]),
      heroPortrait,
      el("span", { class: "hero-sticker" }, ["bora jogar?"])
    ])
  ]);

  const adminCard = el("section", { class: "card dashboard-card dashboard-admin-card" }, [
    el("span", { class: "mini-icon admin-icon", "aria-hidden": "true" }, ["⌘"]),
    el("div", { class: "dashboard-card-copy" }, [
      el("h2", {}, ["Painel do jogo"]),
      el("p", { class: "muted" }, ["Pacotes, partidas e estado do catálogo."])
    ]),
    el("button", {
      class: "secondary-button",
      onclick: async () => {
        app.sfx.click();
        const { adminScreen } = await import("./admin.js");
        await app.navigate(adminScreen);
      }
    }, ["Administração"])
  ]);

  const qualitySelect = el("select", { "aria-label": "Qualidade visual" }, [
    ...(["ultra", "normal", "performance"] as const).map((quality) =>
      el("option", {
        value: quality,
        selected: app.settings.quality === quality ? "" : null
      }, [quality === "ultra" ? "Completa" : quality === "normal" ? "Equilibrada" : "Leve"])
    )
  ]);
  const motionToggle = el("input", { type: "checkbox", "aria-label": "Reduzir movimento" });
  motionToggle.checked = app.settings.reduceMotion;
  const muteToggle = el("input", { type: "checkbox", "aria-label": "Silenciar sons" });
  muteToggle.checked = app.settings.muted;

  const settings = el("details", { class: "card settings-panel" }, [
    el("summary", { class: "settings-summary" }, [
      el("span", { class: "mini-icon settings-icon", "aria-hidden": "true" }, ["⚙"]),
      el("span", { class: "dashboard-card-copy" }, [
        el("strong", {}, ["Ajustes rápidos"]),
        el("span", { class: "muted" }, ["Movimento, som e fluidez"])
      ]),
      el("span", { class: "settings-chevron", "aria-hidden": "true" }, ["⌄"])
    ]),
    el("div", { class: "settings-content" }, [
      el("label", { class: "field-label", for: "visual-quality" }, ["Qualidade visual"]),
      Object.assign(qualitySelect, { id: "visual-quality" }),
      el("label", { class: "switch-row" }, [
        el("span", {}, ["Reduzir movimento"]), motionToggle
      ]),
      el("label", { class: "switch-row" }, [
        el("span", {}, ["Silenciar sons"]), muteToggle
      ]),
      el("button", {
        class: "secondary-button settings-save-button",
        onclick: async () => {
          app.settings.quality = qualitySelect.value as "ultra" | "normal" | "performance";
          app.settings.reduceMotion = motionToggle.checked;
          app.settings.muted = muteToggle.checked;
          await persistSettings(app);
          app.particles.quality = app.settings.quality;
          app.particles.enabled = !app.settings.reduceMotion;
          if (app.particles.enabled) app.particles.startAmbient();
          toast("Ajustes guardados.");
        }
      }, ["Guardar ajustes"])
    ])
  ]);

  root.append(hero, el("section", { class: "dashboard-tools" }, [adminCard, settings]));

  if (app.auth?.isConfigured) {
    root.append(el("div", { class: "account-actions" }, [
      el("button", {
        class: "text-button",
        onclick: async () => {
          const { driveSetupScreen } = await import("./drive-setup.js");
          await app.navigate(driveSetupScreen);
        }
      }, ["Mudar pasta Drive"]),
      el("button", {
        class: "text-button",
        onclick: () => { app.auth!.signOut(); toast("Sessão encerrada. Recarrega para entrar novamente."); }
      }, ["Sair do Google"])
    ]));
  }
}
