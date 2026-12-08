Original prompt: Build Quiz Club 2.0 with attractive animated UI and avatars, make shared multiplayer and player/admin sign-in work, publish it through genuinely free services, and verify the result.

## Progress

- 2026-12-07 release: deployed `quiz-club-auth-admin` with SQLite Durable Object `QuizRoom`; Cloudflare confirmed the binding and returned the Worker URL. Revoked the 7-day, Workers-Scripts-only deploy token immediately afterward. No billing permission, card, or paid trial was used.
- Published the current `firestore.rules` from the Firebase Console. The Console confirmed propagation; these rules add canonical-manifest validation, restrict player writes to their own match files, and keep membership admin-managed.
- Re-ran the unit suite (176 passed, 12 skipped), production build, and question-pack validation (2/2). Worker type-check and a Wrangler dry-run from the Worker directory passed. The local Firestore emulator check could not run because this machine has Java 17; GitHub Actions provisions Java 21 and will rerun it before Pages deployment.
- GitHub Actions run `47762589299` passed every step on commit `fd200bf`, including Java 21 Firestore rules tests, unit tests, full local game smoke, Firebase login smoke, and Pages deployment. The live Pages URL loaded in Firebase mode as the admin; the Partidas page showed both packs, the default 10-question configuration, no open matches, and no console errors.
- Live Worker smoke checks returned the expected `401` on the protected admin and ticket routes, and `401 invalid-room-ticket` from the Durable Object WebSocket path. No production match or friend account was created; the live room UI is ready for the admin to publish the first match when invited players are ready.

- Published GitHub Pages and the Firebase Admin Worker on the free Cloudflare Workers plan. Firebase remains on Spark ($0/month); Workers observability logs are disabled.
- Enabled Firebase Google and email/password providers; verified the default Firestore database and published member-only rules in the Firebase console.
- Reloading the published site showed the Firebase member-login screen. Google admin sign-in succeeded and the app reached the Firebase dashboard.
- Live admin-panel check reproduced `Failed to execute 'fetch' on 'Window': Illegal invocation` while listing member accounts.
- Root cause: `FirebaseAdminApiClient` stores the browser's native `fetch` function and invokes it as an object method, which binds `this` to the client instead of `window`.
- Added a browser-receiver regression test first; it failed with the reproduced `TypeError: Illegal invocation`, confirming the root cause.
- Bound the client's fetcher to `globalThis`; the targeted Firebase admin API tests pass (3/3).
- Committed the fix as `6d4a78e`; the full GitHub Actions suite passed and Pages republished.
- Verified live Google admin login, Firebase mode, package loading, Worker member listing, and open-match listing. Browser console showed no errors or warnings.
- Disabled end-user sign-up and account deletion after the admin bootstrap; email-enumeration protection remains on. Google and email/password sign-in remain enabled.
- Created one temporary smoke-test player through the admin Worker, signed in by username/password, changed its password, reset it as admin, then revoked it. The admin list returned to empty; no test members or matches remain.
- Updated README and setup/admin guides so they describe the deployed Firebase/Worker state and private rules rather than the old demo/pending state.

## Next

- The owner can create player accounts from the admin panel when friends are ready; there are no friend accounts or active matches configured yet.

## Live match feature work — 2026-12-06

