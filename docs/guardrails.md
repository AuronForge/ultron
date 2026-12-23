# Guardrails & Segurança do Ultron

Por orquestrar **3 provedores externos** (Anthropic, OpenAI e Google), executar comandos locais e (na Fase 3) rodar subagentes em paralelo, o **Ultron** aplica **5 pilares de guardrails** diretamente no Harness antes de qualquer envio externo ou alteração permanente no repositório.

---

## Pilar 1 — Modos de Autonomia

| Modo | Leitura / RAG / Rota | Edição em Worktree | Comandos Locais | Merge na Branch Principal |
| :--- | :---: | :---: | :---: | :---: |
| **`safe`** | Automático | Pede aprovação | Pede aprovação | Pede aprovação |
| **`assisted`** *(padrão)* | Automático | Automático (isolado) | Permitidos (exceto Hard Deny) | **Pede aprovação humana** |
| **`autonomous`** (`--auto`) | Automático | Automático (isolado) | Permitidos (exceto Hard Deny) | Automático se `N1 OK` e `Score >= 85` |

---

## Pilar 2 — Guardrails de Código & Git

- **Contrato de Escopo de Arquivos:** cada subtarefa pode restringir quais diretórios/arquivos o agente está autorizado a editar (`--scope`). Qualquer modificação fora do escopo penaliza e bloqueia o Nível 1 do Quality Gate.
- **Isolamento por Git Worktree (Fase 3):** subagentes escritores nunca modificam diretamente a working tree principal sem validação prévia.
- **Hard Deny (Bloqueio Rígido):** comandos destrutivos são bloqueados por padrão no `GuardrailsEngine`:
  - `git push --force` / `git push -f`
  - `git reset --hard`
  - `rm -rf /`, `rm -rf ~`, `Remove-Item -Recurse -Force C:\`
  - `DROP DATABASE`, `DROP TABLE`
- **Arquivos Sensíveis Bloqueados:** escrita bloqueada em `.env`, `.env.*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa`, `id_ed25519`.

---

## Pilar 3 — Privacidade & DLP Local (Prevenção de Vazamento)

Antes de indexar no RAG ou enviar qualquer *Context Pack* / prompt a um provedor externo, o **DLP Secret Scanner** (presente em TypeScript e Python) varre e mascara automaticamente:
- Blocos de chaves privadas (`-----BEGIN ... PRIVATE KEY-----`)
- Chaves de API (Anthropic `sk-ant-*`, OpenAI `sk-*`, Google `AIza*`, AWS `AKIA*`, GitHub `ghp_*`/`gho_*`)
- Tokens JWT (`eyJ*`) e cabeçalhos `Bearer`
- Atribuições genéricas de segredos (`API_KEY=`, `SECRET_KEY=`, `PASSWORD=`, `DB_PASSWORD=`, `ACCESS_TOKEN=`)

Além disso, o arquivo **`.ultronignore`** na raiz do projeto define diretórios e padrões que jamais são lidos ou indexados pelo motor RAG.

---

## Pilar 4 — Circuit Breakers (Proteção contra Loops e Quota)

Limites padrão definidos em `DEFAULT_GUARDRAIL_CONFIG` (`packages/shared/src/types.ts`):
- **`maxRetriesPerSubtask`:** `2` (evita loops infinitos de tentativa e erro no mesmo provedor).
- **`maxFallbackProviders`:** `1` (escala para outro provedor se o primário falhar ou esgotar quota).
- **`maxParallelSubagents`:** `3` (distribui carga sem drenar todas as assinaturas simultaneamente).
- **`subagentTimeoutMs`:** `300_000` (5 minutos por execução).

---

## Pilar 5 — Quality Gate & Trilha de Auditoria

- **Score Mínimo de Aprovação:** `80/100` (e `85/100` para auto-merge no modo `autonomous`).
- **Trava Determinística:** se a validação Nível 1 (build/testes/escopo/segredos) cair abaixo de `50/100`, a entrega não pode ser aprovada independentemente da nota qualitativa.
- **Audit Trail Local:** cada avaliação grava um evento estruturado em `.ultron/telemetry.sqlite` contendo timestamp, provedor, categoria, breakdown dos scores, decisão (`approve` / `refine` / `escalate`), retries, fallback e duração.
