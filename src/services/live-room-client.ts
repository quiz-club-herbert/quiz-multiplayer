import type {
  LiveAnswerAcknowledgement, MatchActivityState, MatchChatMessage, MatchManifest,
  MatchParticipant, QuickReaction, ResultFile, RoundConfig, Snapshot
} from "../types/index.js";

export type RoomConnectionStatus = "connecting" | "connected" | "reconnecting" | "disconnected";

export interface RoomSocketLike {
  readyState: number;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  send(value: string): void;
  close(code?: number, reason?: string): void;
}

type Listener = (activity: MatchActivityState) => void;
type ErrorListener = (error: Error) => void;
type StatusListener = (status: RoomConnectionStatus) => void;

interface PendingCommand {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

interface RoomSession {
  matchId: string;
  player: Pick<MatchParticipant, "playerId" | "displayName">;
  listeners: Set<Listener>;
  errors: Set<ErrorListener>;
  statuses: Set<StatusListener>;
  socket: RoomSocketLike | null;
  activity: MatchActivityState | null;
  pending: Map<string, PendingCommand>;
  connectPromise: Promise<void> | null;
  retryTimer: ReturnType<typeof setTimeout> | null;
  leaseTimer: ReturnType<typeof setTimeout> | null;
  stableTimer: ReturnType<typeof setTimeout> | null;
  retryAttempt: number;
  accessRevoked: boolean;
  stopped: boolean;
}

type SocketFactory = (url: string) => RoomSocketLike;

const EMPTY_ACTIVITY: MatchActivityState = {
  votes: [], messages: [], reactions: [], onlinePlayers: [], liveResults: [], powerUses: []
};
const SOCKET_OPEN = 1;
const LEASE_REFRESH_MS = 180_000;
const LEASE_RETRY_MS = 15_000;
const STABLE_SOCKET_MS = 10_000;

function normalizedActivity(value: unknown, matchId: string): MatchActivityState | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (!Array.isArray(raw.votes) || !Array.isArray(raw.messages) || !Array.isArray(raw.reactions)) return null;
  const onlinePlayers = Array.isArray(raw.onlinePlayers) ? raw.onlinePlayers.flatMap((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
    const player = entry as Record<string, unknown>;
    return typeof player.playerId === "string" && typeof player.displayName === "string"
      ? [{ playerId: player.playerId, displayName: player.displayName }]
      : [];
  }) : [];
  const liveResults = Array.isArray(raw.results) ? raw.results.flatMap((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
    const result = entry as Record<string, unknown>;
    if (result.matchId !== matchId || typeof result.playerId !== "string" ||
        !Number.isInteger(result.revision) || typeof result.currentRound !== "number" ||
        !Array.isArray(result.answers) || typeof result.status !== "string" ||
        typeof result.updatedAtIso !== "string") return [];
    return [{
      schemaVersion: "1.0.0" as const,
      matchId,
      playerId: result.playerId,
      revision: result.revision as number,
      currentRound: result.currentRound,
      status: result.status as ResultFile["status"],
      answers: result.answers as ResultFile["answers"],
      ...(Number.isInteger(result.powerCharges) ? { powerCharges: Number(result.powerCharges) } : {}),
      ...(Array.isArray(result.powerAwardedRounds)
        ? { powerAwardedRounds: result.powerAwardedRounds.filter(Number.isInteger) as number[] } : {}),
      updatedAtIso: result.updatedAtIso
    }];
  }) : [];
  return {
    votes: raw.votes as MatchActivityState["votes"],
    messages: raw.messages as MatchActivityState["messages"],
    reactions: raw.reactions as MatchActivityState["reactions"],
    onlinePlayers,
    liveResults,
    powerUses: Array.isArray(raw.powerUses) ? raw.powerUses.flatMap((entry) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
      const event = entry as Record<string, unknown>;
      if (typeof event.playerId !== "string" || typeof event.displayName !== "string" ||
          typeof event.questionInstanceId !== "string" || typeof event.createdAtIso !== "string") return [];
      return [{
        playerId: event.playerId,
        displayName: event.displayName,
        questionInstanceId: event.questionInstanceId,
        ...(typeof event.removedOptionId === "string" ? { removedOptionId: event.removedOptionId } : {}),
        createdAtIso: event.createdAtIso
      }];
    }) : []
  };
}

