# Guia do Administrador

A tela **Administração** (menu inicial → 🛠️ Administração) oferece:

## Catálogo jogável
Lista dos pacotes válidos detectados automaticamente em `perguntas/`
(descoberta automática — seção 3.1 do plano), com `packId`, versão, categoria e
quantidade de perguntas.

## Diagnóstico de pacotes inválidos
Cada arquivo JSON que falha na validação (schema Ajv 2020-12 + regras semânticas)
aparece aqui com as mensagens de erro indicando arquivo, questão e caminho do campo.
Arquivos inválidos NÃO entram no catálogo jogável. Corrija o JSON no seu computador
e importe-o novamente pela seleção de ficheiro local (ou use o CLI local).

## Conflitos de packId
Dois arquivos diferentes declarando o mesmo `packId` ⇒ conflito sinalizado e NENHUM
dos lados entra no catálogo (regra da seção 4: não escolher silenciosamente).
Para resolver: renomear/remover um dos arquivos ou consolidar com `packVersion` maior.

## Partidas
Lista das partidas abertas/em andamento com botão **Cancelar** (escreve
`status: "cancelled"` no manifesto — clientes que ainda forem entrar são bloqueados).

## Métricas
Resumo de pacotes válidos, total de perguntas, modo de operação e driver de storage.

## Permissões reais
- No modo Firebase, qualquer utilizador autenticado pode ler e alterar o catálogo,
  as partidas e os resultados partilhados. Não há lista de acesso privada por grupo;
  partilhe o endereço apenas com os amigos e não guarde informação privada no app.
- As regras Firestore exigem autenticação e negam exclusões pelo cliente. Cancelar
  uma partida atualiza o manifesto para `status: "cancelled"`.
- No modo de demonstração, os dados ficam neste navegador e não são sincronizados
  com outras contas.

## Importar um pacote
Em **Adicionar pacote de perguntas**, selecione um `.json` do computador. O app
valida o schema e as regras semânticas, recusa `packId` ou nome já existentes e
guarda o pacote no Firestore (Firebase) ou neste navegador (demonstração).

## Validação local antes do upload

```bash
npm run validate:questions -- caminho/do/pacote.json
# ou uma pasta inteira:
npm run validate:questions -- ./meus-pacotes/
```

O CLI aplica as MESMAS regras da aplicação (`src/services/file-validator.ts`).
