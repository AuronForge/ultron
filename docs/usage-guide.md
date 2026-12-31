# Guia Prático de Uso — Ultron (Web, CLI & Multi-IA)

Este guia reúne os principais fluxos do dia a dia para usar o Ultron de forma produtiva e economizar tokens entre **Claude**, **ChatGPT/Codex** e **Gemini/Antigravity**.

---

## 1. Usando o Dashboard Web (`ultron ui`)

Suba o servidor local:

```bash
ultron ui --port 4310
```

Acesse **http://127.0.0.1:4310**:

- **Seletor Multi-Repositório (Workspaces Reais do Disco):**
  - Ao lado da logo **Ultron**, alterne entre diferentes projetos do disco (ex.: `Ultron`, `tangerine-design-system`, `aqua-track`) ou clique em **`+ Adicionar Pasta / Repositório → Explorar`** para navegar visualmente pelas pastas.
  - Cada repositório carrega seu próprio `.ultron/memory.sqlite`, RAG, branch Git e mantém seus terminais vivos em segundo plano quando você troca de projeto.
- **Matriz de Terminais ConPTY (`1×1`, `1×2`, `2×2`) & Produtividade:**
  - Cada painel roda um **Git Bash real** (Windows ConPTY + `xterm.js`), permitindo executar `claude`, `codex`, `agy`, `ultron`, `git`, `vim` e `Tab` autocomplete nativamente.
  - Use os ícones no canto superior direito da barra de abas para alternar entre `1×1`, `1×2` e `2×2`. Ao abrir mais terminais que a capacidade do layout, uma nova aba é criada automaticamente.
  - **Reconexão pós-`F5`:** ao recarregar o navegador, abas, nomes personalizados e processos ConPTY vivos no servidor são reconectados automaticamente com replay do buffer.
  - **Broadcast Mode (`📡 Broadcast: OFF/ON`):** envia comandos digitados (ou via `⚡ Ações rápidas`) simultaneamente para todos os terminais visíveis na aba.
  - **Renomear & Fechar:** clique no ícone de lápis ou dê **duplo clique** no nome do terminal para renomear; feche abas ou terminais com `×` (com confirmação antes de encerrar processos ativos).
- **Barra Lateral Esquerda Redimensionável (Favoritos, Projetos & Sessões):**
  - Arraste a borda vertical para ajustar a largura (`220px`–`560px`; duplo clique reseta para `340px`).
  - Clique em `☆` para favoritar um chat (ele aparece em **★ FAVORITOS** no topo).
  - Crie pastas em **PROJETOS (`+ Novo`)** com cor personalizada, filtre as sessões por projeto e mova qualquer chat clicando em `+ projeto`.
  - Renomeie sessões salvas clicando no ícone de lápis ou dando duplo clique no título.
- **Painel de Economia de Tokens & Quota Guard Ao Vivo:**
  - A pílula **`⚡ tok economizados`** na topbar mostra a economia acumulada (`Haiku`, `ultron_compact_brief` e `ultron_delegate`).
  - Quando `claude`, `codex` ou `agy` atinge limite de quota dentro de um terminal ConPTY, a pílula muda em tempo real para **`⚠ Quota`** e um banner flutuante oferece **⚡ Handoff em 1 clique** (salva checkpoint, copia Context Pack DLP e já abre o provedor fallback em um novo painel).
- **Menu `⚡ Ações rápidas ▾`:** dispara em 1 clique `ultron claude`, `ultron orchestrate --demo`, `ultron bridge status`, `ultron auth status`, `ultron models`, `git status`, `compactar` ou `clear`.
- **Topbar:**
  - Busca global (`Ctrl + K`) sobre memória, decisões e RAG.
  - Ícone de **Documentação** (livro) abrindo a rota dedicada em tela inteira `/docs` (recarregável com `F5`).
  - Ícone de **Configurações** (engrenagem) abrindo a rota dedicada `/settings` com menu lateral vertical (*Provedores & Auth*, *Geral & Terminal*, *MCP Bridge* e *Memória, RAG & Meta*).

---

## 1.5. Usando o CLI Interativo (`ultron`) & MCP Hub

Abra o CLI interativo estilo **Claude Code / Devin CLI** em qualquer repositório (Git Bash recomendado no Windows):

```bash
ultron
```

