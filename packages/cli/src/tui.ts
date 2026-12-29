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
  ProviderId,
  redactSecrets,
} from "@ultron/shared";
import {
  AgentStreamEvent,
  decideExecutionPlan,
  detectProviders,
  discoverMcpServers,
  EvaluatorClient,
  formatMcpAwarenessDirective,
  GuardrailsEngine,
  LeadOrchestrator,
  listAvailableModels,
  loadUltronConfig,
  McpMemoryClient,
  probeMcpServer,
  ProviderRunner,
  resolveInteractionStyle,
  resolveModelForProvider,
  saveUltronConfig,
  SessionManager,
  syncMcpServersToProviders,
  TaskRouter,
  writeUnifiedMcpConfig,
} from "@ultron/harness";

import {
  ANSI,
  createTuiCompleter,
  formatToolActivityLine,
  formatTurnFooter,
  renderCard,
  renderMarkdownResponse,
  renderPromptBottomRule,
  renderPromptHeader,
  renderWelcomeBanner,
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

function copyClipboard(text: string): boolean {
  if (process.platform === "win32") {
    const res = spawnSync("clip", [], { input: text, encoding: "utf8" });
    return res.status === 0;
  }
  return false;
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
  let pinnedProvider: ProviderId | undefined = undefined;
  let pinnedModel: string | undefined = undefined;
  let activeProvider: ProviderId = initialCfg.defaultProvider ?? "claude";
  let activeModel = resolveModelForProvider(activeProvider, undefined, projectRoot);
  const workspaceDirs: string[] = [path.resolve(projectRoot)];
  const subagents = new Map<string, SubagentRecord>();
  const subagentOrder: string[] = [];
  let chatHistory: ChatTurn[] = [];
  const forks: SessionFork[] = [];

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

  const rl = readline.createInterface({
    input,
    output,
    terminal: Boolean(input.isTTY),
    crlfDelay: Infinity,
    completer: createTuiCompleter(workspaceDirs),
  });
  let lastSigintAt = 0;

  const handleSigint = (): void => {
    const now = Date.now();
    if (now - lastSigintAt <= 3000) {
      console.log(`\n${C.cyan}Encerrando Ultron CLI. Até logo!${C.reset}`);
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
        version: "1.1.0",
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
    const plan = decideExecutionPlan({
      prompt: userInput,
      projectRoot,
      configuredStyle: interactionStyle,
      pinnedProvider,
      pinnedModel,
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

    const transcript = tempHistory
      .map((t) => (t.role === "user" ? `Usuário: ${t.content}` : `Ultron: ${t.content}`))
      .join("\n\n");
    const summarySection = currentSessionSummary
      ? `## Resumo Compactado de Turnos Anteriores\n${currentSessionSummary}\n\n`
      : "";
    const fullPrompt = `${systemDirective}\n\n${summarySection}${transcript}\n\nUltron:`;

    const providersToTry: ProviderId[] = plan.fallbackChain;

    const start = Date.now();
    const styleNote =
      interactionStyle === "auto"
        ? `modo=${effectiveStyle} (auto:${plan.ambiguity?.score ?? 0})`
        : `modo=${effectiveStyle}`;
    console.log("");
    console.log(
      `${C.dim}  ◆ Meta-Harness:${C.reset} ${C.sky}${plan.provider.toUpperCase()}${C.reset}${plan.model ? ` ${C.gray}(${plan.model} · ${plan.modelTier})${C.reset}` : ""} ${C.dim}· esforço=${plan.effort} · ${styleNote} · ${cat}${opts.sidechain ? " · /btw" : ""}${C.reset}`
    );
    if (plan.reasons.length > 0) {
      console.log(`${C.gray}    ↳ ${plan.reasons.join(" | ")}${C.reset}`);
    }

    for (let i = 0; i < providersToTry.length; i++) {
      const prov = providersToTry[i];
      const model =
        prov === plan.provider ? plan.model : resolveModelForProvider(prov, undefined, projectRoot);
      const spinner = startLiveSpinner(
        `${C.sky}${prov.toUpperCase()}${C.reset}${model ? ` ${C.gray}(${model})${C.reset}` : ""} trabalhando…`
      );
      const res = await runner.runAsync(prov, fullPrompt, {
        cwd: projectRoot,
        model,
        effort: plan.effort,
        mcpConfigPath: mcpHub.extraServers.length > 0 ? mcpHub.configPath : undefined,
        mcpServerNames: mcpHub.servers.map((s) => s.name),
        timeoutMs: plan.effort === "high" ? 600_000 : 300_000,
        guardrails: getGuardrails(),
        onToolActivity: (ev) => {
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
          })
        );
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
        console.log(
          `${C.gold}  ▲ Fallback: ${prov.toUpperCase()} falhou (${failReason}); continuando em ${providersToTry[i + 1].toUpperCase()}...${C.reset}`
        );
      } else {
        console.log(`${C.red}  ✕ Nenhum provedor respondeu: ${res.stderr || res.output}${C.reset}\n`);
      }
    }
  }

  renderHeader();
  if (currentSessionId) {
    drawCard(`SESSÃO RETOMADA · ${currentSessionId}`, [
      `${C.white}Título:${C.reset} ${currentSessionTitle}`,
      currentSessionSummary ? `${C.gray}Resumo compactado ativo (${currentSessionSummary.length} chars)${C.reset}` : `${C.gray}${chatHistory.length} mensagens recentes carregadas.${C.reset}`,
    ], C.green);
    console.log("");
  }

  try {
    while (true) {
      renderStatusLine();
      let line: string;
      try {
        // Use standard 16-color ASCII prompt (`> `) to prevent Windows ConHost/readline
        // cursor-row drift & line duplication when pasting/editing long wrapped prompts.
        line = await rl.question("\x1b[36m>\x1b[0m ");
      } catch {
        break;
      }

      const trimmed = line.trim();
      if (trimmed) {
        console.log(renderPromptBottomRule());
      }
      lastSigintAt = 0;
      if (!trimmed) continue;

      if (/^\/?(?:sair|encerrar|fechar|tchau|exit|quit)[!.\s]*$/i.test(trimmed)) {
        console.log(`${C.cyan}Encerrando Ultron CLI. Até logo!${C.reset}`);
        break;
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
          console.log(`${C.green}✓ Modelo ativo: ${activeModel ?? "auto (Meta-Harness)"}${C.reset}\n`);
        } else {
          const groups = listAvailableModels({ projectRoot });
          const lines: string[] = [];
          for (const g of groups) {
            lines.push(`${C.sky}${g.displayName}${C.reset}: ${g.models.map((m) => m.id).join(", ")}`);
          }
          lines.push(`${C.gray}Para trocar: /model <id|auto>  ou  /trocar <auto|claude|codex|gemini>${C.reset}`);
          drawCard("MODELOS DISPONÍVEIS", lines, C.cyan);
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

      if (trimmed === "/resume" || trimmed.startsWith("/resume ")) {
        const arg = trimmed.slice(7).trim();
        const list = sessions.list(12);
        if (!arg) {
          if (list.length === 0) {
            console.log(`${C.gray}Nenhuma sessão salva ainda.${C.reset}\n`);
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

      if (trimmed === "/agents") {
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
    rl.close();
  }
}
