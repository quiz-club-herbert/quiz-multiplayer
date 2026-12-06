# Publicar no GitHub Pages

O site é estático. O workflow `.github/workflows/deploy.yml` valida os pacotes,
executa testes e smoke test, constrói `dist/` e publica pelo GitHub Pages.
Para usar GitHub Free sem cobrança, mantenha o repositório público. O Pages
requer repositório público no GitHub Free e os runners padrão de Actions são
gratuitos para repositórios públicos. Veja a documentação oficial de
[GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/creating-a-github-pages-site)
e [Actions em repositórios públicos](https://docs.github.com/en/actions/how-tos/write-workflows/choose-where-workflows-run/choose-the-runner-for-a-job).

## 1. Criar ou preparar o repositório

1. Crie ou use um repositório público chamado `quiz-multiplayer`.
2. No computador do projeto, associe a pasta ao repositório e envie o branch
   `main`:

   ```bash
   git remote add origin https://github.com/SEU_USUARIO/quiz-multiplayer.git
   git branch -M main
   git push -u origin main
   ```

Não envie `.env`, tokens, client secrets, chaves de service account nem pacotes
privados. O `.gitignore` ignora `.env`.

## 2. Ativar a publicação automática

No repositório, abra **Settings → Pages** e escolha **GitHub Actions** como
origem. Cada envio para `main` executa verificações e publica uma versão nova.
Também é possível iniciar o workflow em **Actions → Deploy Quiz Club to GitHub
Pages → Run workflow**.

O endereço será:

```text
https://SEU_USUARIO.github.io/quiz-multiplayer/
```

O Vite usa caminhos relativos, por isso o jogo e as imagens funcionam no
subdiretório do projeto.

## 3. Ligar o Firebase Spark já existente

Use o projeto Firebase **`quiz-club-516904`** (número `516904`) e mantenha-o no
plano **Spark**. Siga [FIREBASE_SETUP.md](FIREBASE_SETUP.md) para ativar Google
Authentication, criar o Firestore padrão e publicar `firestore.rules`. Não ligue
uma conta de faturação, adicione cartão, aceite trial ou mude para Blaze. Se
algum fluxo pedir isso, pare sem continuar.

No Firebase Authentication, autorize o domínio `SEU_USUARIO.github.io`. A origem
não inclui `/quiz-multiplayer/`; para testar localmente, autorize também
`localhost`.

## 4. Configurar as variáveis públicas do build

No repositório, abra **Settings → Secrets and variables → Actions → Variables**
e adicione estas quatro *repository variables* da aplicação Web Firebase:

- `VITE_FIREBASE_API_KEY`
- `VITE_FIREBASE_AUTH_DOMAIN`
- `VITE_FIREBASE_PROJECT_ID`
- `VITE_FIREBASE_APP_ID`

Os valores `VITE_FIREBASE_*` são públicos e ficarão no JavaScript do site. O
workflow usa `vars.*` e não precisa de GitHub Secrets. Não adicione tokens,
client secrets ou credenciais de service account.

Depois de salvar ou alterar as variáveis, execute o workflow novamente para
reconstruir o site. Sem variáveis, o site publica em **Modo demonstração** e
guarda os dados somente no navegador; configuração parcial também permanece
local e mostra uma indicação dos valores que faltam.

## 5. Confirmar a publicação e o multiplayer

- Confirme que o workflow terminou com sucesso e abra a URL do Pages em
  computador e telefone.
- Entre com Google e confirme que aparece **Firebase ativo**.
- Use uma segunda conta Google noutro navegador para confirmar que ela vê a
  partida, consegue entrar e sincroniza o resultado.
- Se o site abrir em modo de demonstração, reveja as quatro variáveis do build.
  Se houver erro de acesso, reveja os domínios autorizados e as regras Firestore.

Qualquer conta Google que consiga autenticar-se no app pode ler e alterar os
dados partilhados. Convide apenas o grupo pretendido e não use o banco para dados
privados.

## 6. Limites do modo gratuito

GitHub Pages e os runners padrão de GitHub Actions são gratuitos para este
repositório público. O Firebase continua no plano Spark: quando uma quota do
Firestore se esgota, a sincronização pode pausar até a quota renovar, sem
cobrança automática. Não habilite faturação para tentar ultrapassar o limite.
Consulte [FIREBASE_SETUP.md](FIREBASE_SETUP.md) para as quotas atuais e os
respectivos links oficiais.
