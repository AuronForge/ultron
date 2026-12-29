# Guia de Contribuição — Semantic Commits & SemVer 2.0.0

O repositório **Ultron** segue estritamente **Conventional/Semantic Commits** e **Semantic Versioning 2.0.0 (`MAJOR.MINOR.PATCH`)**.

---

## 1. Fluxo de Branches (Git Flow)

- **`main`**: releases estáveis e tagueadas (`v1.0.0`, `v1.1.0`, `v1.1.1`, ...).
- **`develop`**: branch de integração contínua das evoluções aprovadas.
- **`feat/<nome>`**: novas funcionalidades (nascem da `develop`).
- **`fix/<nome>`**: correções de bugs (nascem da `develop`, ou `hotfix/<nome>` a partir da `main` se crítico).
- **`docs/<nome>`** / **`refactor/<nome>`**: documentação ou refatorações isoladas.

---

## 2. Padrão de Semantic Commits

Formato obrigatório:

```text
<tipo>(<escopo>): <descrição curta no imperativo em minúsculas>

[corpo opcional explicando o porquê da mudança]

[rodapé opcional: BREAKING CHANGE: <descrição>]
```

### Tipos permitidos

| Tipo | Quando usar | Impacto no SemVer |
| :--- | :--- | :---: |
| `feat` | Nova funcionalidade visível ao usuário | **MINOR** (`1.x.0`) |
| `fix` | Correção de bug | **PATCH** (`1.0.x`) |
| `feat!` / `fix!` / `BREAKING CHANGE:` | Mudança incompatível com versões anteriores | **MAJOR** (`2.0.0`) |
| `perf` | Melhoria de performance | **PATCH** (`1.0.x`) |
| `refactor` | Refatoração sem alterar comportamento | — |
| `docs` | Alterações apenas em documentação | — |
| `style` | Ajustes visuais/CSS ou formatação | — |
| `test` | Adição ou ajuste de testes | — |
| `chore` | Build, dependências, release bumps, CI | — |

### Escopos comuns no Ultron
`shared`, `harness`, `cli`, `dashboard`, `bridge`, `memory-rag`, `meta-harness`, `quota-guard`, `sessions`, `release`, `docs`.

### Exemplos
```text
feat(dashboard): add custom command snippets menu
fix(bridge): handle spaces in project root path on Windows
perf(memory-rag): cache TF-IDF index between RAG queries
docs(roadmap): align future milestones to v1.1.0 and v1.2.0
chore(release): bump version to 1.1.0
```

---

## 3. Semantic Versioning (`MAJOR.MINOR.PATCH`)

- **MAJOR (`X.0.0`):** mudanças incompatíveis em CLI, endpoints `/api/*`, schema SQLite ou protocolo MCP.
- **MINOR (`1.Y.0`):** novas funcionalidades retrocompatíveis (ex.: `v1.1.0` — Auto-Planner + Merge Visual, PWA `--daemon`, Macros).
- **PATCH (`1.0.Z`):** correções de bugs e melhorias pontuais retrocompatíveis.

### Checklist de Release
1. Rodar `npm.cmd run build` e todos os testes (`npm.cmd test` + testes Python de `memory-rag` e `evaluator-meta`).
2. Atualizar `CHANGELOG.md` movendo os itens de `[Unreleased]` para a nova versão.
3. Atualizar `version` nos `package.json`, `apps/dashboard/src/server.ts` e `apps/dashboard/public/index.html` com `chore(release): bump version to X.Y.Z`.
4. Mergear `develop` → `main` (`--no-ff`) e criar a tag anotada `git tag -a vX.Y.Z -m "Release vX.Y.Z"`.
