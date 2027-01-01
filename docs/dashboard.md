# Ultron Dashboard (`apps/dashboard` · `ultron ui`)

O **Ultron Dashboard** é a interface Web local construída sobre a identidade visual **Orbital Core (by AuronForge v0.4.0)**, conectada diretamente ao núcleo `@ultron/harness`, `services/memory-rag`, `services/evaluator-meta` e terminais reais **Windows ConPTY (`node-pty`) + WebSocket (`ws`) + `xterm.js`**.

---

## Como Iniciar

```powershell
# Porta padrão (http://127.0.0.1:4301)
ultron.cmd ui

# Porta customizada ou outro diretório inicial
ultron.cmd ui --port 4320 --project D:\caminho\do\projeto
```

---

## Mapa da Interface (Layout 2 Colunas Limpo)

1. **Topbar:**
   - Logo **Orbital Core** + **Seletor Multi-Repositório (Workspaces)** mostrando pasta ativa, cor, branch Git e explorador visual de pastas do disco.
   - **Busca Global (`Ctrl + K`):** consulta simultaneamente a Memória MCP (SQLite FTS5) e o índice **RAG Híbrido**.
   - **Pílula de Economia & Quota Guard (`⚡ tok economizados` / `⚠ Quota`):** abre o painel de consumo, economia de tokens e **Handoff em 1 clique**.
   - **Ícone de Documentação (Livro):** documentação interativa pesquisável com 9 seções e blocos copiáveis.
   - **Ícone de Configurações (`⚙`):** modal com 4 abas (*Provedores & Auth*, *Geral & Terminal*, *MCP Bridge* e *Memória, RAG & Meta*), além do seletor de autonomia (`safe | assisted | auto`) e status das IAs ativas.

2. **Barra Lateral Esquerda Redimensionável (`220px`–`560px`, padrão `340px`):**
   - Arraste a divisória vertical para redimensionar (duplo clique volta para `340px`).
   - **`★ FAVORITOS`:** chats fixados com estrela (`★`).
   - **`PROJETOS`:** pastas personalizadas com cor, contador de sessões e filtro (`Todos os chats` ou projeto específico).
   - **`SESSÕES RECENTES`:** sessões multi-dia persistidas no SQLite com renomeação inline (lápis ou duplo clique), favorito, movimentação entre projetos e overlay de carregamento em tela inteira.

3. **Palco Principal (Matriz Multi-Terminal ConPTY):**
   - **Terminais reais Git Bash** (`isTTY === true`): rodam `claude`, `codex`, `agy`, `ultron`, `vim` e `Tab` autocomplete nativamente.
   - **Matriz `1×1`, `1×2`, `2×2`** (botões com ícones SVG) com paginação automática em novas abas acima da capacidade.
   - **Reconexão automática pós-`F5`:** abas, nomes personalizados e processos ConPTY vivos no servidor são restaurados com replay de buffer (64 KB).
   - **Broadcast Mode (`📡 Broadcast: OFF/ON`):** envia a digitação (ou ações rápidas) simultaneamente para todos os terminais visíveis na aba.
   - **Menu `⚡ Ações rápidas ▾`:** dispara `ultron claude`, `orchestrate --demo`, `bridge status`, `auth status`, `models`, `git status`, `compactar` e `clear`.
   - **Quota Guard Ao Vivo (Modo Assistido):** scanner ANSI-stripped no ConPTY detecta limites reais de `claude`, `codex` e `agy` (com zero falsos positivos no Git Bash) e exibe banner flutuante com **Handoff em 1 clique**.

---

## API REST & WebSocket Local (`apps/dashboard/src/server.ts`)

| Endpoint | Método | Descrição |
| :--- | :---: | :--- |
| `/ws/pty?id=&cols=&rows=&cwd=` | `WS` | Stream bidirecional ConPTY (`input`, `resize`, `output`, `exit`, `quota_alert`). |
| `/api/pty/active` | `GET` | Lista IDs dos processos ConPTY vivos no servidor (para reconexão pós-`F5`). |
| `/api/pty/:id` | `DELETE` | Encerra um processo ConPTY específico ao fechar painel/aba. |
| `/api/overview` | `GET` | Estado consolidado do workspace ativo: Git, provedores, modelos, memória, sessões, projetos, economia/quota, telemetria, calibração e config. |
| `/api/workspaces` | `GET` / `POST` | Lista ou adiciona repositórios reais do disco em `~/.ultron/workspaces.json`. |
| `/api/workspaces/select` | `POST` | Alterna o workspace ativo mantendo terminais anteriores vivos em segundo plano. |
| `/api/workspaces/browse` | `GET` | Explorador seguro de subpastas do disco (destacando repositórios Git). |
| `/api/workspaces/:id` | `DELETE` | Remove um workspace da lista (preserva todos os arquivos no disco). |
| `/api/usage` | `GET` | Retorna resumo de consumo estimado, tokens economizados e alertas ativos do Quota Guard. |
| `/api/usage/quota-alert` | `POST` | Sinaliza ou limpa um alerta de quota para `claude`, `codex` ou `gemini`. |
| `/api/usage/handoff-now` | `POST` | Salva checkpoint, gera Context Pack sanitizado (DLP) e retorna o comando do provedor fallback. |
| `/api/sessions` / `/api/sessions/:id` | `GET` / `POST` / `PATCH` / `DELETE` | CRUD de sessões persistentes, renomeação inline, favoritos (`is_favorite`) e projeto (`project_id`). |
| `/api/projects` / `/api/projects/:id` | `GET` / `POST` / `PATCH` / `DELETE` | CRUD de pastas de projetos na barra lateral. |
| `/api/config` | `GET` / `POST` | Lê e persiste preferências do Ultron (`interactionStyle`, `autonomyMode`, `defaultProvider`). |
| `/api/bridge/status` / `/api/bridge/install` | `GET` / `POST` | Verifica ou instala os 2 MCPs em Claude, Codex e Gemini/Antigravity (`agy`). |
| `/api/providers/setup` / `/api/providers/env` | `GET` / `POST` | Guias OAuth/Env Vars e salvamento seguro de variáveis de ambiente do usuário. |
| `/api/rag/index` / `/api/rag/search` | `POST` | Reindexação e busca combinada na Memória MCP + RAG híbrido. |
| `/api/route` / `/api/handoff` / `/api/validate` / `/api/run` | `POST` | Roteamento calibrado, Context Pack DLP, Quality Gate e execução direta/paralela. |

---

## Design Tokens (AuronForge Brand Kit)

- **Superfícies:** `--ink: #101419`, `--surface: #171E26`, `--paper: #F5F6F8`
- **Ações & Marca:** `--petrol: #0B3A50`, `--action: #006B95`, `--primary: #00A6E2`, `--accent: #71D1F6`, `--endorse: #FFC400`
- **Quality Gate Semântico:** `--pass: #10B981`, `--warn: #F59E0B`, `--fail: #EF4444`
- **Tipografia:** `Inter` (UI / títulos) + `JetBrains Mono` (terminais, scores, branches, logs e código)
