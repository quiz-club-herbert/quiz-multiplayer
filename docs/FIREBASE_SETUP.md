# Firebase Spark: configuração sem cobrança

O Quiz Club usa Firebase Authentication para o login Google e Cloud Firestore
para sincronizar partidas. A configuração descrita aqui fica no plano Spark:
sem conta de faturação, cartão, teste pago ou upgrade para Blaze. Se uma tela
pedir para ativar faturação, adicionar pagamento ou iniciar um teste, pare ali;
não é necessário para este projeto.

## 1. Selecionar o projeto e a aplicação Web

1. Abra o [projeto existente no Firebase Console](https://console.firebase.google.com/project/quiz-club-516904/overview):
   `quiz-club-516904` (número `516904`). Não crie um projeto novo para seguir
   este guia.
2. Mantenha o plano **Spark**. Não associe uma conta de faturação nem aceite um
   teste gratuito.
3. Em **Project settings → General → Your apps**, use a aplicação Web já
   registada para o Quiz Club; se ainda não existir, adicione uma (`</>`) e
   copie a configuração do Firebase Web App.

A chave `apiKey` e os outros quatro valores abaixo identificam uma aplicação
Web pública. Eles ficam visíveis no JavaScript enviado ao navegador; não são
tokens de acesso nem segredos de servidor. Não adicione service accounts,
client secrets ou credenciais privadas ao repositório.

## 2. Ativar o login Google

1. Abra **Authentication → Sign-in method** (ou **Providers**) no Firebase
   Console.
2. Ative **Google** e escolha o email de suporte solicitado pelo Firebase.
3. Em **Authentication → Settings → Authorized domains**, confirme que estão
   autorizados `localhost` e o domínio `SEU_USUARIO.github.io` usado pelo Pages.
   O domínio não inclui o caminho `/quiz-multiplayer/`.

O app usa o popup Google do Firebase Authentication. A orientação oficial está
em [Authenticate Using Google with JavaScript](https://firebase.google.com/docs/auth/web/google-signin).

## 3. Criar Firestore e publicar as regras

1. Abra **Firestore Database**. Se a base de dados padrão ainda não existir,
   crie-a em modo de produção; caso já exista, selecione-a. Escolha com cuidado
   a localização durante a criação: ela não pode ser alterada depois.
2. Na aba **Rules**, substitua o conteúdo pelas regras de
   [`firestore.rules`](../firestore.rules) e clique em **Publish**.
3. Mantenha apenas a base de dados padrão. O Spark inclui uma base de dados
   gratuita por projeto.

As regras deixam ler e escrever apenas utilizadores autenticados, validam o
formato dos documentos e limitam o conteúdo textual a menos de 900 KiB em bytes
UTF-8. O driver também aplica esse limite. Exclusões são negadas para o cliente;
cancelar uma partida altera o estado do manifesto em vez de apagar dados.
O limite geral por documento no Firestore é 1 MiB; o limite do app deixa espaço
para os campos de metadados do documento. A regra usa
[`String.toUtf8().size()`](https://firebase.google.com/docs/reference/rules/rules.String)
para contar bytes UTF-8, como o `TextEncoder` do driver.

O banco é partilhado: qualquer pessoa que consiga abrir o site e entrar com uma
conta Google autorizada pelo Firebase pode ler e alterar partidas e pacotes.
As regras não têm uma lista privada dos dez amigos. Partilhe o endereço apenas
com o grupo e não armazene informação pessoal ou privada no jogo.

## 4. Configurar o app local

Copie `.env.example` para `.env` e preencha exatamente estes valores da
configuração da aplicação Web:

```dotenv
VITE_FIREBASE_API_KEY=
VITE_FIREBASE_AUTH_DOMAIN=
VITE_FIREBASE_PROJECT_ID=
VITE_FIREBASE_APP_ID=
```

Reinicie `npm run dev` depois de alterar `.env`. Se os quatro valores estiverem
vazios, o app abre em **Modo demonstração**, usa os pacotes incluídos no projeto
e guarda os dados neste navegador. Uma configuração parcial também fica em modo
de demonstração e mostra uma indicação dos valores que faltam.

## 5. Configurar o GitHub Pages

No repositório público, abra **Settings → Secrets and variables → Actions →
Variables** e crie estas quatro *repository variables*:

- `VITE_FIREBASE_API_KEY`
- `VITE_FIREBASE_AUTH_DOMAIN`
- `VITE_FIREBASE_PROJECT_ID`
- `VITE_FIREBASE_APP_ID`

O workflow de publicação já passa apenas essas variáveis públicas ao build.
Não crie GitHub Secrets para elas e não guarde tokens, client secrets ou chaves
de service account no GitHub. Veja [GITHUB_PAGES_SETUP.md](GITHUB_PAGES_SETUP.md)
para publicar e testar o endereço.

## 6. Testar com o grupo

1. Abra o endereço do Pages e entre com a conta Google que vai criar a partida.
2. Confirme que aparece **Firebase ativo** e que os pacotes de exemplo estão
   listados na Administração.
3. Abra o site em outro navegador ou dispositivo, entre com outra conta Google
   e confirme que a partida aparece e o resultado é sincronizado.
4. Se estiver em modo de demonstração, reveja as quatro variáveis do build e os
   domínios autorizados. Se o Firestore negar acesso, reveja as regras publicadas.

## Limites e custos

O Spark não cobra automaticamente quando uma quota gratuita é ultrapassada: o
produto afetado pode parar de servir pedidos até a quota renovar. O app mostra
uma mensagem de sincronização pausada; não altere o projeto para Blaze para
contornar o limite. As quotas publicadas para o Firestore incluem uma base de
dados gratuita por projeto, 1 GiB de dados armazenados, 50.000 leituras, 20.000
escritas e 20.000 exclusões por dia, além de 10 GiB de transferência de saída
por mês. As quotas diárias renovam-se por volta da meia-noite do Pacífico.
Acompanhe a utilização
na aba **Firestore → Usage** e confirme os limites atuais na documentação de
[quotas do Firestore](https://firebase.google.com/docs/firestore/quotas) e do
[plano Spark](https://firebase.google.com/docs/projects/billing/firebase-pricing-plans).

O número de jogadores, isoladamente, não garante que uma quota nunca será
atingida: a utilização também depende da duração das partidas e de quantas abas
ficam abertas. A tela de resultados consulta automaticamente até ao fim da
`syncWindowMs` (predefinida em 120 segundos; máximo de 10 minutos) e depois para;
o botão **Atualizar** continua disponível para uma consulta manual. O app também
usa um índice pequeno com atualizações em tempo real para encontrar partidas
abertas. Acompanhe **Firestore → Usage**; se uma quota terminar, a sincronização
pausa até renovar, sem cobrança. TTL, backups, PITR e outros recursos pagos não
são usados.

Estimativa conservadora para a tela de resultados, com dez jogadores e todos a
deixarem a página aberta durante a janela padrão: sete consultas periódicas por
página, até dez documentos de resultado por consulta, mais a leitura inicial do
manifesto, snapshot e resultados — cerca de **820 leituras por partida** no
total. Com a janela máxima de dez minutos, esse teto estimado sobe para cerca de
**4.020 leituras por partida**. Isto não inclui leituras das outras telas nem
atualizações manuais; a utilização real costuma ser menor quando as pessoas
saem da tela ou todos concluem cedo.
