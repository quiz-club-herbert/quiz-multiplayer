// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryCache } from "../../src/services/cache-manager.js";
import { gameScreen } from "../../src/screens/game.js";
import { saveLocalResult } from "../../src/repositories/results.js";
import type { SyncManager } from "../../src/services/sync-manager.js";
import type { App } from "../../src/app.js";
import type { MatchActivityState, MatchManifest, ResultFile, Snapshot } from "../../src/types/index.js";

const manifest: MatchManifest = {
  schemaVersion: "1.0.0", matchId: "partida_jogo", matchType: "individual",
  title: "Teste ao vivo", createdBy: "jogador_ana", createdAtIso: "2026-12-06T12:00:00.000Z",
  roster: [
    { playerId: "jogador_ana", displayName: "Ana", avatarId: "lume" },
    { playerId: "jogador_bia", displayName: "Bia", avatarId: "kiwi" }
  ],
  rounds: [
    { roundId: "round_01", theme: { packIds: "all" }, type: "multiple_choice", mode: "normal", difficulty: "mixed", quantity: 1, timeLimitMs: 15000 },
    { roundId: "round_02", theme: { packIds: "all" }, type: "mixed", mode: "normal", difficulty: "mixed", quantity: 3, timeLimitMs: 5000 }
  ],
  snapshotHash: "deadbeef", status: "in_progress", syncWindowMs: 120000,
  startsAtIso: "2026-12-06T11:59:59.000Z", tiebreakerRoundId: "round_02", tiebreakerActive: false
};

const question = {
  id: "q1", type: "multiple_choice" as const, difficulty: 1 as const,
  question: "Qual alternativa está certa?",
  options: [{ id: "a" as const, text: "Certa" }, { id: "b" as const, text: "Errada" }],
  correctOptionId: "a", explanation: "Porque esta é a explicação.",
  lightningEligible: true, sources: []
};
const snapshot: Snapshot = {
  schemaVersion: "1.0.0", matchId: "partida_jogo",
  rounds: [
    { roundId: "round_01", mode: "normal", timeLimitMs: 15000, questions: [{ questionInstanceId: "round_01_q001", packId: "geral", packVersion: 1, question }] },
    { roundId: "round_02", mode: "normal", timeLimitMs: 5000, questions: [] }
  ]
};

