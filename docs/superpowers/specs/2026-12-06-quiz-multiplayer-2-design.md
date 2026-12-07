# Quiz Multiplayer 2.0 — Direção de design

## Briefing aplicado

O pedido atual é refazer a interface, melhorar os avatares com arte criada no ComfyUI local, intensificar animações e feedback de acerto/erro, verificar o produto e deixá-lo preparado para publicação. O arquivo `PLANO_TECNICO_QUIZ_MULTIPLAYER.md` é uma proposta técnica de referência; não equivale a uma aprovação automática das decisões pendentes nele.

## Direção visual

Usar uma linguagem de **arcade editorial**: superfícies claras, texto escuro e de alto contraste, formas simples, e uma paleta curta de lima, coral e violeta. As telas de configuração e lobby ficam limpas e compactas. A pergunta recebe uma área de jogo mais expressiva, com movimento concentrado em mudanças de estado para que o foco e o cronômetro continuem claros.

Os avatares formam um elenco coeso de mascotes em retratos quadrados gerados localmente pelo ComfyUI. Cada imagem é um asset estático no site; os jogadores não precisam instalar ou executar ComfyUI. Os IDs dos avatares permanecem no perfil e no elenco congelado da partida.

## Interação e movimento

Acertos destacam a alternativa correta, fazem o painel ganhar cor e soltam partículas verdes/lima. Erros destacam a escolha incorreta, mostram a correta, aplicam uma vibração curta e soltam partículas coral. O timeout tem estado visual próprio. Áudio, teclado, toque, movimento reduzido e níveis de qualidade continuam disponíveis. Nenhum efeito muda a duração da tentativa ou a regra de pontuação.

## Publicação e integração

Manter o build estático do Vite compatível com GitHub Pages em subcaminho. O GitHub Actions fará testes, validação dos pacotes e build, então publicará `dist/`. Client ID, API key de navegador e número do projeto serão variáveis de configuração do build, nunca tokens OAuth nem client secrets. A pasta de grupo é escolhida por cada utilizador no Google Picker e fica guardada no navegador. A documentação separa a publicação do código da configuração Google e do teste de autorização Drive.

O modo de simulação continua disponível sem credenciais. A integração Drive real não será declarada validada sem credenciais e teste entre contas. O escopo `drive.file` não dá descoberta irrestrita de ficheiros externos apenas por informar o ID de uma pasta; o guia deve explicar esse limite, a seleção da pasta pelo Picker e o teste de acesso antes de convidar outros jogadores.

## Limites e critérios

- Preservar motor, cronômetro local, snapshots, sincronização e pontuação existentes.
- Não acrescentar biblioteca de animação ou dependência de runtime para desenhar avatares.
- Usar somente modelos e recursos que já estão em `C:\Herbert\Comfyui`; não baixar modelos.
- Validar testes, build, pacotes de exemplo e fluxo visual em Chromium/Edge disponível localmente.
- Garantir leitura em celular e desktop, foco visível e respeito a `prefers-reduced-motion`.
