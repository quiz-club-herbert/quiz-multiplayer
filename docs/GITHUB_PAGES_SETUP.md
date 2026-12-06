# GitHub Pages — Quiz Club

## Publicação feita

O repositório público é [quiz-club-herbert/quiz-multiplayer](https://github.com/quiz-club-herbert/quiz-multiplayer), o branch padrão é `main` e o GitHub Pages usa a origem **GitHub Actions**. A URL é [https://quiz-club-herbert.github.io/quiz-multiplayer/](https://quiz-club-herbert.github.io/quiz-multiplayer/).

O workflow `.github/workflows/deploy.yml` executa testes, valida os pacotes, constrói o site, faz smoke test em navegador e publica `dist/`. O primeiro deploy terminou com sucesso. Sem variáveis Firebase no repositório, o site abre em modo de demonstração e não partilha partidas.

## Atualizar o site

Faça alterações na pasta do projeto, crie um commit e envie para `main`:

```bash
git add .
git commit -m "descreva a alteração"
git push origin main
```

A publicação começa automaticamente. Acompanhe **Actions → Deploy Quiz Club to GitHub Pages**. O build atual usa Node 24 e Java 21 para o emulador local do Firestore. Os runners padrão de Actions são gratuitos para este repositório público no GitHub Free.

## Firebase ainda não está ligado ao Pages

O site publicado continua em demonstração. Não adicione as variáveis `VITE_FIREBASE_*` até o Worker administrativo estar publicado, os provedores de login estarem definidos e as regras do Firestore estarem aplicadas.

O projeto Firebase `quiz-club-516904` permanece no Spark. Não ative faturação, cartão, trial ou Blaze. Veja [docs/FIREBASE_SETUP.md](FIREBASE_SETUP.md) para configurar Firebase e o Worker sem adicionar credenciais administrativas ao GitHub.

Depois do Worker pronto, defina em **Settings → Secrets and variables → Actions → Variables** os quatro valores Web Firebase, `VITE_QUIZ_ADMIN_EMAIL` e `VITE_FIREBASE_ADMIN_API_URL`. São configurações públicas necessárias ao build do site; a chave privada de service account fica apenas em Cloudflare Worker Secrets.

## Segurança do repositório

A configuração Firebase Web (`VITE_FIREBASE_*`) é entregue ao navegador e deve ser tratada como pública. As regras do Firestore controlam o acesso real. Não envie `.env`, chaves privadas de service account, tokens ou outras credenciais. O `.gitignore` ignora `.env`.

## Limites gratuitos

O Pages e os runners padrão de GitHub Actions são gratuitos para este repositório público. O Firebase continua no Spark; se uma quota encerrar o serviço, espere a renovação em vez de mudar o projeto para Blaze. Consulte as [quotas atuais do Firestore](https://firebase.google.com/docs/firestore/quotas).

Mais informações: [GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/creating-a-github-pages-site) e [runners de Actions para repositórios públicos](https://docs.github.com/en/actions/how-tos/write-workflows/choose-where-workflows-run/choose-the-runner-for-a-job).
