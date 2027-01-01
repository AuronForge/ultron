# Changelog

Todas as mudanças notáveis do **Ultron** serão documentadas neste arquivo.

O formato segue [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/) e o versionamento segue estritamente **Semantic Versioning 2.0.0 (SemVer)**.

---

## [Unreleased]

### Added
- **Observabilidade completa (`packages/harness/src/observability.ts`, `packages/cli`, `apps/dashboard`):**
  - Logs estruturados JSONL (`.ultron/logs/ultron.jsonl`) com sanitização DLP automática e rotação de arquivos (5 MB).
  - Tracing local W3C (`traceId` / `spanId` em `.ultron/logs/traces.jsonl`) por turno, provedor e chamada MCP, com exportação opcional **OpenTelemetry OTLP/HTTP** (`OTEL_EXPORTER_OTLP_ENDPOINT`, zero dependências).
  - Métricas de latência (`p50` / `p95`), taxa de erro/fallback/timeout e exposição no formato **Prometheus (`GET /metrics`)**, endpoint `GET /api/observability`, rota Web **`/settings/observability`** e comandos CLI **`/health`**, **`/logs`** e **`/trace`**.
- **Resiliência (`packages/harness/src/resilience.ts`, `runner.ts`, `mcp-hub.ts`):**
  - **Circuit Breaker persistente (`CLOSED` / `OPEN` / `HALF_OPEN`)** por provedor (`provider:claude|codex|gemini`) e por servidor MCP (`mcp:<nome>`), compartilhado em `.ultron/resilience.json`, com reset via `/health reset` ou Web UI (`POST /api/resilience/reset`).
  - **Retry com Exponential Backoff + Jitter** para erros transitórios (rede, 5xx, `EPERM`/`EBUSY`) diferenciando erros permanentes (quota/auth).
  - **Process Watchdog & Graceful Shutdown:** rastreamento de processos filhos ativos e arquivos temporários com encerramento limpo em `SIGTERM`/`exit`.

### Added
- **Medidor de janela de contexto & orçamento por provedor (`/budget`) no canto inferior direito (`packages/shared`, `packages/harness`, `packages/cli`):**
  - Modo padrão **`context`** exibindo o uso da sessão frente à janela de contexto do modelo ativo (`ctx 18.4k/200k 9% █░░░░░░░` — Claude `200k`, Codex `256k`/`400k`, Gemini `1M`) com cores semânticas (ciano/verde `<60%`, dourado `60%–84%`, vermelho `≥85%`).
  - Orçamento configurável por provedor (`claude`, `codex`, `gemini`) com alternância de modo via **`/budget mode <context|budget|both>`**, **`/budget [prov] <valor>`** e **`/budget reset [prov|all]`**, capturando `usageTokens` reais do `stream-json` (Claude e Gemini).
- **Painel `/models` estilo Devin com preços e comparativo de custo (`packages/shared`, `packages/harness`, `packages/cli`):** exibe preços de entrada/saída por 1M tokens (`$in / $out`), barra colorida com ponto posicionado de custo relativo e comparativo percentual (`mais barato` / `mais caro`) frente ao modelo selecionado.
- **Streaming ao vivo de tool calls do Gemini / Antigravity (`packages/harness/src/runner.ts`):** `agy.exe --output-format stream-json` agora exibe em tempo real caminhos de arquivos, comandos e tools MCP executadas (filtrando ruído de `update_steps`/`update_focus`), reiniciando o timer deslizante a cada passo.
- **Comando `/open [n]` (`packages/cli`):** abre no navegador ou Explorer do sistema qualquer URL ou pasta citada na última resposta (além de hyperlinks OSC 8 nativos).
- **Alerta sonoro ao concluir respostas e subagentes (`packages/cli`):** emite sinal sonoro discreto (BEL `\x07` + som nativo de notificação do Windows sem bloquear o terminal) ao finalizar um turno ou subagente em background, com controle via **`/sound [on|off|test]`**.
- **Timeout dinâmico e sensível à atividade (`packages/harness/src/pre-router.ts`, `runner.ts`, `packages/cli/src/tui.ts`):**
  - Calcula automaticamente `idleTimeoutMs` e `maxTimeoutMs` conforme a complexidade da tarefa: simples (`2m idle / 5m max`), intermediárias (`5m idle / 15m max`) e complexas/fases (`7m idle / 25m max`, ex: *"implementar a fase 2"*).
  - Timer deslizante no `ProviderRunner.runAsync`: qualquer saída em `stdout`/`stderr` reinicia o timer de inatividade, evitando matar agentes que estão trabalhando ativamente em tarefas longas.
  - Novo comando `/timeout <minutos|auto>` na TUI para ajuste manual quando desejado.
