# Ultron

> **Multi-Provider AI Harness, Orchestrator, MCP Memory/RAG, Validation Engine & Local Dashboard**
> *by AuronForge · Orbital Core*
>
> Unifique suas assinaturas de IA (**Claude**, **ChatGPT/Codex** e **Gemini/Antigravity**) em um único contexto compartilhado, com roteamento inteligente calibrado por telemetria, subagentes paralelos isolados em Git Worktrees, guardrails de segurança e dashboard visual local.

[![Status](https://img.shields.io/badge/status-Fases%201%20a%204%20Concluídas-00A6E2)](#roadmap)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Python](https://img.shields.io/badge/Python-3.11%2B-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![MCP](https://img.shields.io/badge/Protocol-MCP%20stdio-6E40C9)](https://modelcontextprotocol.io/)
[![Tests](https://img.shields.io/badge/Tests-16%20passing-10B981)](#testes--qualidade)

---

## Por que o Ultron existe?

Quem desenvolve com múltiplas assinaturas de IA enfrenta duas dores recorrentes:
1. **Perda de contexto ao atingir limites de tokens/quota:** começar um projeto em um provedor e precisar migrar manualmente histórico, decisões e arquivos para outro provedor.
2. **Escolha, paralelismo e validação de modelos:** decidir qual modelo usar em cada tarefa, paralelizar trabalho entre assinaturas sem conflitos de arquivo e validar objetivamente a qualidade das entregas.

O **Ultron** resolve essas dores mantendo o estado do projeto em uma **memória externa padronizada via MCP**, acoplada a um **Harness** com roteamento auto-calibrado (**Meta-Harness**), **DLP local**, **RAG híbrido**, **Git Worktrees isoladas**, **Quality Gate em 3 níveis** e **Dashboard Web local**.

---

## Principais Recursos

- **Memória Compartilhada via MCP (`services/memory-rag`):** banco SQLite local (`.ultron/memory.sqlite`) com decisões arquiteturais, tarefas, checkpoints e busca FTS5 expostos como servidor MCP padrão (`stdio`).
- **Handoff Instantâneo (`ultron handoff`):** gera um *Context Pack* enxuto e sanitizado (com decisões, checkpoints e trechos relevantes do RAG) pronto para colar em outro provedor ou copiar com `--copy`.
- **RAG Híbrido Local (`ultron index` / `ultron rag`):** indexa o repositório respeitando `.ultronignore` e combinando busca lexical (**SQLite FTS5 / BM25**) + similaridade vetorial (**Reciprocal Rank Fusion**).
- **Descoberta Dinâmica de Provedores & Modelos (`ultron auth status` / `ultron models`):** lista exclusivamente os modelos disponíveis nos provedores instalados/configurados no ambiente (Claude, ChatGPT/Codex e Gemini, incluindo leitura live de `~/.codex/models_cache.json`).
- **Orquestrador Paralelo & Git Worktrees (`ultron orchestrate`):** resolve DAGs de subtarefas (*fan-out / fan-in*), executa subagentes em paralelo com isolamento de erro por worker e cria `git worktree` isolada para subagentes escritores.
- **Quality Gate em 3 Níveis + Meta-Harness (`ultron validate` / `ultron telemetry` / `ultron calibrate`):** pontuação composta (`0–100`) combinando Nível 1 (determinístico), Nível 2 (consistência com a memória) e Nível 3 (*Cross-Model Judge* entre provedores diferentes), recalibrando automaticamente os pesos do `TaskRouter`.
- **Guardrails de Segurança (5 Pilares):** DLP Secret Scanner (9 regras idênticas em TS e Python), bloqueio de arquivos sensíveis, Hard Deny de comandos destrutivos, contrato de escopo e circuit breakers.
- **Dashboard Web Local (`ultron ui`):** interface visual dark mode fiel ao Brand Kit **Orbital Core (by AuronForge v0.4.0)** em `http://127.0.0.1:4310`, com **Seletor Multi-Repositório** (explorador de pastas + terminais persistentes por workspace), matriz multi-terminal Git Bash real (**Windows ConPTY + `xterm.js`** em `1×1`, `1×2` e `2×2`), **reconexão automática pós-`F5`**, **sidebar redimensionável**, **Broadcast Mode**, **Favoritos**, **Projetos**, menu **Ações rápidas**, **Painel de Economia & Quota Guard Ao Vivo**, **Configurações (4 abas)** e **Documentação interativa** integrada.
- **Modo MCP Standalone Global (`ultron bridge install all`):** registra os 2 servidores MCP (`ultron-memory-rag` + `ultron-meta-harness`) globalmente com `cwd` dinâmico no **Claude CLI (`--scope user`)**, **ChatGPT/Codex CLI** e **Gemini/Antigravity CLI (`agy`)** — funcionando automaticamente em qualquer repositório, mesmo sem abrir a interface web.

---

## Estrutura do Monorepo

```text
Ultron/
├── apps/
│   └── dashboard/           # TypeScript + SPA — Dashboard Web local (API + UI Orbital Core)
├── packages/
│   ├── shared/              # Contratos TypeScript (DAG, Score, Guardrails) e DLP Secret Scanner
│   ├── harness/             # Router, Guardrails, Providers, Models, Runner, Worktrees, Judge, Orchestrator
│   └── cli/                 # CLI principal (`ultron`)
├── services/
│   ├── memory-rag/          # Python — Servidor MCP (stdio) + SQLite FTS5 + RAG Híbrido + DLP
│   └── evaluator-meta/      # Python — Validation & Score Engine (N1/N2) + Telemetria + Calibrator
├── docs/                    # Documentação técnica detalhada
├── .ultronignore            # Regras de exclusão de privacidade para RAG e envio externo
└── package.json             # Workspaces npm (packages/* + apps/*)
```

---

## Pré-requisitos & Configuração de Provedores (OAuth ou Variáveis de Ambiente)

- **Node.js** `>= 22.x`
- **Python** `>= 3.11`
- **Git** `>= 2.30`

Você pode conectar seus provedores por **OAuth (assinatura)** ou por **Variável de Ambiente (API Key)** — nunca armazenamos tokens no código:

| Provedor | Via OAuth (Assinatura) | Variável de Ambiente (API Key) | Variável de Modelo (opcional) |
| :--- | :--- | :--- | :--- |
| **Claude (Anthropic)** | `claude` (`ultron auth login claude`) | `ANTHROPIC_API_KEY` | `ULTRON_CLAUDE_MODEL` |
| **ChatGPT / Codex (OpenAI)** | `codex` (`ultron auth login codex`) | `OPENAI_API_KEY` | `ULTRON_CODEX_MODEL` |
| **Gemini (Google / Antigravity)** | `agy` (`ultron auth login gemini`) | `GEMINI_API_KEY` *(ou `GOOGLE_API_KEY`)* | `ULTRON_GEMINI_MODEL` |

Para ver o status atual, as variáveis faltantes ou abrir o assistente interativo:
```powershell
ultron.cmd auth status   # Status OAuth + Variáveis de Ambiente
ultron.cmd auth env      # Guia completo das variáveis e comandos PowerShell/setx
ultron.cmd auth setup    # Assistente interativo de configuração
```

---

## Instalação & Quickstart (Windows PowerShell)

```powershell
# 1. Instalar dependências (use --use-system-ca se houver proxy/CA corporativa no Windows)
$env:NODE_OPTIONS = '--use-system-ca'
npm.cmd install

# 2. Compilar todos os pacotes TypeScript (shared, harness, dashboard e cli)
npm.cmd run build

# 3. Verificar as CLIs oficiais detectadas e os modelos disponíveis
node packages/cli/dist/bin.js auth status
node packages/cli/dist/bin.js models

# 4. Inicializar memória local e indexar o repositório no RAG híbrido
node packages/cli/dist/bin.js init --name "Ultron" --desc "Orquestrador multi-provedor de IA"
node packages/cli/dist/bin.js index

# 5. (Opcional) Instalar o comando global `ultron` para usar de qualquer pasta
npm.cmd link --workspace=@ultron/cli

# 6. Subir o Dashboard Web local em http://127.0.0.1:4310
ultron.cmd ui
```

### Modo Conversacional Direto (com perguntas de clarificação)

```powershell
# Basta passar sua instrução direto — o Ultron faz perguntas curtas se faltarem detalhes!
ultron.cmd "Crie uma mensagem de natal para a minha esposa"

# Dentro da conversa interativa, você pode trocar de provedor sem perder contexto:
#   /trocar claude | codex | gemini
#   /modelo gpt-6.2-sol
#   /sair
```

### Comandos essenciais do dia a dia

```powershell
# Recomendar o melhor provedor/modelo (já calibrado pelo Meta-Harness)
node packages/cli/dist/bin.js route "desenhar arquitetura de filas com retry"

# Executar tarefa com roteamento, fallback automático, seleção de modelo e validação
node packages/cli/dist/bin.js run "revisar testes unitarios" --provider codex --model gpt-6.2-sol --fallback --validate --cmd "npm.cmd test"

# Salvar checkpoint e gerar Context Pack sanitizado para outro provedor (copia para clipboard)
node packages/cli/dist/bin.js checkpoint "Fase 4 entregue" --provider claude --next "Testar dashboard"
node packages/cli/dist/bin.js handoff --to gemini --task "Revisar endpoints do dashboard" --copy

# Executar subagentes em paralelo via DAG (demo ou plano JSON customizado com Cross-Model Judge N3)
node packages/cli/dist/bin.js orchestrate --demo
node packages/cli/dist/bin.js orchestrate --plan meu-dag.json --judge --max-parallel 3

# Consultar telemetria, calibração do Meta-Harness e configuração MCP
node packages/cli/dist/bin.js telemetry
node packages/cli/dist/bin.js calibrate
node packages/cli/dist/bin.js mcp-config
```

---

## Testes & Qualidade

```powershell
# Testes unitários TypeScript (@ultron/shared + @ultron/harness — 10 testes)
npm.cmd test

# Testes unitários Python — Servidor MCP & RAG Híbrido (3 testes)
python -m unittest discover -s services/memory-rag/tests -t services/memory-rag -v

# Testes unitários Python — Validation Engine & Meta-Harness Calibrator (3 testes)
python -m unittest discover -s services/evaluator-meta/tests -t services/evaluator-meta -v
```

---

## Documentação Completa

| Documento | Conteúdo |
| :--- | :--- |
| [docs/usage-guide.md](./docs/usage-guide.md) | **Guia Prático de Uso:** fluxos do dia a dia na Web, CLI, `ultron claude`, Favoritos, Projetos e Handoff. |
| [docs/mcp-standalone.md](./docs/mcp-standalone.md) | **Usando Apenas os MCPs (sem Interface Web):** instalação automática/manual para Claude, Codex, Gemini (`agy`) e IDEs. |
| [docs/architecture.md](./docs/architecture.md) | Arquitetura poliglota, diagramas Mermaid, protocolo MCP, RAG híbrido e Quality Gate. |
| [docs/guardrails.md](./docs/guardrails.md) | Os 5 pilares de guardrails, modos de autonomia, DLP e circuit breakers. |
| [docs/cli-reference.md](./docs/cli-reference.md) | Referência completa de todos os comandos da CLI `ultron`, flags e exemplos. |
| [docs/dashboard.md](./docs/dashboard.md) | Guia do Dashboard Web (`ultron ui`), endpoints REST e tokens do Brand Kit Orbital Core. |
| [docs/roadmap.md](./docs/roadmap.md) | Status das Fases 1–4 concluídas e backlog da Fase 5. |

---

## Roadmap

- [x] **Fase 1:** Monorepo poliglota, MCP Server de Memória (SQLite + FTS5 + DLP), Router, Guardrails, detecção das 3 CLIs (`claude`, `codex`, `agy`) e CLI `ultron`.
- [x] **Fase 2:** RAG Híbrido local (FTS5 + TF-IDF RRF), Validation & Score Engine (N1/N2) com telemetria e `ProviderRunner` com fallback de quota e `--model`.
- [x] **Fase 3:** Orquestrador paralelo com DAG de subtarefas (*fan-out / fan-in*), isolamento em `git worktree`, Cross-Model Judge (N3), descoberta dinâmica de modelos (`ultron models`) e calibração automática do Router pelo Meta-Harness.
- [x] **Fase 4:** Dashboard Web local (`apps/dashboard` + `ultron ui`) fiel ao Brand Kit **Orbital Core (by AuronForge v0.4.0)** com matriz ConPTY real (`1×1`, `1×2`, `2×2`), reconexão pós-`F5`, Broadcast Mode, Seletor Multi-Repositório, Favoritos/Projetos, Painel de Economia & Quota Guard Ao Vivo, Bridge MCP global (`Claude` · `Codex` · `agy`) e Documentação interativa.
- [ ] **Fase 5 *(Backlog Futuro)*:** Modo Conversacional Adaptativo (auto-detecção de ambiguidade), Auto-Planner (geração automática de DAG + merge visual de worktrees), RAG com AST/embeddings densos e empacotamento desktop/PWA.