- New user request: add synchronized start countdown, immediate feedback/explanation, live animated scoreboard, optional lightning tiebreaker, category voting, quick reactions, in-game text chat, rematch, and connection status with automatic recovery; make the flow more intuitive and animated.
- Design and implementation plan are recorded in `docs/superpowers/specs/2026-12-06-live-match-features-design.md` and `docs/superpowers/plans/2026-12-06-live-match-features.md`.
- The initial implementation uses only the existing Firebase `files` storage path under `partidas/`; it adds no external service or billing path.
- Added test-first coverage for activity limits, per-player voting/reaction, live file subscriptions, shared countdown, answer explanation, live ranking movement, automatic reaction expiry, optional tiebreaker, and rematch.
- Added Firestore descendant listeners and memory-driver notifications; chat is capped at 10 messages per player per match and 240 characters per message, and the UI shows the latest 40 messages.
- Creation and joining now route through a lobby with category voting, roster, chat, reactions, and the host-only shared start.
- The game shows instant right/wrong feedback with answer explanations, an animated live scoreboard, quick reactions, chat, and connection recovery. Reactions clear automatically after five seconds.
- The tiebreaker is reserved but skipped during normal play; the host can start it after a final first-place tie. Results offer a new lobby for a rematch.
- Local checks passed: 123 unit tests, 24 focused feature tests, TypeScript build, question validation, and full LocalSim Playwright flow. Screenshots were inspected at desktop and mobile widths; no console errors or horizontal overflow appeared.
- Local Firestore emulator rules tests could not start because this machine has Java 17 and current Firebase Tools requires Java 21. GitHub Actions already provisions Java 21 and runs rules tests; the workflow now runs both the complete LocalSim game smoke and the configured Firebase login smoke before deployment.
- Published commit `6184258`; GitHub Actions run `47699723082` passed every check, including the Firestore emulator rules, both browser smoke flows, and GitHub Pages deploy. Confirmed the live page and its lobby/game/results assets return HTTP 200 and contain the new voting, tiebreaker, and rematch UI.
- No paid services or billing settings were added or changed.

## Salas ao vivo gratuitas — 2026-12-06

- Nova solicitação: usar a melhor arquitetura realmente gratuita para grupos pequenos e testar antes de publicar.
- Mantidos Firebase Auth/Firestore para autenticação, roster, perguntas e resultados. As salas transitórias usam um Durable Object SQLite por partida no Worker existente; não foi habilitado billing, cartão, teste pago nem logs persistentes.
- O Worker agora valida token Firebase, membro ativo, UID canônico `jogador_<uid>` e roster antes de emitir ticket de 30 segundos, de uso único e limitado à origem do site.
- O `QuizRoom` mantém WebSocket hibernável, chat/votos/reações/presença, confirmação do servidor, chat de 240 caracteres e antispam de 1,2 s. Remove o teto de dez mensagens enviadas e limita o histórico a 100 mensagens; apaga estado e tickets depois de 24 horas sem clientes conectados.
- O frontend renova tickets e reconecta com backoff, mantém o indicador ligado ao estado do socket, vincula perfil ao UID autenticado e mostra presença no lobby. Simulador e persistência de partidas/resultados continuam separados do transporte social.
- A suíte de testes passou; o build Vite e a validação de perguntas passaram; o fluxo Playwright local completou lobby, chat, votos, reações, feedback, ranking e revanche sem erros de console nem overflow em mobile.
- O emulador de regras Firestore não rodou porque esta máquina tem Java 17 e Firebase Tools exige Java 21. A Durable Object abriu pelo Wrangler local; o dry-run mostrou o binding SQLite `QuizRoom`; testes diretos cobriram autorização, tickets de uso único, estado compartilhado e reconexão.
- Histórico: no momento daquela verificação (2026-12-06), a nova implementação ainda não estava no site; isso foi resolvido pelo deploy do Worker em 2026-12-07. O Pages ainda aguarda o push e o workflow descritos acima.

## Otimização e verificação final — 2026-12-06

