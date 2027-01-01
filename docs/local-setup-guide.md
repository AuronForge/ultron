# Guia de Execução Local — Ultron (by AuronForge)

Este guia mostra passo a passo como instalar, configurar, executar e testar o **Ultron** localmente (CLI Interativa, Dashboard Web, MCP Hub e Logs/Observabilidade).

> **Recomendação no Windows:** execute todos os comandos no **Git Bash** (incluso no Git for Windows) para evitar problemas de permissão do PowerShell e usar `ultron`, `npm`, `claude`, `codex` e `agy` sem `.cmd`.

---

## 1. Pré-requisitos

| Ferramenta | Versão mínima | Verificação |
| :--- | :---: | :--- |
| **Node.js** | `22.x+` | `node --version` |
| **npm** | `10.x+` | `npm --version` |
| **Python** | `3.10+` | `python --version` |
| **Git (+ Git Bash)** | `2.30+` | `git --version` |
| **CLIs de IA (ao menos 1)** | Atual | `claude --version` · `codex --version` · `agy --version` |

---

## 2. Clone, Instalação e Build

```bash
# 1. Clonar o repositório
git clone https://github.com/AuronForge/ultron.git
cd ultron

# 2. Selecionar a branch desejada (develop para novidades ou main para estável)
git checkout develop
git pull origin develop

# 3. Instalar dependências (use NODE_OPTIONS=--use-system-ca em redes corporativas/proxy)
NODE_OPTIONS=--use-system-ca npm install

# 4. Compilar todos os 4 workspaces (@ultron/shared, harness, dashboard e cli)
npm run build

# 5. Registrar o comando global `ultron`
npm link --workspace=@ultron/cli

# 6. Validar instalação
ultron --help
```

---

## 3. Conectar os Servidores MCP Globais

O Ultron possui dois servidores MCP Python zero-dependency (`ultron-memory-rag` e `ultron-meta-harness`). Para registrá-los globalmente no **Claude**, **ChatGPT/Codex** e **Gemini/Antigravity (`agy`)**:

```bash
ultron bridge install all
ultron bridge status
```

*(Para replicar também outros MCPs locais, como o **Minerva**, entre os 3 provedores: `ultron mcp sync`.)*

---

## 4. Autenticação dos Provedores

Nenhuma chave fica salva no código. Você pode usar suas assinaturas via **OAuth da CLI oficial** ou **Variáveis de Ambiente**:

| Provedor | Login OAuth | Variável de Ambiente (opcional) |
| :--- | :--- | :--- |
| **Claude (Anthropic)** | `claude` ou `ultron auth login claude` | `ANTHROPIC_API_KEY` |
| **ChatGPT / Codex (OpenAI)** | `codex login` ou `ultron auth login codex` | `OPENAI_API_KEY` |
| **Gemini / Antigravity (Google)** | `agy` ou `ultron auth login gemini` | `GEMINI_API_KEY` ou `GOOGLE_API_KEY` |

Verifique se tudo está ativo:

```bash
ultron auth status
ultron models
```

---

## 5. Rodando a CLI Interativa (`ultron`)

Abra o Git Bash dentro de **qualquer repositório** e rode:

```bash
ultron
```

### Principais comandos dentro da TUI
- **`/` ou `/menu`** — abre o menu interativo com setas `↑`/`↓`.
- **`/models`** — painel estilo Devin com preços de entrada/saída por 1M tokens e comparativo de custo.
- **`/budget`** — medidor no canto inferior direito (padrão `context`: janela de contexto do modelo; alterne com `/budget mode <context|budget|both>` e configure pacotes com `/budget claude 1m`).
- **`/health`** — painel de observabilidade (latência `p50`/`p95`, taxa de erro e Circuit Breakers; `/health reset all` reseta circuitos).
- **`/logs` e `/trace`** — visualiza logs estruturados JSONL (com DLP) e traces W3C da sessão.
- **`/mcp`, `/mcp test`, `/mcp sync`** — lista, testa e sincroniza MCPs (`stdio` e `HTTP`/`SSE`).
- **`/diff`, `/copy`, `/copy code`, `/open [n]`** — diff colorido, cópia para clipboard e abertura de links/pastas.
- **`/timeout <min|auto>` e `/sound [on|off|test]`** — ajusta timeout dinâmico e alerta sonoro.
- **`Shift+Enter`** — quebra de linha nativa sem enviar · **`Ctrl+V`** — cola texto (colagens longas colapsam em `[Pasted #1 · ...]`) · **`Ctrl+C`** — limpa rascunho atual (2× com prompt vazio encerra).

