import { ChildProcessWithoutNullStreams, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AutonomyMode, ProviderId, ProviderStatus } from "@ultron/shared";
import { GuardrailsEngine } from "./guardrails.js";
import { logStructuredEvent, startTraceSpan } from "./observability.js";
import { detectProviders } from "./providers.js";
import { CircuitBreakerRegistry, globalProcessWatchdog, isTransientError } from "./resilience.js";

const QUOTA_ERROR_PATTERNS = [
  /rate.?limit/i,
  /quota\s*(?:exceeded|exhausted|limit|reached)/i,
  /insufficient_quota|out of quota|RESOURCE_EXHAUSTED/i,
  /\bHTTP\s*429\b|\b429\s+Too Many Requests\b/i,
  /limit reached/i,
  /hit your.{0,25}limit/i,
  /too many requests/i,
  /usage limit/i,
  /credit.*exhausted/i,
];

export interface ToolActivityEvent {
  toolName: string;
  detail?: string;
}

export interface RunProviderOptions {
  cwd: string;
  model?: string;
  effort?: "low" | "medium" | "high";
  mcpConfigPath?: string;
  mcpServerNames?: string[];
  autonomyMode?: AutonomyMode;
  timeoutMs?: number;
  idleTimeoutMs?: number;
  maxTimeoutMs?: number;
  guardrails?: GuardrailsEngine;
  onToolActivity?: (event: ToolActivityEvent) => void;
  traceId?: string;
  parentSpanId?: string;
  useCircuitBreaker?: boolean;
  maxTransientRetries?: number;
}

export interface ProviderRunResult {
  provider: ProviderId;
  cliName: string;
  ok: boolean;
  quotaExceeded: boolean;
  output: string;
  stderr: string;
  durationMs: number;
  dlpRedactionsCount: number;
  usageTokens?: number;
}

export function isQuotaError(text: string): boolean {
  return QUOTA_ERROR_PATTERNS.some((p) => p.test(text));
}

export function summarizeToolInput(toolName: string, input: unknown): string | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const obj = input as Record<string, unknown>;

  // Special case: MCP call_mcp_tool (ServerName + ToolName)
  if (typeof obj.ServerName === "string" && typeof obj.ToolName === "string") {
    return `${obj.ServerName} · ${obj.ToolName}`;
  }

  const preferredKeys = [
    "CommandLine",
    "command",
    "Path",
    "file_path",
    "TargetFile",
    "AbsolutePath",
    "DirectoryPath",
    "SearchPath",
    "path",
    "Url",
    "url",
    "Query",
    "query",
    "Pattern",
    "pattern",
    "focus",
    "title",
    "name",
    "prompt",
  ];
  for (const key of preferredKeys) {
    if (typeof obj[key] === "string" && obj[key].trim().length > 0) {
      let val = obj[key].trim().replace(/\s+/g, " ");
      // Shorten long absolute Windows/POSIX paths to the last 3 segments for crisp readability
      if (/^(?:[A-Za-z]:\\|\/)/.test(val) && val.length > 52) {
        const parts = val.replace(/\\/g, "/").split("/").filter(Boolean);
        if (parts.length > 3) {
          val = `…/${parts.slice(-3).join("/")}`;
        }
      }
      return val.length > 72 ? `${val.slice(0, 69)}...` : val;
    }
  }
  const firstStr = Object.values(obj).find((v) => typeof v === "string" && v.trim().length > 0) as
    | string
    | undefined;
  if (firstStr) {
    const clean = firstStr.trim().replace(/\s+/g, " ");
    return clean.length > 72 ? `${clean.slice(0, 69)}...` : clean;
  }
  void toolName;
  return undefined;
}

