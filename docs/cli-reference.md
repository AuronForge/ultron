# Referência da CLI `ultron`

Todos os comandos abaixo podem ser executados a partir da raiz do repositório com:

```powershell
node packages/cli/dist/bin.js <comando> [opções]
```

*(Flag global opcional: `--project <caminho>` para operar sobre outro diretório de projeto.)*

---

## 0. Modo Conversacional Direto (`ultron "<instrução>"` / `ultron chat`)

Qualquer texto passado diretamente para `ultron` (que não seja um subcomando reservado) inicia o **modo conversacional interativo**, no qual o Ultron pode fazer perguntas de clarificação antes de entregar a resposta final e permite trocar de provedor no meio da conversa mantendo o histórico:

```powershell
ultron.cmd "Crie uma mensagem de natal para a minha esposa"
ultron.cmd chat --provider claude
```

- `--provider claude|codex|gemini` *(opcional; se omitido, usa o Router calibrado)*
- `--model <id>` *(opcional; seleciona modelo específico)*
- `--context` *(opcional; injeta o Context Pack/RAG do repositório atual na conversa)*
- **Comandos dentro do chat:** `/trocar <claude|codex|gemini>`, `/modelo <id>`, `/sair`.

---

## 1. Inicialização & Provedores

### `ultron init`
Inicializa o banco de memória local (`.ultron/memory.sqlite`) no projeto.
```powershell
node packages/cli/dist/bin.js init --name "Ultron" --desc "Orquestrador multi-provedor"
```

### `ultron auth status | env | login <provider> | setup`
Gerencia a autenticação e configuração dos provedores via **OAuth (CLIs oficiais)** ou **Variáveis de Ambiente**:
- `ultron auth status`: exibe o status combinado de OAuth CLI + variáveis de ambiente de cada provedor (`claude`, `codex`, `gemini`, `deepseek`).
- `ultron auth env`: lista exatamente todas as variáveis de ambiente aceitas (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `DEEPSEEK_API_KEY`, `ULTRON_<PROVEDOR>_MODEL`), portais de geração e comandos PowerShell/`setx`.
- `ultron auth login <claude|codex|gemini>`: dispara o fluxo oficial OAuth da CLI escolhida.
- `ultron auth setup`: abre o assistente interativo passo a passo para configurar OAuth ou salvar variáveis de ambiente no usuário do sistema.
```powershell
ultron.cmd auth status
ultron.cmd auth env
ultron.cmd auth setup
```

### `ultron models`
Lista dinamicamente **apenas os modelos disponíveis nos provedores instalados ou configurados** no ambiente (CLIs detectadas, variáveis de ambiente como `DEEPSEEK_API_KEY` ou `.ultron/config.json`).
- `--provider claude|codex|gemini|deepseek` *(filtra por um provedor)*
- `--json` *(saída estruturada em JSON)*
```powershell
node packages/cli/dist/bin.js models
```

### `ultron mcp-config`
Imprime o JSON pronto para registrar o servidor MCP `ultron-memory-rag` no Claude Code CLI, Antigravity CLI ou qualquer cliente MCP compatível.
```powershell
node packages/cli/dist/bin.js mcp-config
```

---

## 2. Memória Compartilhada & Handoff

### `ultron decision "<titulo>"`
Registra uma decisão arquitetural/técnica na memória compartilhada (com sanitização DLP automática).
- `--rationale "<texto>"` *(obrigatório)*
- `--provider claude|codex|gemini` *(opcional)*
```powershell
node packages/cli/dist/bin.js decision "Usar Git Worktrees" --rationale "Isolamento seguro em subagentes paralelos" --provider claude
```

### `ultron checkpoint "<resumo>"`
Salva o estado atual da sessão para permitir troca imediata de provedor sem perda de contexto.
- `--provider claude|codex|gemini` *(padrão: `claude`)*
- `--next "passo 1;passo 2"` *(separado por `;`)*
- `--files "src/a.ts,src/b.ts"` *(separado por `,`)*
```powershell
node packages/cli/dist/bin.js checkpoint "RAG híbrido finalizado" --provider claude --next "Validar N1/N2;Documentar CLI" --files "services/memory-rag/ultron_memory/rag.py"
```

### `ultron handoff`
Gera um **Context Pack** estruturado contendo metadados, decisões, tarefas, últimos checkpoints e top trechos do **RAG Híbrido** relacionados à tarefa, já filtrado pelo DLP.
- `--to claude|codex|gemini` *(padrão: `gemini`)*
- `--task "<descrição da tarefa>"` *(obrigatório)*
- `--copy` *(copia o Markdown gerado diretamente para a área de transferência do Windows)*
```powershell
node packages/cli/dist/bin.js handoff --to gemini --task "Revisar módulo de guardrails" --copy
```