---

## 6. Rodando o Dashboard Web Local (`ultron ui`)

```bash
# Sobe na porta padrão 4301 (ou escolha outra com --port)
ultron ui
```

Acesse no navegador:
- **Terminal Web ConPTY (principal):** `http://127.0.0.1:4301/`
- **Documentação interativa:** `http://127.0.0.1:4301/docs`
- **Configurações:** `http://127.0.0.1:4301/settings`
- **Observabilidade, Resiliência & Logs:** `http://127.0.0.1:4301/settings/observability`
- **Métricas Prometheus:** `http://127.0.0.1:4301/metrics`

*(Para encerrar o servidor web, pressione `Ctrl + C` no terminal onde `ultron ui` está rodando.)*

---

## 7. Logs Estruturados e Observabilidade na CLI

Os logs são gravados automaticamente em `.ultron/logs/ultron.jsonl` (com sanitização DLP e rotação em 5 MB) e os traces em `.ultron/logs/traces.jsonl`:

```bash
ultron logs                             # Últimos 30 logs coloridos
ultron logs --follow                    # Tail ao vivo (-f) em tempo real
ultron logs --level error               # Filtrar apenas erros
ultron logs --component runner          # Filtrar por módulo (runner|mcp-hub|tui|dashboard)
ultron logs --trace <prefixo>           # Filtrar por traceId
ultron logs --search "timeout"          # Buscar texto nos logs
ultron logs --json                      # Saída JSONL pura (pipe p/ jq)
ultron logs --clear                     # Limpar logs locais
```

**Exportação OpenTelemetry (opcional):** basta definir `OTEL_EXPORTER_OTLP_ENDPOINT` antes de rodar `ultron` ou `ultron ui`:
```bash
export OTEL_EXPORTER_OTLP_ENDPOINT="http://127.0.0.1:4318"
ultron
```

---

## 8. Rodando Testes e Quality Gate Local

```bash
# Quality Gate completo (DLP secrets + versões + lint JS + build + testes TS + Smoke E2E)
npm run ci:check

# Apenas testes unitários TypeScript
npm test

# Testes unitários Python (MCPs)
PYTHONPATH="$PWD/services/memory-rag" python -m unittest discover -s services/memory-rag/tests -v
PYTHONPATH="$PWD/services/evaluator-meta" python -m unittest discover -s services/evaluator-meta/tests -v
```

---

## 9. Como Atualizar Localmente

```bash
cd /caminho/para/ultron
git pull origin develop   # ou main
NODE_OPTIONS=--use-system-ca npm install
npm run build
ultron bridge install all
```

---

## 10. Troubleshooting Rápido

- **Erro de certificado SSL/TLS no `npm install` (proxy corporativo):** use `NODE_OPTIONS=--use-system-ca npm install`.
- **Provedor bloqueado pelo Circuit Breaker após instabilidade:** rode `/health reset all` na TUI ou clique em **Resetar Todos** em `/settings/observability`.
- **Alterações no código não aparecem no comando global `ultron`:** rode `npm run build` na raiz do repositório Ultron (o `npm link` aponta para as pastas `dist/`).
- **Porta `4301` em uso:** inicie o dashboard em outra porta com `ultron ui --port 4305`.