- **Quebra de linha nativa (`Shift+Enter`), Bracketed Paste e Hyperlinks OSC 8 (`packages/cli`):**
  - `Shift+Enter` (via xterm `modifyOtherKeys` + Kitty CSI u) e `Ctrl+J` inserem quebra de linha real (`... `) no Git Bash e Windows Terminal.
  - **Bracketed Paste Mode (`\x1b[?2004h`):** colar textos multi-linha colapsa para `[Pasted #1 · N linhas]` e expande automaticamente ao apertar `Enter`.
  - **Hyperlinks OSC 8 reais** em links Markdown (`https://` e `file:///`) para Ctrl+Clique abrir URLs e pastas corretamente.
- **Esteira CI/CD GitHub Actions (GitFlow 4 ambientes + Quality Gates):**
  - `.github/workflows/ci-dev.yml` (**Desenvolvimento** · `feature/*`, `fix/*`, `docs/*`): Semantic Commits + padrão de branch, DLP Secret Scanner, sincronização de versões, build TS, `lint:js`, Python `compileall` + Ruff e testes unitários TS + Python.
  - `.github/workflows/ci-quality.yml` (**Quality** · `develop`): matriz `ubuntu-latest` + `windows-latest` + **Smoke Test E2E** da CLI e dos 2 servidores MCP via JSON-RPC 2.0.
  - `.github/workflows/ci-staging.yml` (**Homologação** · `release/*`): tudo de Quality + **Strict SemVer & CHANGELOG Guard**, `npm audit --audit-level=high` e empacotamento verificável (`npm pack` + artifact).
  - `.github/workflows/cd-production.yml` (**Produção** · `main` e tags `v*.*.*`): Quality Gate completo multi-SO + **GitHub Release automatizado** com extração de notas do `CHANGELOG.md` e tarballs anexados (sem publish em registry externo).
  - Scripts reutilizáveis em `scripts/ci/` (`check-commits.mjs`, `check-secrets.mjs`, `check-versions.mjs`, `smoke-e2e.mjs`, `extract-release-notes.mjs`), comando local `npm run ci:check` e template de PR em `.github/pull_request_template.md`.

### Fixed
- **`spawn ENAMETOOLONG` em sessões longas no Windows (`packages/harness/src/runner.ts`, `packages/cli/src/tui.ts`):** prompts acima de 20k caracteres para o `agy.exe` agora usam arquivo temporário UTF-8 (removido automaticamente ao encerrar), `spawn()` protegido com `try/catch` e janela compacta de 6 turnos na TUI.
- **Vazamento de códigos ANSI (`1m` / `38;2;...m`) em Markdown (`packages/cli/src/tui-renderer.ts`):** links `[label](url)` agora são resolvidos antes da injeção de ANSI de negrito e código inline.
- **Permissões MCP e escrita no Gemini / Antigravity (`agy.exe`) em modo headless (`packages/harness/src/runner.ts`):** no modo `assisted`, passa `--settings '{"permissions":{"allow":["read_file(*)","write_file(*)","edit_file(*)","run_command(*)","mcp(<servidor>/*)", ...]}}'` para todos os servidores descobertos pelo MCP Hub (`minerva`, `ultron-memory-rag`, `ultron-meta-harness`), eliminando bloqueios headless.

### Documentation
- **Padronização do `README.md`, `LICENSE` (Apache 2.0) e `CONTRIBUTING.md`**, incluindo seção **Equipe de Desenvolvimento**, badges atualizadas, cobertura completa de `/models`, `/budget`, `/timeout`, `/sound`, `/open` e atualização da documentação Web (`/docs`).

---

## [1.2.1] — 2026-12-29

### Documentation
- **Sincronização completa da documentação (`README.md`, `docs/cli-reference.md`, `docs/usage-guide.md`, `/docs` web):** atualizada com todos os recursos da `v1.1.0` e `v1.2.0` (MCP Hub, `ultron mcp list|test|sync|add|remove|call`, pré-decisão Meta-Harness, permissões por `autonomyMode`, TUI estilo Claude Code / Devin CLI, subagentes com navegação `↑`/`↓`, `/menu`, `/status`, `/diff`, `/copy`, `/paste`, `/usage`, `/quota` e rotas SPA `/docs` e `/settings`).

---

## [1.2.0] — 2026-12-29

