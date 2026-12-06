/**
 * Motor de ranking — mantém a estrutura de arquivos prevista na seção 19
 * do plano. A implementação determinística vive em scoring-engine.ts
 * (mesmo algoritmo executado por todos os clientes).
 */
export { computeRanking, computeQuestionOutcome } from "./scoring-engine.js";
export type { RankingInput, QuestionOutcome } from "./scoring-engine.js";
