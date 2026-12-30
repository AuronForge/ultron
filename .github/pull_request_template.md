## Resumo das Alterações

- O que foi feito e por quê:

## Tipo de Mudança (SemVer)

- [ ] `fix` — Correção de bug (`PATCH`)
- [ ] `feat` — Nova funcionalidade retrocompatível (`MINOR`)
- [ ] `docs` — Apenas documentação
- [ ] `refactor` / `chore` / `ci` / `test` — Melhoria interna / infraestrutura
- [ ] `BREAKING CHANGE` — Mudança incompatível (`MAJOR`)

## Checklist dos Quality Gates

- [ ] Branch segue o padrão `feature/*`, `fix/*`, `docs/*` ou `release/*`
- [ ] Commits seguem **Semantic Commits** (`CONTRIBUTING.md`)
- [ ] `npm run ci:check` passou localmente (DLP, versões, lint, build, testes TS e E2E)
- [ ] Testes Python (`memory-rag` + `evaluator-meta`) passaram
- [ ] `CHANGELOG.md` atualizado (obrigatório para `release/*` e `main`)
