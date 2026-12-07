export interface RoomIdentity {
  uid: string;
  playerId: string;
  displayName: string;
}

export type QuickReaction = "👏" | "😮" | "😂" | "🔥" | "❤️";

export interface RoomChatMessage {
  id: string;
  playerId: string;
  displayName: string;
  text: string;
  createdAtIso: string;
}

export interface RoomActivityState {
  votes: { playerId: string; displayName: string; categoryId: string; updatedAtIso: string }[];
  messages: RoomChatMessage[];
  reactions: { playerId: string; displayName: string; emoji: QuickReaction; createdAtIso: string }[];
  results: RoomLiveResult[];
}

export interface RoomLiveResult {
  matchId: string;
  playerId: string;
  displayName: string;
  revision: number;
  currentRound: number;
  status: "joined" | "playing" | "finished" | "abandoned";
  answers: RoomAnswer[];
  updatedAtIso: string;
}

export interface RoomAnswer {
  questionInstanceId: string;
  questionId: string;
  status: "answered" | "timeout" | "invalidated";
  selectedOptionId?: string | null;
  selectedAnswer?: boolean | null;
  responseTimeMs?: number | null;
  answeredAtIso?: string;
}

export interface RoomStorage {
  get<T>(key: string): T | undefined;
  put<T>(key: string, value: T): unknown;
  delete(key: string): boolean;
}

export type RoomCommand =
  | { id: string; type: "chat.send"; text: string }
  | { id: string; type: "vote.set"; categoryId: string }
  | { id: string; type: "reaction.send"; emoji: string }
  | {
      id: string;
      type: "result.update";
      matchId: string;
      revision: number;
      currentRound: number;
      status: RoomLiveResult["status"];
      updatedAtIso: string;
      answer: RoomAnswer;
    };

export type RoomCommandResult =
  | { ok: true; activity: RoomActivityState; message?: RoomChatMessage }
  | { ok: false; error: string; activity: RoomActivityState };

interface RoomTicket {
  identity: RoomIdentity;
  origin: string;
  expiresAt: number;
}

interface StoredRoomState {
  activity: RoomActivityState;
  lastChatAt: Record<string, number>;
  lastVoteAt: Record<string, number>;
  lastReactionAt: Record<string, number>;
}

const TICKET_KEY = "room:tickets";
const STATE_KEY = "room:state";
const MATCH_ID_KEY = "room:match-id";
const TICKET_TTL_MS = 30_000;
const CHAT_COOLDOWN_MS = 1_200;
const VOTE_COOLDOWN_MS = 500;
const REACTION_COOLDOWN_MS = 350;
const MAX_CHAT_MESSAGES = 100;
const MAX_PENDING_TICKETS = 100;
const MAX_ROOM_CONNECTIONS = 20;
const MAX_PLAYER_CONNECTIONS = 2;
const MAX_ROOM_PLAYERS = 20;
const MAX_RESULT_ANSWERS = 500;
const MATCH_ID_PATTERN = /^partida_[A-Za-z0-9-]{1,80}$/;
const QUICK_REACTIONS = new Set(["👏", "😮", "😂", "🔥", "❤️"]);

export function canAcceptRoomConnection(
  connections: readonly Pick<RoomIdentity, "uid">[],
  uid: string
): boolean {
  return connections.length < MAX_ROOM_CONNECTIONS &&
    connections.filter((connection) => connection.uid === uid).length < MAX_PLAYER_CONNECTIONS;
}

