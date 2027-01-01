# Ultron

![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-22.x%2B-339933?logo=nodedotjs&logoColor=white)
![Python](https://img.shields.io/badge/Python-3.10%2B-3776AB?logo=python&logoColor=white)
![MCP](https://img.shields.io/badge/Protocol-MCP%20stdio%20%2B%20HTTP%2FSSE-6E40C9)
[![CI Quality](https://github.com/AuronForge/ultron/actions/workflows/ci-quality.yml/badge.svg?branch=develop)](https://github.com/AuronForge/ultron/actions/workflows/ci-quality.yml)
[![Release](https://img.shields.io/badge/Release-v1.2.1-00A6E2)](./CHANGELOG.md)
[![Tests](https://img.shields.io/badge/Tests-37%20passing-10B981)](#testes--qualidade)
[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](./LICENSE)

**Multi-Provider AI Harness, Orchestrator, Dual MCP Memory/Meta-Harness, Live Quota Guard & Local ConPTY Dashboard** (*by AuronForge · Orbital Core*).  
Unifique suas assinaturas de IA (**Claude**, **ChatGPT/Codex** e **Gemini/Antigravity**) em um único contexto compartilhado, com roteamento inteligente calibrado por telemetria, economia de tokens, subagentes paralelos isolados em Git Worktrees, guardrails DLP e Dashboard Web local com terminais ConPTY reais.

---

## 🎯 Sobre o Projeto

Quem desenvolve com múltiplas assinaturas de IA enfrenta duas dores recorrentes:
1. **Perda de contexto ao atingir limites de tokens/quota:** começar um projeto em um provedor e precisar migrar manualmente histórico, decisões e arquivos para outro provedor.
2. **Escolha, economia de tokens e validação de modelos:** decidir qual modelo usar em cada tarefa, paralelizar trabalho entre assinaturas sem conflitos de arquivo e validar objetivamente a qualidade das entregas.

O **Ultron** resolve essas dores mantendo o estado do projeto em **dois servidores MCP locais (`ultron-memory-rag` + `ultron-meta-harness`)**, acoplados a um **Harness** multi-provedor com:

- 🧠 **Pré-decisão Meta-Harness & Economia de Tokens** — avalia provedor, tier de modelo (`fast`/`balanced`/`flagship`), esforço (`low`/`medium`/`high`), modo (`direct`/`conversational`) e timeout dinâmico antes de cada turno.
- 🔌 **Ultron MCP Hub (`stdio` + `HTTP`/`SSE`)** — descobre, testa, invoca e sincroniza servidores MCP (incluindo servidores já em execução, como Minerva/Alexandria) entre Claude, Codex e Gemini, mesmo sem o servidor web rodando.
- 💻 **CLI Interativa estilo Claude Code / Devin CLI (`ultron`)** — streaming ao vivo de tool calls (Claude e Gemini), painel `/models` com preços e barra de custo comparativa, medidor de janela de contexto/orçamento no canto direito (`/budget`), `Shift+Enter` multi-linha, Bracketed Paste, hyperlinks OSC 8 + `/open [n]`, `/diff` colorido, alerta sonoro `/sound` e subagentes em background (`/subagent`).
- 🖥️ **Dashboard Web Local (`ultron ui`)** — matriz Multi-Terminal ConPTY real (`1×1`, `1×2`, `2×2`), seletor Multi-Repositório, reconexão pós-`F5`, Broadcast Mode, Favoritos/Projetos, Quota Guard Ao Vivo com Handoff em 1 clique e rotas SPA `/docs` e `/settings`.
- 🛡️ **Guardrails & Quality Gate (N1 + N2 + N3)** — DLP Secret Scanner (9 regras em TS e Python), bloqueio de `.env`/chaves, Git Worktrees isoladas e Cross-Model Judge.
- 🗄️ **Memória Multi-Dia & RAG Híbrido** — SQLite `WAL` + FTS5 + vetores TF-IDF (RRF) com compactação híbrida anti-*context rot*.

---

## 🚀 Tecnologias

- **TypeScript 5.8 + Node.js 22+**: Monorepo npm Workspaces (`@ultron/shared`, `@ultron/harness`, `@ultron/cli`, `@ultron/dashboard`)
- **Python 3.10+ (stdlib zero-dependency)**: Servidores MCP `ultron-memory-rag` e `ultron-meta-harness` (JSON-RPC 2.0)
- **SQLite `WAL` + FTS5 + TF-IDF (RRF)**: Memória compartilhada, RAG híbrido e telemetria local
- **node-pty (ConPTY) + WebSocket + xterm.js**: Terminais Git Bash reais embarcados no Dashboard Web
- **Model Context Protocol (MCP)**: Integração nativa `stdio` e `HTTP`/`SSE` com Claude CLI, Codex CLI e Antigravity CLI (`agy`)
- **GitHub Actions (GitFlow 4 ambientes)**: Esteira automatizada de Quality Gates e GitHub Releases

---

## ⚙️ Instalação e Execução

### Pré-requisitos

| Ferramenta | Versão mínima | Necessário para |
| :--- | :---: | :--- |
| **Python** | `3.10+` | Servidores MCP (`ultron-memory-rag` e `ultron-meta-harness`) — **zero dependências externas** |
| **Node.js** | `22.x+` | CLI `ultron`, Dashboard Web (`ultron ui`), `ultron bridge` e `ultron_delegate` |
| **Git (+ Git Bash)** | `2.30+` | Worktrees isoladas, detecção de branch e **terminal recomendado no Windows** |

> **Recomendação no Windows:** use o **Git Bash** (incluso no Git for Windows) para rodar `ultron`, `npm`, `claude`, `codex` e `agy` diretamente sem `.cmd`, com cores ANSI completas e `Shift+Enter` multi-linha. Caso rode no PowerShell ou CMD, o Ultron exibirá um aviso sugerindo o Git Bash.

### 1. Instalação Completa (CLI + Dashboard Web + MCPs Globais)

```bash
# 1. Clonar o repositório
git clone https://github.com/AuronForge/ultron.git
cd ultron

# 2. Instalar dependências (no Windows com proxy/CA corporativa, use NODE_OPTIONS=--use-system-ca)
NODE_OPTIONS=--use-system-ca npm install

# 3. Compilar todos os pacotes (shared, harness, dashboard e cli)
npm run build

# 4. Instalar o comando global `ultron`
npm link --workspace=@ultron/cli

# 5. Conectar os 2 MCPs globalmente no Claude, Codex e Gemini/Antigravity (agy)
ultron bridge install all
ultron bridge status
```

### 2. Instalação Leve — Apenas os MCPs (Sem Interface Web / Apenas Python)

Se você quiser usar **somente os servidores MCP** diretamente no Claude, ChatGPT/Codex, Gemini/Antigravity (`agy`), Cursor ou VS Code **sem instalar Node.js**:

```bash
git clone https://github.com/AuronForge/ultron.git
```

Depois, registre os 2 servidores MCP (substituindo `/caminho/para/ultron` pelo caminho onde clonou o repositório):

#### Claude CLI (`--scope user`)
```bash
claude mcp add --scope user ultron-memory-rag \
  -e PYTHONPATH=/caminho/para/ultron/services/memory-rag \
  -e PYTHONIOENCODING=utf-8 \
  -- python -m ultron_memory.mcp_server

claude mcp add --scope user ultron-meta-harness \
  -e PYTHONPATH=/caminho/para/ultron/services/evaluator-meta \
  -e PYTHONIOENCODING=utf-8 \
  -- python -m ultron_eval.mcp_server
```

#### ChatGPT / Codex CLI (`codex`)
```bash
codex mcp add ultron-memory-rag \
  --env PYTHONPATH=/caminho/para/ultron/services/memory-rag \
  --env PYTHONIOENCODING=utf-8 \
  -- python -m ultron_memory.mcp_server

codex mcp add ultron-meta-harness \
  --env PYTHONPATH=/caminho/para/ultron/services/evaluator-meta \
  --env PYTHONIOENCODING=utf-8 \
  -- python -m ultron_eval.mcp_server
```

#### Gemini / Antigravity CLI (`agy`)
```bash
agy mcp add \
  --env PYTHONPATH=/caminho/para/ultron/services/memory-rag \
  --env PYTHONIOENCODING=utf-8 \
  ultron-memory-rag -- python -m ultron_memory.mcp_server

agy mcp add \
  --env PYTHONPATH=/caminho/para/ultron/services/evaluator-meta \
  --env PYTHONIOENCODING=utf-8 \
  ultron-meta-harness -- python -m ultron_eval.mcp_server
```

> Veja também a configuração em JSON (`.mcp.json`) para **Cursor** e **VS Code** e o catálogo completo de tools em [docs/mcp-standalone.md](./docs/mcp-standalone.md).

### 3. Configuração de Provedores (OAuth ou Variáveis de Ambiente)

Nenhuma chave fica gravada no código. Autentique usando suas assinaturas via **OAuth da CLI oficial** ou configure **Variáveis de Ambiente**:

| Provedor | Via OAuth (Assinatura) | Variável de Ambiente (API Key) | Modelo Padrão (opcional) |
| :--- | :--- | :--- | :--- |
| **Claude (Anthropic)** | `claude` (`ultron auth login claude`) | `ANTHROPIC_API_KEY` | `ULTRON_CLAUDE_MODEL` |
| **ChatGPT / Codex (OpenAI)** | `codex login` (`ultron auth login codex`) | `OPENAI_API_KEY` | `ULTRON_CODEX_MODEL` |
| **Gemini (Google / Antigravity)** | `agy` (`ultron auth login gemini`) | `GEMINI_API_KEY` *(ou `GOOGLE_API_KEY`)* | `ULTRON_GEMINI_MODEL` |

```bash
ultron auth status   # Verifica OAuth + Variáveis de Ambiente ativas
ultron auth env      # Lista variáveis necessárias e comandos de configuração
ultron auth setup    # Assistente interativo de configuração
ultron models        # Lista apenas os modelos disponíveis nos provedores ativos
```

### 4. Como Atualizar o Ultron

Atualizar o Ultron **preserva 100% dos seus dados locais** (`.ultron/memory.sqlite`, `.ultron/telemetry.sqlite`, `~/.ultron/config.json` e `~/.ultron/workspaces.json`):

```bash
cd /caminho/para/ultron
git checkout main && git pull origin main --tags
NODE_OPTIONS=--use-system-ca npm install && npm run build
ultron bridge install all
```

---

## 💻 Como Usar

### A. CLI Interativa (`ultron`) & MCP Hub
```bash
# Abrir a TUI interativa estilo Claude Code / Devin CLI
ultron

# MCP Hub: descobrir, testar (stdio + HTTP/SSE), sincronizar entre provedores e chamar tools
ultron mcp list
ultron mcp test
ultron mcp sync                        # replica MCPs (ex: Minerva) para Claude, Codex e Gemini
ultron mcp add meu-srv --url http://localhost:8080/mcp
```

Dentro da TUI interativa:
- **`/models`** — lista todos os modelos com **preços de entrada/saída por 1M tokens**, barra visual colorida e comparativo relativo (`mais barato` / `mais caro`) frente ao modelo selecionado.
- **`/budget`** — mostra o medidor no canto inferior direito da barra de status: por padrão exibe a **janela de contexto do modelo ativo** (`ctx 18.4k/200k 9% █░░░░░░░`), e pode ser alternado para orçamento por provedor (`/budget mode budget` ou `/budget mode both`, configurando limites com `/budget claude 1m`, `/budget codex 500k`, `/budget gemini 2m`).
- **`Shift+Enter` / Bracketed Paste** — quebra de linha real no Git Bash e colagem multi-linha compacta (`[Pasted #1 · N linhas]`).
- **`/timeout <min|auto>` & `/sound [on|off|test]`** — ajusta timeout dinâmico sensível à atividade e alerta sonoro ao concluir respostas.
- **`/open [n]`** — abre no navegador/Explorer qualquer URL ou pasta citada na última resposta.
- **`/` (`/menu`), `/status`, `/diff`, `/copy`, `/subagent`, `/agents`, `/resume`** — menu interativo com setas `↑`/`↓`, diff colorido e subagentes em background.

### B. Dashboard Web (`ultron ui`)
```bash
ultron ui --port 4310
```
Acesse **http://127.0.0.1:4310** para usar o Seletor Multi-Repositório, Matriz ConPTY (`1×1`, `1×2`, `2×2`) com reconexão pós-`F5`, Broadcast Mode, Favoritos & Projetos, Painel de Economia & Quota Guard com Handoff em 1 clique e as rotas SPA em tela inteira **`/docs`** e **`/settings`**.

### C. Launcher Econômico (`ultron claude`) & Orquestração Paralela
```bash
# Tarefa simples -> escolhe Haiku automaticamente + 2 MCPs + contexto compacto DLP
ultron claude "corrigir typo no README"

# Handoff sanitizado (DLP) para continuar em outro provedor
ultron checkpoint "Auth OAuth concluída" --provider claude --next "Criar testes no Codex"
ultron handoff --to codex --task "Criar testes de OAuth" --copy

# Orquestração paralela com Git Worktrees e Cross-Model Judge (N3)
ultron orchestrate --demo --judge
```

---

## 📖 Scripts Úteis

### Build & Qualidade
- `npm run build` → compila todos os 4 workspaces (`shared`, `harness`, `dashboard`, `cli`).
- `npm run lint:js` → verifica sintaxe dos scripts client-side do Dashboard Web.
- `npm run ci:check` → executa o Quality Gate local completo (DLP secrets + versões + lint JS + build + testes TS + Smoke Test E2E).
- `npm run ci:commits` → valida padrão de branch e Semantic Commits.
- `npm run ci:versions:strict` → valida sincronia dos 5 `package.json` + presença da versão no `CHANGELOG.md`.

### 🧪 Testes & Qualidade
```bash
# Testes unitários TypeScript (@ultron/shared + @ultron/harness + @ultron/cli — 30 testes)
npm test

# Testes unitários Python — Servidor MCP & RAG Híbrido (4 testes)
PYTHONPATH="$PWD/services/memory-rag" python -m unittest discover -s services/memory-rag/tests -v

# Testes unitários Python — Validation Engine & Meta-Harness Calibrator (3 testes)
PYTHONPATH="$PWD/services/evaluator-meta" python -m unittest discover -s services/evaluator-meta/tests -v
```

---

## 📁 Estrutura do Monorepo

```text
Ultron/
├── .github/
│   ├── workflows/           # Esteira GitFlow 4 ambientes (ci-dev, ci-quality, ci-staging, cd-production)
│   └── pull_request_template.md
├── apps/
│   └── dashboard/           # TypeScript + ConPTY + xterm.js — Dashboard Web local (:4310)
├── packages/
│   ├── shared/              # Contratos TypeScript (DAG, Score, Guardrails, Pricing) e DLP Secret Scanner
│   ├── harness/             # Router, Pre-Router, MCP Hub, Guardrails, Providers, Models, Sessions, Worktrees, Orchestrator
│   └── cli/                 # CLI principal (`ultron`), TUI Claude/Devin-style e Bridge installer
├── services/
│   ├── memory-rag/          # Python stdlib — MCP `ultron-memory-rag` (SQLite WAL + FTS5 + RAG Híbrido + DLP)
│   └── evaluator-meta/      # Python stdlib — MCP `ultron-meta-harness` (Quality Gate + Telemetria + Quota Ledger)
├── scripts/
│   └── ci/                  # Scripts reutilizáveis dos Quality Gates (commits, secrets, versions, smoke E2E, release notes)
├── docs/                    # Documentação técnica, Roadmap e Planilha de Acompanhamento (.xlsx)
├── CHANGELOG.md             # Histórico de releases (Keep a Changelog + SemVer 2.0.0)
├── CONTRIBUTING.md          # Guia de Contribuição, Semantic Commits, SemVer e Git Flow
├── LICENSE                  # Licença Apache 2.0
└── package.json             # Workspaces npm (packages/* + apps/*)
```

---

## 🔄 Integração Contínua (CI/CD)

A esteira em `.github/workflows/` implementa **GitFlow em 4 ambientes** com Quality Gates obrigatórios e abertura automática de Pull Requests:

| Ambiente | Branch / Trigger | Workflow | O que valida |
| :--- | :--- | :--- | :--- |
| **Desenvolvimento** | `feature/*`, `fix/*`, `docs/*` | [`ci-dev.yml`](.github/workflows/ci-dev.yml) | Semantic Commits, DLP Secret Scanner, versões, build TS, lint JS, testes TS + Python e **Auto-PR → `develop`** |
| **Quality** | `develop` | [`ci-quality.yml`](.github/workflows/ci-quality.yml) | Matriz `ubuntu-latest` + `windows-latest` + **Smoke Test E2E** da CLI e dos 2 MCPs via JSON-RPC 2.0 |
| **Homologação** | `release/*` | [`ci-staging.yml`](.github/workflows/ci-staging.yml) | Tudo de Quality + **Strict SemVer & Anti-Overlap Tag Guard**, `npm audit`, `npm pack` e **Auto-PR → `main`** |
| **Produção** | `main` e tags `v*.*.*` | [`cd-production.yml`](.github/workflows/cd-production.yml) | Quality Gate multi-SO + **GitHub Release automatizado** com notas do `CHANGELOG.md` e tarballs anexados |

---

## 📄 Convenção de Commits

Este projeto segue **Conventional / Semantic Commits** e **SemVer 2.0.0**:

- `feat(cli): adicionar painel /models estilo Devin com comparativo de custos`
- `fix(harness): tratar ENAMETOOLONG em prompts longos no Windows`
- `docs(readme): padronizar estrutura e atualizar guia de uso`
- `ci(workflows): adicionar smoke test E2E dos servidores MCP`

---

## 📚 Documentação Completa

| Documento | Conteúdo |
| :--- | :--- |
| [docs/local-setup-guide.md](./docs/local-setup-guide.md) | **Guia de Execução Local:** passo a passo completo para instalar, autenticar, rodar CLI/Web, consultar logs e testar localmente. |
| [docs/usage-guide.md](./docs/usage-guide.md) | **Guia Prático de Uso:** fluxos do dia a dia na Web, CLI, `/models`, `/budget`, `ultron claude`, Favoritos, Projetos e Quota Guard. |
| [docs/cli-reference.md](./docs/cli-reference.md) | **Referência da CLI `ultron`:** todos os comandos, slash commands da TUI, flags e exemplos em Git Bash. |
| [docs/mcp-standalone.md](./docs/mcp-standalone.md) | **Usando Apenas os MCPs (sem Interface Web):** instalação global/manual para Claude, Codex, Gemini (`agy`) e IDEs. |
| [docs/dashboard.md](./docs/dashboard.md) | Guia do Dashboard Web (`ultron ui`), endpoints REST/WebSocket e tokens Orbital Core. |
| [docs/architecture.md](./docs/architecture.md) | Arquitetura poliglota, diagramas Mermaid, protocolo MCP, RAG híbrido e Quality Gate. |
| [docs/guardrails.md](./docs/guardrails.md) | Os 5 pilares de guardrails, modos de autonomia, DLP e circuit breakers. |
| [docs/roadmap.md](./docs/roadmap.md) | Roadmap completo do produto e próximos ciclos planejados. |
| [CHANGELOG.md](./CHANGELOG.md) | Registro oficial de releases (`v1.0.0`+). |
| [CONTRIBUTING.md](./CONTRIBUTING.md) | Regras de Semantic Commits, SemVer 2.0.0, Quality Gates e fluxo de branches. |

---

## 📜 Licença

Este projeto está licenciado sob a [Licença Apache 2.0](./LICENSE).

---

## 🤝 Contribuições

Para contribuir com o **Ultron**:

1. Crie sua branch a partir da `develop` (`git checkout -b feature/minha-melhoria`)
2. Faça commits seguindo **Semantic Commits** (`feat(escopo): ...`, `fix(escopo): ...`)
3. Valide localmente com `npm run ci:check` e os testes Python
4. Envie para o repositório (`git push origin feature/minha-melhoria`) — o workflow `ci-dev.yml` abrirá o Pull Request para `develop` automaticamente

Consulte as diretrizes detalhadas no nosso **[Guia de Contribuição](./CONTRIBUTING.md)**.

---

## 👨‍💻 Equipe de Desenvolvimento

**José Eduardo Trindade E Marques**  
*Arquiteto de Software & Tech Lead*  
Empresa: **AuronForge** 🚀  
Email: <edu.temarques@gmail.com>  
LinkedIn: [linkedin.com/in/edu-marques29](https://www.linkedin.com/in/edu-marques29/)  

---
