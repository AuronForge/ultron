import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { EvaluatorClient, McpMemoryClient } from "@ultron/harness";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_BIN_PATH = path.resolve(__dirname, "bin.js");

export type BridgeTarget = "claude" | "codex" | "gemini" | "all";

interface McpServerSpec {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

function resolveCodexBin(): string {
  return process.platform === "win32" ? "codex.cmd" : "codex";
}

function resolveAgyBin(): string {
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local");
    const candidate = path.join(localAppData, "agy", "bin", "agy.exe");
    if (fs.existsSync(candidate)) return candidate;
  }
  return "agy";
}

function runCliQuiet(bin: string, args: string[], cwd: string): { ok: boolean; stdout: string; stderr: string } {
  const isCmd = process.platform === "win32" && bin.toLowerCase().endsWith(".cmd");
  const res = spawnSync(bin, args, {
    cwd,
    encoding: "utf8",
    shell: isCmd,
    timeout: 15000,
  });
  return {
    ok: !res.error && res.status === 0,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? (res.error ? res.error.message : ""),
  };
}

function resolveClaudeBin(): string {
  return process.platform === "win32" ? "claude.cmd" : "claude";
}

function getDynamicGlobalMcpSpecs(projectRoot: string): Record<string, McpServerSpec> {
  const full = getUltronMcpSpecs(projectRoot);
  const dynamicSpecs: Record<string, McpServerSpec> = {};
  for (const [name, spec] of Object.entries(full)) {
    // Strip hardcoded --db and --project-root so each MCP server uses Path.cwd() of whichever repo the user opens!
    const cleanArgs: string[] = [];
    for (let i = 0; i < spec.args.length; i++) {
      if (spec.args[i] === "--db" || spec.args[i] === "--project-root") {
        i++;
        continue;
      }
      cleanArgs.push(spec.args[i]);
    }
    const cleanEnv = { ...(spec.env ?? {}) };
    delete cleanEnv.ULTRON_PROJECT_ROOT;
    delete cleanEnv.ULTRON_MEMORY_DB;
    dynamicSpecs[name] = {
      command: spec.command,
      args: cleanArgs,
      env: cleanEnv,
    };
  }
  return dynamicSpecs;
}
function getUltronMcpSpecs(projectRoot: string): Record<string, McpServerSpec> {
  const memory = new McpMemoryClient(projectRoot);
  if (!fs.existsSync(memory.getDbPath())) {
    memory.initProjectMeta(path.basename(projectRoot), "Projeto integrado com Ultron MCP Bridge");
  }
  const cfg = memory.getMcpServerConfig(projectRoot) as { mcpServers: Record<string, McpServerSpec> };
  return cfg.mcpServers;
}

interface CompactBriefResult {
  brief: string;
  approx_tokens: number;
  dlp_redactions: number;
  rag_hits_count: number;
}

interface RecommendModelResult {
  category: string;
  recommended_provider: string;
  recommended_claude_model: string;
  token_savings_hint: string;
  meta_harness_boosts: Record<string, number>;
}

function readJsonSafe(filePath: string): Record<string, unknown> {
  if (!fs.existsSync(filePath)) return {};
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function writeJsonPretty(filePath: string, data: Record<string, unknown>): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + "\n", "utf8");
}

function buildHookCommand(event: "session-start" | "session-end", projectRoot: string): string {
  const cli = CLI_BIN_PATH.replace(/\\/g, "/");
  const root = projectRoot.replace(/\\/g, "/");
  return `node "${cli}" bridge hook ${event} --project "${root}"`;
}

function ensureUltronHookEntry(
  existingHooks: Record<string, unknown>,
  hookKey: "SessionStart" | "SessionEnd",
  command: string
): void {
  const list = Array.isArray(existingHooks[hookKey]) ? (existingHooks[hookKey] as Array<Record<string, unknown>>) : [];
  const marker = "bridge hook";
  const filtered = list.filter((entry) => !JSON.stringify(entry).includes(marker));
  filtered.push({
    hooks: [
      {
        type: "command",
        command,
      },
    ],
  });
  existingHooks[hookKey] = filtered;
}

