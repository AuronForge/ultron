# Referência da CLI `ultron`

Todos os comandos abaixo podem ser executados a partir da raiz do repositório com:

```powershell
node packages/cli/dist/bin.js <comando> [opções]
```

*(Flag global opcional: `--project <caminho>` para operar sobre outro diretório de projeto.)*

---

## 1. Inicialização & Provedores

### `ultron init`
Inicializa o banco de memória local (`.ultron/memory.sqlite`) no projeto.
```powershell
node packages/cli/dist/bin.js init --name "Ultron" --desc "Orquestrador multi-provedor"
```

### `ultron auth status`
Inspeciona quais CLIs oficiais (`claude`, `codex`, `agy`/`gemini`) estão instaladas, seus caminhos resolvidos, versões e comandos oficiais de login.
```powershell
node packages/cli/dist/bin.js auth status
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
- `--fallback` *(aciona o próximo provedor em caso de erro/quota)*
- `--validate` *(roda o Quality Gate N1+N2 após a resposta)*
- `--cmd "npm.cmd test"` *(comando de verificação N1 usado com `--validate`)*
```powershell
node packages/cli/dist/bin.js run "revisar cobertura de testes do DLP" --fallback --validate --cmd "npm.cmd test"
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