function errorMessage(code: string): string {
  const messages: Record<string, string> = {
    "room-access-denied": "Acesso à sala recusado. Confirma se a tua conta está ativa e nesta partida.",
    "room-context-unavailable": "Esta partida começou numa versão anterior e não pode continuar com a nova pontuação justa. O anfitrião precisa iniciar uma revanche.",
    "authentication-required": "A sessão expirou. Entra novamente para continuar.",
    "invalid-room-ticket": "A sessão da sala expirou. A tentar ligar novamente.",
    "chat-empty": "A mensagem não pode ficar vazia.",
    "chat-too-long": "A mensagem pode ter até 240 caracteres.",
    "chat-rate-limited": "Aguarda um instante antes de enviar outra mensagem.",
    "vote-rate-limited": "Aguarda um instante antes de alterar o teu voto.",
    "invalid-category-vote": "Este voto não corresponde às opções válidas da rodada.",
    "vote-options-not-ready": "O anfitrião ainda está a preparar as categorias. Tenta novamente em instantes.",
    "vote-options-conflict": "As categorias disponíveis mudaram. Atualiza a votação.",
    "vote-closed": "A votação fechou quando todos confirmaram o voto.",
    "reaction-rate-limited": "Aguarda um instante antes de enviar outra reação.",
    "invalid-category": "Categoria inválida.",
    "invalid-reaction": "Reação inválida.",
    "invalid-power-use": "Não foi possível aplicar este poder.",
    "no-power-charges": "Não tens cargas de poder disponíveis.",
    "power-already-used": "Já usaste um poder nesta pergunta.",
    "question-not-current": "A sala ainda não aceitou a pergunta anterior.",
    "question-not-started": "A sala ainda não confirmou o início desta pergunta.",
    "answer-time-expired": "O tempo desta pergunta terminou no relógio da sala.",
    "invalid-answer-for-question": "A resposta não corresponde ao tipo desta pergunta.",
    "answer-already-recorded": "A primeira resposta já foi registrada e não pode ser trocada.",
    "round-advance-unavailable": "A rodada atual ainda não foi concluída ou o anfitrião já avançou.",
    "round-vote-incomplete": "Todos precisam votar antes de iniciar a próxima rodada.",
    "round-vote-not-ready": "A votação da próxima categoria ainda não foi registrada.",
    "round-category-mismatch": "A categoria escolhida não corresponde ao resultado da votação.",
    "round-snapshot-changed": "As perguntas de uma rodada anterior foram alteradas.",
    "room-auth-unavailable": "O serviço de sala não está disponível. Tenta novamente.",
    "room-service-unavailable": "O serviço de sala não está disponível. Tenta novamente.",
    "room-socket-capacity": "Esta sala já está aberta em demasiados dispositivos para este jogador."
  };
  return messages[code] ?? "Não foi possível comunicar com a sala. Tenta novamente.";
}

/** Authenticated WebSocket transport for temporary match activity. */
export class FirebaseLiveRoomClient {
  private readonly baseUrl: string;
  private readonly fetcher: typeof fetch;
  private readonly socketFactory: SocketFactory;
  private readonly sessions = new Map<string, RoomSession>();
  private sequence = 0;

  constructor(
    baseUrl: string,
    private readonly tokenProvider: () => Promise<string>,
    fetcher: typeof fetch = fetch,
    socketFactory: SocketFactory = (url) => new WebSocket(url)
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.fetcher = fetcher.bind(globalThis);
    this.socketFactory = socketFactory;
  }

  loadActivity(
    matchId: string,
    player: Pick<MatchParticipant, "playerId" | "displayName">
  ): Promise<MatchActivityState> {
    const session = this.getSession(matchId, player);
    return this.fetchFreshActivity(session);
  }