export function parseClaudeStreamJsonLine(line: string): {
  toolUses: ToolActivityEvent[];
  assistantText?: string;
  finalResult?: string;
  usageTokens?: number;
} {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return { toolUses: [] };
  try {
    const msg = JSON.parse(trimmed) as Record<string, unknown>;
    const toolUses: ToolActivityEvent[] = [];
    let assistantText: string | undefined;
    let finalResult: string | undefined;
    let usageTokens: number | undefined;

    if (msg.type === "assistant" && msg.message && typeof msg.message === "object") {
      const content = (msg.message as Record<string, unknown>).content;
      if (Array.isArray(content)) {
        const textParts: string[] = [];
        for (const block of content) {
          if (!block || typeof block !== "object") continue;
          const b = block as Record<string, unknown>;
          if (b.type === "tool_use" && typeof b.name === "string") {
            toolUses.push({
              toolName: b.name,
              detail: summarizeToolInput(b.name, b.input),
            });
          } else if (b.type === "text" && typeof b.text === "string") {
            textParts.push(b.text);
          }
        }
        if (textParts.length > 0) assistantText = textParts.join("\n");
      }
    } else if (msg.type === "result") {
      if (typeof msg.result === "string") finalResult = msg.result;
      if (msg.usage && typeof msg.usage === "object") {
        const u = msg.usage as Record<string, unknown>;
        const total =
          Number(u.input_tokens ?? 0) +
          Number(u.output_tokens ?? 0) +
          Number(u.cache_read_input_tokens ?? 0);
        if (total > 0) usageTokens = total;
      }
    }

    return { toolUses, assistantText, finalResult, usageTokens };
  } catch {
    return { toolUses: [] };
  }
}

export function parseAgyStreamJsonLine(line: string): {
  toolUses: ToolActivityEvent[];
  assistantText?: string;
  finalResult?: string;
  errorText?: string;
  usageTokens?: number;
} {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return { toolUses: [] };
  try {
    const msg = JSON.parse(trimmed) as Record<string, unknown>;
    const toolUses: ToolActivityEvent[] = [];
    let assistantText: string | undefined;
    let finalResult: string | undefined;
    let errorText: string | undefined;
    let usageTokens: number | undefined;

    if (msg.event === "step_update" && msg.step_update && typeof msg.step_update === "object") {
      const su = msg.step_update as Record<string, unknown>;
      const stepType = typeof su.step_type === "string" ? su.step_type : "";
      if (su.state === "ACTIVE" && stepType && !["user_input", "agent_response", "thinking"].includes(stepType)) {
        const toolInfo =
          su.tool_info && typeof su.tool_info === "object"
            ? (su.tool_info as Record<string, unknown>)
            : undefined;
        const toolName =
          (typeof su.tool_name === "string" && su.tool_name) ||
          (typeof toolInfo?.name === "string" && toolInfo.name) ||
          stepType;
        if (toolName !== "update_steps" && toolName !== "update_focus") {
          const params = toolInfo?.parameters ?? su.tool_input ?? su.args ?? su.input;
          const detail = summarizeToolInput(toolName, params);
          toolUses.push({ toolName, detail });
        }
      }
      if (typeof su.text_delta === "string" && su.text_delta) {
        assistantText = su.text_delta;
      }
    } else if (msg.event === "result" && msg.result && typeof msg.result === "object") {
      const r = msg.result as Record<string, unknown>;
      if (typeof r.response === "string") finalResult = r.response;
      if (r.status && r.status !== "SUCCESS" && typeof r.error === "string") {
        errorText = r.error;
      }
      if (r.usage && typeof r.usage === "object") {
        const u = r.usage as Record<string, unknown>;
        const total = Number(u.total_tokens ?? 0);
        if (total > 0) usageTokens = total;
      }
    }

    return { toolUses, assistantText, finalResult, errorText, usageTokens };
  } catch {
    return { toolUses: [] };
  }
}

const AGY_MAX_INLINE_PROMPT_CHARS = 20_000;

function prepareAgyPromptArg(prompt: string): { promptArg: string; tempPromptFile?: string } {
  if (prompt.length <= AGY_MAX_INLINE_PROMPT_CHARS) {
    return { promptArg: prompt };
  }
  const tmpFile = path.join(
    os.tmpdir(),
    `ultron-agy-prompt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.md`
  );
  fs.writeFileSync(tmpFile, prompt, "utf8");
  return {
    promptArg: `Leia integralmente o arquivo "${tmpFile}" usando read_file e responda diretamente ao último pedido do usuário contido nele.`,
    tempPromptFile: tmpFile,
  };
}

