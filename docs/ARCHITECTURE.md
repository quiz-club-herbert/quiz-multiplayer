# Arquitetura — Quiz Multiplayer

## Visão geral

Aplicação web estática (Vite + TypeScript) publicada em HTTPS pelo GitHub Pages.
Firebase Authentication valida o login Google e Cloud Firestore guarda partidas,
snapshots, resultados e um índice pequeno de partidas abertas. Não há servidor
próprio nem WebSockets.
A competição é resolvida por algoritmo determinístico idêntico em todos os clientes.

## Regra central (seção 1.1 do plano)

A velocidade é medida pelo próprio dispositivo de cada jogador, do instante em que a
pergunta e as alternativas ficam visíveis e interativas até a seleção
(`performance.now()` local). O Firestore comunica estados e resultados; nunca é
cronômetro nem árbitro por ordem de chegada.

## Camadas

```
src/
├── core/            # lógica pura e determinística (sem DOM/rede)
│   ├── deterministic.ts      # PRNG mulberry32, Fisher–Yates, FNV-1a
│   ├── question-engine.ts    # seleção, snapshot, hash, correção via snapshot
│   ├── timer-engine.ts       # cronômetro local (start/elapsed/stop/visibilidade)
│   ├── scoring-engine.ts     # regra de velocidade (seção 10)
│   ├── ranking-engine.ts     # re-export (estrutura da seção 19)
│   ├── round-engine.ts       # consultas de rodadas
│   └── game-engine.ts        # máquina de estados da sessão de jogo
├── services/
│   ├── storage-driver.ts     # interface StorageDriver + MemoryStorageDriver
│   ├── firebase-auth.ts      # Firebase Authentication + login Google
│   ├── firebase-storage.ts   # driver Firestore + índice de partidas abertas
│   ├── firebase-config.ts    # leitura das quatro variáveis públicas VITE_FIREBASE_*
│   ├── question-pack-import.ts # validação e importação de JSON local
│   ├── question-pack-seed.ts # semeia exemplos apenas em caminhos ausentes
│   ├── local-drive-driver.ts # adaptador em disco (Node: testes/CLI)
│   ├── local-sim-driver.ts   # simulador em localStorage (navegador/demo)
│   ├── sync-manager.ts       # protocolo descentralizado (manifesto/resultados)
│   ├── sync-queue.ts         # fila incremental com lote, pausável, persistente
│   ├── cache-manager.ts      # IndexedDB → localStorage → memória (com avisos)
│   └── file-validator.ts     # Ajv 2020-12 + regras semânticas da seção 4
├── repositories/     # catálogo de perguntas, partidas, jogadores, resultados
├── database/         # acesso único ao cache persistente
├── screens/          # home, matches (lista+criação), game, results, admin
├── components/       # helpers de DOM (el, toast, countdown, avatares)
├── animations/       # partículas canvas (Ultra/Normal/Desempenho)
├── audio/            # SFX sintetizados (WebAudio), mudo/volume
└── types/            # contratos espelhando public/schemas/*.json
```

## Fluxo de uma partida

1. **Publicação** — o criador monta rodadas, o app gera o snapshot determinístico
   (seed = `matchId + roundId`), calcula `snapshotHash` e publica
   `partidas/<id>/partida.json` + `perguntas_snapshot.json`.
2. **Entrada** — jogadores escrevem seu arquivo em `participantes/`; o manifesto
   publica o roster (lista congelada no início).
3. **Jogo** — cada jogador roda as questões no SEU dispositivo com cronômetro local;
   cada tentativa termina em `answered` | `timeout` | `invalidated` (uma única vez por
   `questionInstanceId`); resultados cumulativos com `revision` sobem por
   `resultados/jogador_<uuid>.json`. Aba oculta durante a tentativa invalida a questão;
   recarga retoma da próxima pendência via resultado persistido.
4. **Consolidação** — qualquer cliente baixa todos os resultados e executa o mesmo
   algoritmo: recalcula a correção pelo snapshot (ignora o campo `correct` declarado),
   descarta resultados fora do roster, duplicados ou respostas acima do tempo da
    questão e dá +1 ao(s) mais rápido(s) correto(s) por questão (empate exato em ms
    → +1 para cada). Ranking **provisório** enquanto há jogadores pendentes;
    torna-se **definitivo** quando todos submetem o resultado. A tela consulta
    automaticamente por até `syncWindowMs`; depois, a atualização é manual.

## Determinismo

- `buildSnapshot` usa PRNG semeado por `matchId:roundId` — mesmos pacotes de entrada
  ⇒ mesmo snapshot em qualquer máquina (validado por `snapshotHash` no manifesto).
- Opções são embaralhadas no snapshot (mesma ordem para todos).
- `computeRanking` é função pura: dois clientes com os mesmos arquivos produzem o
  mesmo ranking (teste em `tests/multiplayer/match-flow.test.ts`).

## Modos de operação

| Modo | Quando | Driver |
|---|---|---|
| `firebase` | As quatro variáveis públicas `VITE_FIREBASE_*` estão completas e o utilizador entrou com Google | `FirebaseStorageDriver` |
| `local-sim` | configuração Firebase ausente ou incompleta | `LocalSimDriver` (localStorage) |

## Segurança e falhas

- A configuração Firebase Web é pública e é incluída no bundle. Não usar service
  account keys, client secrets ou tokens privados no site.
- As regras Firestore exigem autenticação, validam campos, limitam conteúdo a
  menos de 900 KiB UTF-8 e negam exclusões pelo cliente. Qualquer utilizador
  autenticado partilha o mesmo banco; não há allowlist de amigos.
- No plano Spark, quota excedida pausa operações até a quota renovar; o app não
  ativa faturação nem troca automaticamente para Blaze.
- JSON sempre tratado como dados: `JSON.parse` estrito, renderização como texto
  (nunca HTML), nada de código embutido.
- Conflito de `packId` entre arquivos ⇒ ambos saem do catálogo jogável + alerta.
- Schema arbitrário baixado de pacote jamais é aceito: usa-se o schema versionado
  distribuído com o jogo.
- Falhas de rede: fila de sincronização persistente; resultado nunca se perde.
