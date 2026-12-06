import type { App } from "../app.js";
import { el, toast } from "../components/ui.js";
import { pickDriveQuestionPack } from "../services/google-picker.js";

/**
 * Tela administrativa (seção 23 do plano / Fase 7): diagnóstico de pacotes
 * inválidos, conflitos, listagem/cancelamento de partidas e métricas.
 * Permissões reais dependem do modelo de autenticação e do Drive
 * (escopo drive.file enxerga apenas arquivos criados pela aplicação).
 */
export async function adminScreen(root: HTMLElement, app: App) {
  root.append(el("header", { class: "page-heading" }, [
    el("div", {}, [
      el("p", { class: "eyebrow" }, ["FERRAMENTAS DO GRUPO"]),
      el("h1", { class: "logo" }, ["Administração"])
    ]),
    el("button", { class: "text-button", onclick: () => void app.navigate(async (r, a) => {
      const { homeScreen } = await import("./home.js");
      await homeScreen(r, a);
    }) }, ["← Início"])
  ]));

  const catalog = await app.refreshCatalog();

  if (app.mode === "google-drive") {
    root.append(el("section", { class: "card drive-import-card" }, [
      el("h2", {}, ["Adicionar pacote de perguntas"]),
      el("p", { class: "muted" }, [
        "Escolhe um ficheiro JSON no Drive. O pacote é validado antes de entrar no catálogo partilhado."
      ]),
      el("button", {
        class: "secondary-button",
        onclick: async () => {
          try {
            if (!app.auth?.accessToken || !app.drivePickerConfig) {
              throw new Error("Faz login no Google antes de importar.");
            }
            const file = await pickDriveQuestionPack(
              app.auth.accessToken,
              app.drivePickerConfig.apiKey,
              app.drivePickerConfig.projectNumber
            );
            if (!file) return;
            await app.importDriveQuestionPack(file.id, file.name);
            toast("Pacote importado e validado.");
            await app.navigate(adminScreen);
          } catch (error) {
            toast("Não foi possível importar: " + (error as Error).message);
          }
        }
      }, ["Escolher pacote do Drive"])
    ]));
  }

  // ---- Diagnóstico de pacotes ----
  const validCard = el("div", { class: "card" }, [
    el("h2", {}, [`📦 Catálogo jogável (${catalog.valid.length} pacote(s))`]),
    ...catalog.valid.map((v) => el("div", { class: "list-item mt" }, [
      el("div", { class: "grow" }, [
        el("strong", {}, [v.pack.title]),
        el("div", { class: "muted" }, [
          `${v.pack.packId} v${v.pack.packVersion} · ${v.pack.category}/${v.pack.subcategory} · ${v.pack.questions.length} perguntas`
        ])
      ]),
      el("span", { class: "badge green" }, ["válido"])
    ]))
  ]);
  root.append(validCard);

  if (catalog.invalid.length > 0) {
    root.append(el("div", { class: "card" }, [
      el("h2", {}, [`🚫 Diagnóstico de pacotes inválidos (${catalog.invalid.length})`]),
      el("p", { class: "muted" }, ["Arquivos inválidos ficam fora do catálogo jogável e podem ser revalidados após correção externa."]),
      ...catalog.invalid.map((i) => el("div", { class: "card mt", style: "margin-top:10px;padding:12px" }, [
        el("strong", {}, [i.file]),
        ...i.errors.slice(0, 12).map((e) => el("p", { class: "error-text", style: "font-size:0.85rem" }, [e]))
      ]))
    ]));
  }

  if (catalog.conflicts.length > 0) {
    root.append(el("div", { class: "card" }, [
      el("h2", {}, ["⚠️ Conflitos de packId"]),
      ...catalog.conflicts.map((c) => el("p", { class: "error-text" }, [c]))
    ]));
  }

  // ---- Partidas ----
  const matchesCard = el("div", { class: "card" }, [el("h2", {}, ["Partidas"])]);
  root.append(matchesCard);

  async function refreshMatches() {
    const matches = await app.sync.listOpenMatches();
    const rows: HTMLElement[] = [];
    if (matches.length === 0) rows.push(el("p", { class: "muted" }, ["Nenhuma partida ativa."]));
    for (const m of matches) {
      rows.push(el("div", { class: "list-item mt" }, [
        el("div", { class: "grow" }, [
          el("strong", {}, [m.title]),
          el("div", { class: "muted" }, [
            `${m.matchId} · ${m.status} · ${m.roster.length} jogador(es) · ${m.rounds.length} rodada(s)`
          ])
        ]),
        el("button", {
          class: "danger",
          onclick: async () => {
            if (!confirm(`Cancelar "${m.title}"?`)) return;
            const loaded = await app.sync.loadMatch(m.matchId);
            if (loaded) {
              await app.driver.writeFile(
                `partidas/${m.matchId}/partida.json`,
                JSON.stringify({ ...loaded.manifest, status: "cancelled" }, null, 2)
              );
              toast("Partida cancelada.");
              await refreshMatches();
            }
          }
        }, ["Cancelar"])
      ]));
    }
    matchesCard.replaceChildren(el("h2", {}, ["Partidas"]), ...rows);
  }
  await refreshMatches();

  // ---- Métricas ----
  const packs = catalog.valid.map((v) => v.pack);
  const totalQuestions = packs.reduce((a, p) => a + p.questions.length, 0);
  root.append(el("div", { class: "card" }, [
    el("h2", {}, ["Métricas"]),
    el("p", { class: "muted" }, [
      `${packs.length} pacote(s) válido(s) · ${totalQuestions} perguntas · ` +
      `modo: ${app.mode} · armazenamento: ${app.driver.kind}`
    ])
  ]));
}
