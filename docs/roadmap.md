# Roadmap do Ultron

Este documento acompanha a evolução incremental do **Ultron** em 4 fases.

---

## Fase 1 — Fundação & MVP Utilizável *(Concluída)*
- [x] Monorepo poliglota (`TypeScript` + `Python`) estruturado em `D:\workspace\git\projetos\Ultron`.
- [x] `packages/shared`: contratos de domínio e **DLP Secret Scanner**.
- [x] `services/memory-rag`: **Servidor MCP (stdio)** em SQLite + FTS5 com decisões, tarefas, checkpoints e geração de Context Packs sanitizados.
- [x] `packages/harness`: `GuardrailsEngine`, `TaskRouter`, `McpMemoryClient` e detecção Windows-safe das 3 CLIs oficiais (`claude`, `codex`, `agy`/`gemini`).
- [x] `packages/cli`: comandos `init`, `auth status`, `route`, `decision`, `checkpoint`, `handoff`, `search`, `status` e `mcp-config`.
- [x] Documentação padrão de mercado (`README.md` + `docs/`).

---

## Fase 2 — RAG Híbrido + Validation & Score Engine + Runner *(Implementada)*
- [x] Indexador de repositório respeitando `.ultronignore` + DLP (`ultron index`).
- [x] Busca híbrida **FTS5/BM25 + vetores TF-IDF com Reciprocal Rank Fusion** (`ultron rag`) e injeção automática no `handoff`.
- [x] `services/evaluator-meta`: **Quality Gate Nível 1** (build/testes/escopo/arquivos sensíveis) + **Nível 2** (consistência com memória) + telemetria em `.ultron/telemetry.sqlite`.
- [x] `ProviderRunner`: execução real via CLIs oficiais com detecção de quota/rate-limit e fallback (`ultron run` e `ultron validate`).

---

## Fase 3 — Orquestrador Paralelo, Git Worktrees & Meta-Harness *(Implementada)*
- [x] **Lead Orchestrator:** decomposição e execução de tarefas em DAG (*fan-out / fan-in*) com pool paralelo assíncrono (`ultron orchestrate`).
- [x] **Subagent Pool + Git Worktree Isolator:** execução isolada de subagentes escritores em `git worktree` temporárias com merge controlado pelo Quality Gate.
- [x] **Validação Nível 3 (Cross-Model Judge):** revisão cruzada automática entre provedores diferentes em tarefas críticas (`--judge`) ou zona cinzenta (`score 50–79`).
- [x] **Meta-Harness Calibrator:** leitura da telemetria histórica para recalibrar dinamicamente os pesos do `TaskRouter` por categoria (`ultron calibrate`).

---

## Fase 4 — Aplicação Web / Dashboard Local *(Implementada)*
- [x] Interface visual local (`apps/dashboard` + `ultron ui`) consumindo diretamente `@ultron/harness`, `services/memory-rag` e `services/evaluator-meta`.
- [x] Identidade visual oficial **Orbital Core (by AuronForge)** com grafo DAG, linha do tempo de auditoria, Quality Gate em 3 níveis, busca global (`Ctrl+K`), seletor dinâmico de modelos e cópia de Handoff Pack em 1 clique.
- [ ] *(Opcional futuro)* Empacotamento nativo desktop em Tauri/Electron reutilizando o mesmo frontend.