export function buildCliInvocation(
  status: ProviderStatus,
  prompt: string,
  model?: string,
  effort?: "low" | "medium" | "high",
  mcpConfigPath?: string,
  autonomyMode: AutonomyMode = "assisted",
  mcpServerNames: string[] = [],
  streamJson = false
): { args: string[]; stdin?: string } {
  if (status.provider === "claude") {
    const args: string[] = [];
    if (model) args.push("--model", model);
    if (mcpConfigPath) args.push("--mcp-config", mcpConfigPath);
    if (autonomyMode === "autonomous") {
      args.push("--permission-mode", "bypassPermissions");
    } else if (autonomyMode === "assisted") {
      // Claude CLI requires explicit server prefix `mcp__<server>__*` (generic `mcp__*` is rejected)
      const mcpRules = mcpServerNames
        .map((n) => n.trim())
        .filter(Boolean)
        .map((n) => `mcp__${n}__*`);
      const allowed = [
        "Read",
        "Glob",
        "Grep",
        "WebFetch",
        "WebSearch",
        ...mcpRules,
      ].join(",");
      args.push("--permission-mode", "auto", "--allowedTools", allowed);
    } else {
      args.push("--allowedTools", "Read,Glob,Grep,WebFetch,WebSearch");
    }
    if (streamJson) {
      args.push("--output-format", "stream-json", "--verbose");
    }
    args.push("-p");
    return { args, stdin: prompt };
  }
  if (status.provider === "codex") {
    const args: string[] = ["exec", "--skip-git-repo-check"];
    if (model) args.push("-m", model);
    if (autonomyMode === "autonomous") {
      args.push("--dangerously-bypass-approvals-and-sandbox");
    } else if (autonomyMode === "assisted") {
      args.push("--approve-for-me");
    } else {
      args.push("--sandbox", "read-only");
    }
    args.push("-");
    return { args, stdin: prompt };
  }
  // Gemini via native agy.exe (supports --effort low|medium|high and --mode) or fallback gemini.cmd (via stdin)
  if (status.resolvedPath?.toLowerCase().endsWith(".cmd")) {
    const args = model ? ["-m", model, "-p", ""] : ["-p", ""];
    return { args, stdin: prompt };
  }
  const args: string[] = [];
  if (model) args.push("--model", model);
  if (effort) args.push("--effort", effort);
  if (autonomyMode === "autonomous") {
    args.push("--dangerously-skip-permissions");
  } else if (autonomyMode === "assisted") {
    args.push("--mode", "auto");
    const mcpAllows = mcpServerNames
      .map((n) => n.trim())
      .filter(Boolean)
      .map((n) => `mcp(${n}/*)`);
    const agyAllows = [
      "read_file(*)",
      "write_file(*)",
      "edit_file(*)",
      "multi_replace_file_content(*)",
      "list_dir(*)",
      "find_by_name(*)",
      "grep_search(*)",
      "read_url_content(*)",
      "web_fetch(*)",
      "web_search(*)",
      "search_web(*)",
      "run_command(*)",
      ...mcpAllows,
    ];
    args.push("--settings", JSON.stringify({ permissions: { allow: agyAllows } }));
  } else {
    args.push("--mode", "plan");
  }
  if (streamJson) {
    args.push("--output-format", "stream-json");
  }
  args.push("-p", prompt);
  return { args };
}

export class ProviderRunner {
  private readonly statuses: Map<ProviderId, ProviderStatus>;

  constructor() {
    this.statuses = new Map(detectProviders().map((s) => [s.provider, s]));
  }

  run(provider: ProviderId, prompt: string, options: RunProviderOptions): ProviderRunResult {
    const status = this.statuses.get(provider);
    if (!status || !status.installed || !status.resolvedPath) {
      return {
        provider,
        cliName: status?.cliName ?? provider,
        ok: false,
        quotaExceeded: false,
        output: "",
        stderr: `CLI do provedor "${provider}" não está instalada.`,
        durationMs: 0,
        dlpRedactionsCount: 0,
      };
    }

    const guard = options.guardrails ?? new GuardrailsEngine();
    const autonomyMode = options.autonomyMode ?? guard.getConfig().autonomyMode;
    const { text: safePrompt, redactionsCount } = guard.sanitizeForExternalProvider(prompt);
    const isNativeAgy =
      provider === "gemini" && !status.resolvedPath.toLowerCase().endsWith(".cmd");
    const agyPrepared = isNativeAgy ? prepareAgyPromptArg(safePrompt) : { promptArg: safePrompt };
    const { args: cliArgs, stdin } = buildCliInvocation(
      status,
      agyPrepared.promptArg,
      options.model,
      options.effort,
      options.mcpConfigPath,
      autonomyMode,
      options.mcpServerNames ?? []
    );
    const timeout = options.timeoutMs ?? guard.getConfig().subagentTimeoutMs;
    const start = Date.now();

    const isWinCmd =
      process.platform === "win32" && status.resolvedPath.toLowerCase().endsWith(".cmd");

    const spawnOpts = {
      cwd: options.cwd,
      encoding: "utf8" as const,
      timeout,
      input: stdin,
      env: { ...process.env, NODE_OPTIONS: process.env.NODE_OPTIONS ?? "--use-system-ca" },
    };

    try {
      const proc = isWinCmd
        ? spawnSync("cmd.exe", ["/c", status.resolvedPath, ...cliArgs], spawnOpts)
        : spawnSync(status.resolvedPath, cliArgs, spawnOpts);

      const durationMs = Date.now() - start;
      const stdout = (proc.stdout ?? "").trim();
      const stderr = (proc.stderr ?? (proc.error ? proc.error.message : "")).trim();
      const failedExit = proc.status !== 0 || Boolean(proc.error);
      const quotaExceeded =
        (failedExit && isQuotaError(`${stdout}\n${stderr}`)) ||
        (!stdout && isQuotaError(stderr));
      const ok = !failedExit && !quotaExceeded && stdout.length > 0;

      return {
        provider,
        cliName: status.cliName,
        ok,
        quotaExceeded,
        output: stdout,
        stderr,
        durationMs,
        dlpRedactionsCount: redactionsCount,
      };
    } finally {
      if (agyPrepared.tempPromptFile) {
        try {
          fs.rmSync(agyPrepared.tempPromptFile, { force: true });
        } catch {
          // ignore cleanup errors
        }
      }
    }
  }

