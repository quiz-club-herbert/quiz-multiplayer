# Firebase Spark e login privado

Projeto: `quiz-club-516904` (número `516904`). Mantenha-o no plano **Spark**. Não associe faturação, cartão, teste pago nem faça upgrade para Blaze.

## Estado atual

- A aplicação Web `Quiz Club Web` e o Firestore em `europe-southwest1` existem.
- As regras remotas do Firestore continuam a negar tudo; os provedores de login ainda não foram ativados.
- O site publicado em [GitHub Pages](https://quiz-club-herbert.github.io/quiz-multiplayer/) está em modo de demonstração e não partilha partidas.
- O fluxo de contas e as regras estão preparados neste repositório, mas dependem de configurar e publicar o Worker gratuito e os provedores no Console.

## Contas de jogadores

O administrador cria cada conta pelo painel. A tela do jogo pede nome e senha; internamente, o nome é associado a um alias reservado, porque o Firebase Auth oferece autenticação por email/senha. O jogador pode mudar a própria senha. O administrador pode redefini-la ou revogar a conta. Não há cadastro público no jogo.

Para impedir criação de contas fora do painel, ative os provedores **Google** e **Email/Senha** em Firebase Authentication e, em Authentication → Settings → User actions, desative a criação e a exclusão de contas pelos utilizadores. A API administrativa continua a criar e administrar contas com credencial de servidor.

O endereço de administração é `qquizherbert@gmail.com`. Ele é o único administrador autorizado pelas regras e pelo Worker. Não use a senha do Google no site; o botão de administração abre o fluxo Google normal.

## Gestão segura de contas

O site público não pode criar utilizadores nem guardar credenciais administrativas. O Worker `workers/firebase-admin-api` faz essas operações com uma chave de service account guardada como **Cloudflare Worker Secret**. O Worker não usa banco de dados Cloudflare, domínio personalizado, Durable Objects ou outros produtos pagos.

Configuração necessária para publicar o Worker:

1. Usar apenas o plano gratuito **Cloudflare Workers Free** e autenticar o Wrangler em Cloudflare.
2. No projeto Google Cloud `quiz-club-516904`, criar uma service account específica do Quiz Club e conceder somente `Firebase Authentication Admin` (`roles/firebaseauth.admin`) e `Cloud Datastore User` (`roles/datastore.user`). Não use Owner ou Editor.
3. Guardar o JSON da chave e a API key do Firebase nos Worker Secrets `GOOGLE_SERVICE_ACCOUNT_JSON` e `FIREBASE_API_KEY`; nunca num `.env`, GitHub, código ou chat.
4. Publicar com `npm ci --prefix workers/firebase-admin-api` e `npm --prefix workers/firebase-admin-api run deploy`. O comando retorna o endereço `workers.dev` do serviço.
5. Configurar esse endereço como `VITE_FIREBASE_ADMIN_API_URL` nas GitHub Actions Variables e os quatro valores Web `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID` e `VITE_FIREBASE_APP_ID`. Definir também `VITE_QUIZ_ADMIN_EMAIL=qquizherbert@gmail.com`.
6. Publicar `firestore.rules` e permitir os domínios GitHub Pages e Firebase Auth autorizados. Fazer primeiro login Google com o admin para inicializar os pacotes; depois criar as contas dos amigos pelo painel.

O segredo de service account permite gerir contas e membership do jogo. A confirmação de segurança para criar e enviar esse segredo ao Cloudflare deve ocorrer no momento da configuração; a chave ficará guardada no serviço e nunca será mostrada outra vez.

## Acesso ao Firestore

As regras em [firestore.rules](../firestore.rules) permitem leitura do jogo apenas ao admin e a contas com documento `members/{uid}` ativo. Só o Worker cria, atualiza ou remove documentos de membership. Jogadores ativos podem atualizar arquivos de partidas; a edição de pacotes fica restrita ao admin. Uma redefinição atualiza a hora mínima de autenticação, bloqueando imediatamente sessões antigas. O acesso do jogador só volta depois de entrar com a senha nova.

As regras locais estão prontas, mas as regras remotas continuam fechadas até o Worker e o Firebase Auth estarem configurados. Não publique regras com acesso a qualquer conta Google.

## Custos e limites

Use apenas Firebase Spark e Workers Free. A cota diária publicada para Workers Free é limitada; ao atingir o limite gratuito, novas solicitações do Worker param até a renovação, sem transformar o projeto em pago. As cotas Firebase também param ou limitam a funcionalidade ao atingir o limite. Não configure cobrança para continuar. Consulte os [limites do Workers Free](https://developers.cloudflare.com/workers/platform/limits/), o [comportamento dos planos Firebase](https://firebase.google.com/docs/projects/billing/firebase-pricing-plans) e as [quotas do Firestore](https://firebase.google.com/docs/firestore/quotas).