export function installClaudeBridge(projectRoot: string): void {
  const memory = new McpMemoryClient(projectRoot);
  if (!fs.existsSync(memory.getDbPath())) {
    memory.initProjectMeta(path.basename(projectRoot), "Projeto integrado com Ultron MCP Bridge");
  }

  // 1. Merge .mcp.json at project root
  const mcpJsonPath = path.join(projectRoot, ".mcp.json");
  const existingMcp = readJsonSafe(mcpJsonPath);
  const existingServers =
    existingMcp.mcpServers && typeof existingMcp.mcpServers === "object"
      ? (existingMcp.mcpServers as Record<string, unknown>)
      : {};
  const ultronCfg = memory.getMcpServerConfig(projectRoot) as { mcpServers: Record<string, unknown> };
  existingMcp.mcpServers = {
    ...existingServers,
    ...ultronCfg.mcpServers,
  };
  writeJsonPretty(mcpJsonPath, existingMcp);

  // 2. Merge .claude/settings.local.json with zero-token SessionStart + SessionEnd hooks
  const settingsPath = path.join(projectRoot, ".claude", "settings.local.json");
  const existingSettings = readJsonSafe(settingsPath);
  const hooks =
    existingSettings.hooks && typeof existingSettings.hooks === "object"
      ? (existingSettings.hooks as Record<string, unknown>)
      : {};

  ensureUltronHookEntry(hooks, "SessionStart", buildHookCommand("session-start", projectRoot));
  ensureUltronHookEntry(hooks, "SessionEnd", buildHookCommand("session-end", projectRoot));
  existingSettings.hooks = hooks;
  writeJsonPretty(settingsPath, existingSettings);

  // 3. Register globally in Claude user scope (~/.claude.json) with dynamic cwd so it works in EVERY repo!
  const claudeBin = resolveClaudeBin();
  const dynamicSpecs = getDynamicGlobalMcpSpecs(projectRoot);
  for (const [name, spec] of Object.entries(dynamicSpecs)) {
    runCliQuiet(claudeBin, ["mcp", "remove", "-s", "user", name], projectRoot);
    const args: string[] = ["mcp", "add", "--scope", "user", name];
    for (const [k, v] of Object.entries(spec.env ?? {})) {
      args.push("-e", `${k}=${v}`);
    }
    args.push("--", spec.command, ...spec.args);
    runCliQuiet(claudeBin, args, projectRoot);
  }

  console.log("\nUltron ↔ Claude MCP Bridge instalada com sucesso!\n");
  console.log(`  [OK] Global User MCP: ~/.claude.json (ativo em TODOS os repositórios via cwd dinâmico!)`);
  console.log(`  [OK] Projeto MCP:     ${mcpJsonPath}`);
  console.log("       • ultron-memory-rag   (Memória compartilhada, Sessões & RAG híbrido)");
  console.log("       • ultron-meta-harness (Router, Quality Gate N1+N2, Telemetria, Calibração & Delegação)");
  console.log(`  [OK] Hooks:       ${settingsPath} (SessionStart + SessionEnd)`);
  console.log(`  [OK] Memória DB:  ${memory.getDbPath()}`);
  console.log("\nTools principais disponíveis dentro do Claude CLI:");
  console.log("  • ultron_compact_brief    — resumo DLP compacto (~300 tokens) da sessão/projeto");
  console.log("  • ultron_route            — escolhe melhor provedor e modelo Claude (Haiku/Sonnet/Opus)");
  console.log("  • ultron_evaluate         — roda o Quality Gate (0-100) e grava telemetria");
  console.log("  • ultron_telemetry        — histórico de scores por provedor");
  console.log("  • ultron_calibrate        — recalcula pesos aprendidos do Meta-Harness");
  console.log("  • ultron_delegate         — delega subtarefas para Codex ou Gemini poupando quota");
  console.log("  • search_memory / search_codebase_rag / save_checkpoint / log_decision\n");
  console.log("Como usar agora:");
  console.log("  • ultron claude                         (abre Claude com Meta-Harness + 2 MCPs + contexto compacto)");
  console.log('  • ultron claude "corrigir typo no doc"  (seleciona Haiku automaticamente p/ economizar tokens)');
  console.log("  • claude                                (carrega .mcp.json e hooks; digite /mcp para conferir)\n");
}

