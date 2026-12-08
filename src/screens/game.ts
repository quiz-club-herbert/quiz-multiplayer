import type { App } from "../app.js";
import {
  avatarImage, connectionIndicator, countdownOverlay, countdownUntil, el, toast
} from "../components/ui.js";
import { GameEngine } from "../core/game-engine.js";
import { TimerEngine } from "../core/timer-engine.js";
import { computeQuestionOutcome, computeRanking } from "../core/ranking-engine.js";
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
  const powerFeed = el("div", { class: "game-power-feed", role: "status", "aria-live": "polite" });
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
    powerFeed,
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
  const powerButton = el("button", {
    class: "power-button", type: "button", onclick: () => void usePower()
  });
  const questionControls = el("div", { class: "question-controls" }, [
    el("span", { class: "muted" }, ["Podes remover um distrator incorreto."]),
    powerButton
  ]);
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
  let localPowerCharges = Math.max(0, Math.min(3, localResult?.powerCharges ?? 0));
  const powerAwardedRounds = new Set(localResult?.powerAwardedRounds ?? []);
  const usedPowerQuestionIds = new Set(localResult?.usedPowerQuestionIds ?? []);
  const eliminatedOptionByQuestion = new Map<string, string>();
  const seenPowerEvents = new Set<string>();
  let currentQuestionOptions: { key: string; label: string; value: string }[] = [];
  let questionReadyToken = 0;
  let pendingUpload: ResultFile | null = null;
  let latestResults: ResultFile[] = localResult ? [localResult] : [];
  let retrying = false;
  let previousPositions = new Map<string, number>();
  let unsubscribeResults: (() => void) | null = null;
  let unsubscribeActivity: (() => void) | null = null;
  let fallbackPoll: ReturnType<typeof setInterval> | null = null;
  let reactionExpiryTimer: ReturnType<typeof setTimeout> | null = null;
  let readyRetryTimer: ReturnType<typeof setTimeout> | null = null;
  let autoAdvanceTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingAnswerQuestionId: string | null = null;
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
        el("span", { class: "live-rank-name" }, [
          el("span", { class: "live-rank-name-text" }, [member?.displayName ?? entry.playerId]),
          entry.roundWins > 0 ? el("small", { class: "live-rank-wins", title: `${entry.roundWins} rodada(s) vencida(s)` }, [`🏆 ${entry.roundWins}`]) : null
        ]),
        el("strong", { class: "live-rank-points", title: `${entry.points} pontos no total` }, [String(entry.points)]),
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
        const priorAnswers = new Map((previous?.answers ?? []).map((answer) => [answer.questionInstanceId, answer]));
        byPlayer.set(result.playerId, {
          ...result,
          answers: result.answers.map((answer) => ({
            ...answer,
            responseOrder: answer.responseOrder ?? priorAnswers.get(answer.questionInstanceId)?.responseOrder
          }))
        });
      }
    }
    return [...byPlayer.values()];
  }

  function renderMatchActivity(next: MatchActivityState) {
    activity.votes = next.votes;
    activity.messages = next.messages;
    activity.reactions = next.reactions;
    activity.powerUses = next.powerUses ?? activity.powerUses ?? [];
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
    renderPowerUses();
    chatList.scrollTop = chatList.scrollHeight;
  }

  function renderPowerUses() {
    const uses = activity.powerUses ?? [];
    powerFeed.replaceChildren(...uses.slice(-4).map((event) => el("span", {
      class: "power-use-chip", "data-question-id": event.questionInstanceId
    }, [`✂️ ${event.displayName} usou um poder`])));
    for (const event of uses) {
      const eventId = `${event.playerId}:${event.questionInstanceId}`;
      if (seenPowerEvents.has(eventId)) continue;
      seenPowerEvents.add(eventId);
      if (event.playerId !== player.playerId) {
        app.sfx.click();
        app.particles.burst(window.innerWidth * 0.72, 90, "#c2a8ff", 18);
        gameShell.classList.remove("power-pulse");
        void gameShell.offsetWidth;
        gameShell.classList.add("power-pulse");
      }
    }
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
    adoptServerPowerState(nextActivity);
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

  async function persistResult(status?: ResultFile["status"], checkpoint = false): Promise<number | null> {
    let nextQuestionInMs: number | null = null;
    const result = engine.buildResult(player.playerId, revision + 1);
    if (status) result.status = status;
    const knownOrders = new Map((latestResults.find((entry) => entry.playerId === player.playerId)?.answers ?? [])
      .map((answer) => [answer.questionInstanceId, answer.responseOrder]));
    result.answers = result.answers.map((answer) => ({
      ...answer,
      responseOrder: answer.responseOrder ?? knownOrders.get(answer.questionInstanceId)
    }));
    result.powerCharges = localPowerCharges;
    result.powerAwardedRounds = [...powerAwardedRounds];
    result.usedPowerQuestionIds = [...usedPowerQuestionIds];
    const changed = !latestLocalResult || latestLocalResult.currentRound !== result.currentRound ||
      latestLocalResult.status !== result.status ||
      JSON.stringify(latestLocalResult.answers) !== JSON.stringify(result.answers) ||
      latestLocalResult.powerCharges !== result.powerCharges ||
      JSON.stringify(latestLocalResult.powerAwardedRounds ?? []) !== JSON.stringify(result.powerAwardedRounds) ||
      JSON.stringify(latestLocalResult.usedPowerQuestionIds ?? []) !== JSON.stringify(result.usedPowerQuestionIds);
    if (changed) revision += 1;
    else result.revision = latestLocalResult?.revision ?? revision;
    if (changed && app.sync.hasLiveRoom) {
      const requestStartedAt = performance.now();
      const acknowledgement = await app.sync.publishResult(manifest.matchId, player, result);
      const latestAnswer = result.answers.at(-1);
      if (acknowledgement?.responseOrder != null && latestAnswer) {
        latestAnswer.responseOrder = acknowledgement.responseOrder;
      }
      if (acknowledgement?.nextQuestionInMs != null) {
        const estimatedOneWayMs = Math.floor(Math.max(0, performance.now() - requestStartedAt) / 2);
        nextQuestionInMs = Math.max(0, acknowledgement.nextQuestionInMs - estimatedOneWayMs);
      }
    }
    await saveLocalResult(app.cache, result);
    latestLocalResult = result;
    latestResults = mergeResults(latestResults, [result]);
    renderScoreboard(latestResults);
    // O fluxo por sala leva cada resposta pelo WebSocket. O Firebase recebe
    // somente checkpoints de rodada e o resultado final.
    if (!checkpoint && result.status !== "finished") return nextQuestionInMs;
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
    return nextQuestionInMs;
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

  function renderPowerControl(isTrueFalse: boolean, questionInstanceId: string) {
    const alreadyUsed = usedPowerQuestionIds.has(questionInstanceId);
    questionControls.hidden = isTrueFalse;
    powerButton.disabled = isTrueFalse || alreadyUsed || localPowerCharges <= 0 || engine.phase !== "question_active";
    powerButton.title = isTrueFalse
      ? "Este poder só funciona em múltipla escolha."
      : alreadyUsed ? "Já usaste o poder nesta pergunta."
        : localPowerCharges === 0 ? "Ganha uma carga ao terminares uma rodada em último."
          : "Remove um distrator incorreto nesta pergunta.";
    powerButton.setAttribute("aria-label", powerButton.title);
    powerButton.replaceChildren(
      el("span", { class: "power-button-icon", "aria-hidden": "true" }, ["✂️"]),
      el("span", { class: "power-button-copy" }, [
        el("strong", {}, [alreadyUsed ? "Poder usado" : "Remover alternativa"]),
        el("small", {}, [`${localPowerCharges} carga${localPowerCharges === 1 ? "" : "s"}`])
      ])
    );
  }

  async function usePower() {
    const question = engine.currentQuestion;
    if (engine.phase !== "question_active" || !question || question.question.type !== "multiple_choice") return;
    if (localPowerCharges <= 0 || usedPowerQuestionIds.has(question.questionInstanceId)) return;
    if (!navigator.onLine) { toast("Precisas de ligação para anunciar o poder aos outros jogadores."); return; }
    const wrongOptions = currentQuestionOptions.filter((option) => option.value !== question.question.correctOptionId);
    if (wrongOptions.length === 0) return;
    try {
      const serverRemovedOptionId = await app.sync.sendPowerUse(manifest.matchId, player, question.questionInstanceId);
      const removed = (serverRemovedOptionId
        ? wrongOptions.find((option) => option.value === serverRemovedOptionId)
        : wrongOptions[Math.floor(Math.random() * wrongOptions.length)])!;
      if (!removed) throw new Error("A alternativa removida não corresponde a esta pergunta.");
      localPowerCharges = Math.max(0, localPowerCharges - 1);
      usedPowerQuestionIds.add(question.questionInstanceId);
      eliminatedOptionByQuestion.set(question.questionInstanceId, removed.value);
      const optionIndex = currentQuestionOptions.findIndex((option) => option.value === removed.value);
      if (optionIndex >= 0) currentQuestionOptions.splice(optionIndex, 1);
      const button = optionsGrid.querySelector<HTMLButtonElement>(`button[data-value="${removed.value}"]`);
      if (button) {
        button.disabled = true;
        button.classList.add("power-eliminated");
        setTimeout(() => button.remove(), 220);
      }
      optionsGrid.querySelectorAll<HTMLButtonElement>(".option-btn:not(.power-eliminated)").forEach((option, index) => {
        const hint = option.querySelector<HTMLElement>(".key-hint");
        if (hint) hint.textContent = String(index + 1);
      });
      activity.powerUses = [...(activity.powerUses ?? []).filter((event) =>
        event.playerId !== player.playerId || event.questionInstanceId !== question.questionInstanceId
      ), {
        playerId: player.playerId, displayName: player.displayName,
        questionInstanceId: question.questionInstanceId, removedOptionId: removed.value,
        createdAtIso: new Date().toISOString()
      }];
      renderPowerUses();
      renderPowerControl(false, question.questionInstanceId);
      feedbackBanner.className = "feedback-banner power";
      feedbackBanner.replaceChildren("Poder ativado! Um distrator saiu da jogada.");
      app.sfx.click();
      app.particles.burst(window.innerWidth / 2, window.innerHeight * 0.6, "#c2a8ff", 26);
      gameShell.classList.add("power-pulse");
      void persistResult();
    } catch (error) {
      toast(`Não foi possível usar o poder: ${(error as Error).message}`);
    }
  }

  function renderQuestion() {
    const renderToken = ++questionReadyToken;
    if (readyRetryTimer !== null) {
      clearTimeout(readyRetryTimer);
      readyRetryTimer = null;
    }
    const sq = engine.currentQuestion;
    const round = snapshot.rounds[engine.currentRoundIndex];
    if (!sq || !round) {
      if (engine.phase === "match_finished") void finishMatch();
      return;
    }
    timer.setLimit(round.timeLimitMs);
    currentKeyHandler = null;
    updateHeader();
    gameShell.classList.remove("celebrate", "oops", "question-timeout");

    questionCard.replaceChildren(sq.question.question);
    feedbackBanner.replaceChildren();
    feedbackBanner.className = "feedback-banner";
    explanation.replaceChildren();
    nextBtn.style.display = "none";

    const isTF = sq.question.type === "true_false";
    const fullOptions = isTF
      ? [
          { key: "V", label: "Verdadeiro", value: "true" },
          { key: "F", label: "Falso", value: "false" }
        ]
      : (sq.question.options ?? []).map((o, i) => ({
          key: String(i + 1), label: o.text, value: o.id
        }));
    let removedValue = eliminatedOptionByQuestion.get(sq.questionInstanceId);
    if (!isTF && usedPowerQuestionIds.has(sq.questionInstanceId) && !removedValue) {
      const wrong = fullOptions.filter((option) => option.value !== sq.question.correctOptionId);
      removedValue = app.sync.hasLiveRoom
        ? activity.powerUses?.find((event) => event.playerId === player.playerId &&
            event.questionInstanceId === sq.questionInstanceId)?.removedOptionId
        : wrong[Math.floor(Math.random() * wrong.length)]?.value;
      if (removedValue) eliminatedOptionByQuestion.set(sq.questionInstanceId, removedValue);
    }
    const options = isTF
      ? fullOptions
      : fullOptions.filter((option) => option.value !== removedValue)
        .map((option, index) => ({ ...option, key: String(index + 1) }));
    currentQuestionOptions = options;
    renderPowerControl(isTF, sq.questionInstanceId);

    const buttons = currentQuestionOptions.map((o) =>
      el("button", {
        class: "option-btn", "data-value": o.value,
        onclick: () => select(o.value)
      }, [
        el("span", { class: "key-hint" }, [o.key]),
        o.label
      ])
    );
    optionsGrid.replaceChildren(...buttons);

    const activateQuestion = (estimatedNetworkDelayMs: number, serverRemainingMs?: number | null) => {
      if (!active || renderToken !== questionReadyToken || engine.phase !== "question_active" ||
          engine.currentQuestion?.questionInstanceId !== sq.questionInstanceId) return;
      buttons.forEach((button) => { button.disabled = false; });
      renderPowerControl(isTF, sq.questionInstanceId);
      feedbackBanner.replaceChildren();
      feedbackBanner.className = "feedback-banner";
      // O servidor já iniciou a contagem ao confirmar question.ready. Compensa
      // metade do RTT para o cronômetro visível acompanhar o prazo autoritativo.
      const networkAllowanceMs = Math.floor(Math.max(0, estimatedNetworkDelayMs) / 2);
      const initialElapsedMs = typeof serverRemainingMs === "number" && Number.isFinite(serverRemainingMs)
        ? round.timeLimitMs - Math.max(0, serverRemainingMs - networkAllowanceMs)
        : networkAllowanceMs;
      timer.start(() => onTimeout(), initialElapsedMs);
      startTimerUI(round.timeLimitMs);
      currentKeyHandler = (key: string) => {
        if (isTF && (key === "v" || key === "f")) { select(key === "v" ? "true" : "false"); return true; }
        if (!isTF && /^[1-4]$/.test(key)) {
          const opt = currentQuestionOptions[Number(key) - 1];
          if (opt) { select(opt.value); return true; }
        }
        return false;
      };
    };

    if (app.sync.hasLiveRoom && app.sync.markQuestionReady) {
      buttons.forEach((button) => { button.disabled = true; });
      powerButton.disabled = true;
      feedbackBanner.className = "feedback-banner syncing";
      feedbackBanner.replaceChildren("A confirmar a pergunta com a sala…");
      const requestReady = (attempt = 0) => {
        const requestStartedAt = performance.now();
        void app.sync.markQuestionReady!(manifest.matchId, player, sq.questionInstanceId)
          .then((remainingMs) => activateQuestion(performance.now() - requestStartedAt, remainingMs))
          .catch((error: unknown) => {
            if (renderToken !== questionReadyToken || !active) return;
            const message = (error as Error).message || "";
            if (message.includes("ainda não confirmou o início") && attempt < 30) {
              readyRetryTimer = setTimeout(() => {
                if (active && renderToken === questionReadyToken) requestReady(attempt + 1);
              }, 100);
              return;
            }
            connection.markError();
            feedbackBanner.className = "feedback-banner bad";
            feedbackBanner.replaceChildren("Sem ligação à sala. A tentar reconectar para iniciar o cronómetro.");
            toast(message || "Não foi possível iniciar esta pergunta na sala.");
          });
      };
      requestReady();
    } else {
      activateQuestion(0);
    }
  }

  let currentKeyHandler: ((key: string) => boolean) | null = null;
  const keyListener = (ev: KeyboardEvent) => {
    if (engine.phase !== "question_active") {
      if ((ev.key === "Enter" || ev.key === " ") && nextBtn.style.display !== "none") {
        ev.preventDefault();
        advance();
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
      correct ? "Acertaste! A sala já está a confirmar a ordem…"
              : `Quase! A resposta certa era: ${correctAnswerText()}.`
    );
    const sq = engine.currentQuestion!;
    explanation.replaceChildren(sq.question.explanation);
    nextBtn.style.display = "";
    nextBtn.disabled = true;
    void persistResult().then((nextQuestionInMs) => {
      nextBtn.disabled = false;
      scheduleAutomaticAdvance(nextQuestionInMs);
      if (!correct || !active) return;
      const currentRound = snapshot.rounds[engine.currentRoundIndex];
      const points = computeQuestionOutcome(
        sq.questionInstanceId, sq, latestResults, currentRound?.timeLimitMs ?? 60_000
      ).pointsByPlayer[player.playerId] ?? 0;
      feedbackBanner.classList.add("score-pop");
      feedbackBanner.replaceChildren(`Acertaste! +${points} pontos nesta pergunta.`);
      app.particles.burst(window.innerWidth / 2, window.innerHeight * 0.38, "#b8ed43", 18);
    }).catch((error: unknown) => void reconcileRejectedAnswer(error, sq.questionInstanceId));
  }

  async function reconcileRejectedAnswer(error: unknown, attemptedQuestionId: string) {
    connection.markError();
    const code = error && typeof error === "object" && "code" in error
      ? String((error as { code?: unknown }).code ?? "") : "";
    pendingAnswerQuestionId = attemptedQuestionId;
    nextBtn.disabled = true;
    feedbackBanner.className = "feedback-banner bad";
    feedbackBanner.replaceChildren("A confirmar a resposta com a sala…");
    app.sync.retryLiveRoom(manifest.matchId, player);
    let current: MatchActivityState;
    try {
      current = await app.sync.loadMatchActivity(manifest.matchId, player);
    } catch {
      if (pendingAnswerQuestionId === attemptedQuestionId) {
        connection.markError();
        app.sync.retryLiveRoom(manifest.matchId, player);
      }
      return;
    }
    if (pendingAnswerQuestionId !== attemptedQuestionId) return;
    const authoritative = current.liveResults?.find((result) => result.playerId === player.playerId);
    const confirmed = authoritative ?? latestLocalResult;
    const accepted = confirmed?.answers.some((answer) => answer.questionInstanceId === attemptedQuestionId);
    if (accepted && confirmed) {
      await applyAcceptedAnswerRecovery(attemptedQuestionId, confirmed);
      return;
    }
    pendingAnswerQuestionId = null;
    if (confirmed) {
      latestLocalResult = confirmed;
      revision = confirmed.revision;
      latestResults = [...latestResults.filter((result) => result.playerId !== player.playerId), confirmed];
      await saveLocalResult(app.cache, confirmed);
    }
    const seed: ResultFile = confirmed ?? {
      schemaVersion: "1.0.0", matchId: manifest.matchId, playerId: player.playerId,
      revision: 0, currentRound: (manifest.activeRoundIndex ?? 0) + 1, status: "playing",
      answers: [], updatedAtIso: new Date().toISOString()
    };
    engine.restoreFromResult(seed);
    updateHeader();
    if (engine.currentQuestion) {
      engine.beginQuestion();
      if (code === "answer-time-expired" && engine.currentQuestion?.questionInstanceId === attemptedQuestionId) {
        onTimeout();
      } else {
        renderQuestion();
        toast(code === "answer-time-expired"
          ? "A sala encerrou o tempo; a pergunta foi sincronizada."
          : "A resposta não foi confirmada. A pergunta voltou ao estado da sala; tenta novamente.");
      }
      return;
    }
    if (engine.currentRoundIndex < engine.totalRounds - 1) void showRoundSummary();
    else void finishMatch();
  }

  async function applyAcceptedAnswerRecovery(questionId: string, confirmed: ResultFile) {
    if (pendingAnswerQuestionId !== questionId) return;
    pendingAnswerQuestionId = null;
    latestLocalResult = confirmed;
    revision = confirmed.revision;
    latestResults = mergeResults(latestResults, [confirmed]);
    await saveLocalResult(app.cache, confirmed);
    engine.restoreFromResult(confirmed);
    updateHeader();
    if (engine.currentQuestion) {
      engine.beginQuestion();
      renderQuestion();
    } else if (engine.currentRoundIndex < engine.totalRounds - 1) {
      void showRoundSummary();
    } else {
      void finishMatch();
    }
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
    nextBtn.disabled = true;
    void persistResult().then((nextQuestionInMs) => {
      nextBtn.disabled = false;
      scheduleAutomaticAdvance(nextQuestionInMs);
    })
      .catch((error: unknown) => void reconcileRejectedAnswer(error, sq.questionInstanceId));
  }

  function scheduleAutomaticAdvance(delayMs: number | null) {
    if (autoAdvanceTimer !== null) clearTimeout(autoAdvanceTimer);
    autoAdvanceTimer = null;
    const round = snapshot.rounds[engine.currentRoundIndex];
    if (!app.sync.hasLiveRoom || delayMs == null || !Number.isFinite(delayMs) || !round ||
        engine.currentQuestionIndex >= round.questions.length - 1) return;
    const deadline = performance.now() + Math.max(0, delayMs);
    const tick = () => {
      if (!active || engine.phase !== "question_feedback") { autoAdvanceTimer = null; return; }
      const remaining = Math.max(0, deadline - performance.now());
      if (remaining <= 0) {
        autoAdvanceTimer = null;
        advance();
        return;
      }
      nextBtn.replaceChildren(
        `Próxima pergunta · ${Math.ceil(remaining / 1000)} s`,
        el("span", { class: "button-arrow", "aria-hidden": "true" }, ["↗"])
      );
      autoAdvanceTimer = setTimeout(tick, Math.min(1_000, remaining));
    };
    tick();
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
    if (nextBtn.disabled) return;
    if (autoAdvanceTimer !== null) clearTimeout(autoAdvanceTimer);
    autoAdvanceTimer = null;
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
    const { roundVoteScreen } = await import("./round-vote.js");
    await app.navigate((r, a) => void roundVoteScreen(r, a, manifest, snapshot, engine.currentRoundIndex));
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
    if (readyRetryTimer !== null) clearTimeout(readyRetryTimer);
    if (autoAdvanceTimer !== null) clearTimeout(autoAdvanceTimer);
    cancelStartCountdown?.();
    unsubscribeResults?.();
    unsubscribeActivity?.();
    connection.destroy();
  };
  app.registerScreenCleanup(cleanup);

  mainColumn.append(questionCard, questionControls, optionsGrid, feedbackBanner, explanation,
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
    adoptServerPowerState(next);
    if (next.liveResults?.length) {
      latestResults = mergeResults(latestResults, next.liveResults, latestLocalResult ? [latestLocalResult] : []);
      renderScoreboard(latestResults);
      const pendingQuestionId = pendingAnswerQuestionId;
      const authoritative = next.liveResults.find((result) => result.playerId === player.playerId);
      if (pendingQuestionId && authoritative?.answers.some((answer) => answer.questionInstanceId === pendingQuestionId)) {
        void applyAcceptedAnswerRecovery(pendingQuestionId, authoritative);
      }
    }
    renderMatchActivity(next);
    connection.markConnected();
  }

  function adoptServerPowerState(next: MatchActivityState) {
    const authoritative = next.liveResults?.find((result) => result.playerId === player.playerId);
    if (!authoritative) return;
    localPowerCharges = Math.max(0, Math.min(3, authoritative.powerCharges ?? 0));
    powerAwardedRounds.clear();
    for (const round of authoritative.powerAwardedRounds ?? []) powerAwardedRounds.add(round);
    for (const event of next.powerUses ?? []) {
      if (event.playerId === player.playerId) {
        usedPowerQuestionIds.add(event.questionInstanceId);
        if (event.removedOptionId) eliminatedOptionByQuestion.set(event.questionInstanceId, event.removedOptionId);
      }
    }
    const updatedLocal = {
      ...(latestLocalResult ?? authoritative),
      powerCharges: localPowerCharges,
      powerAwardedRounds: [...powerAwardedRounds],
      usedPowerQuestionIds: [...usedPowerQuestionIds]
    };
    if (!latestLocalResult ||
        latestLocalResult.powerCharges !== updatedLocal.powerCharges ||
        JSON.stringify(latestLocalResult.powerAwardedRounds ?? []) !== JSON.stringify(updatedLocal.powerAwardedRounds) ||
        JSON.stringify(latestLocalResult.usedPowerQuestionIds ?? []) !== JSON.stringify(updatedLocal.usedPowerQuestionIds)) {
      latestLocalResult = updatedLocal;
      void saveLocalResult(app.cache, updatedLocal);
      if (engine.currentQuestion) renderPowerControl(
        engine.currentQuestion.question.type === "true_false", engine.currentQuestion.questionInstanceId
      );
    }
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
        if (engine.phase === "question_active" && optionsGrid.querySelector(".option-btn:disabled")) {
          void renderQuestion();
        }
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
