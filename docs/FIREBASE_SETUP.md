# Firebase Spark — estado e configuração segura

O projeto é `quiz-club-516904` (número `516904`) e permanece no plano **Spark**. Não associe faturação, cartão, teste pago nem faça upgrade para Blaze.

## Estado atual

- A aplicação Web `Quiz Club Web` está registada no Firebase.
- O Firestore padrão foi criado em `europe-southwest1`; as regras atuais da base continuam a negar acesso.
- O provedor Google não foi ativado.
- A página do GitHub Pages está em modo de demonstração e ainda não recebe configuração Firebase.
- O arquivo `.env` local contém configuração pública do app e é ignorado pelo Git; não o envie.

## Acesso pretendido

O requisito é restringir as partidas a contas criadas pelo administrador. Cada jogador entra com nome e senha, pode alterar a própria senha e o administrador pode redefini-la.

O Firebase Authentication para web oferece login com **email e senha**, não um provedor nativo de nome de usuário. A interface pode aceitar um nome e convertê-lo num identificador interno; os jogadores não terão de usar esse endereço na tela. A alteração da própria senha usa `updatePassword` e pode exigir autenticação recente. A documentação oficial descreve [login por email e senha](https://firebase.google.com/docs/auth/web/password-auth) e [gestão de senhas](https://firebase.google.com/docs/auth/web/manage-users).

Criar contas e redefinir senhas pela administração exige o Firebase Admin SDK num ambiente confiável. Não embuta uma chave de serviço no site nem num repositório público. O [deploy de Cloud Functions exige o plano Blaze](https://firebase.google.com/docs/functions/get-started), por isso esse caminho está excluído. Estamos preparando uma alternativa sem cobrança para operações administrativas; até estar pronta, não ative provedores de login nem publique regras permissivas.

## Não executar ainda

- Não ative o login Google.
- Não publique regras que permitem a qualquer conta autenticada alterar partidas.
- Não adicione variáveis `VITE_FIREBASE_*` em GitHub Actions.
- Não copie chaves de service account, tokens ou segredos para `.env`, código do navegador ou GitHub.

A cópia de [firestore.rules](../firestore.rules) está em modo fechado. O Firestore remoto também permanece fechado, então a sincronização compartilhada ainda não está disponível.

## Configuração pública do app

Depois de concluir o login privado e as regras, o build do Pages poderá receber estas variáveis públicas da aplicação Web Firebase:

```dotenv
VITE_FIREBASE_API_KEY=
VITE_FIREBASE_AUTH_DOMAIN=
VITE_FIREBASE_PROJECT_ID=
VITE_FIREBASE_APP_ID=
```

Esses valores públicos identificam o projeto e não substituem regras de acesso. A configuração `.env` local já está fora do controle de versão. Sem variáveis no build público, o site usa o modo de demonstração e guarda tudo no navegador.

## Custos e limites

Mantenha o Spark. Quando uma cota gratuita termina, a funcionalidade pode parar até a renovação; não use faturação para ultrapassar um limite. A sincronização do app limita a janela de consultas e permite atualização manual. Consulte as [quotas atuais do Firestore](https://firebase.google.com/docs/firestore/quotas) e os [planos de faturação do Firebase](https://firebase.google.com/docs/projects/billing/firebase-pricing-plans).
