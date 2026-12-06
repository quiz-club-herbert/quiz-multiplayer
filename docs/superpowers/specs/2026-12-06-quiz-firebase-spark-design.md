# Quiz Club com Firebase Spark

## Objetivo

Manter o Quiz Club 2.0 jogável em multiplayer com um backend compartilhado sem
conta de faturamento, cartão, teste pago ou upgrade. A hospedagem continuará no
GitHub Pages gratuito, em repositório público.

## Decisão

Substituir o armazenamento remoto via Google Drive por Firebase Authentication
com login Google e Cloud Firestore no plano Spark. O usuário aprovou Firebase
Spark como alternativa sem cobrança. O Google Cloud exige uma conta de
faturamento ativa para consumir APIs Cloud, mesmo na faixa gratuita, então o
Drive API não será habilitado nem usado.

O projeto Google Cloud já criado, `quiz-club-516904`, permanece sem conta de
faturamento vinculada. Não serão aceitos trials, termos de cobrança, cartões,
upgrades ou planos Blaze. Se o Console exigir billing para qualquer etapa,
a configuração para e o app continua no modo local.

## Arquitetura

- Preservar `StorageDriver` e `SyncManager` para manter o protocolo de partidas,
  snapshots, participantes, resultados e ranking.
- Implementar `FirebaseStorageDriver`, armazenando cada arquivo lógico numa
  coleção Firestore com caminho, nome, conteúdo, caminho pai, ancestrais e data
  de alteração. A consulta de ancestrais deve devolver arquivos em subpastas,
  necessária para descobrir manifestos dentro de `partidas/<id>/`.
- Usar Firebase Authentication com o provedor Google. O app exige login para
  ler e escrever dados compartilhados.
- Importar pacotes de perguntas a partir de arquivos JSON locais. Validar o
  schema antes de gravá-los em `perguntas/` no Firestore; deixar de usar Picker
  e Google Drive para essa função.
- Manter os pacotes de exemplo incluídos no site e o modo local como fallback
  quando as variáveis Firebase estiverem ausentes.
- Limitar documentos escritos pelo cliente a menos de 900 KB e rejeitar
  conteúdo maior que o limite no app e nas regras do Firestore.
- Publicar regras Firestore que exijam usuário autenticado para leitura e escrita
  e que não permitam exclusão pelo cliente. As partidas e os pacotes são dados
  compartilhados do jogo, não armazenamento privado.
- Manter um índice pequeno de partidas abertas e usar `onSnapshot` nesse índice
  para atualizar a lista em tempo real. O índice contém somente o manifesto e
  o estado aberto/fechado; não consulta snapshots, participantes ou resultados
  em cada atualização. Isso evita leituras repetidas e mantém as consultas
  dentro da cota Spark para o grupo esperado. Erros de quota devem explicar que
  a sincronização está pausada sem cobrança e pode voltar quando a cota renovar.

## Configuração gratuita

No Firebase Console, associar o Firebase ao projeto existente, escolher o
plano Spark, criar o app web, ativar Auth com Google e criar um banco Firestore
na região europeia gratuita mais próxima disponível. Não vincular billing.
Se uma etapa exigir método de pagamento ou upgrade, interromper a configuração.
O Spark não pede método de pagamento; no Firestore, a cota gratuita documentada
é 1 GiB de armazenamento, 50.000 leituras/dia, 20.000 gravações/dia, 20.000
exclusões/dia e 10 GiB/mês de saída. Quando a cota gratuita é ultrapassada, o
serviço pausa até renovar; não migrar para Blaze. Referências: [planos Firebase](https://firebase.google.com/docs/projects/billing/firebase-pricing-plans) e [cotas gratuitas do Firestore](https://firebase.google.com/docs/firestore/pricing).

Guardar no GitHub Actions apenas a configuração web pública do Firebase:

- `VITE_FIREBASE_API_KEY`
- `VITE_FIREBASE_AUTH_DOMAIN`
- `VITE_FIREBASE_PROJECT_ID`
- `VITE_FIREBASE_APP_ID`

Esses valores são incorporados ao JavaScript do navegador; não são tokens nem
segredos. A proteção dos dados depende de Firebase Authentication e das regras
Firestore, nunca de esconder o client config.

## Experiência do usuário

- Tela inicial: login Google para sincronização, com indicação de que a
  integração está configurada para o plano Spark e tem limite de uso gratuito.
- Cabeçalho: indicar “Firebase ativo” no modo online e “Modo demonstração” no
  fallback local.
- Administração: botão para importar JSON local e diagnóstico da validação.
- Falhas de autenticação ou quota: manter o erro visível, preservar os dados
  locais em cache e não tentar habilitar billing automaticamente.

## Segurança e limites

Qualquer conta Google autenticada que acesse o site pode ver partidas e pacotes
compartilhados e participar de partidas abertas. Não guardar informação pessoal
ou privada nas partidas. Uma conta autenticada ainda pode abusar das cotas e
causar pausa temporária do serviço; no Spark isso não gera cobrança automática.
Não habilitar Blaze, faturamento, serviços Cloud pagos, Functions, Hosting ou
qualquer feature que exija conta de billing.

## Escopo excluído

- Habilitar Drive API ou Google Picker API.
- Criar ou vincular conta de faturamento ou método de pagamento.
- Migrar dados existentes do Drive; o projeto ainda não publicou dados.
- Criar funcionalidades de moderação, convites privados ou identidade própria
  fora do login Google.

## Validação

- Testes unitários do driver: caminhos, consultas por ancestral, leitura,
  gravação, sobrescrita, atualização do índice de partidas, listener em tempo
  real, limite de tamanho e erros de quota.
- Testes das regras: leitura/escrita exige autenticação; documento acima do
  limite e exclusão pelo cliente são rejeitados.
- Rodar build, testes, validação dos pacotes e smoke test do workflow.
- Depois de configurar o Firebase Spark, validar duas contas: uma publica uma
  partida; a outra a encontra, entra, responde e aparece no ranking.
- Confirmar no Firebase Console que o projeto continua no Spark e sem billing.
- No GitHub, criar conta pelo fluxo gratuito com Google, usar plano Free,
  publicar o repositório público e não iniciar o teste de plano pago.

## Critérios de conclusão

1. O app tem multiplayer remoto com login Google via Firestore.
2. O fluxo de importar pacote não chama Drive ou Picker.
3. Sem configuração Firebase, o modo local continua funcional.
4. O código e os passos não habilitam faturamento nem planos pagos.
5. Duas contas completam o fluxo multiplayer dentro das cotas Spark.
