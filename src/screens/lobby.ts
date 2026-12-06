import type { App } from "../app.js";
import {
  avatarImage, connectionIndicator, countdownUntil, el, toast
} from "../components/ui.js";
import { buildSnapshot } from "../core/question-engine.js";
import { packsToMap } from "../repositories/questions.js";
import type {
  CategoryVote, MatchActivityState, MatchChatMessage, MatchManifest, MatchParticipant,
  MatchReaction, Snapshot
} from "../types/index.js";
import { gameScreen } from "./game.js";

const QUICK_REACTIONS = ["👏", "😮", "😂", "🔥", "❤️"] as const;
const FALLBACK_REFRESH_MS = 5000;

interface CategoryChoice {
  id: string;
  label: string;
  packIds: string[];
  questionCount: number;
}

function categoryChoices(app: App, requiredQuestions: number): CategoryChoice[] {
  const choices = new Map<string, CategoryChoice>();
  for (const { pack } of app.catalog?.valid ?? []) {
    const id = pack.category.trim() || pack.packId;
    const label = id.replace(/[._-]+/g, " ").replace(/\b\p{L}/gu, (letter) => letter.toLocaleUpperCase());
    const choice = choices.get(id) ?? { id, label, packIds: [], questionCount: 0 };
    choice.packIds.push(pack.packId);
    choice.questionCount += pack.questions.length;
    choices.set(id, choice);
  }
  return [...choices.values()]
    .filter((choice) => choice.questionCount >= requiredQuestions)
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** Waiting room for category voting, chat, reactions and one shared start time. */
export async function lobbyScreen(
  root: HTMLElement,
  app: App,
  initialManifest: MatchManifest,
  initialSnapshot: Snapshot
) {
  if (!app.player) { toast("Entra no teu perfil antes de abrir a sala."); return; }
  let manifest = initialManifest;
  let snapshot = initialSnapshot;
  const player = app.player;
  const isHost = player.playerId === manifest.createdBy;
  const requiredCategoryQuestions = Math.max(3, ...manifest.rounds
    .filter((round) => round.theme.packIds === "all")
    .map((round) => round.quantity));
  const categories = categoryChoices(app, requiredCategoryQuestions);
  let participants: MatchParticipant[] = [...manifest.roster];
  let activity: MatchActivityState = { votes: [], messages: [], reactions: [] };
  let active = true;
  let transitioning = false;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let reactionExpiryTimer: ReturnType<typeof setTimeout> | null = null;
  let cancelCountdown: (() => void) | null = null;
  let unsubscribeRoom: (() => void) | null = null;
  let unsubscribeActivity: (() => void) | null = null;

  const title = el("h1", { class: "logo" }, [manifest.title]);
  const connection = connectionIndicator(() => { void refreshRoom(); });
  const participantList = el("div", { class: "lobby-players", "aria-live": "polite" });
  const voteList = el("div", { class: "category-vote-grid" });
  const voteSummary = el("p", { class: "muted vote-summary", role: "status", "aria-live": "polite" });
  const reactionFeed = el("div", { class: "lobby-reaction-feed", "aria-live": "polite" });
  const chatList = el("div", { class: "match-chat-list", "aria-live": "polite", "aria-relevant": "additions text" });
  const chatInput = el("input", {
    id: "match-chat-input", maxlength: "240", autocomplete: "off",
    placeholder: "Escreve uma mensagem…", "aria-label": "Mensagem para a partida"
  });
  const startButton = isHost ? el("button", {
    id: "start-match", class: "play-button lobby-start-button", type: "button",
    onclick: () => void startMatch()
  }, ["Iniciar partida", el("span", { class: "button-arrow", "aria-hidden": "true" }, ["↗"])]) : null;
  const hostStatus = el("p", { class: "muted lobby-host-hint", role: "status" }, [
    isHost ? "Quando todos estiverem prontos, inicia a partida." : "A aguardar o anfitrião iniciar a partida."
  ]);

  root.append(
    el("header", { class: "page-heading lobby-heading" }, [
      el("div", {}, [el("p", { class: "eyebrow" }, ["SALA DE ESPERA"]), title]),
      el("div", { class: "lobby-heading-tools" }, [connection.element,
        el("button", { class: "text-button", onclick: () => void app.navigate(async (r, a) => {
          const { matchesScreen } = await import("./matches.js");
          await matchesScreen(r, a);
        }) }, ["← Partidas"])
      ])
    ]),
    el("div", { class: "lobby-intro" }, [
      el("span", { class: "lobby-pulse", "aria-hidden": "true" }, ["●"]),
      el("p", {}, ["Escolhe o tema, conversa com a equipa e fica a postos para a contagem."])
    ]),
    el("div", { class: "lobby-layout" }, [
      el("section", { class: "card lobby-card lobby-roster-card" }, [
        el("div", { class: "section-heading" }, [
          el("div", {}, [el("p", { class: "eyebrow" }, ["NA SALA"]), el("h2", {}, ["Jogadores"])]),
          el("span", { id: "lobby-player-count", class: "badge" }, ["1 jogador"])
        ]), participantList,
        el("div", { class: "lobby-start-row" }, [hostStatus, startButton])
      ]),
      el("section", { class: "card lobby-vote-card" }, [
        el("div", { class: "section-heading" }, [
          el("div", {}, [el("p", { class: "eyebrow" }, ["ESCOLHA DO GRUPO"]), el("h2", {}, ["Votação da categoria"])]),
          el("span", { class: "badge gold" }, ["1 voto por jogador"])
        ]),
        el("p", { class: "muted" }, [
          `A categoria vencedora será aplicada às rodadas “Todos os temas” e precisa ter pelo menos ${requiredCategoryQuestions} perguntas.`
        ]),
        voteList, voteSummary
      ]),
      el("section", { class: "card lobby-social-card" }, [
        el("div", { class: "section-heading" }, [
          el("div", {}, [el("p", { class: "eyebrow" }, ["ANTES DA PARTIDA"]), el("h2", {}, ["Reações rápidas"])]),
          el("span", { class: "badge" }, ["Ao vivo"])
        ]),
        el("div", { class: "quick-reactions" }, QUICK_REACTIONS.map((emoji) => el("button", {
          class: "quick-reaction", type: "button", "data-reaction": emoji,
          "aria-label": `Enviar reação ${emoji}`,
          onclick: () => void sendReaction(emoji)
        }, [emoji]))),
        reactionFeed,
        el("div", { class: "section-heading lobby-chat-heading" }, [
          el("div", {}, [el("p", { class: "eyebrow" }, ["BATE-PAPO"]), el("h2", {}, ["Chat da sala"])]),
          el("span", { class: "badge" }, ["Até 10 mensagens por pessoa"])
        ]),
        el("form", { id: "match-chat-form", class: "match-chat-form" }, [
          chatInput,
          el("button", { class: "secondary-button", type: "submit" }, ["Enviar"])
        ]),
        chatList,
        el("p", { class: "muted chat-footnote" }, ["Mensagens até 240 caracteres; só os participantes da partida podem ler."])
      ])
    ])
  );

  const countBadge = root.querySelector<HTMLElement>("#lobby-player-count")!;
  const chatForm = root.querySelector<HTMLFormElement>("#match-chat-form")!;
  chatForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void sendChat();
  });

  function renderParticipants() {
    const hostId = manifest.createdBy;
    participantList.replaceChildren(...participants.map((member) => {
      const reaction = activity.reactions.find((item) => item.playerId === member.playerId);
      const visibleReaction = reaction && Date.now() - Date.parse(reaction.createdAtIso) < 5000
        ? el("span", { class: "reaction-pop", "aria-label": `${reaction.displayName} reagiu ${reaction.emoji}` }, [reaction.emoji])
        : null;
      return el("article", { class: "lobby-player" }, [
        avatarImage(member.avatarId, "lobby-player-avatar"),
        el("div", { class: "lobby-player-copy" }, [
          el("strong", {}, [member.displayName]),
          el("span", { class: "muted" }, [member.playerId === hostId ? "Anfitrião" : "Na sala"])
        ]),
        visibleReaction
      ]);
    }));
    countBadge.textContent = `${participants.length} ${participants.length === 1 ? "jogador" : "jogadores"}`;
  }

  function categoryTally(): Map<string, number> {
    const tally = new Map<string, number>();
    for (const vote of activity.votes) tally.set(vote.categoryId, (tally.get(vote.categoryId) ?? 0) + 1);
    return tally;
  }

  function renderVotes() {
    const tally = categoryTally();
    const myVote = activity.votes.find((vote) => vote.playerId === player.playerId)?.categoryId;
    voteList.replaceChildren(...categories.map((category) => el("button", {
      class: `category-vote${myVote === category.id ? " is-selected" : ""}`,
      type: "button", "data-category": category.id,
      "aria-pressed": myVote === category.id ? "true" : "false",
      onclick: () => void castVote(category.id)
    }, [
      el("span", { class: "category-vote-name" }, [category.label]),
      el("span", { class: "category-vote-count" }, [`${tally.get(category.id) ?? 0} votos`])
    ])));
    const maxVotes = Math.max(0, ...tally.values());
    const leaders = categories.filter((category) => (tally.get(category.id) ?? 0) === maxVotes && maxVotes > 0);
    voteSummary.textContent = maxVotes === 0
      ? "Ainda sem votos. Escolhe o tema que queres jogar."
      : leaders.length > 1
        ? `Empate entre ${leaders.map((category) => category.label).join(" e ")}; vence a categoria por ordem alfabética.`
        : `${leaders[0].label} está na frente com ${maxVotes} voto(s).`;
  }

  function renderChat() {
    chatList.replaceChildren(...activity.messages.slice(-40).map((message) => el("article", {
      class: `chat-message${message.playerId === player.playerId ? " is-mine" : ""}`,
      "data-message-id": message.id
    }, [
      el("strong", {}, [message.displayName]),
      el("p", {}, [message.text]),
      el("time", { datetime: message.createdAtIso }, [new Date(message.createdAtIso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })])
    ])));
    chatList.scrollTop = chatList.scrollHeight;
  }

  function renderReactions() {
    if (reactionExpiryTimer !== null) clearTimeout(reactionExpiryTimer);
    reactionExpiryTimer = null;
    const now = Date.now();
    const recent = activity.reactions
      .filter((reaction) => now - Date.parse(reaction.createdAtIso) < 5000)
      .slice(-5);
    reactionFeed.replaceChildren(...recent.map((reaction) => el("span", {
      class: "reaction-chip", "data-player-id": reaction.playerId
    }, [`${reaction.emoji} ${reaction.displayName}`])));
    if (recent.length > 0) {
      const nextExpiry = Math.min(...recent.map((reaction) => Date.parse(reaction.createdAtIso) + 5000));
      reactionExpiryTimer = setTimeout(() => {
        reactionExpiryTimer = null;
        if (!active) return;
        renderReactions();
        renderParticipants();
      }, Math.max(0, nextExpiry - now + 5));
    }
  }

  function renderActivity() {
    renderVotes();
    renderChat();
    renderReactions();
    renderParticipants();
  }

  async function castVote(categoryId: string) {
    if (!navigator.onLine) { toast("Sem conexão. O teu voto ainda não foi enviado."); return; }
    const previous = activity.votes.filter((vote) => vote.playerId !== player.playerId);
    const choice = categories.find((category) => category.id === categoryId);
    if (!choice) return;
    const vote: CategoryVote = { playerId: player.playerId, displayName: player.displayName, categoryId, updatedAtIso: new Date().toISOString() };
    activity.votes = [...previous, vote];
    renderVotes();
    try {
      await app.sync.voteCategory(manifest.matchId, player, categoryId);
      connection.markConnected();
    } catch (error) {
      activity.votes = previous;
      renderVotes();
      connection.markError();
      toast(`Não foi possível guardar o voto: ${(error as Error).message}`);
    }
  }

  async function sendReaction(emoji: typeof QUICK_REACTIONS[number]) {
    if (!navigator.onLine) { toast("Sem conexão. As reações voltam quando a ligação regressar."); return; }
    const reaction: MatchReaction = { playerId: player.playerId, displayName: player.displayName, emoji, createdAtIso: new Date().toISOString() };
    activity.reactions = [...activity.reactions.filter((item) => item.playerId !== player.playerId), reaction];
    renderReactions();
    renderParticipants();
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
      chatInput.value = "";
      renderChat();
      connection.markConnected();
    } catch (error) {
      connection.markError();
      toast((error as Error).message);
    }
  }

  function participantsFromFiles(files: Awaited<ReturnType<App["sync"]["loadMatchFiles"]>>) {
    const next = new Map(participants.map((member) => [member.playerId, member]));
    for (const file of files) {
      if (!file.path.includes("/participantes/")) continue;
      try {
        const value = JSON.parse(file.content) as Record<string, unknown>;
        if (typeof value.playerId !== "string" || typeof value.displayName !== "string") continue;
        next.set(value.playerId, {
          playerId: value.playerId,
          displayName: value.displayName,
          ...(typeof value.avatarId === "string" ? { avatarId: value.avatarId } : {}),
          ...(typeof value.team === "string" ? { team: value.team } : {})
        });
      } catch { /* malformed participant record is ignored */ }
    }
    participants = [...next.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
    renderParticipants();
  }

  function acceptActivity(next: MatchActivityState) {
    activity = next;
    renderActivity();
    connection.markConnected();
  }

  async function refreshRoom() {
    try {
      const [nextParticipants, nextActivity] = await Promise.all([
        app.sync.loadParticipants(manifest.matchId, manifest.roster),
        app.sync.loadMatchActivity(manifest.matchId)
      ]);
      if (!active) return;
      participants = nextParticipants;
      activity = nextActivity;
      renderActivity();
      connection.markConnected();
    } catch {
      if (active) connection.markError();
    }
  }

  function handleManifest(nextManifest: MatchManifest) {
    manifest = nextManifest;
    title.textContent = manifest.title;
    if (manifest.status === "in_progress" && manifest.startsAtIso) beginSharedCountdown(manifest);
  }

  function handleRoomFiles(files: Awaited<ReturnType<App["sync"]["loadMatchFiles"]>>) {
    if (!active) return;
    participantsFromFiles(files);
    const manifestFile = files.find((file) => file.path.endsWith("/partida.json"));
    if (manifestFile) {
      try {
        const next = JSON.parse(manifestFile.content) as MatchManifest;
        if (next.matchId === manifest.matchId && (next.status === "open" || next.status === "in_progress")) {
          handleManifest(next);
        }
      } catch { /* ignore malformed update and keep the last valid lobby state */ }
    }
    connection.markConnected();
  }

  function beginSharedCountdown(startedManifest: MatchManifest) {
    if (transitioning || !startedManifest.startsAtIso) return;
    transitioning = true;
    if (startButton) startButton.disabled = true;
    cancelCountdown?.();
    cancelCountdown = countdownUntil(startedManifest.startsAtIso, () => {
      void (async () => {
        const loaded = await app.sync.loadMatch(startedManifest.matchId);
        const nextManifest = loaded?.manifest ?? startedManifest;
        const nextSnapshot = loaded?.snapshot ?? snapshot;
        await app.navigate((r, a) => void gameScreen(r, a, nextManifest, nextSnapshot));
      })();
    }, () => app.sfx.countdownBeep());
  }

  async function startMatch() {
    if (!isHost || !startButton || startButton.disabled || !navigator.onLine) {
      if (!navigator.onLine) toast("Sem conexão. A partida começa quando a ligação regressar.");
      return;
    }
    startButton.disabled = true;
    hostStatus.textContent = "A preparar perguntas e participantes…";
    try {
      const roster = await app.sync.loadParticipants(manifest.matchId, manifest.roster);
      const tally = categoryTally();
      const maxVotes = Math.max(0, ...tally.values());
      const winner = categories
        .filter((category) => maxVotes > 0 && (tally.get(category.id) ?? 0) === maxVotes)
        .sort((a, b) => a.label.localeCompare(b.label))[0];
      const rounds = manifest.rounds.map((round) => round.theme.packIds === "all" && winner
        ? { ...round, theme: { packIds: [...winner.packIds] } }
        : round);
      const startManifest = { ...manifest, rounds };
      const catalog = app.catalog?.valid ?? [];
      const nextSnapshot = catalog.length > 0
        ? buildSnapshot({ matchId: manifest.matchId, rounds, packsById: packsToMap(catalog) })
        : snapshot;
      const startsAtIso = new Date(Date.now() + 3000).toISOString();
      const started = await app.sync.startMatch(startManifest, nextSnapshot, roster, startsAtIso);
      manifest = started;
      snapshot = nextSnapshot;
      beginSharedCountdown(started);
    } catch (error) {
      startButton.disabled = false;
      hostStatus.textContent = "Revê os votos e tenta iniciar novamente.";
      connection.markError();
      toast(`Não foi possível iniciar: ${(error as Error).message}`);
    }
  }

  function refreshFromListenerError() {
    connection.markError();
    void refreshRoom();
  }

  app.registerScreenCleanup(() => {
    active = false;
    if (pollTimer !== null) clearInterval(pollTimer);
    if (reactionExpiryTimer !== null) clearTimeout(reactionExpiryTimer);
    cancelCountdown?.();
    unsubscribeRoom?.();
    unsubscribeActivity?.();
    connection.destroy();
  });

  try {
    participants = await app.sync.loadParticipants(manifest.matchId, manifest.roster);
    activity = await app.sync.loadMatchActivity(manifest.matchId);
  } catch (error) {
    connection.markError();
    toast(`A sala abriu sem carregar as últimas atualizações: ${(error as Error).message}`);
  }
  renderActivity();

  unsubscribeRoom = app.sync.subscribeMatchFiles(manifest.matchId, handleRoomFiles, refreshFromListenerError);
  unsubscribeActivity = app.sync.subscribeMatchActivity(manifest.matchId, acceptActivity, refreshFromListenerError);
  if (!unsubscribeRoom || !unsubscribeActivity) {
    pollTimer = setInterval(() => { if (!document.hidden) void refreshRoom(); }, FALLBACK_REFRESH_MS);
  }
  if (manifest.status === "in_progress" && manifest.startsAtIso) beginSharedCountdown(manifest);
}