### Added
- **Subagentes em background & Navegação interativa por setas (`packages/cli`):**
  - Novo comando `/subagent [--provider claude|codex|gemini] <tarefa>` (alias `/spawn`) para disparar subagentes em paralelo sem travar o prompt principal.
  - `/agents` e `/resume` agora abrem **seletor interativo com setas `↑` / `↓` + `Enter` + `Esc`** no terminal TTY para navegar e inspecionar subagentes (em Markdown) ou retomar sessões rapidamente.
- **Histórico persistente de prompts com DLP (`~/.ultron/cli-history.json`):** setas `↑` / `↓` preservam os últimos 200 prompts entre sessões, sanitizados automaticamente contra segredos.
- **Entrada multi-linha no CLI:** suporte a continuação com `\` no final da linha e modo dedicado `/paste` (envio com `/end` ou `/cancel`).
- **Comandos `/usage` e `/quota` na TUI:** exibe economia de tokens, execuções por provedor, alertas ativos do Quota Guard e permite limpar alertas com `/quota clear <provider|all>`.
- **Resumo de tools no rodapé de cada turno:** contabiliza e lista as ferramentas acionadas (ex: `· 3 tool(s) (WebFetch, minerva)`).
- **Polimento estilo Claude Code / Devin CLI (`packages/cli`):**
  - **Resumo automático de alterações Git (`git diff --numstat`)** ao fim de cada turno que modificar arquivos + comando **`/diff`** colorido (`+` verde, `-` vermelho, `@@` ciano).
  - **Título dinâmico da aba/janela do terminal (OSC 0):** alterna entre `✻ Ultron · <PROVEDOR> trabalhando…` e `◆ Ultron · <repo> (<branch>)`.
  - **Comandos `/copy` e `/copy code`:** copia a última resposta completa ou apenas o último bloco de código para a área de transferência.
  - **Menu interativo `/` / `/menu` / `/?`:** seletor categorizado com setas `↑`/`↓` e descrição curta de cada comando.
  - **Painel `/status` (`/doctor`) consolidado:** card visual único com workspace, provedores ativos, MCP Hub, memória SQLite, configuração ativa e saúde do Quota Guard.

### Fixed
- **Duplicação de linha ao colar/editar texto longo no terminal Windows (`packages/cli/src/tui.ts`):** substituído o prompt TrueColor Unicode (`❯`) no `readline` por prompt ASCII padrão 16-cores (`> `) com `crlfDelay: Infinity`, evitando desalinhamento de cursor (`prevRows`) no Windows ConHost (`cmd.exe`) / Git Bash UCRT64 ao apagar linhas quebradas.
- **Alinhamento de tabelas Markdown com células longas (`packages/cli/src/tui-renderer.ts`):** células que excedem a largura da coluna agora quebram em múltiplas linhas alinhadas dentro da tabela sem estourar a borda direita `│`.

---

## [1.1.0] — 2026-12-29

### Added
- **Ultron MCP Hub (`packages/harness/src/mcp-hub.ts`, `packages/cli`):** descoberta automática e cliente MCP unificado (`stdio` + servidores `http`/`sse` já em execução, ex: Minerva/Alexandria) agregando `.mcp.json`, `~/.ultron/mcp.json`, `~/.claude.json`, `~/.codex/config.toml` e `~/.gemini/antigravity/mcp_config.json`, independente do servidor web (`ultron ui`) estar rodando ou não.
  - Novos comandos CLI: `ultron mcp list`, `ultron mcp test [nome]`, `ultron mcp sync [all|claude|codex|gemini] [--name <mcp>]`, `ultron mcp add <nome> (--url <url> | --cmd <bin>)`, `ultron mcp remove <nome>` e `ultron mcp call <srv> <tool> [json]`.
  - TUI atualizada: cabeçalho dinâmico com contagem real de MCPs, `/mcp`, `/mcp test`, `/mcp sync`, `/providers` e `/models`, além de repasse automático via `--mcp-config` (sem duplicar MCPs nativos) e diretiva compacta de contexto para os provedores.
- **Mapeamento de permissões por `autonomyMode` no `ProviderRunner` (`packages/harness/src/runner.ts`):** tradução automática de `safe` / `assisted` / `autonomous` para as flags de permissão do **Claude** (`--permission-mode auto|bypassPermissions` + `--allowedTools` com regras explícitas `mcp__<servidor>__*`), **Codex** (`--skip-git-repo-check`, `--sandbox read-only` / `--approve-for-me` / `--dangerously-bypass-approvals-and-sandbox`) e **Gemini/Antigravity** (`--mode plan|auto` / `--dangerously-skip-permissions`).
- **Pré-decisão Meta-Harness antes da execução (`packages/harness/src/pre-router.ts`):** rodada de pré-decisão escolhendo provedor (pulando alertas ativos do Quota Guard), tier de modelo (`fast`/`balanced`/`flagship`), esforço (`--effort low|medium|high`) e modo (`direct`/`conversational`), com suporte a `/trocar auto`.
- **Concorrência SQLite (`WAL` + `busy_timeout`):** conexões SQLite em `memory-rag` e `evaluator-meta` endurecidas para acesso paralelo seguro entre `ultron ui`, `ultron` CLI e MCPs.
- **Alerta de terminal no Windows (`packages/cli`):** aviso amigável no `stderr` quando `ultron` é executado em PowerShell ou CMD nativo, recomendando o uso do **Git Bash** (sem afetar comandos `--json`, `mcp-config` ou hooks).
- **Rotas SPA dedicadas em tela inteira (`/docs`, `/docs/:section`, `/settings`, `/settings/:tab`):** Documentação e Configurações agora abrem em rotas reais recarregáveis com `F5`, suporte ao botão Voltar do navegador e retorno ao terminal sem derrubar os processos ConPTY.
- **Governança SemVer & Commits:** adicionados `CHANGELOG.md` (Keep a Changelog) e `CONTRIBUTING.md` (Semantic Commits + SemVer 2.0.0 + Git Flow).

### Changed
- **Novo layout do CLI estilo Claude Code / Devin CLI (`packages/cli/src/tui-renderer.ts`, `tui.ts`):**
  - Banner de boas-vindas com emblema pixel-art **Orbital Core**, versão `v1.1.0`, provedor/modelo, modo e resumo do MCP Hub.
  - Spinner animado com cronômetro ao vivo (`✻ CLAUDE (opus) trabalhando… 14.2s`), **streaming ao vivo de tool calls do Claude** (`● WebFetch(...)`, `● minerva · publish_artifact(...)`) via `--output-format stream-json --verbose`, e rodapé de conclusão com **estimativa de tokens e badge `⚡ economia Meta-Harness`**.
  - Respostas com indicador `●` e renderização nativa de Markdown com **syntax highlighting em blocos de código** (TS/JS/Python/JSON/Bash/SQL), **checkboxes (`☑`/`☐`)**, **listas numeradas**, listas `•`, citações `▎` e tabelas Unicode alinhadas (`┌─┬─┐`).
  - **Caixa de input delimitada (bordas superior e inferior)** + **autocomplete com `Tab`** para comandos `/slash` e menções `@arquivo` do workspace, além de cards alinhados com word-wrap ANSI.
- **Catálogo de modelos atualizado (`packages/harness/src/models.ts`):** aliases evergreen oficiais do Claude (`opus`, `sonnet`, `haiku`), modelos ao vivo do Codex (`~/.codex/models_cache.json`) e família Gemini/Antigravity (`agy models`).
- **Menu lateral vertical em Configurações (`/settings`):** substituídas as abas horizontais pelo mesmo menu lateral vertical da página `/docs`.
- **Documentação & README (`README.md`, `docs/mcp-standalone.md`, `docs-view.js`):**
  - Exemplos padronizados em **Git Bash** (sem `.cmd`), com seções completas de Instalação, Uso, Atualização e instalação leve apenas dos MCPs para **Claude**, **ChatGPT/Codex**, **Gemini/Antigravity (`agy`)**, **Cursor** e **VS Code**.
  - Seção **`3. Instalação`** posicionada antes de **`4. Guia de Uso`**, com passo explícito de `git clone` e remoção de caminhos locais hardcoded.
  - **Roadmap (`docs/roadmap.md` e `/docs/roadmap`)** simplificado em *Disponível na `v1.0.0`* e *Planejado para as Próximas Versões* (sem horizontes/datas pré-fixadas).

### Fixed
- **Colisão de comandos `/mode` vs `/models` e `/modelo` na TUI** e adição do comando `/style`.
- **Fallback completo nos 3 provedores e invocação do Gemini (`agy.exe --model`):** corrigido bug de flag `-m` e falso positivo de Quota Guard no help text.
- **Barra de rolagem em `/docs` e `/settings`:** movida da marca de `980px` para a borda direita da tela com estilo escuro fino (`scrollbar-width: thin`).
- **Loading overlay em `/docs*` e `/settings*`:** removido o overlay `"Carregando sessões recentes..."` ao abrir ou recarregar diretamente as rotas de Documentação e Configurações.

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
