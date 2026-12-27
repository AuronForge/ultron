# Roadmap do Ultron (`by AuronForge · Orbital Core`)

Este documento apresenta o histórico de entregas consolidadas e o plano de evolução do **Ultron** — da fundação do MVP até a versão `v1.0`.

```mermaid
flowchart LR
  V1["v0.1–v0.3 · Fundação & Orquestração\n(MCP Memory, RAG, Worktrees, Quality Gate)\n✓ Concluído"]
  V4["v0.4 · Dashboard & CLI TUI\n(Orbital Core, Sessões Multi-Dia, OAuth/Env)\n✓ Concluído"]
  V5["v0.5 · Experiência Pro & MCP Global\n(ConPTY Matrix, Multi-Repo, Quota Guard, Auto)\n✓ Concluído na develop"]
  V6["v0.6 · Autonomia & Desktop\n(Auto-Planner, Merge Visual, PWA, Macros)\n◉ Próximo Ciclo"]
  V7["v0.7 · Inteligência Semântica\n(AST RAG, Embeddings Locais, Analytics)\n○ Planejado"]
  V10["v1.0 · Ecossistema & Produção\n(App Nativo, Plugins, LLMs Locais)\n○ Visão"]

  V1 --> V4 --> V5 --> V6 --> V7 --> V10
```

---

## Entregas Concluídas (`v0.1` → `v0.5`)

### Fase 1 — Fundação & MVP (`v0.1`) · *Concluída*
- [x] Monorepo poliglota (`TypeScript` + `Python`) com `@ultron/shared`, `@ultron/harness`, `@ultron/cli`, `services/memory-rag` e `services/evaluator-meta`.
- [x] **DLP Secret Scanner** (9 regras idênticas em TypeScript e Python) + proteção de arquivos sensíveis (`.env`, `*.key`, `*.pem`).
- [x] **Servidor MCP `ultron-memory-rag`** (JSON-RPC 2.0 sobre `stdio`, SQLite + FTS5) com decisões, tarefas, checkpoints e *Context Packs* sanitizados.
- [x] Detecção e integração das 3 CLIs oficiais do MVP: **Claude (`claude`)**, **ChatGPT/Codex (`codex`)** e **Gemini/Antigravity (`agy`)**.

### Fase 2 — RAG Híbrido, Quality Gate & Runner (`v0.2`) · *Concluída*
- [x] **RAG Híbrido local** (`ultron index` / `ultron rag`): SQLite FTS5 (BM25) + vetores TF-IDF com *Reciprocal Rank Fusion* respeitando `.ultronignore` e DLP.
- [x] **Validation & Score Engine (N1 + N2)** com gravação de telemetria em `.ultron/telemetry.sqlite`.
- [x] **ProviderRunner** com `--model`, listagem dinâmica de modelos disponíveis (`ultron models`) e fallback automático de quota (`ultron run`).

### Fase 3 — Orquestrador Paralelo, Git Worktrees & Meta-Harness (`v0.3`) · *Concluída*
- [x] **Lead Orchestrator (DAG):** execução paralela de subtarefas (*fan-out / fan-in*) com isolamento em `git worktree`.
- [x] **Cross-Model Judge (N3):** revisão cruzada entre provedores diferentes em entregas críticas (`--judge`).
- [x] **Meta-Harness Calibrator (`ultron calibrate`):** recalibração automática dos pesos do `TaskRouter` por categoria usando histórico real de scores.

### Fase 4 — Dashboard Web, CLI TUI & Sessões Multi-Dia (`v0.4`) · *Concluída*
- [x] **Ultron Dashboard Web (`ultron ui`):** identidade visual **Orbital Core (by AuronForge)** em `http://127.0.0.1:4310`.
- [x] **CLI TUI estilo Devin/Claude CLI** (`ultron` / `ultron tui`) + modo interativo com confirmação de saída (`Ctrl+C` x2).
- [x] **Sessões Persistentes Multi-Dia** com auto-save, busca FTS5 e **compactação híbrida** anti-*context rot* (`ultron sessions`, `ultron resume`, `ultron rm-session`).
- [x] **Gestão de Provedores (OAuth + Env Vars):** setup seguro sem credenciais no código (`ultron auth status|env|login|setup`).

