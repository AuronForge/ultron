# Guia Prático de Uso — Ultron (Web, CLI & Multi-IA)

Este guia reúne os principais fluxos do dia a dia para usar o Ultron de forma produtiva e economizar tokens entre **Claude**, **ChatGPT/Codex** e **Gemini/Antigravity**.

---

## 1. Usando o Dashboard Web (`ultron ui`)

Suba o servidor local:

```bash
ultron ui --port 4310
```

Acesse **http://127.0.0.1:4310**:

- **Matriz de Terminais ConPTY (`1×1`, `1×2`, `2×2`):**
  - Cada painel roda um **Git Bash real** (Windows ConPTY + `xterm.js`), permitindo executar `claude`, `codex`, `agy`, `ultron`, `git`, `vim` e `Tab` autocomplete nativamente.
  - Use os ícones no canto superior direito da barra de abas para alternar entre `1×1`, `1×2` e `2×2`. Ao abrir mais terminais que a capacidade do layout, uma nova aba é criada automaticamente.
  - **Renomear terminal:** clique no ícone de lápis ou dê **duplo clique** no nome do terminal.
  - **Fechar aba ou terminal:** clique no `×` (com confirmação antes de encerrar processos ativos).
- **Barra Lateral Esquerda (Favoritos, Projetos & Sessões):**
  - Clique em `☆` para favoritar um chat (ele aparece em **★ FAVORITOS** no topo).
  - Crie pastas em **PROJETOS (`+ Novo`)** com cor personalizada, filtre as sessões por projeto e mova qualquer chat clicando em `+ projeto`.
  - Renomeie sessões salvas clicando no ícone de lápis ou dando duplo clique no título.
- **Menu `⚡ Ações rápidas ▾`:** dispara em 1 clique `ultron claude`, `ultron orchestrate --demo`, `ultron bridge status`, `ultron auth status`, `ultron models`, `git status`, `compactar` ou `clear`.
- **Topbar:**
  - Busca global (`Ctrl + K`) sobre memória, decisões e RAG.
  - Ícone de **Documentação** (livro) com guia completo pesquisável.
  - Ícone de **Configurações** (engrenagem) com 4 abas: *Provedores & Auth*, *Geral & Terminal*, *MCP Bridge* e *Memória, RAG & Meta*.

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
ultron run "Refatorar parser de configurações" --fallback --validate --cmd "npm.cmd test"

# Orquestração paralela multi-IA com Git Worktrees isoladas e Cross-Model Judge (N3)
ultron orchestrate --demo --judge
```
