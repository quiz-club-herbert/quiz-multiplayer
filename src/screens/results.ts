import type { App } from "../app.js";
import { avatarImage, el } from "../components/ui.js";
import type { RankedEntry } from "../types/index.js";

/**
 * Tela de resultados: ranking provisório enquanto houver jogadores pendentes,
 * atualização automática limitada pela janela de sincronização, pódio com
 * confetes, classificação por equipes e estatísticas separadas.
 */
export async function resultsScreen(root: HTMLElement, app: App, matchId: string) {
  root.append(el("header", { class: "page-heading results-heading" }, [
    el("div", {}, [
      el("p", { class: "eyebrow" }, ["FIM DE JOGO"]),
      el("h1", { class: "logo" }, ["Resultados"])
    ])
  ]));

  const loaded = await app.sync.loadMatch(matchId);
  if (!loaded) {
    root.append(el("div", { class: "card" }, [el("p", { class: "error-text" }, ["Partida não encontrada."])]));
    return;
  }
  const { manifest, snapshot } = loaded;

  const statusCard = el("div", { class: "card" }, ["Carregando ranking..."]);
  const rankingCard = el("div", { class: "card", style: "display:none" });
  const teamsCard = el("div", { class: "card", style: "display:none" });
  root.append(statusCard, rankingCard, teamsCard,
    el("div", { class: "row mt" }, [
      el("button", { class: "secondary-button", onclick: () => void app.navigate(async (r, a) => {
        const { matchesScreen } = await import("./matches.js");
        await matchesScreen(r, a);
      }) }, ["← Partidas"]),
      el("button", { class: "secondary-button", onclick: () => { void manuallyRefresh(); } }, ["↻ Atualizar"])
    ]));

  let active = true;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  const stopPolling = () => {
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };
  app.registerScreenCleanup(() => {
    active = false;
    stopPolling();
  });

  let lastPositions = new Map<string, number>();

  async function refresh() {
    const consolidated = await app.sync.consolidate(manifest, snapshot);
    const { ranking, teams, provisional, pendingPlayers } = consolidated;
    if (!active) return provisional;

    statusCard.replaceChildren(
      el("h2", {}, [provisional ? "Ranking provisório" : "Ranking definitivo"]),
      el("p", { class: "muted" }, [
        provisional
          ? `Aguardando: ${pendingPlayers.join(", ") || "—"}. A atualização automática ficará ativa por até ${Math.round(manifest.syncWindowMs / 1000)} s nesta tela.`
          : "Todos os participantes concluíram. Consolidação executada por algoritmo determinístico idêntico em todos os clientes."
      ])
    );

    // ---- Pódio ----
    const top3 = ranking.slice(0, 3);
    const podium = el("div", { class: "podium" });
    const order = [1, 0, 2]; // 2º, 1º, 3º visualmente
    const classes = ["p2", "p1", "p3"];
    order.forEach((idx, pos) => {
      const entry = top3[idx];
      if (!entry) return;
      const rosterEntry = manifest.roster.find((r) => r.playerId === entry.playerId);
      podium.append(el("div", { class: `step ${classes[pos]}` }, [
        avatarImage(rosterEntry?.avatarId, "podium-avatar"),
        rosterEntry?.displayName ?? entry.playerId,
        el("div", { class: "podium-points" }, [`${entry.points} pts`])
      ]));
    });

    // ---- Lista com animação FLIP ----
    const list = el("div", { class: "ranking-list mt" });
    const rows = ranking.map((e) => rankingRow(app, manifest, e));
    list.replaceChildren(...rows);
    rankingCard.replaceChildren(
      el("h2", {}, [`Pontuação oficial — ${manifest.title}`]),
      podium, list,
      el("p", { class: "muted mt" }, [
        "Regra: +1 para a resposta correta mais rápida (medida no dispositivo de cada jogador); empates exatos em ms recebem +1 cada. Acertos totais são estatística separada."
      ])
    );
    rankingCard.style.display = "";

    // FLIP: anima deslizamento entre posições
    const newPositions = new Map(ranking.map((e) => [e.playerId, e.position]));
    for (const [pid, pos] of newPositions) {
      const prev = lastPositions.get(pid);
      if (prev != null && prev !== pos) {
        const row = list.children[ranking.findIndex((e) => e.playerId === pid)] as HTMLElement;
        row.style.transform = `translateY(${(prev - pos) * 8}px)`;
        row.style.transition = "none";
        requestAnimationFrame(() => {
          row.style.transition = "transform 0.5s cubic-bezier(0.22,1,0.36,1)";
          row.style.transform = "";
        });
      }
    }
    lastPositions = newPositions;

    // ---- Equipes ----
    if (teams.length > 0) {
      teamsCard.replaceChildren(
        el("h2", {}, ["Classificação por equipes"]),
        el("p", { class: "muted" }, ["pontuação = soma dos pontos individuais ÷ inscritos no início (denominador congelado)."]),
        ...teams.map((t) => el("div", { class: "list-item mt" }, [
          el("strong", { class: "grow" }, [t.team]),
          el("span", { class: "team-score" }, [t.score.toFixed(2)])
        ]))
      );
      teamsCard.style.display = "";
    }

    // Vitória final
    const winner = ranking[0];
    if (winner && !provisional) {
      app.sfx.victory();
      app.particles.confetti();
    }
    return provisional;
  }

  async function manuallyRefresh() {
    try {
      if (!await refresh()) stopPolling();
    } catch (error) {
      if (!active) return;
      const message = error instanceof Error ? error.message : String(error);
      statusCard.append(el("p", { class: "error-text" }, [
        `Não foi possível atualizar o ranking: ${message}`
      ]));
    }
  }

  function rankingRow(app: App, manifest: any, e: RankedEntry): HTMLElement {
    const r = manifest.roster.find((x: any) => x.playerId === e.playerId);
    return el("div", { class: "ranking-row" }, [
      el("span", { class: `pos${e.position <= 3 ? ` pos-${e.position}` : ""}` }, [String(e.position)]),
      avatarImage(r?.avatarId, "ranking-avatar"),
      el("span", { class: "ranking-player" }, [
        el("strong", {}, [r?.displayName ?? e.playerId]),
        e.playerId === app.player?.playerId ? el("span", { class: "you-tag" }, ["tu"]) : null
      ]),
      el("span", { class: "speed" }, [
        e.fastestCorrectMs != null ? `⚡ ${(e.fastestCorrectMs / 1000).toFixed(2)} s` : "—",
        ` · ${e.correctCount} acerto(s)`
      ]),
      el("span", { class: "pts" }, [`${e.points} pts`])
    ]);
  }

  const provisional = await refresh();
  if (!active || !provisional || manifest.syncWindowMs <= 0) return;

  const pollDeadlineMs = Date.now() + manifest.syncWindowMs;
  pollTimer = setInterval(async () => {
    if (!active) { stopPolling(); return; }
    if (Date.now() >= pollDeadlineMs) {
      stopPolling();
      statusCard.append(el("p", { class: "muted polling-paused" }, [
        "Atualização automática pausada no fim da janela de sincronização. Usa Atualizar para consultar novamente."
      ]));
      return;
    }
    if (document.hidden) return;
    try {
      if (!await refresh()) stopPolling();
    } catch {
      stopPolling();
      statusCard.append(el("p", { class: "muted polling-paused" }, [
        "A atualização automática foi pausada. Usa Atualizar para tentar novamente."
      ]));
    }
  }, 15000);
}
