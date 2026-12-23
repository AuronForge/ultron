# Arquitetura do Ultron

Este documento detalha o desenho arquitetural do **Ultron**, suas fronteiras modulares, contratos de comunicação e decisões técnicas.

---

## 1. Visão Geral (Arquitetura Modular Poliglota)

O Ultron adota uma arquitetura **poliglota orientada a contratos** onde cada tecnologia atua no domínio em que entrega maior maturidade de mercado:

- **TypeScript / Node.js (`packages/`):** CLI, Harness de orquestração, roteamento, guardrails, gerenciamento de processos/streams e adaptadores de CLIs/APIs. Compartilha contratos nativamente com a futura interface Web/Desktop.
- **Python (`services/`):** Servidor MCP de Memória & RAG Híbrido (`memory-rag`) e Motor de Validação & Score + Meta-Harness (`evaluator-meta`), aproveitando o ecossistema Python para processamento textual, avaliação e análise de telemetria.

```mermaid
flowchart TD
    USER["Usuário (Terminal / Futura UI Desktop)"] --> CLI["packages/cli (ultron)"]
    CLI --> HARNESS

    subgraph HARNESS ["packages/harness (TypeScript)"]
        ROUTER["TaskRouter"]
        GUARD["GuardrailsEngine + DLP"]
        RUNNER["ProviderRunner (Fallback de Quota)"]
        MCP_CLI["McpMemoryClient"]
        EVAL_CLI["EvaluatorClient"]
    end

    RUNNER --> CLAUDE["Claude CLI (claude)"]
    RUNNER --> CODEX["Codex CLI (codex)"]
    RUNNER --> AGY["Antigravity CLI (agy / gemini)"]

    MCP_CLI -- "JSON-RPC 2.0 / MCP (stdio)" --> MEM["services/memory-rag (Python)"]
    CLAUDE -. "MCP" .-> MEM
    CODEX -. "MCP" .-> MEM
    AGY -. "MCP" .-> MEM

    EVAL_CLI -- "JSON (stdio)" --> EVAL["services/evaluator-meta (Python)"]
    EVAL --> TELEMETRY[(".ultron/telemetry.sqlite")]
    MEM --> DB[(".ultron/memory.sqlite")]
```

---

## 2. Módulos e Contratos

### `packages/shared` (`@ultron/shared`)
Fonte única dos tipos e utilitários transversais:
- `types.ts`: `ProviderId`, `AutonomyMode`, `TaskCategory`, `GuardrailConfig`, `RouteRecommendation`, `ProjectMemory`, `ContextPack`, `ValidationScore` e `TelemetryEvent`.
- `dlp.ts`: scanner local de segredos (`redactSecrets`) e validador de caminhos sensíveis (`isSensitiveFilePath`).

### `packages/harness` (`@ultron/harness`)
Núcleo operacional em TypeScript:
- **`TaskRouter` (`router.ts`):** classifica a tarefa em categorias (`architecture`, `implementation`, `debugging`, `refactoring`, `testing`, `code-review`, `documentation`, `large-context`, `general`) e ordena os provedores com justificativa transparente e suporte a exclusão/fallback.
- **`GuardrailsEngine` (`guardrails.ts`):** aplica os 5 pilares de segurança antes da execução de comandos, escritas em arquivos, envios externos e merges.
- **`providers.ts`:** resolve executáveis das CLIs oficiais com compatibilidade Windows (`.exe`/`.cmd` para evitar bloqueios de `ExecutionPolicy` do PowerShell e caminhos conhecidos como `%LOCALAPPDATA%\agy\bin\agy.exe`).
- **`ProviderRunner` (`runner.ts`):** executa prompts não-interativos nas CLIs com sanitização DLP prévia e detecção automática de erros de quota/rate-limit.
- **`McpMemoryClient` (`memory-client.ts`):** cliente JSON-RPC 2.0 sobre `stdio` que se comunica diretamente com o servidor MCP Python.
- **`EvaluatorClient` (`evaluator-client.ts`):** ponte estruturada para invocar o motor de validação e score em Python.

### `services/memory-rag` (Python — MCP Server)
Expõe a memória viva do projeto e o índice RAG via protocolo **MCP (JSON-RPC 2.0 sobre `stdio`)**, sem dependências externas obrigatórias:
- **Persistência:** `.ultron/memory.sqlite` com tabelas `project_meta`, `decisions`, `tasks`, `checkpoints`, `code_chunks` e tabelas virtuais **FTS5** (`memory_fts` e `code_chunks_fts`).
- **RAG Híbrido (`rag.py`):**
  1. Varre o repositório respeitando `.ultronignore` e aplicando DLP em todos os arquivos.
  2. Divide arquivos em chunks com sobreposição de linhas.
  3. Na consulta, combina **BM25 (SQLite FTS5)** + **similaridade cosseno TF-IDF** via **Reciprocal Rank Fusion (RRF)**.
- **Tools MCP expostas:** `get_project_context`, `log_decision`, `upsert_task`, `save_checkpoint`, `search_memory`, `prepare_handoff`, `index_codebase` e `search_codebase_rag`.

### `services/evaluator-meta` (Python — Quality Gate & Meta-Harness)
Calcula o **Validation Score (0–100)** em cascata e registra telemetria em `.ultron/telemetry.sqlite`:
- **Nível 1 (Determinístico — 50% / 67% sem N3):** valida comandos de build/lint/testes, bloqueio de arquivos sensíveis e contrato de escopo via `git status`. Falha crítica em N1 impede aprovação automática.
- **Nível 2 (Consistência — 25% / 33% sem N3):** verifica aderência da resposta à tarefa original e às decisões arquiteturais salvas no SQLite.
- **Nível 3 (Cross-Model Judge — 25%, Fase 3):** auditoria por um provedor diferente do autor para evitar *self-preference bias*.

---

## 3. Evolução para Paralelismo (Fase 3)

Na Fase 3, o `packages/harness` incorporará o **Lead Orchestrator** com:
- Decomposição em **DAG de subtarefas** (*fan-out / fan-in*).
- Isolamento obrigatório de subagentes escritores em **`git worktree`** temporárias.
- Merge controlado após aprovação no **Quality Gate** (respeitando o modo `safe`, `assisted` ou `autonomous`).
- Recalibração automática dos pesos do `TaskRouter` a partir dos eventos de `.ultron/telemetry.sqlite`.
