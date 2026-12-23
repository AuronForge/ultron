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

## Fase 4 — Aplicação Web / Desktop Local *(Futura)*
- [ ] Interface visual local (`apps/desktop`) consumindo o mesmo núcleo (`harness` + `memory-rag` + `evaluator-meta`).
- [ ] Painel em tempo real de subagentes paralelos, diffs de worktrees, histórico de scores e botão de aprovação de merge.
- [ ] Gráficos de desempenho por provedor/modelo (Meta-Harness) e controle visual de quotas.
