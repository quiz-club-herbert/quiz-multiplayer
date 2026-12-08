import type { App } from "../app.js";
import { countdownUntil, el, toast } from "../components/ui.js";
import { buildSnapshot } from "../core/question-engine.js";
import {
  categoryVoteWeight, chooseWinningCategory, computeWeightedCategoryTally, selectCategoryOptions,
  type VoteOption
} from "../core/category-voting.js";
import { computeRanking } from "../core/scoring-engine.js";
import { packsToMap } from "../repositories/questions.js";
import { loadLocalResult, saveLocalResult } from "../repositories/results.js";
import type { CategoryVote, MatchActivityState, MatchManifest, ResultFile, Snapshot } from "../types/index.js";

export interface RoundCategoryChoice extends VoteOption {
  packIds: string[];
  questionCount: number;
}

const VOTE_WINDOW_MS = 20_000;
const FALLBACK_REFRESH_MS = 5_000;

function categoryLabel(value: string): string {
  return value.replace(/[._-]+/g, " ").replace(/\b\p{L}/gu, (letter) => letter.toLocaleUpperCase());
}

export function eligibleCategories(
  app: App,
  manifest: MatchManifest,
  snapshot: Snapshot,
  roundIndex: number
): RoundCategoryChoice[] {
  const catalog = app.catalog?.valid ?? [];
  if (!catalog.length) return [];
  const round = manifest.rounds[roundIndex];
  if (!round) return [];
  const grouped = new Map<string, RoundCategoryChoice>();
  for (const { pack } of catalog) {
    const id = pack.category.trim() || pack.packId;
    const choice = grouped.get(id) ?? { id, label: categoryLabel(id), packIds: [], questionCount: 0 };
    choice.packIds.push(pack.packId);
    choice.questionCount += pack.questions.length;
    grouped.set(id, choice);
  }
  const packsById = packsToMap(catalog);
  const choices = [...grouped.values()].flatMap((choice) => {
    try {
      const selectedRound = { ...round, theme: { packIds: [...choice.packIds].sort() } };
      const candidate = buildSnapshot({ matchId: manifest.matchId, rounds: [selectedRound], packsById });
      if (candidate.rounds[0]!.questions.length !== round.quantity) return [];
      return [{ ...choice, packIds: [...choice.packIds].sort() }];
    } catch { return []; }
  }).filter((choice) => choice.questionCount >= round.quantity)
    .sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));

  const allPackIds = [...packsById.keys()].sort();
  const combinedKey = allPackIds.join("\u0000");
  if (choices.length < 3 && allPackIds.length > 1 &&
      !choices.some((choice) => choice.packIds.join("\u0000") === combinedKey)) {
    const mixedChoice: RoundCategoryChoice = {
      id: "mix_surpresa",
      label: "Mistura surpresa",
      packIds: allPackIds,
      questionCount: allPackIds.reduce((total, packId) => total + (packsById.get(packId)?.questions.length ?? 0), 0)
    };
    try {
      const selectedRound = { ...round, theme: { packIds: allPackIds } };
      const candidate = buildSnapshot({ matchId: manifest.matchId, rounds: [selectedRound], packsById });
      if (candidate.rounds[0]!.questions.length === round.quantity) choices.push(mixedChoice);
    } catch { /* uma combinação insuficiente não entra na votação */ }
  }
  return choices.sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
}

function mergeResults(...groups: ResultFile[][]): ResultFile[] {
  const byPlayer = new Map<string, ResultFile>();
  for (const result of groups.flat()) {
    const old = byPlayer.get(result.playerId);
    if (!old || result.revision > old.revision ||
        (result.revision === old.revision && result.updatedAtIso >= old.updatedAtIso)) {
      const oldAnswers = new Map((old?.answers ?? []).map((answer) => [answer.questionInstanceId, answer]));
      byPlayer.set(result.playerId, {
        ...result,
        answers: result.answers.map((answer) => ({
          ...answer, responseOrder: answer.responseOrder ?? oldAnswers.get(answer.questionInstanceId)?.responseOrder
        }))
      });
    }
  }
  return [...byPlayer.values()];
}

