# Ultron

> **Multi-Provider AI Harness, Orchestrator, Dual MCP Memory/Meta-Harness, Live Quota Guard & Local ConPTY Dashboard**
> *by AuronForge · Orbital Core*
>
> Unifique suas assinaturas de IA (**Claude**, **ChatGPT/Codex** e **Gemini/Antigravity**) em um único contexto compartilhado, com roteamento inteligente calibrado por telemetria, economia de tokens, subagentes paralelos isolados em Git Worktrees, guardrails DLP e Dashboard Web local com matriz de terminais ConPTY reais.

[![Release](https://img.shields.io/badge/release-v1.2.1-00A6E2)](./CHANGELOG.md)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Python](https://img.shields.io/badge/Python-3.10%2B-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![MCP](https://img.shields.io/badge/Protocol-MCP%20stdio%20%2B%20HTTP%2FSSE-6E40C9)](https://modelcontextprotocol.io/)
[![Tests](https://img.shields.io/badge/Tests-33%20passing-10B981)](#testes--qualidade)
[![SemVer](https://img.shields.io/badge/SemVer-2.0.0-171E26)](./CONTRIBUTING.md)

---

## Por que o Ultron existe?

Quem desenvolve com múltiplas assinaturas de IA enfrenta duas dores recorrentes:
1. **Perda de contexto ao atingir limites de tokens/quota:** começar um projeto em um provedor e precisar migrar manualmente histórico, decisões e arquivos para outro provedor.
2. **Escolha, economia de tokens e validação de modelos:** decidir qual modelo usar em cada tarefa, paralelizar trabalho entre assinaturas sem conflitos de arquivo e validar objetivamente a qualidade das entregas.

O **Ultron** resolve essas dores mantendo o estado do projeto em **dois servidores MCP locais (`ultron-memory-rag` + `ultron-meta-harness`)**, acoplados a um **Harness** com roteamento auto-calibrado, **DLP local**, **RAG híbrido**, **Git Worktrees isoladas**, **Quality Gate em 3 níveis**, **Quota Guard ao vivo** e **Dashboard Web local**.

---

## Principais Recursos

- **Ultron MCP Hub (`ultron mcp list|test|sync|add|remove|call`):** descobre automaticamente servidores MCP (`stdio` e servidores **`HTTP`/`SSE` já em execução**, como Minerva/Alexandria) em `.mcp.json`, `~/.ultron/mcp.json`, Claude, Codex e Gemini/Antigravity, testa conectividade ao vivo, invoca tools diretamente e **sincroniza MCPs entre os 3 provedores** (`ultron mcp sync`) — funcionando com ou sem o servidor web rodando (SQLite `WAL`).
- **CLI Interativa estilo Claude Code / Devin CLI (`ultron`):**
  - Banner **Orbital Core `v1.2.0`**, **spinner animado ao vivo**, **streaming de tool calls do Claude** (`● WebFetch(...)`, `● minerva · ...`), título dinâmico na aba do terminal (OSC 0) e rodapé com tokens estimados, tools usadas e badge `⚡ economia Meta-Harness`.
  - Renderização nativa de **Markdown com syntax highlighting**, checkboxes (`☑`/`☐`), listas numeradas, tabelas Unicode com word-wrap, **`/diff` colorido** (+ resumo automático pós-turno) e **`/copy` / `/copy code`**.
  - **Autocomplete `Tab`** (`/slash` e `@arquivos`), **histórico persistente com DLP** (`↑`/`↓`), **entrada multi-linha** (`\` e `/paste`), **menu interativo (`/menu` / `/`)**, painel **`/status` (`/doctor`)**, **`/usage` & `/quota`** e **subagentes em background (`/subagent`) com navegação por setas `↑`/`↓` (`/agents` e `/resume`)**.
- **Pré-decisão Meta-Harness & Permissões por `autonomyMode`:** antes de cada turno, avalia provedor (pulando alertas ativos do Quota Guard), tier de modelo (`fast`/`balanced`/`flagship`), esforço (`--effort low|medium|high`) e modo (`direct`/`conversational`), mapeando automaticamente `safe` / `assisted` / `autonomous` para as flags de permissão do Claude, Codex e Gemini.
- **Dual MCP Servers Globais (`ultron bridge install all`):** registra `ultron-memory-rag` e `ultron-meta-harness` globalmente com `cwd` dinâmico no **Claude CLI (`--scope user`)**, **ChatGPT/Codex CLI** e **Gemini/Antigravity CLI (`agy`)** — funcionando automaticamente em qualquer repositório, mesmo sem abrir a interface web.
- **Dashboard Web Local (`ultron ui`):** interface dark mode **Orbital Core (by AuronForge `v1.2.0`)** em `http://127.0.0.1:4310`, com:
  - **Seletor Multi-Repositório** (explorador visual de pastas + memória isolada por repo + terminais vivos em segundo plano).
  - **Matriz Multi-Terminal ConPTY real** (`node-pty` + WebSocket + `xterm.js` + Git Bash) em `1×1`, `1×2` e `2×2`, com auto-abas, renomeação inline, confirmação ao fechar, **reconexão automática pós-`F5`**, **sidebar redimensionável** e **Broadcast Mode**.
  - **Painel de Economia de Tokens & Quota Guard Ao Vivo:** ledger de economia (`Haiku`, `ultron_compact_brief`, `ultron_delegate`), detecção em tempo real de limite no ConPTY (zero falsos positivos) e **Handoff em 1 clique**.
  - **Favoritos & Projetos**, menu **Ações rápidas**, e rotas SPA em tela inteira **`/settings`** (menu lateral vertical) e **`/docs`** (Documentação interativa com 10 seções).
- **Memória Multi-Dia & RAG Híbrido (`services/memory-rag`):** SQLite `WAL` + FTS5 + vetores TF-IDF (RRF), compactação híbrida anti-*context rot* e sanitização **DLP Secret Scanner** (9 regras idênticas em TS e Python).
- **Orquestrador Paralelo & Quality Gate (N1 + N2 + N3):** execução DAG em `git worktree` isoladas, Cross-Model Judge, calibração automática do `TaskRouter` e **Modo Conversacional Adaptativo (`interactionStyle = "auto"`)**.

---

## Pré-requisitos

| Ferramenta | Versão mínima | Necessário para |
| :--- | :---: | :--- |
| **Python** | `3.10+` | Servidores MCP (`ultron-memory-rag` e `ultron-meta-harness`) — **zero dependências externas** |
| **Node.js** | `22.x+` | CLI `ultron`, Dashboard Web (`ultron ui`), `ultron bridge` e `ultron_delegate` |
| **Git (+ Git Bash)** | `2.30+` | Worktrees isoladas, detecção de branch e **terminal recomendado no Windows** |

> **Recomendação no Windows:** use o **Git Bash** (já incluso no Git for Windows) para rodar os comandos `ultron`, `npm`, `claude`, `codex` e `agy` diretamente sem `.cmd`, com cores ANSI completas e autocomplete POSIX. Caso rode no PowerShell ou CMD, o Ultron exibirá um aviso sugerindo o Git Bash.

---

## Instalação

### 1. Instalação Completa (CLI + Dashboard Web + MCPs)

#### Git Bash (Windows — Recomendado) / macOS / Linux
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

Se você (ou um colega) quiser usar **somente os servidores MCP** diretamente no Claude, ChatGPT/Codex, Gemini/Antigravity (`agy`), Cursor ou VS Code **sem instalar Node.js**:

```bash
git clone https://github.com/AuronForge/ultron.git
```

Depois, registre os 2 servidores MCP (com `cwd` dinâmico — funciona automaticamente em qualquer projeto) na CLI que você usa, substituindo `/caminho/para/ultron` pelo caminho onde clonou o repositório:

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

---

## Configuração de Provedores (OAuth ou Variáveis de Ambiente)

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

---

## Como Usar

### A. Dashboard Web (`ultron ui`)
```bash
ultron ui --port 4310
```
Acesse **http://127.0.0.1:4310**:
- **Multi-Repositório:** clique no seletor ao lado da logo **Ultron** → `+ Adicionar Pasta / Repositório` → **Explorar** para alternar entre seus projetos reais do disco.
- **Terminais ConPTY:** abra terminais lado a lado (`1×1`, `1×2`, `2×2`), rode `claude`, `codex`, `agy` ou `ultron` nativamente, renomeie com duplo clique e dê `F5` sem perder sessões abertas.
- **Quota Guard & Economia:** clique na pílula `⚡ tok economizados` para acompanhar economia ou usar **Handoff em 1 clique** quando um provedor atingir limite.
- **Organização:** fixe chats em **★ Favoritos**, agrupe em **Projetos** e use **`⚡ Ações rápidas ▾`** ou **Broadcast Mode**.

### B. Economizando Tokens com `ultron claude`
```bash
# Tarefa simples -> escolhe Haiku automaticamente + 2 MCPs + contexto compacto DLP
ultron claude "corrigir typo no README"

# Sessão interativa padrão com Meta-Harness + 2 MCPs conectados
ultron claude
```
Dentro do Claude CLI, digite **`/mcp`** para confirmar `ultron-memory-rag` e `ultron-meta-harness` conectados.

### C. CLI Interativa (`ultron`), MCP Hub & Orquestração
```bash
# Abrir a TUI interativa estilo Claude Code / Devin CLI
ultron

# MCP Hub: descobrir, testar (stdio + HTTP/SSE), sincronizar entre provedores e chamar tools
ultron mcp list
ultron mcp test
ultron mcp sync                        # replica MCPs (ex: Minerva) para Claude, Codex e Gemini
ultron mcp add meu-srv --url http://localhost:8080/mcp

# Modo adaptativo (padrão): pedidos objetivos vão direto; pedidos abertos fazem 1–3 perguntas antes
ultron "Qual o comando git para desfazer o último commit?"
ultron "Crie uma mensagem de natal para a minha esposa"

# Alterar estilo manualmente (auto | direct | conversational)
ultron config set interaction auto

# Indexar RAG híbrido e pesquisar código/memória
ultron index
ultron rag "autenticação oauth"

# Sessões multi-dia (auto-save + compactação híbrida)
ultron sessions
ultron resume

# Handoff sanitizado (DLP) para continuar em outro provedor
ultron checkpoint "Auth OAuth concluída" --provider claude --next "Criar testes no Codex"
ultron handoff --to codex --task "Criar testes de OAuth" --copy

# Orquestração paralela com Git Worktrees e Cross-Model Judge (N3)
ultron orchestrate --demo --judge
```

> Guia completo de fluxos do dia a dia em [docs/usage-guide.md](./docs/usage-guide.md).

---

## Como Atualizar o Ultron

Atualizar o Ultron **preserva 100% dos seus dados locais** (`.ultron/memory.sqlite`, `.ultron/telemetry.sqlite`, `~/.ultron/config.json` e `~/.ultron/workspaces.json`).

#### Git Bash (Windows — Recomendado) / macOS / Linux
```bash
# 1. Ir para a pasta onde você clonou o Ultron
cd /d/workspace/git/projetos/Ultron   # ajuste para o seu caminho

# 2. Baixar a última release estável (main) ou novidades (develop)
git checkout main
git pull origin main --tags

# 3. Atualizar dependências e recompilar os workspaces
NODE_OPTIONS=--use-system-ca npm install
npm run build

# 4. Atualizar registro global dos MCPs (caso novas tools/servidores tenham sido adicionados)
ultron bridge install all
ultron bridge status
```

> **Dica:** se o `ultron ui` estiver rodando durante a atualização, encerre o processo (`Ctrl + C`) e inicie novamente com `ultron ui` após o `npm run build` para carregar o novo servidor.

---

## Testes & Qualidade

```bash
# Testes unitários TypeScript (@ultron/shared + @ultron/harness + @ultron/cli — 26 testes)
npm test

# Testes unitários Python — Servidor MCP & RAG Híbrido (4 testes)
PYTHONPATH="$PWD/services/memory-rag" python -m unittest discover -s services/memory-rag/tests -v

# Testes unitários Python — Validation Engine & Meta-Harness Calibrator (3 testes)
PYTHONPATH="$PWD/services/evaluator-meta" python -m unittest discover -s services/evaluator-meta/tests -v
```

---

## Estrutura do Monorepo

```text
Ultron/
├── apps/
│   └── dashboard/           # TypeScript + ConPTY + xterm.js — Dashboard Web local (:4310)
├── packages/
│   ├── shared/              # Contratos TypeScript (DAG, Score, Guardrails) e DLP Secret Scanner
│   ├── harness/             # Router, Ambiguity, Guardrails, Providers, Models, Sessions, Worktrees, Orchestrator
│   └── cli/                 # CLI principal (`ultron`), TUI Devin-style e Bridge installer
├── services/
│   ├── memory-rag/          # Python stdlib — MCP `ultron-memory-rag` (SQLite FTS5 + RAG Híbrido + DLP)
│   └── evaluator-meta/      # Python stdlib — MCP `ultron-meta-harness` (Quality Gate + Telemetria + Quota Ledger)
├── docs/                    # Documentação técnica, Roadmap e Planilha de Acompanhamento (.xlsx)
├── CHANGELOG.md             # Histórico de releases (Keep a Changelog + SemVer 2.0.0)
├── CONTRIBUTING.md          # Padrão de Semantic Commits, SemVer e Git Flow
└── package.json             # Workspaces npm (packages/* + apps/*)
```

---

## Documentação Completa

| Documento | Conteúdo |
| :--- | :--- |
| [docs/usage-guide.md](./docs/usage-guide.md) | **Guia Prático de Uso:** fluxos do dia a dia na Web, CLI, `ultron claude`, Favoritos, Projetos, Multi-Repo e Quota Guard. |
| [docs/mcp-standalone.md](./docs/mcp-standalone.md) | **Usando Apenas os MCPs (sem Interface Web):** instalação global/manual para Claude, Codex, Gemini (`agy`) e IDEs. |
| [docs/dashboard.md](./docs/dashboard.md) | Guia do Dashboard Web (`ultron ui`), endpoints REST/WebSocket e tokens Orbital Core. |
| [docs/cli-reference.md](./docs/cli-reference.md) | Referência completa de todos os comandos da CLI `ultron`, flags e exemplos. |
| [docs/architecture.md](./docs/architecture.md) | Arquitetura poliglota, diagramas Mermaid, protocolo MCP, RAG híbrido e Quality Gate. |
| [docs/guardrails.md](./docs/guardrails.md) | Os 5 pilares de guardrails, modos de autonomia, DLP e circuit breakers. |
| [docs/roadmap.md](./docs/roadmap.md) | Roadmap completo do produto e próximos ciclos (`v1.1.0` → `v2.0.0`). |
| [docs/ultron-roadmap-tracker.xlsx](./docs/ultron-roadmap-tracker.xlsx) | Planilha Excel de acompanhamento com fórmulas dinâmicas de KPIs. |
| [CHANGELOG.md](./CHANGELOG.md) | Registro oficial de releases (`v1.0.0`+). |
| [CONTRIBUTING.md](./CONTRIBUTING.md) | Regras de Semantic Commits, SemVer 2.0.0 e fluxo de branches. |
