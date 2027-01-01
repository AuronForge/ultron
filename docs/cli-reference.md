# Referência da CLI `ultron`

Todos os comandos abaixo podem ser executados diretamente no **Git Bash** (recomendado no Windows), macOS ou Linux com:

```bash
ultron <comando> [opções]
```

*(Flag global opcional: `--project <caminho>` para operar sobre outro diretório de projeto.)*

---

## 0. TUI Interativa (`ultron` / `ultron tui`) & Modo Direto (`ultron "<instrução>"`)

Abrir `ultron` sem argumentos inicia a **TUI interativa estilo Claude Code / Devin CLI** com banner **Orbital Core**, pré-decisão Meta-Harness, spinner animado, streaming ao vivo de tool calls (**Claude e Gemini**), medidor de janela de contexto/orçamento no canto inferior direito, autocomplete `Tab` (`/slash` e `@arquivo`), histórico persistente com DLP (`↑`/`↓`), `Shift+Enter` multi-linha + Bracketed Paste (`[Pasted #1 · N linhas]`), hyperlinks OSC 8 e título dinâmico na aba do terminal (OSC 0).

### Slash Commands dentro da TUI

| Comando | O que faz |
| :--- | :--- |
| `/` · `/menu` · `/?` | Abre o menu interativo categorizado com setas `↑`/`↓` + `Enter` |
| `/status` · `/doctor` | Painel visual consolidado de saúde (provedores, MCP Hub, memória, Quota Guard) |
| `/mcp` · `/mcp test` · `/mcp sync` | Lista MCPs descobertos, testa conectividade ao vivo ou sincroniza nos 3 provedores |
| `/providers` · `/trocar <auto\|claude\|codex\|gemini>` | Lista status dos provedores ou alterna entre Meta-Harness `auto` e provedor fixo |
| `/models` · `/model <id\|auto>` | Painel estilo Devin com **preços input/output por 1M tokens**, barra colorida de custo e comparativo vs. modelo ativo |
| `/budget` · `/budget [prov] <valor>` · `/budget mode <context\|budget\|both>` | Medidor no canto direito: padrão **`context`** (janela do modelo ativo) ou orçamento por provedor (`claude`/`codex`/`gemini`) e `/budget reset` |
| `/timeout <min\|auto>` | Ajusta o limite máximo de timeout dinâmico (ou volta ao cálculo automático por complexidade) |
| `/sound [on\|off\|test]` | Ativa, desativa ou testa o alerta sonoro ao concluir respostas e subagentes |
| `/open [n]` | Abre no navegador ou Explorer do sistema uma URL ou pasta citada na última resposta |
| `/mode <safe\|assisted\|autonomous>` · `/plan` | Alterna modo de autonomia (mapeado para flags de permissão das CLIs) ou modo Plan |
| `/style <auto\|direct\|conversational>` | Configura estilo de resposta (padrão adaptativo `auto`) |
| `/subagent [--provider p] <tarefa>` · `/spawn` | Dispara subagente em background sem travar o prompt principal |
| `/agents` · `/1`, `/2`... | Navega entre subagentes com setas `↑`/`↓` + `Enter` para ler o output em Markdown |
| `/resume [n\|id]` · `/new` · `/rename` · `/compact` | Retoma sessões com seletor `↑`/`↓` (ou por número), cria, renomeia ou compacta |
| `Shift+Enter` · `Ctrl+J` · `/paste` · `\` | Quebra de linha nativa no Git Bash, Bracketed Paste compacto (`[Pasted #1 · N linhas]`) ou modo `/paste` (`/end` envia) |
| `/diff` | Exibe diff Git colorido (`+` verde, `-` vermelho, `@@` ciano) do workspace |
| `/copy` · `/copy code` | Copia última resposta inteira ou apenas o último bloco de código para o clipboard |
| `/usage` · `/quota` · `/quota clear <prov\|all>` | Mostra economia de tokens, alertas do Quota Guard e limpa alertas expirados |
| `/handoff [prov]` · `/fork` · `/revert` · `/export` | Gera handoff DLP, cria snapshot, reverte último turno ou exporta sessão em `.md` |
| `/btw <pergunta>` · `!<cmd>` · `@arquivo` | Pergunta lateral rápida, shell protegido por Guardrails e anexo de arquivo com DLP |

### Execução Direta (`ultron "<instrução>"` / `ultron chat`)

Qualquer texto passado diretamente para `ultron` executa no estilo configurado (`auto` por padrão):

```bash
ultron "Crie uma mensagem de natal para a minha esposa"
ultron "Qual o comando git para desfazer o último commit?" --direct
ultron chat --provider claude
```

- `--direct | --chat | --auto` *(sobrescreve o estilo da execução)*
- `--provider claude|codex|gemini` *(opcional; se omitido, usa o Router calibrado)*
- `--model <id>` *(opcional; seleciona modelo específico)*
- `--context` *(opcional; injeta o Context Pack/RAG do repositório atual na conversa)*

---

## 0.5. MCP Hub (`ultron mcp`)

Gerencia todos os servidores MCP (`stdio` e servidores **`HTTP`/`SSE` já em execução**) descobertos em `.mcp.json`, `~/.ultron/mcp.json`, Claude, Codex e Gemini/Antigravity — independente do servidor web (`ultron ui`) estar rodando:

```bash
ultron mcp list [--json]                        # Lista todos os MCPs descobertos
ultron mcp test [nome]                          # Testa conectividade ao vivo e lista tools
ultron mcp sync [all|claude|codex|gemini] [--name <mcp>]  # Replica MCPs (ex: Minerva) entre os 3 provedores
ultron mcp add <nome> --url http://localhost:PORT/mcp [--type http|sse] [--header "K: V"] [--project]
ultron mcp add <nome> --cmd python --args "-m meu_mcp" [--project]
ultron mcp remove <nome> [--project]            # Remove do registro global ou do projeto
ultron mcp call <servidor> <tool> ['{"arg":"val"}']  # Invoca uma tool MCP direto pelo CLI
```

---

## 1. Inicialização & Provedores

### `ultron init`
Inicializa o banco de memória local (`.ultron/memory.sqlite`) no projeto.
```bash
ultron init --name "Ultron" --desc "Orquestrador multi-provedor"
```

### `ultron auth status | env | login <provider> | setup`
Gerencia a autenticação e configuração dos provedores via **OAuth (CLIs oficiais)** ou **Variáveis de Ambiente**:
- `ultron auth status`: exibe o status combinado de OAuth CLI + variáveis de ambiente de cada provedor (`claude`, `codex`, `gemini`).
- `ultron auth env`: lista exatamente todas as variáveis de ambiente aceitas (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `ULTRON_<PROVEDOR>_MODEL`), portais de geração e comandos de configuração.
- `ultron auth login <claude|codex|gemini>`: dispara o fluxo oficial OAuth da CLI escolhida.
- `ultron auth setup`: abre o assistente interativo passo a passo para configurar OAuth ou salvar variáveis de ambiente no usuário do sistema.
```bash
ultron auth status
ultron auth env
ultron auth setup
```

### `ultron models`
Lista dinamicamente **apenas os modelos disponíveis nos provedores instalados ou configurados** no ambiente (CLIs detectadas, variáveis de ambiente ou `.ultron/config.json`).
- `--provider claude|codex|gemini` *(filtra por um provedor)*
- `--json` *(saída estruturada em JSON)*
```bash
ultron models
```

### `ultron mcp-config`
Imprime o JSON pronto para registrar o servidor MCP `ultron-memory-rag` no Claude Code CLI, Antigravity CLI ou qualquer cliente MCP compatível.
```bash
ultron mcp-config
```

---

## 2. Memória Compartilhada & Handoff

### `ultron decision "<titulo>"`
Registra uma decisão arquitetural/técnica na memória compartilhada (com sanitização DLP automática).
- `--rationale "<texto>"` *(obrigatório)*
- `--provider claude|codex|gemini` *(opcional)*
```bash
ultron decision "Usar Git Worktrees" --rationale "Isolamento seguro em subagentes paralelos" --provider claude
```

### `ultron checkpoint "<resumo>"`
Salva o estado atual da sessão para permitir troca imediata de provedor sem perda de contexto.
- `--provider claude|codex|gemini` *(padrão: `claude`)*
- `--next "passo 1;passo 2"` *(separado por `;`)*
- `--files "src/a.ts,src/b.ts"` *(separado por `,`)*
```bash
ultron checkpoint "RAG híbrido finalizado" --provider claude --next "Validar N1/N2;Documentar CLI" --files "services/memory-rag/ultron_memory/rag.py"
```

### `ultron handoff`
Gera um **Context Pack** estruturado contendo metadados, decisões, tarefas, últimos checkpoints e top trechos do **RAG Híbrido** relacionados à tarefa, já filtrado pelo DLP.
- `--to claude|codex|gemini` *(padrão: `gemini`)*
- `--task "<descrição da tarefa>"` *(obrigatório)*
- `--copy` *(copia o Markdown gerado diretamente para a área de transferência do Windows)*
```bash
ultron handoff --to gemini --task "Revisar módulo de guardrails" --copy
```

### `ultron search "<consulta>"` / `ultron status`
Consulta a memória do projeto via SQLite FTS5 ou exibe o resumo atual (decisões, tarefas e checkpoints).

---

## 3. RAG Híbrido Local

### `ultron index`
Indexa os arquivos de código e documentação do repositório no motor RAG híbrido (SQLite FTS5 + vetores TF-IDF), respeitando `.ultronignore` e DLP.
```bash
ultron index
```

### `ultron rag "<consulta>"`
Executa busca híbrida (Reciprocal Rank Fusion) no código indexado.
- `--limit <n>` *(padrão: `6`)*
```bash
ultron rag "GuardrailsEngine checkMerge" --limit 4
```

---

## 4. Roteamento, Execução & Validação

### `ultron route "<tarefa>"`
Classifica a tarefa e recomenda o melhor provedor/modelo + lista de fallbacks.
- `--large` *(força categoria `large-context`, priorizando Gemini)*
- `--exclude claude,codex` *(exclui provedores em cooldown/sem quota)*
```bash
ultron route "criar testes unitarios do router"
```

### `ultron run "<tarefa>"`
Executa o fluxo completo: roteia a tarefa, gera o Context Pack (com memória + RAG + DLP), executa na CLI oficial do provedor escolhido, faz fallback automático se `--fallback` estiver ativo e valida a saída se `--validate` estiver ativo.
- `--provider claude|codex|gemini` *(opcional; se omitido, usa o Router)*
- `--model <modelo>` *(opcional; sobrescreve o modelo padrão do provedor — também suporta `ULTRON_<PROVEDOR>_MODEL`)*
- `--fallback` *(aciona o próximo provedor em caso de erro/quota)*
- `--validate` *(roda o Quality Gate N1+N2 após a resposta)*
- `--cmd "npm test"` *(comando de verificação N1 usado com `--validate`)*
```bash
ultron run "revisar cobertura de testes do DLP" --provider codex --model gpt-6.2-sol --fallback --validate --cmd "npm test"
```

### `ultron validate`
Executa diretamente a **Camada de Validação & Score (N1 + N2)** sobre o estado atual do projeto e grava o evento na telemetria do Meta-Harness.
- `--task "<tarefa>"` *(obrigatório)*
- `--cmd "cmd1;cmd2"` *(comandos determinísticos N1)*
- `--scope "packages/harness/,packages/cli/"` *(contrato de escopo permitido)*
- `--response "<texto>"` *(texto de resposta a avaliar no N2)*
```bash
ultron validate --task "Implementar RAG híbrido" --cmd "npm test" --scope "services/memory-rag/"
```

---

## 5. Orquestração Paralela & Meta-Harness

### `ultron telemetry`
Exibe o resumo da telemetria gravada em `.ultron/telemetry.sqlite` (média de score, taxa de aprovação, fallbacks e duração média por provedor).
- `--limit <n>` *(padrão: `10`)*
```bash
ultron telemetry --limit 10
```

### `ultron calibrate`
Calcula e exibe os boosts dinâmicos (`-10` a `+10`) por `(categoria, provedor)` que o **Meta-Harness** aplica automaticamente ao `TaskRouter`.
```bash
ultron calibrate
```

### `ultron orchestrate`
Executa um **DAG de subtarefas** em ondas topológicas paralelas (*fan-out / fan-in*), distribuindo carga entre provedores com fallback automático, isolamento em **`git worktree`** para subtarefas `mode: "write"` e **Quality Gate** (N1 + N2 + N3 Cross-Model Judge opcional).
- `--plan <arquivo.json>` *(caminho do plano DAG)*
- `--demo` *(executa uma auditoria paralela somente-leitura de demonstração com 2 subagentes)*
- `--auto` *(ativa modo `autonomous`: auto-merge se `N1 OK` e `Score >= 85`)*
- `--judge` *(força auditoria Nível 3 Cross-Model Judge em todas as subtarefas)*
- `--max-parallel <n>` *(limite de subagentes simultâneos; padrão: `3`)*
```bash
ultron orchestrate --demo
ultron orchestrate --plan plano-dag.json --judge --max-parallel 3
```

---

## 6. Dashboard Web Local

### `ultron ui`
Inicia o servidor local do **Ultron Dashboard** (by AuronForge · Orbital Core) consumindo diretamente `@ultron/harness`, `services/memory-rag` e `services/evaluator-meta`.
- `--port <porta>` *(padrão: `4301`)*
- `--project <caminho>` *(opcional; diretório do projeto alvo)*
```bash
ultron ui --port 4301
```
