# Quiz Club — Multijogador 2.0

Quiz de velocidade para grupos de amigos. Escolha um avatar, monte partidas em várias rodadas e acompanhe o ranking final. O site público está em [quiz-club-herbert.github.io/quiz-multiplayer](https://quiz-club-herbert.github.io/quiz-multiplayer/).

## Estado da versão online

O [Quiz Club 2.0 está publicado](https://quiz-club-herbert.github.io/quiz-multiplayer/) e ligado ao Firebase. A pipeline passou os testes de unidade e regras, o smoke de jogo completo e o smoke de login Firebase. O login de administrador e o fluxo de contas de jogador foram verificados na versão online. Ainda não há jogadores convidados nem partidas ativas.

Firebase permanece no plano Spark (US$ 0/mês); o Worker está no Cloudflare Workers Free, com logs persistentes desativados. Não foi adicionado cartão, ativada faturação nem iniciado teste pago.

## Login e acesso às partidas

O administrador entra com a conta Google `qquizherbert@gmail.com`. Ele cria cada jogador no painel usando nome e senha inicial; o jogador pode mudar a própria senha, e o administrador pode redefini-la ou revogar o acesso. Não há inscrição pública. As regras do Firestore aceitam somente o administrador verificado e membros ativos.

O Firebase Auth associa cada nome a um endereço interno reservado; o jogador só vê o nome. Gestão de contas passa pelo Worker `workers/firebase-admin-api`, que guarda a chave privada em Cloudflare Worker Secrets. O app usa Firestore para compartilhar partidas e pacotes; Google Drive não é necessário para jogar. Consulte [Firebase Spark e login privado](docs/FIREBASE_SETUP.md) e o [guia de publicação](docs/GITHUB_PAGES_SETUP.md).

## Partidas com amigos

Quem cria a partida abre uma sala de espera para que os jogadores votem na
categoria, conversem e enviem reações. O anfitrião inicia uma contagem comum de
três segundos. Durante o jogo, a resposta e a explicação aparecem logo após a
seleção; o placar ao vivo anima mudanças de posição. Um empate no primeiro lugar
pode seguir para três perguntas de desempate mais rápidas. No final, qualquer
jogador pode abrir uma revanche com a mesma sala e participantes.

O chat aceita até 10 mensagens por pessoa e partida, com no máximo 240
caracteres cada; a sala mostra as 40 mensagens mais recentes. As reações
desaparecem automaticamente após cinco segundos. O indicador de conexão avisa
quando a rede cai e tenta sincronizar de novo quando regressa.

## Rodar localmente

    npm ci
    npm run dev

Sem as quatro variáveis Firebase, o app usa os pacotes de exemplo e guarda os dados localmente, em modo de demonstração.

## Verificações

`npm run test:rules` inicia o emulador local do Firestore com um projeto `demo-`; precisa de Java 21 e não se liga ao Firebase publicado.

    npm test
    npm run test:rules
    npm run validate:questions -- public/packs/
    npm run build
    npm run smoke:ui

O GitHub Actions também executa o smoke do jogo em modo local e, depois,
verifica a tela de login da versão Firebase antes da publicação.

## Avatares e regras do jogo

Os retratos estáticos ficam em `public/avatars/` e foram gerados localmente no ComfyUI com modelos já instalados. Não é preciso baixar pesos para executar ou publicar o jogo.

Cada jogador cronometra a resposta no próprio dispositivo, do momento em que a pergunta fica visível até à seleção. A consolidação é determinística: +1 ponto para a resposta correta mais rápida por questão; empates exatos em milissegundos recebem +1 cada. Atalhos: 1–4 para alternativas, V/F para verdadeiro/falso e Enter/Espaço para avançar. A interface respeita redução de movimento e oferece níveis de qualidade visual.

## Publicar

O repositório público `quiz-club-herbert/quiz-multiplayer` usa GitHub Pages e GitHub Actions. Veja [docs/GITHUB_PAGES_SETUP.md](docs/GITHUB_PAGES_SETUP.md) e [docs/FIREBASE_SETUP.md](docs/FIREBASE_SETUP.md) para manter o serviço. Não publique regras permissivas nem adicione segredos ao repositório.
