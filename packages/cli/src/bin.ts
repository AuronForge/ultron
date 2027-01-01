#!/usr/bin/env node
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { AutonomyMode, ProviderId } from "@ultron/shared";
import {
  printAuthStatus,
  printEnvVarsGuide,
  runInteractiveAuthSetup,
  runOAuthLoginCommand,
} from "./auth-setup.js";
import {
  BridgeTarget,
  installBridge,
  launchSmartClaude,
  printBridgeStatus,
  runBridgeHook,
  uninstallBridge,
} from "./bridge.js";
import { runInteractiveChat } from "./interactive.js";
import { runUltronTui } from "./tui.js";
import { startDashboardServer } from "@ultron/dashboard";
import {
  addMcpServerToRegistry,
  callMcpServerTool,
  clearLogs,
  detectProviders,
  discoverMcpServers,
  EvaluatorClient,
  getLogFilePath,
  GuardrailsEngine,
  LeadOrchestrator,
  listAvailableModels,
  loadUltronConfig,
  McpMemoryClient,
  McpSyncTarget,
  OrchestratorPlan,
  probeMcpServer,
  ProviderRunner,
  readRecentLogs,
  removeMcpServerFromRegistry,
  resolveModelForProvider,
  saveUltronConfig,
  SessionManager,
  syncMcpServersToProviders,
  TaskRouter,
  writeUnifiedMcpConfig,
} from "@ultron/harness";