export function uninstallClaudeBridge(projectRoot: string): void {
  const mcpJsonPath = path.join(projectRoot, ".mcp.json");
  if (fs.existsSync(mcpJsonPath)) {
    const existingMcp = readJsonSafe(mcpJsonPath);
    if (existingMcp.mcpServers && typeof existingMcp.mcpServers === "object") {
      delete (existingMcp.mcpServers as Record<string, unknown>)["ultron-memory-rag"];
      delete (existingMcp.mcpServers as Record<string, unknown>)["ultron-meta-harness"];
      writeJsonPretty(mcpJsonPath, existingMcp);
    }
  }

  const settingsPath = path.join(projectRoot, ".claude", "settings.local.json");
  if (fs.existsSync(settingsPath)) {
    const existingSettings = readJsonSafe(settingsPath);
    if (existingSettings.hooks && typeof existingSettings.hooks === "object") {
      const hooks = existingSettings.hooks as Record<string, unknown>;
      for (const key of ["SessionStart", "SessionEnd"]) {
        if (Array.isArray(hooks[key])) {
          hooks[key] = (hooks[key] as Array<Record<string, unknown>>).filter(
            (entry) => !JSON.stringify(entry).includes("bridge hook")
          );
          if ((hooks[key] as unknown[]).length === 0) {
            delete hooks[key];
          }
        }
      }
      writeJsonPretty(settingsPath, existingSettings);
    }
  }

  console.log("Ultron ↔ Claude MCP Bridge removida deste projeto (arquivos e demais configurações preservados).");
}

export function installCodexBridge(projectRoot: string): void {
  const specs = getDynamicGlobalMcpSpecs(projectRoot);
  const bin = resolveCodexBin();
  console.log("\nRegistrando MCPs do Ultron no ChatGPT / Codex CLI (cwd dinâmico p/ todos os projetos)...");
  for (const [name, spec] of Object.entries(specs)) {
    // Remove first for clean idempotent update
    runCliQuiet(bin, ["mcp", "remove", name], projectRoot);
    const args: string[] = ["mcp", "add", name];
    for (const [k, v] of Object.entries(spec.env ?? {})) {
      args.push("--env", `${k}=${v}`);
    }
    args.push("--", spec.command, ...spec.args);
    const res = runCliQuiet(bin, args, projectRoot);
    if (res.ok) {
      console.log(`  [OK] Codex MCP: ${name}`);
    } else {
      console.log(`  [ERRO] Codex MCP (${name}): ${res.stderr.trim() || "codex CLI não encontrado"}`);
    }
  }
}

export function uninstallCodexBridge(projectRoot: string): void {
  const bin = resolveCodexBin();
  for (const name of ["ultron-memory-rag", "ultron-meta-harness"]) {
    runCliQuiet(bin, ["mcp", "remove", name], projectRoot);
  }
  console.log("  [OK] MCPs do Ultron removidos do Codex CLI.");
}

