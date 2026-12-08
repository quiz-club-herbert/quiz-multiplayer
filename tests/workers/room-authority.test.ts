import { describe, expect, it } from "vitest";
import {
  RoomStateStore,
  type RoomGameContext,
  type RoomCommand,
  type RoomIdentity,
  type RoomStorage
} from "../../workers/firebase-admin-api/src/room-state.js";

class MemoryRoomStorage implements RoomStorage {
  private readonly values = new Map<string, unknown>();
  get<T>(key: string): T | undefined { return this.values.get(key) as T | undefined; }
  put<T>(key: string, value: T): void { this.values.set(key, structuredClone(value)); }
  delete(key: string): boolean { return this.values.delete(key); }
}

const ana: RoomIdentity = { uid: "uid-ana", playerId: "jogador_uid-ana", displayName: "Ana" };
const bia: RoomIdentity = { uid: "uid-bia", playerId: "jogador_uid-bia", displayName: "Bia" };
const matchId = "partida_abc123";

function context(roster: RoomIdentity[] = [ana, bia], startsAt = 10_000): RoomGameContext {
  return {
    matchId,
    createdBy: ana.playerId,
    status: "in_progress",
    activeRoundIndex: 0,
    startsAtIso: new Date(startsAt).toISOString(),
    roster: roster.map(({ playerId, displayName }) => ({ playerId, displayName })),
    snapshot: {
      matchId,
      rounds: [
        { roundId: "round_01", timeLimitMs: 1_000, questions: [{
          questionInstanceId: "round_01_q001", packId: "geografia",
          question: { id: "q1", type: "multiple_choice", correctOptionId: "a", options: [{ id: "a" }, { id: "b" }] }
        }] },
        { roundId: "round_02", timeLimitMs: 1_000, questions: [{
          questionInstanceId: "round_02_q001", packId: "geografia",
          question: { id: "q2", type: "true_false", correctAnswer: true }
        }] }
      ]
    }
  };
}

