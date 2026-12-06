# Quiz Club — Multijogador 2.0

Quiz de velocidade para grupos de amigos. Escolha um avatar, monte partidas em várias rodadas e acompanhe o ranking final. O site público está em [quiz-club-herbert.github.io/quiz-multiplayer](https://quiz-club-herbert.github.io/quiz-multiplayer/).

## Estado da versão online

O GitHub Pages está publicado e o workflow passou por testes, validação dos pacotes, build e smoke test. A publicação atual abre em modo de demonstração enquanto o Worker de administração e a configuração final do Firebase não forem publicados. Ainda não há partidas partilhadas.

## Login e acesso às partidas

O requisito é ter contas criadas pelo administrador, login por nome e senha, mudança de senha pelo próprio jogador e redefinição pelo administrador. O Firebase continua no plano Spark, sem faturação, cartão ou teste pago. O login Google não foi ativado e as regras do Firestore permanecem fechadas até o fluxo privado estar pronto.

O Firebase Auth associa senha a um email interno; o jogador vê apenas o nome. As contas são criadas pelo administrador, podem mudar a própria senha, e o admin pode redefinir ou revogar acesso. Operações administrativas passam pelo Worker em `workers/firebase-admin-api`, sem credenciais no JavaScript público. Cloud Functions foram excluídas porque o deploy exige Blaze. Consulte [Firebase Spark e login privado](docs/FIREBASE_SETUP.md) antes de ativar o serviço.

## Rodar localmente

    npm ci
    npm run dev

Sem as quatro variáveis Firebase, o app usa os pacotes de exemplo e guarda os dados localmente.

## Verificações

`npm run test:rules` inicia o emulador local do Firestore com um projeto `demo-`; precisa de Java 21 e não se liga ao Firebase publicado.

    npm test
    npm run test:rules
    npm run validate:questions -- public/packs/
    npm run build
    npm run smoke:ui

## Avatares e regras do jogo

Os retratos estáticos ficam em `public/avatars/` e foram gerados localmente no ComfyUI com modelos já instalados. Não é preciso baixar pesos para executar ou publicar o jogo.

Cada jogador cronometra a resposta no próprio dispositivo, do momento em que a pergunta fica visível até à seleção. A consolidação é determinística: +1 ponto para a resposta correta mais rápida por questão; empates exatos em milissegundos recebem +1 cada. Atalhos: 1–4 para alternativas, V/F para verdadeiro/falso e Enter/Espaço para avançar. A interface respeita redução de movimento e oferece níveis de qualidade visual.

## Publicar

O repositório público `quiz-club-herbert/quiz-multiplayer` usa GitHub Pages e GitHub Actions. Veja [docs/GITHUB_PAGES_SETUP.md](docs/GITHUB_PAGES_SETUP.md) e [docs/FIREBASE_SETUP.md](docs/FIREBASE_SETUP.md) antes de configurar o Firebase. Não publique regras permissivas nem adicione segredos ao repositório.