export function installGeminiBridge(projectRoot: string): void {
  const specs = getDynamicGlobalMcpSpecs(projectRoot);
  const bin = resolveAgyBin();
  console.log("\nRegistrando MCPs do Ultron no Gemini / Antigravity CLI (agy — cwd dinâmico p/ todos os projetos)...");
  for (const [name, spec] of Object.entries(specs)) {
    const args: string[] = ["mcp", "add"];
    for (const [k, v] of Object.entries(spec.env ?? {})) {
      args.push("--env", `${k}=${v}`);
    }
    args.push(name, "--", spec.command, ...spec.args);
    const res = runCliQuiet(bin, args, projectRoot);
    if (res.ok) {
      console.log(`  [OK] Antigravity (agy) MCP: ${name}`);
    } else {
      console.log(`  [ERRO] Antigravity (agy) MCP (${name}): ${res.stderr.trim() || "agy CLI não encontrado"}`);
    }
  }
}

export function uninstallGeminiBridge(projectRoot: string): void {
  const bin = resolveAgyBin();
  for (const name of ["ultron-memory-rag", "ultron-meta-harness"]) {
    runCliQuiet(bin, ["mcp", "remove", name], projectRoot);
  }
  console.log("  [OK] MCPs do Ultron removidos do Antigravity CLI (agy).");
}

export function installBridge(projectRoot: string, target: BridgeTarget = "all"): void {
  if (target === "claude" || target === "all") {
    installClaudeBridge(projectRoot);
  }
  if (target === "codex" || target === "all") {
    installCodexBridge(projectRoot);
  }
  if (target === "gemini" || target === "all") {
    installGeminiBridge(projectRoot);
  }
}

export function uninstallBridge(projectRoot: string, target: BridgeTarget = "all"): void {
  if (target === "claude" || target === "all") {
    uninstallClaudeBridge(projectRoot);
  }
  if (target === "codex" || target === "all") {
    uninstallCodexBridge(projectRoot);
  }
  if (target === "gemini" || target === "all") {
    uninstallGeminiBridge(projectRoot);
  }
}

export function printBridgeStatus(projectRoot: string): void {
  const memory = new McpMemoryClient(projectRoot);
  const mcpJsonPath = path.join(projectRoot, ".mcp.json");
  const settingsPath = path.join(projectRoot, ".claude", "settings.local.json");

  const mcpData = readJsonSafe(mcpJsonPath);
  const servers =
    mcpData.mcpServers && typeof mcpData.mcpServers === "object"
      ? (mcpData.mcpServers as Record<string, unknown>)
      : {};
  const hasMemoryMcp = Boolean(servers["ultron-memory-rag"]);
  const hasMetaMcp = Boolean(servers["ultron-meta-harness"]);

  const settingsData = readJsonSafe(settingsPath);
  const hooksJson = JSON.stringify(settingsData.hooks ?? {});
  const hasStartHook = hooksJson.includes("bridge hook session-start");
  const hasEndHook = hooksJson.includes("bridge hook session-end");
  const hasDb = fs.existsSync(memory.getDbPath());

  const codexList = runCliQuiet(resolveCodexBin(), ["mcp", "list"], projectRoot);
  const codexOut = codexList.stdout;
  const codexMem = codexList.ok && codexOut.includes("ultron-memory-rag");
  const codexMeta = codexList.ok && codexOut.includes("ultron-meta-harness");

  const agyList = runCliQuiet(resolveAgyBin(), ["mcp", "list"], projectRoot);
  const agyOut = agyList.stdout;
  const agyMem = agyList.ok && agyOut.includes("ultron-memory-rag");
  const agyMeta = agyList.ok && agyOut.includes("ultron-meta-harness");

  console.log("\nStatus da Bridge Ultron ↔ Provedores (Claude · Codex · Gemini/Antigravity):\n");
  console.log(`  Projeto:    ${projectRoot}`);
  console.log(`  Memória DB: ${hasDb ? memory.getDbPath() : "ainda não inicializada"}\n`);

  console.log("  [Claude CLI]");
  console.log(`    MCP ultron-memory-rag:   ${hasMemoryMcp ? "ATIVO" : "não configurado"}`);
  console.log(`    MCP ultron-meta-harness: ${hasMetaMcp ? "ATIVO" : "não configurado"}`);
  console.log(`    Hooks SessionStart/End:  ${hasStartHook && hasEndHook ? "ATIVOS" : "não configurados"}`);

  console.log("\n  [ChatGPT / Codex CLI]");
  console.log(`    MCP ultron-memory-rag:   ${codexMem ? "ATIVO" : "não configurado"}`);
  console.log(`    MCP ultron-meta-harness: ${codexMeta ? "ATIVO" : "não configurado"}`);

  console.log("\n  [Gemini / Antigravity CLI (agy)]");
  console.log(`    MCP ultron-memory-rag:   ${agyMem ? "ATIVO" : "não configurado"}`);
  console.log(`    MCP ultron-meta-harness: ${agyMeta ? "ATIVO" : "não configurado"}`);

  if (!hasMemoryMcp || !hasMetaMcp || !codexMem || !codexMeta || !agyMem || !agyMeta) {
    console.log("\nPara instalar em todos os provedores: ultron bridge install all\n");
  } else {
    console.log("\nTodos os 3 provedores estão conectados aos 2 MCPs do Ultron!\n");
  }
}

