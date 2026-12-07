# Quiz Club — salas ao vivo com Cloudflare Durable Objects

## Objetivo

Trocar o transporte de chat, votos, reações e presença durante uma partida por WebSockets hospedados no Worker Cloudflare existente, sem habilitar cobrança. Firebase Authentication continua a autenticar o administrador e os membros convidados; Firestore continua a guardar catálogo, manifestos, snapshots e resultados finais.

## Arquitetura aprovada

- O Worker existente mantém o endpoint de administração e acrescenta endpoints para emitir um ticket de uso único e abrir uma sala WebSocket.
- Uma Durable Object com SQLite representa cada partida. Ela transmite estado inicial, presença e mudanças de chat, voto e reação, e guarda apenas um histórico circular limitado de mensagens.
- O Worker valida o token Firebase, confirma membro ativo, vincula o perfil ao UID autenticado e verifica que o jogador faz parte do roster da partida antes de emitir o ticket.
- O cliente envia apenas eventos pequenos. A tela do jogo e o cronômetro local mantêm o comportamento atual; os resultados finais continuam no Firestore.
- A aplicação local conserva o simulador em memória. Em modo Firebase, a atividade usa o canal WebSocket quando a URL do Worker está configurada.

## Protocolo e limites

- Ticket de sala aleatório, de uso único, válido por 30 segundos. Ele não contém a senha nem a chave da service account.
- Eventos aceitos: `chat.send`, `vote.set` e `reaction.send`. O servidor obtém UID, identificador e nome do anexo autenticado do socket; o cliente não escolhe o autor dos eventos.
- Mensagens de chat têm até 240 caracteres e intervalo mínimo de 1,2 segundo por jogador. Remove-se o teto de dez mensagens por partida. O estado retém no máximo 100 mensagens para reconexão, sem limitar a transmissão durante a partida.
- O roster aceita os IDs canônicos `jogador_<Firebase UID>`, para impedir que uma conta reivindique a identidade de outra.
- Desconexão mantém a sala disponível; o cliente tenta reconectar com backoff e recebe novamente o estado atual.
- No Workers Free, a configuração usa somente SQLite Durable Objects e não habilita plano pago, cartão, faturação nem logs persistentes. Se um limite Free for atingido, a operação falha e a interface sinaliza a desconexão.

## Critérios de aceitação

1. Tokens ausentes, expirados, de membros revogados, IDs incompatíveis e jogadores fora do roster não conseguem obter ticket.
2. Tickets só podem ser usados uma vez e dentro do prazo; uma conexão válida recebe estado inicial e eventos novos.
3. Votos e reações substituem o estado anterior do mesmo jogador; chat é validado no servidor, transmitido sem teto de dez e limitado a 100 mensagens guardadas.
4. A reconexão refaz a autenticação e reidrata atividade; simulador local, login, catálogo, manifesto e resultados continuam funcionais.
5. Testes, type-checks, build, validação de perguntas e smoke Playwright passam. O deploy só usa a conta Workers Free; não se altera faturação.
