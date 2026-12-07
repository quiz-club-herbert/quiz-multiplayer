# Arquitetura — Quiz Multiplayer

## Visão geral

Aplicação web estática (Vite + TypeScript) publicada em HTTPS pelo GitHub Pages.
Firebase Authentication valida o login Google e Cloud Firestore guarda partidas,
snapshots, resultados e um índice pequeno de partidas abertas. O Worker Cloudflare
existente valida a identidade para as salas de atividade em WebSocket; uma Durable
Object SQLite por partida coordena chat, votos, reações e presença.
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
│   ├── firebase-config.ts    # configuração Firebase e endpoint público do Worker
│   ├── live-room-client.ts   # tickets autenticados, WebSocket, estado e reconexão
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
workers/firebase-admin-api/
└── src/              # API admin + ticket e Durable Object QuizRoom
```

## Fluxo de uma partida

1. **Publicação** — o criador monta rodadas, o app gera o snapshot determinístico
   (seed = `matchId + roundId`), calcula `snapshotHash` e publica
   `partidas/<id>/partida.json` + `perguntas_snapshot.json`.
2. **Entrada** — jogadores escrevem seu arquivo em `participantes/`; o manifesto
   publica o roster (lista congelada no início). No modo Firebase, cada perfil
   usa `jogador_<uid Firebase>` para que o cliente não escolha outra identidade.
3. **Jogo** — cada jogador roda as questões no SEU dispositivo com cronômetro local;
   cada tentativa termina em `answered` | `timeout` | `invalidated` (uma única vez por
   `questionInstanceId`); resultados cumulativos com `revision` sobem por
   `resultados/jogador_<uid>.json`. Chat, votos, reações e presença usam WebSocket
   via Cloudflare Durable Object; cada ligação obtém do Worker um ticket de uso
   único depois de validar token, membro ativo e roster. Aba oculta durante a
   tentativa invalida a questão; recarga retoma da próxima pendência via resultado.
   No modo com sala ao vivo, cada resposta também segue pelo WebSocket para
   animar o placar em tempo real. O cliente grava o resultado no Firestore ao
   fechar cada rodada e ao terminar a partida; a sala recupera as respostas em
   cache quando uma ligação cai e volta.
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

No modo Firebase, a variável pública opcional `VITE_FIREBASE_ADMIN_API_URL`
ativa o transporte WebSocket. Sem ela, o app conserva a compatibilidade de
atividade pelo Firestore. O modo local usa o simulador em localStorage.

## Leituras e cotas gratuitas

- A descoberta de partidas usa o índice pequeno `openMatches`. No lobby e no
  ecrã de resultados, as mudanças de roster, início e desempate observam apenas
  o documento canônico `partida.json`; não carregam todos os arquivos da partida.
- Em salas ao vivo, chat, votos, reações, presença e respostas recentes passam
  pelo Durable Object. Firestore fica para autenticação, manifesto, snapshot e
  checkpoints/resultados finais. Se o Worker estiver ausente, o modo de
  compatibilidade usa arquivos do Firestore.
- Firebase Spark inclui limites diários; ao excedê-los, leituras/gravações podem
  ser recusadas até à renovação. Não há migração automática para faturação. As
  cotas e o comportamento atual estão na
  [página oficial de planos do Firebase](https://firebase.google.com/docs/projects/billing/firebase-pricing-plans).
- O plano Cloudflare Workers Free também tem limites de pedidos, CPU e operações
  SQLite. Atingir uma cota gratuita faz a operação falhar até à renovação; não
  ativa upgrade nem cobrança. Verifique os valores atuais nas páginas oficiais de
  [Workers](https://developers.cloudflare.com/workers/platform/pricing/) e
  [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/).

## Segurança e falhas

- A configuração Firebase Web é pública e é incluída no bundle. Não usar service
  account keys, client secrets ou tokens privados no site.
- As regras Firestore exigem autenticação, validam campos, limitam conteúdo a
  menos de 900 KiB UTF-8 e negam exclusões pelo cliente. Qualquer utilizador
  autenticado partilha o mesmo banco; não há allowlist de amigos.
- No plano Spark, quota excedida pausa operações até a quota renovar; o app não
  ativa faturação nem troca automaticamente para Blaze.
- O Worker usa Workers Free e Durable Objects SQLite. Cada sala retém no máximo
  100 mensagens para reconexão e expira o estado após 24 horas sem jogadores
  conectados. Ao esgotar uma cota gratuita, operações falham até a renovação; não
  há upgrade ou cobrança automática. Os logs persistentes ficam desligados.
- JSON sempre tratado como dados: `JSON.parse` estrito, renderização como texto
  (nunca HTML), nada de código embutido.
- Conflito de `packId` entre arquivos ⇒ ambos saem do catálogo jogável + alerta.
- Schema arbitrário baixado de pacote jamais é aceito: usa-se o schema versionado
  distribuído com o jogo.
- Falhas de rede: fila de sincronização persistente; resultado nunca se perde.
