import { ChildProcess, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { CircuitBreakerStatus, CircuitState, redactSecrets } from "@ultron/shared";

export interface CircuitBreakerConfig {
  failureThreshold: number;
  cooldownMs: number;
  quotaCooldownMs: number;
}

export const DEFAULT_CIRCUIT_CONFIG: CircuitBreakerConfig = {
  failureThreshold: 3,
  cooldownMs: 60_000,
  quotaCooldownMs: 300_000,
};

interface PersistedCircuitEntry {
  state: CircuitState;
  consecutiveFailures: number;
  totalFailures: number;
  totalSuccesses: number;
  lastFailureAt?: string;
  lastSuccessAt?: string;
  openedAt?: string;
  nextRetryAtMs?: number;
  lastError?: string;
}

interface PersistedResilienceFile {
  circuits: Record<string, PersistedCircuitEntry>;
}

/**
 * Persistent Circuit Breaker (`CLOSED` -> `OPEN` -> `HALF_OPEN`) shared across CLI,
 * subagents, MCP Hub, and Web Dashboard via `.ultron/resilience.json`.
 */
export class CircuitBreakerRegistry {
  private readonly filePath: string;
  private readonly config: CircuitBreakerConfig;

  constructor(projectRoot: string, config: Partial<CircuitBreakerConfig> = {}) {
    this.filePath = path.join(path.resolve(projectRoot), ".ultron", "resilience.json");
    this.config = { ...DEFAULT_CIRCUIT_CONFIG, ...config };
  }

  private load(): PersistedResilienceFile {
    try {
      if (!fs.existsSync(this.filePath)) return { circuits: {} };
      const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as PersistedResilienceFile;
      return parsed && typeof parsed.circuits === "object" ? parsed : { circuits: {} };
    } catch {
      return { circuits: {} };
    }
  }

  private save(data: PersistedResilienceFile): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(this.filePath, JSON.stringify(data, null, 2) + "\n", "utf8");
    } catch {
      // Non-fatal if resilience state cannot be persisted
    }
  }

  canExecute(key: string, nowMs = Date.now()): { allowed: boolean; state: CircuitState; retryAfterMs?: number; reason?: string } {
    const data = this.load();
    const entry = data.circuits[key];
    if (!entry || entry.state === "CLOSED") {
      return { allowed: true, state: "CLOSED" };
    }
    if (entry.state === "OPEN") {
      const nextRetry = entry.nextRetryAtMs ?? 0;
      if (nowMs >= nextRetry) {
        entry.state = "HALF_OPEN";
        this.save(data);
        return { allowed: true, state: "HALF_OPEN" };
      }
      return {
        allowed: false,
        state: "OPEN",
        retryAfterMs: Math.max(0, nextRetry - nowMs),
        reason: entry.lastError,
      };
    }
    // HALF_OPEN: allow probe
    return { allowed: true, state: "HALF_OPEN" };
  }

  recordSuccess(key: string, nowMs = Date.now()): CircuitBreakerStatus {
    const data = this.load();
    const prev = data.circuits[key];
    const next: PersistedCircuitEntry = {
      state: "CLOSED",
      consecutiveFailures: 0,
      totalFailures: prev?.totalFailures ?? 0,
      totalSuccesses: (prev?.totalSuccesses ?? 0) + 1,
      lastFailureAt: prev?.lastFailureAt,
      lastSuccessAt: new Date(nowMs).toISOString(),
    };
    data.circuits[key] = next;
    this.save(data);
    return this.toStatus(key, next, nowMs);
  }

  recordFailure(
    key: string,
    reason: string,
    opts: { immediateOpen?: boolean; cooldownMs?: number; nowMs?: number } = {}
  ): CircuitBreakerStatus {
    const nowMs = opts.nowMs ?? Date.now();
    const data = this.load();
    const prev = data.circuits[key];
    const consecutiveFailures = (prev?.consecutiveFailures ?? 0) + 1;
    const totalFailures = (prev?.totalFailures ?? 0) + 1;
    const shouldOpen =
      Boolean(opts.immediateOpen) ||
      prev?.state === "HALF_OPEN" ||
      consecutiveFailures >= this.config.failureThreshold;

    const cooldown =
      opts.cooldownMs ??
      (opts.immediateOpen ? this.config.quotaCooldownMs : this.config.cooldownMs);

    const next: PersistedCircuitEntry = {
      state: shouldOpen ? "OPEN" : "CLOSED",
      consecutiveFailures,
      totalFailures,
      totalSuccesses: prev?.totalSuccesses ?? 0,
      lastFailureAt: new Date(nowMs).toISOString(),
      lastSuccessAt: prev?.lastSuccessAt,
      openedAt: shouldOpen ? new Date(nowMs).toISOString() : prev?.openedAt,
      nextRetryAtMs: shouldOpen ? nowMs + cooldown : undefined,
      lastError: redactSecrets(reason).sanitized.slice(0, 200),
    };
    data.circuits[key] = next;
    this.save(data);
    return this.toStatus(key, next, nowMs);
  }

  reset(key?: string): void {
    const data = this.load();
    if (!key || key === "all") {
      data.circuits = {};
    } else {
      delete data.circuits[key];
    }
    this.save(data);
  }

  listStates(nowMs = Date.now()): CircuitBreakerStatus[] {
    const data = this.load();
    return Object.entries(data.circuits)
      .map(([key, entry]) => this.toStatus(key, entry, nowMs))
      .sort((a, b) => a.key.localeCompare(b.key));
  }

  private toStatus(key: string, entry: PersistedCircuitEntry, nowMs: number): CircuitBreakerStatus {
    let state: CircuitState = entry.state;
    if (state === "OPEN" && entry.nextRetryAtMs && nowMs >= entry.nextRetryAtMs) {
      state = "HALF_OPEN";
    }
    return {
      key,
      state,
      consecutiveFailures: entry.consecutiveFailures,
      totalFailures: entry.totalFailures,
      totalSuccesses: entry.totalSuccesses,
      lastFailureAt: entry.lastFailureAt,
      lastSuccessAt: entry.lastSuccessAt,
      openedAt: entry.openedAt,
      nextRetryAt: entry.nextRetryAtMs ? new Date(entry.nextRetryAtMs).toISOString() : undefined,
      lastError: entry.lastError,
    };
  }
}