  private async fetchFreshActivity(session: RoomSession): Promise<MatchActivityState> {
    const token = await this.tokenProvider();
    const url = `${this.baseUrl}/rooms/${encodeURIComponent(session.matchId)}/activity?playerId=${encodeURIComponent(session.player.playerId)}`;
    const response = await this.fetcher(url, { method: "GET", headers: { authorization: `Bearer ${token}` } });
    const body = await response.json().catch(() => null) as Record<string, unknown> | null;
    if (!response.ok) {
      const code = typeof body?.error === "string" ? body.error : "room-service-unavailable";
      const error = new Error(errorMessage(code));
      if (response.status === 401 || response.status === 403) error.name = "RoomAccessError";
      throw error;
    }
    const activity = normalizedActivity(body, session.matchId);
    if (!activity) throw new Error("A sala devolveu um estado inválido.");
    this.publishActivity(session, activity);
    return structuredClone(activity);
  }

  retryConnection(
    matchId: string,
    player: Pick<MatchParticipant, "playerId" | "displayName">
  ): void {
    const session = this.getSession(matchId, player);
    if (session.retryTimer) clearTimeout(session.retryTimer);
    session.retryTimer = null;
    session.accessRevoked = false;
    this.connect(session);
  }

  subscribeActivity(
    matchId: string,
    player: Pick<MatchParticipant, "playerId" | "displayName">,
    listener: Listener,
    onError?: ErrorListener,
    onStatus?: StatusListener
  ): () => void {
    const session = this.getSession(matchId, player);
    session.listeners.add(listener);
    if (onError) session.errors.add(onError);
    if (onStatus) session.statuses.add(onStatus);
    if (session.activity) listener(structuredClone(session.activity));
    this.connect(session);

    let active = true;
    return () => {
      if (!active) return;
      active = false;
      session.listeners.delete(listener);
      if (onError) session.errors.delete(onError);
      if (onStatus) session.statuses.delete(onStatus);
      if (session.listeners.size === 0) this.stopSession(session);
    };
  }

  sendChat(
    matchId: string,
    player: Pick<MatchParticipant, "playerId" | "displayName">,
    text: string
  ): Promise<MatchChatMessage> {
    return this.sendCommand(matchId, player, "chat.send", { text }) as Promise<MatchChatMessage>;
  }

  voteCategory(
    matchId: string,
    player: Pick<MatchParticipant, "playerId" | "displayName">,
    categoryId: string,
    roundIndex?: number,
    options?: { id: string; label: string; packIds: string[] }[]
  ): Promise<void> {
    return this.sendCommand(matchId, player, "vote.set", {
      categoryId, ...(roundIndex === undefined ? {} : { roundIndex }), ...(options ? { options } : {})
    }).then(() => undefined);
  }

  sendReaction(
    matchId: string,
    player: Pick<MatchParticipant, "playerId" | "displayName">,
    emoji: QuickReaction
  ): Promise<void> {
    return this.sendCommand(matchId, player, "reaction.send", { emoji }).then(() => undefined);
  }

  markQuestionReady(
    matchId: string,
    player: Pick<MatchParticipant, "playerId" | "displayName">,
    questionInstanceId: string
  ): Promise<number | null> {
    return this.sendCommand(matchId, player, "question.ready", { questionInstanceId }).then((result) => {
      const remainingMs = (result as { remainingMs?: unknown } | null)?.remainingMs;
      return Number.isInteger(remainingMs) && Number(remainingMs) >= 0 ? Number(remainingMs) : null;
    });
  }

  sendPowerUse(
    matchId: string,
    player: Pick<MatchParticipant, "playerId" | "displayName">,
    questionInstanceId: string
  ): Promise<string> {
    return this.sendCommand(matchId, player, "power.use", { questionInstanceId }).then((result) => {
      const removedOptionId = (result as { removedOptionId?: unknown } | null)?.removedOptionId;
      if (typeof removedOptionId !== "string") throw new Error("A sala não informou qual alternativa foi removida.");
      return removedOptionId;
    });
  }

