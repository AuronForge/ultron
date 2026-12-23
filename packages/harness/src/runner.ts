import { spawnSync } from "node:child_process";
import { ProviderId, ProviderStatus } from "@ultron/shared";
import { GuardrailsEngine } from "./guardrails.js";
import { detectProviders } from "./providers.js";

const QUOTA_ERROR_PATTERNS = [
  /rate.?limit/i,
  /quota/i,
  /\b429\b/,
  /limit reached/i,
  /too many requests/i,
  /usage limit/i,
  /credit.*exhausted/i,
  /capacity/i,
];

export interface RunProviderOptions {
  cwd: string;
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

function buildCliArgs(status: ProviderStatus, prompt: string): string[] {
  if (status.provider === "claude") {
    return ["-p", prompt];
  }
  if (status.provider === "codex") {
    return ["exec", prompt];
  }
  // Gemini via agy or gemini CLI
  return ["-p", prompt];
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
    const { text: safePrompt, redactionsCount } = guard.sanitizeForExternalProvider(prompt);
    const cliArgs = buildCliArgs(status, safePrompt);
    const timeout = options.timeoutMs ?? guard.getConfig().subagentTimeoutMs;
    const start = Date.now();

    const isWinCmd =
      process.platform === "win32" && status.resolvedPath.toLowerCase().endsWith(".cmd");

    const proc = isWinCmd
      ? spawnSync("cmd.exe", ["/c", status.resolvedPath, ...cliArgs], {
          cwd: options.cwd,
          encoding: "utf8",
          timeout,
          env: { ...process.env, NODE_OPTIONS: process.env.NODE_OPTIONS ?? "--use-system-ca" },
        })
      : spawnSync(status.resolvedPath, cliArgs, {
          cwd: options.cwd,
          encoding: "utf8",
          timeout,
          env: { ...process.env, NODE_OPTIONS: process.env.NODE_OPTIONS ?? "--use-system-ca" },
        });

    const durationMs = Date.now() - start;
    const stdout = (proc.stdout ?? "").trim();
    const stderr = (proc.stderr ?? "").trim();
    const combined = `${stdout}\n${stderr}`;
    const quotaExceeded = isQuotaError(combined);
    const ok = proc.status === 0 && !quotaExceeded;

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
}
