# Roadmap do Ultron (`by AuronForge · Orbital Core`)

Este documento acompanha o que já foi entregue na **`v1.0.0`** e as funcionalidades planejadas nos próximos horizontes.

> **Política de Versionamento (SemVer 2.0.0):** os números de versão futuros (`1.x.0`, `1.0.x` ou `2.0.0`) não são pré-fixados no backlog — eles são determinados no momento de cada release conforme o impacto real das entregas (veja [CONTRIBUTING.md](../CONTRIBUTING.md)).

```mermaid
flowchart LR
  NOW["v1.0.0 · Entregue\n(Harness, Dual MCP Global, ConPTY,\nMulti-Repo, Quota Guard, Auto Mode)\n✓ Disponível"]
  NEXT["Próximas · Curto Prazo\n(Auto-Planner + Merge Visual,\nPWA + --daemon, Macros)\n◉ Em Priorização"]
  LATER["Planejadas · Médio Prazo\n(AST RAG, Embeddings Locais,\nAnalytics, Memória Cross-Repo)\n○ Backlog"]
  VISION["Visão · Longo Prazo\n(App Desktop Nativo, LLMs Locais,\nPlugins & Playbooks)\n◇ Exploração"]

  NOW --> NEXT --> LATER --> VISION
```

---

## Entregue (`v1.0.0`) · *Concluído*

- [x] **Multi-Provider AI Harness (`Claude`, `ChatGPT/Codex`, `Gemini/Antigravity`):** autenticação via OAuth ou Variáveis de Ambiente (`ultron auth`), listagem dinâmica de modelos (`ultron models`) e fallback automático de quota.
- [x] **Dual MCP Servers Globais (`cwd` dinâmico):** `ultron-memory-rag` + `ultron-meta-harness` (Python stdlib zero-dependency) instalados em 1 comando (`ultron bridge install all`) para Claude (`--scope user`), Codex e Antigravity (`agy`), além do launcher econômico `ultron claude`.
- [x] **Memória Multi-Dia & RAG Híbrido:** SQLite + FTS5 (BM25) + vetores TF-IDF (RRF), compactação híbrida anti-*context rot*, Favoritos, Projetos e **DLP Secret Scanner** (9 regras em TS e Python).
- [x] **Orquestrador Paralelo & Quality Gate (N1 + N2 + N3):** DAG (*fan-out / fan-in*), isolamento em `git worktree`, Cross-Model Judge, calibração automática do `TaskRouter` e **Modo Conversacional Adaptativo (`interactionStyle = "auto"`)**.
- [x] **Dashboard Web Local (`ultron ui` · Orbital Core):** Matriz Multi-Terminal ConPTY real (`1×1`, `1×2`, `2×2`), reconexão pós-`F5`, sidebar redimensionável, Broadcast Mode, **Seletor Multi-Repositório**, **Painel de Economia & Quota Guard Ao Vivo** (Handoff em 1 clique), Configurações (4 abas) e Documentação dedicada (`/docs`).

---

## Backlog Planejado *(sem versão pré-definida)*

### Próximas — Curto Prazo *(Alta Prioridade)*

| Prioridade | Funcionalidade | Valor Entregue |
| :---: | :--- | :--- |
| **P0** | **Auto-Planner + Merge Visual de Git Worktrees** | Descrever um objetivo grande em linguagem natural → Ultron gera o DAG automaticamente, executa Claude/Codex/Gemini em paralelo em worktrees isoladas, exibe progresso/scores ao vivo e oferece revisão de diff + botão **Aplicar Merge**. |
| **P1** | **Modo App Desktop / Segundo Plano (PWA + `ultron ui --daemon`)** | Manifest PWA instalável no Chrome/Edge (janela própria sem barras do navegador + ícone Orbital Core) + execução em segundo plano sem manter um terminal aberto. |
| **P1** | **Snippets & Macros de Comandos Personalizados** | Comandos favoritos configuráveis por workspace ou globais (ex.: `npm run dev`, `docker compose up`, `ultron claude "revisar PR"`) integrados ao menu `⚡ Ações rápidas` e acionáveis por atalho. |

### Planejadas — Médio Prazo

| Prioridade | Funcionalidade | Valor Entregue |
| :---: | :--- | :--- |
| **P1** | **RAG Semântico com AST Chunking** | Chunking ciente de sintaxe (funções, classes e interfaces em TS/JS/Python) no lugar de janelas fixas de texto, aumentando a precisão do `search_codebase_rag` e reduzindo tokens gastos. |
| **P2** | **Embeddings Densos Locais (Opcional)** | Suporte plugável a embeddings locais (ex.: Ollama / ONNX) mantendo o fallback zero-dependency atual como padrão. |
| **P2** | **Analytics de Telemetria & Economia** | Gráficos de evolução de score por provedor/categoria, histórico de economia de tokens por semana e comparação de performance entre modelos. |
| **P2** | **Memória Cross-Repo (Knowledge Base Global)** | Compartilhar padrões arquiteturais e decisões globais entre múltiplos repositórios (ex.: padrões da equipe aplicados automaticamente em novos projetos). |

### Visão — Longo Prazo *(Exploração)*

- [ ] **Empacotamento Desktop Nativo (Tauri / Electron):** instalador único Windows/macOS/Linux com ícone na bandeja do sistema (*system tray*) e auto-update.
- [ ] **Provedores Customizados & LLMs Locais:** suporte a **Ollama**, **LM Studio** e endpoints OpenAI-compatible como fallback offline de custo zero.
- [ ] **Sistema de Plugins & Playbooks:** empacotar fluxos recorrentes (ex.: *Code Review PR*, *Migração de Stack*, *Auditoria de Segurança*) como playbooks reutilizáveis no Ultron.
- [ ] **Exportação & Backup de Memória:** importar/exportar sessões, decisões e projetos em Markdown/JSON para portabilidade total.
