# Guia de Contribuição — Semantic Commits & SemVer 2.0.0

O repositório **Ultron** segue estritamente **Conventional/Semantic Commits** e **Semantic Versioning 2.0.0 (`MAJOR.MINOR.PATCH`)**.

---

## 1. Fluxo de Branches (Git Flow · 4 Ambientes)

- **`main` (Produção):** releases estáveis e tagueadas (`v1.0.0`, `v1.1.0`, `v1.2.1`, ...). Ao publicar uma tag `v*.*.*`, o workflow `cd-production.yml` valida todos os Quality Gates e cria automaticamente o **GitHub Release** com notas extraídas do `CHANGELOG.md`.
- **`release/<versao>` (Homologação / Staging):** congelamento pré-release; dispara `ci-staging.yml` com validação estrita de SemVer + `CHANGELOG.md`, `npm audit` e empacotamento `npm pack`.
- **`develop` (Quality):** branch de integração contínua; dispara `ci-quality.yml` em matriz `ubuntu-latest` + `windows-latest` incluindo Smoke Test E2E da CLI e MCPs.
- **`feature/<nome>` / `fix/<nome>` / `docs/<nome>` (Desenvolvimento):** nascem da `develop`; disparam `ci-dev.yml` (feedback rápido em `ubuntu-latest`).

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

### Checklist de Release (via `release/X.Y.Z`)
1. Criar a branch `release/X.Y.Z` a partir da `develop`.
2. Atualizar `version` nos 5 `package.json`, `packages/cli/src/tui.ts`, `packages/cli/src/bin.ts` e mover os itens de `[Unreleased]` para `## [X.Y.Z]` no `CHANGELOG.md`.
3. Rodar localmente o gate completo: `npm run ci:check` + testes Python (`memory-rag` e `evaluator-meta`).
4. Abrir PR de `release/X.Y.Z` → `main` (aguardar aprovação do workflow `CI · Staging / Homologação`).
5. Após merge na `main`, criar e subir a tag anotada `git tag -a vX.Y.Z -m "Ultron vX.Y.Z"` — o workflow `CD · Production` cria o GitHub Release automaticamente.
6. Sincronizar `main` de volta na `develop`.

---

## 4. Esteira CI/CD & Quality Gates Locais

Antes de abrir um PR, execute o mesmo conjunto de verificações da esteira localmente no Git Bash:

```bash
npm run ci:check          # DLP secrets + versões + lint JS + build + testes TS + Smoke E2E (CLI + MCPs)
npm run ci:commits        # Valida padrão de branch e Semantic Commits
npm run ci:versions:strict # Valida sincronia dos 5 package.json + presença no CHANGELOG.md
```
