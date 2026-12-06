# Configuração do Google Drive

O Quiz Club usa o Google Identity Services para iniciar sessão e o Google Drive
API para guardar partidas e resultados. O app pede apenas o escopo drive.file.
Cada jogador escolhe a pasta partilhada pelo Google Picker, em vez de colar um ID
que não concede acesso por si só.

## 1. Criar uma conta e um projeto Google Cloud

1. Crie ou use uma conta Google.
2. Em [Google Cloud Console](https://console.cloud.google.com/), crie um projeto.
3. Ative **Google Drive API** e **Google Picker API**.
4. Configure a tela de consentimento OAuth para utilizadores externos. Enquanto
   o app estiver em teste, adicione as contas de quem vai testar à lista de
   utilizadores de teste.

## 2. Criar as credenciais web

Crie um **OAuth Client ID** do tipo **Aplicação Web**. Em *Origens JavaScript
autorizadas*, inclua:

- http://localhost:5173 para testar localmente.
- https://SEU_USUARIO.github.io para GitHub Pages.
- A origem do domínio personalizado, se usar um.

Crie também uma **API key**. Restrinja-a a Websites e adicione o domínio do site,
http://localhost:5173/* e https://docs.google.com/*. Nas restrições de API,
permita apenas **Google Picker API** e **Google Drive API**.

Anote o **número do projeto** em Google Cloud Console → IAM e administrador →
Configurações. O número do projeto não é o ID do projeto.

O app no navegador não usa client secret. Não crie nem publique um segredo OAuth
para este fluxo.

## 3. Configurar o projeto

No computador, copie o ficheiro .env.example para .env e preencha:

    VITE_GOOGLE_CLIENT_ID=...
    VITE_GOOGLE_API_KEY=...
    VITE_GOOGLE_PROJECT_NUMBER=...

Para publicar, guarde os mesmos três valores como **Actions variables** no
repositório GitHub: Settings → Secrets and variables → Actions → Variables.
São identificadores e uma chave de navegador, não tokens OAuth. A API key deve
permanecer restrita por domínio e por API.

Sem as três variáveis, o site abre em modo de demonstração local. Esse modo
guarda dados no navegador e não sincroniza jogadores de contas diferentes.

## 4. Ligar a pasta partilhada

1. Crie uma pasta **QUIZ** no Google Drive.
2. Partilhe-a com as contas que vão jogar.
3. Entre no site com a conta Google e selecione essa pasta no Google Picker.
4. Repita a seleção em cada conta de jogador.
5. Teste com duas contas: publique uma partida na primeira e confirme que a
   segunda a encontra, entra, responde e aparece no ranking.

O ID selecionado fica guardado apenas no navegador. Se mudar de conta ou pasta,
use **Mudar pasta Drive** no app.

## 5. Escopo de acesso e limite atual

O escopo drive.file dá acesso restrito a ficheiros criados pelo app ou escolhidos
ou partilhados com ele através do Picker. Não equivale a acesso automático a
todos os ficheiros que alguém colocar manualmente na pasta.

Na Administração, use **Adicionar pacote de perguntas** para escolher um JSON
existente no Drive. O app lê o ficheiro selecionado, valida o schema e copia o
pacote para a pasta partilhada. Antes de convidar o grupo, verifique o teste
entre duas contas acima, incluindo a leitura do catálogo e a abertura da
partida. O escopo amplo drive é restrito e exige análise adicional do Google;
não o ative apenas para contornar um teste que falhou.

Jamais publique tokens, client secrets, perguntas privadas ou o ficheiro .env.
