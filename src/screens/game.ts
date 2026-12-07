import type { App } from "../app.js";
import {
  avatarImage, connectionIndicator, countdownOverlay, countdownUntil, el, toast
} from "../components/ui.js";
import { GameEngine } from "../core/game-engine.js";
import { TimerEngine } from "../core/timer-engine.js";
import { computeRanking } from "../core/ranking-engine.js";
import type {
  MatchActivityState, MatchChatMessage, MatchManifest, MatchParticipant, QuickReaction,
  ResultFile, Snapshot
} from "../types/index.js";
import { loadLocalResult, saveLocalResult } from "../repositories/results.js";

/**
 * Tela de jogo — um jogador por vez, cronômetro LOCAL por questão.
 * Teclado: 1–4 selecionam alternativas; V/F para verdadeiro/falso;
 * Enter/Espaço avançam no feedback. Aba oculta durante a tentativa
 * invalida a questão (persistida para não repetir).
 */
export async function gameScreen(
  root: HTMLElement, app: App, manifest: MatchManifest, snapshot: Snapshot
) {
  if (!app.player) { toast("Perfil necessário."); return; }
  const player = app.player;

  const engine = new GameEngine(manifest, snapshot);
  const localResult = await loadLocalResult(app.cache, manifest.matchId, player.playerId);
  if (localResult) engine.restoreFromResult(localResult);

  const gameShell = el("section", { class: "game-shell" });
  const header = el("div", { class: "game-topline" });
  const liveRanking = el("div", { class: "live-ranking-list", "aria-live": "polite" });
  const activity: MatchActivityState = { votes: [], messages: [], reactions: [] };
  const playerLookup = new Map<string, MatchParticipant>(manifest.roster.map((member) => [member.playerId, member]));
  const scoreboard = el("section", { class: "card live-scoreboard" }, [
    el("div", { class: "section-heading" }, [
      el("div", {}, [el("p", { class: "eyebrow" }, ["AO VIVO"]), el("h2", {}, ["Placar"])]),
      el("span", { class: "badge" }, ["Atualiza sozinho"])
    ]),
    liveRanking
  ]);
  const reactionFeed = el("div", { class: "game-reaction-feed", "aria-live": "polite" });
  const chatList = el("div", { class: "match-chat-list", "aria-live": "polite", "aria-relevant": "additions text" });
  const chatInput = el("input", {
    id: "match-chat-input", maxlength: "240", autocomplete: "off",
    placeholder: "Escreve uma mensagem…", "aria-label": "Mensagem para a partida"
  });
  const activityCard = el("section", { class: "card game-activity-card" }, [
    el("div", { class: "section-heading" }, [
      el("div", {}, [el("p", { class: "eyebrow" }, ["SOCIAL"]), el("h2", {}, ["Reações"])]),
      el("span", { class: "badge" }, ["Rápidas"])
    ]),
    el("div", { class: "quick-reactions" }, ["👏", "😮", "😂", "🔥", "❤️"].map((emoji) => el("button", {
      class: "quick-reaction", type: "button", "data-reaction": emoji,
      "aria-label": `Enviar reação ${emoji}`,
      onclick: () => void sendReaction(emoji as QuickReaction)
    }, [emoji]))),
    reactionFeed,
    el("details", { class: "game-chat" }, [
      el("summary", {}, ["Conversa da partida"]),
      el("form", { id: "match-chat-form", class: "match-chat-form" }, [
        chatInput,
        el("button", { class: "secondary-button", type: "submit" }, ["Enviar"])
      ]),
      chatList,
      el("p", { class: "muted chat-footnote" }, ["Sem teto por jogador · 240 caracteres · 1,2 s entre envios. Histórico recente disponível para reconexão."])
    ])
  ]);
  const connection = connectionIndicator(() => { void retryPendingSync(); });
  const sideColumn = el("aside", { class: "game-sidebar" }, [
    scoreboard,
    activityCard,
    el("div", { class: "game-connection-row" }, [connection.element])
  ]);
  const mainColumn = el("div", { class: "game-main-column" });
  const gameContent = el("div", { class: "game-content" }, [mainColumn, sideColumn]);
  const timerText = el("span", { class: "timer-text" }, ["--"]);
  const timerFill = el("div", { class: "timer-fill" });
  const timerBar = el("div", { class: "timer-wrap grow" }, [
    el("div", { class: "timer-bar grow" }, [timerFill]), timerText
  ]);
  const questionCard = el("div", { class: "card question-card", role: "group", "aria-label": "Pergunta" }, ["Preparando..."]);
  const optionsGrid = el("div", { class: "options-grid", role: "group", "aria-label": "Alternativas" });
  const feedbackBanner = el("div", { class: "feedback-banner", role: "status", "aria-live": "polite" });
  const explanation = el("p", { class: "explanation", "aria-live": "polite" });
  const nextBtn = el("button", {
    class: "play-button next-question-button",
    style: "display:none",
    onclick: () => advance()
  }, ["Próxima pergunta", el("span", { class: "button-arrow", "aria-hidden": "true" }, ["↗"])]);

  const timer = new TimerEngine(systemClockAdapter(), 15000);
  let revision = localResult ? localResult.revision : 0;
  let latestLocalResult = localResult;
  let pendingUpload: ResultFile | null = null;
  let latestResults: ResultFile[] = localResult ? [localResult] : [];
  let retrying = false;
  let previousPositions = new Map<string, number>();
  let unsubscribeResults: (() => void) | null = null;
  let unsubscribeActivity: (() => void) | null = null;
  let fallbackPoll: ReturnType<typeof setInterval> | null = null;
  let reactionExpiryTimer: ReturnType<typeof setTimeout> | null = null;
  let cancelStartCountdown: (() => void) | null = null;
  let active = true;

  const chatForm = activityCard.querySelector<HTMLFormElement>("#match-chat-form")!;
  chatForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void sendChat();
  });

  function systemClockAdapter() {
    return { now: () => (typeof performance !== "undefined" ? performance.now() : Date.now()) };
  }

  function renderScoreboard(results: ResultFile[]) {
    const maxRoundReached = Math.max(1, ...results.map((result) => result.currentRound));
    const ranking = computeRanking({
      snapshot,
      results,
      roster: manifest.roster,
      maxRoundReached
    });
    const currentPositions = new Map(ranking.map((entry) => [entry.playerId, entry.position]));
    liveRanking.replaceChildren(...ranking.map((entry) => {
      const member = playerLookup.get(entry.playerId);
      const previous = previousPositions.get(entry.playerId);
      const movement = previous == null ? 0 : previous - entry.position;
      const movementLabel = movement > 0 ? `Subiu ${movement} posição` : movement < 0 ? `Desceu ${Math.abs(movement)} posição` : "Sem mudança de posição";
      return el("article", {
        class: `live-ranking-row${movement > 0 ? " rank-up" : movement < 0 ? " rank-down" : ""}`,
        "data-player-id": entry.playerId,
        "aria-label": `Posição ${entry.position}: ${member?.displayName ?? entry.playerId}, ${entry.points} pontos. ${movementLabel}.`
      }, [
        el("span", { class: `live-rank-position${entry.position <= 3 ? ` pos-${entry.position}` : ""}` }, [String(entry.position)]),
        avatarImage(member?.avatarId, "live-rank-avatar"),
        el("span", { class: "live-rank-name" }, [member?.displayName ?? entry.playerId]),
        el("strong", { class: "live-rank-points" }, [String(entry.points)]),
        movement > 0 ? el("span", { class: "rank-change rank-change-up", "aria-hidden": "true" }, ["↑"]) :
          movement < 0 ? el("span", { class: "rank-change rank-change-down", "aria-hidden": "true" }, ["↓"]) : null
      ]);
    }));
    previousPositions = currentPositions;
  }

  function mergeResults(...groups: ResultFile[][]): ResultFile[] {
    const byPlayer = new Map<string, ResultFile>();
    for (const result of groups.flat()) {
      const previous = byPlayer.get(result.playerId);
      if (!previous || result.revision > previous.revision ||
          (result.revision === previous.revision && result.updatedAtIso >= previous.updatedAtIso)) {
        byPlayer.set(result.playerId, result);
      }
    }
    return [...byPlayer.values()];
  }

  function renderMatchActivity(next: MatchActivityState) {
    activity.votes = next.votes;
    activity.messages = next.messages;
    activity.reactions = next.reactions;
    activity.liveResults = next.liveResults ?? activity.liveResults ?? [];
    chatList.replaceChildren(...next.messages.slice(-40).map((message) => el("article", {
      class: `chat-message${message.playerId === player.playerId ? " is-mine" : ""}`,
      "data-message-id": message.id
    }, [
      el("strong", {}, [message.displayName]),
      el("p", {}, [message.text]),
      el("time", { datetime: message.createdAtIso }, [new Date(message.createdAtIso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })])
    ])));
    renderReactions();
    chatList.scrollTop = chatList.scrollHeight;
  }

  function renderReactions() {
    if (reactionExpiryTimer !== null) clearTimeout(reactionExpiryTimer);
    reactionExpiryTimer = null;
    const now = Date.now();
    const recent = activity.reactions.filter((reaction) => now - Date.parse(reaction.createdAtIso) < 5000).slice(-5);
    reactionFeed.replaceChildren(...recent.map((reaction) => el("span", {
      class: "reaction-chip", "data-player-id": reaction.playerId
    }, [`${reaction.emoji} ${reaction.displayName}`])));
    if (recent.length > 0) {
      const nextExpiry = Math.min(...recent.map((reaction) => Date.parse(reaction.createdAtIso) + 5000));
      reactionExpiryTimer = setTimeout(() => {
        reactionExpiryTimer = null;
        if (active) renderReactions();
      }, Math.max(0, nextExpiry - now + 5));
    }
  }

  async function refreshLiveData() {
    const [results, nextActivity] = await Promise.all([
      app.sync.hasLiveRoom ? Promise.resolve([] as ResultFile[]) : app.sync.loadResults(manifest.matchId),
      app.sync.loadMatchActivity(manifest.matchId, player)
    ]);
    if (!active) return;
    latestResults = mergeResults(latestResults, results, nextActivity.liveResults ?? []);
    renderScoreboard(latestResults);
    renderMatchActivity(nextActivity);
    if (!app.sync.hasLiveRoom) connection.markConnected();
  }

  async function retryPendingSync() {
    if (!navigator.onLine || retrying || !active) return;
    retrying = true;
    connection.markReconnecting();
    try {
      app.sync.retryLiveRoom(manifest.matchId, player);
      if (pendingUpload) {
        await app.sync.uploadResult(pendingUpload);
        pendingUpload = null;
      }
      await refreshLiveData();
      if (!app.sync.hasLiveRoom) connection.markConnected();
    } catch {
      connection.markError();
    } finally {
      retrying = false;
    }
  }

  function updateHeader() {
    const roundNo = engine.currentRoundIndex + 1;
    const round = snapshot.rounds[engine.currentRoundIndex];
    const qNo = Math.min(engine.currentQuestionIndex + 1, round?.questions.length ?? 0);
    header.replaceChildren(
      el("div", {}, [
        el("span", { class: "badge" }, [`Rodada ${roundNo}/${engine.totalRounds}`]),
        round ? el("span", { class: "badge gold", style: "margin-left:8px" },
          [manifest.tiebreakerRoundId === round.roundId ? "⚡ Desempate" : round.mode === "lightning" ? "⚡ Relâmpago" : "Normal"]) : null,
        el("div", { class: "muted mt" }, [
          `Pergunta ${qNo} de ${round?.questions.length ?? 0}`])
      ]),
      timerBar
    );
  }

  async function persistResult(status?: ResultFile["status"], checkpoint = false) {
    const result = engine.buildResult(player.playerId, revision + 1);
    if (status) result.status = status;
    const changed = !latestLocalResult || latestLocalResult.currentRound !== result.currentRound ||
      latestLocalResult.status !== result.status ||
      JSON.stringify(latestLocalResult.answers) !== JSON.stringify(result.answers);
    if (changed) revision += 1;
    else result.revision = latestLocalResult?.revision ?? revision;
    await saveLocalResult(app.cache, result);
    latestLocalResult = result;
    latestResults = mergeResults(latestResults, [result]);
    renderScoreboard(latestResults);
    if (changed && app.sync.hasLiveRoom) {
      void app.sync.publishResult(manifest.matchId, player, result).catch(() => {
        connection.markError();
      });
    }
    // O fluxo por sala leva cada resposta pelo WebSocket. O Firebase recebe
    // somente checkpoints de rodada e o resultado final.
    if (!checkpoint && result.status !== "finished") return;
    pendingUpload = result;
    try {
      await app.sync.uploadResult(result);
      pendingUpload = null;
      if (!app.sync.hasLiveRoom) connection.markConnected();
    }
    catch {
      connection.markError();
      toast("Sem conexão: o resultado ficou guardado e será sincronizado ao regressar.");
    }
  }

  async function sendReaction(emoji: QuickReaction) {
    if (!navigator.onLine) { toast("Sem conexão. As reações voltam quando a ligação regressar."); return; }
    const reaction = { playerId: player.playerId, displayName: player.displayName, emoji, createdAtIso: new Date().toISOString() };
    activity.reactions = [...activity.reactions.filter((item) => item.playerId !== player.playerId), reaction];
    renderMatchActivity(activity);
    try {
      await app.sync.sendReaction(manifest.matchId, player, emoji);
      connection.markConnected();
    } catch (error) {
      connection.markError();
      toast(`Não foi possível enviar a reação: ${(error as Error).message}`);
    }
  }

  async function sendChat() {
    if (!navigator.onLine) { toast("Sem conexão. Tenta enviar a mensagem quando regressar."); return; }
    const text = chatInput.value;
    try {
      const message: MatchChatMessage = await app.sync.sendChat(manifest.matchId, player, text);
      activity.messages = [...activity.messages, message].slice(-40);
      renderMatchActivity(activity);
      chatInput.value = "";
      connection.markConnected();
    } catch (error) {
      connection.markError();
      toast((error as Error).message);
    }
  }

  function renderQuestion() {
    const sq = engine.currentQuestion;
    const round = snapshot.rounds[engine.currentRoundIndex];
    if (!sq || !round) {
      if (engine.phase === "match_finished") void finishMatch();
      return;
    }
    timer.setLimit(round.timeLimitMs);
    updateHeader();
    gameShell.classList.remove("celebrate", "oops", "question-timeout");

    questionCard.replaceChildren(sq.question.question);
    feedbackBanner.replaceChildren();
    feedbackBanner.className = "feedback-banner";
    explanation.replaceChildren();
    nextBtn.style.display = "none";

    const isTF = sq.question.type === "true_false";
    const options = isTF
      ? [
          { key: "V", label: "Verdadeiro", value: "true" },
          { key: "F", label: "Falso", value: "false" }
        ]
      : (sq.question.options ?? []).map((o, i) => ({
          key: String(i + 1), label: o.text, value: o.id
        }));

    const buttons = options.map((o) =>
      el("button", {
        class: "option-btn", "data-value": o.value,
        onclick: () => select(o.value)
      }, [
        el("span", { class: "key-hint" }, [o.key]),
        o.label
      ])
    );
    optionsGrid.replaceChildren(...buttons);

    // Cronômetro começa SOMENTE agora: pergunta visível e interativa.
    timer.start(() => onTimeout());
    startTimerUI(round.timeLimitMs);

    currentKeyHandler = (key: string) => {
      if (isTF && (key === "v" || key === "f")) { select(key === "v" ? "true" : "false"); return true; }
      if (!isTF && /^[1-4]$/.test(key)) {
        const opt = options[Number(key) - 1];
        if (opt) { select(opt.value); return true; }
      }
      return false;
    };
  }

  let currentKeyHandler: ((key: string) => boolean) | null = null;
  let enterTarget: HTMLElement | null = null;
  const keyListener = (ev: KeyboardEvent) => {
    if (engine.phase !== "question_active") {
      if ((ev.key === "Enter" || ev.key === " ") && (enterTarget ?? nextBtn)) {
        ev.preventDefault();
        if (enterTarget) enterTarget.click(); else advance();
      }
      return;
    }
    if (currentKeyHandler?.(ev.key.toLowerCase())) ev.preventDefault();
  };
  window.addEventListener("keydown", keyListener);

  let rafId = 0;
  function startTimerUI(limitMs: number) {
    cancelAnimationFrame(rafId);
    const tick = () => {
      if (timer.currentState !== "running") return;
      const remaining = timer.remainingMs();
      const frac = limitMs > 0 ? remaining / limitMs : 0;
      timerFill.style.width = `${Math.max(0, frac * 100)}%`;
      timerFill.className = `timer-fill${frac < 0.25 ? " danger" : frac < 0.5 ? " warning" : ""}`;
      timerText.textContent = `${(remaining / 1000).toFixed(1)} s`;
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  }

  function select(value: string) {
    if (engine.phase !== "question_active") return;
    // A medição ENCERRA no instante da seleção — primeira seleção válida vence.
    const elapsed = timer.stop();
    cancelAnimationFrame(rafId);
    const res = engine.submitAnswer(value, elapsed);
    if (!res.ok) { toast(res.reason ?? "Seleção inválida."); return; }

    // Feedback imediato (acerto local), ponto atribuído só após consolidação.
    const correct = engine.isCorrectNow();
    app.sfx.click();
    if (correct) {
      app.sfx.correct();
      gameShell.classList.remove("oops", "question-timeout");
      gameShell.classList.add("celebrate");
      app.particles.burst(window.innerWidth / 2, window.innerHeight / 2, "#b8ed43", 64);
    } else {
      app.sfx.wrong();
      gameShell.classList.remove("celebrate", "question-timeout");
      gameShell.classList.add("oops");
      app.particles.burst(window.innerWidth / 2, window.innerHeight / 2, "#ff7467", 34);
    }

    lockOptions();
    highlightCorrect(value, correct === true);
    feedbackBanner.className = `feedback-banner ${correct ? "good" : "bad"}`;
    feedbackBanner.replaceChildren(
      correct ? "Acertaste! O ponto depende também da tua velocidade."
              : `Quase! A resposta certa era: ${correctAnswerText()}.`
    );
    const sq = engine.currentQuestion!;
    explanation.replaceChildren(sq.question.explanation);
    nextBtn.style.display = "";
    void persistResult();
  }

  function onTimeout() {
    if (engine.phase !== "question_active") return;
    timer.stop();
    cancelAnimationFrame(rafId);
    engine.timeout();
    app.sfx.timeout();
    gameShell.classList.remove("celebrate", "oops");
    gameShell.classList.add("question-timeout");
    app.particles.burst(window.innerWidth / 2, window.innerHeight / 2, "#b9a2ff", 22);
    lockOptions();
    highlightCorrect(null, false);
    feedbackBanner.className = "feedback-banner bad";
    feedbackBanner.replaceChildren(`⏰ Tempo esgotado. A resposta certa era: ${correctAnswerText()}.`);
    const sq = engine.currentQuestion!;
    explanation.replaceChildren(sq.question.explanation);
    nextBtn.style.display = "";
    void persistResult();
  }

  function lockOptions() {
    optionsGrid.querySelectorAll("button").forEach((b) => (b.disabled = true));
    currentKeyHandler = null;
  }

  function highlightCorrect(selectedValue: string | null, wasSelectedCorrect: boolean) {
    const sq = engine.currentQuestion;
    if (!sq) return;
    const correctValue = sq.question.type === "true_false"
      ? String(sq.question.correctAnswer)
      : sq.question.correctOptionId ?? "";
    optionsGrid.querySelectorAll("button").forEach((b) => {
      const v = b.getAttribute("data-value");
      if (v === correctValue) b.classList.add("correct");
      else if (v === selectedValue && !wasSelectedCorrect) b.classList.add("wrong");
    });
  }

  function correctAnswerText(): string {
    const question = engine.currentQuestion?.question;
    if (!question) return "";
    if (question.type === "true_false") return question.correctAnswer ? "Verdadeiro" : "Falso";
    return question.options?.find((option) => option.id === question.correctOptionId)?.text ?? "";
  }

  function advance() {
    app.sfx.click();
    engine.advanceQuestion();
    if (engine.phase === "round_summary") {
      void showRoundSummary();
    } else if (engine.phase === "match_finished") {
      void finishMatch();
    } else {
      renderQuestion();
    }
  }

  async function showRoundSummary() {
    cancelAnimationFrame(rafId);
    timer.reset();
    await persistResult(undefined, true);
    const round = snapshot.rounds[engine.currentRoundIndex];
    questionCard.replaceChildren(
      el("div", {}, [
        el("h2", {}, [`Fim da rodada ${engine.currentRoundIndex + 1}`]),
        el("p", { class: "muted" }, [
          `${round.questions.length} perguntas · modo ${round.mode === "lightning" ? "relâmpago" : "normal"}`
        ]),
        el("p", { class: "muted mt" }, ["Aguardando os demais jogadores terminarem a rodada (barreira com prazo)..."])
      ])
    );
    optionsGrid.replaceChildren();
    feedbackBanner.replaceChildren();

    const btn = el("button", {
      onclick: () => {
        engine.nextRound();
        renderQuestion();
      }
    }, ["Próxima rodada →"]);
    nextBtn.replaceWith(btn);
    // A tecla Enter também avança: troca a referência usada pelo atalho.
    enterTarget = btn;
  }

  async function finishMatch() {
    await persistResult("finished");
    window.removeEventListener("keydown", keyListener);
    const { resultsScreen } = await import("./results.js");
    await app.navigate((r, a) => void resultsScreen(r, a, manifest.matchId));
  }

  // Visibilidade: aba oculta durante a tentativa => invalida essa questão.
  const visibilityHandler = () => {
    if (document.hidden && engine.phase === "question_active") {
      timer.markHidden();
      timer.stop();
      cancelAnimationFrame(rafId);
      engine.invalidate();
      gameShell.classList.remove("celebrate", "oops");
      gameShell.classList.add("question-timeout");
      lockOptions();
      feedbackBanner.className = "feedback-banner bad";
      feedbackBanner.replaceChildren("Tentativa invalidada: a aba foi oculta durante a pergunta.");
      const sq = engine.currentQuestion;
      if (sq) explanation.replaceChildren(sq.question.explanation);
      nextBtn.style.display = "";
      void persistResult();
    }
  };
  document.addEventListener("visibilitychange", visibilityHandler);

  // Limpeza ao sair da tela
  const cleanup = () => {
    active = false;
    window.removeEventListener("keydown", keyListener);
    document.removeEventListener("visibilitychange", visibilityHandler);
    timer.stop();
    cancelAnimationFrame(rafId);
    if (fallbackPoll !== null) clearInterval(fallbackPoll);
    if (reactionExpiryTimer !== null) clearTimeout(reactionExpiryTimer);
    cancelStartCountdown?.();
    unsubscribeResults?.();
    unsubscribeActivity?.();
    connection.destroy();
  };
  app.registerScreenCleanup(cleanup);

  mainColumn.append(questionCard, optionsGrid, feedbackBanner, explanation,
    el("div", { class: "next-question-wrap" }, [nextBtn]));
  gameShell.append(header, gameContent);
  root.append(gameShell);

  function startQuestionFlow() {
    if (engine.phase !== "idle" && engine.phase !== "countdown") return;
    engine.startCountdown();
    engine.beginQuestion();
    updateHeader();
    renderQuestion();
  }

  function acceptResults(results: ResultFile[]) {
    latestResults = mergeResults(latestResults, results, latestLocalResult ? [latestLocalResult] : []);
    renderScoreboard(latestResults);
    if (!app.sync.hasLiveRoom) connection.markConnected();
  }

  function acceptActivity(next: MatchActivityState) {
    if (next.liveResults?.length) {
      latestResults = mergeResults(latestResults, next.liveResults, latestLocalResult ? [latestLocalResult] : []);
      renderScoreboard(latestResults);
    }
    renderMatchActivity(next);
    connection.markConnected();
  }

  function handleLiveSyncError(error?: Error) {
    connection.markError();
    if (error?.message.startsWith("Acesso à sala recusado") || error?.name === "RoomCapacityError") {
      toast(error.message);
      return;
    }
    void retryPendingSync();
  }

  renderScoreboard(latestResults);
  void refreshLiveData().catch(() => connection.markError());
  unsubscribeResults = app.sync.hasLiveRoom
    ? null
    : app.sync.subscribeResults(manifest.matchId, acceptResults, handleLiveSyncError);
  unsubscribeActivity = app.sync.subscribeMatchActivity(
    manifest.matchId,
    acceptActivity,
    handleLiveSyncError,
    player,
    (status) => {
      if (status === "connected") {
        connection.markConnected();
        if (latestLocalResult) {
          void app.sync.syncLiveResult(manifest.matchId, player, latestLocalResult).catch(() => connection.markError());
        }
      }
      else if (status === "connecting" || status === "reconnecting") connection.markReconnecting();
      else connection.markError();
    }
  );
  if (!app.sync.hasLiveRoom && (!unsubscribeResults || !unsubscribeActivity)) {
    fallbackPoll = setInterval(() => {
      if (active && navigator.onLine && !document.hidden) void refreshLiveData().catch(() => connection.markError());
    }, 5000);
  }

  // New lobbies carry one shared start time; older matches use a local countdown.
  if (manifest.startsAtIso) {
    cancelStartCountdown = countdownUntil(manifest.startsAtIso, startQuestionFlow, () => app.sfx.countdownBeep());
  } else {
    cancelStartCountdown = countdownOverlay(startQuestionFlow, 3, () => app.sfx.countdownBeep());
  }
}