  publishResult(
    matchId: string,
    player: Pick<MatchParticipant, "playerId" | "displayName">,
    result: ResultFile
  ): Promise<LiveAnswerAcknowledgement> {
    const answer = result.answers.at(-1);
    if (!answer) return Promise.resolve({ responseOrder: null, nextQuestionInMs: null });
    return this.sendCommand(matchId, player, "result.update", {
      matchId,
      revision: result.revision,
      currentRound: result.currentRound,
      status: result.status,
      updatedAtIso: result.updatedAtIso,
      answer: {
        questionInstanceId: answer.questionInstanceId,
        questionId: answer.questionId,
        status: answer.status,
        selectedOptionId: answer.selectedOptionId ?? null,
        selectedAnswer: answer.selectedAnswer ?? null,
        responseTimeMs: answer.responseTimeMs ?? null,
        ...(answer.answeredAtIso ? { answeredAtIso: answer.answeredAtIso } : {})
      }
    }).then((ack) => {
      const responseOrder = ack && typeof ack === "object"
        ? (ack as { responseOrder?: unknown }).responseOrder
        : undefined;
      const nextQuestionInMs = ack && typeof ack === "object"
        ? (ack as { nextQuestionInMs?: unknown }).nextQuestionInMs
        : undefined;
      return {
        responseOrder: Number.isInteger(responseOrder) && Number(responseOrder) > 0
          ? Number(responseOrder) : null,
        nextQuestionInMs: Number.isInteger(nextQuestionInMs) && Number(nextQuestionInMs) >= 0
          ? Number(nextQuestionInMs) : null
      };
    });
  }

  async syncResult(
    matchId: string,
    player: Pick<MatchParticipant, "playerId" | "displayName">,
    result: ResultFile
  ): Promise<void> {
    for (const answer of result.answers) {
      await this.sendCommand(matchId, player, "result.update", {
        matchId,
        revision: result.revision,
        currentRound: result.currentRound,
        status: result.status,
        updatedAtIso: result.updatedAtIso,
        answer: {
          questionInstanceId: answer.questionInstanceId,
          questionId: answer.questionId,
          status: answer.status,
          selectedOptionId: answer.selectedOptionId ?? null,
          selectedAnswer: answer.selectedAnswer ?? null,
          responseTimeMs: answer.responseTimeMs ?? null,
          ...(answer.answeredAtIso ? { answeredAtIso: answer.answeredAtIso } : {})
        }
      });
    }
  }

