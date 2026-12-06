# Quiz Club — Multiplayer 2.0

Quiz de velocidade para grupos de amigos. Escolha um avatar, monte uma partida
com várias rodadas e veja o ranking final. O motor continua a medir a resposta
no dispositivo de cada jogador. Com Firebase Spark configurado, o login Google
e o Cloud Firestore sincronizam partidas entre amigos sem servidor próprio.

## Rodar localmente

    npm ci
    npm run dev

Abra http://localhost:5173. Sem as quatro variáveis Firebase, o app usa dois
pacotes de exemplo e guarda os dados no próprio navegador.

## Verificações

    npm test
    npm run validate:questions -- public/packs/
    npm run build
    npm run smoke:ui

## Firebase Spark

Veja [docs/FIREBASE_SETUP.md](docs/FIREBASE_SETUP.md) para criar uma aplicação
Web, ativar o login Google, publicar as regras do Firestore e configurar o Pages.
O plano é Spark: sem billing, cartão ou teste pago. O catálogo de exemplos é
semeado quando falta, e a Administração importa ficheiros JSON locais validados.
Teste partidas com duas contas Google antes de partilhar o endereço.

## Publicar no GitHub Pages

Veja [docs/GITHUB_PAGES_SETUP.md](docs/GITHUB_PAGES_SETUP.md). O workflow do
GitHub Actions usa apenas as quatro variáveis públicas Firebase, valida os
pacotes, executa os testes e o smoke test, constrói o site e publica `dist/`.
Para GitHub Free, mantenha o repositório público.

## Avatares

Os dez retratos estáticos ficam em public/avatars/. Foram gerados localmente
com os modelos Qwen já instalados no ComfyUI; nenhum peso de modelo é baixado
quando se executa ou publica o jogo. Para regenerar no computador original:

    node scripts/generate-avatars-comfy.mjs

## Regras do jogo

Cada jogador cronometra a resposta no próprio dispositivo, do momento em que a
pergunta fica visível até à seleção. A consolidação é determinística: +1 ponto
para a resposta correta mais rápida por questão; empates exatos em milissegundos
recebem +1 cada. O campo correct do ficheiro de resultado não determina a
pontuação; a correção é recalculada com o snapshot da partida.

Atalhos: 1–4 para alternativas, V/F para verdadeiro/falso e Enter/Espaço para
avançar. A interface respeita redução de movimento e oferece níveis de
qualidade visual.
