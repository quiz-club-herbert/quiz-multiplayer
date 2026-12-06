# Guia do Administrador

A tela **Administração** (menu inicial → 🛠️ Administração) oferece:

## Catálogo jogável
Lista dos pacotes válidos detectados automaticamente em `perguntas/`
(descoberta automática — seção 3.1 do plano), com `packId`, versão, categoria e
quantidade de perguntas.

## Diagnóstico de pacotes inválidos
Cada arquivo JSON que falha na validação (schema Ajv 2020-12 + regras semânticas)
aparece aqui com as mensagens de erro indicando arquivo, questão e caminho do campo.
Arquivos inválidos NÃO entram no catálogo jogável. Após corrigir o arquivo no Drive,
a revalidação acontece automaticamente ao recarregar a tela (ou use o CLI local).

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
- Com escopo `drive.file`, o app gerencia apenas o que criou.
- Exclusões de arquivos criados por terceiros dependem do modelo de autenticação e
  das permissões da pasta no Drive (seção 14/23 do plano).

## Validação local antes do upload

```bash
npm run validate:questions -- caminho/do/pacote.json
# ou uma pasta inteira:
npm run validate:questions -- ./meus-pacotes/
```

O CLI aplica as MESMAS regras da aplicação (`src/services/file-validator.ts`).