- **Pré-decisão Meta-Harness & Timeout Dinâmico:** antes de executar, escolhe o melhor provedor (pulando alertas do Quota Guard), tier de modelo (`fast`/`balanced`/`flagship`), esforço (`low`/`medium`/`high`), modo (`direct`/`conversational`) e timeout deslizante proporcional à complexidade da tarefa (ajustável via `/timeout <min|auto>`).
- **Painel `/models` estilo Devin:** exibe preços de entrada/saída por 1M tokens, barra colorida de custo relativo e comparativo percentual frente ao modelo ativo.
- **Medidor de Contexto & Orçamento (`/budget`):** no canto inferior direito da barra de status, mostra por padrão a **janela de contexto do modelo ativo** (`ctx 18.4k/200k 9% █░░░░░░░`), podendo ser alternado via `/budget mode <context|budget|both>` para acompanhar também o orçamento configurado por provedor (`/budget claude 1m`, `/budget codex 500k`, `/budget gemini 2m`).
- **Streaming ao vivo & Markdown rico:** spinner animado com cronômetro, tool calls ao vivo do **Claude e do Gemini** (`● read_file(...)`, `● minerva · ...`), título dinâmico da aba (OSC 0), alerta sonoro configurável (`/sound [on|off|test]`), hyperlinks OSC 8 + `/open [n]`, syntax highlighting em blocos de código, tabelas Unicode alinhadas e resumo automático de arquivos alterados (`git diff --numstat`).
- **Produtividade no teclado:** `Shift+Enter` (e `Ctrl+J`) quebram linha no Git Bash; colagens longas colapsam para `[Pasted #1 · N linhas]`; `Tab` completa `/slash` e `@arquivos`; setas `↑`/`↓` navegam no histórico persistente sanitizado por DLP (`~/.ultron/cli-history.json`); `/` ou `/menu` abre o seletor visual; `/copy` e `/copy code` copiam respostas/código.
- **Subagentes em background & Navegação por setas:** dispare tarefas paralelas com `/subagent <tarefa>` (ou `/subagent --provider gemini <tarefa>`) e navegue pelos resultados com `/agents` usando `↑`/`↓` + `Enter`!
- **MCP Hub multi-provedor (stdio + HTTP/SSE rodando):**
  ```bash
  ultron mcp list    # Lista MCPs de .mcp.json, ~/.ultron/mcp.json, Claude, Codex e Antigravity
  ultron mcp test    # Testa conectividade ao vivo (stdio e servidores HTTP/SSE rodando)
  ultron mcp sync    # Replica MCPs (ex: Minerva) para Claude, Codex e Gemini automaticamente
  ```
- **Saúde, Diff & Economia no terminal:** use `/status` (`/doctor`), `/diff` colorido e `/usage` / `/quota clear all`.

---

## 2. Economizando Tokens com `ultron claude`

Em vez de abrir o Claude sempre no modelo mais caro com histórico bruto, use o launcher inteligente:

```bash
# Tarefa simples/doc -> seleciona Haiku (~70-80% economia de tokens) + 2 MCPs + contexto compacto
ultron claude "corrigir typo no README"

# Implementação/debug -> seleciona Sonnet + 2 MCPs + contexto compacto
ultron claude "adicionar endpoint de métricas"

# Sessão interativa padrão com os 2 MCPs plugados
ultron claude
```

Dentro da sessão do Claude, você pode combinar as assinaturas:
- *"Busque nossas decisões arquiteturais no MCP do Ultron antes de propor a mudança."*
- *"Delegue a geração dos testes unitários para o Codex usando `ultron_delegate`."*
- *"Avalie a entrega com `ultron_evaluate` e salve um checkpoint."*

---

## 3. Handoff Entre Provedores Sem Perda de Contexto

Quando acabar a quota em um provedor (ou quiser continuar em outro):

```bash
# 1. Salve um checkpoint (ou deixe o hook SessionEnd do Claude salvar automaticamente)
ultron checkpoint "API de usuários concluída; falta cobertura de testes" \
  --provider claude \
  --next "Criar testes de integração no Codex"

# 2. Gere o Context Pack sanitizado (DLP) e copie para o clipboard
ultron handoff --to codex --task "Criar testes de integração da API de usuários" --copy
```

Ou simplesmente abra o `codex` / `agy` no painel ao lado: como os 3 provedores compartilham os mesmos 2 MCPs (`ultron-memory-rag` e `ultron-meta-harness`), o segundo provedor lê o mesmo histórico e decisões instantaneamente.

---

## 4. Retomando Sessões Multi-Dia

```bash
ultron sessions            # Lista todas as sessões salvas (auto-save)
ultron resume              # Retoma a última sessão na TUI com contexto compactado
ultron resume <session_id> # Retoma uma sessão específica
ultron rm-session <id>     # Remove permanentemente uma sessão
```

---

## 5. Executando Direto na CLI & Orquestração Paralela

```bash
# Estilo configurável (direct = padrão imediato | conversational = perguntas de clarificação)
ultron config set interaction direct
ultron "Crie um regex para validar placas Mercosul"

# Roteamento + execução real + fallback de quota + Quality Gate
ultron run "Refatorar parser de configurações" --fallback --validate --cmd "npm test"

# Orquestração paralela multi-IA com Git Worktrees isoladas e Cross-Model Judge (N3)
ultron orchestrate --demo --judge
```