  async runAsync(
    provider: ProviderId,
    prompt: string,
    options: RunProviderOptions
  ): Promise<ProviderRunResult> {
    const projectRoot = options.cwd;
    const circuitKey = `provider:${provider}`;
    const useCb = options.useCircuitBreaker !== false;
    const cbRegistry = useCb ? new CircuitBreakerRegistry(projectRoot) : null;

    if (cbRegistry) {
      const check = cbRegistry.canExecute(circuitKey);
      if (!check.allowed) {
        const waitSec = Math.max(1, Math.ceil((check.retryAfterMs ?? 0) / 1000));
        const reason = `Circuit Breaker OPEN para ${provider.toUpperCase()} (retentativa em ${waitSec}s${check.reason ? ` · ${check.reason}` : ""})`;
        logStructuredEvent(projectRoot, {
          level: "warn",
          component: "runner",
          event: "circuit_breaker_open",
          traceId: options.traceId,
          provider,
          model: options.model,
          status: "warn",
          message: reason,
          attrs: { circuitKey, retryAfterMs: check.retryAfterMs },
        });
        return {
          provider,
          cliName: this.statuses.get(provider)?.cliName ?? provider,
          ok: false,
          quotaExceeded: false,
          output: "",
          stderr: reason,
          durationMs: 0,
          dlpRedactionsCount: 0,
        };
      }
    }

    const span = startTraceSpan(projectRoot, {
      name: `provider.run.${provider}`,
      component: "runner",
      traceId: options.traceId,
      parentSpanId: options.parentSpanId,
      provider,
      model: options.model,
      attrs: { effort: options.effort ?? "default" },
    });

    const maxAttempts = Math.max(1, (options.maxTransientRetries ?? 1) + 1);
    let lastResult: ProviderRunResult | null = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const res = await this.executeSingleRunAsync(provider, prompt, options);
      lastResult = res;
      if (res.ok) {
        cbRegistry?.recordSuccess(circuitKey);
        span.end("ok", {
          attrs: {
            attempt,
            usageTokens: res.usageTokens,
            dlpRedactionsCount: res.dlpRedactionsCount,
          },
        });
        logStructuredEvent(projectRoot, {
          level: "info",
          component: "runner",
          event: "provider_run_ok",
          traceId: span.traceId,
          spanId: span.spanId,
          provider,
          model: options.model,
          durationMs: res.durationMs,
          status: "ok",
          message: `${provider.toUpperCase()} concluiu em ${res.durationMs}ms`,
          attrs: { attempt, usageTokens: res.usageTokens },
        });
        return res;
      }

      const failMsg = res.stderr || res.output || "erro desconhecido";
      const transient = !res.quotaExceeded && isTransientError(failMsg);
      if (transient && attempt < maxAttempts) {
        const delayMs = 350 * Math.pow(2, attempt - 1) + Math.round(Math.random() * 150);
        logStructuredEvent(projectRoot, {
          level: "warn",
          component: "runner",
          event: "provider_transient_retry",
          traceId: span.traceId,
          spanId: span.spanId,
          provider,
          model: options.model,
          status: "warn",
          message: `Erro transitório em ${provider.toUpperCase()} (tentativa ${attempt}/${maxAttempts}), aguardando ${delayMs}ms: ${failMsg.slice(0, 120)}`,
          attrs: { attempt, delayMs },
        });
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }

      cbRegistry?.recordFailure(circuitKey, failMsg, {
        immediateOpen: res.quotaExceeded,
      });
      const isTimeout = /timeout/i.test(failMsg);
      span.end("error", {
        errorMessage: failMsg.slice(0, 200),
        attrs: {
          attempt,
          quotaExceeded: res.quotaExceeded,
          timeout: isTimeout,
        },
      });
      logStructuredEvent(projectRoot, {
        level: "error",
        component: "runner",
        event: res.quotaExceeded ? "provider_quota_hit" : isTimeout ? "provider_timeout" : "provider_run_error",
        traceId: span.traceId,
        spanId: span.spanId,
        provider,
        model: options.model,
        durationMs: res.durationMs,
        status: "error",
        message: `${provider.toUpperCase()} falhou: ${failMsg.slice(0, 180)}`,
        attrs: { attempt, quotaExceeded: res.quotaExceeded, timeout: isTimeout },
      });
      return res;
    }