function makeApp() {
  const callbacks: { results?: (results: ResultFile[]) => void; activity?: (activity: MatchActivityState) => void } = {};
  const cleanups: (() => void)[] = [];
  const sync = {
    uploadResult: vi.fn(async () => undefined),
    publishResult: vi.fn<SyncManager["publishResult"]>(async () => null),
    syncLiveResult: vi.fn(async () => undefined),
    retryLiveRoom: vi.fn(),
    hasLiveRoom: false,
    loadResults: vi.fn(async () => []),
    loadMatchActivity: vi.fn(async () => ({ votes: [], messages: [], reactions: [], liveResults: [] })),
    subscribeResults: vi.fn((_id, listener) => { callbacks.results = listener; return () => undefined; }),
    subscribeMatchActivity: vi.fn((_id, listener) => { callbacks.activity = listener; listener({ votes: [], messages: [], reactions: [], liveResults: [] }); return () => undefined; }),
    sendChat: vi.fn(async (_id, player, text) => ({ id: "msg_1", playerId: player.playerId, displayName: player.displayName, text, createdAtIso: "2026-12-06T12:00:00.000Z" })),
    sendReaction: vi.fn(async () => undefined),
    sendPowerUse: vi.fn(async () => undefined),
    markQuestionReady: vi.fn<SyncManager["markQuestionReady"]>(async () => null),
    consolidate: vi.fn(async () => ({ ranking: [], teams: [], provisional: true, pendingPlayers: ["jogador_bia"] }))
  };
  const app = {
    player: { schemaVersion: "1.0.0", playerId: "jogador_ana", displayName: "Ana", avatarId: "lume", createdAt: "2026-12-06T12:00:00.000Z", updatedAt: "2026-12-06T12:00:00.000Z" },
    cache: new MemoryCache(), sync,
    sfx: { click: vi.fn(), correct: vi.fn(), wrong: vi.fn(), timeout: vi.fn(), countdownBeep: vi.fn(), victory: vi.fn() },
    particles: { burst: vi.fn(), confetti: vi.fn(), enabled: false },
    settings: { reduceMotion: false, muted: false, quality: "ultra" },
    navigate: vi.fn(), registerScreenCleanup: vi.fn((cleanup: () => void) => cleanups.push(cleanup))
  } as unknown as App;
  return { app, callbacks, cleanups, sync };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("tela de jogo ao vivo", () => {
  it("mostra placar ao vivo, reações e chat recolhível", async () => {
    const { app, sync } = makeApp();
    const root = document.createElement("main");

    await gameScreen(root, app, manifest, snapshot);

    expect(root.querySelector(".live-scoreboard")).not.toBeNull();
    expect(root.querySelector(".connection-status")?.textContent).toContain("Conectado");
    expect(root.querySelector("details.game-chat")).not.toBeNull();
    root.querySelector<HTMLButtonElement>('[data-reaction="🔥"]')!.click();
    expect(sync.sendReaction).toHaveBeenCalledWith("partida_jogo", expect.objectContaining({ playerId: "jogador_ana" }), "🔥");
    root.querySelector<HTMLDetailsElement>("details.game-chat")!.open = true;
    root.querySelector<HTMLInputElement>("#match-chat-input")!.value = "Boa!";
    root.querySelector<HTMLFormElement>("#match-chat-form")!.requestSubmit();
    await vi.waitFor(() => expect(sync.sendChat).toHaveBeenCalledWith("partida_jogo", expect.objectContaining({ playerId: "jogador_ana" }), "Boa!"));
  });

  it("dá feedback com resposta e explicação e permite recuperar a ligação", async () => {
    const { app, callbacks, sync } = makeApp();
    const root = document.createElement("main");

    await gameScreen(root, app, manifest, snapshot);
    root.querySelector<HTMLButtonElement>('[data-value="b"]')!.click();
    expect(root.querySelector(".feedback-banner.bad")?.textContent).toMatch(/resposta certa|quase/i);
    expect(root.querySelector(".explanation")?.textContent).toContain("esta é a explicação");
    expect(root.querySelector('[data-value="a"]')?.classList.contains("correct")).toBe(true);
    expect(sync.uploadResult).not.toHaveBeenCalled();
    const next = root.querySelector<HTMLButtonElement>(".next-question-button")!;
    await vi.waitFor(() => expect(next.disabled).toBe(false));
    next.click();
    await vi.waitFor(() => expect(sync.uploadResult).toHaveBeenCalledOnce());

    const anaResult: ResultFile = {
      schemaVersion: "1.0.0", matchId: "partida_jogo", playerId: "jogador_ana", revision: 2,
      currentRound: 1, status: "playing", answers: [{ questionInstanceId: "round_01_q001", questionId: "q1", status: "answered", selectedOptionId: "a", responseTimeMs: 500 }],
      updatedAtIso: "9999-12-31T23:59:59.999Z"
    };
    const biaResult: ResultFile = {
      schemaVersion: "1.0.0", matchId: "partida_jogo", playerId: "jogador_bia", revision: 1,
      currentRound: 1, status: "playing", answers: [{ questionInstanceId: "round_01_q001", questionId: "q1", status: "answered", selectedOptionId: "b", responseTimeMs: 600 }],
      updatedAtIso: "2026-12-06T12:00:01.000Z"
    };
    callbacks.results?.([anaResult, biaResult]);
    expect(root.querySelector('.live-ranking-row[data-player-id="jogador_bia"] .live-rank-position')?.textContent).toBe("2");
    callbacks.results?.([anaResult, { ...biaResult, answers: [{ ...biaResult.answers[0], selectedOptionId: "a", responseTimeMs: 400 }] }]);
    expect(root.querySelector(".live-scoreboard")?.textContent).toContain("Bia");
    expect(root.querySelector(".live-scoreboard")?.textContent).toContain("1");
    expect(root.querySelector('.live-ranking-row[data-player-id="jogador_bia"]')?.classList.contains("rank-up")).toBe(true);

    window.dispatchEvent(new Event("offline"));
    expect(root.querySelector(".connection-status")?.textContent).toContain("Sem conexão");
    window.dispatchEvent(new Event("online"));
    expect(sync.loadMatchActivity).toHaveBeenCalled();
    expect(root.querySelector(".connection-status")?.textContent).toContain("Reconectando");
  });

  it("atualiza o placar local logo após uma resposta correta, sem esperar o listener", async () => {
    const { app } = makeApp();
    const root = document.createElement("main");

    await gameScreen(root, app, manifest, snapshot);
    root.querySelector<HTMLButtonElement>('[data-value="a"]')!.click();

    await vi.waitFor(() => {
      expect(root.querySelector('.live-ranking-row[data-player-id="jogador_ana"] .live-rank-points')?.textContent).toBe("11");
    });
  });

  it("mantém o poder indisponível em V/F e permite usá-lo em múltipla escolha", async () => {
    const trueFalseQuestion: Snapshot["rounds"][number]["questions"][number] = {
      questionInstanceId: "round_01_q001", packId: "geral", packVersion: 1,
      question: {
        id: "q-vf", type: "true_false", difficulty: 1,
        question: "A Terra orbita o Sol?", correctAnswer: true,
        explanation: "A Terra orbita o Sol.", lightningEligible: true, sources: []
      }
    };
    const trueFalseSnapshot: Snapshot = {
      ...snapshot,
      rounds: [{ ...snapshot.rounds[0]!, questions: [trueFalseQuestion] }, snapshot.rounds[1]!]
    };
    const { app, sync } = makeApp();
    const availableCharge: ResultFile = {
      schemaVersion: "1.0.0", matchId: manifest.matchId, playerId: "jogador_ana", revision: 1,
      currentRound: 1, status: "playing", answers: [], powerCharges: 1,
      updatedAtIso: "2026-12-06T12:00:00.000Z"
    };
    await saveLocalResult(app.cache, availableCharge);

    const trueFalseRoot = document.createElement("main");
    await gameScreen(trueFalseRoot, app, manifest, trueFalseSnapshot);
    const trueFalsePower = trueFalseRoot.querySelector<HTMLButtonElement>(".power-button")!;
    expect(trueFalsePower.disabled).toBe(true);
    expect(trueFalsePower.title).toContain("só funciona em múltipla escolha");

    const multipleChoiceRoot = document.createElement("main");
    await gameScreen(multipleChoiceRoot, app, manifest, snapshot);
    const multipleChoicePower = multipleChoiceRoot.querySelector<HTMLButtonElement>(".power-button")!;
    expect(multipleChoicePower.disabled).toBe(false);
    multipleChoicePower.click();
    await vi.waitFor(() => expect(sync.sendPowerUse).toHaveBeenCalledOnce());
    expect(multipleChoicePower.disabled).toBe(true);
    expect(multipleChoiceRoot.querySelector(".power-eliminated")).not.toBeNull();
  });

  it("uses the room result stream live and checkpoints Firebase once at the round boundary", async () => {
    const { app, callbacks, sync } = makeApp();
    sync.hasLiveRoom = true;
    const root = document.createElement("main");

    await gameScreen(root, app, manifest, snapshot);
    expect(sync.subscribeResults).not.toHaveBeenCalled();
    root.querySelector<HTMLButtonElement>('[data-value="a"]')!.click();
    await vi.waitFor(() => expect(sync.publishResult).toHaveBeenCalledOnce());
    expect(sync.uploadResult).not.toHaveBeenCalled();

    const biaResult: ResultFile = {
      schemaVersion: "1.0.0", matchId: manifest.matchId, playerId: "jogador_bia", revision: 1,
      currentRound: 1, status: "playing", answers: [{
        questionInstanceId: "round_01_q001", questionId: "q1", status: "answered",
        selectedOptionId: "b", responseTimeMs: 600
      }], updatedAtIso: "2026-12-06T12:00:01.000Z"
    };
    callbacks.activity?.({ votes: [], messages: [], reactions: [], liveResults: [biaResult] });
    expect(root.querySelector('.live-ranking-row[data-player-id="jogador_bia"]')).not.toBeNull();

    const next = root.querySelector<HTMLButtonElement>(".next-question-button")!;
    await vi.waitFor(() => expect(next.disabled).toBe(false));
    next.click();
    await vi.waitFor(() => expect(sync.uploadResult).toHaveBeenCalledOnce());
  });

  it("turns an expired rejected click into a synchronized timeout instead of desyncing", async () => {
    const { app, sync } = makeApp();
    sync.hasLiveRoom = true;
    sync.loadMatchActivity = vi.fn(async () => ({ votes: [], messages: [], reactions: [], liveResults: [] }));
    sync.publishResult
      .mockRejectedValueOnce(Object.assign(new Error("Tempo expirado"), { code: "answer-time-expired" }))
      .mockResolvedValueOnce(null);
    const root = document.createElement("main");

    await gameScreen(root, app, manifest, snapshot);
    root.querySelector<HTMLButtonElement>('[data-value="a"]')!.click();
    await vi.waitFor(() => expect(sync.publishResult).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(root.querySelector<HTMLButtonElement>(".next-question-button")?.disabled).toBe(false));

    const timeoutResult = sync.publishResult.mock.calls[1]![2] as ResultFile;
    expect(timeoutResult.answers.at(-1)).toMatchObject({ status: "timeout", selectedOptionId: null });
    expect(root.querySelector(".feedback-banner")?.textContent).toContain("Tempo esgotado");
  });

  it("retries a room start acknowledgement that arrives just before the shared start time", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-06T12:00:00.000Z"));
    const { app, sync, cleanups } = makeApp();
    sync.hasLiveRoom = true;
    sync.markQuestionReady
      .mockRejectedValueOnce(new Error("A sala ainda não confirmou o início desta pergunta."))
      .mockResolvedValueOnce(null);
    const root = document.createElement("main");

    try {
      await gameScreen(root, app, manifest, snapshot);
      expect(root.querySelector<HTMLButtonElement>('[data-value="a"]')?.disabled).toBe(true);
      await vi.advanceTimersByTimeAsync(100);

      expect(sync.markQuestionReady).toHaveBeenCalledTimes(2);
      expect(root.querySelector<HTMLButtonElement>('[data-value="a"]')?.disabled).toBe(false);
    } finally {
      cleanups.forEach((cleanup) => cleanup());
    }
  });

  it("resumes the visible timer from the room's remaining time after reconnect", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-06T12:00:00.000Z"));
    const { app, sync, cleanups } = makeApp();
    sync.hasLiveRoom = true;
    sync.markQuestionReady.mockResolvedValue(7_000);
    const root = document.createElement("main");

    try {
      await gameScreen(root, app, manifest, snapshot);
      const answer = root.querySelector<HTMLButtonElement>('[data-value="a"]')!;
      await vi.waitFor(() => expect(answer.disabled).toBe(false));
      answer.click();
      await vi.waitFor(() => expect(sync.publishResult).toHaveBeenCalledOnce());

      const published = sync.publishResult.mock.calls[0]![2] as ResultFile;
      const elapsed = published.answers.find((item) => item.questionInstanceId === "round_01_q001")?.responseTimeMs;
      expect(elapsed).toBeGreaterThanOrEqual(8_000);
      expect(elapsed).toBeLessThan(9_000);
    } finally {
      cleanups.forEach((cleanup) => cleanup());
    }
  });

  it("advances live questions automatically after the server's explanation interval", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-06T12:00:00.000Z"));
    const { app, sync, cleanups } = makeApp();
    sync.hasLiveRoom = true;
    sync.publishResult.mockResolvedValueOnce({ responseOrder: 1, nextQuestionInMs: 3_000 } as any);
    const twoQuestionSnapshot = structuredClone(snapshot);
    twoQuestionSnapshot.rounds[0]!.questions.push({
      questionInstanceId: "round_01_q002", packId: "geral", packVersion: 1,
      question: { ...question, id: "q2", question: "Pergunta seguinte" }
    });
    const root = document.createElement("main");

    try {
      await gameScreen(root, app, manifest, twoQuestionSnapshot);
      root.querySelector<HTMLButtonElement>('[data-value="a"]')!.click();
      await vi.advanceTimersByTimeAsync(0);
      expect(sync.publishResult).toHaveBeenCalledOnce();
      expect(root.querySelector<HTMLButtonElement>(".next-question-button")?.textContent).toContain("3");
      await vi.advanceTimersByTimeAsync(2_999);
      expect(root.querySelector(".question-card")?.textContent).toContain(question.question);
      await vi.advanceTimersByTimeAsync(1);
      await vi.waitFor(() => expect(root.querySelector(".question-card")?.textContent).toContain("Pergunta seguinte"));
      expect(sync.markQuestionReady).toHaveBeenLastCalledWith(
        manifest.matchId, expect.objectContaining({ playerId: "jogador_ana" }), "round_01_q002"
      );
    } finally {
      cleanups.forEach((cleanup) => cleanup());
    }
  });

  it("recovers a server-accepted answer when its activity update arrives after a lost ack", async () => {
    const { app, sync, callbacks, cleanups } = makeApp();
    sync.hasLiveRoom = true;
    sync.publishResult.mockRejectedValueOnce(Object.assign(new Error("ack perdido"), { code: "room-service-unavailable" }));
    sync.loadMatchActivity.mockResolvedValueOnce({ votes: [], messages: [], reactions: [], liveResults: [] });
    sync.loadMatchActivity.mockRejectedValueOnce(new Error("estado temporariamente indisponível"));
    const twoQuestionSnapshot = structuredClone(snapshot);
    twoQuestionSnapshot.rounds[0]!.questions.push({
      questionInstanceId: "round_01_q002", packId: "geral", packVersion: 1,
      question: { ...question, id: "q2", question: "Pergunta seguinte" }
    });
    const root = document.createElement("main");

    await gameScreen(root, app, manifest, twoQuestionSnapshot);
    root.querySelector<HTMLButtonElement>('[data-value="a"]')!.click();
    await vi.waitFor(() => expect(sync.loadMatchActivity).toHaveBeenCalledTimes(2));
    expect(root.querySelector(".question-card")?.textContent).toContain(question.question);
    expect(root.querySelector(".feedback-banner")?.textContent).toContain("A confirmar");
    expect(root.querySelector<HTMLButtonElement>('[data-value="a"]')?.disabled).toBe(true);

    callbacks.activity?.({
      votes: [], messages: [], reactions: [],
      liveResults: [{
        schemaVersion: "1.0.0", matchId: manifest.matchId, playerId: "jogador_ana", revision: 1,
        currentRound: 1, status: "playing", answers: [{
          questionInstanceId: "round_01_q001", questionId: "q1", status: "answered",
          selectedOptionId: "a", responseTimeMs: 500, responseOrder: 1, correct: true
        }], updatedAtIso: new Date().toISOString()
      }]
    });

    await vi.waitFor(() => expect(root.querySelector(".question-card")?.textContent).toContain("Pergunta seguinte"));
    cleanups.forEach((cleanup) => cleanup());
  });

  it("hides the remove-alternative power control for true/false questions", async () => {
    const { app } = makeApp();
    const trueFalseSnapshot = structuredClone(snapshot);
    trueFalseSnapshot.rounds[0]!.questions[0]!.question = {
      ...question,
      type: "true_false",
      correctAnswer: true,
      options: undefined,
      correctOptionId: undefined
    };
    const root = document.createElement("main");

    await gameScreen(root, app, manifest, trueFalseSnapshot);

    expect(root.querySelector<HTMLElement>(".question-controls")?.hidden).toBe(true);
    expect(root.querySelector<HTMLButtonElement>(".power-button")?.disabled).toBe(true);
  });

  it("remove automaticamente uma reação visual após cinco segundos", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-06T12:00:00.000Z"));
    const { app } = makeApp();
    const root = document.createElement("main");

    await gameScreen(root, app, manifest, snapshot);
    root.querySelector<HTMLButtonElement>('[data-reaction="🔥"]')!.click();
    expect(root.querySelector(".game-reaction-feed .reaction-chip")).not.toBeNull();

    vi.advanceTimersByTime(5100);

    expect(root.querySelector(".game-reaction-feed .reaction-chip")).toBeNull();
  });
});