function parseFlags(args: string[]): { positional: string[]; flags: Record<string, string | boolean> } {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = args[i + 1];
      if (next && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function copyToClipboard(text: string): boolean {
  if (process.platform === "win32") {
    const res = spawnSync("clip", [], { input: text, encoding: "utf8" });
    return res.status === 0;
  }
  return false;
}

function printHelp(): void {
  console.log(`
Ultron CLI v1.2.1 — Multi-Provider AI Harness & MCP Memory

Comandos:
  ultron "<sua instrução>" [--direct | --chat] [--provider claude|codex|gemini] [--model <id>] [--context]
      Executa no estilo configurado (direct = resposta imediata; conversational = perguntas de clarificação).

  ultron config show | set <interaction|autonomy|provider> <valor> [--global|--project]
      Exibe ou persiste preferências do Ultron (ex: ultron config set interaction direct).

  ultron chat ["<instrução inicial>"] [--provider claude|codex|gemini] [--model <id>]
      Inicia uma sessão interativa multi-provedor com troca via /trocar sem perder contexto.

  ultron init [--name <nome>] [--desc <descricao>]
      Inicializa o banco de memória local (.ultron/memory.sqlite) no projeto atual.

  ultron auth status | env | login <claude|codex|gemini> | setup
      Verifica provedores (OAuth + Env Vars), lista variáveis necessárias, dispara OAuth ou abre assistente de setup.

  ultron models [--provider claude|codex|gemini] [--json]
      Lista apenas os modelos disponíveis nos provedores instalados ou configurados no ambiente.

  ultron route "<tarefa>" [--large] [--exclude claude,codex]
      Recomenda o melhor provedor/modelo + fallbacks para a tarefa.

  ultron decision "<titulo>" --rationale "<motivo>" [--provider claude|codex|gemini]
      Registra uma decisão arquitetural na memória compartilhada.

  ultron checkpoint "<resumo>" --provider claude|codex|gemini [--next "passo1;passo2"] [--files "a.ts,b.ts"]
      Salva um checkpoint da sessão para handoff sem perda de contexto.

  ultron handoff --to claude|codex|gemini --task "<tarefa>" [--copy]
      Gera um Context Pack sanitizado (DLP) pronto para continuar em outro provedor.

  ultron search "<consulta>"
      Busca na memória do projeto via SQLite FTS5.

  ultron index
      Indexa o repositório no motor RAG híbrido (FTS5 + vetores) respeitando .ultronignore e DLP.

  ultron rag "<consulta>" [--limit 6]
      Pesquisa trechos de código no índice RAG híbrido (RRF).

  ultron validate --task "<tarefa>" [--response "<texto>"] [--cmd "npm.cmd test"] [--scope "packages/harness/"]
      Executa a Camada de Validação & Score (Nível 1 + Nível 2) e registra telemetria.

  ultron telemetry [--limit 10]
      Exibe o resumo de telemetria do Meta-Harness (scores médios por provedor e histórico).

  ultron calibrate
      Calcula e exibe os pesos/boosts aprendidos pelo Meta-Harness para recalibrar o Router.

  ultron orchestrate (--plan <dag.json> | --demo) [--auto] [--judge] [--max-parallel 3]
      Executa um DAG de subtarefas em paralelo (com Git Worktrees para escrita, fallback e Quality Gate).

  ultron run "<tarefa>" [--provider claude|codex|gemini] [--model <id>] [--fallback] [--validate] [--cmd "npm.cmd test"]
      Roteia a tarefa, injeta Context Pack + RAG, executa na CLI real com fallback de quota e validação opcional.

  ultron status
      Mostra resumo da memória atual do projeto (decisões, tarefas, checkpoints).

  ultron mcp list [--json] | test [nome] | sync [all|claude|codex|gemini] [--name <mcp>] | add <nome> (--url <url> | --cmd <bin>) | remove <nome> | call <srv> <tool> [json]
      MCP Hub do Ultron: descobre, testa, sincroniza entre todos os provedores e chama MCPs (stdio e HTTP/SSE).

  ultron mcp-config
      Exibe o JSON de configuração do servidor MCP para plugar no Claude CLI / IDEs.

  ultron bridge install [claude|codex|gemini|all] | status | uninstall [claude|codex|gemini|all]
      Conecta os 2 MCPs do Ultron (ultron-memory-rag + ultron-meta-harness) no Claude, Codex e Gemini/Antigravity.

  ultron claude ["<tarefa>"] [--model auto|haiku|sonnet|opus|<id>] [--no-context]
      Abre o Claude CLI nativo já plugado no MCP do Ultron, escolhendo o modelo mais econômico via Meta-Harness.

  ultron sessions
      Lista todas as sessões de chat salvas (auto-save multi-dia) com ID, título e último provedor.

  ultron resume [session_id]
      Retoma a última sessão (ou a sessão informada) diretamente na TUI com contexto compactado.

  ultron rm-session <session_id>
      Remove permanentemente uma sessão salva.

  ultron tui
      Abre a TUI interativa (estilo Claude/Devin CLI) com feed de comandos ao vivo e navegação entre subagentes.

  ultron ui [--port 4310]
      Inicia o Ultron Dashboard Web local (by AuronForge v0.4.0) consumindo o mesmo núcleo.
`);
}

const KNOWN_COMMANDS = new Set([
  "init",
  "auth",
  "models",
  "route",
  "decision",
  "checkpoint",
  "handoff",
  "search",
  "index",
  "rag",
  "validate",
  "telemetry",
  "calibrate",
  "orchestrate",
  "run",
  "status",
  "mcp",
  "mcp-config",
  "bridge",
  "claude",
  "config",
  "sessions",
  "resume",
  "rm-session",
  "ui",
  "tui",
  "chat",
  "help",
  "--help",
  "-h",
]);

function warnIfNonGitBashOnWindows(rawArgs: string[]): void {
  if (process.platform !== "win32") return;
  if (!process.stderr.isTTY) return;

  // Skip machine-readable or hook invocations
  const [cmd, sub] = rawArgs;
  if (cmd === "mcp-config" || (cmd === "bridge" && sub === "hook") || rawArgs.includes("--json")) {
    return;
  }

  // Git Bash sets MSYSTEM (e.g. MINGW64 / UCRT64); Ultron Web ConPTY sets TERM_PROGRAM=ultron
  const isGitBash =
    Boolean(process.env.MSYSTEM) ||
    (process.env.SHELL ?? "").toLowerCase().includes("bash") ||
    (process.env.TERM_PROGRAM ?? "").toLowerCase().includes("ultron");

  if (!isGitBash) {
    process.stderr.write(
      "\x1b[33m⚠ [Ultron] Terminal nativo do Windows detectado (PowerShell/CMD).\n" +
        "  Recomendamos usar o Git Bash para melhor experiência (comandos sem .cmd, cores ANSI e autocomplete nativo).\x1b[0m\n\n"
    );
  }
}

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  warnIfNonGitBashOnWindows(rawArgs);
  const [command, ...rest] = rawArgs;

  if (!command) {
    void runUltronTui(process.cwd());
    return;
  }

  if (command === "help" || command === "--help" || command === "-h") {
    printHelp();
    return;
  }

  // Direct shorthand: `ultron "Crie uma mensagem de natal para a minha esposa"`
  if (!KNOWN_COMMANDS.has(command) && !command.startsWith("-")) {
    const { positional, flags } = parseFlags(rawArgs);
    const projectRoot = typeof flags.project === "string" ? path.resolve(flags.project) : process.cwd();
    const interactionStyle = flags.direct
      ? "direct"
      : flags.chat
        ? "conversational"
        : flags.auto
          ? "auto"
          : undefined;
    void runInteractiveChat({
      initialPrompt: positional.join(" ").trim(),
      projectRoot,
      provider: typeof flags.provider === "string" ? (flags.provider as ProviderId) : undefined,
      model: typeof flags.model === "string" ? flags.model : undefined,
      includeProjectContext: Boolean(flags.context),
      interactionStyle,
    });
    return;
  }

  const { positional, flags } = parseFlags(rest);
  const projectRoot = typeof flags.project === "string" ? path.resolve(flags.project) : process.cwd();
  const memory = new McpMemoryClient(projectRoot);

  switch (command) {
    case "init": {
      const name = typeof flags.name === "string" ? flags.name : path.basename(projectRoot);
      const desc = typeof flags.desc === "string" ? flags.desc : "";
      memory.initProjectMeta(name, desc);
      console.log(`Ultron inicializado em: ${memory.getDbPath()}`);
      console.log(`Projeto: ${name}`);
      break;
    }

    case "auth": {
      const sub = positional[0] ?? "status";
      if (sub === "status") {
        printAuthStatus();
      } else if (sub === "env") {
        printEnvVarsGuide();
      } else if (sub === "login") {
        runOAuthLoginCommand(positional[1]);
      } else if (sub === "setup") {
        void runInteractiveAuthSetup();
      } else {
        console.error(`Subcomando desconhecido: auth ${sub}. Use: status | env | login <provider> | setup.`);
        process.exitCode = 1;
      }
      break;
    }

    case "models": {
      const providerFilter =
        typeof flags.provider === "string" ? (flags.provider as ProviderId) : undefined;
      const groups = listAvailableModels({
        provider: providerFilter,
        projectRoot,
      });

      if (flags.json) {
        console.log(JSON.stringify(groups, null, 2));
        break;
      }

      if (groups.length === 0) {
        console.log(
          "\nNenhum provedor configurado/instalado encontrado. Rode 'ultron auth setup' ou 'ultron auth env'.\n"
        );
        break;
      }

      console.log("\nModelos Disponíveis nos Provedores Configurados:\n");
      for (const group of groups) {
        console.log(`  ${group.displayName} [${group.provider}] — via ${group.configuredVia.join(", ")}`);
        if (group.activeModel) {
          console.log(`    Modelo padrão ativo: ${group.activeModel}`);
        }
        for (const m of group.models) {
          const def = m.isDefault ? " (default)" : "";
          console.log(`    - ${m.id}${def} [${m.tier}] — ${m.recommendedFor.join(", ")}`);
        }
        console.log("");
      }
      break;
    }

    case "route": {
      const task = positional.join(" ").trim();
      if (!task) {
        console.error('Informe a descrição da tarefa. Ex: ultron route "refatorar auth JWT"');
        process.exitCode = 1;
        return;
      }
      const excludeProviders =
        typeof flags.exclude === "string"
          ? (flags.exclude.split(",").map((s) => s.trim()) as ProviderId[])
          : [];
      const router = new TaskRouter();
      const evaluator = new EvaluatorClient();
      const calibration = evaluator.getRouterCalibration(projectRoot);
      const category = router.classify(task, Boolean(flags.large));
      const learnedBoosts = calibration.boosts_by_category[category] as
        | Partial<Record<ProviderId, number>>
        | undefined;
      const rec = router.route(task, {
        largeContext: Boolean(flags.large),
        excludeProviders,
        learnedBoosts,
      });

      console.log(`\nRecomendação Ultron Router:`);
      console.log(`  Categoria: ${rec.category}`);
      console.log(`  Primário:  ${rec.primary.provider.toUpperCase()} — ${rec.primary.modelHint} (score ${rec.primary.score}/100)`);
      if (rec.fallbacks.length > 0) {
        console.log(
          `  Fallbacks: ${rec.fallbacks.map((f) => `${f.provider.toUpperCase()} (${f.score})`).join(" -> ")}`
        );
      }
      console.log(`  Justificativa:`);
      for (const r of rec.reasoning) {
        console.log(`    - ${r}`);
      }
      console.log("");
      break;
    }

    case "decision": {
      const title = positional.join(" ").trim();
      const rationale = typeof flags.rationale === "string" ? flags.rationale : "";
      if (!title || !rationale) {
        console.error('Uso: ultron decision "<titulo>" --rationale "<motivo>" [--provider claude]');
        process.exitCode = 1;
        return;
      }
      const res = memory.callTool("log_decision", {
        title,
        rationale,
        provider: typeof flags.provider === "string" ? flags.provider : undefined,
      });
      console.log("Decisão registrada na memória compartilhada:");
      console.log(JSON.stringify(res, null, 2));
      break;
    }

    case "checkpoint": {
      const summary = positional.join(" ").trim();
      const provider = typeof flags.provider === "string" ? flags.provider : "claude";
      if (!summary) {
        console.error('Uso: ultron checkpoint "<resumo>" --provider claude [--next "a;b"] [--files "x.ts"]');
        process.exitCode = 1;
        return;
      }
      const next_steps =
        typeof flags.next === "string"
          ? flags.next.split(";").map((s) => s.trim()).filter(Boolean)
          : [];
      const touched_files =
        typeof flags.files === "string"
          ? flags.files.split(",").map((s) => s.trim()).filter(Boolean)
          : [];

      const res = memory.callTool("save_checkpoint", {
        summary,
        provider,
        next_steps,
        touched_files,
      });
      console.log("Checkpoint salvo:");
      console.log(JSON.stringify(res, null, 2));
      break;
    }

    case "handoff": {
      const target = typeof flags.to === "string" ? flags.to : "gemini";
      const task = typeof flags.task === "string" ? flags.task : positional.join(" ").trim();
      if (!task) {
        console.error('Uso: ultron handoff --to gemini --task "<tarefa>" [--copy]');
        process.exitCode = 1;
        return;
      }
      const res = memory.callTool<{ markdown: string; dlp_redactions_count: number }>("prepare_handoff", {
        target_provider: target,
        task,
      });
      console.log(res.markdown);
      if (res.dlp_redactions_count > 0) {
        console.error(`\n[Ultron DLP] ${res.dlp_redactions_count} segredo(s) mascarado(s) automaticamente.`);
      }
      if (flags.copy) {
        const ok = copyToClipboard(res.markdown);
        console.error(ok ? "\n[Ultron] Context Pack copiado para a área de transferência." : "\n[Ultron] Não foi possível copiar para o clipboard.");
      }
      break;
    }

    case "search": {
      const query = positional.join(" ").trim();
      if (!query) {
        console.error('Uso: ultron search "<consulta>"');
        process.exitCode = 1;
        return;
      }
      const hits = memory.callTool("search_memory", { query });
      console.log(JSON.stringify(hits, null, 2));
      break;
    }

    case "index": {
      const stats = memory.callTool("index_codebase", { root_dir: projectRoot });
      console.log("Indexação RAG híbrida concluída:");
      console.log(JSON.stringify(stats, null, 2));
      break;
    }

    case "rag": {
      const query = positional.join(" ").trim();
      if (!query) {
        console.error('Uso: ultron rag "<consulta>" [--limit 6]');
        process.exitCode = 1;
        return;
      }
      const limit = typeof flags.limit === "string" ? Number(flags.limit) : 6;
      const hits = memory.callTool("search_codebase_rag", { query, limit });
      console.log(JSON.stringify(hits, null, 2));
      break;
    }

    case "validate": {
      const task = typeof flags.task === "string" ? flags.task : positional.join(" ").trim();
      if (!task) {
        console.error('Uso: ultron validate --task "<tarefa>" [--cmd "npm.cmd test"] [--scope "packages/"]');
        process.exitCode = 1;
        return;
      }
      const responseText =
        typeof flags.response === "string"
          ? flags.response
          : `Validação manual da tarefa: ${task}`;
      const checkCommands =
        typeof flags.cmd === "string"
          ? flags.cmd.split(";").map((s) => s.trim()).filter(Boolean)
          : [];
      const allowedScope =
        typeof flags.scope === "string"
          ? flags.scope.split(",").map((s) => s.trim()).filter(Boolean)
          : [];

      const evaluator = new EvaluatorClient();
      const score = evaluator.evaluate({
        projectRoot,
        task,
        responseText,
        provider: typeof flags.provider === "string" ? flags.provider : "manual",
        category: typeof flags.category === "string" ? flags.category : "general",
        checkCommands,
        allowedScope,
      });

      console.log("\nBoletim de Validação & Score (Ultron Quality Gate):");
      console.log(`  Score Total:         ${score.total}/100`);
      console.log(`  Nível 1 (Determ.):   ${score.level1Deterministic}/100`);
      console.log(`  Nível 2 (Memória):   ${score.level2Consistency}/100`);
      console.log(`  Decisão:             ${score.decision.toUpperCase()}`);
      if (score.diagnostics.length > 0) {
        console.log("  Diagnósticos:");
        for (const d of score.diagnostics) {
          console.log(`    - ${d}`);
        }
      }
      console.log("");
      break;
    }

    case "telemetry": {
      const limit = typeof flags.limit === "string" ? Number(flags.limit) : 10;
      const evaluator = new EvaluatorClient();
      const summary = evaluator.getTelemetrySummary(projectRoot, limit);
      console.log(JSON.stringify(summary, null, 2));
      break;
    }

    case "calibrate": {
      const evaluator = new EvaluatorClient();
      const cal = evaluator.getRouterCalibration(projectRoot);
      console.log("\nCalibração do Meta-Harness (Boosts do TaskRouter):");
      console.log(JSON.stringify(cal, null, 2));
      break;
    }

    case "orchestrate": {
      let plan: OrchestratorPlan;
      if (flags.demo) {
        plan = {
          goal: "Auditoria paralela somente-leitura do Ultron",
          subtasks: [
            {
              id: "audit-guardrails",
              title: "Auditar GuardrailsEngine",
              prompt: "Resuma em 2 bullets os bloqueios de segurança em packages/harness/src/guardrails.ts sem editar arquivos.",
              mode: "read",
            },
            {
              id: "audit-router",
              title: "Auditar TaskRouter",
              prompt: "Resuma em 2 bullets como o TaskRouter classifica tarefas em packages/harness/src/router.ts sem editar arquivos.",
              mode: "read",
            },
          ],
        };
      } else if (typeof flags.plan === "string") {
        const planPath = path.resolve(flags.plan);
        plan = JSON.parse(fs.readFileSync(planPath, "utf8")) as OrchestratorPlan;
      } else {
        console.error("Uso: ultron orchestrate --plan <dag.json> [--auto] [--judge] [--max-parallel 3] ou --demo");
        process.exitCode = 1;
        return;
      }

      const autonomyMode: AutonomyMode = flags.auto ? "autonomous" : "assisted";
      const maxParallelSubagents =
        typeof flags["max-parallel"] === "string" ? Number(flags["max-parallel"]) : 3;

      const orchestrator = new LeadOrchestrator({
        projectRoot,
        autonomyMode,
        maxParallelSubagents,
        enableCrossModelJudge: Boolean(flags.judge),
      });

      void orchestrator
        .execute(plan)
        .then((report) => {
          console.log("\n=== Relatório do Ultron Lead Orchestrator ===");
          console.log(`Run ID: ${report.runId} | Ondas: ${report.wavesCount} | Tempo total: ${report.totalDurationMs}ms`);
          for (const r of report.results) {
            const scoreStr = r.validationScore
              ? `${r.validationScore.total}/100 (${r.validationScore.decision.toUpperCase()})`
              : "N/A";
            console.log(`\n[${r.subtaskId}] ${r.title}`);
            console.log(`  Provedor: ${r.providerUsed.toUpperCase()} | OK: ${r.ok} | Score: ${scoreStr} | ${r.durationMs}ms`);
            if (r.worktreeBranch) {
              console.log(`  Branch Worktree: ${r.worktreeBranch} (merged=${r.merged}, approval=${r.requiresMergeApproval})`);
            }
            console.log(`  Saída:\n${r.output.slice(0, 600)}`);
          }
        })
        .catch((err) => {
          console.error(`[Ultron Orchestrator Erro] ${err instanceof Error ? err.message : String(err)}`);
          process.exitCode = 1;
        });
      break;
    }

    case "run": {
      const task = positional.join(" ").trim();
      if (!task) {
        console.error('Uso: ultron run "<tarefa>" [--provider claude|codex|gemini] [--fallback] [--validate]');
        process.exitCode = 1;
        return;
      }
      const router = new TaskRouter();
      const rec = router.route(task, { largeContext: Boolean(flags.large) });
      const orderedProviders: ProviderId[] =
        typeof flags.provider === "string"
          ? [flags.provider as ProviderId, ...rec.fallbacks.map((f) => f.provider).filter((p) => p !== flags.provider)]
          : [rec.primary.provider, ...rec.fallbacks.map((f) => f.provider)];

      const runner = new ProviderRunner();
      const guardrails = new GuardrailsEngine();
      const mcpHub = writeUnifiedMcpConfig(projectRoot, {
        excludeSources: ["claude", "project"],
      });
      const allowFallback = Boolean(flags.fallback);
      const explicitModel = typeof flags.model === "string" ? flags.model : undefined;
      let finalResult = null;
      let fallbackUsed = false;

      for (let i = 0; i < orderedProviders.length; i++) {
        const prov = orderedProviders[i];
        const chosenModel = resolveModelForProvider(
          prov,
          i === 0 ? explicitModel : undefined,
          projectRoot
        );
        const handoff = memory.callTool<{ markdown: string }>("prepare_handoff", {
          target_provider: prov,
          task,
        });
        const modelLabel = chosenModel ? `, model: ${chosenModel}` : "";
        console.error(`[Ultron] Executando via ${prov.toUpperCase()} (categoria: ${rec.category}${modelLabel})...`);
        const res = runner.run(prov, handoff.markdown, {
          cwd: projectRoot,
          model: chosenModel,
          mcpConfigPath: mcpHub.extraServers.length > 0 ? mcpHub.configPath : undefined,
          mcpServerNames: mcpHub.servers.map((s) => s.name),
          guardrails,
        });
        finalResult = res;

        if (res.ok) {
          break;
        }
        if (allowFallback && (res.quotaExceeded || i < orderedProviders.length - 1)) {
          fallbackUsed = true;
          const detail = (res.stderr || res.output).split(/\r?\n/)[0]?.slice(0, 140) || "erro";
          console.error(
            `[Ultron Fallback] ${prov.toUpperCase()} falhou (${res.quotaExceeded ? "quota/rate-limit" : detail}). Acionando próximo provedor...`
          );
          continue;
        }
        break;
      }

      if (!finalResult) {
        console.error("[Ultron] Nenhum provedor pôde ser executado.");
        process.exitCode = 1;
        return;
      }

      console.log(finalResult.output || finalResult.stderr);

      if (flags.validate) {
        const checkCommands =
          typeof flags.cmd === "string"
            ? flags.cmd.split(";").map((s) => s.trim()).filter(Boolean)
            : [];
        const evaluator = new EvaluatorClient();
        const score = evaluator.evaluate({
          projectRoot,
          task,
          responseText: finalResult.output,
          provider: finalResult.provider,
          category: rec.category,
          checkCommands,
          fallbackUsed,
          durationMs: finalResult.durationMs,
        });
        console.error(
          `\n[Ultron Score] ${score.total}/100 (N1=${score.level1Deterministic}, N2=${score.level2Consistency}) -> ${score.decision.toUpperCase()}`
        );
      }
      break;
    }

    case "status": {
      const ctx = memory.callTool("get_project_context", { max_items: 5 });
      console.log(JSON.stringify(ctx, null, 2));
      break;
    }

    case "mcp": {
      const sub = (positional[0] ?? "list").toLowerCase();
      if (sub === "list") {
        const servers = discoverMcpServers(projectRoot, { includeDisabled: Boolean(flags.all) });
        if (flags.json) {
          console.log(JSON.stringify(servers, null, 2));
          break;
        }
        if (servers.length === 0) {
          console.log("\nNenhum servidor MCP descoberto (.mcp.json, ~/.ultron/mcp.json, Claude, Codex, Antigravity).\n");
          break;
        }
        console.log(`\nUltron MCP Hub — ${servers.length} servidor(es) descoberto(s):\n`);
        for (const s of servers) {
          const target = s.url ? s.url : `${s.command} ${(s.args ?? []).join(" ")}`.trim();
          console.log(`  ● ${s.name}  [${s.transport}]  (${s.source})`);
          console.log(`    ${target}`);
        }
        console.log("\nDica: use 'ultron mcp test' para validar conectividade e listar tools ao vivo.\n");
        break;
      }

      if (sub === "test") {
        const filterName = positional[1];
        const allServers = discoverMcpServers(projectRoot);
        const targets = filterName ? allServers.filter((s) => s.name === filterName) : allServers;
        if (targets.length === 0) {
          console.error(
            filterName
              ? `Servidor MCP "${filterName}" não encontrado.`
              : "Nenhum servidor MCP configurado para testar."
          );
          process.exitCode = 1;
          break;
        }
        const results = await Promise.all(targets.map((s) => probeMcpServer(s, projectRoot, 8000)));
        if (flags.json) {
          console.log(JSON.stringify(results, null, 2));
          break;
        }
        console.log("\nUltron MCP Hub — Diagnóstico ao Vivo:\n");
        for (const r of results) {
          const badge = r.online ? "[ONLINE] " : "[OFFLINE]";
          console.log(`  ${badge} ${r.name} (${r.transport} · ${r.source}) — ${r.latencyMs}ms`);
          if (r.online) {
            const toolNames = r.tools.slice(0, 8).map((t) => t.name).join(", ");
            console.log(
              `           Tools (${r.tools.length}): ${toolNames || "(SSE ativo / sem listagem)"}${r.tools.length > 8 ? ", ..." : ""}`
            );
          } else if (r.error) {
            console.log(`           Erro: ${r.error}`);
          }
        }
        console.log("");
        break;
      }

      if (sub === "add") {
        const name = positional[1];
        if (!name) {
          console.error(
            'Uso:\n  ultron mcp add <nome> --url http://localhost:PORT/mcp [--type http|sse] [--header "Authorization: Bearer ..."] [--project]\n  ultron mcp add <nome> --cmd python --args "-m meu_mcp" [--project]'
          );
          process.exitCode = 1;
          break;
        }
        const headers: Record<string, string> = {};
        if (typeof flags.header === "string") {
          const idx = flags.header.indexOf(":");
          if (idx > 0) {
            headers[flags.header.slice(0, idx).trim()] = flags.header.slice(idx + 1).trim();
          }
        }
        const args =
          typeof flags.args === "string"
            ? flags.args.split(/\s+/).map((a) => a.trim()).filter(Boolean)
            : [];
        const saved = addMcpServerToRegistry(projectRoot, {
          name,
          url: typeof flags.url === "string" ? flags.url : undefined,
          type: flags.type === "sse" ? "sse" : flags.type === "http" ? "http" : undefined,
          headers: Object.keys(headers).length > 0 ? headers : undefined,
          command: typeof flags.cmd === "string" ? flags.cmd : undefined,
          args,
          scope: flags.project ? "project" : "global",
        });
        console.log(`\n[OK] MCP "${name}" registrado em ${saved.filePath}\n`);
        break;
      }

      if (sub === "remove" || sub === "rm") {
        const name = positional[1];
        if (!name) {
          console.error("Uso: ultron mcp remove <nome> [--project]");
          process.exitCode = 1;
          break;
        }
        const res = removeMcpServerFromRegistry(
          projectRoot,
          name,
          flags.project ? "project" : "global"
        );
        if (res.removed) {
          console.log(`\n[OK] MCP "${name}" removido de ${res.filePath}\n`);
        } else {
          console.error(`MCP "${name}" não encontrado em ${res.filePath}.`);
          process.exitCode = 1;
        }
        break;
      }

      if (sub === "sync") {
        const rawTarget = (positional[1] ?? "all").toLowerCase();
        const target: McpSyncTarget =
          rawTarget === "claude" || rawTarget === "codex" || rawTarget === "gemini" || rawTarget === "all"
            ? rawTarget
            : "all";
        const nameFilter = typeof flags.name === "string" ? flags.name : undefined;
        const results = syncMcpServersToProviders(projectRoot, { target, nameFilter });
        if (results.length === 0) {
          console.log(
            nameFilter
              ? `\nNenhum MCP chamado "${nameFilter}" encontrado para sincronizar.\n`
              : "\nNenhum servidor MCP elegível encontrado para sincronizar.\n"
          );
          break;
        }
        console.log(`\nUltron MCP Hub — Sincronização (${target.toUpperCase()}):\n`);
        for (const r of results) {
          const badge = r.skipped ? "[OK]   " : r.ok ? "[SYNC] " : "[ERRO] ";
          console.log(`  ${badge} ${r.server} -> ${r.provider.toUpperCase()} (${r.message})`);
        }
        console.log("");
        break;
      }

      if (sub === "call") {
        const serverName = positional[1];
        const toolName = positional[2];
        const rawArgs = positional[3];
        if (!serverName || !toolName) {
          console.error('Uso: ultron mcp call <servidor> <tool> [\'{"chave":"valor"}\']');
          process.exitCode = 1;
          break;
        }
        const servers = discoverMcpServers(projectRoot);
        const target = servers.find((s) => s.name === serverName);
        if (!target) {
          console.error(`Servidor MCP "${serverName}" não encontrado. Rode 'ultron mcp list'.`);
          process.exitCode = 1;
          break;
        }
        let parsedArgs: Record<string, unknown> = {};
        if (rawArgs) {
          parsedArgs = JSON.parse(rawArgs) as Record<string, unknown>;
        }
        const out = await callMcpServerTool(target, toolName, parsedArgs, projectRoot);
        console.log(JSON.stringify(out, null, 2));
        break;
      }

      console.error("Subcomando desconhecido. Use: ultron mcp list | test | sync | add | remove | call");
      process.exitCode = 1;
      break;
    }

    case "mcp-config": {
      console.log(JSON.stringify(memory.getMcpServerConfig(projectRoot), null, 2));
      break;
    }

    case "bridge": {
      const sub = positional[0] ?? "status";
      const rawTarget = (positional[1] ?? "all").toLowerCase();
      const target: BridgeTarget =
        rawTarget === "claude" || rawTarget === "codex" || rawTarget === "gemini" || rawTarget === "all"
          ? rawTarget
          : "all";
      if (sub === "install") {
        installBridge(projectRoot, target);
      } else if (sub === "uninstall") {
        uninstallBridge(projectRoot, target);
      } else if (sub === "status") {
        printBridgeStatus(projectRoot);
      } else if (sub === "hook") {
        const hookEvent = positional[1] ?? "";
        runBridgeHook(hookEvent, projectRoot);
      } else {
        console.error(
          `Subcomando desconhecido: bridge ${sub}. Use: install [claude|codex|gemini|all] | status | uninstall [target].`
        );
        process.exitCode = 1;
      }
      break;
    }

    case "claude": {
      launchSmartClaude({
        projectRoot,
        task: positional.join(" ").trim() || undefined,
        model: typeof flags.model === "string" ? flags.model : undefined,
        noContext: Boolean(flags["no-context"]),
      });
      break;
    }

    case "config": {
      const sub = positional[0] ?? "show";
      if (sub === "show") {
        console.log(JSON.stringify(loadUltronConfig(projectRoot), null, 2));
        break;
      }
      if (sub === "set") {
        const key = positional[1];
        const value = positional[2];
        const scope = flags.project ? "project" : "global";
        if (key === "interaction" && (value === "auto" || value === "direct" || value === "conversational")) {
          const saved = saveUltronConfig({ interactionStyle: value }, { scope, projectRoot });
          console.log(`Configuração salva em ${saved.path}: interactionStyle = ${value}`);
        } else if (key === "autonomy" && (value === "safe" || value === "assisted" || value === "autonomous")) {
          const saved = saveUltronConfig({ autonomyMode: value }, { scope, projectRoot });
          console.log(`Configuração salva em ${saved.path}: autonomyMode = ${value}`);
        } else if (key === "provider" && (value === "claude" || value === "codex" || value === "gemini")) {
          const saved = saveUltronConfig({ defaultProvider: value }, { scope, projectRoot });
          console.log(`Configuração salva em ${saved.path}: defaultProvider = ${value}`);
        } else {
          console.error(
            "Uso:\n  ultron config set interaction auto|direct|conversational [--project]\n  ultron config set autonomy safe|assisted|autonomous [--project]\n  ultron config set provider claude|codex|gemini [--project]"
          );
          process.exitCode = 1;
        }
        break;
      }
      console.error("Uso: ultron config show | set <interaction|autonomy|provider> <valor>");
      process.exitCode = 1;
      break;
    }

    case "sessions": {
      const sm = new SessionManager(projectRoot, memory);
      const list = sm.list(20);
      if (list.length === 0) {
        console.log("\nNenhuma sessão salva ainda. Inicie uma conversa com 'ultron' ou 'ultron ui'.\n");
        break;
      }
      console.log("\nSessões Salvas do Ultron:\n");
      for (const s of list) {
        console.log(`  ${s.id}  [${s.last_provider ?? "?"}] (${s.message_count} msgs) — ${s.title}`);
        console.log(`    Atualizada: ${s.updated_at}${s.summary ? " · [resumo compactado ativo]" : ""}`);
      }
      console.log("\nPara retomar: ultron resume <session_id>  (ou 'ultron resume' para a última)\n");
      break;
    }

    case "resume": {
      const targetId = positional[0] ?? "latest";
      void runUltronTui(projectRoot, { resumeSessionId: targetId });
      break;
    }

    case "rm-session": {
      const targetId = positional[0];
      if (!targetId) {
        console.error("Uso: ultron rm-session <session_id>");
        process.exitCode = 1;
        return;
      }
      const sm = new SessionManager(projectRoot, memory);
      const del = sm.delete(targetId);
      console.log(del.deleted ? `Sessão removida: ${targetId}` : `Sessão não encontrada: ${targetId}`);
      break;
    }

    case "ui": {
      const port = typeof flags.port === "string" ? Number(flags.port) : 4310;
      startDashboardServer({ projectRoot, port });
      break;
    }

    case "logs": {
      if (flags.clear) {
        const res = clearLogs(projectRoot);
        console.log(`Logs limpos (${res.clearedFiles} arquivo(s) removido(s)).`);
        break;
      }
      const level =
        typeof flags.level === "string" && ["debug", "info", "warn", "error"].includes(flags.level)
          ? (flags.level as "debug" | "info" | "warn" | "error")
          : undefined;
      const component = typeof flags.component === "string" ? flags.component : undefined;
      const traceId = typeof flags.trace === "string" ? flags.trace : undefined;
      const search = typeof flags.search === "string" ? flags.search : undefined;
      const limit = typeof flags.limit === "string" ? Math.max(1, Number(flags.limit) || 30) : 30;
      const asJson = Boolean(flags.json);
      const follow = Boolean(flags.follow || flags.f);

      const printEntry = (e: ReturnType<typeof readRecentLogs>[number]): void => {
        if (asJson) {
          console.log(JSON.stringify(e));
          return;
        }
        const color =
          e.level === "error"
            ? "\x1b[31m"
            : e.level === "warn"
              ? "\x1b[33m"
              : e.level === "debug"
                ? "\x1b[90m"
                : "\x1b[32m";
        const time = e.timestamp.slice(11, 19);
        const tid = e.traceId ? ` \x1b[90m[${e.traceId.slice(0, 8)}]\x1b[0m` : "";
        console.log(
          `\x1b[90m${time}\x1b[0m ${color}${e.level.toUpperCase().padEnd(5)}\x1b[0m \x1b[36m${e.component.padEnd(9)}\x1b[0m${tid} ${e.message}`
        );
      };

      const entries = readRecentLogs(projectRoot, { limit, level, component, traceId, search }).reverse();
      if (entries.length === 0 && !follow) {
        console.log(`Nenhum log encontrado em ${getLogFilePath(projectRoot)}.`);
        break;
      }
      for (const e of entries) printEntry(e);

      if (follow) {
        const logPath = getLogFilePath(projectRoot);
        let offset = fs.existsSync(logPath) ? fs.statSync(logPath).size : 0;
        console.log(`\x1b[90m--- acompanhando ${logPath} (Ctrl+C para sair) ---\x1b[0m`);
        const timer = setInterval(() => {
          try {
            if (!fs.existsSync(logPath)) return;
            const size = fs.statSync(logPath).size;
            if (size < offset) offset = 0; // rotated
            if (size === offset) return;
            const fd = fs.openSync(logPath, "r");
            const buf = Buffer.alloc(size - offset);
            fs.readSync(fd, buf, 0, buf.length, offset);
            fs.closeSync(fd);
            offset = size;
            for (const line of buf.toString("utf8").split(/\r?\n/)) {
              if (!line.trim().startsWith("{")) continue;
              try {
                const parsed = JSON.parse(line) as ReturnType<typeof readRecentLogs>[number];
                if (level && parsed.level !== level) continue;
                if (component && parsed.component !== component) continue;
                if (traceId && !(parsed.traceId ?? "").startsWith(traceId)) continue;
                printEntry(parsed);
              } catch {
                // ignore
              }
            }
          } catch {
            // ignore transient read error
          }
        }, 600);
        process.once("SIGINT", () => {
          clearInterval(timer);
          process.exit(0);
        });
      }
      break;
    }

    case "tui": {
      void runUltronTui(projectRoot);
      break;
    }

    case "chat": {
      void runInteractiveChat({
        initialPrompt: positional.join(" ").trim() || undefined,
        projectRoot,
        provider: typeof flags.provider === "string" ? (flags.provider as ProviderId) : undefined,
        model: typeof flags.model === "string" ? flags.model : undefined,
        includeProjectContext: Boolean(flags.context),
      });
      break;
    }

    default:
      console.error(`Comando desconhecido: "${command}".`);
      printHelp();
      process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`[Ultron Erro] ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
