# Quiz Multiplayer 2.0 — Plano e estado

## Objetivo

Refazer a interface de forma minimalista e divertida, criar avatares locais,
adicionar feedback visual de jogo, preparar o Google Drive com acesso limitado e
deixar o GitHub Pages pronto para publicação.

## Decisões de implementação

- Preservar o motor de perguntas, cronómetro por dispositivo, sincronização e pontuação.
- Criar uma direção arcade editorial: fundos claros, texto escuro e acentos lima, coral e violeta.
- Gerar retratos estáticos no ComfyUI instalado, sem baixar modelos ou pesos.
- Usar o Google Picker com drive.file para cada jogador escolher a pasta partilhada.
- Publicar apenas a pasta dist pelo GitHub Actions.
- Não declarar Drive real funcional antes do teste com duas contas Google.

## Trabalho realizado

### Identidade e avatares

- [x] Adicionar IDs estáveis e helper de imagem acessível para dez avatares.
- [x] Manter avatares antigos com retratos correspondentes.
- [x] Guardar o avatar escolhido no roster congelado da partida e no schema.
- [x] Gerar e validar retratos WebP usando os modelos locais Qwen Image 2.1 base,
  Qwen3VL 8B encoder e VAE já presentes no ComfyUI.
- [x] Criar o script sem dependências npm para repetir a geração no computador
  original.

### Interface e feedback

- [x] Refazer onboarding, perfil, dashboard, partidas, administração e resultados.
- [x] Adicionar layouts responsivos, foco visível e opção de movimento reduzido.
- [x] Adicionar animações de acerto, erro, timeout, contagem regressiva e pódio.
- [x] Diferenciar partículas de acerto, erro, timeout e vitória.
- [x] Evitar duplicação de partículas ambientais durante o arranque.
- [x] Manter atalhos por teclado e resposta por toque.

### Preparação para publicar e ligar o Drive

- [x] Atualizar nome, versão, metadados e favicon para Quiz Club 2.0.
- [x] Adicionar o workflow de GitHub Pages com testes, validação, build, smoke
  test e publicação da pasta dist.
- [x] Adicionar o Google Picker para selecionar e guardar localmente a pasta
  partilhada.
- [x] Adicionar a importação individual de pacotes JSON do Drive com validação
  antes da cópia para o catálogo partilhado.
- [x] Documentar a criação da app OAuth web, API key restrita, número do projeto,
  origem do Pages e teste entre duas contas.
- [x] Explicar que drive.file não dá acesso automático a ficheiros adicionados
  manualmente à pasta e exigir um teste real entre duas contas Google.

## Verificação concluída

- [x] 41 testes passaram em 9 ficheiros.
- [x] Os dois pacotes de exemplo passaram na validação.
- [x] O build de produção passou sem avisos.
- [x] O smoke test com Edge cobriu perfil, dez imagens, criação de partida,
  resposta por teclado, feedback, ranking, movimento reduzido e overflow móvel.
- [x] Capturas desktop e mobile foram revistas; os ficheiros temporários foram
  removidos.
- [x] Diff conferido sem erros de whitespace; nenhum ambiente local foi incluído.
- [x] Não publicar nesta sessão: ainda não há remoto GitHub nem credenciais para
  validar OAuth e sincronização Drive entre contas. O workflow e os guias estão
  preparados para essa etapa.
