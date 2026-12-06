import type { App } from "../app.js";
import { el, AVATARS, toast } from "../components/ui.js";
import { createPlayer } from "../repositories/players.js";
import { persistSettings } from "../app.js";
import { matchesScreen } from "./matches.js";
import { adminScreen } from "./admin.js";

/** Tela inicial: perfil do jogador + menu principal + configurações. */
export async function homeScreen(root: HTMLElement, app: App) {
  root.append(el("h1", { class: "logo" }, ["QUIZ MULTIPLAYER"]));
  root.append(el("p", { class: "subtitle" }, [
    app.mode === "google-drive"
      ? "Conectado ao Google Drive — compita com seu grupo de confiança."
      : "Modo simulação local (sem Google Drive) — configure VITE_GOOGLE_CLIENT_ID para usar o Drive real."
  ]));

  if (app.storageWarning) {
    root.append(el("div", { class: "card" }, [
      el("p", { class: "error-text" }, [app.storageWarning])
    ]));
  }

  if (!app.player) {
    // ---- Criação de perfil ----
    let selectedAvatar = AVATARS[0];
    const avatarGrid = el("div", { class: "avatar-grid" });
    const renderAvatars = () => {
      avatarGrid.replaceChildren(...AVATARS.map((a) =>
        el("div", {
          class: `avatar-option${a === selectedAvatar ? " selected" : ""}`,
          role: "button", tabindex: "0",
          onclick: () => { selectedAvatar = a; renderAvatars(); app.sfx.click(); },
        }, [a])
      ));
    };
    renderAvatars();

    const nameInput = el("input", {
      type: "text", maxlength: "40", placeholder: "Seu nome no jogo",
      "aria-label": "Nome do jogador"
    });
    const card = el("div", { class: "card" }, [
      el("h2", {}, ["Seu perfil"]),
      el("label", {}, ["Nome"]),
      nameInput,
      el("label", {}, ["Avatar"]),
      avatarGrid,
      el("div", { class: "mt" }, [
        el("button", {
          onclick: async () => {
            const name = nameInput.value.trim();
            if (!name) { toast("Digite um nome."); return; }
            const player = createPlayer(name, selectedAvatar);
            await app.setPlayer(player);
            app.sfx.correct();
            await app.navigate((r, a) => void homeScreen(r, a));
          }
        }, ["Entrar no Quiz"])
      ])
    ]);
    root.append(card);
  } else {
    // ---- Menu principal ----
    const p = app.player;
    const card = el("div", { class: "card" }, [
      el("div", { class: "row spread" }, [
        el("div", { class: "row" }, [
          el("span", { style: "font-size:2.2rem" }, [p.avatarId]),
          el("div", {}, [
            el("strong", {}, [p.displayName]),
            el("div", { class: "muted" }, [p.playerId])
          ])
        ])
      ]),
      el("div", { class: "row mt" }, [
        el("button", {
          class: "grow",
          onclick: () => { app.sfx.click(); void app.navigate(matchesScreen); }
        }, ["🎮 Jogar / Partidas"]),
        el("button", {
          class: "secondary",
          onclick: () => { app.sfx.click(); void app.navigate(adminScreen); }
        }, ["🛠️ Administração"])
      ])
    ]);
    root.append(card);

    // ---- Configurações ----
    const qualitySelect = el("select", {}, [
      ...(["ultra", "normal", "performance"] as const).map((q) =>
        el("option", { value: q, selected: app.settings.quality === q ? "" : null },
          [q === "ultra" ? "Ultra (efeitos completos)" : q === "normal" ? "Normal (partículas reduzidas)" : "Desempenho (efeitos leves)"])
      )
    ]);
    const motionToggle = el("input", { type: "checkbox" });
    motionToggle.checked = app.settings.reduceMotion;
    const muteToggle = el("input", { type: "checkbox" });
    muteToggle.checked = app.settings.muted;

    root.append(el("div", { class: "card" }, [
      el("h2", {}, ["Configurações"]),
      el("label", {}, ["Qualidade visual"]),
      qualitySelect,
      el("div", { class: "row mt" }, [
        el("label", { style: "margin:0" }, ["Movimento reduzido "]),
        motionToggle
      ]),
      el("div", { class: "row" }, [
        el("label", { style: "margin:0" }, ["Sem áudio "]),
        muteToggle
      ]),
      el("div", { class: "mt" }, [
        el("button", {
          class: "secondary",
          onclick: async () => {
            app.settings.quality = qualitySelect.value as any;
            app.settings.reduceMotion = motionToggle.checked;
            app.settings.muted = muteToggle.checked;
            await persistSettings(app);
            app.particles.quality = app.settings.quality;
            app.particles.enabled = !app.settings.reduceMotion;
            toast("Configurações salvas.");
          }
        }, ["Salvar configurações"])
      ])
    ]));

    if (app.auth?.isConfigured) {
      root.append(el("div", { class: "card" }, [
        el("button", {
          class: "danger",
          onclick: () => { app.auth!.signOut(); toast("Sessão encerrada. Recarregue para entrar novamente."); }
        }, ["Sair do Google"])
      ]));
    }
  }
}
