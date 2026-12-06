# Quiz Multiplayer 🎮

Jogo de quiz competitivo para grupos de confiança, 100% cliente (navegador),
com sincronização descentralizada via Google Drive — sem servidor próprio.

**Especificação completa:** `PLANO_TECNICO_QUIZ_MULTIPLAYER.md` (briefing do produto).
**Meta de implementação:** `GOAL.md` · **Docs:** `docs/`

## Rodar localmente (modo simulação, sem Google)

```bash
npm install
npm run dev        # abre em http://localhost:5173 — já com 2 pacotes de exemplo
```

## Testes e qualidade

```bash
npm test           # 32 testes: validação, pontuação, timing, sync, multiplayer
npm run build      # typecheck + bundle estático em dist/
npm run validate:questions -- public/packs/   # valida pacotes JSON
```

## Usar com Google Drive real

Veja `docs/GOOGLE_DRIVE_SETUP.md`. Resumo: crie OAuth Client ID, copie o ID da
pasta raiz do Drive e preencha o `.env` (modelo em `.env.example`).

## Como funciona a competição

Cada jogador cronometra a resposta NO PRÓPRIO DISPOSITIVO (da pergunta visível
até o clique). O Drive apenas troca arquivos (manifesto, snapshot, resultados).
A consolidação roda em qualquer cliente com algoritmo determinístico: +1 ponto
para a resposta correta mais rápida de cada questão; empates exatos em ms recebem
+1 cada; a correção é sempre recalculada pelo snapshot (o campo `correct` do
arquivo é ignorado na pontuação).

## Estrutura

```
src/core/        → motores puros (questão, timer, pontuação, ranking, jogo)
src/services/    → storage (Drive real + simuladores), sync, validação, cache
src/screens/     → telas (home, partidas, jogo, resultados, admin)
public/schemas/  → contratos JSON oficiais (publicar também no Drive)
public/packs/    → pacotes de demonstração
docs/            → INSTRUCOES_IA, ARCHITECTURE, GOOGLE_DRIVE_SETUP, ADMIN_GUIDE
tests/           → validação, pontuação, sincronização, timing, multiplayer
```

## Acessibilidade e desempenho

- Teclado: `1–4` (múltipla escolha), `V`/`F` (verdadeiro/falso), `Enter`/`Espaço` (avançar).
- `prefers-reduced-motion` respeitado + ajuste manual nas configurações.
- Qualidades visuais Ultra / Normal / Desempenho — mesmas regras, tempo e pontuação.
- Funciona em Chrome/Edge sem privilégios administrativos; sem instalação.
