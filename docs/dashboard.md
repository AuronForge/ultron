# Ultron Dashboard (`apps/dashboard` · `ultron ui`)

O **Ultron Dashboard** é a interface Web local da **Fase 4**, construída sobre a identidade visual **Orbital Core (by AuronForge v0.4.0)** e conectada diretamente ao núcleo `@ultron/harness`, `services/memory-rag` e `services/evaluator-meta`.

---

## Como Iniciar

```powershell
# Porta padrão (http://127.0.0.1:4310)
node packages/cli/dist/bin.js ui

# Porta customizada ou outro diretório de projeto
node packages/cli/dist/bin.js ui --port 4320 --project D:\caminho\do\projeto
```

---

## Mapa da Interface

1. **Topbar:**
   - Logo **Orbital Core** + nome do workspace/projeto atual.
   - **Busca Global (`Ctrl+K`):** consulta simultaneamente a Memória MCP (SQLite FTS5) e o índice **RAG Híbrido**.
   - **Seletor de Autonomia:** `safe | assisted | auto`.
   - **Badge de Provedores:** exibe quantas CLIs oficiais estão ativas no ambiente.
2. **Sidebar Esquerda:**
   - Navegação entre as visões: **Workspace**, **Orquestração (DAG)**, **Memória & RAG (MCP)**, **Quality Gate & Scores** e **Meta-Harness**.
   - **Provedores & Saúde:** cards dinâmicos com modelo ativo e score médio da telemetria.
   - **Checkpoints Recentes:** últimos checkpoints registrados em `.ultron/memory.sqlite`.
3. **Painel Central:**
   - **Grafo Visual de Orquestração Paralela:** `Context Pack (Memória MCP + RAG + DLP)` → subagentes paralelos (`Claude`, `Codex`, `Gemini`) → `Quality Gate`.
   - **Linha do Tempo (`Audit Trail ON`):** histórico recente de execuções, validações e fallbacks.
   - **Prompt Bar:** execução direta com `Auto-Route`, seletor dinâmico de **`--model`**, toggle `Parallel`, botão **`Simular Rota`** e **`Enviar ↵`**.
4. **Inspector Direito (`Quality Gate | Memória MCP | Diffs`):**
   - Score composto de 3 níveis (`N1`, `N2`, `N3`), checklist dos 5 pilares de guardrails, insight de calibração do **Meta-Harness** e botão de 1 clique **`Copiar Handoff Pack (Markdown)`**.

---

## API REST Local (`apps/dashboard/src/server.ts`)

| Endpoint | Método | Descrição |
| :--- | :---: | :--- |
| `/api/overview` | `GET` | Retorna estado consolidado: projeto, Git, provedores, modelos, memória MCP, telemetria, calibração e guardrails. |
| `/api/route` | `POST` | Classifica a tarefa e retorna recomendação do `TaskRouter` (calibrado pelo Meta-Harness). |
| `/api/handoff` | `POST` | Gera *Context Pack* sanitizado (DLP + RAG) pronto para copiar. |
| `/api/rag/index` | `POST` | Dispara reindexação completa do repositório no motor RAG híbrido. |
| `/api/rag/search` | `POST` | Executa busca combinada na Memória MCP e no índice RAG híbrido. |
| `/api/validate` | `POST` | Executa o Quality Gate (N1 + N2) e registra telemetria. |
| `/api/run` | `POST` | Executa tarefa única (com `--model` opcional) ou orquestração paralela via `LeadOrchestrator`. |

---

## Design Tokens (AuronForge Brand Kit)

- **Superfícies:** `--ink: #101419`, `--surface: #171E26`, `--paper: #F5F6F8`
- **Ações & Marca:** `--petrol: #0B3A50`, `--action: #006B95`, `--primary: #00A6E2`, `--accent: #71D1F6`, `--endorse: #FFC400`
- **Quality Gate Semântico:** `--pass: #10B981`, `--warn: #F59E0B`, `--fail: #EF4444`
- **Tipografia:** `Inter` (UI / títulos) + `JetBrains Mono` (scores, branches, logs e código)
