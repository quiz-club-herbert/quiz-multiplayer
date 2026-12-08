import {
  categoryVoteWeight,
  chooseWinningCategory,
  computeWeightedCategoryTally,
  type VoteOption
} from "../../../src/core/category-voting.js";
import { computeRanking } from "../../../src/core/scoring-engine.js";
import type { ResultFile, Snapshot } from "../../../src/types/index.js";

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
  votes: { playerId: string; displayName: string; categoryId: string; roundIndex?: number; updatedAtIso: string }[];
  messages: RoomChatMessage[];
  reactions: { playerId: string; displayName: string; emoji: QuickReaction; createdAtIso: string }[];
  results: RoomLiveResult[];
  powerUses: {
    playerId: string; displayName: string; questionInstanceId: string; removedOptionId?: string; createdAtIso: string
  }[];
}

export interface RoomVoteOption extends VoteOption {
  packIds: string[];
}

export interface RoomGameContext {
  matchId: string;
  createdBy: string;
  status: "open" | "in_progress";
  activeRoundIndex: number;
  requiredRoundCount?: number;
  startsAtIso: string;
  roster: { playerId: string; displayName?: string }[];
  snapshot: {
    matchId: string;
    rounds: {
      roundId: string;
      timeLimitMs: number;
      questions: {
        questionInstanceId: string;
        packId: string;
        question: {
          id: string;
          type: "multiple_choice" | "true_false";
          correctOptionId?: string;
          correctAnswer?: boolean;
          options?: { id: string }[];
        };
      }[];
    }[];
  };
}

export interface RoomLiveResult {
  matchId: string;
  playerId: string;
  displayName: string;
  revision: number;
  currentRound: number;
  status: "joined" | "playing" | "finished" | "abandoned";
  answers: RoomAnswer[];
  powerCharges?: number;
  powerAwardedRounds?: number[];
  updatedAtIso: string;
}

export interface RoomAnswer {
  questionInstanceId: string;
  questionId: string;
  status: "answered" | "timeout" | "invalidated";
  selectedOptionId?: string | null;
  selectedAnswer?: boolean | null;
  responseTimeMs?: number | null;
  responseOrder?: number;
  correct?: boolean;
  answeredAtIso?: string;
}

export interface RoomStorage {
  get<T>(key: string): T | undefined;
  put<T>(key: string, value: T): unknown;
  delete(key: string): boolean;
}

export type RoomCommand =
  | { id: string; type: "chat.send"; text: string }
  | { id: string; type: "vote.set"; categoryId: string; roundIndex?: number; options?: RoomVoteOption[] }
  | { id: string; type: "reaction.send"; emoji: string }
  | { id: string; type: "question.ready"; questionInstanceId: string }
  | { id: string; type: "power.use"; questionInstanceId: string }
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
  | {
      ok: true; activity: RoomActivityState; message?: RoomChatMessage; responseOrder?: number;
      readyAtIso?: string; remainingMs?: number; nextQuestionInMs?: number; removedOptionId?: string
    }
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
  usedPowerQuestions: Record<string, string[]>;
  pendingRemovedOptions: Record<string, {
    displayName: string; questionInstanceId: string; removedOptionId: string; createdAtIso: string
  }>;
  voteOptions: Record<string, RoomVoteOption[]>;
  gameContext?: RoomGameContext;
  questionReadyAt: Record<string, number>;
}

