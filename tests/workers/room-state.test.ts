import { describe, expect, it } from "vitest";
import {
  canAcceptRoomConnection, RoomStateStore,
  type RoomGameContext, type RoomIdentity, type RoomStorage
} from "../../workers/firebase-admin-api/src/room-state.js";

class MemoryRoomStorage implements RoomStorage {
  private readonly values = new Map<string, unknown>();
  get<T>(key: string): T | undefined { return this.values.get(key) as T | undefined; }
  put<T>(key: string, value: T): void { this.values.set(key, structuredClone(value)); }
  delete(key: string): boolean { return this.values.delete(key); }
  deleteAll(): void { this.values.clear(); }
}

const ana: RoomIdentity = { uid: "uid-ana", playerId: "jogador_uid-ana", displayName: "Ana" };
const bia: RoomIdentity = { uid: "uid-bia", playerId: "jogador_uid-bia", displayName: "Bia" };
const matchId = "partida_abc123";

function gameContext(roster: RoomIdentity[], activeRoundIndex = 0, startedAt = 0): RoomGameContext {
  return {
    matchId, createdBy: ana.playerId, status: "in_progress", activeRoundIndex,
    requiredRoundCount: 3, startsAtIso: new Date(startedAt).toISOString(),
    roster: roster.map(({ playerId, displayName }) => ({ playerId, displayName })),
    snapshot: {
      matchId,
      rounds: [
        { roundId: "round_01", timeLimitMs: 15_000, questions: [{
          questionInstanceId: "round_01_q001", packId: "p1",
          question: { id: "q1", type: "multiple_choice", correctOptionId: "a", options: [{ id: "a" }, { id: "b" }] }
        }] },
        { roundId: "round_02", timeLimitMs: 15_000, questions: [{
          questionInstanceId: "round_02_q001", packId: "p1",
          question: { id: "q2", type: "multiple_choice", correctOptionId: "b",
            options: [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }] }
        }] },
        { roundId: "round_03", timeLimitMs: 15_000, questions: [{
          questionInstanceId: "round_03_q001", packId: "p1",
          question: { id: "q3", type: "true_false", correctAnswer: true }
        }] }
      ]
    }
  };
}

