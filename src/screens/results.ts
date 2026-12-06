import type { App } from "../app.js";
import { el, toast } from "../components/ui.js";
import type { RankedEntry } from "../types/index.js";

/**
 * Tela de resultados: ranking (provisório até o prazo, depois definitivo),
 * pódio com confetes, classificação por equipes e estatísticas separadas
 * (velocidade na pergunta x acertos totais x pontuação oficial).
 */
export async function resultsScreen(root: HTMLElement, app: App, matchId: string) {
  root.append(el("h1", { class: "logo", style: "font-size:2rem" }, ["RESULTADOS"]));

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
      el("button", { class: "secondary", onclick: () => void app.navigate(async (r, a) => {
        const { matchesScreen } = await import("./matches.js");
        await matchesScreen(r, a);
      }) }, ["← Partidas"]),
      el("button", { onclick: () => { void refresh(); } }, ["↻ Atualizar"])
    ]));

  let lastPositions = new Map<string, number>();

  async function refresh() {
    const consolidated = await app.sync.consolidate(manifest, snapshot);
    const { ranking, teams, provisional, pendingPlayers } = consolidated;

    statusCard.replaceChildren(
      el("h2", {}, [provisional ? "Ranking provisório" : "Ranking definitivo"]),
      el("p", { class: "muted" }, [
        provisional
          ? `Aguardando: ${pendingPlayers.join(", ") || "—"} (janela de sincronização de ${Math.round(manifest.syncWindowMs / 1000)} s). Resultados fora do prazo não entram na consolidação.`
          : "Todos os participantes concluíram dentro do prazo. Consolidação final executada por algoritmo determinístico idêntico em todos os clientes."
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
        el("span", { class: "avatar" }, [rosterEntry?.displayName ? avatarFor(app, rosterEntry.displayName) : "🏆"]),
        rosterEntry?.displayName ?? entry.playerId,
        el("div", {}, [`${entry.points} pts`])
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
  }

  function avatarFor(app: App, displayName: string): string {
    const roster = manifest.roster.find((r) => r.playerId === displayName) ?? null;
    void roster;
    const icons = ["🦁","🐉","🦊","🐼","🦉","🐺"];
    let h = 0;
    for (const c of displayName) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return icons[h % icons.length];
  }

  function rankingRow(app: App, manifest: any, e: RankedEntry): HTMLElement {
    const r = manifest.roster.find((x: any) => x.playerId === e.playerId);
    return el("div", { class: "ranking-row" }, [
      el("span", { class: "pos" }, [String(e.position)]),
      el("span", { style: "font-size:1.4rem" }, [avatarFor(app, r?.displayName ?? e.playerId)]),
      el("span", {}, [
        r?.displayName ?? e.playerId,
        e.playerId === app.player?.playerId ? el("span", { class: "badge green", style: "margin-left:8px" }, ["você"]) : ""
      ]),
      el("span", { class: "speed" }, [
        e.fastestCorrectMs != null ? `⚡ ${(e.fastestCorrectMs / 1000).toFixed(2)} s` : "—",
        ` · ${e.correctCount} acerto(s)`
      ]),
      el("span", { class: "pts" }, [`${e.points} pts`])
    ]);
  }

  await refresh();
  // Atualiza automaticamente enquanto houver pendentes
  const poll = setInterval(async () => {
    const loaded2 = await app.sync.loadMatch(matchId).catch(() => null);
    if (!loaded2 || loaded2.manifest.status === "finalized") { clearInterval(poll); return; }
    await refresh();
  }, 15000);
  toast("Ranking atualizado a cada 15 s enquanto houver pendências.");
}