describe("authoritative live quiz rules", () => {
  it("clears client-written lobby results before the room accepts its first game context", () => {
    const storage = new MemoryRoomStorage();
    storage.put("room:match-id", matchId);
    storage.put("room:state", {
      activity: {
        votes: [], messages: [{ id: "old-chat", playerId: ana.playerId, displayName: "Ana", text: "oi", createdAtIso: new Date(0).toISOString() }],
        reactions: [], powerUses: [], results: [{
          matchId, playerId: ana.playerId, displayName: ana.displayName, revision: 1,
          currentRound: 1, status: "playing", answers: [], powerCharges: 3,
          powerAwardedRounds: [1, 2, 3], updatedAtIso: new Date(0).toISOString()
        }]
      },
      lastChatAt: {}, lastVoteAt: {}, lastReactionAt: {}, usedPowerQuestions: {},
      pendingRemovedOptions: {}, voteOptions: {}, questionReadyAt: {}
    });
    const store = new RoomStateStore(storage);
    store.setGameContext(context([ana]));

    expect(store.snapshot().results).toEqual([]);
    expect(store.snapshot().messages).toHaveLength(1);
  });

  it("rejects future answers and derives answer time and order on the server", () => {
    let now = 10_000;
    const store = new RoomStateStore(new MemoryRoomStorage(), () => now);
    store.issueTicket(ana, "https://quiz-club-herbert.github.io", matchId);
    store.setGameContext(context([ana], 10_100));

    const future = store.applyCommand(ana, {
      id: "future", type: "result.update", matchId, revision: 1, currentRound: 3,
      status: "playing", updatedAtIso: new Date(now).toISOString(),
      answer: { questionInstanceId: "round_02_q001", questionId: "q2", status: "answered", selectedOptionId: "b", responseTimeMs: 0 }
    });
    expect(future).toMatchObject({ ok: false, error: "question-not-current" });

    expect(store.applyCommand(ana, {
      id: "ready", type: "question.ready", questionInstanceId: "round_01_q001"
    })).toMatchObject({ ok: false, error: "question-not-started" });
    now += 100;
    expect(store.applyCommand(ana, {
      id: "ready-again", type: "question.ready", questionInstanceId: "round_01_q001"
    })).toMatchObject({ ok: true, remainingMs: 1_000 });
    now += 350;
    expect(store.applyCommand(ana, {
      id: "ready-after-reconnect", type: "question.ready", questionInstanceId: "round_01_q001"
    })).toMatchObject({ ok: true, remainingMs: 650 });
    const accepted = store.applyCommand(ana, {
      id: "answer", type: "result.update", matchId, revision: 1, currentRound: 1,
      status: "playing", updatedAtIso: new Date(now).toISOString(),
      answer: { questionInstanceId: "round_01_q001", questionId: "q1", status: "answered", selectedOptionId: "a", responseTimeMs: 0 }
    });

    expect(accepted).toMatchObject({ ok: true, responseOrder: 1 });
    expect(store.snapshot().results[0]?.answers[0]).toMatchObject({ responseTimeMs: 350, responseOrder: 1 });
  });

  it("does not give a player a fresh timer by delaying question.ready", () => {
    let now = 10_000;
    const store = new RoomStateStore(new MemoryRoomStorage(), () => now);
    store.issueTicket(ana, "https://quiz-club-herbert.github.io", matchId);
    store.setGameContext(context([ana], now));

    now += 900;
    expect(store.applyCommand(ana, {
      id: "late-ready", type: "question.ready", questionInstanceId: "round_01_q001"
    })).toMatchObject({ ok: true, remainingMs: 100 });
    now += 101;
    expect(store.applyCommand(ana, {
      id: "late-answer", type: "result.update", matchId, revision: 1, currentRound: 1,
      status: "playing", updatedAtIso: new Date(now).toISOString(),
      answer: { questionInstanceId: "round_01_q001", questionId: "q1", status: "answered", selectedOptionId: "a" }
    })).toMatchObject({ ok: false, error: "answer-time-expired" });
  });

  it("awards one server-calculated charge only after everyone finishes, to last place", () => {
    let now = 10_000;
    const store = new RoomStateStore(new MemoryRoomStorage(), () => now);
    store.issueTicket(ana, "https://quiz-club-herbert.github.io", matchId);
    store.setGameContext(context());

    for (const player of [ana, bia]) {
      expect(store.applyCommand(player, {
        id: `ready-${player.playerId}`, type: "question.ready", questionInstanceId: "round_01_q001"
      }).ok).toBe(true);
    }
    store.applyCommand(ana, {
      id: "wrong", type: "result.update", matchId, revision: 1, currentRound: 1,
      status: "playing", updatedAtIso: new Date(now).toISOString(), powerCharges: 3,
      powerAwardedRounds: [1, 2, 3],
      answer: { questionInstanceId: "round_01_q001", questionId: "q1", status: "answered", selectedOptionId: "b", responseTimeMs: 0 }
    } as unknown as RoomCommand);

    expect(store.snapshot().results.find((result) => result.playerId === ana.playerId)?.powerCharges ?? 0).toBe(0);
    now += 200;
    store.applyCommand(bia, {
      id: "correct", type: "result.update", matchId, revision: 1, currentRound: 1,
      status: "playing", updatedAtIso: new Date(now).toISOString(),
      answer: { questionInstanceId: "round_01_q001", questionId: "q1", status: "answered", selectedOptionId: "a", responseTimeMs: 0 }
    });

    expect(store.snapshot().results.find((result) => result.playerId === ana.playerId))
      .toMatchObject({ powerCharges: 1, powerAwardedRounds: [1] });
    expect(store.snapshot().results.find((result) => result.playerId === bia.playerId))
      .toMatchObject({ powerCharges: 0, powerAwardedRounds: [1] });
  });

  it("checks power eligibility against the snapshot, not a client-declared question type", () => {
    let now = 10_000;
    const store = new RoomStateStore(new MemoryRoomStorage(), () => now);
    store.issueTicket(ana, "https://quiz-club-herbert.github.io", matchId);
    const game = context([ana]);
    store.setGameContext(game);
    store.applyCommand(ana, {
      id: "ready-one", type: "question.ready", questionInstanceId: "round_01_q001"
    });
    store.applyCommand(ana, {
      id: "wrong-one", type: "result.update", matchId, revision: 1, currentRound: 1,
      status: "playing", updatedAtIso: new Date(now).toISOString(),
      answer: { questionInstanceId: "round_01_q001", questionId: "q1", status: "answered", selectedOptionId: "b", responseTimeMs: 0 }
    });
    store.setGameContext({ ...game, activeRoundIndex: 1, startsAtIso: new Date(now).toISOString() });
    store.applyCommand(ana, {
      id: "ready-two", type: "question.ready", questionInstanceId: "round_02_q001"
    });

    expect(store.applyCommand(ana, {
      id: "power-on-true-false", type: "power.use", questionInstanceId: "round_02_q001"
    })).toMatchObject({ ok: false, error: "invalid-power-use" });
  });

  it("keeps an active removed option authoritative after old power notices rotate out", () => {
    let now = 10_000;
    const storage = new MemoryRoomStorage();
    const store = new RoomStateStore(storage, () => now);
    store.issueTicket(ana, "https://quiz-club-herbert.github.io", matchId);
    const base = context([ana]);
    const game: RoomGameContext = {
      ...base,
      snapshot: {
        ...base.snapshot,
        rounds: [base.snapshot.rounds[0]!, {
          ...base.snapshot.rounds[1]!,
          questions: [{
            questionInstanceId: "round_02_q001", packId: "geografia",
            question: { id: "q2", type: "multiple_choice", correctOptionId: "a", options: [{ id: "a" }, { id: "b" }] }
          }]
        }]
      }
    };
    store.setGameContext(game);
    store.applyCommand(ana, { id: "ready-1", type: "question.ready", questionInstanceId: "round_01_q001" });
    store.applyCommand(ana, {
      id: "answer-1", type: "result.update", matchId, revision: 1, currentRound: 1,
      status: "playing", updatedAtIso: new Date(now).toISOString(),
      answer: { questionInstanceId: "round_01_q001", questionId: "q1", status: "answered", selectedOptionId: "a" }
    });
    store.setGameContext({ ...game, activeRoundIndex: 1, startsAtIso: new Date(now).toISOString() });
    store.applyCommand(ana, { id: "ready-2", type: "question.ready", questionInstanceId: "round_02_q001" });
    const power = store.applyCommand(ana, { id: "power", type: "power.use", questionInstanceId: "round_02_q001" });
    expect(power).toMatchObject({ ok: true, removedOptionId: "b" });

    const persisted = storage.get<Record<string, unknown>>("room:state")!;
    const activity = persisted.activity as { powerUses: unknown[] };
    activity.powerUses = Array.from({ length: 60 }, (_, index) => ({
      playerId: `jogador_${index}`, displayName: `Jogador ${index}`,
      questionInstanceId: `round_${index}_q001`, removedOptionId: "b", createdAtIso: new Date(now).toISOString()
    }));
    storage.put("room:state", persisted);
    expect(store.snapshot().powerUses.some((event) =>
      event.playerId === ana.playerId && event.questionInstanceId === "round_02_q001"
    )).toBe(true);

    const removedAnswer = store.applyCommand(ana, {
      id: "answer-removed", type: "result.update", matchId, revision: 2, currentRound: 2,
      status: "playing", updatedAtIso: new Date(now).toISOString(),
      answer: { questionInstanceId: "round_02_q001", questionId: "q2", status: "answered", selectedOptionId: "b" }
    });
    expect(removedAnswer).toMatchObject({ ok: false, error: "invalid-answer-for-question" });
  });

  it("only lets the weighted vote winner choose the next round", () => {
    const now = 10_000;
    const store = new RoomStateStore(new MemoryRoomStorage(), () => now);
    store.issueTicket(ana, "https://quiz-club-herbert.github.io", matchId);
    const game = context();
    store.setGameContext(game);
    for (const player of [ana, bia]) {
      store.applyCommand(player, { id: `ready-${player.playerId}`, type: "question.ready", questionInstanceId: "round_01_q001" });
    }
    store.applyCommand(ana, {
      id: "ana-wrong", type: "result.update", matchId, revision: 1, currentRound: 1,
      status: "playing", updatedAtIso: new Date(now).toISOString(),
      answer: { questionInstanceId: "round_01_q001", questionId: "q1", status: "answered", selectedOptionId: "b" }
    });
    store.applyCommand(bia, {
      id: "bia-correct", type: "result.update", matchId, revision: 1, currentRound: 1,
      status: "playing", updatedAtIso: new Date(now).toISOString(),
      answer: { questionInstanceId: "round_01_q001", questionId: "q1", status: "answered", selectedOptionId: "a" }
    });
    const options = [
      { id: "history", label: "História", packIds: ["pack_history"] },
      { id: "science", label: "Ciência", packIds: ["pack_science"] },
      { id: "anime", label: "Anime", packIds: ["pack_anime"] }
    ];
    expect(store.validateAdvance({
      playerId: ana.playerId, isAdmin: false, rounds: [], snapshot: {}, activeRoundIndex: 1,
      startsAtIso: new Date(now + 3_000).toISOString()
    })).toMatchObject({ ok: false, error: "round-vote-not-ready" });
    expect(store.applyCommand(bia, {
      id: "poison-vote-options", type: "vote.set", categoryId: "bogus", roundIndex: 2,
      options: [{ id: "bogus", label: "Bogus", packIds: ["pack_bogus"] }]
    })).toMatchObject({ ok: false, error: "vote-options-not-ready" });
    store.applyCommand(ana, {
      id: "vote-ana", type: "vote.set", categoryId: "history", roundIndex: 2, options
    });
    store.applyCommand(bia, {
      id: "vote-bia", type: "vote.set", categoryId: "science", roundIndex: 2, options
    });
    expect(store.applyCommand(ana, {
      id: "change-after-vote-closed", type: "vote.set", categoryId: "science", roundIndex: 2, options
    })).toMatchObject({ ok: false, error: "vote-closed" });

    const rounds = [
      { roundId: "round_01", theme: { packIds: ["geografia"] }, quantity: 1 },
      { roundId: "round_02", theme: { packIds: ["pack_history"] }, quantity: 1 }
    ];
    const nextSnapshot = {
      matchId,
      rounds: [game.snapshot.rounds[0], {
        roundId: "round_02", timeLimitMs: 1_000,
        questions: [{ questionInstanceId: "round_02_q001", packId: "pack_history",
          question: { id: "next", type: "true_false", correctAnswer: true } }]
      }]
    };
    const advance = {
      isAdmin: false, rounds, snapshot: nextSnapshot, activeRoundIndex: 1,
      startsAtIso: new Date(now + 3_000).toISOString()
    };
    expect(store.validateAdvance({ playerId: ana.playerId, ...advance })).toEqual({ ok: true });
    expect(store.validateAdvance({
      playerId: ana.playerId, ...advance,
      rounds: [rounds[0], { ...rounds[1], theme: { packIds: ["pack_science"] } }]
    })).toMatchObject({ ok: false, error: "round-category-mismatch" });
  });

  it("allows a tie-breaker only when all server answers are complete and the top two are tied", () => {
    let now = 10_000;
    const store = new RoomStateStore(new MemoryRoomStorage(), () => now);
    store.issueTicket(ana, "https://quiz-club-herbert.github.io", matchId);
    store.issueTicket(bia, "https://quiz-club-herbert.github.io", matchId);
    const game = context([ana, bia]);
    const tiebreaker: RoomGameContext = {
      ...game,
      requiredRoundCount: 1,
      snapshot: {
        ...game.snapshot,
        rounds: [{
          ...game.snapshot.rounds[0]!,
          questions: [...game.snapshot.rounds[0]!.questions, {
            questionInstanceId: "round_01_q002", packId: "geografia",
            question: { id: "q2", type: "multiple_choice", correctOptionId: "a", options: [{ id: "a" }, { id: "b" }] }
          }]
        }, {
          roundId: "round_02", timeLimitMs: 1_000,
          questions: [{
            questionInstanceId: "round_02_q001", packId: "geografia",
            question: { id: "q3", type: "true_false", correctAnswer: true }
          }]
        }]
      }
    };
    store.setGameContext(tiebreaker);
    expect(store.validateTiebreaker(ana.playerId, false)).toEqual({ ok: false, error: "tiebreaker-unavailable" });

    for (const player of [ana, bia]) {
      store.applyCommand(player, { id: `ready-q1-${player.playerId}`, type: "question.ready", questionInstanceId: "round_01_q001" });
      now += 100;
      store.applyCommand(player, {
        id: `answer-q1-${player.playerId}`, type: "result.update", matchId, revision: 1, currentRound: 1,
        status: "playing", updatedAtIso: new Date(now).toISOString(),
        answer: { questionInstanceId: "round_01_q001", questionId: "q1", status: "answered", selectedOptionId: "a" }
      });
    }
    now += 3_000; // A próxima pergunta só fica disponível após a janela da explicação.
    for (const player of [bia, ana]) {
      store.applyCommand(player, { id: `ready-q2-${player.playerId}`, type: "question.ready", questionInstanceId: "round_01_q002" });
      now += 100;
      store.applyCommand(player, {
        id: `answer-q2-${player.playerId}`, type: "result.update", matchId, revision: 2, currentRound: 1,
        status: "playing", updatedAtIso: new Date(now).toISOString(),
        answer: { questionInstanceId: "round_01_q002", questionId: "q2", status: "answered", selectedOptionId: "a" }
      });
    }
    expect(store.validateTiebreaker(ana.playerId, false)).toEqual({ ok: true });
    expect(store.finalResults()).toMatchObject({ ready: true, results: [{ status: "finished" }, { status: "finished" }] });
  });
});
