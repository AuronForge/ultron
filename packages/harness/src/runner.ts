import { spawn, spawnSync } from "node:child_process";
import { AutonomyMode, ProviderId, ProviderStatus } from "@ultron/shared";
import { GuardrailsEngine } from "./guardrails.js";
import { detectProviders } from "./providers.js";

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

export interface RunProviderOptions {
  cwd: string;
  model?: string;
  effort?: "low" | "medium" | "high";
  mcpConfigPath?: string;
  mcpServerNames?: string[];
  autonomyMode?: AutonomyMode;
  timeoutMs?: number;
  guardrails?: GuardrailsEngine;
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
}

export function isQuotaError(text: string): boolean {
  return QUOTA_ERROR_PATTERNS.some((p) => p.test(text));
}

export function buildCliInvocation(
  status: ProviderStatus,
  prompt: string,
  model?: string,
  effort?: "low" | "medium" | "high",
  mcpConfigPath?: string,
  autonomyMode: AutonomyMode = "assisted",
  mcpServerNames: string[] = []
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
  } else {
    args.push("--mode", "plan");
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
    const { args: cliArgs, stdin } = buildCliInvocation(
      status,
      safePrompt,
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

    const proc = isWinCmd
      ? spawnSync("cmd.exe", ["/c", status.resolvedPath, ...cliArgs], spawnOpts)
      : spawnSync(status.resolvedPath, cliArgs, spawnOpts);

    const durationMs = Date.now() - start;
    const stdout = (proc.stdout ?? "").trim();
    const stderr = (proc.stderr ?? "").trim();
    const failedExit = proc.status !== 0;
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
  }

  runAsync(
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
    const { text: safePrompt, redactionsCount } = guard.sanitizeForExternalProvider(prompt);
    const { args: cliArgs, stdin } = buildCliInvocation(
      status,
      safePrompt,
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

    return new Promise((resolve) => {
      const cmd = isWinCmd ? "cmd.exe" : status.resolvedPath!;
      const args = isWinCmd ? ["/c", status.resolvedPath!, ...cliArgs] : cliArgs;

      const child = spawn(cmd, args, {
        cwd: options.cwd,
        env: { ...process.env, NODE_OPTIONS: process.env.NODE_OPTIONS ?? "--use-system-ca" },
        stdio: ["pipe", "pipe", "pipe"],
      });

      let stdout = "";
      let stderr = "";
      let settled = false;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          child.kill();
          resolve({
            provider,
            cliName: status.cliName,
            ok: false,
            quotaExceeded: false,
            output: stdout.trim(),
            stderr: `Timeout após ${timeout}ms`,
            durationMs: Date.now() - start,
            dlpRedactionsCount: redactionsCount,
          });
        }
      }, timeout);

      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });

      child.on("error", (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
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
          clearTimeout(timer);
          const outTrim = stdout.trim();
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