- O placar recebe respostas recentes pelo WebSocket. O Firestore guarda checkpoints ao final de cada rodada e o resultado final; a sincronização repõe respostas do cache depois de uma reconexão.
- Renovação da autorização de sala ocorre a cada três minutos; o lease do Worker vence em cinco minutos. Chat, voto e reação têm antispam por jogador.
- Lobby e resultados agora observam apenas o documento canônico `partida.json`. O roster vem do manifesto; o lobby deixou de reler todos os arquivos de participantes durante atualizações.
- `npm test`: 176 passaram, 12 ignorados. `npm run test:rules`: 12 passaram no emulador Firestore. `npm run build`, validação dos dois pacotes, smoke da tela de login e type-check do Worker passaram.
- O primeiro teste de regras revelou uma interpolação inválida no caminho do manifesto; ela foi corrigida e a suíte do emulador passou depois. O build emite aviso de chunk JavaScript acima de 500 kB, sem falhar.
- Wrangler dry-run inclui o Durable Object SQLite `QuizRoom` e reportou 120.94 KiB (27.64 KiB gzip). O CLI não está autenticado e não houve publicação das novas versões; o site online continua na versão anterior.
- Não foi configurada faturação nem feito upgrade. A implementação e verificações locais não consomem recursos de plano pago.

## Revisão da versão 2.0 — 2026-12-08

- A suíte focada confirmou a privacidade das respostas ao vivo e a pontuação calculada pelo servidor; corrigi a tipagem do retorno de `markQuestionReady` para representar explicitamente `null` quando não há sala ao vivo.
- Revisão das capturas desktop/mobile apontou que o controle de poder ainda ocupava espaço em perguntas V/F. Agora a área inteira do poder fica oculta nesses casos; a sala também rejeita o comando no servidor.
- Playwright smoke percorreu perfil, sala, votação, chat, contagem, resposta/feedback, placar, revanche; sem erros de console e sem overflow nos tamanhos responsivos verificados.
- Build, suíte completa, regras Firestore, validação de perguntas e conferência final de publicação ainda precisam ser rodados nesta revisão.
- Verificação final local desta revisão: `npm test` passou com 219 aprovados e 12 ignorados; `npm run build` passou (Vite mantém o aviso já conhecido de chunk JavaScript acima de 500 kB); Worker type-check, `npm run validate:questions -- public/packs/`, Firestore Emulator (12 regras), Wrangler dry-run e `git diff --check` passaram.
- O smoke visual percorreu o jogo até à revanche sem erros de console; as capturas desktop/mobile foram inspecionadas e a captura V/F confirma que o poder já não aparece nessa modalidade.
- A publicação ainda depende da etapa protegida de autenticação Cloudflare; o dry-run foi local e não alterou o Worker online.

## Pontuação e dinâmica das rodadas — 2026-12-08

- A pontuação por pergunta usa a ordem de confirmação do servidor, sem comparar milissegundos: 10, 8, 6 e 4 pontos; do quarto lugar em diante, 4. Respostas erradas e tempo esgotado valem zero. O(s) vencedor(es) da rodada ganham mais 1 ponto.
- O jogador ou jogadores em último lugar recebem poder de eliminar uma alternativa errada; o comando só aparece e só é aceite em perguntas de múltipla escolha. O uso é anunciado a todos os participantes.
- Cada intervalo entre rodadas oferece três categorias; votos de quem está em último valem 2 até cinco jogadores e 3 entre seis e dez. Empates de votação são resolvidos por sorteio reproduzível da sala.
- Adicionado um intervalo de 3 segundos para ler a explicação antes de a pergunta seguinte começar, avanço automático no cliente e recuperação por snapshot autenticado se a confirmação de uma resposta se perder. Enquanto a sala reconcilia, a resposta fica bloqueada para evitar duplicação.
- Mantidos feedback visual/sonoro, placar ao vivo, desempate, reações, chat, conexão/reconexão, revanche e ranking geral com estatísticas.
- Verificações finais locais: `npm test -- --run` (224 passaram, 12 ignorados); `npm run build`; `npm run validate:questions -- public/packs/` (2/2); type-check do Worker; Firestore Emulator (12 regras); Wrangler dry-run e `git diff --check` passaram. O smoke Playwright percorreu a partida até à revanche sem erros de console.
- O build mantém um aviso de chunk JavaScript acima de 500 kB. Não há mudança de plano nem de cobrança. A nova versão ainda não foi publicada: o Worker online e o Pages continuam na versão anterior até concluir o deploy.
