import type { App } from "../app.js";
import { el, toast } from "../components/ui.js";
import { pickDriveFolder } from "../services/google-picker.js";

/** Connect the shared group folder selected by the signed-in Google account. */
export async function driveSetupScreen(root: HTMLElement, app: App) {
  root.append(
    el("header", { class: "app-topbar" }, [
      el("div", { class: "brand-lockup" }, [
        el("span", { class: "brand-mark", "aria-hidden": "true" }, ["Q"]),
        el("span", { class: "brand-name" }, ["quiz club"])
      ]),
      el("span", { class: "connection-pill is-live" }, [
        el("span", { class: "connection-dot", "aria-hidden": "true" }),
        "Google ligado"
      ])
    ]),
    el("section", { class: "card drive-setup-card" }, [
      el("p", { class: "eyebrow" }, ["SÓ FALTA UMA COISA"]),
      el("h1", { class: "hero-title" }, ["Escolhe a pasta do teu grupo."]),
      el("p", { class: "hero-description" }, [
        "Cria ou escolhe uma pasta partilhada no Google Drive. O quiz guarda partidas e resultados lá."
      ]),
      el("ol", { class: "drive-setup-steps" }, [
        el("li", {}, ["No Google Drive, cria uma pasta chamada QUIZ e partilha-a com os jogadores."]),
        el("li", {}, ["Cada pessoa escolhe a mesma pasta uma vez para dar acesso ao quiz."])
      ]),
      el("button", {
        class: "play-button",
        onclick: async () => {
          const button = root.querySelector("button");
          if (button) button.disabled = true;
          try {
            if (!app.auth?.accessToken || !app.drivePickerConfig) {
              throw new Error("Faz login no Google e confirma as três configurações da API.");
            }
            const folder = await pickDriveFolder(
              app.auth.accessToken,
              app.drivePickerConfig.apiKey,
              app.drivePickerConfig.projectNumber
            );
            if (!folder) return;
            app.setDriveRootFolder(folder.id);
            app.sfx.correct();
            toast("Pasta " + folder.name + " ligada ao quiz.");
            const { homeScreen } = await import("./home.js");
            await app.navigate(homeScreen);
          } catch (error) {
            toast("Não foi possível ligar a pasta: " + (error as Error).message);
          } finally {
            if (button?.isConnected) button.disabled = false;
          }
        }
      }, ["Escolher pasta do Drive", el("span", { class: "button-arrow", "aria-hidden": "true" }, ["↗"])]),
      el("p", { class: "muted drive-setup-footnote" }, [
        "O quiz pede acesso limitado aos itens escolhidos ou criados por ele."
      ])
    ])
  );
}
