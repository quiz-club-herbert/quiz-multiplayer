# Configuração do Google Drive

## 1. Criar o projeto no Google Cloud

1. Acesse https://console.cloud.google.com e crie um projeto.
2. Ative a **Google Drive API**.
3. Em *APIs e serviços → Credenciais*, crie um **OAuth Client ID** do tipo
   "Aplicativo da Web" (ou "Android/iOS" conforme o alvo) e autorize a origem do
   site (ex.: `https://SEU_USUARIO.github.io`).

## 2. Criar a pasta do grupo no Drive

1. No Google Drive, crie a pasta `QUIZ` (ou o nome que preferir) com a estrutura
   lógica da seção 3 do plano (o app cria subpastas sob demanda):

```text
QUIZ/
├── INSTRUCOES_IA.md
├── schemas/            (copiar public/schemas/*.json)
├── perguntas/          (pacotes por tema)
├── partidas/           (criadas pelo app)
└── sistema/
```

2. Abra a pasta raiz e copie o **ID** da URL
   (`https://drive.google.com/drive/folders/<AQUI_ESTA_O_ID>`).

## 3. Configurar o app

Crie um arquivo `.env` (NUNCA commitar credenciais reais em repositório público):

```bash
VITE_GOOGLE_CLIENT_ID=xxxxxxxx.apps.googleusercontent.com
VITE_DRIVE_ROOT_FOLDER_ID=1A2B3C4D5E...
```

Com as duas variáveis presentes, o app usa o `GoogleDriveDriver` (login GIS na
primeira tela). Sem elas, roda em modo `local-sim` (simulador em localStorage) —
ideal para desenvolver e demonstrar sem internet.

## 4. Escopos e permissões

- O app pede o escopo `drive.file`: só enxerga arquivos que o próprio app criou/abriu.
- Para o administrador enxergar TODOS os arquivos da pasta (excluir pacotes ruins,
  cancelar partidas), é necessário escopo mais amplo (`drive`) e aprovação do app —
  decisão do modelo de confiança está na seção 14 do plano.
- Credenciais de autenticação NÃO devem ser colocadas em arquivos compartilhados.

## 5. Publicação (GitHub Pages)

```bash
npm run build
# publique a pasta dist/ no GitHub Pages (repositório público para a modalidade gratuita)
```

Jamais publicar no repositório: perguntas privadas, senhas, tokens ou chaves.
O `.env` com client id real deve ficar fora do versionamento (já está no .gitignore).

## 6. Cota e limites

- A Drive API tem cotas diárias por projeto; o app minimiza chamadas usando
  caminhos estáveis, escrita idempotente por revision e listagem enxuta.
- Não prometer capacidade antes de medições reais no seu projeto (seção 23 do plano).
