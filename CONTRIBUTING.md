# 🤝 Guia de Contribuição — Ultron

Obrigado pelo interesse em contribuir com o **Ultron** (*by AuronForge*)!  
Este repositório segue estritamente **Conventional / Semantic Commits**, **Semantic Versioning 2.0.0 (`MAJOR.MINOR.PATCH`)** e **Git Flow em 4 ambientes**.

---

## 🚀 1. Configuração do Ambiente

### Pré-requisitos
- **Node.js 22+** e **npm 10+**
- **Python 3.10+** (stdlib, sem dependências externas)
- **Git 2.30+** (no Windows, utilize o **Git Bash**)

### Setup local
```bash
git clone https://github.com/AuronForge/ultron.git
cd ultron
git checkout develop
NODE_OPTIONS=--use-system-ca npm install
npm run build
npm test
```

---

## 🔄 2. Fluxo de Branches (Git Flow · 4 Ambientes)

- **`main` (Produção):** releases estáveis e tagueadas (`v1.0.0`, `v1.1.0`, `v1.2.1`, ...). Branch protegida com Quality Gates obrigatórios. Ao publicar uma tag `v*.*.*`, o workflow `cd-production.yml` valida todos os Quality Gates e cria automaticamente o **GitHub Release** com notas extraídas do `CHANGELOG.md`.
- **`release/<versao>` (Homologação / Staging):** congelamento pré-release; dispara `ci-staging.yml` com validação estrita de SemVer, proteção anti-sobreposição de tags, `CHANGELOG.md`, `npm audit`, `npm pack` e **Auto-PR → `main`**.
- **`develop` (Quality):** branch de integração contínua (protegida); dispara `ci-quality.yml` em matriz `ubuntu-latest` + `windows-latest` incluindo **Smoke Test E2E** da CLI e dos 2 servidores MCP via JSON-RPC 2.0.
- **`feature/<nome>` / `fix/<nome>` / `docs/<nome>` (Desenvolvimento):** nascem sempre da `develop`; disparam `ci-dev.yml` (feedback rápido em `ubuntu-latest`) e abrem **Auto-PR → `develop`** automaticamente.

---

## 📄 3. Padrão de Semantic Commits

Formato obrigatório (validado automaticamente pelo CI via `npm run ci:commits`):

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
| `chore` / `ci` | Build, dependências, release bumps, workflows CI/CD | — |

### Escopos comuns no Ultron
`shared`, `harness`, `cli`, `dashboard`, `bridge`, `memory-rag`, `meta-harness`, `quota-guard`, `sessions`, `ci`, `release`, `docs`.

### Exemplos
```text
feat(cli): adicionar medidor de janela de contexto e /budget por provedor
fix(harness): tratar ENAMETOOLONG em prompts longos no Windows
perf(memory-rag): cachear indice TF-IDF entre consultas RAG
docs(readme): padronizar estrutura e adicionar secao de equipe
chore(release): bump version to 1.3.0
```

---

## 📝 4. Padrões de Código & Segurança

- **TypeScript estrito (`strict: true`):** sem `any` desnecessário, tipos compartilhados centralizados em `packages/shared`.
- **Python zero-dependency:** os servidores MCP em `services/memory-rag` e `services/evaluator-meta` devem usar **exclusivamente a biblioteca padrão do Python 3.10+**.
- **DLP & Zero Segredos:** nunca commite chaves de API, tokens, arquivos `.env` ou caminhos locais pessoais. O `check-secrets.mjs` bloqueia o pipeline caso qualquer segredo seja detectado.
- **Testes obrigatórios:** toda nova funcionalidade ou correção em `packages/*` ou `services/*` deve incluir testes unitários cobrindo o comportamento esperado.
- **Documentação sincronizada:** ao adicionar comandos na CLI ou recursos visuais, atualize `README.md`, `CHANGELOG.md`, `docs/cli-reference.md`, `docs/usage-guide.md` e `apps/dashboard/public/docs-view.js`.

---

## 🧪 5. Quality Gates Locais (Antes de Abrir PR)

Execute no Git Bash os mesmos gates validados pelo GitHub Actions:

```bash
npm run ci:check           # DLP secrets + versões + lint JS + build + testes TS + Smoke E2E (CLI + MCPs)
npm run ci:commits         # Valida padrão de branch e Semantic Commits
npm run ci:versions:strict # Valida sincronia dos 5 package.json + presença no CHANGELOG.md

# Testes Python (MCPs)
PYTHONPATH="$PWD/services/memory-rag" python -m unittest discover -s services/memory-rag/tests -v
PYTHONPATH="$PWD/services/evaluator-meta" python -m unittest discover -s services/evaluator-meta/tests -v
```

---

## 🏷️ 6. Checklist de Release (`release/X.Y.Z`)

1. Criar a branch `release/X.Y.Z` a partir da `develop`.
2. Atualizar `version` nos 5 `package.json`, `packages/cli/src/tui.ts` e `packages/cli/src/bin.ts`, e mover os itens de `[Unreleased]` para `## [X.Y.Z]` no `CHANGELOG.md`.
3. Rodar localmente `npm run ci:check` + `npm run ci:versions:strict` + testes Python.
4. Subir `release/X.Y.Z` — o workflow `CI · Staging / Homologação` validará SemVer/anti-sobreposição e abrirá automaticamente o PR para `main`.
5. Após aprovar e mergear na `main`, criar e subir a tag anotada `git tag -a vX.Y.Z -m "Ultron vX.Y.Z"` — o workflow `CD · Production` gerará o GitHub Release automaticamente.
6. Sincronizar `main` de volta na `develop`.

---

## 📜 Licença

Ao contribuir com este projeto, você concorda que suas contribuições serão licenciadas sob a [Licença Apache 2.0](./LICENSE).
