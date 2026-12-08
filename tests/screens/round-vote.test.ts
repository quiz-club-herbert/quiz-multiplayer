// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { App } from "../../src/app.js";
import { buildSnapshot, snapshotHash } from "../../src/core/question-engine.js";
import { roundVoteScreen } from "../../src/screens/round-vote.js";
import { MemoryCache } from "../../src/services/cache-manager.js";
import { saveLocalResult } from "../../src/repositories/results.js";
import type { AnswerRecord, MatchActivityState, MatchManifest, QuestionPack, ResultFile, RoundConfig } from "../../src/types/index.js";

const packFiles = (JSON.parse(readFileSync("public/packs/manifest.json", "utf-8")) as { files: string[] }).files;
const packs = packFiles.map((file) => JSON.parse(readFileSync(`public/packs/${file}`, "utf-8")) as QuestionPack);
const rounds: RoundConfig[] = [1, 2].map((number) => ({
  roundId: `round_${String(number).padStart(2, "0")}`,
  theme: { packIds: "all" }, type: "mixed", mode: "normal", difficulty: "mixed",
  quantity: 1, timeLimitMs: 15_000
}));
const matchId = "partida_votacao";
const snapshot = buildSnapshot({ matchId, rounds, packsById: new Map(packs.map((pack) => [pack.packId, pack])) });
const manifest: MatchManifest = {
  schemaVersion: "1.0.0", matchId, matchType: "individual", title: "Votação de teste",
  createdBy: "jogador_host", createdAtIso: "2026-12-07T10:00:00.000Z",
  roster: [{ playerId: "jogador_host", displayName: "Host" }], rounds,
  snapshotHash: snapshotHash(snapshot), status: "in_progress", syncWindowMs: 120_000,
  activeRoundIndex: 0
};