### `ultron search "<consulta>"` / `ultron status`
Consulta a memória do projeto via SQLite FTS5 ou exibe o resumo atual (decisões, tarefas e checkpoints).

---

## 3. RAG Híbrido Local

### `ultron index`
Indexa os arquivos de código e documentação do repositório no motor RAG híbrido (SQLite FTS5 + vetores TF-IDF), respeitando `.ultronignore` e DLP.
```powershell
node packages/cli/dist/bin.js index
```

### `ultron rag "<consulta>"`
Executa busca híbrida (Reciprocal Rank Fusion) no código indexado.
- `--limit <n>` *(padrão: `6`)*
```powershell
node packages/cli/dist/bin.js rag "GuardrailsEngine checkMerge" --limit 4
```

---

## 4. Roteamento, Execução & Validação

### `ultron route "<tarefa>"`
Classifica a tarefa e recomenda o melhor provedor/modelo + lista de fallbacks.
- `--large` *(força categoria `large-context`, priorizando Gemini)*
- `--exclude claude,codex` *(exclui provedores em cooldown/sem quota)*
```powershell
node packages/cli/dist/bin.js route "criar testes unitarios do router"
```

### `ultron run "<tarefa>"`
Executa o fluxo completo: roteia a tarefa, gera o Context Pack (com memória + RAG + DLP), executa na CLI oficial do provedor escolhido, faz fallback automático se `--fallback` estiver ativo e valida a saída se `--validate` estiver ativo.
- `--provider claude|codex|gemini` *(opcional; se omitido, usa o Router)*
- `--model <modelo>` *(opcional; sobrescreve o modelo padrão do provedor — também suporta `ULTRON_<PROVEDOR>_MODEL`)*
- `--fallback` *(aciona o próximo provedor em caso de erro/quota)*
- `--validate` *(roda o Quality Gate N1+N2 após a resposta)*
- `--cmd "npm.cmd test"` *(comando de verificação N1 usado com `--validate`)*
```powershell
node packages/cli/dist/bin.js run "revisar cobertura de testes do DLP" --provider codex --model gpt-5.3-codex --fallback --validate --cmd "npm.cmd test"
```

### `ultron validate`
Executa diretamente a **Camada de Validação & Score (N1 + N2)** sobre o estado atual do projeto e grava o evento na telemetria do Meta-Harness.
- `--task "<tarefa>"` *(obrigatório)*
- `--cmd "cmd1;cmd2"` *(comandos determinísticos N1)*
- `--scope "packages/harness/,packages/cli/"` *(contrato de escopo permitido)*
- `--response "<texto>"` *(texto de resposta a avaliar no N2)*
```powershell
node packages/cli/dist/bin.js validate --task "Implementar RAG híbrido" --cmd "npm.cmd test" --scope "services/memory-rag/"
```

---

## 5. Orquestração Paralela & Meta-Harness (Fase 3)

### `ultron telemetry`
Exibe o resumo da telemetria gravada em `.ultron/telemetry.sqlite` (média de score, taxa de aprovação, fallbacks e duração média por provedor).
- `--limit <n>` *(padrão: `10`)*
```powershell
node packages/cli/dist/bin.js telemetry --limit 10
```

### `ultron calibrate`
Calcula e exibe os boosts dinâmicos (`-10` a `+10`) por `(categoria, provedor)` que o **Meta-Harness** aplica automaticamente ao `TaskRouter`.
```powershell
node packages/cli/dist/bin.js calibrate
```

### `ultron orchestrate`
Executa um **DAG de subtarefas** em ondas topológicas paralelas (*fan-out / fan-in*), distribuindo carga entre provedores com fallback automático, isolamento em **`git worktree`** para subtarefas `mode: "write"` e **Quality Gate** (N1 + N2 + N3 Cross-Model Judge opcional).
- `--plan <arquivo.json>` *(caminho do plano DAG)*
- `--demo` *(executa uma auditoria paralela somente-leitura de demonstração com 2 subagentes)*
- `--auto` *(ativa modo `autonomous`: auto-merge se `N1 OK` e `Score >= 85`)*
- `--judge` *(força auditoria Nível 3 Cross-Model Judge em todas as subtarefas)*
- `--max-parallel <n>` *(limite de subagentes simultâneos; padrão: `3`)*
```powershell
node packages/cli/dist/bin.js orchestrate --demo
node packages/cli/dist/bin.js orchestrate --plan plano-dag.json --judge --max-parallel 3
```

---

## 6. Dashboard Web Local (Fase 4)

### `ultron ui`
Inicia o servidor local do **Ultron Dashboard** (by AuronForge v0.4.0) consumindo diretamente `@ultron/harness`, `services/memory-rag` e `services/evaluator-meta`.
- `--port <porta>` *(padrão: `4310`)*
- `--project <caminho>` *(opcional; diretório do projeto alvo)*
```powershell
node packages/cli/dist/bin.js ui --port 4310
```
