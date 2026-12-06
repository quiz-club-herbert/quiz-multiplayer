# GOAL — Quiz Multiplayer (implementação completa e autônoma)

**Meta:** implementar o `PLANO_TECNICO_QUIZ_MULTIPLAYER.md` de ponta a ponta, com testes
verdes, build público estático e simulador local do Google Drive para desenvolvimento sem credenciais.

## Checklist (marcar até concluir tudo)

- [x] 1. Estrutura do projeto (Vite + TypeScript) conforme seção 19 do plano
- [x] 2. Schemas JSON (question-pack, player, match, result, snapshot) em `public/schemas/`
- [x] 3. Validador de pacotes (file-validator + Ajv) e CLI `npm run validate:questions`
- [x] 4. question-engine: embarque determinístico, snapshot, instâncias de pergunta
- [x] 5. timer-engine: medição local performance.now(), visibilidade, timeout
- [x] 6. scoring-engine + ranking-engine: regra de velocidade (seção 10), recálculo
      da correção via snapshot, empates, ranking provisório/definitivo
- [x] 7. round-engine + game-engine: máquina de estados das rodadas
- [x] 8. Multiplayer descentralizado: manifesto imutável, resultados cumulativos,
      fila de sincronização, reconexão, consolidação com prazo
- [x] 9. Storage: interface StorageDriver + GoogleDriveDriver (GIS + Drive REST)
      + LocalDriveDriver (simulador de pasta local, p/ testes e modo demo)
- [x] 10. Persistência local (cache-manager com IndexedDB/localStorage/memória)
- [x] 11. UI premium: telas, animações 2D, partículas, prefers-reduced-motion,
      teclado 1–4 / V-F, áudio com mudo
- [x] 12. Testes automatizados (scoring, ranking, timing, validação, sync, multiplayer)
- [x] 13. `npm test` verde e `npm run build` OK
- [x] 14. Docs: INSTRUCOES_IA.md, ARCHITECTURE.md, GOOGLE_DRIVE_SETUP.md, ADMIN_GUIDE.md
- [x] 15. Pacotes de exemplo válidos (pt-BR) para jogo imediato
- [x] 16. Smoke test E2E em Chromium headless (`npm run smoke:ui`): perfil →
      criar partida → entrar → jogar via teclado → resultados, sem erros de console
