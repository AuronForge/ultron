# Changelog

Todas as mudanças notáveis do **Ultron** serão documentadas neste arquivo.

O formato segue [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/) e o versionamento segue estritamente **Semantic Versioning 2.0.0 (SemVer)**.

---

## [Unreleased]

---

## [1.0.0] — 2026-12-27

### Added
- **Multi-Provider AI Harness (`Claude`, `ChatGPT/Codex`, `Gemini/Antigravity`):** autenticação via OAuth CLI ou Variáveis de Ambiente (`ultron auth status|env|login|setup`) sem credenciais no código, descoberta dinâmica de modelos (`ultron models`) e fallback automático de quota.
- **Dual MCP Servers Globais (Python stdlib zero-dependency):**
  - `ultron-memory-rag`: memória compartilhada SQLite + FTS5, RAG híbrido (BM25 + TF-IDF RRF), sessões multi-dia com compactação híbrida, Favoritos e Projetos.
  - `ultron-meta-harness`: roteamento calibrado por telemetria, Quality Gate (N1 + N2), `ultron_delegate` e `ultron_usage_report`.
  - Instalação global com `cwd` dinâmico nos 3 provedores via `ultron bridge install all` (`--scope user` no Claude, mais Codex e Antigravity `agy`) e launcher econômico `ultron claude`.
- **Orquestrador Paralelo & Guardrails (5 Pilares):** execução DAG (*fan-out / fan-in*) com isolamento em `git worktree`, Cross-Model Judge (N3), DLP Secret Scanner (9 regras em TS e Python), bloqueio de `.env`/chaves e modos `safe` / `assisted` / `autonomous`.
- **Modo Conversacional Adaptativo (`interactionStyle = "auto"`):** analisador local (<1 ms, zero tokens) que alterna automaticamente entre `direct` e `conversational`.
- **Ultron Dashboard Web (`ultron ui` · Orbital Core by AuronForge):**
  - Matriz Multi-Terminal ConPTY real (`node-pty` + WebSocket + `xterm.js` + Git Bash) em layouts `1×1`, `1×2` e `2×2` com ícones SVG, auto-abas, renomeação inline e modal de confirmação ao fechar.
  - Reconexão automática de processos ConPTY após `F5`, sidebar esquerda redimensionável e **Broadcast Mode**.
  - **Seletor Multi-Repositório** com explorador visual de pastas do disco e preservação de terminais em segundo plano.
  - **Painel de Economia de Tokens & Quota Guard Ao Vivo** com detecção em tempo real no ConPTY (zero falsos positivos) e **Handoff em 1 clique**.
  - Barra lateral focada em **★ Favoritos**, **Projetos** e **Sessões Recentes**, menu **Ações rápidas**, modal **Configurações (4 abas)** e **Documentação interativa (10 seções)**.
- **Documentação & Acompanhamento:** `README.md`, `docs/architecture.md`, `docs/guardrails.md`, `docs/cli-reference.md`, `docs/dashboard.md`, `docs/usage-guide.md`, `docs/mcp-standalone.md`, `docs/roadmap.md` e planilha `docs/ultron-roadmap-tracker.xlsx`.
