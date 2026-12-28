# Roadmap do Ultron (`by AuronForge · Orbital Core`)

Este documento resume o que já está disponível na **`v1.0.0`** e as funcionalidades que estamos planejando para as próximas versões.

---

## Disponível na `v1.0.0`

- [x] **Multi-Provider AI Harness (`Claude`, `ChatGPT/Codex`, `Gemini/Antigravity`):** autenticação via OAuth ou Variáveis de Ambiente (`ultron auth`), listagem dinâmica de modelos (`ultron models`) e fallback automático de quota.
- [x] **Dual MCP Servers Globais (`cwd` dinâmico):** `ultron-memory-rag` + `ultron-meta-harness` (Python stdlib zero-dependency) instalados em 1 comando (`ultron bridge install all`) para Claude (`--scope user`), Codex e Antigravity (`agy`), além do launcher econômico `ultron claude`.
- [x] **Memória Multi-Dia & RAG Híbrido:** SQLite + FTS5 (BM25) + vetores TF-IDF (RRF), compactação híbrida anti-*context rot*, Favoritos, Projetos e **DLP Secret Scanner** (9 regras em TS e Python).
- [x] **Orquestrador Paralelo & Quality Gate (N1 + N2 + N3):** DAG (*fan-out / fan-in*), isolamento em `git worktree`, Cross-Model Judge, calibração automática do `TaskRouter` e **Modo Conversacional Adaptativo (`interactionStyle = "auto"`)**.
- [x] **Dashboard Web Local (`ultron ui` · Orbital Core):** Matriz Multi-Terminal ConPTY real (`1×1`, `1×2`, `2×2`), reconexão pós-`F5`, sidebar redimensionável, Broadcast Mode, **Seletor Multi-Repositório**, **Painel de Economia & Quota Guard Ao Vivo** (Handoff em 1 clique), Configurações (4 abas) e Documentação dedicada (`/docs`).

---

## Planejado para as Próximas Versões

- [ ] **Auto-Planner + Merge Visual de Git Worktrees:** descrever um objetivo grande em linguagem natural → Ultron gera o plano DAG automaticamente, executa Claude/Codex/Gemini em paralelo em worktrees isoladas, exibe progresso/scores ao vivo e oferece revisão de diff + botão **Aplicar Merge**.
- [ ] **Modo App Desktop / Segundo Plano (PWA + `ultron ui --daemon`):** manifest PWA instalável no Chrome/Edge (janela própria sem barras do navegador + ícone Orbital Core) e execução em segundo plano sem manter um terminal aberto.
- [ ] **Snippets & Macros de Comandos Personalizados:** comandos favoritos configuráveis por workspace ou globais (ex.: `npm run dev`, `docker compose up`, `ultron claude "revisar PR"`) no menu `⚡ Ações rápidas`.
- [ ] **RAG Semântico com AST Chunking:** chunking ciente de sintaxe (funções, classes e interfaces em TS/JS/Python) aumentando a precisão do `search_codebase_rag` e reduzindo tokens gastos.
- [ ] **Embeddings Densos Locais (Opcional):** suporte plugável a embeddings locais (ex.: Ollama / ONNX) mantendo o fallback zero-dependency atual como padrão.
- [ ] **Analytics de Telemetria & Economia:** gráficos de evolução de score por provedor/categoria e histórico de economia de tokens.
- [ ] **Memória Cross-Repo (Knowledge Base Global):** compartilhar padrões arquiteturais e decisões globais entre múltiplos repositórios.
- [ ] **Empacotamento Desktop Nativo (Tauri / Electron):** instalador único Windows/macOS/Linux com ícone na bandeja do sistema (*system tray*) e auto-update.
- [ ] **Provedores Customizados & LLMs Locais:** suporte a **Ollama**, **LM Studio** e endpoints OpenAI-compatible como fallback offline de custo zero.
- [ ] **Sistema de Plugins, Playbooks & Backup de Memória:** empacotar fluxos recorrentes reutilizáveis e importar/exportar sessões, decisões e projetos em Markdown/JSON.