function readStdinSafe(): string {
  try {
    if (process.stdin.isTTY) return "";
    return fs.readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

export function runBridgeHook(event: string, projectRoot: string): void {
  const memory = new McpMemoryClient(projectRoot);

  if (event === "session-start") {
    try {
      const brief = memory.callTool<CompactBriefResult>("ultron_compact_brief", { max_chars: 1600 });
      const lines = [
        "[Ultron Meta-Harness & Memória Compartilhada ATIVA]",
        brief.brief || "Nenhuma decisão ou sessão anterior registrada ainda.",
        "",
        "Diretrizes de economia de tokens (Ultron MCP):",
        "- Use `search_memory`, `search_codebase_rag` e `search_sessions` sob demanda em vez de reler arquivos/históricos grandes.",
        "- Para subtarefas isoladas/longas (testes extensos, docs, análise de logs), você pode chamar `ultron_delegate` para despachar para `codex` ou `gemini` e receber só o resumo.",
        "- Ao tomar uma decisão arquitetural importante, registre com `log_decision` ou `save_checkpoint`.",
      ];
      process.stdout.write(lines.join("\n") + "\n");
    } catch {
      // Never block Claude startup if hook fails
    }
    return;
  }

  if (event === "session-end") {
    try {
      const rawInput = readStdinSafe().trim();
      let reason = "sessão encerrada";
      let claudeSessionId = "";
      if (rawInput) {
        try {
          const parsed = JSON.parse(rawInput) as { session_id?: string; reason?: string };
          if (parsed.session_id) claudeSessionId = parsed.session_id;
          if (parsed.reason) reason = parsed.reason;
        } catch {
          // Ignore non-JSON stdin
        }
      }
      const summary = `Sessão nativa Claude CLI encerrada (${reason})${claudeSessionId ? ` [claude_sid=${claudeSessionId}]` : ""}.`;
      memory.callTool("save_checkpoint", {
        summary,
        provider: "claude",
        next_steps: ["Retomar com `ultron claude`, `codex` ou `agy` usando a memória compartilhada MCP."],
      });
    } catch {
      // Never block Claude shutdown
    }
    return;
  }

  console.error(`Evento de hook desconhecido: ${event}. Use: session-start | session-end.`);
  process.exitCode = 1;
}

export interface SmartClaudeOptions {
  projectRoot: string;
  task?: string;
  model?: string;
  noContext?: boolean;
  extraArgs?: string[];
}

export function launchSmartClaude(options: SmartClaudeOptions): void {
  const { projectRoot, task, noContext } = options;
  const memory = new McpMemoryClient(projectRoot);

  // Ensure MCP config file exists for Claude to consume
  const projectMcpPath = path.join(projectRoot, ".mcp.json");
  let mcpConfigPath = projectMcpPath;
  if (!fs.existsSync(projectMcpPath)) {
    mcpConfigPath = path.join(projectRoot, ".ultron", "claude-mcp.json");
    writeJsonPretty(mcpConfigPath, memory.getMcpServerConfig(projectRoot));
  }

  // 1. Meta-Harness model recommendation
  let chosenModel = options.model && options.model !== "auto" ? options.model : undefined;
  let recommendation: RecommendModelResult | null = null;
  try {
    recommendation = memory.callTool<RecommendModelResult>("ultron_recommend_model", {
      task: task || "desenvolvimento geral de software",
      provider: "claude",
    });
    if (!chosenModel) {
      chosenModel = task ? recommendation.recommended_claude_model : "sonnet";
    }
  } catch {
    if (!chosenModel) chosenModel = "sonnet";
  }

  // 2. Compact DLP-sanitized Context Pack
  let systemPromptAppend = "";
  let approxTokens = 0;
  if (!noContext) {
    try {
      const brief = memory.callTool<CompactBriefResult>("ultron_compact_brief", {
        task: task || undefined,
        max_chars: 1600,
      });
      approxTokens = brief.approx_tokens;
      systemPromptAppend = [
        "[Ultron Meta-Harness · Contexto Compacto DLP]",
        brief.brief,
        "Você tem o MCP ultron-memory-rag conectado. Use search_memory, search_codebase_rag, ultron_delegate (para delegar subtarefas a codex/gemini) e save_checkpoint para economizar tokens e manter memória compartilhada.",
      ]
        .filter(Boolean)
        .join(" | ")
        .replace(/[\r\n]+/g, " | ")
        .replace(/"/g, "'")
        .replace(/\s+/g, " ")
        .trim();
    } catch {
      // Proceed without appended context if DB unavailable
    }
  }

  // Print concise Ultron Meta-Harness banner
  console.log("");
  console.log(
    `  [Ultron Meta-Harness → Claude CLI] modelo: ${chosenModel} · MCP: ativo · contexto compacto: ~${approxTokens} tokens`
  );
  if (recommendation && task) {
    console.log(
      `  Categoria: ${recommendation.category} · ${recommendation.token_savings_hint}`
    );
  }
  console.log("");

  // Record smart launch economy event in telemetry ledger
  try {
    const evalClient = new EvaluatorClient();
    const savedByTier = chosenModel === "haiku" ? 2400 : chosenModel === "sonnet" ? 900 : 0;
    evalClient.recordUsageEvent({
      projectRoot,
      provider: "claude",
      action: "smart_launch",
      model: chosenModel || "sonnet",
      inputTokens: approxTokens,
      outputTokens: 0,
      savedTokens: savedByTier,
      note: task
        ? `ultron claude (${chosenModel}) para categoria ${recommendation?.category ?? "general"}`
        : `ultron claude (${chosenModel}) com MCP + contexto compacto`,
    });
  } catch {
    // Non-blocking telemetry
  }

  const claudeArgs: string[] = ["--mcp-config", mcpConfigPath];
  if (chosenModel) {
    claudeArgs.push("--model", chosenModel);
  }
  if (systemPromptAppend) {
    claudeArgs.push("--append-system-prompt", systemPromptAppend);
  }
  if (options.extraArgs && options.extraArgs.length > 0) {
    claudeArgs.push(...options.extraArgs);
  }
  if (task && task.trim()) {
    claudeArgs.push(task.trim());
  }

  const claudeBin = process.platform === "win32" ? "claude.cmd" : "claude";
  const res = spawnSync(claudeBin, claudeArgs, {
    cwd: projectRoot,
    stdio: "inherit",
    shell: process.platform === "win32",
  });

  if (res.error) {
    console.error(`[Ultron] Falha ao iniciar Claude CLI: ${res.error.message}`);
    process.exitCode = 1;
    return;
  }
  process.exitCode = res.status ?? 0;
}
