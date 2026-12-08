import type { App } from "../app.js";
import { avatarImage, el, toast } from "../components/ui.js";
import type { GlobalLeaderboardEntry } from "../types/index.js";

export async function leaderboardScreen(root: HTMLElement, app: App) {
  const back = el("button", {
    class: "text-button leaderboard-back", type: "button",
    onclick: async () => {
      app.sfx.click();
      const { homeScreen } = await import("./home.js");
      await app.navigate((r, a) => homeScreen(r, a));
    }
  }, ["← Voltar"]);
  const list = el("div", { class: "global-leaderboard-list", "aria-live": "polite" });
  const summary = el("p", { class: "muted", role: "status", "aria-live": "polite" }, ["A carregar as partidas concluídas…"]);
  root.append(
    el("header", { class: "app-topbar leaderboard-topbar" }, [
      back,
      el("div", { class: "brand-lockup" }, [
        el("span", { class: "brand-mark", "aria-hidden": "true" }, ["Q"]),
        el("span", { class: "brand-name" }, ["quiz club"])
      ])
    ]),
    el("section", { class: "leaderboard-hero" }, [
      el("p", { class: "eyebrow" }, ["PLACAR PARA SEMPRE"]),
      el("h1", {}, ["Ranking geral"]),
      el("p", { class: "muted" }, ["Pontos de pergunta e ponto completo por rodada vencida, somados nas partidas finalizadas."])
    ]),
    el("section", { class: "card global-leaderboard-card" }, [summary, list])
  );

  try {
    const entries = await app.sync.loadGlobalLeaderboard();
    if (entries.length === 0) {
      summary.textContent = "Ainda não há partidas concluídas para o ranking geral.";
      return;
    }
    render(entries);
  } catch (error) {
    summary.textContent = `Não foi possível carregar o ranking: ${(error as Error).message}`;
    toast("Falhou a leitura das estatísticas. Tenta novamente mais tarde.");
  }

  function render(entries: GlobalLeaderboardEntry[]) {
    summary.textContent = `${entries.length} jogador(es) · estatísticas de partidas concluídas`;
    list.replaceChildren(...entries.map((entry) => el("article", {
      class: `global-leaderboard-row${entry.playerId === app.player?.playerId ? " is-you" : ""}`,
      "data-player-id": entry.playerId
    }, [
      el("span", { class: `global-rank${entry.position <= 3 ? ` pos-${entry.position}` : ""}` }, [String(entry.position)]),
      avatarImage(entry.avatarId, "global-player-avatar"),
      el("span", { class: "global-player-copy" }, [
        el("strong", {}, [entry.displayName]),
        el("small", {}, [
          `${entry.gamesPlayed} partida(s) · ${entry.roundWins} rodada(s) vencida(s) · ` +
          `${entry.correctAnswers}/${entry.answeredQuestions} acertos · ${entry.accuracyPercent}% · ${entry.podiums} pódio(s)`
        ])
      ]),
      el("strong", { class: "global-player-points" }, [`${entry.points} pts`])
    ])));
  }
}
