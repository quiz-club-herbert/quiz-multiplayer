import type { App } from "../app.js";
import { avatarImage, el, toast } from "../components/ui.js";
import type { MatchManifest, QuestionPack, RoundConfig } from "../types/index.js";
import { buildSnapshot, snapshotHash } from "../core/question-engine.js";
import { packsToMap } from "../repositories/questions.js";
import { createManifest, newMatchId } from "../repositories/matches.js";
import { lobbyScreen } from "./lobby.js";

const MATCH_POLL_INTERVAL_MS = 10_000;
const SYNC_ERROR_TOAST_COOLDOWN_MS = 30_000;

function errorCode(error: Error): string | undefined {
  const code = (error as Error & { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function isNonRetryableSyncError(error: Error): boolean {
  const code = errorCode(error);
  if (code === "resource-exhausted" || code === "quota-exceeded" || code === "permission-denied") {
    return true;
  }
  const message = error.message.toLowerCase();
  return message.includes("cota gratuita do firebase spark") ||
    message.includes("firebase recusou esta operação");
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/** Tela de partidas abertas + criação + lobby. */
export async function matchesScreen(root: HTMLElement, app: App) {
  let hasRealtimeUpdates = false;
  let active = true;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let unsubscribe: (() => void) | null = null;
  let subscriptionReady = false;
  let pendingListenerError: Error | null = null;
  let listenerFailed = false;
  let fallbackMode = false;
  let retryAllowed = true;
  let lastSyncErrorToastAt = Number.NEGATIVE_INFINITY;
  let fallbackSetup: Promise<void> | null = null;

  function stopPolling() {
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function stopSubscription() {
    const stop = unsubscribe;
    unsubscribe = null;
    if (stop) {
      try { stop(); } catch { /* cleanup continues if the driver already stopped */ }
    }
  }

  function reportSyncError(message: string, terminal = false) {
    const now = Date.now();
    if (!terminal && now - lastSyncErrorToastAt < SYNC_ERROR_TOAST_COOLDOWN_MS) return;
    lastSyncErrorToastAt = now;
    toast(message);
  }

  app.registerScreenCleanup(() => {
    active = false;
    stopPolling();
    stopSubscription();
  });

  root.append(el("header", { class: "page-heading" }, [
    el("div", {}, [
      el("p", { class: "eyebrow" }, ["ESCOLHE O TEU PRÓXIMO DESAFIO"]),
      el("h1", { class: "logo" }, ["Partidas"])
    ]),
    el("button", {
      class: "text-button",
      onclick: () => void app.navigate(async (r, a) => void homeScreenLazy(r, a))
    }, ["← Início"])
  ]));

  const catalog = await app.refreshCatalog();
  if (!active) return;
  if (catalog.invalid.length > 0) {
    root.append(el("div", { class: "card" }, [
      el("h2", {}, [`⚠️ ${catalog.invalid.length} arquivo(s) de perguntas inválido(s)`]),
      ...catalog.invalid.slice(0, 5).map((i) => el("p", { class: "muted" }, [i.file, ": ", i.errors[0] ?? ""])),
      el("p", { class: "muted" }, ["Veja a tela de Administração para o diagnóstico completo."])
    ]));
  }
  if (catalog.conflicts.length > 0) {
    root.append(el("div", { class: "card" }, [
      el("h2", {}, ["🚨 Conflitos de packId"]),
      ...catalog.conflicts.map((c) => el("p", { class: "error-text" }, [c]))
    ]));
  }

  // ---- Criar partida ----
  root.append(createMatchCard(app, catalog.valid.map((c) => c.pack)));

  // ---- Lista de partidas ----
  const listCard = el("section", { class: "card open-matches-card" }, [
    el("div", { class: "section-heading" }, [
      el("div", {}, [
        el("p", { class: "eyebrow" }, ["ENCONTROS"]),
        el("h2", {}, ["Partidas abertas"])
      ]),
      el("span", { class: "badge" }, ["Ao vivo"])
    ])
  ]);
  const listWrap = el("div", { class: "mt", style: "display:flex;flex-direction:column;gap:10px" });
  listCard.append(listWrap);
  root.append(listCard);

  function renderMatches(matches: MatchManifest[]) {
    if (!active) return;
    if (matches.length === 0) {
      listWrap.replaceChildren(el("div", { class: "empty-state" }, [
        el("span", { class: "empty-state-icon", "aria-hidden": "true" }, ["✦"]),
        el("strong", {}, ["Ainda está calmo por aqui."]),
        el("span", { class: "muted" }, ["Publica uma partida e chama a tua gente."])
      ]));
      return;
    }
    listWrap.replaceChildren(...matches.map((m) => matchRow(app, m)));
  }

  async function refreshList() {
    if (!active || !retryAllowed) return;
    try {
      const matches = await app.sync.listOpenMatches();
      if (active && retryAllowed) renderMatches(matches);
    } catch (error) {
      if (!active) return;
      const failure = asError(error);
      const terminal = isNonRetryableSyncError(failure);
      reportSyncError(`Não foi possível carregar partidas: ${failure.message}`, terminal);
      if (terminal) {
        retryAllowed = false;
        listenerFailed = true;
        stopPolling();
        stopSubscription();
      }
    }
  }

  function startPollingFallback(): Promise<void> {
    if (!active || !retryAllowed || fallbackMode) return Promise.resolve();
    fallbackMode = true;
    hasRealtimeUpdates = false;
    return refreshList().then(() => {
      if (active && retryAllowed && pollTimer === null) {
        pollTimer = setInterval(() => void refreshList(), MATCH_POLL_INTERVAL_MS);
      }
    });
  }

  function handleListenerError(error: Error) {
    if (!active || listenerFailed) return;
    const failure = asError(error);
    if (!subscriptionReady) {
      pendingListenerError = failure;
      return;
    }

    listenerFailed = true;
    hasRealtimeUpdates = false;
    stopSubscription();
    const terminal = isNonRetryableSyncError(failure);
    reportSyncError(`A sincronização ao vivo falhou: ${failure.message}`, terminal);
    if (terminal) {
      retryAllowed = false;
      stopPolling();
      return;
    }
    fallbackSetup = startPollingFallback();
  }

  function matchRow(app: App, m: MatchManifest): HTMLElement {
    const inRoster = app.player ? m.roster.some((r) => r.playerId === app.player!.playerId) : false;
    const visiblePlayers = m.roster.slice(0, 3);
    return el("article", { class: "match-list-item" }, [
      el("div", { class: "match-avatar-stack", "aria-label": `${m.roster.length} participantes` }, [
        ...visiblePlayers.map((member) => avatarImage(member.avatarId, "match-avatar")),
        m.roster.length > 3 ? el("span", { class: "match-avatar-more" }, [`+${m.roster.length - 3}`]) : null
      ]),
      el("div", { class: "match-list-copy" }, [
        el("strong", { class: "match-title" }, [m.title]),
        el("div", { class: "match-meta" }, [
          `${m.matchType === "teams" ? "Equipes" : "Individual"} · ${m.rounds.length} rodada(s) · ${m.roster.length} jogador(es)`
        ])
      ]),
      el("span", { class: `match-status${m.status === "open" ? " is-open" : ""}` }, [
      m.status === "open" ? "Sala aberta" : "A decorrer"
      ]),
      inRoster
        ? el("button", {
            class: "play-button compact-button",
            onclick: async () => {
              const loaded = await app.sync.loadMatch(m.matchId);
              if (!loaded) { toast("Partida indisponível."); return; }
              await app.navigate((r, a) => void lobbyScreen(r, a, loaded.manifest, loaded.snapshot));
            }
          }, ["▶ Abrir sala"])
        : el("button", {
            class: "secondary-button compact-button",
            disabled: m.status !== "open",
            onclick: async () => {
              if (!app.player) return;
              try {
                await app.sync.joinMatch(m, app.player);
                const loaded = await app.sync.loadMatch(m.matchId);
                if (!loaded) { toast("A sala não está mais disponível."); return; }
                toast("Entraste na sala!");
                await app.navigate((r, a) => void lobbyScreen(r, a, loaded.manifest, loaded.snapshot));
              } catch (e) { toast(`Erro: ${(e as Error).message}`); }
            }
          }, ["Entrar na sala"])
    ]);
  }

  unsubscribe = app.sync.subscribeOpenMatches(
    (matches) => {
      if (!listenerFailed) renderMatches(matches);
    },
    handleListenerError
  );
  subscriptionReady = true;
  hasRealtimeUpdates = unsubscribe !== null;
  if (pendingListenerError) {
    const failure = pendingListenerError;
    pendingListenerError = null;
    handleListenerError(failure);
    if (fallbackSetup) await fallbackSetup;
  } else if (!unsubscribe) {
    await startPollingFallback();
  }
}

async function homeScreenLazy(root: HTMLElement, app: App) {
  const { homeScreen } = await import("./home.js");
  await homeScreen(root, app);
}

function createMatchCard(app: App, packs: QuestionPack[]): HTMLElement {
  const card = el("div", { class: "card" });
  card.classList.add("match-form-card");
  card.append(el("div", { class: "section-heading" }, [
    el("div", {}, [
      el("p", { class: "eyebrow" }, ["ANFITRIÃO DESTA RODADA"]),
      el("h2", {}, ["Criar partida"])
    ]),
    el("span", { class: "create-mark", "aria-hidden": "true" }, ["+"])
  ]));

  if (packs.length === 0) {
    card.append(el("p", { class: "error-text" }, ["Nenhum pacote de perguntas válido disponível."]));
    return card;
  }

  const titleInput = el("input", { type: "text", value: "Partida dos amigos", maxlength: "120" });
  const typeSelect = el("select", {}, [
    el("option", { value: "individual" }, ["Individual"]),
    el("option", { value: "teams" }, ["Equipes"])
  ]);
  const roundsWrap = el("div", { style: "display:flex;flex-direction:column;gap:14px;margin-top:12px" });
  const summary = el("p", { class: "muted mt" }, [""]);
  const rounds: RoundConfig[] = [];

  function matchRounds(): RoundConfig[] {
    const configured = rounds.map((round, index) => ({
      ...round,
      roundId: `round_${String(index + 1).padStart(2, "0")}`,
      theme: { packIds: round.theme.packIds === "all" ? "all" as const : [...round.theme.packIds] }
    }));
    configured.push({
      roundId: `round_${String(configured.length + 1).padStart(2, "0")}`,
      theme: { packIds: "all" },
      type: "mixed",
      mode: "normal",
      difficulty: "mixed",
      quantity: 3,
      timeLimitMs: 5000
    });
    return configured;
  }

  function packOptions(): HTMLOptionElement[] {
    return [
      el("option", { value: "all" }, ["Todos os temas"]),
      ...packs.map((p) => el("option", { value: p.packId }, [p.title]))
    ];
  }

  function makeRoundRow(index: number): HTMLElement {
    const round: RoundConfig = {
      roundId: `round_${String(rounds.length + 1).padStart(2, "0")}`,
      theme: { packIds: "all" },
      type: "mixed",
      mode: "normal",
      difficulty: "mixed",
      quantity: 10,
      timeLimitMs: 15000
    };
    rounds.push(round);

    const themeSel = el("select", { onchange: () => {
      round.theme.packIds = themeSel.value === "all" ? "all" : [themeSel.value];
      updateSummary();
    } }, packOptions());

    const typeSel = el("select", { onchange: () => { round.type = typeSel.value as any; updateSummary(); } }, [
      el("option", { value: "mixed" }, ["Misto"]),
      el("option", { value: "multiple_choice" }, ["Múltipla escolha"]),
      el("option", { value: "true_false" }, ["Verdadeiro/Falso"])
    ]);
    const modeSel = el("select", { onchange: () => {
      round.mode = modeSel.value as any;
      round.timeLimitMs = round.mode === "lightning" ? 7000 : 15000;
      timeInput.value = String(round.timeLimitMs / 1000);
      updateSummary();
    } }, [
      el("option", { value: "normal" }, ["Normal"]),
      el("option", { value: "lightning" }, ["Relâmpago"])
    ]);
    const diffSel = el("select", { onchange: () => {
      round.difficulty = diffSel.value === "mixed" ? "mixed" : diffSel.value === "progressive" ? "progressive" : Number(diffSel.value);
      updateSummary();
    } }, [
      el("option", { value: "mixed" }, ["Mista"]),
      el("option", { value: "progressive" }, ["Progressiva"]),
      ...[1, 2, 3, 4, 5].map((d) => el("option", { value: String(d) }, [`Nível ${d}`]))
    ]);
    const qtyInput = el("input", { type: "number", min: "1", max: "200", value: "10", style: "width:90px",
      oninput: () => { round.quantity = Math.max(1, Math.min(200, Number(qtyInput.value) || 1)); updateSummary(); } });
    const timeInput = el("input", { type: "number", min: "3", max: "60", value: "15", style: "width:90px",
      oninput: () => { round.timeLimitMs = Math.max(3, Math.min(60, Number(timeInput.value) || 15)) * 1000; updateSummary(); } });

    const row = el("div", { class: "round-builder-card" }, [
      el("div", { class: "row", style: "justify-content:space-between" }, [
        el("strong", {}, [`Rodada ${index + 1}`]),
        el("button", {
          class: "text-button", disabled: rounds.length <= 1,
          onclick: () => {
            const idx = rounds.indexOf(round);
            if (idx >= 0) rounds.splice(idx, 1);
            row.remove();
            updateSummary();
          }
        }, ["Remover"])
      ]),
      el("div", { class: "row", style: "margin-top:8px" }, [
        el("div", { class: "grow" }, [el("label", {}, ["Tema"]), themeSel]),
        el("div", { class: "grow" }, [el("label", {}, ["Tipo"]), typeSel]),
        el("div", { class: "grow" }, [el("label", {}, ["Modo"]), modeSel])
      ]),
      el("div", { class: "row", style: "margin-top:4px" }, [
        el("div", { class: "grow" }, [el("label", {}, ["Dificuldade"]), diffSel]),
        el("div", {}, [el("label", {}, ["Qtd."]), qtyInput]),
        el("div", {}, [el("label", {}, ["Tempo (s)"]), timeInput])
      ])
    ]);
    updateSummary();
    return row;
  }

  function updateSummary() {
    // renumera roundIds
    rounds.forEach((r, i) => { r.roundId = `round_${String(i + 1).padStart(2, "0")}`; });
    const totalQ = rounds.reduce((a, r) => a + r.quantity, 0);
    const estMs = rounds.reduce((a, r) => a + r.timeLimitMs * r.quantity, 0);
    summary.textContent =
      `Total: ${rounds.length} rodada(s), ${totalQ} perguntas, ` +
      `tempo máximo de resposta estimado: ${Math.round(estMs / 1000)} s. ` +
      "Inclui 3 perguntas de 5 s para desempatar, só se necessário.";
    checkAvailability();
  }

  let availabilityMsg = el("p", { class: "muted" }, [""]);
  function checkAvailability() {
    try {
      const packsById = packsToMap(packs.map((p) => ({ pack: p, sourceFile: "", validation: null as any })));
      buildSnapshot({ matchId: "preview", rounds: matchRounds(), packsById });
      availabilityMsg.replaceChildren(el("span", { class: "success-text" }, ["✓ Há perguntas suficientes para essa configuração."]));
    } catch (e) {
      availabilityMsg.replaceChildren(el("span", { class: "error-text" }, [`✗ ${(e as Error).message}`]));
    }
  }

  const addBtn = el("button", { class: "secondary-button", onclick: () => {
    roundsWrap.append(makeRoundRow(roundsWrap.children.length));
  } }, ["+ Adicionar rodada"]);

  const publishBtn = el("button", {
    class: "play-button publish-button",
    onclick: async () => {
      if (!app.player) { toast("Crie seu perfil primeiro."); return; }
      try {
        const matchId = newMatchId();
        const packsById = packsToMap(packs.map((p) => ({ pack: p, sourceFile: "", validation: null as any })));
        const completeRounds = matchRounds();
        const tiebreakerRoundId = completeRounds.at(-1)!.roundId;
        const snapshot = buildSnapshot({ matchId, rounds: completeRounds, packsById });
        const manifest = createManifest({
          matchId,
          matchType: typeSelect.value as any,
          title: titleInput.value.trim() || "Partida",
          createdBy: app.player.playerId,
          roster: [{
            playerId: app.player.playerId,
            displayName: app.player.displayName,
            avatarId: app.player.avatarId
          }],
          rounds: completeRounds,
          snapshotHash: snapshotHash(snapshot),
          tiebreakerRoundId
        });
        await app.sync.publishMatch(manifest, snapshot);
        toast("Sala publicada! Escolham o tema e comecem quando estiverem prontos.");
        const loaded = await app.sync.loadMatch(matchId);
        if (!loaded) throw new Error("Não foi possível carregar a sala publicada.");
        await app.navigate((r, a) => void lobbyScreen(r, a, loaded.manifest, loaded.snapshot));
      } catch (e) {
        toast(`Erro ao publicar: ${(e as Error).message}`);
      }
    }
  }, ["Publicar partida", el("span", { class: "button-arrow", "aria-hidden": "true" }, ["↗"])]);

  // Duas rodadas tornam a votação da próxima categoria parte do fluxo padrão.
  roundsWrap.append(makeRoundRow(0), makeRoundRow(1));
  card.append(
    el("label", {}, ["Nome da partida"]), titleInput,
    el("label", {}, ["Tipo"]), typeSelect,
    roundsWrap, addBtn, summary, availabilityMsg,
    el("div", { class: "row mt" }, [publishBtn])
  );
  return card;
}
