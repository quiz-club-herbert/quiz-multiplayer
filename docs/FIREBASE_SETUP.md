# Firebase Spark e login privado

Projeto: `quiz-club-516904` (número `516904`). Mantenha-o no plano **Spark**. Não associe faturação, cartão, teste pago nem faça upgrade para Blaze.

## Estado atual

- A aplicação Web `Quiz Club Web` e o Firestore em `europe-southwest1` existem.
- Google e E-mail/senha estão ativos, e `quiz-club-herbert.github.io` está autorizado para autenticação.
- A conta admin `qquizherbert@gmail.com` já entrou pelo Google. Em **Authentication → Settings → Ações do usuário**, criação e exclusão por usuários finais estão desativadas; proteção contra enumeração de emails continua ativada.
- O banco Firestore padrão em `europe-southwest1` está ativo e as regras privadas foram publicadas: só o administrador verificado e membros ativos podem jogar.
- As regras privadas atualizadas, incluindo validação do manifesto canônico e proteção contra edição de arquivos de controle por jogadores, foram publicadas no Firestore.
- O [GitHub Pages](https://quiz-club-herbert.github.io/quiz-multiplayer/) está em modo Firebase. As variáveis públicas Firebase, o email admin e `VITE_FIREBASE_ADMIN_API_URL` estão nas GitHub Actions Variables.
- O Worker `quiz-club-auth-admin` está publicado em `https://quiz-club-auth-admin.qquizherbert.workers.dev` com o Durable Object SQLite `QuizRoom` e as rotas ao vivo. Os segredos `GOOGLE_SERVICE_ACCOUNT_JSON` e `FIREBASE_API_KEY` permanecem nos Worker Secrets. A persistência de logs está desligada.
- O teste de produção criou uma conta temporária, verificou login por nome/senha, alteração de senha, reset e revogação pelo admin; a conta de teste foi removida. Ainda não há jogadores convidados nem partidas ativas.
- O projeto continua em Spark e Workers Free. Não associe faturação nem faça upgrade para plano pago.

## Contas de jogadores

O administrador cria cada conta pelo painel. A tela do jogo pede nome e senha; internamente, o nome é associado a um alias reservado, porque o Firebase Auth oferece autenticação por email/senha. O jogador pode mudar a própria senha. O administrador pode redefini-la ou revogar a conta. Não há cadastro público no jogo.

O primeiro login Google do administrador já criou o registo dele no Firebase Auth. A inscrição e exclusão por usuários finais estão desativadas. A interface do jogo não oferece cadastro público; o Worker usa a API administrativa autenticada com service account para criar e administrar contas.

O endereço de administração é `qquizherbert@gmail.com`. Ele é o único administrador autorizado pelas regras e pelo Worker. Não use a senha do Google no site; o botão de administração abre o fluxo Google normal.

## Gestão segura de contas

O site público não pode criar utilizadores nem guardar credenciais administrativas. O Worker `workers/firebase-admin-api` faz essas operações com uma chave de service account guardada como **Cloudflare Worker Secret**. A extensão de salas ao vivo usa Durable Objects com SQLite, disponível no Workers Free; não requer domínio personalizado nem produto pago.

Configuração publicada do Worker:

1. A conta está no plano gratuito **Cloudflare Workers Free**. O token temporário de deploy foi revogado depois da publicação. O token tinha validade de sete dias, mas o Worker não depende dele e continua funcionando; futuras publicações podem usar `wrangler login` ou uma credencial nova, sem renovação automática semanal.
2. A service account específica `quiz-club-worker@quiz-club-516904.iam.gserviceaccount.com` tem apenas `Firebase Authentication Admin` (`roles/firebaseauth.admin`) e `Cloud Datastore User` (`roles/datastore.user`). Não lhe conceda Owner ou Editor.
3. O JSON da chave e a API key do Firebase ficam nos Worker Secrets `GOOGLE_SERVICE_ACCOUNT_JSON` e `FIREBASE_API_KEY`; nunca os coloque em `.env`, GitHub, código ou chat.
4. O Worker publicado está em `https://quiz-club-auth-admin.qquizherbert.workers.dev`. As rotas `/rooms/:matchId/ticket`, `/rooms/:matchId/connect` e a classe SQLite `QuizRoom` estão ativas. A persistência de logs continua desligada em `wrangler.toml`.
5. `VITE_FIREBASE_ADMIN_API_URL` e as quatro variáveis públicas Firebase já estão configuradas nas GitHub Actions Variables. O workflow `Deploy Quiz Club to GitHub Pages` publica automaticamente cada alteração em `main`.
6. A conta admin Google está registrada no Firebase Authentication. Inscrição e exclusão por usuários finais estão desativadas; o Worker administrativo continua sendo a única via do app para criar, redefinir ou revogar contas.
7. As regras privadas e os pacotes iniciais já foram publicados. Quando estiver pronto, entre como admin e crie as contas dos amigos pelo painel.

As otimizações observam apenas o arquivo canônico do manifesto na sala e no
placar. O estado transitório (chat, votos, reações, presença e última resposta
para o placar ao vivo) fica no Durable Object; resultados completos são
persistidos no Firestore ao fim de cada rodada e da partida. O frontend 2.0 foi
publicado no Pages pelo workflow do GitHub após passar testes, regras e smokes.

O segredo de service account permite gerir contas e membership do jogo. Ele não é incluído no bundle público nem no repositório. Para rotacioná-lo, crie uma nova chave, atualize o Worker Secret e depois revogue as chaves antigas que não estiverem em uso.

## Acesso ao Firestore

As regras em [firestore.rules](../firestore.rules) permitem leitura do jogo apenas ao admin e a contas com documento `members/{uid}` ativo. Só o Worker cria, atualiza ou remove documentos de membership. Jogadores ativos podem atualizar arquivos de partidas; a edição de pacotes fica restrita ao admin. Uma redefinição atualiza a hora mínima de autenticação, bloqueando imediatamente sessões antigas. O acesso do jogador só volta depois de entrar com a senha nova.

As regras remotas publicadas restringem o acesso ao admin verificado e aos membros ativos. Não use regras com acesso a qualquer conta Google. Desative a criação e exclusão de contas pelos utilizadores após o primeiro login do admin; não faça isso antes, para não impedir o bootstrap inicial.

## Custos e limites

Use apenas Firebase Spark e Workers Free. Durable Objects SQLite estão disponíveis no plano Free com cotas próprias; se qualquer cota for excedida, novas operações desse tipo falham até a renovação, sem converter a conta em paga. As salas guardam no máximo 100 mensagens para reconexão e limpam o histórico após 24 horas sem jogadores conectados. As cotas Firebase também param ou limitam a funcionalidade ao atingir o limite. Não configure cobrança para continuar. Consulte os [limites do Workers Free](https://developers.cloudflare.com/workers/platform/limits/), a [precificação e cotas de Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/), o [comportamento dos planos Firebase](https://firebase.google.com/docs/projects/billing/firebase-pricing-plans) e as [quotas do Firestore](https://firebase.google.com/docs/firestore/quotas).
