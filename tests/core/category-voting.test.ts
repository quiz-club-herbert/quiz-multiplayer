import { describe, expect, it } from "vitest";
import {
  computeWeightedCategoryTally, selectCategoryOptions, type VoteOption
} from "../../src/core/category-voting.js";

const options: VoteOption[] = [
  { id: "music", label: "Música" },
  { id: "science", label: "Ciência" },
  { id: "history", label: "História" },
  { id: "anime", label: "Animes" }
];

describe("votação de categoria por rodada", () => {
  it("mostra três opções determinísticas para a mesma partida e rodada", () => {
    const first = selectCategoryOptions(options, "partida_abc:round_02");
    expect(first).toHaveLength(3);
    expect(selectCategoryOptions(options, "partida_abc:round_02")).toEqual(first);
    expect(new Set(first.map((option) => option.id)).size).toBe(3);
  });

  it("dá peso 2 ao último com até cinco jogadores e 3 com seis ou mais", () => {
    const votes = [
      { playerId: "ana", categoryId: "history" },
      { playerId: "beto", categoryId: "music" },
      { playerId: "clara", categoryId: "music" }
    ];
    const smallRoster = ["ana", "beto", "clara"].map((playerId) => ({ playerId, points: playerId === "ana" ? 0 : 4 }));
    const largeRoster = [...smallRoster, ...["d", "e", "f"].map((playerId) => ({ playerId, points: 5 }))];

    expect(computeWeightedCategoryTally(options, votes, smallRoster).get("history")).toBe(2);
    expect(computeWeightedCategoryTally(options, votes, largeRoster).get("history")).toBe(3);
  });

  it("concede o peso reforçado a todos os empatados em último", () => {
    const ranking = [
      { playerId: "ana", points: 0 }, { playerId: "beto", points: 0 }, { playerId: "clara", points: 4 }
    ];
    const tally = computeWeightedCategoryTally(options, [
      { playerId: "ana", categoryId: "history" },
      { playerId: "beto", categoryId: "music" },
      { playerId: "clara", categoryId: "music" }
    ], ranking);
    expect(tally.get("history")).toBe(2);
    expect(tally.get("music")).toBe(3);
  });
});
