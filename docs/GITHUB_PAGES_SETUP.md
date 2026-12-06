# GitHub Pages — Quiz Club

## Publicação feita

O repositório público é [quiz-club-herbert/quiz-multiplayer](https://github.com/quiz-club-herbert/quiz-multiplayer), o branch padrão é `main` e o GitHub Pages usa a origem **GitHub Actions**. A URL é [https://quiz-club-herbert.github.io/quiz-multiplayer/](https://quiz-club-herbert.github.io/quiz-multiplayer/).

O workflow `.github/workflows/deploy.yml` executa testes, valida os pacotes, constrói o site, faz smoke test em navegador e publica `dist/`. O deploy mais recente terminou com sucesso; a página abre o login Firebase e compartilha partidas via Firestore após autenticação.

## Atualizar o site

Faça alterações na pasta do projeto, crie um commit e envie para `main`:

```bash
git add .
git commit -m "descreva a alteração"
git push origin main
```

A publicação começa automaticamente. Acompanhe **Actions → Deploy Quiz Club to GitHub Pages**. O build atual usa Node 24 e Java 21 para o emulador local do Firestore. Os runners padrão de Actions são gratuitos para este repositório público no GitHub Free.

## Firebase e Worker

O projeto Firebase `quiz-club-516904` permanece no Spark e o Worker está em Cloudflare Workers Free. Não ative faturação, cartão, teste pago ou Blaze. As variáveis necessárias já estão em **Settings → Secrets and variables → Actions → Variables**: as quatro configurações Web Firebase, `VITE_QUIZ_ADMIN_EMAIL` e `VITE_FIREBASE_ADMIN_API_URL`.

O Worker está publicado em `https://quiz-club-auth-admin.qquizherbert.workers.dev`. A chave privada de service account fica apenas em Cloudflare Worker Secrets; nunca a copie para GitHub Actions, para o bundle ou para `.env`. Consulte [Firebase Spark e login privado](FIREBASE_SETUP.md) para gestão de contas e regras.

## Segurança do repositório

A configuração Firebase Web (`VITE_FIREBASE_*`) é entregue ao navegador e deve ser tratada como pública. As regras do Firestore controlam o acesso real. Não envie `.env`, chaves privadas de service account, tokens ou outras credenciais. O `.gitignore` ignora `.env`.

## Limites gratuitos

O Pages e os runners padrão de GitHub Actions são gratuitos para este repositório público. Firebase continua no Spark e o Worker no Free; se uma quota gratuita for atingida, aguarde a renovação em vez de mudar o projeto para Blaze ou Workers Paid. Consulte as [quotas atuais do Firestore](https://firebase.google.com/docs/firestore/quotas) e os [limites do Workers Free](https://developers.cloudflare.com/workers/platform/limits/).

Mais informações: [GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/creating-a-github-pages-site) e [runners de Actions para repositórios públicos](https://docs.github.com/en/actions/how-tos/write-workflows/choose-where-workflows-run/choose-the-runner-for-a-job).
