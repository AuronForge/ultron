# Usando Apenas os MCPs do Ultron (Sem Interface Web)

Você **não precisa** abrir o Dashboard Web (`ultron ui`) para usar o cérebro do Ultron. Os dois servidores MCP são escritos em **Python puro (zero dependências externas)** usando `JSON-RPC 2.0` sobre `stdio` e funcionam diretamente dentro de:

- **Claude Code CLI** (`claude`)
- **ChatGPT / Codex CLI** (`codex`)
- **Gemini / Antigravity CLI** (`agy`)
- **IDEs compatíveis com MCP** (Cursor, VS Code, Windsurf, etc.)

> **Recomendação no Windows:** use o **Git Bash** (já incluso no Git for Windows).

---

## Passo 1 — Baixar o Ultron do GitHub

Em qualquer máquina nova, primeiro clone o repositório oficial:

```bash
git clone https://github.com/AuronForge/ultron.git
cd ultron
```

---

## Opção A — Instalação Automática Global (Recomendado · Python 3.10+ e Node.js 22+)

Compila o CLI e registra os 2 MCPs **globalmente com `cwd` dinâmico** (`--scope user` em `~/.claude.json` no Claude, além do Codex e do Antigravity `agy`). Depois disso, ao abrir `claude`, `codex` ou `agy` em **qualquer projeto da sua máquina**, ambos os MCPs conectam automaticamente ao `.ultron/memory.sqlite` e `.ultron/telemetry.sqlite` **do repositório atual**.

```bash
# 1. Instalar dependências, compilar e linkar o comando global `ultron`
NODE_OPTIONS=--use-system-ca npm install
npm run build
npm link --workspace=@ultron/cli

# 2. Registrar os 2 MCPs globalmente no Claude, ChatGPT/Codex e Gemini/Antigravity
ultron bridge install all

# Ou instale em apenas um provedor:
ultron bridge install claude
ultron bridge install codex
ultron bridge install gemini

# 3. Conferir status em todos os provedores:
ultron bridge status

# Remover quando desejar:
ultron bridge uninstall all
```

No **Claude CLI**, `ultron bridge install claude` também configura os hooks zero-token `SessionStart` e `SessionEnd` em `.claude/settings.local.json` para injetar o contexto compacto ao iniciar e salvar um checkpoint automaticamente ao sair.

---

## Opção B — Apenas Python 3.10+ (Sem Node.js / Zero `npm install`)

Substitua `<CAMINHO_DO_ULTRON>` pelo caminho absoluto onde você clonou o repositório (ex.: `/d/projetos/ultron` no Git Bash ou `~/ultron` no macOS/Linux).

> *Nota:* sem compilar o Node.js, todas as 20+ tools de Memória, Sessões, Projetos, RAG, Router, Quality Gate, Telemetria, Calibração e Economia funcionam 100%; apenas `ultron_delegate` exige a Opção A.

### 1. Claude CLI (escopo global para todos os projetos)

```bash
claude mcp add --scope user ultron-memory-rag \
  -e PYTHONPATH=<CAMINHO_DO_ULTRON>/services/memory-rag \
  -e PYTHONIOENCODING=utf-8 \
  -- python -m ultron_memory.mcp_server

claude mcp add --scope user ultron-meta-harness \
  -e PYTHONPATH=<CAMINHO_DO_ULTRON>/services/evaluator-meta \
  -e PYTHONIOENCODING=utf-8 \
  -- python -m ultron_eval.mcp_server
```

### 2. ChatGPT / Codex CLI (`codex`)

```bash
codex mcp add ultron-memory-rag \
  --env PYTHONPATH=<CAMINHO_DO_ULTRON>/services/memory-rag \
  --env PYTHONIOENCODING=utf-8 \
  -- python -m ultron_memory.mcp_server

codex mcp add ultron-meta-harness \
  --env PYTHONPATH=<CAMINHO_DO_ULTRON>/services/evaluator-meta \
  --env PYTHONIOENCODING=utf-8 \
  -- python -m ultron_eval.mcp_server
```