describe("persistent live room state", () => {
  it("caps each player at two sockets and each room at twenty sockets", () => {
    expect(canAcceptRoomConnection([{ uid: "uid-ana" }], "uid-ana")).toBe(true);
    expect(canAcceptRoomConnection([{ uid: "uid-ana" }, { uid: "uid-ana" }], "uid-ana")).toBe(false);
    expect(canAcceptRoomConnection(
      Array.from({ length: 19 }, (_, index) => ({ uid: `uid-${index}` })), "uid-new"
    )).toBe(true);
    expect(canAcceptRoomConnection(
      Array.from({ length: 20 }, (_, index) => ({ uid: `uid-${index}` })), "uid-new"
    )).toBe(false);
  });

  it("issues a one-use ticket bound to its Firebase identity and allowed origin", () => {
    let now = 1_000;
    const store = new RoomStateStore(new MemoryRoomStorage(), () => now, () => "ticket-1");
    const issued = store.issueTicket(ana, "https://quiz-club-herbert.github.io", "partida_abc123");

    expect(issued).toEqual({ ticket: "ticket-1", expiresAt: 31_000 });
    expect(store.consumeTicket("ticket-1", "https://quiz-club-herbert.github.io")).toEqual(ana);
    expect(store.consumeTicket("ticket-1", "https://quiz-club-herbert.github.io")).toBeNull();
    now += 500;
  });

  it("rejects expired or origin-mismatched room tickets and consumes them", () => {
    let now = 1_000;
    const store = new RoomStateStore(new MemoryRoomStorage(), () => now, () => "ticket-2");
    store.issueTicket(ana, "https://quiz-club-herbert.github.io", "partida_abc123");
    expect(store.consumeTicket("ticket-2", "https://evil.example")).toBeNull();

    store.issueTicket(ana, "https://quiz-club-herbert.github.io", "partida_abc123");
    now = 31_001;
    expect(store.consumeTicket("ticket-2", "https://quiz-club-herbert.github.io")).toBeNull();
  });

  it("accepts more than ten messages, sanitizes text, and retains only the latest 100", () => {
    let now = 10_000;
    let nextId = 0;
    const store = new RoomStateStore(new MemoryRoomStorage(), () => now, () => `message-${++nextId}`);

    for (let index = 0; index < 105; index += 1) {
      const result = store.applyCommand(ana, { id: `c-${index}`, type: "chat.send", text: `  olá\n${index}  ` });
      expect(result.ok).toBe(true);
      now += 1_200;
    }

    const activity = store.snapshot();
    expect(activity.messages).toHaveLength(100);
    expect(activity.messages[0]).toMatchObject({
      id: "message-6", playerId: ana.playerId, displayName: "Ana", text: "olá 5"
    });
    expect(activity.messages.at(-1)?.text).toBe("olá 104");
  });

  it("enforces chat length and a server-side per-player send interval", () => {
    let now = 10_000;
    const store = new RoomStateStore(new MemoryRoomStorage(), () => now, () => "message-1");
    expect(store.applyCommand(ana, { id: "a", type: "chat.send", text: "oi" }).ok).toBe(true);
    expect(store.applyCommand(ana, { id: "b", type: "chat.send", text: "rápida demais" })).toMatchObject({
      ok: false, error: "chat-rate-limited"
    });
    expect(store.applyCommand(bia, { id: "c", type: "chat.send", text: "outro jogador" }).ok).toBe(true);
    now += 1_200;
    expect(store.applyCommand(ana, { id: "d", type: "chat.send", text: "x".repeat(241) })).toMatchObject({
      ok: false, error: "chat-too-long"
    });
    expect(store.applyCommand(ana, { id: "e", type: "chat.send", text: " \n " })).toMatchObject({
      ok: false, error: "chat-empty"
    });
  });

  it("replaces each player's vote and reaction instead of growing duplicate records", () => {
    let now = 1_000;
    const store = new RoomStateStore(new MemoryRoomStorage(), () => now, () => "message-1");
    expect(store.applyCommand(ana, { id: "v1", type: "vote.set", categoryId: "Ciência" }).ok).toBe(true);
    now += 500;
    expect(store.applyCommand(ana, { id: "v2", type: "vote.set", categoryId: "História" }).ok).toBe(true);
    expect(store.applyCommand(ana, { id: "r1", type: "reaction.send", emoji: "👏" }).ok).toBe(true);
    now += 350;
    expect(store.applyCommand(ana, { id: "r2", type: "reaction.send", emoji: "🔥" }).ok).toBe(true);

    expect(store.snapshot().votes).toEqual([{ playerId: ana.playerId, displayName: ana.displayName, categoryId: "História", updatedAtIso: new Date(now - 350).toISOString() }]);
    expect(store.snapshot().reactions).toEqual([{ playerId: ana.playerId, displayName: ana.displayName, emoji: "🔥", createdAtIso: new Date(now).toISOString() }]);
  });

  it("rate-limits repeated category votes and reactions per player", () => {
    let now = 5_000;
    const store = new RoomStateStore(new MemoryRoomStorage(), () => now, () => "message-1");
    expect(store.applyCommand(ana, { id: "v1", type: "vote.set", categoryId: "Ciência" }).ok).toBe(true);
    expect(store.applyCommand(ana, { id: "v2", type: "vote.set", categoryId: "História" })).toMatchObject({
      ok: false, error: "vote-rate-limited"
    });
    expect(store.applyCommand(ana, { id: "r1", type: "reaction.send", emoji: "👏" }).ok).toBe(true);
    expect(store.applyCommand(ana, { id: "r2", type: "reaction.send", emoji: "🔥" })).toMatchObject({
      ok: false, error: "reaction-rate-limited"
    });
    now += 500;
    expect(store.applyCommand(ana, { id: "v3", type: "vote.set", categoryId: "História" }).ok).toBe(true);
    now += 350;
    expect(store.applyCommand(ana, { id: "r3", type: "reaction.send", emoji: "🔥" }).ok).toBe(true);
  });

  it("keeps authenticated live results per player and refuses answer rewrites", () => {
    let now = 10_000;
    const store = new RoomStateStore(new MemoryRoomStorage(), () => now, () => "ticket");
    store.issueTicket(ana, "https://quiz-club-herbert.github.io", matchId);
    store.setGameContext(gameContext([ana, bia], 0, 9_000));
    store.applyCommand(ana, { id: "ready", type: "question.ready", questionInstanceId: "round_01_q001" });
    now += 500;

    const first = store.applyCommand(ana, {
      id: "answer-1", type: "result.update", matchId, revision: 1, currentRound: 1,
      status: "playing", updatedAtIso: new Date(now).toISOString(),
      answer: { questionInstanceId: "round_01_q001", questionId: "q1", status: "answered", selectedOptionId: "a", responseTimeMs: 1 }
    });
    const replacement = store.applyCommand(ana, {
      id: "answer-2", type: "result.update", matchId, revision: 2, currentRound: 1,
      status: "playing", updatedAtIso: new Date(now).toISOString(),
      answer: { questionInstanceId: "round_01_q001", questionId: "q1", status: "answered", selectedOptionId: "b", responseTimeMs: 900 }
    });

    expect(first.ok).toBe(true);
    expect(replacement).toMatchObject({ ok: false, error: "answer-already-recorded" });
    expect(store.snapshot().results).toEqual([{
      matchId,
      playerId: ana.playerId,
      displayName: ana.displayName,
      revision: 1,
      currentRound: 1,
      status: "playing",
      answers: [{ questionInstanceId: "round_01_q001", questionId: "q1", status: "answered", selectedOptionId: "a", responseTimeMs: 1_500, correct: true, answeredAtIso: new Date(now).toISOString(), responseOrder: 1 }],
      powerCharges: 0,
      updatedAtIso: new Date(now).toISOString()
    }]);
  });

  it("preserves a short explanation interval before the next question timer starts", () => {
    let now = 10_000;
    const store = new RoomStateStore(new MemoryRoomStorage(), () => now, () => "ticket");
    const context = gameContext([ana], 0, 9_000);
    context.snapshot.rounds[0]!.questions.push({
      questionInstanceId: "round_01_q002", packId: "p1",
      question: { id: "q2", type: "multiple_choice", correctOptionId: "b", options: [{ id: "a" }, { id: "b" }] }
    });
    store.issueTicket(ana, "https://quiz-club-herbert.github.io", matchId);
    store.setGameContext(context);
    store.applyCommand(ana, { id: "ready-q1", type: "question.ready", questionInstanceId: "round_01_q001" });
    now += 500;

    const accepted = store.applyCommand(ana, {
      id: "answer-q1", type: "result.update", matchId, revision: 1, currentRound: 1,
      status: "playing", updatedAtIso: new Date(now).toISOString(),
      answer: { questionInstanceId: "round_01_q001", questionId: "q1", status: "answered", selectedOptionId: "a" }
    });

    expect(accepted).toMatchObject({ ok: true, responseOrder: 1, nextQuestionInMs: 3_000 });
    expect(store.applyCommand(ana, {
      id: "ready-q2-early", type: "question.ready", questionInstanceId: "round_01_q002"
    })).toMatchObject({ ok: false, error: "question-not-started" });

    now += 3_000;
    expect(store.applyCommand(ana, {
      id: "ready-q2", type: "question.ready", questionInstanceId: "round_01_q002"
    })).toMatchObject({ ok: true, remainingMs: 15_000 });
  });

  it("assigns shared response order per question and keeps the first accepted order", () => {
    const store = new RoomStateStore(new MemoryRoomStorage(), () => 10_000, () => "ticket");
    store.issueTicket(ana, "https://quiz-club-herbert.github.io", matchId);
    store.setGameContext(gameContext([ana, bia], 0, 9_000));
    for (const player of [ana, bia]) {
      store.applyCommand(player, { id: `ready-${player.playerId}`, type: "question.ready", questionInstanceId: "round_01_q001" });
    }
    const answer = {
      questionInstanceId: "round_01_q001", questionId: "q1", status: "answered" as const,
      selectedOptionId: "a", responseTimeMs: 2000
    };

    const first = store.applyCommand(ana, {
      id: "answer-1", type: "result.update", matchId, revision: 1, currentRound: 1,
      status: "playing", updatedAtIso: "2026-12-06T12:00:01.000Z", answer
    });
    const second = store.applyCommand(bia, {
      id: "answer-2", type: "result.update", matchId, revision: 1, currentRound: 1,
      status: "playing", updatedAtIso: "2026-12-06T12:00:01.000Z", answer
    });
    const retry = store.applyCommand(ana, {
      id: "answer-3", type: "result.update", matchId, revision: 2, currentRound: 1,
      status: "playing", updatedAtIso: "2026-12-06T12:00:02.000Z", answer
    });

    expect(first).toMatchObject({ ok: true, responseOrder: 1 });
    expect(second).toMatchObject({ ok: true, responseOrder: 2 });
    expect(retry).toMatchObject({ ok: true, responseOrder: 1 });
    expect(Object.fromEntries(store.snapshot().results.map((result) => [result.playerId, result.answers[0]?.responseOrder])))
      .toEqual({ [ana.playerId]: 1, [bia.playerId]: 2 });
  });

  it("não deixa trocar a resposta terminal para ganhar pontos depois", () => {
    const store = new RoomStateStore(new MemoryRoomStorage(), () => 10_000, () => "ticket");
    store.issueTicket(ana, "https://quiz-club-herbert.github.io", matchId);
    store.setGameContext(gameContext([ana, bia], 0, 9_000));
    const timeout = {
      questionInstanceId: "round_01_q001", questionId: "q1", status: "timeout" as const,
      selectedOptionId: null, responseTimeMs: null
    };
    store.applyCommand(ana, {
      id: "timeout-1", type: "result.update", matchId, revision: 1, currentRound: 1,
      status: "playing", updatedAtIso: "2026-12-06T12:00:01.000Z", answer: timeout
    });

    const rewritten = store.applyCommand(ana, {
      id: "answer-2", type: "result.update", matchId, revision: 2, currentRound: 1,
      status: "playing", updatedAtIso: "2026-12-06T12:00:02.000Z",
      answer: { ...timeout, status: "answered", selectedOptionId: "a", responseTimeMs: 100 }
    });

    expect(rewritten).toMatchObject({ ok: false, error: "answer-already-recorded" });
    expect(store.snapshot().results[0]?.answers[0]).toMatchObject({ status: "timeout", responseTimeMs: null });
  });

  it("broadcasts power usage and refuses a second use on the same question", () => {
    const now = 10_000;
    const store = new RoomStateStore(new MemoryRoomStorage(), () => now, () => "power-1");
    store.issueTicket(ana, "https://quiz-club-herbert.github.io", matchId);
    const context = gameContext([ana, bia], 0, 9_000);
    store.setGameContext(context);
    for (const player of [ana, bia]) {
      store.applyCommand(player, { id: `ready-round-1-${player.playerId}`, type: "question.ready", questionInstanceId: "round_01_q001" });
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
    expect(store.snapshot().results.find((result) => result.playerId === ana.playerId)?.powerCharges).toBe(1);

    store.setGameContext({ ...context, activeRoundIndex: 1, startsAtIso: new Date(9_000).toISOString() });
    for (const player of [ana, bia]) {
      store.applyCommand(player, { id: `ready-round-2-${player.playerId}`, type: "question.ready", questionInstanceId: "round_02_q001" });
    }
    expect(store.applyCommand(bia, {
      id: "empty-power", type: "power.use", questionInstanceId: "round_02_q001"
    })).toMatchObject({ ok: false, error: "no-power-charges" });

    const command = {
      id: "power-1", type: "power.use" as const,
      questionInstanceId: "round_02_q001"
    };
    const used = store.applyCommand(ana, command);
    const removedOptionId = used.ok ? used.removedOptionId : undefined;

    expect(used).toMatchObject({ ok: true, removedOptionId: expect.any(String) });
    expect(store.snapshot().results.find((result) => result.playerId === ana.playerId)?.powerCharges).toBe(0);
    expect(store.snapshot().powerUses).toMatchObject([{
      playerId: ana.playerId, displayName: ana.displayName,
      questionInstanceId: "round_02_q001", removedOptionId, createdAtIso: new Date(10_000).toISOString()
    }]);
    expect(store.applyCommand(ana, { ...command, id: "power-2" })).toMatchObject({ ok: false, error: "power-already-used" });
    expect(store.applyCommand(ana, {
      id: "use-removed-answer", type: "result.update", matchId, revision: 2, currentRound: 2,
      status: "playing", updatedAtIso: new Date(now).toISOString(),
      answer: { questionInstanceId: "round_02_q001", questionId: "q2", status: "answered", selectedOptionId: removedOptionId }
    })).toMatchObject({ ok: false, error: "invalid-answer-for-question" });
  });

  it("recusa poder sem carga e em uma pergunta V/F", () => {
    const store = new RoomStateStore(new MemoryRoomStorage(), () => 10_000, () => "ticket");
    store.issueTicket(ana, "https://quiz-club-herbert.github.io", matchId);
    store.setGameContext(gameContext([ana], 2, 9_000));
    store.applyCommand(ana, { id: "ready-tf", type: "question.ready", questionInstanceId: "round_03_q001" });
    expect(store.applyCommand(ana, {
      id: "true-false-power", type: "power.use", questionInstanceId: "round_03_q001"
    })).toMatchObject({ ok: false, error: "invalid-power-use" });
  });
});