const TICKET_KEY = "room:tickets";
const STATE_KEY = "room:state";
const MATCH_ID_KEY = "room:match-id";
const TICKET_TTL_MS = 30_000;
const CHAT_COOLDOWN_MS = 1_200;
const VOTE_COOLDOWN_MS = 500;
const REACTION_COOLDOWN_MS = 350;
const MAX_CHAT_MESSAGES = 100;
const MAX_POWER_EVENTS = 50;
const MAX_PENDING_TICKETS = 100;
const MAX_ROOM_CONNECTIONS = 20;
const MAX_PLAYER_CONNECTIONS = 2;
const MAX_ROOM_PLAYERS = 20;
const NEXT_QUESTION_GRACE_MS = 3_000;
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
  return { votes: [], messages: [], reactions: [], results: [], powerUses: [] };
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
    const stored = this.readState();
    const pending = Object.entries(stored.pendingRemovedOptions).map(([key, value]) => {
      const playerId = key.slice(0, key.indexOf(":"));
      return { playerId, ...value };
    });
    const pendingKeys = new Set(pending.map((event) => playerQuestionKey(event.playerId, event.questionInstanceId)));
    const history = stored.activity.powerUses.filter((event) =>
      !pendingKeys.has(playerQuestionKey(event.playerId, event.questionInstanceId))
    );
    const retainedHistoryCount = Math.max(0, MAX_POWER_EVENTS - pending.length);
    const activity = {
      ...stored.activity,
      powerUses: [
        ...(retainedHistoryCount ? history.slice(-retainedHistoryCount) : []),
        ...pending
      ]
    };
    return clone(activity);
  }

  snapshotFor(viewerPlayerId: string): RoomActivityState {
    const activity = this.snapshot();
    const context = this.readState().gameContext;
    if (!context) return activity;
    activity.results = activity.results.map((result) => {
      if (result.playerId === viewerPlayerId) return result;
      return {
        ...result,
        answers: result.answers.map((answer) => {
          const question = context.snapshot.rounds.flatMap((round) => round.questions)
            .find((entry) => entry.questionInstanceId === answer.questionInstanceId);
          const { selectedOptionId: _selectedOptionId, selectedAnswer: _selectedAnswer, ...publicAnswer } = answer;
          return { ...publicAnswer, correct: question ? answerIsCorrect(question, answer) : false };
        })
      };
    });
    return activity;
  }

  hasGameContext(): boolean {
    return this.readState().gameContext !== undefined;
  }

  validateTiebreaker(playerId: string, isAdmin: boolean): { ok: true } | { ok: false; error: string } {
    const stored = this.readState();
    const context = stored.gameContext;
    if (!context || context.status !== "in_progress" ||
        (playerId !== context.createdBy && !isAdmin)) {
      return { ok: false, error: "tiebreaker-unavailable" };
    }
    const roundCount = context.requiredRoundCount ?? context.snapshot.rounds.length;
    if (roundCount >= context.snapshot.rounds.length ||
        !context.roster.every((member) => {
          const result = stored.activity.results.find((item) => item.playerId === member.playerId);
          return result?.status === "finished" && playerHasFinished(context, result.answers);
        })) {
      return { ok: false, error: "tiebreaker-unavailable" };
    }
    const results = this.completedResults(stored, context);
    const ranking = computeRanking({
      snapshot: context.snapshot as unknown as Snapshot,
      results,
      roster: context.roster,
      maxRoundReached: roundCount
    });
    if (ranking.length < 2 || ranking[0]!.points !== ranking[1]!.points ||
        ranking[0]!.roundWins !== ranking[1]!.roundWins ||
        ranking[0]!.correctCount !== ranking[1]!.correctCount) {
      return { ok: false, error: "tiebreaker-unavailable" };
    }
    return { ok: true };
  }

  finalResults(): { ready: boolean; results: ResultFile[] } {
    const stored = this.readState();
    const context = stored.gameContext;
    if (!context || context.status !== "in_progress") return { ready: false, results: [] };
    const results = this.completedResults(stored, context);
    const ready = context.roster.length > 0 && context.roster.every((member) => {
      const result = results.find((entry) => entry.playerId === member.playerId);
      return result?.status === "finished" && playerHasFinished(context, result.answers);
    });
    return ready ? { ready: true, results } : { ready: false, results };
  }

  private completedResults(stored: StoredRoomState, context: RoomGameContext): ResultFile[] {
    return stored.activity.results.flatMap((result) => {
      if (!context.roster.some((member) => member.playerId === result.playerId)) return [];
      return [{
        schemaVersion: "1.0.0" as const,
        matchId: context.matchId,
        playerId: result.playerId,
        revision: result.revision,
        currentRound: result.currentRound,
        status: result.status,
        answers: clone(result.answers),
        ...(result.powerCharges === undefined ? {} : { powerCharges: result.powerCharges }),
        ...(result.powerAwardedRounds === undefined ? {} : { powerAwardedRounds: [...result.powerAwardedRounds] }),
        usedPowerQuestionIds: [...(stored.usedPowerQuestions[result.playerId] ?? [])],
        updatedAtIso: result.updatedAtIso
      }];
    });
  }

  validateAdvance(input: {
    playerId: string;
    isAdmin: boolean;
    rounds: unknown;
    snapshot: unknown;
    activeRoundIndex: number;
    startsAtIso: string;
  }): { ok: true } | { ok: false; error: string } {
    const stored = this.readState();
    const context = stored.gameContext;
    if (!context || context.status !== "in_progress" ||
        (input.playerId !== context.createdBy && !input.isAdmin)) {
      return { ok: false, error: "round-advance-unavailable" };
    }
    const targetIndex = context.activeRoundIndex + 1;
    const requiredRoundCount = context.requiredRoundCount ?? context.snapshot.rounds.length;
    if (input.activeRoundIndex !== targetIndex || targetIndex >= requiredRoundCount ||
        !roundComplete(stored, context, context.activeRoundIndex)) {
      return { ok: false, error: "round-advance-unavailable" };
    }

    const voteRoundNumber = targetIndex + 1;
    const voteOptions = stored.voteOptions[String(voteRoundNumber)];
    if (!voteOptions?.length) return { ok: false, error: "round-vote-not-ready" };
    const votes = stored.activity.votes.filter((vote) => vote.roundIndex === voteRoundNumber);
    if (!context.roster.every((member) => votes.some((vote) => vote.playerId === member.playerId))) {
      return { ok: false, error: "round-vote-incomplete" };
    }
    const points = pointsThroughRound(stored, context, context.activeRoundIndex);
    const standings = context.roster.map((member) => ({
      playerId: member.playerId,
      points: points.get(member.playerId) ?? 0
    }));
    const tally = computeWeightedCategoryTally(voteOptions, votes, standings);
    const winner = chooseWinningCategory(voteOptions, tally);
    if (!winner) return { ok: false, error: "round-vote-not-ready" };

    if (!Array.isArray(input.rounds) || input.rounds.length !== context.snapshot.rounds.length ||
        !isRecord(input.snapshot) || input.snapshot.matchId !== context.matchId ||
        !Array.isArray(input.snapshot.rounds) || input.snapshot.rounds.length !== input.rounds.length ||
        !Number.isInteger(input.activeRoundIndex) || !isDateTime(input.startsAtIso)) {
      return { ok: false, error: "round-advance-unavailable" };
    }
    const rounds = input.rounds as Record<string, unknown>[];
    const nextSnapshot = input.snapshot as { rounds: Record<string, unknown>[] };
    const nextRound = rounds[targetIndex];
    const nextSnapshotRound = nextSnapshot.rounds[targetIndex];
    if (!isRecord(nextRound) || !isRecord(nextSnapshotRound) ||
        nextRound.roundId !== context.snapshot.rounds[targetIndex]?.roundId ||
        nextSnapshotRound.roundId !== nextRound.roundId ||
        !isRecord(nextRound.theme) || !Array.isArray(nextRound.theme.packIds) ||
        !Array.isArray(nextSnapshotRound.questions) || !Number.isInteger(nextRound.quantity) ||
        nextSnapshotRound.questions.length !== nextRound.quantity) {
      return { ok: false, error: "round-category-mismatch" };
    }
    const selectedPackIds = sortedUniqueStrings(nextRound.theme.packIds);
    const winningPackIds = sortedUniqueStrings(winner.packIds);
    if (!selectedPackIds || !winningPackIds || !sameStrings(selectedPackIds, winningPackIds) ||
        nextSnapshotRound.questions.some((question) =>
          !isRecord(question) || typeof question.packId !== "string" || !winningPackIds.includes(question.packId)
        )) {
      return { ok: false, error: "round-category-mismatch" };
    }
    for (let index = 0; index < context.snapshot.rounds.length; index += 1) {
      if (index !== targetIndex && JSON.stringify(nextSnapshot.rounds[index]) !== JSON.stringify(context.snapshot.rounds[index])) {
        return { ok: false, error: "round-snapshot-changed" };
      }
    }
    return { ok: true };
  }

  clear(): void {
    this.storage.delete(TICKET_KEY);
    this.storage.delete(STATE_KEY);
    this.storage.delete(MATCH_ID_KEY);
  }

  setGameContext(context: RoomGameContext): void {
    if (!validRoomGameContext(context)) throw new Error("invalid-room-game-context");
    const storedMatchId = this.storage.get<string>(MATCH_ID_KEY);
    if (storedMatchId && context.matchId !== storedMatchId) throw new Error("room-match-id-conflict");
    const stored = this.readState();
    const hadGameContext = stored.gameContext !== undefined;
    if (stored.gameContext && context.activeRoundIndex < stored.gameContext.activeRoundIndex) {
      throw new Error("room-round-regression");
    }
    if (!hadGameContext) {
      // Old lobby clients could write result files before a game began. Do not
      // import their answers or powers into the new server-authoritative game.
      stored.activity.results = [];
      stored.activity.powerUses = [];
      stored.activity.votes = stored.activity.votes.filter((vote) => vote.roundIndex === undefined);
      stored.usedPowerQuestions = {};
      stored.pendingRemovedOptions = {};
      stored.voteOptions = {};
      stored.questionReadyAt = {};
    }
    const previousRound = stored.gameContext?.activeRoundIndex;
    stored.gameContext = clone(context);
    if (previousRound !== context.activeRoundIndex) stored.questionReadyAt = {};
    this.storage.put(MATCH_ID_KEY, context.matchId);
    this.storage.put(STATE_KEY, stored);
  }

  activateTiebreaker(activeRoundIndex: number, startsAtIso: string): void {
    const stored = this.readState();
    const context = stored.gameContext;
    if (context?.status === "in_progress" && context.activeRoundIndex === activeRoundIndex &&
        context.startsAtIso === startsAtIso) return;
    if (!context || context.status !== "in_progress" || !Number.isInteger(activeRoundIndex) ||
        activeRoundIndex !== (context.requiredRoundCount ?? context.snapshot.rounds.length) ||
        activeRoundIndex <= context.activeRoundIndex || activeRoundIndex >= context.snapshot.rounds.length ||
        !roundComplete(stored, context, context.activeRoundIndex) || !isDateTime(startsAtIso)) {
      throw new Error("tiebreaker-context-unavailable");
    }
    this.setGameContext({
      ...context,
      activeRoundIndex,
      requiredRoundCount: context.snapshot.rounds.length,
      startsAtIso
    });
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
      if (!categoryId || categoryId.length > 80 || /[\u0000-\u001f\u007f]/.test(categoryId) ||
          (command.roundIndex !== undefined && (!Number.isInteger(command.roundIndex) || command.roundIndex < 1 || command.roundIndex > 100))) {
        return this.failure("invalid-category", stored.activity);
      }
      if (command.roundIndex !== undefined) {
        const context = stored.gameContext;
        const options = normalizeVoteOptions(command.options);
        const voteRoundNumber = context ? context.activeRoundIndex + 2 : 0;
        const requiredRoundCount = context?.requiredRoundCount ?? context?.snapshot.rounds.length ?? 0;
        if (!context || context.status !== "in_progress" || command.roundIndex !== voteRoundNumber ||
            command.roundIndex - 1 >= requiredRoundCount ||
            !roundComplete(stored, context, context.activeRoundIndex) || !options?.some((option) => option.id === categoryId)) {
          return this.failure("invalid-category-vote", stored.activity);
        }
        const key = String(command.roundIndex);
        const existingOptions = stored.voteOptions[key];
        if (existingOptions && JSON.stringify(existingOptions) !== JSON.stringify(options)) {
          return this.failure("vote-options-conflict", stored.activity);
        }
        // Only the match creator can publish the shared option set. Otherwise an
        // early participant could pin arbitrary categories before the host's UI
        // submits the deterministic choices for this round.
        if (!existingOptions && identity.playerId !== context.createdBy) {
          return this.failure("vote-options-not-ready", stored.activity);
        }
        if (!existingOptions) stored.voteOptions[key] = options;
        const previousVote = stored.activity.votes.find((vote) =>
          vote.playerId === identity.playerId && vote.roundIndex === command.roundIndex
        );
        const everyPlayerVoted = context.roster.every((member) => stored.activity.votes.some((vote) =>
          vote.playerId === member.playerId && vote.roundIndex === command.roundIndex
        ));
        if (everyPlayerVoted && previousVote && previousVote.categoryId !== categoryId) {
          return this.failure("vote-closed", stored.activity);
        }
        if (everyPlayerVoted && previousVote) return { ok: true, activity: clone(stored.activity) };
      }
      const last = stored.lastVoteAt[identity.playerId];
      if (last !== undefined && now - last < VOTE_COOLDOWN_MS) {
        return this.failure("vote-rate-limited", stored.activity);
      }
      stored.activity.votes = stored.activity.votes.filter((vote) =>
        vote.playerId !== identity.playerId || vote.roundIndex !== command.roundIndex
      );
      stored.activity.votes.push({
        playerId: identity.playerId,
        displayName: identity.displayName,
        categoryId,
        ...(command.roundIndex === undefined ? {} : { roundIndex: command.roundIndex }),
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

    if (command.type === "question.ready") {
      const context = stored.gameContext;
      const expected = context ? expectedQuestion(stored, context, identity.playerId) : null;
      if (!context || context.status !== "in_progress" ||
          !context.roster.some((member) => member.playerId === identity.playerId)) {
        return this.failure("room-context-unavailable", stored.activity);
      }
      if (Date.parse(context.startsAtIso) > now) {
        return this.failure("question-not-started", stored.activity);
      }
      if (!expected || expected.questionInstanceId !== command.questionInstanceId) {
        return this.failure("question-not-current", stored.activity);
      }
      const readyKey = playerQuestionKey(identity.playerId, command.questionInstanceId);
      const availableAt = questionAvailableAt(stored, context, identity.playerId, command.questionInstanceId);
      if (availableAt === null) return this.failure("question-not-started", stored.activity);
      if (availableAt > now) return this.failure("question-not-started", stored.activity);
      if (stored.questionReadyAt[readyKey] === undefined) stored.questionReadyAt[readyKey] = availableAt;
      this.storage.put(STATE_KEY, stored);
      const timeLimitMs = context.snapshot.rounds[context.activeRoundIndex]?.timeLimitMs ?? 0;
      const remainingMs = Math.max(0, timeLimitMs - Math.max(0, now - stored.questionReadyAt[readyKey]!));
      return {
        ok: true,
        activity: clone(stored.activity),
        readyAtIso: new Date(stored.questionReadyAt[readyKey]!).toISOString(),
        remainingMs
      };
    }

    if (command.type === "power.use") {
      const context = stored.gameContext;
      const question = context ? currentSnapshotQuestion(context, command.questionInstanceId) : null;
      const expected = context ? expectedQuestion(stored, context, identity.playerId) : null;
      const readyKey = playerQuestionKey(identity.playerId, command.questionInstanceId);
      if (!context || context.status !== "in_progress" ||
          !context.roster.some((member) => member.playerId === identity.playerId) ||
          !question || question.question.type !== "multiple_choice" ||
          expected?.questionInstanceId !== command.questionInstanceId || stored.questionReadyAt[readyKey] === undefined ||
          now - stored.questionReadyAt[readyKey]! > (context.snapshot.rounds[context.activeRoundIndex]?.timeLimitMs ?? 0)) {
        return this.failure("invalid-power-use", stored.activity);
      }
      const wrongOptions = (question.question.options ?? []).filter((option) => option.id !== question.question.correctOptionId);
      if (wrongOptions.length === 0) return this.failure("invalid-power-use", stored.activity);
      const usedByPlayer = stored.usedPowerQuestions[identity.playerId] ?? [];
      if (usedByPlayer.includes(command.questionInstanceId)) {
        return this.failure("power-already-used", stored.activity);
      }
      const ownerResultIndex = stored.activity.results.findIndex((result) => result.playerId === identity.playerId);
      const ownerResult = stored.activity.results[ownerResultIndex];
      if (!ownerResult || (ownerResult.powerCharges ?? 0) <= 0) {
        return this.failure("no-power-charges", stored.activity);
      }
      stored.activity.results[ownerResultIndex] = {
        ...ownerResult,
        powerCharges: Math.max(0, (ownerResult.powerCharges ?? 0) - 1)
      };
      stored.usedPowerQuestions[identity.playerId] = [...usedByPlayer, command.questionInstanceId].slice(-MAX_RESULT_ANSWERS);
      const random = crypto.getRandomValues(new Uint32Array(1))[0]!;
      const removedOptionId = wrongOptions[random % wrongOptions.length]!.id;
      const key = playerQuestionKey(identity.playerId, command.questionInstanceId);
      stored.pendingRemovedOptions[key] = {
        displayName: identity.displayName,
        questionInstanceId: command.questionInstanceId,
        removedOptionId,
        createdAtIso: nowIso
      };
      stored.activity.powerUses.push({
        playerId: identity.playerId,
        displayName: identity.displayName,
        questionInstanceId: command.questionInstanceId,
        removedOptionId,
        createdAtIso: nowIso
      });
      stored.activity.powerUses = stored.activity.powerUses.slice(-MAX_POWER_EVENTS);
      this.storage.put(STATE_KEY, stored);
      return {
        ok: true,
        activity: clone(stored.activity),
        removedOptionId
      };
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
      let responseOrder: number | undefined;
      let acceptedAnswer = clone(command.answer);
      if (answerIndex >= 0) {
        const recordedAnswer = answers[answerIndex]!;
        if (!sameSubmittedAnswer(recordedAnswer, command.answer)) {
          return this.failure("answer-already-recorded", stored.activity);
        }
        responseOrder = recordedAnswer.responseOrder;
      }
      else if (answers.length >= MAX_RESULT_ANSWERS) return this.failure("result-capacity", stored.activity);
      else {
        const context = stored.gameContext;
        if (!context || context.status !== "in_progress") {
          return this.failure("room-context-unavailable", stored.activity);
        }
        if (command.currentRound !== context.activeRoundIndex + 1) {
          return this.failure("question-not-current", stored.activity);
        }
        const question = currentSnapshotQuestion(context, command.answer.questionInstanceId);
        const expected = expectedQuestion(stored, context, identity.playerId);
        if (!question || expected?.questionInstanceId !== question.questionInstanceId ||
            question.question.id !== command.answer.questionId) {
          return this.failure("question-not-current", stored.activity);
        }
        const readyKey = playerQuestionKey(identity.playerId, question.questionInstanceId);
        if (command.answer.status === "answered") {
          const readyAt = stored.questionReadyAt[readyKey];
          if (readyAt === undefined) return this.failure("question-not-started", stored.activity);
          const elapsedMs = Math.max(0, now - readyAt);
          const timeLimitMs = context.snapshot.rounds[context.activeRoundIndex]?.timeLimitMs ?? 0;
          if (elapsedMs > timeLimitMs) return this.failure("answer-time-expired", stored.activity);
          if (!answerMatchesQuestion(question, command.answer)) {
            return this.failure("invalid-answer-for-question", stored.activity);
          }
          const removedOptionId = stored.pendingRemovedOptions[readyKey]?.removedOptionId;
          if (removedOptionId && command.answer.selectedOptionId === removedOptionId) {
            return this.failure("invalid-answer-for-question", stored.activity);
          }
          acceptedAnswer = {
            ...acceptedAnswer,
            correct: answerIsCorrect(question, command.answer),
            responseTimeMs: elapsedMs,
            answeredAtIso: nowIso
          };
          responseOrder = Math.max(0, ...stored.activity.results.flatMap((result) =>
            result.answers.filter((existingAnswer) => existingAnswer.questionInstanceId === question.questionInstanceId)
              .map((existingAnswer) => existingAnswer.responseOrder ?? 0)
          )) + 1;
        }
        else {
          acceptedAnswer = {
            ...acceptedAnswer, selectedOptionId: null, selectedAnswer: null,
            responseTimeMs: null, correct: false, answeredAtIso: nowIso
          };
        }
        delete stored.questionReadyAt[readyKey];
        delete stored.pendingRemovedOptions[readyKey];
        answers.push({ ...acceptedAnswer, ...(responseOrder == null ? {} : { responseOrder }) });
      }

      const result: RoomLiveResult = {
        matchId: expectedMatchId,
        playerId: identity.playerId,
        displayName: identity.displayName,
        revision: Math.max(existing?.revision ?? 0, command.revision),
        currentRound: Math.max(existing?.currentRound ?? 0, (stored.gameContext?.activeRoundIndex ?? 0) + 1),
        status: existing?.status === "finished"
          ? "finished"
          : stored.gameContext && playerHasFinished(stored.gameContext, answers) ? "finished" : "playing",
        answers,
        powerCharges: existing?.powerCharges ?? 0,
        ...(existing?.powerAwardedRounds?.length ? { powerAwardedRounds: existing.powerAwardedRounds } : {}),
        updatedAtIso: command.updatedAtIso
      };
      stored.activity.results = [
        ...stored.activity.results.filter((item) => item.playerId !== identity.playerId), result
      ];
      if (stored.gameContext) awardCompletedRoundPowers(stored, stored.gameContext);
      this.storage.put(STATE_KEY, stored);
      const context = stored.gameContext;
      const round = context?.snapshot.rounds[context.activeRoundIndex];
      const currentIndex = round?.questions.findIndex((question) =>
        question.questionInstanceId === command.answer.questionInstanceId
      ) ?? -1;
      const nextQuestion = currentIndex >= 0 ? round?.questions[currentIndex + 1] : undefined;
      const nextAvailableAt = context && nextQuestion
        ? questionAvailableAt(stored, context, identity.playerId, nextQuestion.questionInstanceId)
        : null;
      return {
        ok: true,
        activity: clone(stored.activity),
        ...(responseOrder == null ? {} : { responseOrder }),
        ...(nextAvailableAt == null ? {} : { nextQuestionInMs: Math.max(0, nextAvailableAt - now) })
      };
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
      return {
        activity: emptyActivity(), lastChatAt: {}, lastVoteAt: {}, lastReactionAt: {},
        usedPowerQuestions: {}, pendingRemovedOptions: {}, voteOptions: {}, questionReadyAt: {}
      };
    }
    return {
      activity: {
        votes: Array.isArray(existing.activity.votes) ? existing.activity.votes : [],
        messages: existing.activity.messages.slice(-MAX_CHAT_MESSAGES),
        reactions: Array.isArray(existing.activity.reactions) ? existing.activity.reactions : [],
        results: Array.isArray(existing.activity.results) ? existing.activity.results : [],
        powerUses: Array.isArray(existing.activity.powerUses) ? existing.activity.powerUses.slice(-MAX_POWER_EVENTS) : []
      },
      lastChatAt: existing.lastChatAt && typeof existing.lastChatAt === "object" ? existing.lastChatAt : {},
      lastVoteAt: existing.lastVoteAt && typeof existing.lastVoteAt === "object" ? existing.lastVoteAt : {},
      lastReactionAt: existing.lastReactionAt && typeof existing.lastReactionAt === "object" ? existing.lastReactionAt : {},
      usedPowerQuestions: existing.usedPowerQuestions && typeof existing.usedPowerQuestions === "object"
        ? existing.usedPowerQuestions : {},
      pendingRemovedOptions: existing.pendingRemovedOptions && typeof existing.pendingRemovedOptions === "object"
        ? existing.pendingRemovedOptions : {},
      voteOptions: existing.voteOptions && typeof existing.voteOptions === "object"
        ? existing.voteOptions : {},
      ...(validRoomGameContext(existing.gameContext) ? { gameContext: existing.gameContext } : {}),
      questionReadyAt: existing.questionReadyAt && typeof existing.questionReadyAt === "object"
        ? existing.questionReadyAt : {}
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

function sameSubmittedAnswer(first: RoomAnswer, next: RoomAnswer): boolean {
  return first.questionId === next.questionId && first.status === next.status &&
    (first.selectedOptionId ?? null) === (next.selectedOptionId ?? null) &&
    (first.selectedAnswer ?? null) === (next.selectedAnswer ?? null);
}

function playerQuestionKey(playerId: string, questionInstanceId: string): string {
  return `${playerId}:${questionInstanceId}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function normalizeVoteOptions(value: unknown): RoomVoteOption[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > 3) return null;
  const options: RoomVoteOption[] = [];
  const ids = new Set<string>();
  for (const raw of value) {
    if (!isRecord(raw) || typeof raw.id !== "string" || !raw.id.trim() || raw.id.length > 80 ||
        /[\u0000-\u001f\u007f]/.test(raw.id) || typeof raw.label !== "string" || !raw.label.trim() ||
        raw.label.length > 80 || !Array.isArray(raw.packIds) || raw.packIds.length < 1 || raw.packIds.length > 100 ||
        raw.packIds.some((packId) => typeof packId !== "string" || !/^[A-Za-z0-9._-]{1,120}$/.test(packId)) ||
        ids.has(raw.id)) return null;
    const packIds = [...new Set(raw.packIds as string[])].sort();
    if (packIds.length !== raw.packIds.length) return null;
    ids.add(raw.id);
    options.push({ id: raw.id, label: raw.label.trim(), packIds });
  }
  return options.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

function sortedUniqueStrings(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > 100 ||
      value.some((entry) => typeof entry !== "string" || !/^[A-Za-z0-9._-]{1,120}$/.test(entry))) return null;
  const result = [...new Set(value as string[])].sort();
  return result.length === value.length ? result : null;
}

function sameStrings(first: readonly string[], second: readonly string[]): boolean {
  return first.length === second.length && first.every((value, index) => value === second[index]);
}

function validRoomGameContext(value: unknown): value is RoomGameContext {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const context = value as RoomGameContext;
  if (!MATCH_ID_PATTERN.test(context.matchId) || context.snapshot?.matchId !== context.matchId ||
      !/^[A-Za-z0-9_-]{1,120}$/.test(context.createdBy) ||
      (context.status !== "open" && context.status !== "in_progress") ||
      !Number.isInteger(context.activeRoundIndex) || context.activeRoundIndex < 0 ||
      !Array.isArray(context.roster) || context.roster.length < 1 || context.roster.length > MAX_ROOM_PLAYERS ||
      !Array.isArray(context.snapshot.rounds) || context.snapshot.rounds.length < 1 ||
      context.activeRoundIndex >= context.snapshot.rounds.length || !isDateTime(context.startsAtIso)) return false;
  const requiredRoundCount = context.requiredRoundCount ?? context.snapshot.rounds.length;
  if (!Number.isInteger(requiredRoundCount) || requiredRoundCount < 1 || requiredRoundCount > context.snapshot.rounds.length) return false;
  const rosterIds = context.roster.map((member) => member.playerId);
  if (new Set(rosterIds).size !== rosterIds.length ||
      rosterIds.some((id) => !/^jogador_[A-Za-z0-9_-]{1,120}$/.test(id))) return false;
  const questionIds = new Set<string>();
  for (const round of context.snapshot.rounds) {
    if (!round || typeof round.roundId !== "string" || !Number.isInteger(round.timeLimitMs) ||
        round.timeLimitMs < 1 || round.timeLimitMs > 60_000 || !Array.isArray(round.questions) || !round.questions.length) return false;
    for (const snapshotQuestion of round.questions) {
      const question = snapshotQuestion?.question;
      if (!snapshotQuestion || typeof snapshotQuestion.questionInstanceId !== "string" ||
          questionIds.has(snapshotQuestion.questionInstanceId) || !question || typeof question.id !== "string") return false;
      questionIds.add(snapshotQuestion.questionInstanceId);
      if (question.type === "multiple_choice") {
        if (!Array.isArray(question.options) || question.options.length < 2 || question.options.length > 4 ||
            !question.options.some((option) => option.id === question.correctOptionId) ||
            question.options.some((option) => !["a", "b", "c", "d"].includes(option.id))) return false;
      } else if (question.type !== "true_false" || typeof question.correctAnswer !== "boolean") return false;
    }
  }
  return true;
}

function currentSnapshotQuestion(context: RoomGameContext, questionInstanceId: string) {
  return context.snapshot.rounds[context.activeRoundIndex]?.questions.find((question) =>
    question.questionInstanceId === questionInstanceId
  ) ?? null;
}

function expectedQuestion(stored: StoredRoomState, context: RoomGameContext, playerId: string) {
  const round = context.snapshot.rounds[context.activeRoundIndex];
  if (!round) return null;
  const result = stored.activity.results.find((item) => item.playerId === playerId);
  const completed = new Set((result?.answers ?? []).map((answer) => answer.questionInstanceId));
  return round.questions.find((question) => !completed.has(question.questionInstanceId)) ?? null;
}

/** Server-owned availability time: round start, then a short feedback interval after each accepted answer. */
function questionAvailableAt(
  stored: StoredRoomState,
  context: RoomGameContext,
  playerId: string,
  questionInstanceId: string
): number | null {
  const round = context.snapshot.rounds[context.activeRoundIndex];
  if (!round) return null;
  const index = round.questions.findIndex((question) => question.questionInstanceId === questionInstanceId);
  if (index < 0) return null;
  if (index === 0) return Date.parse(context.startsAtIso);
  const previous = round.questions[index - 1];
  const result = stored.activity.results.find((item) => item.playerId === playerId);
  const answer = result?.answers.find((item) => item.questionInstanceId === previous?.questionInstanceId);
  if (!answer?.answeredAtIso || !isDateTime(answer.answeredAtIso)) return null;
  return Date.parse(answer.answeredAtIso) + NEXT_QUESTION_GRACE_MS;
}

function answerMatchesQuestion(
  snapshotQuestion: NonNullable<ReturnType<typeof currentSnapshotQuestion>>,
  answer: RoomAnswer
): boolean {
  if (snapshotQuestion.question.type === "multiple_choice") {
    return typeof answer.selectedOptionId === "string" &&
      snapshotQuestion.question.options?.some((option) => option.id === answer.selectedOptionId) === true &&
      answer.selectedAnswer == null;
  }
  return typeof answer.selectedAnswer === "boolean" && answer.selectedOptionId == null;
}

function answerIsCorrect(
  snapshotQuestion: NonNullable<ReturnType<typeof currentSnapshotQuestion>>,
  answer: RoomAnswer
): boolean {
  if (answer.status !== "answered") return false;
  return snapshotQuestion.question.type === "multiple_choice"
    ? answer.selectedOptionId === snapshotQuestion.question.correctOptionId
    : answer.selectedAnswer === snapshotQuestion.question.correctAnswer;
}

function roundComplete(stored: StoredRoomState, context: RoomGameContext, roundIndex: number): boolean {
  const round = context.snapshot.rounds[roundIndex];
  if (!round) return false;
  return context.roster.every((member) => {
    const result = stored.activity.results.find((item) => item.playerId === member.playerId);
    const completed = new Set((result?.answers ?? []).map((answer) => answer.questionInstanceId));
    return round.questions.every((question) => completed.has(question.questionInstanceId));
  });
}

function pointsThroughRound(
  stored: StoredRoomState,
  context: RoomGameContext,
  finalRoundIndex: number
): Map<string, number> {
  const points = new Map(context.roster.map((member) => [member.playerId, 0]));
  for (let roundIndex = 0; roundIndex <= finalRoundIndex; roundIndex += 1) {
    const round = context.snapshot.rounds[roundIndex];
    if (!round) continue;
    const roundPoints = new Map(context.roster.map((member) => [member.playerId, 0]));
    for (const question of round.questions) {
      const candidates = stored.activity.results.flatMap((result) => {
        if (!points.has(result.playerId)) return [];
        const answer = result.answers.find((item) => item.questionInstanceId === question.questionInstanceId);
        if (!answer || answer.status !== "answered" || answer.responseOrder == null ||
            answer.responseTimeMs == null || answer.responseTimeMs > round.timeLimitMs ||
            !answerIsCorrect(question, answer)) return [];
        return [{ playerId: result.playerId, responseOrder: answer.responseOrder }];
      }).sort((a, b) => a.responseOrder - b.responseOrder || a.playerId.localeCompare(b.playerId));
      let place = 1;
      for (let index = 0; index < candidates.length;) {
        let end = index + 1;
        while (end < candidates.length && candidates[end]!.responseOrder === candidates[index]!.responseOrder) end += 1;
        const awarded = [10, 8, 6, 4][Math.min(place - 1, 3)]!;
        for (const candidate of candidates.slice(index, end)) {
          roundPoints.set(candidate.playerId, (roundPoints.get(candidate.playerId) ?? 0) + awarded);
        }
        place += end - index;
        index = end;
      }
    }
    const best = Math.max(0, ...roundPoints.values());
    if (best > 0) {
      for (const [playerId, score] of roundPoints) {
        if (score === best) roundPoints.set(playerId, score + 1);
      }
    }
    for (const [playerId, score] of roundPoints) points.set(playerId, (points.get(playerId) ?? 0) + score);
  }
  return points;
}

function awardCompletedRoundPowers(stored: StoredRoomState, context: RoomGameContext): void {
  for (let roundIndex = 0; roundIndex <= context.activeRoundIndex; roundIndex += 1) {
    if (!roundComplete(stored, context, roundIndex)) continue;
    const roundNumber = roundIndex + 1;
    const pending = stored.activity.results.filter((result) =>
      context.roster.some((member) => member.playerId === result.playerId) &&
      !(result.powerAwardedRounds ?? []).includes(roundNumber)
    );
    if (!pending.length) continue;
    const points = pointsThroughRound(stored, context, roundIndex);
    const lowest = Math.min(...context.roster.map((member) => points.get(member.playerId) ?? 0));
    stored.activity.results = stored.activity.results.map((result) => {
      if (!context.roster.some((member) => member.playerId === result.playerId)) return result;
      const awards = new Set(result.powerAwardedRounds ?? []);
      if (awards.has(roundNumber)) return result;
      awards.add(roundNumber);
      const isLast = (points.get(result.playerId) ?? 0) === lowest;
      return {
        ...result,
        powerCharges: Math.min(3, (result.powerCharges ?? 0) + (isLast ? 1 : 0)),
        powerAwardedRounds: [...awards].sort((a, b) => a - b)
      };
    });
  }
}

function playerHasFinished(context: RoomGameContext, answers: RoomAnswer[]): boolean {
  const requiredRoundCount = context.requiredRoundCount ?? context.snapshot.rounds.length;
  const answeredIds = new Set(answers.map((answer) => answer.questionInstanceId));
  return context.snapshot.rounds.slice(0, requiredRoundCount).every((round) =>
    round.questions.every((question) => answeredIds.has(question.questionInstanceId))
  );
}

function isDateTime(value: unknown): value is string {
  return typeof value === "string" && value.length <= 40 && Number.isFinite(Date.parse(value));
}