### Fase 5 — Experiência Pro, Multi-Repositório & MCP Global (`v0.5`) · *Concluída na `develop`*
- [x] **Matriz Multi-Terminal ConPTY Real (`node-pty` + WebSocket + `xterm.js` + Git Bash):** layouts `1×1`, `1×2`, `2×2` com ícones SVG, auto-abas, renomeação inline e modal de confirmação ao fechar.
- [x] **Reconexão automática pós-`F5`**, **sidebar esquerda redimensionável** (`220px`–`560px`) e **Broadcast Mode** (`📡 Broadcast: OFF/ON`).
- [x] **Dual MCP Servers globais com `cwd` dinâmico:** `ultron-memory-rag` + `ultron-meta-harness` registrados globalmente no **Claude (`--scope user`)**, **Codex** e **Antigravity (`agy`)** via `ultron bridge install all`, além do launcher econômico `ultron claude`.
- [x] **Seletor Multi-Repositório (Workspaces Reais do Disco):** alternância entre projetos reais com explorador visual de pastas, memória isolada por repo e terminais preservados em segundo plano.
- [x] **Painel de Economia de Tokens & Quota Guard Ao Vivo (Modo Assistido):** ledger em SQLite, scanner ANSI-stripped no ConPTY (zero falsos positivos), push via WebSocket e **Handoff em 1 clique**.
- [x] **UX & Documentação:** layout 2 colunas limpo, **Favoritos**, **Projetos**, menu **Ações rápidas**, modal **Configurações (4 abas)**, **Documentação interativa** na web e guias Markdown (`usage-guide.md`, `mcp-standalone.md`, `dashboard.md`).
- [x] **Modo Conversacional Adaptativo (`interactionStyle = "auto"`):** analisador zero-token (<1 ms) que escolhe automaticamente entre `direct` e `conversational`.

---

## Próximos Ciclos (Backlog Priorizado)

### Ciclo `v0.6` — Orquestração Autônoma & Experiência Desktop *(Próximo)*

| Prioridade | Funcionalidade | Valor Entregue |
| :---: | :--- | :--- |
| **P0** | **Auto-Planner + Merge Visual de Git Worktrees** | Descrever um objetivo grande em linguagem natural → Ultron gera o DAG automaticamente, executa Claude/Codex/Gemini em paralelo em worktrees isoladas, exibe progresso/scores ao vivo e oferece revisão de diff + botão **Aplicar Merge**. |
| **P1** | **Modo App Desktop / Segundo Plano (PWA + `--daemon`)** | Manifest PWA instalável no Chrome/Edge (janela própria sem barras do navegador + ícone Orbital Core) + comando `ultron ui --daemon` para rodar em background sem manter PowerShell aberto. |
| **P1** | **Snippets & Macros de Comandos Personalizados** | Comandos favoritos configuráveis por workspace ou globais (ex.: `npm run dev`, `docker compose up`, `ultron claude "revisar PR"`) integrados ao menu `⚡ Ações rápidas` e acionáveis por atalho. |

### Ciclo `v0.7` — Inteligência Semântica & Observabilidade *(Planejado)*

| Prioridade | Funcionalidade | Valor Entregue |
| :---: | :--- | :--- |
| **P1** | **RAG Semântico com AST Chunking** | Chunking ciente de sintaxe (funções, classes e interfaces em TS/JS/Python) no lugar de janelas fixas de texto, aumentando a precisão do `search_codebase_rag` e reduzindo tokens gastos. |
| **P2** | **Embeddings Densos Locais (Opcional)** | Suporte plugável a embeddings locais (ex.: Ollama / ONNX) mantendo o fallback zero-dependency atual como padrão. |
| **P2** | **Analytics de Telemetria & Economia** | Gráficos de evolução de score por provedor/categoria, histórico de economia de tokens por semana e comparação de performance entre modelos. |
| **P2** | **Memória Cross-Repo (Knowledge Base Global)** | Compartilhar padrões arquiteturais e decisões globais entre múltiplos repositórios (ex.: padrões da equipe aplicados automaticamente em novos projetos). |

### Ciclo `v1.0` — Ecossistema & Produção *(Visão)*
- [ ] **Empacotamento Desktop Nativo (Tauri / Electron):** instalador único Windows/macOS/Linux com ícone na bandeja do sistema (*system tray*) e auto-update.
- [ ] **Provedores Customizados & LLMs Locais:** suporte a **Ollama**, **LM Studio** e endpoints OpenAI-compatible como fallback offline de custo zero.
- [ ] **Sistema de Plugins & Playbooks:** empacotar fluxos recorrentes (ex.: *Code Review PR*, *Migração de Stack*, *Auditoria de Segurança*) como playbooks reutilizáveis no Ultron.
- [ ] **Exportação & Backup de Memória:** importar/exportar sessões, decisões e projetos em Markdown/JSON para portabilidade total.
