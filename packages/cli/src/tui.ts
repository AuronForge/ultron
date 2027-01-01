import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { stdin as input, stdout as output } from "node:process";
import readline from "node:readline/promises";
import {
  AutonomyMode,
  DEFAULT_GUARDRAIL_CONFIG,
  InteractionStyle,
  isSensitiveFilePath,
  MeterMode,
  ProviderId,
  redactSecrets,
} from "@ultron/shared";
import {
  AgentStreamEvent,
  buildObservabilitySnapshot,
  CircuitBreakerRegistry,
  decideExecutionPlan,
  detectProviders,
  discoverMcpServers,
  EvaluatorClient,
  formatMcpAwarenessDirective,
  getModelContextWindow,
  globalProcessWatchdog,
  GuardrailsEngine,
  LeadOrchestrator,
  listAvailableModels,
  loadUltronConfig,
  logStructuredEvent,
  McpMemoryClient,
  probeMcpServer,
  ProviderRunner,
  readRecentLogs,
  resolveInteractionStyle,
  resolveModelForProvider,
  saveUltronConfig,
  SessionManager,
  startTraceSpan,
  syncMcpServersToProviders,
  TaskRouter,
  writeUnifiedMcpConfig,
} from "@ultron/harness";

import {
  ANSI,
  appendCliHistory,
  ArrowSelectItem,
  createMultilineInputController,
  createTuiCompleter,
  extractLastCodeBlock,
  extractMarkdownLinks,
  formatContextWindowMeter,
  formatGitNumstatSummary,
  formatTokenBudgetMeter,
  formatToolActivityLine,
  formatTurnFooter,
  loadCliHistory,
  playCompletionSound,
  renderCard,
  renderColoredGitDiff,
  renderDevinModelsPanel,
  renderMarkdownResponse,
  renderPromptBottomRule,
  renderPromptHeader,
  renderWelcomeBanner,
  runArrowSelect,
  setTerminalTitle,
  SLASH_MENU_ITEMS,
  startLiveSpinner,
} from "./tui-renderer.js";

const C = ANSI;

interface ChatTurn {
  role: "user" | "assistant";
  content: string;
  provider?: ProviderId;
  timestamp: string;
}

interface SubagentRecord {
  id: string;
  title: string;
  provider?: ProviderId;
  status: string;
  score?: number;
  durationMs?: number;
  logs: string[];
  output: string;
}

interface SessionFork {
  id: string;
  createdAt: string;
  turns: ChatTurn[];
}

function getGitBranch(cwd: string): string {
  try {
    return execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "no-git";
  }
}

