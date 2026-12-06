import type { App } from "../app.js";
import { el, countdownOverlay, toast } from "../components/ui.js";
import { GameEngine } from "../core/game-engine.js";
import { TimerEngine } from "../core/timer-engine.js";
import type { MatchManifest, ResultFile, Snapshot } from "../types/index.js";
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

  // Retomada: pula questões já resolvidas e posiciona na pendente.
  const startRound = engine.currentRoundIndex;
  const startQuestion = engine.currentQuestionIndex;

  const gameShell = el("section", { class: "game-shell" });
  const header = el("div", { class: "game-topline" });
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
  let uploading = false;

  function systemClockAdapter() {
    return { now: () => (typeof performance !== "undefined" ? performance.now() : Date.now()) };
  }

  function updateHeader() {
    const roundNo = engine.currentRoundIndex + 1;
    const round = snapshot.rounds[engine.currentRoundIndex];
    const qNo = Math.min(engine.currentQuestionIndex + 1, round?.questions.length ?? 0);
    header.replaceChildren(
      el("div", {}, [
        el("span", { class: "badge" }, [`Rodada ${roundNo}/${engine.totalRounds}`]),
        round ? el("span", { class: "badge gold", style: "margin-left:8px" },
          [round.mode === "lightning" ? "⚡ Relâmpago" : "Normal"]) : null,
        el("div", { class: "muted mt" }, [
          `Pergunta ${qNo} de ${round?.questions.length ?? 0}`])
      ]),
      timerBar
    );
  }

  async function persistResult(status?: ResultFile["status"]) {
    revision += 1;
    const result = engine.buildResult(player!.playerId, revision);
    if (status) result.status = status;
    await saveLocalResult(app.cache, result);
    // Fila: sobe quando possível; nunca bloqueia o cronômetro.
    uploading = true;
    try { await app.sync.uploadResult(result); }
    catch { toast("Sem conexão: resultado ficou na fila local e sobe na reconexão."); }
    finally { uploading = false; }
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
              : "Quase! A resposta certa está marcada acima."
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
    feedbackBanner.replaceChildren("⏰ Tempo esgotado");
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
    await persistResult();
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
    window.removeEventListener("keydown", keyListener);
    document.removeEventListener("visibilitychange", visibilityHandler);
    timer.stop();
    cancelAnimationFrame(rafId);
  };
  const origNavigate = app.navigate.bind(app);
  // Envolve navigate uma única vez para limpar listeners ao sair da tela.
  app.navigate = async (render) => { cleanup(); app.navigate = origNavigate; await origNavigate(render); };

  gameShell.append(header, questionCard, optionsGrid, feedbackBanner, explanation,
    el("div", { class: "next-question-wrap" }, [nextBtn]));
  root.append(gameShell);

  // Contagem regressiva cinematográfica antes da primeira questão
  countdownOverlay(() => {
    if (engine.phase === "idle" || engine.phase === "countdown") {
      engine.startCountdown();
      if (startRound >= 0 && (startQuestion > 0 || startRound > 0)) {
        // retomada: posiciona e renderiza direto
        updateHeader();
        renderQuestion();
      } else {
        engine.beginQuestion();
        renderQuestion();
      }
    }
  }, 3);
}
