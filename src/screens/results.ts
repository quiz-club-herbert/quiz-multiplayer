import type { App } from "../app.js";
import { avatarImage, connectionIndicator, el } from "../components/ui.js";
import { createManifest, newMatchId } from "../repositories/matches.js";
import { snapshotHash } from "../core/question-engine.js";
import { loadLocalResult } from "../repositories/results.js";
import type { RankedEntry, Snapshot } from "../types/index.js";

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
  let manifest = loaded.manifest;
  const snapshot = loaded.snapshot;

  const statusCard = el("div", { class: "card" }, ["Carregando ranking..."]);
  const rankingCard = el("div", { class: "card", style: "display:none" });
  const teamsCard = el("div", { class: "card", style: "display:none" });
  const connection = connectionIndicator(() => { void retryPendingSync(); });
  root.append(statusCard, rankingCard, teamsCard,
    el("div", { class: "row mt results-controls" }, [
      el("button", { class: "secondary-button", onclick: () => void app.navigate(async (r, a) => {
        const { matchesScreen } = await import("./matches.js");
        await matchesScreen(r, a);
      }) }, ["← Partidas"]),
      el("button", { class: "secondary-button", onclick: () => { void manuallyRefresh(); } }, ["↻ Atualizar"]),
      connection.element,
      el("button", { id: "rematch-button", class: "play-button rematch-button", style: "display:none", onclick: () => void createRematch() }, [
        "Revanche", el("span", { class: "button-arrow", "aria-hidden": "true" }, ["↗"])
      ])
    ]));

  let active = true;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let unsubscribeResults: (() => void) | null = null;
  let unsubscribeMatch: (() => void) | null = null;
  let enteringTiebreaker = false;
  let victoryCelebrated = false;
  const stopPolling = () => {
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };
  app.registerScreenCleanup(() => {
    active = false;
    stopPolling();
    unsubscribeResults?.();
    unsubscribeMatch?.();
    connection.destroy();
  });

  let lastPositions = new Map<string, number>();

  function isFirstPlaceTie(ranking: RankedEntry[]): boolean {
    if (ranking.length < 2) return false;
    const first = ranking[0];
    const second = ranking[1];
    return first.points === second.points &&
      first.correctCount === second.correctCount &&
      first.fastestCorrectMs === second.fastestCorrectMs;
  }

  async function enterTiebreakerIfNeeded(nextManifest = manifest) {
    if (enteringTiebreaker || !nextManifest.tiebreakerActive || !app.player) return;
    const ownResult = (await app.sync.loadResults(matchId)).find((result) => result.playerId === app.player?.playerId);
    const tieRound = snapshot.rounds.find((round) => round.roundId === nextManifest.tiebreakerRoundId);
    const tieQuestionIds = new Set(tieRound?.questions.map((question) => question.questionInstanceId) ?? []);
    const ownTieAnswers = ownResult?.answers.filter((answer) => tieQuestionIds.has(answer.questionInstanceId)) ?? [];
    if (ownResult?.status === "finished" && ownTieAnswers.length >= tieQuestionIds.size) return;
    enteringTiebreaker = true;
    const latest = await app.sync.loadMatch(matchId);
    if (!latest || !active) { enteringTiebreaker = false; return; }
    const { gameScreen } = await import("./game.js");
    await app.navigate((r, a) => void gameScreen(r, a, latest.manifest, latest.snapshot));
  }

  async function activateTiebreaker() {
    if (!app.player || app.player.playerId !== manifest.createdBy || enteringTiebreaker) return;
    try {
      const updated = await app.sync.activateTiebreaker(manifest);
      manifest = updated;
      await enterTiebreakerIfNeeded(updated);
    } catch (error) {
      statusCard.append(el("p", { class: "error-text" }, [`Não foi possível iniciar o desempate: ${(error as Error).message}`]));
    }
  }

  async function createRematch() {
    if (!app.player) return;
    try {
      const latest = await app.sync.loadMatch(matchId);
      if (!latest) throw new Error("A partida anterior não está disponível.");
      const rematchId = newMatchId();
      const rematchSnapshot: Snapshot = { ...latest.snapshot, matchId: rematchId };
      const rematchManifest = createManifest({
        matchId: rematchId,
        matchType: latest.manifest.matchType,
        title: `Revanche — ${latest.manifest.title}`.slice(0, 120),
        createdBy: app.player.playerId,
        roster: latest.manifest.roster,
        rounds: latest.manifest.rounds,
        snapshotHash: snapshotHash(rematchSnapshot),
        tiebreakerRoundId: latest.manifest.tiebreakerRoundId
      });
      await app.sync.publishMatch(rematchManifest, rematchSnapshot);
      const { lobbyScreen } = await import("./lobby.js");
      await app.navigate((r, a) => void lobbyScreen(r, a, rematchManifest, rematchSnapshot));
    } catch (error) {
      statusCard.append(el("p", { class: "error-text" }, [`Não foi possível criar a revanche: ${(error as Error).message}`]));
    }
  }

  async function refresh() {
    const consolidated = await app.sync.consolidate(manifest, snapshot);
    const { ranking, teams, provisional, pendingPlayers } = consolidated;
    if (!active) return provisional;

    const tiedForFirst = !provisional && isFirstPlaceTie(ranking);
    const tieButton = tiedForFirst && manifest.tiebreakerRoundId && !manifest.tiebreakerActive &&
      app.player?.playerId === manifest.createdBy
      ? el("button", { class: "play-button tiebreaker-button", onclick: () => void activateTiebreaker() }, [
          "Iniciar desempate · 3 perguntas de 5 s",
          el("span", { class: "button-arrow", "aria-hidden": "true" }, ["↗"])
        ])
      : null;
    statusCard.replaceChildren(
      el("h2", {}, [provisional ? "Ranking provisório" : "Ranking definitivo"]),
      el("p", { class: "muted" }, [
        provisional
          ? `Aguardando: ${pendingPlayers.join(", ") || "—"}. A atualização automática ficará ativa por até ${Math.round(manifest.syncWindowMs / 1000)} s nesta tela.`
          : "Todos os participantes concluíram. Consolidação executada por algoritmo determinístico idêntico em todos os clientes."
      ]),
      ...(tiedForFirst
        ? [el("p", { class: "tie-callout" }, [manifest.tiebreakerActive
          ? "O desempate terminou empatado. A classificação final mantém o empate."
          : "Empate no primeiro lugar! O anfitrião pode decidir o desempate em três perguntas rápidas."])]
        : []),
      ...(tieButton ? [tieButton] : [])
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
    if (winner && !provisional && !victoryCelebrated) {
      victoryCelebrated = true;
      app.sfx.victory();
      app.particles.confetti();
    }
    const rematchButton = root.querySelector<HTMLButtonElement>("#rematch-button");
    if (rematchButton) rematchButton.style.display = !provisional && !!app.player ? "" : "none";
    connection.markConnected();
    return provisional;
  }

  async function manuallyRefresh() {
    try {
      if (!await refresh()) stopPolling();
    } catch (error) {
      if (!active) return;
      connection.markError();
      const message = error instanceof Error ? error.message : String(error);
      statusCard.append(el("p", { class: "error-text" }, [
        `Não foi possível atualizar o ranking: ${message}`
      ]));
    }
  }

  async function retryPendingSync() {
    if (!navigator.onLine) return;
    connection.markReconnecting();
    try {
      if (app.player) {
        const localResult = await loadLocalResult(app.cache, matchId, app.player.playerId);
        if (localResult) await app.sync.uploadResult(localResult);
      }
      await manuallyRefresh();
      connection.markConnected();
    } catch {
      connection.markError();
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
  if (!active) return;

  unsubscribeResults = app.sync.subscribeResults?.(matchId, () => { void manuallyRefresh(); }, () => {
    statusCard.append(el("p", { class: "muted" }, ["A ligação ao placar foi interrompida. Usa Atualizar para tentar novamente."]));
  }) ?? null;
  const acceptManifest = (next: typeof manifest) => {
    if (next.matchId !== manifest.matchId) return;
    manifest = next;
    if (next.tiebreakerActive) void enterTiebreakerIfNeeded(next);
  };
  if (app.sync.subscribeMatchManifest) {
    unsubscribeMatch = app.sync.subscribeMatchManifest(matchId, acceptManifest, () => undefined);
  } else {
    unsubscribeMatch = app.sync.subscribeMatchFiles?.(matchId, (files) => {
      const manifestFile = files.find((file) => file.path === `partidas/${manifest.matchId}/partida.json`);
      if (!manifestFile) return;
      try {
        const next = JSON.parse(manifestFile.content) as typeof manifest;
        if (next.matchId === manifest.matchId) acceptManifest(next);
      } catch { /* ignore malformed manifest updates */ }
    }, () => undefined) ?? null;
  }
  if (manifest.tiebreakerActive) void enterTiebreakerIfNeeded(manifest);
  if (!provisional || manifest.syncWindowMs <= 0 || unsubscribeResults) return;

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
