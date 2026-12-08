# Quiz Club 2.0: regras e dinâmica das partidas

## Objetivo
Implementar pontuação por ordem de resposta, poderes de recuperação, votação de categorias antes de cada rodada, estatísticas gerais por jogador e feedback visual animado. Manter a experiência no stack Firebase Spark + Cloudflare Workers já existente, sem habilitar faturação ou serviços pagos.

## Decisões de produto
- Respostas corretas valem 10, 8, 6 e 4 pontos na ordem em que a sala recebe as respostas; acertos seguintes continuam valendo 4. Erro, tempo esgotado e tentativa invalidada valem 0. Empates confirmados pela sala compartilham a pontuação do lugar. Milissegundos não determinam nem aparecem na ordem.
- O vencedor isolado de cada rodada ganha 1 vitória de rodada, exibida separada dos pontos de pergunta; empates no primeiro lugar compartilham a vitória.
- Ao fechar cada rodada, cada jogador empatado em último por pontos acumulados ganha 1 carga, até 3. Uma carga remove visualmente um distrator incorreto numa pergunta de múltipla escolha, pode ser usada uma vez por pergunta e não revela a alternativa correta. O uso é anunciado para todos. Em V/F o poder fica indisponível.
- A cada interlúdio, 3 categorias elegíveis são votadas. Votos normais contam 1; quem está em último (menor pontuação acumulada) conta 2 votos com até 5 jogadores e 3 votos com 6–10; todos empatados em último recebem o peso. Empates de categoria usam a ordem alfabética para desempate.
- O ranking geral agrega resultados de partidas concluídas que já existem no armazenamento autorizado, sem um serviço pago ou um novo fornecedor.

## Plano de execução
1. Registrar testes de pontuação para 10/8/6/4, erros, empate e ausência de ordenação por milissegundos; atualizar motor e apresentação do placar.
2. Estender a sala em tempo real para atribuir ordem compartilhada a cada primeira resposta e comunicar eventos de uso de poder. Testar comando, identidade e evento público.
3. Persistir cargas e vitórias por rodada nos resultados; implementar o poder apenas em múltipla escolha, feedback/partículas e anúncio sincronizado.
4. Implementar interlúdio com 3 categorias determinísticas, votos ponderados pelo último lugar, seleção e publicação sincronizada da próxima rodada. Preservar retomada e desempate.
5. Consolidar ranking geral com pontos, partidas, vitórias, acertos e taxa de acerto; adicionar acesso visível a partir da tela inicial.
6. Polir animações responsivas e movimento reduzido; executar testes de fluxo, suíte existente, build e playtest local.

## Verificação
- Testes unitários de scoring e estado da sala antes e depois das alterações.
- Testes de tela/fluxo para votar, avançar a rodada, usar poder e restaurar resultado.
- `npm test` e `npm run build` no worktree isolado.
- Playtest local do modo multiplayer e revisão visual/responsiva.

## Riscos e mitigação
- Resultados legados não têm ordem emitida pela sala; devem continuar legíveis, com acertos sem ordem empatados no primeiro lugar para a nova métrica.
- As categorias novas precisam gerar o mesmo snapshot para todos; o anfitrião publica a rodada gerada e os outros clientes carregam o manifesto/snapshot compartilhado.
- O ranking geral varre o histórico de partidas já existente; limita-se a partidas concluídas e agrega apenas dados de jogo, sem perfis privados.
