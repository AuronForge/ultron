# Ultron

> **Multi-Provider AI Harness, Orchestrator, MCP Memory/RAG, and Validation Engine**
> Unifique suas assinaturas de IA (**Claude**, **ChatGPT/Codex** e **Gemini/Antigravity**) com memória compartilhada local, roteamento inteligente de modelos, guardrails de segurança e validação por score.

[![Status](https://img.shields.io/badge/status-Fases%201%20a%204%20Implementadas-00A6E2)](#roadmap)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Python](https://img.shields.io/badge/Python-3.11%2B-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![MCP](https://img.shields.io/badge/Protocol-MCP%20stdio-6E40C9)](https://modelcontextprotocol.io/)

---

## Por que o Ultron existe?

Quem trabalha diariamente com múltiplas assinaturas de IA enfrenta duas dores recorrentes:
1. **Perda de contexto ao atingir limites de tokens/quota:** iniciar um projeto em um provedor (ex.: Claude) e precisar migrar manualmente todo o histórico, decisões e arquivos para outro provedor (Codex ou Gemini).
2. **Escolha e validação de modelos:** decidir qual provedor/modelo é mais adequado para cada tipo de tarefa e garantir que a resposta gerada respeita a arquitetura, os testes e o escopo do projeto.

O **Ultron** resolve essas dores mantendo o estado do projeto em uma **memória externa padronizada via MCP**, acoplada a um **Harness** com roteamento inteligente, **DLP local**, **RAG híbrido** e uma **Camada de Validação & Score (0–100)**.

---

## Principais Recursos

- **Memória Compartilhada via MCP (`services/memory-rag`):** banco SQLite local (`.ultron/memory.sqlite`) com decisões arquiteturais, tarefas, checkpoints e busca FTS5 expostos como servidor MCP padrão.
- **Handoff Instantâneo (`ultron handoff`):** gera um *Context Pack* enxuto e sanitizado (com decisões, checkpoints e trechos relevantes de código via RAG) pronto para continuar em outro provedor — inclusive com `--copy` para colar em apps Web/Desktop.
- **RAG Híbrido Local (`ultron index` / `ultron rag`):** indexa o repositório respeitando `.ultronignore` e combinando busca lexical (**SQLite FTS5 / BM25**) com similaridade vetorial (**Reciprocal Rank Fusion**).
- **Roteador Inteligente (`ultron route`):** classifica a tarefa e recomenda o melhor provedor primário + ordem de fallbacks.
- **Adaptadores Oficiais para Assinaturas (`ultron auth status` / `ultron models` / `ultron run`):** integra `claude` (Claude Code), `codex` (OpenAI Codex CLI) e `agy` (Google Antigravity CLI, com fallback para `gemini`), com descoberta dinâmica apenas dos provedores configurados, suporte a `--model`, detecção de quota/rate-limit e fallback.
- **Orquestrador Paralelo & Git Worktrees (`ultron orchestrate`):** executa DAGs de subtarefas (*fan-out / fan-in*) em paralelo com isolamento automático em `git worktree` para subagentes escritores.
- **Camada de Validação & Score + Meta-Harness (`ultron validate` / `ultron telemetry` / `ultron calibrate`):** *Quality Gate* em 3 níveis (N1 determinístico, N2 consistência com a memória e N3 *Cross-Model Judge*) + recalibração automática dos pesos do Router a partir da telemetria histórica.
- **Guardrails de Segurança (5 Pilares):** DLP Secret Scanner automático antes do envio, bloqueio de arquivos sensíveis (`.env`, `*.pem`, `*.key`), Hard Deny de comandos destrutivos, contrato de escopo e circuit breakers.

---

## Arquitetura Resumida

```text
Ultron/
├── packages/
│   ├── shared/              # Contratos TypeScript (DAG, Score, Guardrails) e DLP Secret Scanner
│   ├── harness/             # Router, Guardrails Engine, Provider Adapters, Runner, MCP/Eval Clients
│   └── cli/                 # CLI principal (`ultron`)
├── services/
│   ├── memory-rag/          # Python — Servidor MCP (stdio) + SQLite FTS5 + RAG Híbrido + DLP
│   └── evaluator-meta/      # Python — Validation & Score Engine (N1/N2) + Telemetria Meta-Harness
├── docs/                    # Documentação técnica detalhada
├── .ultronignore            # Regras de exclusão de privacidade para RAG e envio externo
└── package.json             # Workspaces npm (TypeScript)
```

Para diagramas completos e contratos internos, consulte [docs/architecture.md](./docs/architecture.md).

---

## Pré-requisitos

- **Node.js** `>= 22.x`
- **Python** `>= 3.11`
- **Git** `>= 2.30`
- **CLIs oficiais dos provedores** (autenticadas com suas assinaturas):
  - Claude Code: `npm install -g @anthropic-ai/claude-code`
  - Codex CLI: `npm install -g @openai/codex`
  - Antigravity CLI (Gemini): `irm https://antigravity.google/cli/install.ps1 | iex`

---

## Instalação & Quickstart (Windows PowerShell)

```powershell
# 1. Instalar dependências (use --use-system-ca se houver proxy/CA corporativa no Windows)
$env:NODE_OPTIONS = '--use-system-ca'
npm.cmd install

# 2. Compilar os pacotes TypeScript
npm.cmd run build

# 3. Verificar se as 3 CLIs oficiais foram detectadas
node packages/cli/dist/bin.js auth status

# 4. Inicializar a memória local do Ultron no projeto
node packages/cli/dist/bin.js init --name "MeuProjeto" --desc "Descrição curta do projeto"

# 5. Indexar o repositório no RAG híbrido (respeitando .ultronignore e DLP)
node packages/cli/dist/bin.js index
```

### Fluxo diário essencial

```powershell
# Descobrir qual modelo/provedor usar para a tarefa
node packages/cli/dist/bin.js route "desenhar arquitetura de filas com retry"

# Registrar uma decisão arquitetural compartilhada entre todos os provedores
node packages/cli/dist/bin.js decision "Usar SQLite + FTS5" --rationale "Zero infra externa" --provider claude

# Salvar checkpoint antes de trocar de provedor ou encerrar a sessão
node packages/cli/dist/bin.js checkpoint "Auth JWT finalizada" --provider claude --next "Escrever testes E2E" --files "src/auth.ts"

# Gerar Context Pack sanitizado para continuar no Gemini (e copiar para o clipboard)
node packages/cli/dist/bin.js handoff --to gemini --task "Escrever testes E2E da autenticação" --copy

# Validar entrega com o Quality Gate (N1 determinístico + N2 memória)
node packages/cli/dist/bin.js validate --task "Auth JWT" --cmd "npm.cmd test" --scope "packages/"

# Listar modelos disponíveis apenas nos provedores configurados
node packages/cli/dist/bin.js models

# Consultar telemetria e calibração automática do Meta-Harness
node packages/cli/dist/bin.js telemetry
node packages/cli/dist/bin.js calibrate

# Executar subagentes em paralelo via DAG (demo somente-leitura ou --plan dag.json)
node packages/cli/dist/bin.js orchestrate --demo

# Abrir o Dashboard Web local (by AuronForge v0.4.0) em http://127.0.0.1:4310
node packages/cli/dist/bin.js ui

# Exibir JSON de configuração do servidor MCP para plugar no Claude CLI / IDEs
node packages/cli/dist/bin.js mcp-config
```

---

## Testes & Qualidade

```powershell
# Testes unitários TypeScript (@ultron/shared + @ultron/harness)
npm.cmd test

# Testes unitários Python — Servidor MCP & RAG Híbrido
python -m unittest discover -s services/memory-rag/tests -t services/memory-rag -v

# Testes unitários Python — Validation & Score Engine
python -m unittest discover -s services/evaluator-meta/tests -t services/evaluator-meta -v
```

---

## Documentação Completa

| Documento | Conteúdo |
| :--- | :--- |
| [docs/architecture.md](./docs/architecture.md) | Arquitetura poliglota, diagramas Mermaid, protocolo MCP, RAG híbrido e Quality Gate. |
| [docs/guardrails.md](./docs/guardrails.md) | Os 5 pilares de guardrails, modos de autonomia, DLP e circuit breakers. |
| [docs/cli-reference.md](./docs/cli-reference.md) | Referência completa de comandos da CLI `ultron`, flags e integração MCP. |
| [docs/roadmap.md](./docs/roadmap.md) | Status detalhado das 4 fases de evolução do Ultron. |

---

## Roadmap

- [x] **Fase 1:** Monorepo poliglota, MCP Server de Memória (SQLite + FTS5 + DLP), Router, Guardrails, detecção das 3 CLIs (`claude`, `codex`, `agy`) e CLI `ultron`.
- [x] **Fase 2:** RAG Híbrido local (FTS5 + TF-IDF RRF), Validation & Score Engine (N1/N2) com telemetria e `ProviderRunner` com fallback de quota.
- [x] **Fase 3:** Orquestrador paralelo com DAG de subtarefas, isolamento via `git worktree`, Cross-Model Judge (N3) e calibração automática do Router pelo Meta-Harness.
- [x] **Fase 4:** Aplicação Web local (`apps/dashboard` + comando `ultron ui`) fiel ao Brand Kit Orbital Core (AuronForge), consumindo o mesmo núcleo.
