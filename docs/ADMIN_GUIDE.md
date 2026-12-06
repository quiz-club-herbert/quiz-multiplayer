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
- No modo Firebase, só o administrador verificado e membros ativos convidados podem
  ler o jogo. O Worker administra a lista de membros; jogadores não podem convidar
  outros nem modificar o próprio estado de acesso.
- Membros ativos podem gravar arquivos em `partidas/`. Pacotes em `perguntas/` e a
  lista de membros ficam sob controle do administrador. Exclusões pelo cliente são
  negadas; cancelar uma partida atualiza o manifesto para `status: "cancelled"`.
- No modo de demonstração, os dados ficam neste navegador e não são sincronizados
  com outras contas.

## Login e convites

O administrador entra com a conta Google definida no projeto. Pelo painel, cria uma
conta por jogador e entrega nome e senha inicial em privado. O jogador entra pelo
formulário de nome/senha e pode alterar a própria senha em **Ajustes rápidos**. O
administrador pode redefinir a senha ou revogar a conta. Não há cadastro público.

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