  async finalizeMatch(
    matchId: string,
    player: Pick<MatchParticipant, "playerId" | "displayName">
  ): Promise<{ ready: boolean; results: ResultFile[] }> {
    if (!/^partida_[A-Za-z0-9-]{1,80}$/.test(matchId)) throw new Error("Identificador de partida inválido.");
    const token = await this.tokenProvider();
    const response = await this.fetcher(`${this.baseUrl}/rooms/${encodeURIComponent(matchId)}/finalize`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ playerId: player.playerId })
    });
    const value = await response.json().catch(() => null) as {
      ready?: unknown; results?: unknown; error?: unknown
    } | null;
    if (!response.ok) {
      const code = typeof value?.error === "string" ? value.error : "room-service-unavailable";
      throw new Error(errorMessage(code));
    }
    if (typeof value?.ready !== "boolean" || !Array.isArray(value.results)) {
      throw new Error("O serviço devolveu resultados inválidos.");
    }
    return { ready: value.ready, results: value.results as ResultFile[] };
  }

  joinMatch(matchId: string, participant: MatchParticipant): Promise<MatchManifest> {
    return this.mutateRoom(matchId, "join", {
      playerId: participant.playerId,
      participant
    });
  }

  startMatch(
    matchId: string,
    playerId: string,
    rounds: RoundConfig[],
    snapshot: Snapshot,
    startsAtIso: string
  ): Promise<MatchManifest> {
    return this.mutateRoom(matchId, "start", { playerId, rounds, snapshot, startsAtIso });
  }

  advanceRound(
    matchId: string,
    playerId: string,
    rounds: RoundConfig[],
    snapshot: Snapshot,
    activeRoundIndex: number,
    startsAtIso: string
  ): Promise<MatchManifest> {
    return this.mutateRoom(matchId, "advance", { playerId, rounds, snapshot, activeRoundIndex, startsAtIso });
  }

  activateTiebreaker(matchId: string, playerId: string): Promise<MatchManifest> {
    return this.mutateRoom(matchId, "tiebreaker", { playerId });
  }

  private async mutateRoom(
    matchId: string,
    action: "join" | "start" | "advance" | "tiebreaker",
    body: Record<string, unknown>
  ): Promise<MatchManifest> {
    if (!/^partida_[A-Za-z0-9-]{1,80}$/.test(matchId)) throw new Error("Identificador de partida inválido.");
    const token = await this.tokenProvider();
    const response = await this.fetcher(`${this.baseUrl}/rooms/${encodeURIComponent(matchId)}/${action}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body)
    });
    const result = await response.json().catch(() => null) as {
      manifest?: unknown; error?: unknown
    } | null;
    if (!response.ok) {
      const code = typeof result?.error === "string" ? result.error : "room-service-unavailable";
      const message = code === "room-not-open"
        ? "Esta sala já começou e não aceita novas pessoas."
        : code === "round-advance-unavailable"
          ? "A sala já avançou ou ainda não está pronta para a próxima rodada."
        : code === "tiebreaker-unavailable"
          ? "Esta partida não tem desempate disponível."
          : code === "room-manifest-conflict"
            ? "A sala mudou enquanto sincronizava. Atualiza e tenta novamente."
            : code === "room-access-denied"
              ? "A tua conta não tem autorização para esta alteração."
              : "Não foi possível atualizar a sala. Tenta novamente.";
      throw new Error(message);
    }
    if (!result?.manifest || typeof result.manifest !== "object" || Array.isArray(result.manifest)) {
      throw new Error("O serviço devolveu um estado de sala inválido.");
    }
    return result.manifest as MatchManifest;
  }

  private getSession(
    matchId: string,
    player: Pick<MatchParticipant, "playerId" | "displayName">
  ): RoomSession {
    if (!/^partida_[A-Za-z0-9-]{1,80}$/.test(matchId)) throw new Error("Identificador de partida inválido.");
    let session = this.sessions.get(matchId);
    if (session && session.player.playerId !== player.playerId) {
      throw new Error("Esta sala já está aberta com outro perfil neste navegador.");
    }
    if (!session) {
      session = {
        matchId, player: { playerId: player.playerId, displayName: player.displayName },
        listeners: new Set(), errors: new Set(), statuses: new Set(), socket: null,
        activity: null, pending: new Map(),
        connectPromise: null, retryTimer: null, leaseTimer: null, stableTimer: null,
        retryAttempt: 0, accessRevoked: false, stopped: false
      };
      this.sessions.set(matchId, session);
    }
    return session;
  }

  private emitStatus(session: RoomSession, status: RoomConnectionStatus): void {
    for (const listener of session.statuses) listener(status);
  }

  private emitError(session: RoomSession, error: Error): void {
    for (const listener of session.errors) listener(error);
  }

  private connect(session: RoomSession): void {
    if (session.stopped || session.accessRevoked || session.connectPromise || session.socket?.readyState === SOCKET_OPEN) return;
    session.connectPromise = this.openSocket(session).catch((error: unknown) => {
      const normalized = error instanceof Error ? error : new Error(String(error));
      this.emitError(session, normalized);
      if (normalized.name === "RoomAccessError" || normalized.name === "RoomCapacityError") {
        session.accessRevoked = true;
        this.emitStatus(session, "disconnected");
        return;
      }
      this.scheduleRetry(session);
    }).finally(() => { session.connectPromise = null; });
  }

  private async openSocket(session: RoomSession): Promise<void> {
    if (session.stopped || session.accessRevoked) return;
    this.emitStatus(session, session.retryAttempt ? "reconnecting" : "connecting");
    const token = await this.tokenProvider();
    const response = await this.fetcher(`${this.baseUrl}/rooms/${encodeURIComponent(session.matchId)}/ticket`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ playerId: session.player.playerId })
    });
    const ticketBody = await response.json().catch(() => null) as { ticket?: unknown; error?: unknown } | null;
    if (!response.ok) {
      const code = typeof ticketBody?.error === "string" ? ticketBody.error : "room-service-unavailable";
      const error = new Error(errorMessage(code));
      if (response.status === 401 || response.status === 403) error.name = "RoomAccessError";
      if (response.status === 429 && code === "room-socket-capacity") error.name = "RoomCapacityError";
      throw error;
    }
    if (typeof ticketBody?.ticket !== "string" || ticketBody.ticket.length > 128) {
      throw new Error("O serviço devolveu um convite inválido para a sala.");
    }
    if (session.stopped) return;
    const socketUrl = new URL(`${this.baseUrl}/rooms/${encodeURIComponent(session.matchId)}/connect`);
    socketUrl.protocol = socketUrl.protocol === "https:" ? "wss:" : "ws:";
    socketUrl.searchParams.set("ticket", ticketBody.ticket);
    const socket = this.socketFactory(socketUrl.toString());
    session.socket = socket;
    socket.onopen = () => {
      if (session.socket !== socket || session.stopped) return;
      session.stableTimer = setTimeout(() => {
        if (session.socket === socket && socket.readyState === SOCKET_OPEN) session.retryAttempt = 0;
        session.stableTimer = null;
      }, STABLE_SOCKET_MS);
      this.emitStatus(session, "connected");
      this.scheduleLeaseRenewal(session, socket, LEASE_REFRESH_MS);
    };
    socket.onmessage = (event) => {
      if (session.socket === socket && !session.stopped) this.handleFrame(session, event.data);
    };
    socket.onerror = () => {
      if (session.socket === socket && !session.stopped) this.emitStatus(session, "reconnecting");
    };
    socket.onclose = () => {
      if (session.socket !== socket || session.stopped) return;
      session.socket = null;
      this.clearLeaseTimers(session);
      if (session.accessRevoked) {
        this.emitStatus(session, "disconnected");
        return;
      }
      this.emitStatus(session, "reconnecting");
      this.scheduleRetry(session);
    };
  }

  private handleFrame(session: RoomSession, data: unknown): void {
    let value: Record<string, unknown>;
    try {
      const parsed = typeof data === "string" ? JSON.parse(data) : JSON.parse(String(data));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      value = parsed as Record<string, unknown>;
    } catch { return; }
    if (value.type === "snapshot" || value.type === "activity") {
      const activity = normalizedActivity(value.activity, session.matchId);
      if (!activity) return;
      this.publishActivity(session, activity);
      return;
    }
    if (value.type === "presence" && Array.isArray(value.onlinePlayers)) {
      const activity = session.activity ?? EMPTY_ACTIVITY;
      const next = normalizedActivity({ ...activity, onlinePlayers: value.onlinePlayers }, session.matchId);
      if (next) this.publishActivity(session, next);
      return;
    }
    if (value.type === "ack" && typeof value.id === "string") {
      const pending = session.pending.get(value.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      session.pending.delete(value.id);
      if (value.ok === true) pending.resolve(value.message ?? {
        ...(Number.isInteger(value.responseOrder) ? { responseOrder: value.responseOrder } : {}),
        ...(typeof value.readyAtIso === "string" ? { readyAtIso: value.readyAtIso } : {}),
        ...(Number.isInteger(value.remainingMs) ? { remainingMs: value.remainingMs } : {}),
        ...(Number.isInteger(value.nextQuestionInMs) && Number(value.nextQuestionInMs) >= 0
          ? { nextQuestionInMs: Number(value.nextQuestionInMs) } : {}),
        ...(typeof value.removedOptionId === "string" ? { removedOptionId: value.removedOptionId } : {})
      });
      else {
        const code = typeof value.error === "string" ? value.error : "";
        const error = new Error(errorMessage(code));
        Object.assign(error, { code });
        pending.reject(error);
      }
    }
  }

  private publishActivity(session: RoomSession, activity: MatchActivityState): void {
    session.activity = activity;
    for (const listener of session.listeners) listener(structuredClone(activity));
  }

  private scheduleRetry(session: RoomSession): void {
    if (session.stopped || session.retryTimer || session.listeners.size === 0) return;
    const delay = Math.min(15_000, 500 * (2 ** Math.min(session.retryAttempt, 5)));
    session.retryAttempt += 1;
    this.emitStatus(session, "reconnecting");
    session.retryTimer = setTimeout(() => {
      session.retryTimer = null;
      this.connect(session);
    }, delay);
  }

  private scheduleLeaseRenewal(session: RoomSession, socket: RoomSocketLike, delay: number): void {
    if (session.leaseTimer) clearTimeout(session.leaseTimer);
    session.leaseTimer = setTimeout(() => {
      session.leaseTimer = null;
      void this.renewLease(session, socket);
    }, delay);
  }

  private async renewLease(session: RoomSession, socket: RoomSocketLike): Promise<void> {
    if (session.stopped || session.accessRevoked || session.socket !== socket || socket.readyState !== SOCKET_OPEN) return;
    try {
      const token = await this.tokenProvider();
      const response = await this.fetcher(`${this.baseUrl}/rooms/${encodeURIComponent(session.matchId)}/lease`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ playerId: session.player.playerId })
      });
      if (session.stopped || session.socket !== socket) return;
      if (response.status === 401 || response.status === 403) {
        const body = await response.json().catch(() => null) as { error?: unknown } | null;
        const code = typeof body?.error === "string" ? body.error : "room-access-denied";
        session.accessRevoked = true;
        this.emitError(session, new Error(errorMessage(code)));
        this.emitStatus(session, "disconnected");
        socket.close(1008, "room-access-revoked");
        return;
      }
      if (response.status === 409) {
        socket.close(1012, "room-lease-expired");
        return;
      }
      if (!response.ok) {
        this.emitStatus(session, "reconnecting");
        this.scheduleLeaseRenewal(session, socket, LEASE_RETRY_MS);
        return;
      }
      this.scheduleLeaseRenewal(session, socket, LEASE_REFRESH_MS);
    } catch (error) {
      if (session.stopped || session.socket !== socket) return;
      this.emitError(session, error instanceof Error ? error : new Error(String(error)));
      this.emitStatus(session, "reconnecting");
      this.scheduleLeaseRenewal(session, socket, LEASE_RETRY_MS);
    }
  }

  private clearLeaseTimers(session: RoomSession): void {
    if (session.leaseTimer) clearTimeout(session.leaseTimer);
    if (session.stableTimer) clearTimeout(session.stableTimer);
    session.leaseTimer = null;
    session.stableTimer = null;
  }

  private sendCommand(
    matchId: string,
    player: Pick<MatchParticipant, "playerId" | "displayName">,
    type: "chat.send" | "vote.set" | "reaction.send" | "question.ready" | "power.use" | "result.update",
    payload: Record<string, unknown>
  ): Promise<unknown> {
    const session = this.getSession(matchId, player);
    const socket = session.socket;
    if (!socket || socket.readyState !== SOCKET_OPEN) {
      return Promise.reject(new Error("A sala está a reconectar. Tenta novamente quando a ligação regressar."));
    }
    this.sequence += 1;
    const id = `event_${Date.now().toString(36)}_${this.sequence.toString(36)}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        session.pending.delete(id);
        reject(new Error("A sala não confirmou a mensagem. Verifica a ligação e tenta novamente."));
      }, 10_000);
      session.pending.set(id, { resolve, reject, timer });
      try { socket.send(JSON.stringify({ id, type, ...payload })); }
      catch {
        clearTimeout(timer);
        session.pending.delete(id);
        reject(new Error("A ligação caiu antes do envio. Tenta novamente."));
      }
    });
  }

  private stopSession(session: RoomSession): void {
    if (session.stopped) return;
    session.stopped = true;
    if (session.retryTimer) clearTimeout(session.retryTimer);
    session.retryTimer = null;
    this.clearLeaseTimers(session);
    if (session.socket) {
      const socket = session.socket;
      session.socket = null;
      try { socket.close(1000, "room-view-closed"); } catch { /* socket already closed */ }
    }
    for (const pending of session.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("A sala foi fechada."));
    }
    session.pending.clear();
    this.sessions.delete(session.matchId);
  }
}