### 3. Gemini / Antigravity CLI (`agy`)

```bash
agy mcp add \
  --env PYTHONPATH=<CAMINHO_DO_ULTRON>/services/memory-rag \
  --env PYTHONIOENCODING=utf-8 \
  ultron-memory-rag -- python -m ultron_memory.mcp_server

agy mcp add \
  --env PYTHONPATH=<CAMINHO_DO_ULTRON>/services/evaluator-meta \
  --env PYTHONIOENCODING=utf-8 \
  ultron-meta-harness -- python -m ultron_eval.mcp_server
```

### 4. Cursor / VS Code / Windsurf (`.mcp.json` na raiz do projeto)

```json
{
  "mcpServers": {
    "ultron-memory-rag": {
      "command": "python",
      "args": ["-m", "ultron_memory.mcp_server"],
      "env": {
        "PYTHONPATH": "<CAMINHO_DO_ULTRON>/services/memory-rag",
        "PYTHONIOENCODING": "utf-8"
      }
    },
    "ultron-meta-harness": {
      "command": "python",
      "args": ["-m", "ultron_eval.mcp_server"],
      "env": {
        "PYTHONPATH": "<CAMINHO_DO_ULTRON>/services/evaluator-meta",
        "PYTHONIOENCODING": "utf-8"
      }
    }
  }
}
```

---

## Como Verificar se Está Funcionando

- **No Claude CLI:** abra `claude` em qualquer projeto e digite `/mcp` — você verá `ultron-memory-rag` e `ultron-meta-harness` como `Connected`.
- **No Codex CLI:** rode `codex mcp list`.
- **No Antigravity CLI:** rode `agy mcp list`.

---

## Catálogo de Tools MCP Disponíveis

### `ultron-memory-rag` (Memória, Sessões, Projetos & RAG)

| Tool | O que faz |
| :--- | :--- |
| `ultron_compact_brief` | Retorna resumo DLP compacto (~150–400 tokens) da última sessão, decisões, checkpoint e RAG |
| `get_project_context` | Metadados do projeto, decisões arquiteturais, tarefas e checkpoints |
| `log_decision` | Registra uma decisão arquitetural compartilhada entre todas as IAs |
| `save_checkpoint` | Salva checkpoint para handoff sem perda de contexto |
| `prepare_handoff` | Gera Context Pack sanitizado (DLP) para continuar em outro provedor |
| `index_codebase` / `search_codebase_rag` | Indexa e pesquisa código via RAG híbrido (FTS5 + TF-IDF RRF) |
| `search_memory` / `search_sessions` | Busca full-text em decisões, tarefas, checkpoints e sessões passadas |
| `create_session` / `list_sessions` / `get_session_context` / `compact_session` / `update_session_meta` | Gestão de sessões multi-dia, favoritos e projetos |
| `create_project` / `list_projects` / `update_project` / `delete_project` | Organização de chats em projetos |

### `ultron-meta-harness` (Roteamento, Quality Gate & Delegação)

| Tool | O que faz |
| :--- | :--- |
| `ultron_route` | Recomenda o melhor provedor, fallbacks e tier econômico do Claude (`haiku`/`sonnet`/`opus`) usando telemetria |
| `ultron_evaluate` | Executa o Quality Gate (N1 build/testes/escopo/DLP + N2 consistência MCP) e grava telemetria |
| `ultron_telemetry` | Consulta histórico de execuções e médias de score por provedor |
| `ultron_calibrate` | Recalcula os boosts (`-10..+10`) aprendidos pelo Meta-Harness |
| `ultron_delegate` | Delega uma subtarefa isolada para `codex` ou `gemini` poupando contexto e quota da sessão atual |
| `ultron_usage_report` | Consulta consumo estimado, tokens economizados e alertas ativos do Quota Guard |
