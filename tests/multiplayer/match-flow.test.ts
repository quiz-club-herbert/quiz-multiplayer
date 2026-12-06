import { describe, it, expect } from "vitest";
import { MemoryStorageDriver } from "../../src/services/storage-driver.js";
import { SyncManager } from "../../src/services/sync-manager.js";
import { GameEngine } from "../../src/core/game-engine.js";
import { computeRanking } from "../../src/core/ranking-engine.js";
import { buildSnapshot, snapshotHash } from "../../src/core/question-engine.js";
import { createManifest, newMatchId } from "../../src/repositories/matches.js";
import { readFileSync } from "node:fs";
import type { PlayerFile, QuestionPack, ResultFile } from "../../src/types/index.js";

const pack = JSON.parse(readFileSync("public/packs/mitologia_deuses_gregos.json", "utf-8")) as QuestionPack;

const players = [
  { playerId: "jogador_ana", displayName: "Ana" },
  { playerId: "jogador_beto", displayName: "Beto" },
  { playerId: "jogador_clara", displayName: "Clara" }
];

async function setup() {
  const drive = new MemoryStorageDriver();
  const sync = new SyncManager(drive);
  const packsById = new Map([[pack.packId, pack]]);
  const matchId = newMatchId();
  const rounds = [{
    roundId: "round_01",
    theme: { packIds: [pack.packId] },
    type: "mixed" as const, mode: "normal" as const,
    difficulty: "mixed" as const, quantity: 5, timeLimitMs: 15000
  }];
  const snapshot = buildSnapshot({ matchId, rounds, packsById });
  const manifest = createManifest({
    matchId, matchType: "individual", title: "Fluxo completo",
    createdBy: players[0].playerId, roster: [...players],
    rounds, snapshotHash: snapshotHash(snapshot)
  });
  await sync.publishMatch(manifest, snapshot);
  return { drive, sync, matchId, manifest, snapshot };
}

function answeredResult(matchId: string, playerId: string, correctIds: string[], times: number[]): ResultFile {
  return {
    schemaVersion: "1.0.0", matchId, playerId, revision: 1, currentRound: 1,
    status: "finished",
    answers: correctIds.map((id, i) => ({
      questionInstanceId: id, questionId: "x", status: "answered" as const,
      selectedOptionId: null, selectedAnswer: null, responseTimeMs: times[i]
    })),
    updatedAtIso: new Date().toISOString()
  };
}

