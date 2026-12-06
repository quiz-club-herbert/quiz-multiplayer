# Publicar no GitHub Pages

O site é estático. O workflow em .github/workflows/deploy.yml executa testes,
valida os pacotes, roda o smoke test no Chromium, constrói dist/ e publica no
GitHub Pages.

## 1. Criar o repositório

1. Crie uma conta no GitHub e um repositório chamado quiz-multiplayer.
2. Para usar Pages sem custo, deixe o repositório público.
3. No computador do projeto, associe a pasta ao repositório e envie o branch
   main:

       git remote add origin https://github.com/SEU_USUARIO/quiz-multiplayer.git
       git branch -M main
       git push -u origin main

Não envie o .env, tokens, client secrets nem pacotes privados. O .gitignore
já ignora o .env.

## 2. Ativar a publicação automática

No repositório, abra **Settings → Pages** e escolha **GitHub Actions** como
origem. Cada envio para main executa as verificações e publica uma versão nova.
Também é possível iniciar o workflow em **Actions → Deploy Quiz Club to GitHub
Pages → Run workflow**.

Com o repositório acima, o endereço será:

    https://SEU_USUARIO.github.io/quiz-multiplayer/

O Vite já usa caminhos relativos, por isso o jogo e as imagens funcionam no
subdiretório do projeto.

## 3. Ligar a configuração Google

Para publicar primeiro em modo de demonstração, não precisa de configuração
Google. Para usar o Drive, adicione em **Settings → Secrets and variables →
Actions → Variables**:

- VITE_GOOGLE_CLIENT_ID
- VITE_GOOGLE_API_KEY
- VITE_GOOGLE_PROJECT_NUMBER

São valores públicos que o browser precisa. Não adicione access tokens ou
client secrets. Restrinja a API key a https://SEU_USUARIO.github.io/*,
https://docs.google.com/* e às APIs Google Picker e Google Drive.

No OAuth Client ID, adicione a origem https://SEU_USUARIO.github.io. A origem
não inclui /quiz-multiplayer/. Para testar localmente, adicione também
http://localhost:5173.

Depois de salvar as variáveis, execute o workflow novamente. No primeiro acesso,
entre com Google e escolha a pasta partilhada no Picker. O guia Google Drive
explica a configuração e o teste necessário com duas contas.

## 4. Antes de partilhar o endereço

- Confirme que o workflow terminou com sucesso.
- Abra a URL de Pages em computador e telefone.
- Teste o modo de demonstração sem configuração Google.
- Se ativar o Drive, valide o fluxo entre duas contas antes de convidar o grupo.
- Reveja a visibilidade dos pacotes de perguntas incluídos no repositório.

O teste real do OAuth e da sincronização no Drive depende de criar o projeto
Google e as credenciais. A publicação do site não demonstra por si só que o
acesso Drive entre diferentes contas está autorizado.