const PERMANENT_ERROR_PATTERNS: RegExp[] = [
  /hit your (?:session |weekly |usage )?limit/i,
  /insufficient_quota/i,
  /resource_exhausted/i,
  /\b401\b|unauthorized|invalid.?api.?key|authentication failed/i,
  /\b403\b|forbidden|permission denied/i,
  /não está instalada|not recognized as an internal/i,
];

const TRANSIENT_ERROR_PATTERNS: RegExp[] = [
  /ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|EPIPE|EPERM|EBUSY|EMFILE/i,
  /socket hang up|fetch failed|network error|connection reset|temporarily unavailable/i,
  /\b(?:502|503|504)\b|bad gateway|service unavailable|gateway timeout/i,
  /rate.?limit.*retry|too many requests/i,
];

/**
 * Classifies whether an error message represents a transient fault worth retrying
 * with exponential backoff (never retries permanent auth/quota/missing-binary errors).
 */
export function isTransientError(message: string): boolean {
  if (!message) return false;
  if (PERMANENT_ERROR_PATTERNS.some((re) => re.test(message))) return false;
  return TRANSIENT_ERROR_PATTERNS.some((re) => re.test(message));
}

export interface RetryOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  jitterRatio?: number;
  shouldRetry?: (err: unknown, attempt: number) => boolean;
  onRetry?: (err: unknown, attempt: number, delayMs: number) => void;
}

/**
 * Executes an async operation with Exponential Backoff + Jitter for transient failures.
 */
export async function retryWithBackoff<T>(
  fn: (attempt: number) => Promise<T>,
  opts: RetryOptions = {}
): Promise<T> {
  const maxAttempts = Math.max(1, opts.maxAttempts ?? 3);
  const baseDelayMs = Math.max(10, opts.baseDelayMs ?? 300);
  const maxDelayMs = Math.max(baseDelayMs, opts.maxDelayMs ?? 5_000);
  const jitterRatio = Math.max(0, Math.min(0.5, opts.jitterRatio ?? 0.25));

  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const retryable = opts.shouldRetry ? opts.shouldRetry(err, attempt) : isTransientError(msg);
      if (attempt >= maxAttempts || !retryable) {
        throw err;
      }
      const exp = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt - 1));
      const jitter = exp * jitterRatio * (Math.random() * 2 - 1);
      const delayMs = Math.max(10, Math.round(exp + jitter));
      opts.onRetry?.(err, attempt, delayMs);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastErr;
}

interface TrackedChild {
  child: ChildProcess;
  label: string;
  startedAt: number;
}

/**
 * Central Process Watchdog & Graceful Shutdown coordinator.
 * Tracks spawned child processes (`claude`, `codex`, `agy`, MCP servers) and temp files,
 * guaranteeing clean termination of orphaned trees on exit/SIGTERM.
 */
export class ProcessWatchdog {
  private readonly children = new Map<ChildProcess, TrackedChild>();
  private readonly tempFiles = new Set<string>();
  private installed = false;

  registerChild(child: ChildProcess, label: string): void {
    this.children.set(child, { child, label, startedAt: Date.now() });
    const remove = () => {
      this.children.delete(child);
    };
    child.once("close", remove);
    child.once("exit", remove);
    child.once("error", remove);
  }

  registerTempFile(filePath: string): void {
    this.tempFiles.add(filePath);
  }

  unregisterTempFile(filePath: string): void {
    this.tempFiles.delete(filePath);
  }

  getActiveCount(): number {
    return this.children.size;
  }

  listActive(): Array<{ pid?: number; label: string; ageMs: number }> {
    const now = Date.now();
    return Array.from(this.children.values()).map((c) => ({
      pid: c.child.pid,
      label: c.label,
      ageMs: Math.max(0, now - c.startedAt),
    }));
  }

  cleanupAll(): { killedChildren: number; removedTempFiles: number } {
    let killedChildren = 0;
    for (const { child } of this.children.values()) {
      try {
        if (child.pid && !child.killed) {
          if (process.platform === "win32") {
            spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
              stdio: "ignore",
              windowsHide: true,
              timeout: 1500,
            });
          } else {
            child.kill("SIGTERM");
          }
          killedChildren++;
        }
      } catch {
        // ignore cleanup errors
      }
    }
    this.children.clear();

    let removedTempFiles = 0;
    for (const f of this.tempFiles) {
      try {
        if (fs.existsSync(f)) {
          fs.rmSync(f, { force: true });
          removedTempFiles++;
        }
      } catch {
        // ignore
      }
    }
    this.tempFiles.clear();
    return { killedChildren, removedTempFiles };
  }

  installShutdownHooks(onBeforeExit?: () => void): void {
    if (this.installed) return;
    this.installed = true;
    const shutdown = () => {
      try {
        onBeforeExit?.();
      } catch {
        // ignore
      }
      this.cleanupAll();
    };
    process.once("SIGTERM", () => {
      shutdown();
      process.exit(0);
    });
    process.once("exit", () => {
      this.cleanupAll();
    });
  }
}

export const globalProcessWatchdog = new ProcessWatchdog();