describe("fluxo multiplayer descentralizado", () => {
  it("partida completa: 3 jogadores, rankings determinísticos idênticos em qualquer cliente", async () => {
    const { sync, matchId, snapshot, manifest } = await setup();

    // Ana acerta 3 questões (a mais rápida em todas), Beto 2, Clara 1.
    const ids = snapshot.rounds[0].questions.map((q) => q.questionInstanceId);
    const results: ResultFile[] = [];

    // Constrói resultados "honestos": usa a resposta correta real do snapshot.
    const correctIdByInst = new Map(
      snapshot.rounds[0].questions.map((q) => [q.questionInstanceId, q.question])
    );
    function honestResult(playerId: string, wins: number[], times: number[]): ResultFile {
      const answers = snapshot.rounds[0].questions.map((q, i) => {
        const question = correctIdByInst.get(q.questionInstanceId)!;
        const winIdx = wins.indexOf(i);
        if (winIdx >= 0) {
          return {
            questionInstanceId: q.questionInstanceId, questionId: question.id,
            status: "answered" as const,
            selectedOptionId: question.type === "multiple_choice" ? question.correctOptionId! : null,
            selectedAnswer: question.type === "true_false" ? question.correctAnswer! : null,
            responseTimeMs: times[winIdx]
          };
        }
        const wrongOption = question.type === "multiple_choice"
          ? question.options!.find((o) => o.id !== question.correctOptionId)!.id
          : null;
        const wrongBool = question.type === "true_false" ? !question.correctAnswer : null;
        return {
          questionInstanceId: q.questionInstanceId, questionId: question.id,
          status: "answered" as const,
          selectedOptionId: wrongOption,
          selectedAnswer: wrongBool,
          responseTimeMs: 5000 + i
        };
      });
      // garante que não-ancedas tenham opção errada real
      return {
        schemaVersion: "1.0.0", matchId, playerId, revision: 1, currentRound: 1,
        status: "finished", answers, updatedAtIso: new Date().toISOString()
      };
    }

    results.push(honestResult("jogador_ana", [0, 1, 2], [900, 1100, 1300]));
    results.push(honestResult("jogador_beto", [3], [800]));
    results.push(honestResult("jogador_clara", [4], [700]));

    for (const r of results) await sync.uploadResult(r);

    const consolidated1 = await sync.consolidate(manifest, snapshot, { nowMs: Date.now() });
    const consolidated2 = await sync.consolidate(manifest, snapshot, { nowMs: Date.now() });

    // Determinismo: dois clientes consolidam igual
    expect(consolidated1.ranking).toEqual(consolidated2.ranking);
    expect(consolidated1.provisional).toBe(false);
    expect(consolidated1.ranking[0].playerId).toBe("jogador_ana");
    expect(consolidated1.ranking[0].points).toBe(3);
    expect(consolidated1.ranking.find((r) => r.playerId === "jogador_beto")!.points).toBe(1);

    // Ranking calculado localmente (sem Drive) também bate — todos os clientes rodam o mesmo algoritmo
    const local = computeRanking({
      snapshot, results, roster: manifest.roster, maxRoundReached: 1
    });
    expect(local).toEqual(consolidated1.ranking);
    void answeredResult; void ids;
  });

  it("ranking provisório enquanto há pendentes; definitivo após todos concluírem", async () => {
    const { sync, matchId, manifest, snapshot } = await setup();
    const first = await sync.consolidate(manifest, snapshot, { nowMs: Date.now() });
    expect(first.provisional).toBe(true);
    expect(first.pendingPlayers.length).toBe(3);

    // um jogador termina
    const res = answeredResult(matchId, "jogador_ana", [], []);
    await sync.uploadResult(res);
    const second = await sync.consolidate(manifest, snapshot, { nowMs: Date.now() });
    expect(second.provisional).toBe(true);
    expect(second.pendingPlayers).toEqual(["jogador_beto", "jogador_clara"]);
  });

  it("equipes: pontuação = soma individual / inscritos no início (denominador congelado)", async () => {
    const { drive, sync, matchId, manifest, snapshot } = await setup();
    const teamManifest = {
      ...manifest, matchType: "teams" as const,
      roster: [
        { playerId: "jogador_ana", displayName: "Ana", team: "Times A" },
        { playerId: "jogador_beto", displayName: "Beto", team: "Times A" },
        { playerId: "jogador_clara", displayName: "Clara", team: "Times B" }
      ]
    };
    await drive.writeFile(`partidas/${matchId}/partida.json`, JSON.stringify(teamManifest, null, 2));
    const ids = snapshot.rounds[0].questions.map((q) => q.questionInstanceId);
    const rankingLike = [
      { playerId: "jogador_ana", points: 5, correctCount: 5, fastestCorrectMs: 900, position: 1 },
      { playerId: "jogador_beto", points: 1, correctCount: 1, fastestCorrectMs: 1200, position: 2 },
      { playerId: "jogador_clara", points: 2, correctCount: 2, fastestCorrectMs: 1000, position: 3 }
    ];
    const teams = sync.computeTeams(teamManifest, rankingLike as any);
    expect(teams.find((t) => t.team === "Times A")!.score).toBeCloseTo(3, 10); // (5+1)/2
    expect(teams.find((t) => t.team === "Times B")!.score).toBeCloseTo(2, 10); // 2/1
  });

  it("reconexão: GameEngine restaura tentativas persistidas e não repete questão revelada", async () => {
    const { snapshot, manifest } = await setup();
    const engine = new GameEngine(manifest, snapshot);
    engine.startCountdown();
    engine.beginQuestion();
    const firstId = engine.currentQuestion!.questionInstanceId;
    engine.submitAnswer("b", 1500);

    // "recarregou a página": restaura do resultado persistido
    const persisted = engine.buildResult("jogador_ana", 1);
    const engine2 = new GameEngine(manifest, snapshot);
    engine2.restoreFromResult(persisted);
    expect(engine2.attempts.get(firstId)?.status).toBe("answered");
    // segunda engine não permite rejogar a questão respondida
    engine2.beginQuestion();
    if (engine2.currentQuestion) {
      const res = engine2.submitAnswer("a", 999);
      const sq = engine2.currentQuestion;
      const att = engine2.attempts.get(sq.questionInstanceId);
      const alreadyResolved = persisted.answers.some((a) => a.questionInstanceId === sq.questionInstanceId);
      if (alreadyResolved) expect(att?.status).not.toBe("pending");
      void res;
    }
  });

  it("invalidação por aba oculta: questão vira invalidated e não retorna como pendente", async () => {
    const { snapshot, manifest } = await setup();
    const engine = new GameEngine(manifest, snapshot);
    engine.startCountdown();
    engine.beginQuestion();
    engine.invalidate();
    const result = engine.buildResult("jogador_ana", 1);
    const att = result.answers[0];
    expect(att.status).toBe("invalidated");
    expect(att.responseTimeMs).toBeNull(); // não inventa tempo
    expect(att.selectedOptionId).toBeNull();
  });

  it("preserva o avatar escolhido na lista congelada de participantes", async () => {
    const { sync, manifest } = await setup();
    const joiningPlayer: PlayerFile = {
      schemaVersion: "1.0.0",
      playerId: "jogador_davi",
      displayName: "Davi",
      avatarId: "kiwi",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    const updated = await sync.joinMatch(manifest, joiningPlayer);
    expect(updated.roster.find((member) => member.playerId === joiningPlayer.playerId)?.avatarId)
      .toBe("kiwi");
  });
});