function makeApp() {
  const cleanups: (() => void)[] = [];
  let activityListener: ((activity: MatchActivityState) => void) | null = null;
  const sync = {
    hasLiveRoom: false,
    loadMatchActivity: vi.fn(async (): Promise<MatchActivityState> => ({ votes: [], messages: [], reactions: [], liveResults: [] })),
    loadResults: vi.fn(async () => []),
    loadMatch: vi.fn(async () => null),
    voteCategory: vi.fn(async () => undefined),
    advanceRound: vi.fn(async () => manifest),
    uploadResult: vi.fn(async () => undefined),
    syncLiveResult: vi.fn(async () => undefined),
    subscribeMatchActivity: vi.fn((_matchId: string, listener: (activity: MatchActivityState) => void) => {
      activityListener = listener;
      return () => undefined;
    })
  };
  const app = {
    player: { playerId: "jogador_host", displayName: "Host", avatarId: "lume" },
    catalog: { valid: packs.map((pack) => ({ pack, sourceFile: pack.packId, validation: { ok: true, file: pack.packId, errors: [], warnings: [] } })), invalid: [], conflicts: [] },
    cache: new MemoryCache(), sync,
    sfx: { click: vi.fn(), correct: vi.fn(), wrong: vi.fn(), timeout: vi.fn(), countdownBeep: vi.fn(), victory: vi.fn() },
    particles: { burst: vi.fn(), confetti: vi.fn(), enabled: false },
    settings: { reduceMotion: false, muted: false, quality: "ultra" },
    navigate: vi.fn(), registerScreenCleanup: vi.fn((cleanup: () => void) => cleanups.push(cleanup))
  } as unknown as App;
  return { app, sync, cleanups, publishActivity: (activity: MatchActivityState) => activityListener?.(activity) };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("interlúdio de votação de categoria", () => {
  it("vai para o placar quando não há outra rodada normal", async () => {
    const { app, cleanups } = makeApp();
    const root = document.createElement("main");

    await roundVoteScreen(root, app, manifest, snapshot, 1);

    expect(app.navigate).toHaveBeenCalledOnce();
    expect(root.querySelector(".round-vote-shell")).toBeNull();
    cleanups[0]?.();
  });

  it("reserva a rodada de desempate para a tela de resultados", async () => {
    const { app, cleanups } = makeApp();
    const reservedManifest = { ...manifest, tiebreakerRoundId: "round_02" };
    const root = document.createElement("main");

    await roundVoteScreen(root, app, reservedManifest, snapshot, 0);

    expect(app.navigate).toHaveBeenCalledOnce();
    expect(root.querySelector(".round-vote-shell")).toBeNull();
    cleanups[0]?.();
  });

  it("mostra três escolhas quando o catálogo contém só duas categorias", async () => {
    const { app, sync, cleanups, publishActivity } = makeApp();
    sync.hasLiveRoom = true;
    const root = document.createElement("main");

    await roundVoteScreen(root, app, manifest, snapshot, 0);

    const choices = [...root.querySelectorAll<HTMLButtonElement>(".round-vote-choice")];
    expect(choices).toHaveLength(3);
    expect(choices.map((choice) => choice.textContent).join(" ")).toContain("Mistura surpresa");
    expect(sync.loadResults).not.toHaveBeenCalled();
    const firstOption = choices[0]!;
    publishActivity({ votes: [], messages: [], reactions: [], liveResults: [] });
    expect(root.querySelector(".round-vote-choice")).toBe(firstOption);
    cleanups[0]?.();
  });

  it("não avança automaticamente enquanto um participante ainda não terminou", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-07T10:00:00.000Z"));
    const { app, sync, cleanups } = makeApp();
    const root = document.createElement("main");

    await roundVoteScreen(root, app, manifest, snapshot, 0);
    await vi.advanceTimersByTimeAsync(21_000);

    expect(sync.advanceRound).not.toHaveBeenCalled();
    expect(root.querySelector(".round-vote-status")?.textContent?.toLowerCase()).toContain("continua aberta");
    cleanups[0]?.();
  });

  it("orienta reconectar e votar novamente quando está offline", async () => {
    const navigatorDescriptor = Object.getOwnPropertyDescriptor(window.navigator, "onLine");
    Object.defineProperty(window.navigator, "onLine", { configurable: true, value: false });
    const { app, sync, cleanups } = makeApp();
    const root = document.createElement("main");

    try {
      await roundVoteScreen(root, app, manifest, snapshot, 0);
      const firstChoice = root.querySelector<HTMLButtonElement>(".round-vote-choice");
      expect(firstChoice).not.toBeNull();
      firstChoice!.click();

      expect(sync.voteCategory).not.toHaveBeenCalled();
      expect(firstChoice?.getAttribute("aria-pressed")).toBe("false");
      expect(document.querySelector(".toast")?.textContent).toMatch(/reconecta.*vota novamente/i);
    } finally {
      if (navigatorDescriptor) Object.defineProperty(window.navigator, "onLine", navigatorDescriptor);
      else Reflect.deleteProperty(window.navigator, "onLine");
      cleanups[0]?.();
    }
  });

  it("não deixa o navegador conceder carga em salas ao vivo", async () => {
    const { app, sync, cleanups, publishActivity } = makeApp();
    sync.hasLiveRoom = true;
    const twoPlayerManifest: MatchManifest = {
      ...manifest,
      roster: [...manifest.roster, { playerId: "jogador_amiga", displayName: "Amiga" }]
    };
    const question = snapshot.rounds[0]!.questions[0]!;
    const answerFor = (correct: boolean, responseOrder: number): AnswerRecord => {
      if (question.question.type === "multiple_choice") {
        const selectedOptionId = correct
          ? question.question.correctOptionId!
          : question.question.options!.find((option) => option.id !== question.question.correctOptionId)!.id;
        return { questionInstanceId: question.questionInstanceId, questionId: question.question.id,
          status: "answered", selectedOptionId, selectedAnswer: null, responseTimeMs: 1000, responseOrder };
      }
      return { questionInstanceId: question.questionInstanceId, questionId: question.question.id,
        status: "answered", selectedOptionId: null,
        selectedAnswer: correct ? question.question.correctAnswer : !question.question.correctAnswer,
        responseTimeMs: 1000, responseOrder };
    };
    const hostResult: ResultFile = {
      schemaVersion: "1.0.0", matchId, playerId: "jogador_host", revision: 1,
      currentRound: 1, status: "playing", answers: [answerFor(false, 2)], powerCharges: 0,
      updatedAtIso: "2026-12-07T10:00:00.000Z"
    };
    const unfinishedFriend: ResultFile = {
      schemaVersion: "1.0.0", matchId, playerId: "jogador_amiga", revision: 1,
      currentRound: 1, status: "playing", answers: [],
      updatedAtIso: "2026-12-07T10:00:00.000Z"
    };
    const finishedFriend: ResultFile = {
      ...unfinishedFriend, revision: 2, answers: [answerFor(true, 1)]
    };
    sync.loadMatchActivity.mockResolvedValue({
      votes: [], messages: [], reactions: [], liveResults: [hostResult, unfinishedFriend]
    });
    await saveLocalResult(app.cache, hostResult);
    const root = document.createElement("main");

    await roundVoteScreen(root, app, twoPlayerManifest, snapshot, 0);

    expect(sync.uploadResult).not.toHaveBeenCalled();
    expect((await app.cache.get<ResultFile>(`quiz:result:${matchId}:jogador_host`))?.powerCharges).toBe(0);

    publishActivity({ votes: [], messages: [], reactions: [], liveResults: [hostResult, finishedFriend] });
    await vi.waitFor(() => expect(root.querySelector(".round-vote-status")?.textContent).toContain("aguardar"));
    expect(sync.uploadResult).not.toHaveBeenCalled();
    expect(sync.syncLiveResult).not.toHaveBeenCalled();
    expect((await app.cache.get<ResultFile>(`quiz:result:${matchId}:jogador_host`))?.powerCharges).toBe(0);
    cleanups[0]?.();
  });
});