function getGitNumstat(cwd: string): string {
  try {
    return execFileSync("git", ["diff", "--numstat"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

function getGitDiffText(cwd: string): string {
  try {
    const unstaged = execFileSync("git", ["diff"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (unstaged) return unstaged;
    return execFileSync("git", ["diff", "--cached"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

function copyClipboard(text: string): boolean {
  if (process.platform === "win32") {
    const res = spawnSync("clip", [], { input: text, encoding: "utf8" });
    return res.status === 0;
  }
  return false;
}

function openExternalTarget(rawUrl: string): boolean {
  let target = rawUrl.trim();
  if (/^file:\/\/\/[A-Za-z]:/i.test(target)) {
    target = decodeURIComponent(target.replace(/^file:\/\/\//i, "")).replace(/\//g, "\\");
  }
  if (process.platform === "win32") {
    const res = spawnSync("cmd.exe", ["/c", "start", "", target], {
      stdio: "ignore",
      windowsHide: true,
    });
    return res.status === 0;
  }
  const opener = process.platform === "darwin" ? "open" : "xdg-open";
  const res = spawnSync(opener, [target], { stdio: "ignore" });
  return res.status === 0;
}

function drawCard(title: string, lines: string[], borderColor = C.cyan): void {
  console.log(renderCard(title, lines, borderColor));
}

function expandAtFileMentions(
  text: string,
  workspaceDirs: string[]
): { expandedPrompt: string; attachedFiles: string[]; blockedFiles: string[] } {
  const regex = /@([a-zA-Z0-9_./\\-]+)/g;
  const attachedFiles: string[] = [];
  const blockedFiles: string[] = [];
  const fileBlocks: string[] = [];
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    const rel = match[1];
    if (isSensitiveFilePath(rel, DEFAULT_GUARDRAIL_CONFIG.sensitiveFilePatterns)) {
      blockedFiles.push(rel);
      continue;
    }
    for (const dir of workspaceDirs) {
      const candidate = path.resolve(dir, rel);
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        const raw = fs.readFileSync(candidate, "utf8").slice(0, 6000);
        const safe = redactSecrets(raw).sanitized;
        attachedFiles.push(rel);
        fileBlocks.push(`### Arquivo anexado: \`${rel}\`\n\`\`\`\n${safe}\n\`\`\``);
        break;
      }
    }
  }

  if (fileBlocks.length === 0) {
    return { expandedPrompt: text, attachedFiles, blockedFiles };
  }
  return {
    expandedPrompt: `${text}\n\n## Arquivos Referenciados (@file)\n${fileBlocks.join("\n\n")}`,
    attachedFiles,
    blockedFiles,
  };
}

export async function runUltronTui(
  projectRoot: string,
  options: { resumeSessionId?: string } = {}
): Promise<void> {
  const router = new TaskRouter();
  const runner = new ProviderRunner();
  const evaluator = new EvaluatorClient();
  const memory = new McpMemoryClient(projectRoot);
  const sessions = new SessionManager(projectRoot, memory);

  const initialCfg = loadUltronConfig(projectRoot);
  let autonomyMode: AutonomyMode = initialCfg.autonomyMode;
  let interactionStyle: InteractionStyle = initialCfg.interactionStyle;
  let planMode = false;
  let soundEnabled = true;
  let meterMode: MeterMode = initialCfg.meterMode ?? "context";
  const fallbackBudget = initialCfg.tokenBudget ?? 500_000;
  const tokenBudgets: Record<ProviderId, number> = {
    claude: initialCfg.tokenBudgets?.claude ?? fallbackBudget,
    codex: initialCfg.tokenBudgets?.codex ?? fallbackBudget,
    gemini: initialCfg.tokenBudgets?.gemini ?? Math.max(fallbackBudget, 1_000_000),
  };
  const usedTokensByProvider: Record<ProviderId, number> = {
    claude: 0,
    codex: 0,
    gemini: 0,
  };
  try {
    const initUsage = evaluator.getUsageSummary(projectRoot, 10) as {
      by_provider?: Array<{ provider: string; tokens_est?: number }>;
    };
    for (const bp of initUsage?.by_provider ?? []) {
      const p = bp.provider?.toLowerCase();
      if (p === "claude" || p === "codex" || p === "gemini") {
        usedTokensByProvider[p] = Math.max(0, Number(bp.tokens_est ?? 0) || 0);
      }
    }
  } catch {
    // Non-fatal if usage ledger is not initialized yet
  }
  let pinnedProvider: ProviderId | undefined = undefined;
  let pinnedModel: string | undefined = undefined;
  let customMaxTimeoutMs: number | undefined = undefined;
  let activeProvider: ProviderId = initialCfg.defaultProvider ?? "claude";
  let activeModel = resolveModelForProvider(activeProvider, undefined, projectRoot);
  const workspaceDirs: string[] = [path.resolve(projectRoot)];
  const subagents = new Map<string, SubagentRecord>();
  const subagentOrder: string[] = [];
  let chatHistory: ChatTurn[] = [];
  let lastAssistantOutput = "";
  let queuedCommand: string | null = null;
  const forks: SessionFork[] = [];

  const setIdleTitle = (): void => {
    setTerminalTitle(
      `◆ Ultron · ${path.basename(projectRoot)} (${getGitBranch(projectRoot)}) · ${activeProvider.toUpperCase()}`
    );
  };

  // Persistent session state (auto-saved on every turn)
  let currentSessionId: string | null = null;
  let currentSessionTitle = "Nova Sessão";
  let currentSessionSummary = "";

  function loadSessionIntoTui(sessionId: string): boolean {
    try {
      const ctx = sessions.getContext(sessionId, 6, false);
      currentSessionId = ctx.session.id;
      currentSessionTitle = ctx.session.title;
      currentSessionSummary = ctx.summary;
      if (ctx.session.last_provider && ["claude", "codex", "gemini"].includes(ctx.session.last_provider)) {
        activeProvider = ctx.session.last_provider as ProviderId;
      }
      if (ctx.session.last_model) {
        activeModel = ctx.session.last_model;
      }
      chatHistory = ctx.recent_messages.map((m) => ({
        role: m.role === "assistant" ? "assistant" : "user",
        content: m.content,
        provider: (m.provider as ProviderId | undefined) ?? undefined,
        timestamp: m.created_at,
      }));
      return true;
    } catch {
      return false;
    }
  }

  if (options.resumeSessionId) {
    if (options.resumeSessionId === "latest") {
      const list = sessions.list(1);
      if (list[0]) loadSessionIntoTui(list[0].id);
    } else {
      loadSessionIntoTui(options.resumeSessionId);
    }
  }

  const getGuardrails = () => new GuardrailsEngine({ autonomyMode });

  const multilineInput = createMultilineInputController(input);
  globalProcessWatchdog.installShutdownHooks(() => {
    multilineInput.dispose();
  });
  const rl = readline.createInterface({
    input: multilineInput.stream,
    output,
    terminal: Boolean(input.isTTY),
    crlfDelay: Infinity,
    history: loadCliHistory(),
    historySize: 200,
    completer: createTuiCompleter(workspaceDirs),
  });
  let lastSigintAt = 0;

  const handleSigint = (): void => {
    const now = Date.now();
    if (now - lastSigintAt <= 3000) {
      console.log(`\n${C.cyan}Encerrando Ultron CLI. Até logo!${C.reset}`);
      multilineInput.dispose();
      rl.close();
      process.exit(0);
    }
    lastSigintAt = now;
    console.log(`\n${C.gold}Se quiser sair, clique novamente em Ctrl + C (ou digite /exit).${C.reset}`);
  };
  rl.on("SIGINT", handleSigint);
  process.on("SIGINT", handleSigint);

  function renderHeader(): void {
    const providers = detectProviders();
    const activeCount = providers.filter((p) => p.installed).length;
    const branch = getGitBranch(projectRoot);
    const mcps = discoverMcpServers(projectRoot);

    console.log(
      renderWelcomeBanner({
        version: "1.2.1",
        workspaceName: path.basename(projectRoot),
        workspacePath: projectRoot,
        branch,
        activeProvidersCount: activeCount,
        totalProvidersCount: providers.length,
        activeProvider,
        activeModel,
        autoRoute: !pinnedProvider,
        autonomyMode,
        planMode,
        mcpNames: mcps.map((m) => m.name),
      })
    );
  }

  function estimateSessionContextTokens(): number {
    const summaryChars = currentSessionSummary.length;
    const historyChars = chatHistory.reduce((acc, t) => acc + t.content.length, 0);
    return Math.round((summaryChars + historyChars) / 4);
  }

  function renderStatusLine(): void {
    console.log(
      renderPromptHeader({
        sessionId: currentSessionId,
        autonomyMode,
        planMode,
        interactionStyle,
        activeProvider,
        autoRoute: !pinnedProvider,
        subagentsCount: subagentOrder.length,
        turnsCount: chatHistory.length,
        meterMode,
        usedTokens: usedTokensByProvider[activeProvider],
        tokenBudget: tokenBudgets[activeProvider],
        contextUsedTokens: estimateSessionContextTokens(),
        contextWindowTokens: getModelContextWindow(activeProvider, activeModel),
      })
    );
  }

  function printShortcuts(): void {
    drawCard("SLASH COMMANDS & ATALHOS (ESTILO DEVIN CLI)", [
      `${C.cyan}Fluxo & Modos:${C.reset}`,
      `  /model [id]        Lista modelos disponíveis ou troca o modelo ativo`,
      `  /provider <id>     Troca provedor (claude | codex | gemini) mantendo contexto`,
      `  /plan              Alterna modo de planejamento (arquitetura antes do código)`,
      `  /mode <m>          Altera autonomia: safe | assisted | autonomous`,
      `  /direct /conv      Alterna resposta direta (sem perguntas) vs conversacional`,
      `  /budget [valor]    Exibe ou define o orçamento de tokens comprados (ex: 500k, 1m)`,
      `  /config            Exibe configuração persistida (.ultron/config.json)`,
      `  /ask <pergunta>    Consulta rápida one-shot sem entrar em modo execução`,
      `  /btw <pergunta>    Consulta lateral (sidechain) sem poluir o histórico principal`,
      `${C.cyan}Sessão & Contexto:${C.reset}`,
      `  /resume [id]       Lista sessões anteriores ou retoma uma sessão salva`,
      `  /new [título]      Inicia uma nova sessão limpa (anterior fica salva)`,
      `  /rename <título>   Renomeia a sessão atual`,
      `  /compact           Compacta turnos antigos no resumo p/ evitar context rot`,
      `  /rm-session <id>   Remove permanentemente uma sessão salva`,
      `  /handoff [prov]    Gera Context Pack sanitizado (DLP+RAG) e copia p/ clipboard`,
      `  /fork              Cria snapshot da sessão atual para explorar alternativas`,
      `  /revert            Volta a conversa para um turno anterior`,
      `  /export [arq.md]   Exporta o histórico da sessão em Markdown`,
      `  @caminho/arquivo   Anexa arquivo local ao prompt (com DLP automático)`,
      `${C.cyan}Workspace, MCP & Subagentes:${C.reset}`,
      `  /workspace         Lista diretórios do workspace e branch Git`,
      `  /add-dir <dir>     Adiciona diretório extra ao contexto do workspace`,
      `  /mcp               Exibe status do servidor MCP e tools disponíveis`,
      `  /demo              Dispara DAG paralelo ao vivo com cards de execução`,
      `  /agents  /1../9    Lista e inspeciona a saída de cada subagente`,
      `  !<comando>         Executa shell protegido pelo GuardrailsEngine`,
      `  /clear  /exit      Limpa tela ou encerra (também Ctrl+C 2x / sair / encerrar)`,
    ]);
    console.log("");
  }

  function handleLiveEvent(ev: AgentStreamEvent): void {
    const color =
      ev.status === "done"
        ? C.green
        : ev.status === "warn"
          ? C.gold
          : ev.status === "error"
            ? C.red
            : C.sky;
    const glyph = ev.status === "done" ? "✓" : ev.status === "warn" ? "▲" : ev.status === "error" ? "✕" : "▸";
    console.log(`  ${color}${glyph} [${ev.agentId}]${C.reset} ${ev.text}`);

    if (ev.agentId !== "main") {
      let rec = subagents.get(ev.agentId);
      if (!rec) {
        rec = {
          id: ev.agentId,
          title: ev.title ?? ev.agentId,
          provider: ev.provider,
          status: ev.status ?? "running",
          logs: [],
          output: "",
        };
        subagents.set(ev.agentId, rec);
        subagentOrder.push(ev.agentId);
      }
      rec.status = ev.status ?? rec.status;
      if (ev.provider) rec.provider = ev.provider;
      if (ev.score !== undefined) rec.score = ev.score;
      if (ev.durationMs !== undefined) rec.durationMs = ev.durationMs;
      rec.logs.push(ev.text);
      if (ev.output) rec.output = ev.output;
    }
  }

  function printSubagents(): void {
    if (subagentOrder.length === 0) {
      console.log(`${C.gray}Nenhum subagente executado ainda. Rode /demo para disparar em paralelo.${C.reset}\n`);
      return;
    }
    const lines = subagentOrder.map((id, idx) => {
      const r = subagents.get(id)!;
      const badge = r.status === "done" ? `${C.green}✓` : r.status === "error" ? `${C.red}✕` : `${C.gold}●`;
      const score = r.score !== undefined ? ` · ${r.score}/100` : "";
      return `[${idx + 1}] ${badge} ${r.id}${C.reset} (${(r.provider ?? "?").toUpperCase()}${score}) — ${r.title}`;
    });
    drawCard("SUBAGENTES (DIGITE /1, /2... PARA INSPECIONAR)", lines, C.sky);
    console.log("");
  }

  async function executeModelTurn(
    userInput: string,
    opts: { sidechain?: boolean; oneShot?: boolean } = {}
  ): Promise<void> {
    const { expandedPrompt, attachedFiles, blockedFiles } = expandAtFileMentions(userInput, workspaceDirs);
    if (attachedFiles.length > 0) {
      console.log(`${C.sky}  📎 Anexado(s) via @file (DLP OK): ${attachedFiles.join(", ")}${C.reset}`);
    }
    if (blockedFiles.length > 0) {
      console.log(`${C.gold}  🛡 DLP bloqueou arquivo(s) sensível(is): ${blockedFiles.join(", ")}${C.reset}`);
    }

    // Pre-execution Meta-Harness decision round (provider + model tier + effort + mode + Quota Guard)
    const lastAssistantMsg = [...chatHistory].reverse().find((t) => t.role === "assistant")?.content;
    const plan = decideExecutionPlan({
      prompt: userInput,
      projectRoot,
      configuredStyle: interactionStyle,
      pinnedProvider,
      pinnedModel,
      previousAssistantMessage: lastAssistantMsg,
      router,
      evaluator,
    });
    activeProvider = plan.provider;
    activeModel = plan.model;
    const effectiveStyle = plan.interactionStyle;
    const cat = plan.category;

    const tempHistory: ChatTurn[] = opts.oneShot
      ? [{ role: "user", content: expandedPrompt, timestamp: new Date().toISOString() }]
      : [...chatHistory, { role: "user", content: expandedPrompt, timestamp: new Date().toISOString() }];

    const mcpHub = writeUnifiedMcpConfig(projectRoot, {
      excludeSources: ["claude", "project"],
    });
    const mcpDirective = formatMcpAwarenessDirective(mcpHub.servers);

    const systemDirective = [
      "Você é o Ultron CLI (estilo Devin CLI), assistente multi-provedor no terminal.",
      mcpDirective,
      planMode
        ? "MODO PLAN ATIVO: produza um plano estruturado (objetivo, etapas, riscos, arquivos afetados) antes de qualquer implementação."
        : effectiveStyle === "direct"
          ? "MODO DIRETO ATIVO: entregue imediatamente a resposta final pronta para uso, sem fazer perguntas de clarificação."
          : "MODO CONVERSACIONAL ATIVO: se faltarem detalhes importantes (nome, tom, requisitos), faça de 1 a 3 perguntas curtas antes da resposta final.",
      opts.sidechain
        ? "Esta é uma pergunta lateral (/btw): responda de forma curta e objetiva sem mudar o rumo principal."
        : "",
    ]
      .filter(Boolean)
      .join("\n");

    const recentTurns = tempHistory.slice(-6);
    const transcript = recentTurns
      .map((t, idx) => {
        const isLatest = idx === recentTurns.length - 1;
        const body =
          !isLatest && t.content.length > 3500
            ? `${t.content.slice(0, 3500)}\n… [trecho condensado p/ economia de tokens]`
            : t.content;
        return t.role === "user" ? `Usuário: ${body}` : `Ultron: ${body}`;
      })
      .join("\n\n");
    const summarySection = currentSessionSummary
      ? `## Resumo Compactado de Turnos Anteriores\n${currentSessionSummary}\n\n`
      : "";
    const fullPrompt = `${systemDirective}\n\n${summarySection}${transcript}\n\nUltron:`;

    const providersToTry: ProviderId[] = plan.fallbackChain;
    const beforeNumstat = getGitNumstat(projectRoot);

    const start = Date.now();
    const turnSpan = startTraceSpan(projectRoot, {
      name: opts.sidechain ? "tui.btw" : "tui.turn",
      component: "tui",
      provider: plan.provider,
      model: plan.model,
      attrs: { category: cat, effort: plan.effort, style: effectiveStyle },
    });
    logStructuredEvent(projectRoot, {
      level: "info",
      component: "tui",
      event: "meta_harness_plan",
      traceId: turnSpan.traceId,
      spanId: turnSpan.spanId,
      provider: plan.provider,
      model: plan.model,
      message: `Pré-decisão: ${plan.provider.toUpperCase()} (${plan.model ?? "default"}) · effort=${plan.effort} · cat=${cat}`,
      attrs: { fallbackChain: plan.fallbackChain, reasons: plan.reasons },
    });
    const styleNote =
      interactionStyle === "auto"
        ? `modo=${effectiveStyle} (auto:${plan.ambiguity?.score ?? 0})`
        : `modo=${effectiveStyle}`;
    const effectiveIdleMs = customMaxTimeoutMs
      ? Math.min(customMaxTimeoutMs, Math.max(plan.idleTimeoutMs, Math.round(customMaxTimeoutMs / 2)))
      : plan.idleTimeoutMs;
    const effectiveMaxMs = customMaxTimeoutMs ?? plan.maxTimeoutMs;
    const timeoutTag = `timeout=${Math.round(effectiveIdleMs / 60000)}m idle/${Math.round(effectiveMaxMs / 60000)}m max`;

    console.log("");
    console.log(
      `${C.dim}  ◆ Meta-Harness:${C.reset} ${C.sky}${plan.provider.toUpperCase()}${C.reset}${plan.model ? ` ${C.gray}(${plan.model} · ${plan.modelTier})${C.reset}` : ""} ${C.dim}· esforço=${plan.effort} · ${styleNote} · ${cat} · ${timeoutTag}${opts.sidechain ? " · /btw" : ""}${C.reset}`
    );
    if (plan.reasons.length > 0) {
      console.log(`${C.gray}    ↳ ${plan.reasons.join(" | ")}${C.reset}`);
    }

    for (let i = 0; i < providersToTry.length; i++) {
      const prov = providersToTry[i];
      const model =
        prov === plan.provider ? plan.model : resolveModelForProvider(prov, undefined, projectRoot);
      const toolsUsed: string[] = [];
      setTerminalTitle(`✻ Ultron · ${prov.toUpperCase()} trabalhando…`);
      const spinner = startLiveSpinner(
        `${C.sky}${prov.toUpperCase()}${C.reset}${model ? ` ${C.gray}(${model})${C.reset}` : ""} trabalhando…`
      );
      const res = await runner.runAsync(prov, fullPrompt, {
        cwd: projectRoot,
        model,
        effort: plan.effort,
        mcpConfigPath: mcpHub.extraServers.length > 0 ? mcpHub.configPath : undefined,
        mcpServerNames: mcpHub.servers.map((s) => s.name),
        idleTimeoutMs: effectiveIdleMs,
        maxTimeoutMs: effectiveMaxMs,
        guardrails: getGuardrails(),
        traceId: turnSpan.traceId,
        parentSpanId: turnSpan.spanId,
        onToolActivity: (ev) => {
          toolsUsed.push(ev.toolName);
          spinner.logAbove(formatToolActivityLine(ev.toolName, ev.detail));
        },
      });
      spinner.stop();

      if (res.ok && res.output) {
        if (!opts.sidechain && !opts.oneShot) {
          chatHistory.push({ role: "user", content: userInput, timestamp: new Date().toISOString() });
          chatHistory.push({
            role: "assistant",
            content: res.output,
            provider: prov,
            timestamp: new Date().toISOString(),
          });
          // Auto-save persistent session to SQLite MCP
          try {
            if (!currentSessionId) {
              const created = sessions.create(userInput.slice(0, 80), prov, model);
              currentSessionId = created.id;
              currentSessionTitle = created.title;
            }
            sessions.appendMessage({
              sessionId: currentSessionId,
              role: "user",
              content: userInput,
              provider: prov,
              model,
            });
            const savedReply = sessions.appendMessage({
              sessionId: currentSessionId,
              role: "assistant",
              content: res.output,
              provider: prov,
              model,
            });
            if (savedReply.auto_compacted) {
              const refreshed = sessions.getContext(currentSessionId, 6, false);
              currentSessionSummary = refreshed.summary;
              chatHistory = refreshed.recent_messages.map((m) => ({
                role: m.role === "assistant" ? "assistant" : "user",
                content: m.content,
                provider: (m.provider as ProviderId | undefined) ?? undefined,
                timestamp: m.created_at,
              }));
              console.log(`${C.gold}  ⚡ Auto-compactação executada para manter a janela de contexto fresca.${C.reset}`);
            }
          } catch {
            // Non-fatal if DB write fails
          }
        }
        const elapsed = ((Date.now() - start) / 1000).toFixed(1);
        turnSpan.end("ok", {
          provider: prov,
          model,
          attrs: { fallbackUsed: i > 0, toolsCount: toolsUsed.length, usageTokens: res.usageTokens },
        });
        const estInputTokens = Math.max(1, Math.round(fullPrompt.length / 4));
        const turnTokens =
          res.usageTokens && res.usageTokens > 0
            ? res.usageTokens
            : Math.max(1, Math.round((fullPrompt.length + res.output.length) / 4));
        usedTokensByProvider[prov] = (usedTokensByProvider[prov] ?? 0) + turnTokens;
        try {
          evaluator.recordUsageEvent({
            projectRoot,
            provider: prov,
            action: "tui_turn",
            model: model ?? "",
            inputTokens: estInputTokens,
            outputTokens: Math.max(1, turnTokens - estInputTokens),
          });
        } catch {
          // Non-blocking usage ledger update
        }
        lastAssistantOutput = res.output;
        setIdleTitle();
        playCompletionSound("done", soundEnabled);
        console.log("");
        console.log(renderMarkdownResponse(res.output));
        console.log("");
        console.log(
          formatTurnFooter({
            elapsedSec: elapsed,
            provider: prov,
            model,
            modelTier: prov === plan.provider ? plan.modelTier : undefined,
            effort: plan.effort,
            sidechain: opts.sidechain,
            inputChars: fullPrompt.length,
            outputChars: res.output.length,
            toolsUsed,
          })
        );
        const afterNumstat = getGitNumstat(projectRoot);
        if (afterNumstat && afterNumstat !== beforeNumstat) {
          const diffSummary = formatGitNumstatSummary(afterNumstat);
          if (diffSummary) console.log(diffSummary);
        }
        console.log("");
        return;
      }

      const failReason = res.quotaExceeded
        ? "limite de quota/sessão atingido"
        : (res.stderr || res.output || "erro desconhecido").split(/\r?\n/)[0].slice(0, 100);

      if (res.quotaExceeded) {
        try {
          evaluator.recordUsageEvent({
            projectRoot,
            provider: prov,
            action: "quota_error",
            model: model ?? "",
            quotaHit: true,
            note: failReason,
          });
        } catch {
          // Non-blocking telemetry
        }
      }

      if (i < providersToTry.length - 1) {
        logStructuredEvent(projectRoot, {
          level: "warn",
          component: "tui",
          event: "provider_fallback",
          traceId: turnSpan.traceId,
          spanId: turnSpan.spanId,
          provider: prov,
          model,
          status: "warn",
          message: `Fallback de ${prov.toUpperCase()} para ${providersToTry[i + 1].toUpperCase()}: ${failReason}`,
          attrs: { nextProvider: providersToTry[i + 1], quotaExceeded: res.quotaExceeded },
        });
        console.log(
          `${C.gold}  ▲ Fallback: ${prov.toUpperCase()} falhou (${failReason}); continuando em ${providersToTry[i + 1].toUpperCase()}...${C.reset}`
        );
      } else {
        turnSpan.end("error", {
          provider: prov,
          model,
          errorMessage: failReason,
          attrs: { fallbackUsed: i > 0, quotaExceeded: res.quotaExceeded },
        });
        setIdleTitle();
        playCompletionSound("error", soundEnabled);
        console.log(`${C.red}  ✕ Nenhum provedor respondeu: ${res.stderr || res.output}${C.reset}\n`);
      }
    }
  }

  renderHeader();
  setIdleTitle();
  if (currentSessionId) {
    drawCard(`SESSÃO RETOMADA · ${currentSessionId}`, [
      `${C.white}Título:${C.reset} ${currentSessionTitle}`,
      currentSessionSummary ? `${C.gray}Resumo compactado ativo (${currentSessionSummary.length} chars)${C.reset}` : `${C.gray}${chatHistory.length} mensagens recentes carregadas.${C.reset}`,
    ], C.green);
    console.log("");
  }

  try {
    while (true) {
      let line: string;
      if (queuedCommand) {
        line = queuedCommand;
        queuedCommand = null;
      } else {
        renderStatusLine();
        try {
          // Use standard 16-color ASCII prompt (`> `) to prevent Windows ConHost/readline
          // cursor-row drift & line duplication when pasting/editing long wrapped prompts.
          line = await rl.question("\x1b[36m>\x1b[0m ");
        } catch {
          break;
        }
      }

      // Support trailing backslash (`\`), Shift+Enter, Alt+Enter, or Ctrl+J for clean multi-line continuation
      while (line.endsWith("\\")) {
        let nextLine = "";
        try {
          nextLine = await rl.question("\x1b[90m... \x1b[0m");
        } catch {
          break;
        }
        line = `${line.slice(0, -1)}\n${nextLine}`;
      }

      const expandedInput = multilineInput.expandPastedBlocks(line);
      multilineInput.clearPastedBlocks();
      const trimmed = expandedInput.trim();
      if (trimmed) {
        console.log(renderPromptBottomRule());
        appendCliHistory(trimmed);
      }
      lastSigintAt = 0;
      if (!trimmed) continue;

      if (trimmed === "/paste") {
        console.log(
          `${C.sky}  ◆ Modo Multi-Linha (/paste): cole seu texto abaixo. Digite ${C.bold}/end${C.reset}${C.sky} em uma linha própria para enviar (ou ${C.bold}/cancel${C.reset}${C.sky} para cancelar).${C.reset}`
        );
        const pastedLines: string[] = [];
        let cancelled = false;
        while (true) {
          let pLine = "";
          try {
            pLine = await rl.question("\x1b[90m| \x1b[0m");
          } catch {
            cancelled = true;
            break;
          }
          if (pLine.trim() === "/end") break;
          if (pLine.trim() === "/cancel") {
            cancelled = true;
            break;
          }
          pastedLines.push(pLine);
        }
        const combined = pastedLines.join("\n").trim();
        if (cancelled || !combined) {
          console.log(`${C.gray}  (entrada multi-linha cancelada)${C.reset}\n`);
          continue;
        }
        appendCliHistory(combined.replace(/\s+/g, " ").slice(0, 240));
        await executeModelTurn(combined);
        continue;
      }

      if (/^\/?(?:sair|encerrar|fechar|tchau|exit|quit)[!.\s]*$/i.test(trimmed)) {
        console.log(`${C.cyan}Encerrando Ultron CLI. Até logo!${C.reset}`);
        break;
      }

      if (trimmed === "/" || trimmed === "/menu" || trimmed === "/?") {
        if (input.isTTY && output.isTTY) {
          rl.pause();
          multilineInput.setSuspended(true);
          const pickedCmd = await runArrowSelect(
            "MENU DE COMANDOS ULTRON (↑/↓ navegar · Enter executar · Esc voltar)",
            SLASH_MENU_ITEMS.map((item) => ({
              label: item.command,
              sublabel: item.description,
              badge: `${C.sky}[${item.category}]${C.reset}`,
              value: item.command,
            }))
          );
          multilineInput.setSuspended(false);
          rl.resume();
          if (pickedCmd) {
            queuedCommand = pickedCmd;
          }
          continue;
        }
        printShortcuts();
        continue;
      }

      if (trimmed === "/health" || trimmed.startsWith("/health ")) {
        const sub = trimmed.slice(7).trim();
        const cbRegistry = new CircuitBreakerRegistry(projectRoot);
        if (sub.startsWith("reset")) {
          const targetKey = sub.slice(5).trim() || "all";
          cbRegistry.reset(targetKey);
          console.log(`${C.green}✓ Circuit Breaker resetado para: ${targetKey}.${C.reset}\n`);
          continue;
        }
        const snap = buildObservabilitySnapshot(
          projectRoot,
          cbRegistry.listStates(),
          globalProcessWatchdog.getActiveCount()
        );
        const lines: string[] = [
          `${C.white}Spans:${C.reset} ${snap.totals.spans}  ${C.green}OK:${C.reset} ${snap.totals.ok}  ${C.red}Erros:${C.reset} ${snap.totals.errors} (${snap.totals.errorRatePct}%)  ${C.gold}Fallbacks:${C.reset} ${snap.totals.fallbacks}  ${C.red}Timeouts:${C.reset} ${snap.totals.timeouts}`,
          `${C.white}Watchdog:${C.reset} ${snap.totals.activeChildren} processo(s) ativo(s)  ${C.white}OTLP:${C.reset} ${snap.otlpEnabled ? `${C.green}● ATIVO (${snap.otlpEndpoint})${C.reset}` : `${C.gray}○ local (defina OTEL_EXPORTER_OTLP_ENDPOINT p/ exportar)${C.reset}`}`,
          "",
          `${C.bold}${C.white}Latência por Provedor (p50 / p95 / erro%):${C.reset}`,
        ];
        if (snap.byProvider.length === 0) {
          lines.push(`  ${C.gray}Nenhuma execução registrada ainda neste projeto.${C.reset}`);
        } else {
          for (const bp of snap.byProvider) {
            lines.push(
              `  ${C.sky}${bp.provider.toUpperCase().padEnd(7)}${C.reset} runs=${bp.total} · p50=${(bp.p50Ms / 1000).toFixed(1)}s · p95=${(bp.p95Ms / 1000).toFixed(1)}s · erro=${bp.errorRatePct}%`
            );
          }
        }
        lines.push("");
        lines.push(`${C.bold}${C.white}Circuit Breakers (Provedores & MCPs):${C.reset}`);
        if (snap.circuits.length === 0) {
          lines.push(`  ${C.green}● Todos os circuitos saudáveis (CLOSED)${C.reset}`);
        } else {
          for (const cb of snap.circuits) {
            const badge =
              cb.state === "OPEN"
                ? `${C.red}● OPEN     `
                : cb.state === "HALF_OPEN"
                  ? `${C.gold}◐ HALF_OPEN`
                  : `${C.green}● CLOSED   `;
            const errNote = cb.lastError ? ` — ${C.gray}${cb.lastError.slice(0, 56)}${C.reset}` : "";
            lines.push(
              `  ${badge}${C.reset} ${C.white}${cb.key.padEnd(20)}${C.reset} ok=${cb.totalSuccesses} fail=${cb.totalFailures}${errNote}`
            );
          }
        }
        lines.push(`${C.gray}Dica: /health reset [chave|all] · /logs [limit|error] · /trace [id]${C.reset}`);
        drawCard("OBSERVABILIDADE & RESILIÊNCIA (/HEALTH)", lines, C.cyan);
        console.log("");
        continue;
      }

      if (trimmed === "/logs" || trimmed.startsWith("/logs ")) {
        const arg = trimmed.slice(5).trim().toLowerCase();
        const isLevel = arg === "error" || arg === "warn" || arg === "info" || arg === "debug";
        const limit = !arg || isLevel ? 15 : Math.max(1, Math.min(50, Number(arg) || 15));
        const entries = readRecentLogs(projectRoot, {
          limit,
          level: isLevel ? arg : undefined,
        });
        if (entries.length === 0) {
          console.log(`${C.gray}Nenhum log estruturado encontrado em .ultron/logs/ultron.jsonl.${C.reset}\n`);
          continue;
        }
        const lines = entries.map((e) => {
          const lvlColor = e.level === "error" ? C.red : e.level === "warn" ? C.gold : C.green;
          const time = e.timestamp.slice(11, 19);
          const tid = e.traceId ? ` ${C.dim}[${e.traceId.slice(0, 8)}]${C.reset}` : "";
          return `${C.gray}${time}${C.reset} ${lvlColor}${e.level.toUpperCase().padEnd(5)}${C.reset} ${C.sky}${e.component.padEnd(8)}${C.reset}${tid} ${e.message}`;
        });
        drawCard(`LOGS ESTRUTURADOS JSONL (ÚLTIMOS ${entries.length})`, lines, C.sky);
        console.log("");
        continue;
      }

      if (trimmed === "/trace" || trimmed.startsWith("/trace ")) {
        const filterId = trimmed.slice(6).trim();
        const snap = buildObservabilitySnapshot(
          projectRoot,
          new CircuitBreakerRegistry(projectRoot).listStates(),
          globalProcessWatchdog.getActiveCount(),
          { maxTraces: 12 }
        );
        const traces = filterId
          ? snap.recentTraces.filter((t) => t.traceId.startsWith(filterId))
          : snap.recentTraces;
        if (traces.length === 0) {
          console.log(`${C.gray}Nenhum trace encontrado${filterId ? ` para "${filterId}"` : ""}.${C.reset}\n`);
          continue;
        }
        const lines: string[] = [];
        for (const t of traces.slice(0, 8)) {
          const icon = t.status === "ok" ? `${C.green}✓` : `${C.red}✕`;
          lines.push(
            `${icon}${C.reset} ${C.cyan}${t.traceId.slice(0, 12)}${C.reset} · ${C.white}${t.rootName}${C.reset} ${C.gray}(${(t.durationMs / 1000).toFixed(2)}s · ${t.spanCount} span(s))${C.reset}`
          );
          if (filterId) {
            for (const sp of t.spans) {
              const sIcon = sp.status === "ok" ? `${C.green}└─` : `${C.red}└─`;
              lines.push(
                `  ${sIcon}${C.reset} ${sp.name} ${C.gray}(${(sp.durationMs / 1000).toFixed(2)}s${sp.errorMessage ? ` · ${sp.errorMessage.slice(0, 60)}` : ""})${C.reset}`
              );
            }
          }
        }
        lines.push(`${C.gray}Use: /trace <prefixo-traceId> para expandir todos os spans.${C.reset}`);
        drawCard("TRACES DE EXECUÇÃO (/TRACE)", lines, C.cyan);
        console.log("");
        continue;
      }

      if (trimmed === "/status" || trimmed === "/doctor") {
        const statuses = detectProviders();
        const activeProvs = statuses.filter((s) => s.installed).length;
        const mcps = discoverMcpServers(projectRoot);
        const branch = getGitBranch(projectRoot);
        const dbExists = fs.existsSync(memory.getDbPath());
        const usage = evaluator.getUsageSummary(projectRoot, 5) as {
          active_quota_alerts?: Array<{ provider: string }>;
        };
        const quotaAlerts = usage.active_quota_alerts ?? [];
        const quotaLine =
          quotaAlerts.length === 0
            ? `${C.green}● Saudável (nenhum alerta ativo)${C.reset}`
            : `${C.gold}▲ Alerta ativo em: ${quotaAlerts.map((a) => a.provider.toUpperCase()).join(", ")}${C.reset}`;
        drawCard("ULTRON STATUS & HEALTH (/DOCTOR)", [
          `${C.white}Workspace:${C.reset}  ${projectRoot} ${C.cyan}(${branch})${C.reset}`,
          `${C.white}Provedores:${C.reset} ${C.green}${activeProvs}/${statuses.length} ativos${C.reset} ${C.gray}(${statuses.filter((s) => s.installed).map((s) => s.provider).join(", ")})${C.reset}`,
          `${C.white}MCP Hub:${C.reset}    ${C.green}${mcps.length} servidor(es)${C.reset} ${C.gray}(${mcps.map((m) => m.name).join(", ") || "nenhum"})${C.reset}`,
          `${C.white}Memória DB:${C.reset} ${dbExists ? `${C.green}● OK${C.reset}` : `${C.gold}○ não inicializado${C.reset}`} ${C.gray}(${memory.getDbPath()})${C.reset}`,
          `${C.white}Config:${C.reset}     mode=${C.cyan}${planMode ? "plan" : autonomyMode}${C.reset} · style=${C.gold}${interactionStyle}${C.reset} · route=${C.sky}${pinnedProvider ? `fixo:${pinnedProvider}` : "auto (Meta-Harness)"}${C.reset}`,
          `${C.white}Quota Guard:${C.reset} ${quotaLine}`,
        ], C.cyan);
        console.log("");
        continue;
      }

      if (trimmed === "/diff") {
        const diff = getGitDiffText(projectRoot);
        if (!diff) {
          console.log(`${C.gray}Nenhuma alteração Git pendente no workspace.${C.reset}\n`);
          continue;
        }
        const numstat = getGitNumstat(projectRoot);
        const summary = formatGitNumstatSummary(numstat);
        if (summary) console.log(summary);
        console.log("");
        console.log(renderColoredGitDiff(diff));
        console.log("");
        continue;
      }

      if (trimmed === "/open" || trimmed.startsWith("/open ")) {
        const sourceText =
          lastAssistantOutput ||
          [...chatHistory].reverse().find((t) => t.role === "assistant")?.content ||
          "";
        const links = extractMarkdownLinks(sourceText);
        if (links.length === 0) {
          console.log(`${C.gold}Nenhum link ou pasta encontrado na última resposta.${C.reset}\n`);
          continue;
        }
        const arg = trimmed.slice(5).trim();
        let chosen = links[0];
        if (arg) {
          const idx = Number(arg) - 1;
          if (!Number.isNaN(idx) && links[idx]) {
            chosen = links[idx];
          } else {
            const byMatch = links.find((l) => l.url.includes(arg) || l.label.toLowerCase().includes(arg.toLowerCase()));
            if (byMatch) chosen = byMatch;
          }
        } else if (links.length > 1 && input.isTTY && output.isTTY) {
          rl.pause();
          multilineInput.setSuspended(true);
          const picked = await runArrowSelect(
            "ABRIR LINK / PASTA (↑/↓ navegar · Enter abrir · Esc voltar)",
            links.map((l) => ({
              label: l.label,
              sublabel: l.url,
              badge: l.url.startsWith("file:") ? `${C.gold}📁${C.reset}` : `${C.sky}🌐${C.reset}`,
              value: l,
            }))
          );
          multilineInput.setSuspended(false);
          rl.resume();
          if (!picked) continue;
          chosen = picked;
        }
        const ok = openExternalTarget(chosen.url);
        console.log(
          ok
            ? `${C.green}✓ Abrindo: ${chosen.label} (${chosen.url})${C.reset}\n`
            : `${C.red}✕ Não foi possível abrir: ${chosen.url}${C.reset}\n`
        );
        continue;
      }

      if (trimmed === "/copy" || trimmed === "/copy code") {
        const sourceText =
          lastAssistantOutput ||
          [...chatHistory].reverse().find((t) => t.role === "assistant")?.content ||
          "";
        if (!sourceText) {
          console.log(`${C.gold}Nenhuma resposta do Ultron disponível para copiar ainda.${C.reset}\n`);
          continue;
        }
        const isCodeOnly = trimmed === "/copy code";
        const payload = isCodeOnly ? extractLastCodeBlock(sourceText) : sourceText;
        if (!payload) {
          console.log(`${C.gold}Nenhum bloco de código encontrado na última resposta.${C.reset}\n`);
          continue;
        }
        const ok = copyClipboard(payload);
        console.log(
          ok
            ? `${C.green}✓ ${isCodeOnly ? "Último bloco de código" : "Última resposta"} copiado para a área de transferência (${payload.length} chars).${C.reset}\n`
            : `${C.gold}Clipboard não disponível neste terminal.${C.reset}\n`
        );
        continue;
      }

      if (trimmed === "/help" || trimmed === "/shortcuts") {
        printShortcuts();
        continue;
      }

      if (trimmed === "/clear") {
        console.clear();
        renderHeader();
  if (currentSessionId) {
    drawCard(`SESSÃO RETOMADA · ${currentSessionId}`, [
      `${C.white}Título:${C.reset} ${currentSessionTitle}`,
      currentSessionSummary ? `${C.gray}Resumo compactado ativo (${currentSessionSummary.length} chars)${C.reset}` : `${C.gray}${chatHistory.length} mensagens recentes carregadas.${C.reset}`,
    ], C.green);
    console.log("");
  }
        continue;
      }

      if (
        trimmed === "/auto" ||
        trimmed === "/direct" ||
        trimmed === "/conversational" ||
        trimmed === "/conv" ||
        trimmed === "/style" ||
        trimmed.startsWith("/style ")
      ) {
        const rawStyle = trimmed.startsWith("/style") ? trimmed.slice(6).trim().toLowerCase() : trimmed.slice(1);
        const mapped =
          rawStyle === "auto"
            ? "auto"
            : rawStyle === "direct"
              ? "direct"
              : rawStyle === "conversational" || rawStyle === "conv"
                ? "conversational"
                : null;
        if (!mapped) {
          console.log(`${C.gold}Uso: /style auto | direct | conversational${C.reset}\n`);
          continue;
        }
        interactionStyle = mapped;
        saveUltronConfig({ interactionStyle }, { scope: "global", projectRoot });
        console.log(`${C.green}✓ Estilo de interação salvo como: ${interactionStyle}${C.reset}\n`);
        continue;
      }

      if (trimmed === "/config") {
        const cfg = loadUltronConfig(projectRoot);
        drawCard("CONFIGURAÇÃO ATIVA DO ULTRON", [
          `interactionStyle: ${C.gold}${cfg.interactionStyle}${C.reset}  (use /auto, /direct ou /conversational)`,
          `autonomyMode:     ${C.cyan}${cfg.autonomyMode}${C.reset}  (use /mode safe|assisted|autonomous)`,
          `defaultProvider:  ${C.sky}${cfg.defaultProvider ?? "auto (router)"}${C.reset}`,
        ], C.cyan);
        console.log("");
        continue;
      }

      if (trimmed === "/timeout" || trimmed.startsWith("/timeout ")) {
        const arg = trimmed.slice(8).trim().toLowerCase();
        if (!arg) {
          const modeTxt = customMaxTimeoutMs
            ? `${Math.round(customMaxTimeoutMs / 60000)} min (fixo)`
            : "auto dinâmico por complexidade + atividade (2m–25m)";
          console.log(`${C.cyan}◆ Timeout atual: ${modeTxt}. Use: /timeout <minutos|auto>${C.reset}\n`);
          continue;
        }
        if (arg === "auto") {
          customMaxTimeoutMs = undefined;
          console.log(`${C.green}✓ Timeout dinâmico (por complexidade + atividade) reativado.${C.reset}\n`);
          continue;
        }
        const mins = Number(arg);
        if (!Number.isNaN(mins) && mins >= 1 && mins <= 60) {
          customMaxTimeoutMs = Math.round(mins * 60_000);
          console.log(`${C.green}✓ Timeout máximo fixado em ${mins} minuto(s) (com timer deslizante por atividade).${C.reset}\n`);
        } else {
          console.log(`${C.gold}Uso: /timeout <1..60 minutos | auto>${C.reset}\n`);
        }
        continue;
      }

      if (trimmed === "/sound" || trimmed.startsWith("/sound ")) {
        const arg = trimmed.slice(6).trim().toLowerCase();
        if (arg === "on") {
          soundEnabled = true;
          playCompletionSound("done", true);
          console.log(`${C.green}✓ Alerta sonoro ativado.${C.reset}\n`);
        } else if (arg === "off") {
          soundEnabled = false;
          console.log(`${C.gray}✓ Alerta sonoro desativado.${C.reset}\n`);
        } else if (arg === "test") {
          playCompletionSound("done", true);
          console.log(`${C.cyan}♪ Som de teste emitido.${C.reset}\n`);
        } else {
          soundEnabled = !soundEnabled;
          if (soundEnabled) playCompletionSound("done", true);
          console.log(
            soundEnabled
              ? `${C.green}✓ Alerta sonoro ativado (use /sound off para silenciar).${C.reset}\n`
              : `${C.gray}✓ Alerta sonoro desativado (use /sound on para reativar).${C.reset}\n`
          );
        }
        continue;
      }

      if (trimmed === "/plan") {
        planMode = !planMode;
        console.log(
          planMode
            ? `${C.gold}◆ Modo PLAN ativado (arquitetura e escopo antes de executar).${C.reset}\n`
            : `${C.cyan}◆ Modo PLAN desativado (voltando ao modo ${autonomyMode}).${C.reset}\n`
        );
        continue;
      }

      if (
        trimmed === "/mode" ||
        trimmed.startsWith("/mode ") ||
        trimmed === "/safe" ||
        trimmed === "/assisted" ||
        trimmed === "/autonomous"
      ) {
        const arg = trimmed.startsWith("/mode") ? trimmed.slice(5).trim() : trimmed.slice(1);
        const mapped = arg === "auto" ? "autonomous" : arg;
        if (mapped === "safe" || mapped === "assisted" || mapped === "autonomous") {
          autonomyMode = mapped;
          planMode = false;
          console.log(`${C.green}✓ Modo de autonomia alterado para: ${autonomyMode}${C.reset}\n`);
        } else {
          console.log(`${C.gold}Uso: /mode safe | assisted | autonomous${C.reset}\n`);
        }
        continue;
      }

      if (trimmed === "/auto-route" || trimmed === "/provider auto" || trimmed === "/trocar auto") {
        pinnedProvider = undefined;
        pinnedModel = undefined;
        console.log(`${C.green}✓ Roteamento automático Meta-Harness reativado (provedor, modelo e esforço escolhidos por turno).${C.reset}\n`);
        continue;
      }

      if (trimmed === "/providers" || trimmed === "/provider") {
        const statuses = detectProviders();
        const lines = statuses.map((s) => {
          const badge = s.installed ? `${C.green}● ATIVO` : `${C.red}✕ OFFLINE`;
          const isCurrent = s.provider === activeProvider ? ` ${C.cyan}[em uso]${C.reset}` : "";
          const isPinned =
            pinnedProvider === s.provider
              ? ` ${C.gold}(fixado)${C.reset}`
              : !pinnedProvider && s.provider === activeProvider
                ? ` ${C.dim}(auto-route)${C.reset}`
                : "";
          const detail = s.installed
            ? `${C.gray}${s.cliName}${s.version ? ` v${s.version}` : ""}${C.reset}`
            : `${C.gray}${s.installHint}${C.reset}`;
          return `${badge}${C.reset}  ${C.white}${s.displayName}${C.reset} (${s.provider})${isCurrent}${isPinned} — ${detail}`;
        });
        lines.push(`${C.gray}Para trocar: /trocar <auto|claude|codex|gemini>  ou  /provider <auto|claude|codex|gemini>${C.reset}`);
        drawCard("PROVEDORES DISPONÍVEIS", lines, C.sky);
        console.log("");
        continue;
      }

      if (trimmed.startsWith("/provider ") || trimmed.startsWith("/trocar ")) {
        const next = trimmed.split(/\s+/)[1] as ProviderId;
        if (["claude", "codex", "gemini"].includes(next)) {
          pinnedProvider = next;
          pinnedModel = undefined;
          activeProvider = next;
          activeModel = resolveModelForProvider(next, undefined, projectRoot);
          console.log(
            `${C.green}✓ Provedor fixado em ${next.toUpperCase()}${activeModel ? ` (${activeModel})` : ""} (use /trocar auto para voltar ao Meta-Harness).${C.reset}\n`
          );
        } else {
          console.log(`${C.gold}Use: /provider auto | claude | codex | gemini${C.reset}\n`);
        }
        continue;
      }

      if (
        trimmed === "/models" ||
        trimmed === "/model" ||
        trimmed.startsWith("/model ") ||
        trimmed === "/modelo" ||
        trimmed.startsWith("/modelo ")
      ) {
        const arg =
          trimmed === "/models"
            ? ""
            : trimmed.startsWith("/modelo")
              ? trimmed.slice(7).trim()
              : trimmed.slice(6).trim();
        if (arg) {
          pinnedModel = arg === "auto" ? undefined : arg;
          activeModel = pinnedModel;
          // Auto-switch activeProvider if the chosen model uniquely belongs to another provider
          if (pinnedModel) {
            const groups = listAvailableModels({ projectRoot });
            const owner = groups.find((g) => g.models.some((m) => m.id === pinnedModel));
            if (owner) {
              activeProvider = owner.provider;
              pinnedProvider = owner.provider;
            }
          }
          console.log(
            `${C.green}✓ Modelo ativo: ${activeModel ?? "auto (Meta-Harness)"}${pinnedProvider ? ` (${pinnedProvider.toUpperCase()})` : ""}${C.reset}\n`
          );
        } else {
          const groups = listAvailableModels({ projectRoot });
          console.log(renderDevinModelsPanel(groups, activeProvider, activeModel));
          console.log("");
        }
        continue;
      }

      if (trimmed.startsWith("/ask ")) {
        await executeModelTurn(trimmed.slice(5).trim(), { oneShot: true });
        continue;
      }

      if (trimmed.startsWith("/btw ")) {
        await executeModelTurn(trimmed.slice(5).trim(), { sidechain: true });
        continue;
      }

      if (trimmed === "/budget" || trimmed.startsWith("/budget ")) {
        const rawArg = trimmed.slice(7).trim();
        const parts = rawArg ? rawArg.toLowerCase().split(/\s+/) : [];
        if (parts.length === 0) {
          const ctxUsed = estimateSessionContextTokens();
          const ctxWin = getModelContextWindow(activeProvider, activeModel);
          const lines: string[] = [
            `${C.white}Modo na barra:${C.reset}  ${C.cyan}${meterMode}${C.reset} ${C.gray}(padrão: context = janela do modelo | budget = pacote | both = ambos)${C.reset}`,
            `${C.white}Contexto ativo:${C.reset} ${formatContextWindowMeter(ctxUsed, ctxWin, 12)} ${C.gray}(${activeProvider.toUpperCase()} · ${activeModel ?? "auto"})${C.reset}`,
            "",
            `${C.bold}${C.white}Orçamento por provedor:${C.reset}`,
          ];
          for (const p of ["claude", "codex", "gemini"] as ProviderId[]) {
            const star = p === activeProvider ? `${C.cyan}★${C.reset}` : " ";
            const u = usedTokensByProvider[p];
            const b = tokenBudgets[p];
            lines.push(
              `  ${star} ${C.sky}${p.toUpperCase().padEnd(7)}${C.reset} ${formatTokenBudgetMeter(u, b, 12)} ${C.gray}(${u.toLocaleString("pt-BR")} / ${b.toLocaleString("pt-BR")})${C.reset}`
            );
          }
          lines.push("");
          lines.push(
            `${C.gray}Comandos: /budget <claude|codex|gemini> 1m  |  /budget 500k  |  /budget mode <both|budget|context>  |  /budget reset [prov|all]${C.reset}`
          );
          drawCard("ORÇAMENTO POR PROVEDOR & JANELA DE CONTEXTO (/BUDGET)", lines, C.cyan);
          console.log("");
          continue;
        }

        if (parts[0] === "mode") {
          const nextMode = parts[1];
          if (nextMode !== "both" && nextMode !== "budget" && nextMode !== "context") {
            console.log(`${C.gold}Uso: /budget mode <both|budget|context>${C.reset}\n`);
            continue;
          }
          meterMode = nextMode;
          try {
            saveUltronConfig({ meterMode }, { scope: "global", projectRoot });
          } catch {
            // Non-fatal
          }
          console.log(`${C.green}✓ Modo do medidor na barra alterado para: ${meterMode}.${C.reset}\n`);
          continue;
        }

        if (parts[0] === "reset") {
          const target = parts[1] ?? activeProvider;
          if (target === "all") {
            usedTokensByProvider.claude = 0;
            usedTokensByProvider.codex = 0;
            usedTokensByProvider.gemini = 0;
            console.log(`${C.green}✓ Contadores visuais zerados para todos os provedores.${C.reset}\n`);
            continue;
          }
          if (target === "claude" || target === "codex" || target === "gemini") {
            usedTokensByProvider[target] = 0;
            console.log(
              `${C.green}✓ Contador visual de ${target.toUpperCase()} zerado (0 / ${tokenBudgets[target].toLocaleString("pt-BR")}).${C.reset}\n`
            );
            continue;
          }
          console.log(`${C.gold}Uso: /budget reset [claude|codex|gemini|all]${C.reset}\n`);
          continue;
        }

        const isExplicitProv = parts[0] === "claude" || parts[0] === "codex" || parts[0] === "gemini";
        const targetProv: ProviderId = isExplicitProv ? (parts[0] as ProviderId) : activeProvider;
        const valToken = isExplicitProv ? (parts[1] ?? "") : parts[0];
        const m = /^(\d+(?:[.,]\d+)?)\s*([km])?$/i.exec(valToken);
        if (!m) {
          console.log(
            `${C.gold}Uso: /budget [claude|codex|gemini] <valor> (ex.: /budget claude 1m, /budget 500k, /budget mode both)${C.reset}\n`
          );
          continue;
        }
        const num = Number(m[1].replace(",", "."));
        const mult = m[2]?.toLowerCase() === "m" ? 1_000_000 : m[2]?.toLowerCase() === "k" ? 1_000 : 1;
        const parsedBudget = Math.round(num * mult);
        if (!Number.isFinite(parsedBudget) || parsedBudget < 1000) {
          console.log(`${C.gold}Informe um orçamento válido (mínimo 1k / 1000 tokens).${C.reset}\n`);
          continue;
        }
        tokenBudgets[targetProv] = parsedBudget;
        try {
          saveUltronConfig({ tokenBudgets: { [targetProv]: parsedBudget } }, { scope: "global", projectRoot });
        } catch {
          // Non-fatal
        }
        console.log(
          `${C.green}✓ Orçamento de ${targetProv.toUpperCase()} atualizado para ${parsedBudget.toLocaleString("pt-BR")} (${formatTokenBudgetMeter(usedTokensByProvider[targetProv], parsedBudget)}).${C.reset}\n`
        );
        continue;
      }

      if (trimmed === "/usage" || trimmed === "/quota" || trimmed.startsWith("/quota ")) {
        const subArg = trimmed.startsWith("/quota ") ? trimmed.slice(7).trim() : "";
        if (subArg.startsWith("clear")) {
          const targetProv = subArg.slice(5).trim().toLowerCase();
          const toClear: ProviderId[] =
            targetProv === "all" || !targetProv
              ? ["claude", "codex", "gemini"]
              : ["claude", "codex", "gemini"].includes(targetProv)
                ? [targetProv as ProviderId]
                : [];
          if (toClear.length === 0) {
            console.log(`${C.gold}Uso: /quota clear <claude|codex|gemini|all>${C.reset}\n`);
            continue;
          }
          for (const p of toClear) {
            try {
              evaluator.setQuotaAlert(projectRoot, p, false, "");
            } catch {
              // ignore
            }
          }
          console.log(`${C.green}✓ Alerta(s) do Quota Guard limpo(s) para: ${toClear.join(", ")}.${C.reset}\n`);
          continue;
        }

        const summary = evaluator.getUsageSummary(projectRoot, 10) as {
          totals?: {
            total_events?: number;
            total_tokens_est?: number;
            total_tokens_saved?: number;
            savings_pct?: number;
          };
          by_provider?: Array<{
            provider: string;
            runs: number;
            tokens_est: number;
            tokens_saved: number;
            quota_alert_active: boolean;
            quota_reason?: string;
          }>;
          active_quota_alerts?: Array<{ provider: string; reason: string }>;
        };
        const totals = summary.totals ?? {};
        const lines: string[] = [
          `${C.white}Eventos:${C.reset} ${totals.total_events ?? 0}   ${C.white}Tokens est.:${C.reset} ${totals.total_tokens_est ?? 0}   ${C.green}Economizados:${C.reset} ${totals.total_tokens_saved ?? 0} (${totals.savings_pct ?? 0}%)`,
          "",
        ];
        for (const bp of summary.by_provider ?? []) {
          const badge = bp.quota_alert_active
            ? `${C.red}▲ QUOTA`
            : `${C.green}● OK   `;
          const note = bp.quota_alert_active && bp.quota_reason ? ` — ${C.gold}${bp.quota_reason}${C.reset}` : "";
          lines.push(
            `${badge}${C.reset} ${C.sky}${bp.provider.toUpperCase().padEnd(7)}${C.reset} ${C.gray}runs=${bp.runs} · tokens=${bp.tokens_est} · economizados=${bp.tokens_saved}${C.reset}${note}`
          );
        }
        lines.push(`${C.gray}Dica: use /quota clear <claude|codex|gemini|all> para limpar alertas do Quota Guard.${C.reset}`);
        drawCard("ECONOMIA DE TOKENS & QUOTA GUARD", lines, C.cyan);
        console.log("");
        continue;
      }

      if (trimmed === "/resume" || trimmed.startsWith("/resume ")) {
        const arg = trimmed.slice(7).trim();
        const list = sessions.list(12);
        if (!arg) {
          if (list.length === 0) {
            console.log(`${C.gray}Nenhuma sessão salva ainda.${C.reset}\n`);
            continue;
          }
          if (input.isTTY && output.isTTY) {
            rl.pause();
            multilineInput.setSuspended(true);
            const picked = await runArrowSelect(
              "SESSÕES SALVAS (↑/↓ navegar · Enter retomar · Esc voltar)",
              list.map((s) => ({
                label: s.title.slice(0, 52),
                sublabel: `${s.id} · ${s.message_count} msgs · ${s.last_provider ?? "?"}`,
                badge: `${C.cyan}●${C.reset}`,
                value: s.id,
              }))
            );
            multilineInput.setSuspended(false);
            rl.resume();
            if (picked && loadSessionIntoTui(picked)) {
              drawCard(`SESSÃO RETOMADA · ${currentSessionId}`, [
                `${C.white}Título:${C.reset} ${currentSessionTitle}`,
                `${C.gray}Turnos recentes carregados: ${chatHistory.length}${currentSessionSummary ? " · resumo compactado ativo" : ""}${C.reset}`,
              ], C.green);
              console.log("");
            }
            continue;
          }
          const lines = list.map(
            (s, i) =>
              `[${i + 1}] ${C.cyan}${s.id}${C.reset} · ${s.title.slice(0, 48)} ${C.gray}(${s.message_count} msgs · ${s.last_provider ?? "?"})${C.reset}`
          );
          lines.push(`${C.gray}Use: /resume <id ou número>${C.reset}`);
          drawCard("SESSÕES ANTERIORES", lines, C.cyan);
          console.log("");
          continue;
        }
        const byIdx = Number(arg) - 1;
        const targetId = !Number.isNaN(byIdx) && list[byIdx] ? list[byIdx].id : arg;
        if (loadSessionIntoTui(targetId)) {
          drawCard(`SESSÃO RETOMADA · ${currentSessionId}`, [
            `${C.white}Título:${C.reset} ${currentSessionTitle}`,
            `${C.gray}Turnos recentes carregados: ${chatHistory.length}${currentSessionSummary ? " · resumo compactado ativo" : ""}${C.reset}`,
          ], C.green);
          console.log("");
        } else {
          console.log(`${C.red}Sessão não encontrada: ${arg}${C.reset}\n`);
        }
        continue;
      }

      if (trimmed === "/new" || trimmed.startsWith("/new ")) {
        const title = trimmed.slice(4).trim() || "Nova Sessão";
        const created = sessions.create(title, activeProvider, activeModel);
        currentSessionId = created.id;
        currentSessionTitle = created.title;
        currentSessionSummary = "";
        chatHistory = [];
        console.log(`${C.green}✓ Nova sessão iniciada: ${created.id} (${created.title})${C.reset}\n`);
        continue;
      }

      if (trimmed.startsWith("/rename ")) {
        const title = trimmed.slice(8).trim();
        if (!currentSessionId || !title) {
          console.log(`${C.gold}Inicie ou retome uma sessão primeiro. Uso: /rename <novo título>${C.reset}\n`);
          continue;
        }
        const updated = sessions.rename(currentSessionId, title);
        currentSessionTitle = updated.title;
        console.log(`${C.green}✓ Sessão renomeada para: ${updated.title}${C.reset}\n`);
        continue;
      }

      if (trimmed === "/compact") {
        if (!currentSessionId) {
          console.log(`${C.gold}Nenhuma sessão ativa para compactar.${C.reset}\n`);
          continue;
        }
        const res = sessions.compact(currentSessionId, 6);
        currentSessionSummary = res.summary;
        const ctx = sessions.getContext(currentSessionId, 6, false);
        chatHistory = ctx.recent_messages.map((m) => ({
          role: m.role === "assistant" ? "assistant" : "user",
          content: m.content,
          provider: (m.provider as ProviderId | undefined) ?? undefined,
          timestamp: m.created_at,
        }));
        console.log(`${C.green}✓ Sessão compactada (${res.compacted_messages} turnos antigos condensados no resumo; últimos ${chatHistory.length} mantidos íntegros).${C.reset}\n`);
        continue;
      }

      if (trimmed.startsWith("/rm-session ")) {
        const targetId = trimmed.slice(12).trim();
        const del = sessions.delete(targetId);
        if (del.deleted) {
          if (currentSessionId === targetId) {
            currentSessionId = null;
            currentSessionTitle = "Nova Sessão";
            currentSessionSummary = "";
            chatHistory = [];
          }
          console.log(`${C.green}✓ Sessão removida: ${targetId}${C.reset}\n`);
        } else {
          console.log(`${C.gold}Sessão não encontrada: ${targetId}${C.reset}\n`);
        }
        continue;
      }

      if (trimmed === "/handoff" || trimmed.startsWith("/handoff ")) {
        const target = (trimmed.slice(8).trim() as ProviderId) || (activeProvider === "claude" ? "gemini" : "claude");
        const taskSummary = chatHistory[chatHistory.length - 1]?.content.slice(0, 120) || "Continuar sessão atual";
        try {
          const res = memory.callTool<{ markdown: string; dlp_redactions_count: number }>("prepare_handoff", {
            target_provider: target,
            task: taskSummary,
          });
          const copied = copyClipboard(res.markdown);
          drawCard(`HANDOFF PACK -> ${target.toUpperCase()}`, [
            `${C.green}✓ Context Pack gerado (${res.markdown.length} chars · ${res.dlp_redactions_count} redações DLP).${C.reset}`,
            copied ? `${C.sky}Copiado automaticamente para a área de transferência!${C.reset}` : `${C.gray}Use ultron handoff --to ${target} para visualizar.${C.reset}`,
          ], C.green);
          console.log("");
        } catch (err) {
          console.log(`${C.red}Erro ao gerar handoff: ${err instanceof Error ? err.message : String(err)}${C.reset}\n`);
        }
        continue;
      }

      if (trimmed === "/fork") {
        const id = `fork_${forks.length + 1}`;
        forks.push({ id, createdAt: new Date().toISOString(), turns: [...chatHistory] });
        console.log(`${C.green}✓ Snapshot "${id}" criado com ${chatHistory.length} turno(s).${C.reset}\n`);
        continue;
      }

      if (trimmed === "/revert") {
        if (chatHistory.length < 2) {
          console.log(`${C.gold}Nenhum turno anterior para reverter.${C.reset}\n`);
          continue;
        }
        chatHistory = chatHistory.slice(0, -2);
        console.log(`${C.green}✓ Último par pergunta/resposta revertido (${chatHistory.length} turnos restantes).${C.reset}\n`);
        continue;
      }

      if (trimmed === "/export" || trimmed.startsWith("/export ")) {
        const fileName = trimmed.slice(7).trim() || `ultron-session-${Date.now()}.md`;
        const outPath = path.resolve(projectRoot, ".ultron", fileName);
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        const md = [
          `# Ultron CLI Session Export`,
          `- Projeto: ${path.basename(projectRoot)}`,
          `- Provedor: ${activeProvider}`,
          "",
          ...chatHistory.map((t) => `## ${t.role === "user" ? "Usuário" : `Ultron (${t.provider ?? activeProvider})`}\n${t.content}\n`),
        ].join("\n");
        fs.writeFileSync(outPath, md, "utf8");
        console.log(`${C.green}✓ Sessão exportada para: ${outPath}${C.reset}\n`);
        continue;
      }

      if (trimmed === "/workspace" || trimmed === "/workspaces") {
        drawCard("WORKSPACE ATIVO", [
          `Principal: ${workspaceDirs[0]} (branch: ${getGitBranch(projectRoot)})`,
          ...workspaceDirs.slice(1).map((d, i) => `Extra #${i + 1}: ${d}`),
        ], C.sky);
        console.log("");
        continue;
      }

      if (trimmed.startsWith("/add-dir ")) {
        const dir = path.resolve(projectRoot, trimmed.slice(9).trim());
        if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
          workspaceDirs.push(dir);
          console.log(`${C.green}✓ Diretório adicionado ao workspace: ${dir}${C.reset}\n`);
        } else {
          console.log(`${C.red}Diretório não encontrado: ${dir}${C.reset}\n`);
        }
        continue;
      }

      if (trimmed === "/mcp" || trimmed.startsWith("/mcp ")) {
        const sub = trimmed.slice(4).trim().toLowerCase();
        const mcps = discoverMcpServers(projectRoot);
        if (mcps.length === 0) {
          drawCard("MCP HUB · NENHUM SERVIDOR DETECTADO", [
            `${C.gray}Nenhum MCP encontrado em .mcp.json, ~/.ultron/mcp.json, Claude, Codex ou Antigravity.${C.reset}`,
            `Use ${C.sky}ultron mcp add <nome> --url http://localhost:PORT/mcp${C.reset} para conectar um servidor rodando.`,
          ], C.gold);
          console.log("");
          continue;
        }
        if (sub === "test") {
          console.log(`${C.cyan}  ◆ Testando ${mcps.length} servidor(es) MCP (stdio + HTTP/SSE)...${C.reset}`);
          const results = await Promise.all(mcps.map((m) => probeMcpServer(m, projectRoot, 6000)));
          const lines = results.map((r) => {
            const dot = r.online ? `${C.green}● ONLINE` : `${C.red}✕ OFFLINE`;
            const detail = r.online
              ? `${r.tools.length} tool(s) · ${r.latencyMs}ms`
              : `${r.error ?? "sem resposta"}`;
            return `${dot}${C.reset}  ${C.white}${r.name}${C.reset} ${C.gray}[${r.transport} · ${r.source}]${C.reset} — ${detail}`;
          });
          drawCard("MCP HUB · DIAGNÓSTICO AO VIVO", lines, C.cyan);
          console.log("");
          continue;
        }
        if (sub === "sync") {
          console.log(`${C.cyan}  ◆ Sincronizando MCPs descobertos para Claude, Codex e Gemini (agy)...${C.reset}`);
          const results = syncMcpServersToProviders(projectRoot, { target: "all" });
          const lines = results.map((r) => {
            const badge = r.skipped ? `${C.gray}● OK` : r.ok ? `${C.green}✓ SYNC` : `${C.red}✕ ERRO`;
            return `${badge}${C.reset}  ${C.white}${r.server}${C.reset} → ${C.sky}${r.provider.toUpperCase()}${C.reset} ${C.gray}(${r.message})${C.reset}`;
          });
          drawCard("MCP HUB · SINCRONIZAÇÃO MULTI-PROVEDOR", lines.length ? lines : ["Nenhum MCP para sincronizar."], C.cyan);
          console.log("");
          continue;
        }
        const lines = mcps.map((m) => {
          const endpoint = m.url ? m.url : `${m.command} ${(m.args ?? []).slice(0, 3).join(" ")}`;
          return `${C.green}●${C.reset} ${C.white}${m.name}${C.reset} ${C.sky}[${m.transport}]${C.reset} ${C.gray}(${m.source}) -> ${endpoint}${C.reset}`;
        });
        lines.push(`${C.gray}Dica: /mcp test (diagnostico ao vivo) · /mcp sync (replicar p/ Claude, Codex e Gemini).${C.reset}`);
        drawCard(`MCP HUB (${mcps.length} SERVIDOR(ES) DESCOBERTOS)`, lines, C.green);
        console.log("");
        continue;
      }

      if (trimmed.startsWith("/subagent ") || trimmed.startsWith("/spawn ") || trimmed.startsWith("/agent ")) {
        const rawSpec = trimmed.replace(/^\/(?:subagent|spawn|agent)\s+/, "").trim();
        if (!rawSpec) {
          console.log(`${C.gold}Uso: /subagent [--provider claude|codex|gemini] <tarefa>${C.reset}\n`);
          continue;
        }
        let explicitProv: ProviderId | undefined;
        let subTask = rawSpec;
        const provMatch = rawSpec.match(/^--provider\s+(claude|codex|gemini)\s+(.+)$/i);
        if (provMatch) {
          explicitProv = provMatch[1].toLowerCase() as ProviderId;
          subTask = provMatch[2].trim();
        }
        const subPlan = decideExecutionPlan({
          prompt: subTask,
          projectRoot,
          configuredStyle: "direct",
          pinnedProvider: explicitProv,
          router,
          evaluator,
        });
        const subId = `sub_${subagentOrder.length + 1}`;
        const rec: SubagentRecord = {
          id: subId,
          title: subTask.slice(0, 64),
          provider: subPlan.provider,
          status: "running",
          logs: [`Iniciado em ${subPlan.provider.toUpperCase()} (${subPlan.model ?? "auto"} · esforço=${subPlan.effort})`],
          output: "",
        };
        subagents.set(subId, rec);
        subagentOrder.push(subId);

        const mcpHubSub = writeUnifiedMcpConfig(projectRoot, { excludeSources: ["claude", "project"] });
        console.log(
          `${C.cyan}  ◆ Subagente [${subagentOrder.length}] ${subId} disparado em background (${subPlan.provider.toUpperCase()}${subPlan.model ? ` · ${subPlan.model}` : ""}). Use ${C.bold}/agents${C.reset}${C.cyan} para navegar com ↑/↓.${C.reset}\n`
        );

        const startedAt = Date.now();
        void runner
          .runAsync(subPlan.provider, subTask, {
            cwd: projectRoot,
            model: subPlan.model,
            effort: subPlan.effort,
            mcpConfigPath: mcpHubSub.extraServers.length > 0 ? mcpHubSub.configPath : undefined,
            mcpServerNames: mcpHubSub.servers.map((s) => s.name),
            timeoutMs: 300_000,
            guardrails: getGuardrails(),
            onToolActivity: (ev) => {
              rec.logs.push(`● ${ev.toolName}${ev.detail ? `(${ev.detail})` : ""}`);
            },
          })
          .then((res) => {
            rec.durationMs = Date.now() - startedAt;
            rec.status = res.ok ? "done" : "error";
            rec.output = res.ok ? res.output : (res.stderr || res.output || "Falha ao executar subagente.");
            rec.logs.push(
              res.ok
                ? `Concluído em ${(rec.durationMs / 1000).toFixed(1)}s`
                : `Erro após ${(rec.durationMs / 1000).toFixed(1)}s`
            );
            const icon = res.ok ? `${C.green}✓` : `${C.red}✕`;
            playCompletionSound(res.ok ? "done" : "error", soundEnabled);
            console.log(
              `\n  ${icon} [Subagente ${subId} · ${subPlan.provider.toUpperCase()}] ${res.ok ? "concluído" : "falhou"} em ${(rec.durationMs / 1000).toFixed(1)}s — use /agents para inspecionar.${C.reset}`
            );
          });
        continue;
      }

      if (trimmed === "/agents") {
        if (subagentOrder.length === 0) {
          console.log(
            `${C.gray}Nenhum subagente executado ainda. Use ${C.sky}/subagent <tarefa>${C.gray} ou ${C.sky}/demo${C.gray} para disparar.${C.reset}\n`
          );
          continue;
        }
        if (input.isTTY && output.isTTY) {
          rl.pause();
          multilineInput.setSuspended(true);
          while (true) {
            const items: ArrowSelectItem<string>[] = subagentOrder.map((id) => {
              const r = subagents.get(id)!;
              const badge =
                r.status === "done"
                  ? `${C.green}✓${C.reset}`
                  : r.status === "error"
                    ? `${C.red}✕${C.reset}`
                    : `${C.gold}●${C.reset}`;
              const dur = r.durationMs ? ` · ${(r.durationMs / 1000).toFixed(1)}s` : "";
              const score = r.score !== undefined ? ` · ${r.score}/100` : "";
              return {
                label: `${r.id} (${(r.provider ?? "?").toUpperCase()}${score}${dur})`,
                sublabel: r.title,
                badge,
                value: r.id,
              };
            });
            const pickedId = await runArrowSelect(
              "SUBAGENTES (↑/↓ navegar · Enter abrir · Esc voltar)",
              items
            );
            if (!pickedId) break;
            const rec = subagents.get(pickedId);
            if (rec) {
              console.log("");
              console.log(
                `${C.bold}${C.sky}◆ SUBAGENTE ${rec.id} · ${(rec.provider ?? "?").toUpperCase()} · status=${rec.status}${rec.durationMs ? ` · ${(rec.durationMs / 1000).toFixed(1)}s` : ""}${C.reset}`
              );
              console.log(renderMarkdownResponse(rec.output || rec.logs.join("\n")));
              console.log("");
            }
          }
          multilineInput.setSuspended(false);
          rl.resume();
          continue;
        }
        printSubagents();
        continue;
      }

      if (/^\/\d+$/.test(trimmed)) {
        const idx = Number(trimmed.slice(1)) - 1;
        const id = subagentOrder[idx];
        if (!id) {
          console.log(`${C.gold}Subagente #${idx + 1} não encontrado. Use /agents.${C.reset}\n`);
          continue;
        }
        const rec = subagents.get(id)!;
        drawCard(
          `SUBAGENTE [${idx + 1}] ${rec.id} · ${(rec.provider ?? "?").toUpperCase()} · ${rec.score ?? "N/A"}/100`,
          (rec.output || rec.logs.join("\n")).split(/\r?\n/),
          C.sky
        );
        console.log("");
        continue;
      }

      if (trimmed === "/demo") {
        console.log(`\n${C.cyan}◆ Disparando DAG paralelo ao vivo...${C.reset}`);
        const orchestrator = new LeadOrchestrator({
          projectRoot,
          autonomyMode,
          maxParallelSubagents: 3,
          onLog: () => {},
          onEvent: handleLiveEvent,
        });
        await orchestrator.execute({
          goal: "Auditoria paralela via Ultron CLI",
          subtasks: [
            {
              id: "claude-arch",
              title: "Claude · Guardrails",
              prompt: "Resuma em 2 bullets curtos os guardrails em packages/harness/src/guardrails.ts sem editar arquivos.",
              mode: "read",
              provider: "claude",
            },
            {
              id: "gemini-router",
              title: "Gemini · Router",
              prompt: "Resuma em 2 bullets curtos como o TaskRouter funciona em packages/harness/src/router.ts sem editar arquivos.",
              mode: "read",
              provider: "gemini",
            },
          ],
        });
        printSubagents();
        continue;
      }

      if (trimmed.startsWith("!")) {
        const cmd = trimmed.slice(1).trim();
        const check = getGuardrails().checkCommand(cmd);
        if (!check.allowed || check.requiresApproval) {
          drawCard("🛡 GUARDRAIL BLOQUEADO", [check.reason ?? "Comando bloqueado."], C.gold);
          console.log("");
          continue;
        }
        const start = Date.now();
        const gitBash =
          process.platform === "win32" && fs.existsSync("C:\\Program Files\\Git\\bin\\bash.exe")
            ? "C:\\Program Files\\Git\\bin\\bash.exe"
            : null;
        const proc = gitBash
          ? spawnSync(gitBash, ["-lc", cmd], { cwd: projectRoot, encoding: "utf8" })
          : process.platform === "win32"
            ? spawnSync("powershell.exe", ["-NoProfile", "-Command", cmd], { cwd: projectRoot, encoding: "utf8" })
            : spawnSync("sh", ["-c", cmd], { cwd: projectRoot, encoding: "utf8" });
        const out = (proc.stdout || proc.stderr || "(sem saída)").trim();
        drawCard(
          `SHELL · $ ${cmd} · ${Date.now() - start}ms`,
          out.split(/\r?\n/).slice(0, 25),
          proc.status === 0 ? C.green : C.red
        );
        console.log("");
        continue;
      }

      await executeModelTurn(trimmed);
    }
  } finally {
    process.off("SIGINT", handleSigint);
    multilineInput.dispose();
    rl.close();
  }
}