    return lastResult!;
  }

  private executeSingleRunAsync(
    provider: ProviderId,
    prompt: string,
    options: RunProviderOptions
  ): Promise<ProviderRunResult> {
    const status = this.statuses.get(provider);
    if (!status || !status.installed || !status.resolvedPath) {
      return Promise.resolve({
        provider,
        cliName: status?.cliName ?? provider,
        ok: false,
        quotaExceeded: false,
        output: "",
        stderr: `CLI do provedor "${provider}" não está instalada.`,
        durationMs: 0,
        dlpRedactionsCount: 0,
      });
    }

    const guard = options.guardrails ?? new GuardrailsEngine();
    const autonomyMode = options.autonomyMode ?? guard.getConfig().autonomyMode;
    const useClaudeStream = provider === "claude" && Boolean(options.onToolActivity);
    const isNativeAgy =
      provider === "gemini" && !status.resolvedPath.toLowerCase().endsWith(".cmd");
    const useAgyStream = isNativeAgy && Boolean(options.onToolActivity);
    const useAnyStream = useClaudeStream || useAgyStream;
    const { text: safePrompt, redactionsCount } = guard.sanitizeForExternalProvider(prompt);
    const agyPrepared = isNativeAgy ? prepareAgyPromptArg(safePrompt) : { promptArg: safePrompt };
    const { args: cliArgs, stdin } = buildCliInvocation(
      status,
      agyPrepared.promptArg,
      options.model,
      options.effort,
      options.mcpConfigPath,
      autonomyMode,
      options.mcpServerNames ?? [],
      useAnyStream
    );
    const baseTimeout = options.timeoutMs ?? guard.getConfig().subagentTimeoutMs;
    const idleTimeoutMs = options.idleTimeoutMs ?? baseTimeout;
    const maxTimeoutMs = options.maxTimeoutMs ?? Math.max(baseTimeout, idleTimeoutMs * 2);
    const start = Date.now();
    const isWinCmd =
      process.platform === "win32" && status.resolvedPath.toLowerCase().endsWith(".cmd");

    const cleanupTempPrompt = (): void => {
      if (agyPrepared.tempPromptFile) {
        globalProcessWatchdog.unregisterTempFile(agyPrepared.tempPromptFile);
        try {
          fs.rmSync(agyPrepared.tempPromptFile, { force: true });
        } catch {
          // ignore cleanup errors
        }
      }
    };
    if (agyPrepared.tempPromptFile) {
      globalProcessWatchdog.registerTempFile(agyPrepared.tempPromptFile);
    }

    return new Promise((resolve) => {
      const cmd = isWinCmd ? "cmd.exe" : status.resolvedPath!;
      const args = isWinCmd ? ["/c", status.resolvedPath!, ...cliArgs] : cliArgs;

      let child: ChildProcessWithoutNullStreams;
      try {
        child = spawn(cmd, args, {
          cwd: options.cwd,
          env: { ...process.env, NODE_OPTIONS: process.env.NODE_OPTIONS ?? "--use-system-ca" },
          stdio: ["pipe", "pipe", "pipe"],
        });
        globalProcessWatchdog.registerChild(child, `${provider}:${options.model ?? "default"}`);
      } catch (err) {
        cleanupTempPrompt();
        resolve({
          provider,
          cliName: status.cliName,
          ok: false,
          quotaExceeded: false,
          output: "",
          stderr: err instanceof Error ? err.message : String(err),
          durationMs: Date.now() - start,
          dlpRedactionsCount: redactionsCount,
        });
        return;
      }

      let stdout = "";
      let streamLineBuf = "";
      let streamFinalResult = "";
      let streamLastAssistantText = "";
      let streamUsageTokens: number | undefined;
      let stderr = "";
      let settled = false;
      let idleTimer: NodeJS.Timeout | null = null;
      let maxTimer: NodeJS.Timeout | null = null;

      const clearAllTimers = (): void => {
        if (idleTimer) clearTimeout(idleTimer);
        if (maxTimer) clearTimeout(maxTimer);
        idleTimer = null;
        maxTimer = null;
        cleanupTempPrompt();
      };

      const failTimeout = (reason: string): void => {
        if (settled) return;
        settled = true;
        clearAllTimers();
        child.kill();
        resolve({
          provider,
          cliName: status.cliName,
          ok: false,
          quotaExceeded: false,
          output: (useAnyStream ? streamFinalResult || streamLastAssistantText : stdout).trim(),
          stderr: reason,
          durationMs: Date.now() - start,
          dlpRedactionsCount: redactionsCount,
        });
      };

      const resetIdleTimer = (): void => {
        if (settled) return;
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
          failTimeout(`Timeout por inatividade (${Math.round(idleTimeoutMs / 1000)}s sem saída)`);
        }, idleTimeoutMs);
      };

      resetIdleTimer();
      maxTimer = setTimeout(() => {
        failTimeout(`Timeout máximo atingido (${Math.round(maxTimeoutMs / 60000)} min)`);
      }, maxTimeoutMs);

      const processStreamLine = (line: string): void => {
        if (useClaudeStream) {
          const parsed = parseClaudeStreamJsonLine(line);
          for (const ev of parsed.toolUses) {
            options.onToolActivity?.(ev);
          }
          if (parsed.assistantText) streamLastAssistantText = parsed.assistantText;
          if (parsed.finalResult) streamFinalResult = parsed.finalResult;
          if (parsed.usageTokens) streamUsageTokens = parsed.usageTokens;
        } else if (useAgyStream) {
          const parsed = parseAgyStreamJsonLine(line);
          for (const ev of parsed.toolUses) {
            options.onToolActivity?.(ev);
          }
          if (parsed.assistantText) streamLastAssistantText += parsed.assistantText;
          if (parsed.finalResult) streamFinalResult = parsed.finalResult;
          if (parsed.usageTokens) streamUsageTokens = parsed.usageTokens;
        }
      };

      child.stdout.on("data", (chunk: Buffer) => {
        resetIdleTimer();
        const text = chunk.toString("utf8");
        stdout += text;
        if (useAnyStream) {
          streamLineBuf += text;
          const lines = streamLineBuf.split(/\r?\n/);
          streamLineBuf = lines.pop() ?? "";
          for (const line of lines) {
            processStreamLine(line);
          }
        }
      });
      child.stderr.on("data", (chunk: Buffer) => {
        resetIdleTimer();
        stderr += chunk.toString("utf8");
      });

      child.on("error", (err) => {
        if (!settled) {
          settled = true;
          clearAllTimers();
          resolve({
            provider,
            cliName: status.cliName,
            ok: false,
            quotaExceeded: false,
            output: "",
            stderr: err.message,
            durationMs: Date.now() - start,
            dlpRedactionsCount: redactionsCount,
          });
        }
      });

      child.on("close", (code) => {
        if (!settled) {
          settled = true;
          clearAllTimers();
          if (useAnyStream && streamLineBuf.trim()) {
            processStreamLine(streamLineBuf);
          }
          const outTrim = (
            useAnyStream
              ? streamFinalResult || streamLastAssistantText || stdout
              : stdout
          ).trim();
          const errTrim = stderr.trim();
          const failedExit = code !== 0;
          const quotaExceeded =
            (failedExit && isQuotaError(`${outTrim}\n${errTrim}`)) ||
            (!outTrim && isQuotaError(errTrim));
          resolve({
            provider,
            cliName: status.cliName,
            ok: !failedExit && !quotaExceeded && outTrim.length > 0,
            quotaExceeded,
            output: outTrim,
            stderr: errTrim,
            durationMs: Date.now() - start,
            dlpRedactionsCount: redactionsCount,
            usageTokens: streamUsageTokens,
          });
        }
      });

      if (stdin !== undefined) {
        child.stdin.write(stdin, "utf8");
      }
      child.stdin.end();
    });
  }
}
