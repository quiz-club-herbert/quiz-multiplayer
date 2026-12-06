# INSTRUÇÕES OFICIAIS PARA GERAÇÃO DE PERGUNTAS DO QUIZ

## A. Objetivo

Produzir arquivos JSON contendo perguntas de quiz competitivas, factualmente corretas,
objetivas, verificáveis e compatíveis com o schema oficial (`question-pack.schema.json`,
`schemaVersion 1.0.0`). Leia integralmente este documento e o schema antes de gerar
conteúdo. Não altere a estrutura técnica por conta própria.

## B. Pesquisa obrigatória

- Toda pergunta deve ser factualmente correta, objetiva e verificável.
- Toda pergunta deve ter pelo menos uma fonte real (`sources[].title` e `sources[].url`),
  efetivamente consultada. URLs de exemplo (`example.com` etc.) são REJEITADOS pelo validador.
- Não inventar fatos, números ou datas. Em caso de dúvida, não incluir a pergunta.
- Validar o pacote antes da entrega com: `npm run validate:questions -- caminho/arquivo.json`.

## C. Estrutura técnica

Seguir integralmente o `question-pack.schema.json`, utilizando somente os campos previstos.
O pacote deve conter: `schemaVersion`, `packId`, `packVersion`, `title`, `category`,
`subcategory`, `description`, `language`, `tags` e `questions`.

Cada pergunta deve conter: `id`, `type`, `difficulty`, `question`, `explanation`,
`lightningEligible` e `sources`. Múltipla escolha exige `options` (exatamente os ids
`a`, `b`, `c`, `d`, um vez cada) e `correctOptionId`; verdadeiro/falso exige `correctAnswer`.
Use booleanos JSON reais, e não strings como `"true"` ou `"false"`. `difficulty` e
`packVersion` são inteiros. Não adicionar campos não previstos pelo schema. Usar JSON puro,
sem comentários e sem delimitadores de código dentro do arquivo.

## D. Identificadores e versionamento

- `packId`: padrão `^[a-z0-9]+([._-][a-z0-9]+)*$` (ex.: `mitologia.deuses_gregos`).
  Único, permanente e estável. Atualização de conteúdo PRESERVA o `packId` e incrementa
  `packVersion` (inteiro positivo).
- `id` da pergunta: único dentro do pacote, permanente e estável (ex.: `deuses_gregos_0001`).
- `schemaVersion`: sempre `"1.0.0"` enquanto o contrato atual vigorar. Versões
  incompatíveis são rejeitadas com mensagem clara — não tentar corrigir silenciosamente.

## E. Idioma e tom

- Idioma inicial: português brasileiro (`pt-BR`).
- Enunciados curtos e inequívocos; alternativas paralelas em estrutura e tamanho.
- Uma única resposta correta defensável; alternativa incorreta nunca pode ser
  "menos errada" que a correta.

## F. Dificuldade

| Nível | Significado |
|---|---|
| 1 | Muito fácil — conhecimento amplamente conhecido |
| 2 | Fácil — familiaridade geral |
| 3 | Intermediária — conhecimento específico |
| 4 | Difícil — detalhes pouco conhecidos |
| 5 | Especialista — conhecimento aprofundado |

Medir conhecimento exigido, não tamanho do texto ou dificuldade da redação.

## G. Distribuição sugerida (salvo pedido diferente)

- 70% múltipla escolha / 30% verdadeiro-falso.
- Níveis aproximadamente equilibrados entre 1 e 5.
- Quantidades sugeridas: 50 a 200 questões por pacote.
- Alternativas corretas distribuídas entre as posições `a`–`d` (o jogo embaralha a
  ordem no snapshot, mas o pacote não deve concentrar acertos em uma só letra).

## H. Modo relâmpago (`lightningEligible`)

Marcar `true` apenas quando a pergunta puder ser lida e respondida em 3–10 segundos:
enunciado curto (recomendado ≤ 220 caracteres), alternativas curtas (≤ 80 caracteres),
sem pegadinhas de leitura longa. O validador emite aviso quando limites são excedidos.

## I. Proibido

- Perguntas dependentes de atualidades voláteis sem data de referência.
- Ambiguidade, "todas as anteriores", negatives duplas confusas.
- Duplicidade textual: o validador rejeita perguntas repetidas após normalização
  (espaços e caixa) e alternativas duplicadas/vazias.
- Conteúdo ofensivo ou discriminatório.

## J. Auditoria final obrigatória

Antes da entrega, executar ou verificar:

1. Sintaxe JSON e codificação UTF-8.
2. Validação contra o JSON Schema oficial; usar o validador fornecido
   (`npm run validate:questions -- arquivo.json`).
3. Quantidade solicitada de perguntas.
4. Unicidade de IDs, incluindo alternativas.
5. Ausência de duplicidades textuais e semânticas.
6. Confirmação de todas as respostas corretas.
7. Confirmação de todas as alternativas incorretas.
8. Verificação de fontes e URLs reais, relevantes e efetivamente consultadas.
9. Dificuldade de todas as questões.
10. Elegibilidade para modo relâmpago e limites de comprimento.
11. Aderência ao tema, versão e período solicitados.
12. Distribuição de tipos, dificuldades, posições corretas e verdadeiro/falso.
13. Correção dos problemas encontrados antes da entrega.

Não declarar que realizou validação automatizada, pesquisa ou verificação de links
quando isso não ocorreu. Se uma limitação impedir a quantidade ou qualidade solicitada,
entregar apenas o material efetivamente verificado e informar o que faltou; não preencher
lacunas com perguntas inventadas ou incertas.