/** Shared category vote and round handoff, hosted by the player who created the match. */
export async function roundVoteScreen(
  root: HTMLElement,
  app: App,
  initialManifest: MatchManifest,
  initialSnapshot: Snapshot,
  finishedRoundIndex: number
) {
  if (!app.player) { toast("Entra no teu perfil antes de continuar."); return; }
  const player = app.player;
  let manifest = initialManifest;
  const snapshot = initialSnapshot;
  const targetRoundIndex = finishedRoundIndex + 1;
  const nextRound = manifest.rounds[targetRoundIndex];
  if (!nextRound || nextRound.roundId === manifest.tiebreakerRoundId) {
    const { resultsScreen } = await import("./results.js");
    await app.navigate((r, a) => void resultsScreen(r, a, manifest.matchId));
    return;
  }
  const voteRoundNumber = targetRoundIndex + 1;
  const isHost = player.playerId === manifest.createdBy;
  const catalog = app.catalog?.valid ?? [];
  const packsById = packsToMap(catalog);
  const allChoices = eligibleCategories(app, manifest, snapshot, targetRoundIndex);
  const choices = selectCategoryOptions(allChoices, `${manifest.matchId}:round_${String(voteRoundNumber).padStart(2, "0")}`);
  let activity: MatchActivityState = { votes: [], messages: [], reactions: [], powerUses: [] };
  let results: ResultFile[] = [];
  let active = true;
  let advancing = false;
  let voteWindowExpired = false;
  let awardingPower = false;
  let unsubscribeActivity: (() => void) | null = null;
  let unsubscribeManifest: (() => void) | null = null;
  let countdownCancel: (() => void) | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let voteTimer: ReturnType<typeof setInterval> | null = null;
  const deadline = Date.now() + VOTE_WINDOW_MS;

  const choiceGrid = el("div", { class: "round-vote-grid", "aria-live": "polite" });
  const stateLine = el("p", { class: "muted round-vote-status", role: "status", "aria-live": "polite" });
  const roundWinnerLine = el("p", { class: "round-winner-callout", role: "status" });
  const countdown = el("strong", { class: "round-vote-countdown" }, ["20"]);
  const weight = el("span", { class: "round-vote-weight" }, ["O teu voto vale 1"]);
  const nextButton = isHost ? el("button", {
    class: "play-button round-vote-next", type: "button", disabled: true,
    onclick: () => void finishVote()
  }, ["Encerrar votação e avançar →"]) : null;
  const shell = el("section", { class: "game-shell round-vote-shell" }, [
    el("div", { class: "round-vote-hero" }, [
      el("p", { class: "eyebrow" }, ["INTERVALO RÁPIDO"]),
      el("h1", {}, [`Quem escolhe a Rodada ${voteRoundNumber}?`]),
      el("p", { class: "muted" }, ["Três temas. Um voto. E a próxima disputa já vem a caminho."])
    ]),
    el("section", { class: "card round-vote-card" }, [
      el("div", { class: "round-vote-meta" }, [
        weight,
        el("span", { class: "muted" }, ["Tempo de votação"]),
        countdown,
        el("span", { class: "muted" }, ["s"])
      ]),
      roundWinnerLine,
      choiceGrid,
      stateLine,
      nextButton
    ])
  ]);
  root.append(shell);

  function currentVotes(): CategoryVote[] {
    return activity.votes.filter((vote) => vote.roundIndex === voteRoundNumber);
  }

  function currentRanking() {
    return computeRanking({
      snapshot,
      results,
      roster: manifest.roster,
      maxRoundReached: finishedRoundIndex + 1
    });
  }

  function tally() {
    return computeWeightedCategoryTally(choices, currentVotes(), currentRanking());
  }

  function renderRoundWinner() {
    const round = snapshot.rounds[finishedRoundIndex];
    if (!round) { roundWinnerLine.textContent = ""; return; }
    if (!roundCompleteForEveryPlayer()) {
      roundWinnerLine.textContent = "A aguardar todos terminarem para fechar a rodada.";
      roundWinnerLine.classList.remove("has-winner");
      return;
    }
    const ranking = computeRanking({
      snapshot: { ...snapshot, rounds: [round] }, results, roster: manifest.roster,
      maxRoundReached: Math.max(finishedRoundIndex + 1, ...results.map((result) => result.currentRound))
    });
    const winners = ranking.filter((entry) => entry.roundWins > 0);
    if (winners.length === 0) {
      roundWinnerLine.textContent = "Ninguém marcou ponto completo nesta rodada.";
      roundWinnerLine.classList.remove("has-winner");
      return;
    }
    const names = winners.map((entry) =>
      manifest.roster.find((member) => member.playerId === entry.playerId)?.displayName ?? entry.playerId
    );
    roundWinnerLine.textContent = `🏆 ${names.join(" e ")} ${winners.length === 1 ? "vence" : "empatam"} a rodada: +1 ponto completo.`;
    roundWinnerLine.classList.add("has-winner");
  }

  function renderChoices() {
    const standings = currentRanking();
    const myVote = currentVotes().find((vote) => vote.playerId === player.playerId)?.categoryId;
    const multiplier = categoryVoteWeight(player.playerId, standings);
    weight.textContent = multiplier === 1 ? "O teu voto vale 1" : `Estás em último: o teu voto vale ×${multiplier}`;
    const votes = tally();
    if (choices.length === 0) {
      choiceGrid.replaceChildren(el("p", { class: "error-text" }, ["Não há temas com perguntas suficientes para a próxima rodada."]));
    } else {
      const currentButtons = [...choiceGrid.querySelectorAll<HTMLButtonElement>(".round-vote-choice")];
      const stableOptions = currentButtons.length === choices.length &&
        choices.every((choice, index) => currentButtons[index]?.dataset.category === choice.id);
      if (!stableOptions) {
        choiceGrid.replaceChildren(...choices.map((choice, index) => el("button", {
          class: `round-vote-choice${myVote === choice.id ? " is-selected" : ""}`,
          type: "button", "data-category": choice.id, "aria-pressed": String(myVote === choice.id),
          style: `--choice-index:${index}`,
          onclick: () => void castVote(choice.id)
        }, [
          el("span", { class: "round-vote-choice-icon", "aria-hidden": "true" }, [index === 0 ? "✦" : index === 1 ? "◈" : "✧"]),
          el("span", { class: "round-vote-choice-copy" }, [
            el("strong", {}, [choice.label]),
            el("small", {}, [`${choice.questionCount} perguntas disponíveis`])
          ]),
          el("span", { class: "round-vote-count" }, [`${votes.get(choice.id) ?? 0} votos`])
        ])));
      } else {
        choices.forEach((choice, index) => {
          const button = currentButtons[index]!;
          const selected = myVote === choice.id;
          button.classList.toggle("is-selected", selected);
          button.setAttribute("aria-pressed", String(selected));
          const count = button.querySelector<HTMLElement>(".round-vote-count");
          if (count) count.textContent = `${votes.get(choice.id) ?? 0} votos`;
        });
      }
    }
    const allVoted = manifest.roster.every((member) => currentVotes().some((vote) => vote.playerId === member.playerId));
    stateLine.textContent = isHost
      ? allVoted ? roundCompleteForEveryPlayer()
        ? "Todos votaram e terminaram. A próxima rodada está pronta."
        : voteWindowExpired ? "Votos recebidos. A aguardar quem ainda está a responder…"
          : "Todos votaram. A aguardar quem ainda está a responder…"
        : voteWindowExpired
          ? `Tempo recomendado terminado. A votação continua aberta · ${currentVotes().length}/${manifest.roster.length}`
          : `A aguardar os votos dos amigos · ${currentVotes().length}/${manifest.roster.length}`
      : "A aguardar o anfitrião publicar o tema escolhido…";
    if (nextButton) {
      const allVoted = manifest.roster.every((member) => currentVotes().some((vote) => vote.playerId === member.playerId));
      nextButton.disabled = choices.length === 0 || !allVoted || !roundCompleteForEveryPlayer();
    }
    renderRoundWinner();
  }

  function roundCompleteForEveryPlayer(): boolean {
    const questionIds = new Set(snapshot.rounds[finishedRoundIndex]?.questions.map((question) => question.questionInstanceId) ?? []);
    if (questionIds.size === 0) return false;
    return manifest.roster.every((member) => {
      const result = results.find((entry) => entry.playerId === member.playerId);
      const terminal = new Set(result?.answers.map((answer) => answer.questionInstanceId) ?? []);
      return [...questionIds].every((questionId) => terminal.has(questionId));
    });
  }

  async function castVote(categoryId: string) {
    if (!choices.some((choice) => choice.id === categoryId) || !navigator.onLine) {
      if (!navigator.onLine) toast("Sem ligação. Reconecta-te e vota novamente quando a ligação regressar.");
      return;
    }
    const oldVotes = activity.votes;
    const selected = choices.find((choice) => choice.id === categoryId)!;
    activity.votes = [
      ...activity.votes.filter((vote) => vote.playerId !== player.playerId || vote.roundIndex !== voteRoundNumber),
      { playerId: player.playerId, displayName: player.displayName, categoryId,
        roundIndex: voteRoundNumber, updatedAtIso: new Date().toISOString() }
    ];
    renderChoices();
    try {
      await app.sync.voteCategory(manifest.matchId, player, categoryId, voteRoundNumber,
        choices.map(({ id, label, packIds }) => ({ id, label, packIds })));
      app.sfx.click();
      app.particles.burst(window.innerWidth / 2, window.innerHeight * 0.45, "#b8ed43", 14);
      toast(`Voto em ${selected.label} registado.`);
    } catch (error) {
      activity.votes = oldVotes;
      renderChoices();
      toast((error as Error).message || "Não foi possível registrar o voto.");
    }
  }

  async function awardLastPlacePower() {
    if (app.sync.hasLiveRoom) return; // A sala calcula cargas no servidor após validar todas as respostas.
    if (!roundCompleteForEveryPlayer() || awardingPower) return;
    awardingPower = true;
    try {
      const own = await loadLocalResult(app.cache, manifest.matchId, player.playerId);
      if (!own || (own.powerAwardedRounds ?? []).includes(finishedRoundIndex + 1)) return;
      const standings = currentRanking();
      if (standings.length === 0) return;
      const lowest = Math.min(...standings.map((standing) => standing.points));
      const updated: ResultFile = {
        ...own,
        revision: own.revision + 1,
        powerCharges: Math.min(3, (own.powerCharges ?? 0) + (standings.find((entry) => entry.playerId === player.playerId)?.points === lowest ? 1 : 0)),
        powerAwardedRounds: [...new Set([...(own.powerAwardedRounds ?? []), finishedRoundIndex + 1])],
        updatedAtIso: new Date().toISOString()
      };
      await saveLocalResult(app.cache, updated);
      results = mergeResults(results, [updated]);
      if (app.sync.hasLiveRoom) {
        try {
          await app.sync.syncLiveResult(manifest.matchId, player, updated);
        } catch {
          toast("A carga ficou guardada neste dispositivo e será sincronizada quando a ligação regressar.");
        }
      }
      try {
        await app.sync.uploadResult(updated);
      } catch {
        toast("A carga ficou guardada neste dispositivo e será sincronizada quando a ligação regressar.");
      }
    } finally {
      awardingPower = false;
    }
  }

  function beginSharedStart(updated: MatchManifest) {
    if (countdownCancel || updated.activeRoundIndex !== targetRoundIndex) return;
    manifest = updated;
    const packIds = updated.rounds[targetRoundIndex]?.theme.packIds;
    const selected = choices.find((choice) => packIds !== "all" &&
      choice.packIds.length === packIds?.length && choice.packIds.every((packId) => packIds.includes(packId)));
    shell.classList.add("round-vote-winner");
    stateLine.textContent = selected
      ? `A próxima categoria é ${selected.label}! Preparando a rodada…`
      : "Tema escolhido! Preparando a rodada…";
    app.sfx.correct();
    app.particles.burst(window.innerWidth / 2, window.innerHeight * 0.42, "#b8ed43", 54);
    countdownCancel = countdownUntil(updated.startsAtIso ?? new Date().toISOString(), () => {
      void (async () => {
        const latest = await app.sync.loadMatch(updated.matchId);
        if (!latest || !active) return;
        const { gameScreen } = await import("./game.js");
        await app.navigate((r, a) => void gameScreen(r, a, latest.manifest, latest.snapshot));
      })();
    }, () => app.sfx.countdownBeep());
  }

  async function finishVote() {
    if (!isHost || advancing || choices.length === 0 || !navigator.onLine) return;
    const allVoted = manifest.roster.every((member) => currentVotes().some((vote) => vote.playerId === member.playerId));
    if (!allVoted || !roundCompleteForEveryPlayer()) return;
    advancing = true;
    const winningCategory = chooseWinningCategory(choices, tally());
    if (!winningCategory) { advancing = false; return; }
    if (nextButton) nextButton.disabled = true;
    stateLine.textContent = `A categoria ${winningCategory.label} venceu! Preparando as perguntas…`;
    try {
      await awardLastPlacePower();
      const rounds = manifest.rounds.map((round, index) => index === targetRoundIndex
        ? { ...round, theme: { packIds: [...winningCategory.packIds] } }
        : round);
      const selectedRound = rounds[targetRoundIndex]!;
      const nextRoundSnapshot = buildSnapshot({ matchId: manifest.matchId, rounds: [selectedRound], packsById });
      const nextSnapshot: Snapshot = {
        ...snapshot,
        rounds: snapshot.rounds.map((round, index) => index === targetRoundIndex
          ? nextRoundSnapshot.rounds[0]!
          : round)
      };
      const updated = await app.sync.advanceRound(
        manifest, rounds, nextSnapshot, targetRoundIndex, new Date(Date.now() + 3000).toISOString()
      );
      beginSharedStart(updated);
    } catch (error) {
      advancing = false;
      if (nextButton) nextButton.disabled = false;
      toast(`Não foi possível iniciar a próxima rodada: ${(error as Error).message}`);
    }
  }

  function acceptActivity(next: MatchActivityState) {
    activity = next;
    if (next.liveResults?.length) results = mergeResults(results, next.liveResults);
    renderChoices();
    if (!app.sync.hasLiveRoom && roundCompleteForEveryPlayer()) void awardLastPlacePower();
  }

  function acceptManifest(next: MatchManifest) {
    if (next.activeRoundIndex === targetRoundIndex && next.startsAtIso &&
        (next.snapshotHash !== initialManifest.snapshotHash || next.startsAtIso !== initialManifest.startsAtIso)) {
      beginSharedStart(next);
    }
  }

  async function refresh() {
    try {
      const [nextActivity, savedResults, loaded] = await Promise.all([
        app.sync.loadMatchActivity(manifest.matchId, player),
        app.sync.hasLiveRoom ? Promise.resolve([] as ResultFile[]) : app.sync.loadResults(manifest.matchId),
        unsubscribeManifest ? Promise.resolve(null) : app.sync.loadMatch(manifest.matchId)
      ]);
      if (!active) return;
      results = mergeResults(results, savedResults, nextActivity.liveResults ?? []);
      acceptActivity(nextActivity);
      if (loaded) acceptManifest(loaded.manifest);
    } catch { /* a ligação recupera no próximo ciclo ou pela subscrição */ }
  }

  app.registerScreenCleanup(() => {
    active = false;
    unsubscribeActivity?.();
    unsubscribeManifest?.();
    if (pollTimer !== null) clearInterval(pollTimer);
    if (voteTimer !== null) clearInterval(voteTimer);
    countdownCancel?.();
  });

  try {
    const [nextActivity, savedResults, ownResult] = await Promise.all([
      app.sync.loadMatchActivity(manifest.matchId, player),
      app.sync.hasLiveRoom ? Promise.resolve([] as ResultFile[]) : app.sync.loadResults(manifest.matchId),
      loadLocalResult(app.cache, manifest.matchId, player.playerId)
    ]);
    activity = nextActivity;
    results = mergeResults(savedResults, nextActivity.liveResults ?? [], ownResult ? [ownResult] : []);
    await awardLastPlacePower();
  } catch { toast("Não foi possível carregar todos os dados da rodada. A votação continua ativa."); }
  renderChoices();

  unsubscribeActivity = app.sync.subscribeMatchActivity(
    manifest.matchId, acceptActivity, () => undefined, player
  );
  unsubscribeManifest = app.sync.subscribeMatchManifest?.(manifest.matchId, acceptManifest, () => undefined) ?? null;
  pollTimer = setInterval(() => { if (!document.hidden) void refresh(); }, FALLBACK_REFRESH_MS);
  voteTimer = setInterval(() => {
    const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    countdown.textContent = String(seconds);
    if (!isHost || advancing) return;
    const allVoted = manifest.roster.every((member) => currentVotes().some((vote) => vote.playerId === member.playerId));
    if (allVoted && roundCompleteForEveryPlayer()) void finishVote();
    else if (Date.now() >= deadline && !voteWindowExpired) {
      voteWindowExpired = true;
      renderChoices();
    }
  }, 250);
}