function emptyActivity(): RoomActivityState {
  return { votes: [], messages: [], reactions: [], results: [] };
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

/** Durable, bounded room data; no app-specific identity is accepted from commands. */
export class RoomStateStore {
  constructor(
    private readonly storage: RoomStorage,
    private readonly now: () => number = Date.now,
    private readonly createId: () => string = () => crypto.randomUUID()
  ) {}

  issueTicket(identity: RoomIdentity, origin: string, matchId: string): { ticket: string; expiresAt: number } {
    if (!MATCH_ID_PATTERN.test(matchId)) throw new Error("room-match-id-invalid");
    const storedMatchId = this.storage.get<string>(MATCH_ID_KEY);
    if (storedMatchId && storedMatchId !== matchId) throw new Error("room-match-id-conflict");
    if (!storedMatchId) this.storage.put(MATCH_ID_KEY, matchId);
    const now = this.now();
    const tickets = this.readTickets(now);
    if (Object.keys(tickets).length >= MAX_PENDING_TICKETS) {
      throw new Error("room-ticket-capacity");
    }
    let ticket = this.createId();
    while (tickets[ticket]) ticket = this.createId();
    const expiresAt = now + TICKET_TTL_MS;
    tickets[ticket] = { identity: clone(identity), origin, expiresAt };
    this.storage.put(TICKET_KEY, tickets);
    return { ticket, expiresAt };
  }

  consumeTicket(ticket: string, origin: string): RoomIdentity | null {
    const now = this.now();
    const tickets = this.readTickets(now);
    const value = tickets[ticket];
    if (!value) return null;
    delete tickets[ticket];
    this.storage.put(TICKET_KEY, tickets);
    if (!value || value.expiresAt <= now || value.origin !== origin) return null;
    return clone(value.identity);
  }

  snapshot(): RoomActivityState {
    return clone(this.readState().activity);
  }

  clear(): void {
    this.storage.delete(TICKET_KEY);
    this.storage.delete(STATE_KEY);
    this.storage.delete(MATCH_ID_KEY);
  }

  applyCommand(identity: RoomIdentity, command: RoomCommand): RoomCommandResult {
    const stored = this.readState();
    const now = this.now();
    const nowIso = new Date(now).toISOString();

    if (command.type === "chat.send") {
      const text = command.text
        .replace(/[\u0000-\u001f\u007f]/g, " ")
        .trim()
        .replace(/\s+/g, " ");
      if (!text) return this.failure("chat-empty", stored.activity);
      if (text.length > 240) return this.failure("chat-too-long", stored.activity);
      const last = stored.lastChatAt[identity.playerId];
      if (last !== undefined && now - last < CHAT_COOLDOWN_MS) {
        return this.failure("chat-rate-limited", stored.activity);
      }
      const message: RoomChatMessage = {
        id: this.createId(),
        playerId: identity.playerId,
        displayName: identity.displayName,
        text,
        createdAtIso: nowIso
      };
      stored.activity.messages.push(message);
      stored.activity.messages = stored.activity.messages.slice(-MAX_CHAT_MESSAGES);
      stored.lastChatAt[identity.playerId] = now;
      this.storage.put(STATE_KEY, stored);
      return { ok: true, activity: clone(stored.activity), message };
    }

    if (command.type === "vote.set") {
      const categoryId = command.categoryId.trim();
      if (!categoryId || categoryId.length > 80 || /[\u0000-\u001f\u007f]/.test(categoryId)) {
        return this.failure("invalid-category", stored.activity);
      }
      const last = stored.lastVoteAt[identity.playerId];
      if (last !== undefined && now - last < VOTE_COOLDOWN_MS) {
        return this.failure("vote-rate-limited", stored.activity);
      }
      stored.activity.votes = stored.activity.votes.filter((vote) => vote.playerId !== identity.playerId);
      stored.activity.votes.push({
        playerId: identity.playerId,
        displayName: identity.displayName,
        categoryId,
        updatedAtIso: nowIso
      });
      stored.lastVoteAt[identity.playerId] = now;
      this.storage.put(STATE_KEY, stored);
      return { ok: true, activity: clone(stored.activity) };
    }

    if (command.type === "reaction.send") {
      if (!QUICK_REACTIONS.has(command.emoji)) return this.failure("invalid-reaction", stored.activity);
      const last = stored.lastReactionAt[identity.playerId];
      if (last !== undefined && now - last < REACTION_COOLDOWN_MS) {
        return this.failure("reaction-rate-limited", stored.activity);
      }
      stored.activity.reactions = stored.activity.reactions.filter((reaction) => reaction.playerId !== identity.playerId);
      stored.activity.reactions.push({
        playerId: identity.playerId,
        displayName: identity.displayName,
        emoji: command.emoji as QuickReaction,
        createdAtIso: nowIso
      });
      stored.lastReactionAt[identity.playerId] = now;
      this.storage.put(STATE_KEY, stored);
      return { ok: true, activity: clone(stored.activity) };
    }

    if (command.type === "result.update") {
      const expectedMatchId = this.storage.get<string>(MATCH_ID_KEY);
      if (!expectedMatchId || command.matchId !== expectedMatchId) {
        return this.failure("invalid-result-match", stored.activity);
      }
      if (!Number.isInteger(command.revision) || command.revision < 0 ||
          !Number.isInteger(command.currentRound) || command.currentRound < 0 || command.currentRound > 100 ||
          !["joined", "playing", "finished", "abandoned"].includes(command.status) ||
          !validRoomAnswer(command.answer) || !isDateTime(command.updatedAtIso)) {
        return this.failure("invalid-result-update", stored.activity);
      }
      let existing = stored.activity.results.find((result) => result.playerId === identity.playerId);
      if (!existing && stored.activity.results.length >= MAX_ROOM_PLAYERS) {
        return this.failure("result-capacity", stored.activity);
      }
      const priorAnswer = existing?.answers.find((answer) =>
        answer.questionInstanceId === command.answer.questionInstanceId
      );
      if (priorAnswer && command.revision < existing!.revision) {
        return this.failure("stale-result-update", stored.activity);
      }
      const answers = existing ? [...existing.answers] : [];
      const answerIndex = answers.findIndex((answer) =>
        answer.questionInstanceId === command.answer.questionInstanceId
      );
      if (answerIndex >= 0) answers[answerIndex] = clone(command.answer);
      else if (answers.length >= MAX_RESULT_ANSWERS) return this.failure("result-capacity", stored.activity);
      else answers.push(clone(command.answer));

      const result: RoomLiveResult = {
        matchId: expectedMatchId,
        playerId: identity.playerId,
        displayName: identity.displayName,
        revision: Math.max(existing?.revision ?? 0, command.revision),
        currentRound: Math.max(existing?.currentRound ?? 0, command.currentRound),
        status: existing?.status === "finished" && command.status !== "finished"
          ? "finished"
          : command.status,
        answers,
        updatedAtIso: command.updatedAtIso
      };
      stored.activity.results = [
        ...stored.activity.results.filter((item) => item.playerId !== identity.playerId), result
      ];
      this.storage.put(STATE_KEY, stored);
      return { ok: true, activity: clone(stored.activity) };
    }

    return this.failure("invalid-event", stored.activity);
  }

  private readTickets(now: number): Record<string, RoomTicket> {
    const existing = this.storage.get<Record<string, RoomTicket>>(TICKET_KEY) ?? {};
    return Object.fromEntries(Object.entries(existing).filter(([, ticket]) => ticket.expiresAt > now));
  }

  private readState(): StoredRoomState {
    const existing = this.storage.get<StoredRoomState>(STATE_KEY);
    if (!existing || !existing.activity || !Array.isArray(existing.activity.messages)) {
      return { activity: emptyActivity(), lastChatAt: {}, lastVoteAt: {}, lastReactionAt: {} };
    }
    return {
      activity: {
        votes: Array.isArray(existing.activity.votes) ? existing.activity.votes : [],
        messages: existing.activity.messages.slice(-MAX_CHAT_MESSAGES),
        reactions: Array.isArray(existing.activity.reactions) ? existing.activity.reactions : [],
        results: Array.isArray(existing.activity.results) ? existing.activity.results : []
      },
      lastChatAt: existing.lastChatAt && typeof existing.lastChatAt === "object" ? existing.lastChatAt : {},
      lastVoteAt: existing.lastVoteAt && typeof existing.lastVoteAt === "object" ? existing.lastVoteAt : {},
      lastReactionAt: existing.lastReactionAt && typeof existing.lastReactionAt === "object" ? existing.lastReactionAt : {}
    };
  }

  private failure(error: string, activity: RoomActivityState): RoomCommandResult {
    return { ok: false, error, activity: clone(activity) };
  }
}

function validRoomAnswer(value: unknown): value is RoomAnswer {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const answer = value as Record<string, unknown>;
  return typeof answer.questionInstanceId === "string" && answer.questionInstanceId.length > 0 &&
    answer.questionInstanceId.length <= 160 && /^[A-Za-z0-9_-]+$/.test(answer.questionInstanceId) &&
    typeof answer.questionId === "string" && answer.questionId.length > 0 && answer.questionId.length <= 160 &&
    (answer.status === "answered" || answer.status === "timeout" || answer.status === "invalidated") &&
    (answer.selectedOptionId === undefined || answer.selectedOptionId === null ||
      answer.selectedOptionId === "a" || answer.selectedOptionId === "b" ||
      answer.selectedOptionId === "c" || answer.selectedOptionId === "d") &&
    (answer.selectedAnswer === undefined || answer.selectedAnswer === null || typeof answer.selectedAnswer === "boolean") &&
    (answer.responseTimeMs === undefined || answer.responseTimeMs === null ||
      (Number.isInteger(answer.responseTimeMs) && Number(answer.responseTimeMs) >= 0 && Number(answer.responseTimeMs) <= 60_000)) &&
    (answer.answeredAtIso === undefined || isDateTime(answer.answeredAtIso));
}

function isDateTime(value: unknown): value is string {
  return typeof value === "string" && value.length <= 40 && Number.isFinite(Date.parse(value));
}
