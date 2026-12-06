# Quiz Club — Sala ao vivo e fluxo de partida

## Objetivo

Adicionar à versão publicada um lobby intuitivo antes da partida e ferramentas
sociais durante o jogo: votação de categoria, chat curto, reações, contagem
regressiva sincronizada, placar ao vivo, desempate rápido, revanche e estado de
conexão com retomada automática.

## Fluxo e interface

1. Quem cria a partida passa a ser o anfitrião e entra numa sala de espera.
2. Amigos entram na mesma sala, veem os participantes conectados, votam numa
   categoria, conversam e reagem.
3. O anfitrião vê o placar dos votos e inicia; a categoria vencedora define o
   tema das rodadas que ainda usam “Todos os temas”. Só aparecem categorias
   com perguntas suficientes para a maior rodada aberta. Empate na votação usa
   a ordem alfabética dos nomes, anunciada na própria sala.
4. Todos recebem o mesmo `startsAtIso` e veem a contagem regressiva 3–2–1.
5. Durante as perguntas, a resposta correta e a explicação aparecem de imediato;
   um placar compacto mostra mudanças de posição, com chat e reações num painel
   recolhível em celular e num painel lateral em ecrãs largos.
6. No fim, o ranking definitivo identifica empate no primeiro lugar. O anfitrião
   pode ativar uma única rodada opcional de três perguntas de cinco segundos.
   Se não houver empate, a rodada fica escondida e não afeta a pontuação.
7. Qualquer participante pode criar uma revanche com as mesmas pessoas e
   configurações; ela abre um novo lobby e preserva a partida anterior.

## Arquitetura e custo

- Continuar a usar os documentos da coleção `files` em `partidas/{matchId}/...`
  e as regras privadas já publicadas. Não criar serviços pagos nem ativar
  faturação.
- Gravar o voto e a reação atual em arquivos próprios por jogador; cada mensagem
  de chat tem ID único, evitando sobrescritas entre jogadores simultâneos.
- O cliente limita cada mensagem a 240 caracteres, impõe intervalo de envio e
  apresenta até 40 mensagens recentes. Reações são substituídas por jogador.
- O placar escuta os arquivos de resultados; efeitos, transições e partículas
  permanecem locais. A aplicação evita polling no Firebase quando o listener
  em tempo real está disponível e faz fallback com intervalo moderado.
- O indicador combina `navigator.onLine`, erros do listener e reconexão do SDK;
  ao voltar à rede, tenta sincronizar o resultado pendente e atualiza o lobby.
- Respeitar teclado, toque, foco visível e `prefers-reduced-motion`.

## Critérios de aceitação

- O anfitrião cria um lobby, participantes autorizados entram e veem presença,
  votos, chat e reações atualizados entre dispositivos.
- Só o anfitrião inicia ou ativa o desempate na interface; todos observam a
  contagem compartilhada e o estado de partida.
- Resposta errada mostra alternativa correta e explicação; acerto/erro têm
  feedback sonoro e visual acessível.
- O placar atualiza após respostas e anima mudanças de posição sem cobrir a
  pergunta ou os controles.
- Um empate no primeiro lugar pode iniciar uma rodada relâmpago uma única vez;
  sem empate, nenhuma pergunta extra aparece.
- A revanche reutiliza configurações e roster num novo matchId.
- Falhas de rede são indicadas sem apagar progresso; a sincronização retoma
  quando a ligação regressa.
- Testes, regras, build, validação dos pacotes, smoke browser e pipeline de Pages
  passam; nenhum segredo, ficheiro de chave ou ambiente local entra no commit.
