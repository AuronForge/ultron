import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  CircuitBreakerStatus,
  LogLevel,
  ObservabilitySnapshot,
  ProviderId,
  ProviderLatencyMetrics,
  redactSecrets,
  StructuredLogEntry,
  TraceSpanRecord,
} from "@ultron/shared";

const MAX_LOG_BYTES = 5 * 1024 * 1024; // 5 MB rotation threshold
const MAX_ROTATED_FILES = 3;

export function generateTraceId(): string {
  return crypto.randomBytes(16).toString("hex");
}

export function generateSpanId(): string {
  return crypto.randomBytes(8).toString("hex");
}

export function getLogsDir(projectRoot: string): string {
  return path.join(path.resolve(projectRoot), ".ultron", "logs");
}

export function getLogFilePath(projectRoot: string): string {
  return path.join(getLogsDir(projectRoot), "ultron.jsonl");
}

export function getTracesFilePath(projectRoot: string): string {
  return path.join(getLogsDir(projectRoot), "traces.jsonl");
}

function rotateIfNeeded(filePath: string, maxBytes = MAX_LOG_BYTES): void {
  try {
    if (!fs.existsSync(filePath)) return;
    const stat = fs.statSync(filePath);
    if (stat.size < maxBytes) return;
    for (let i = MAX_ROTATED_FILES - 1; i >= 1; i--) {
      const src = `${filePath}.${i}`;
      const dst = `${filePath}.${i + 1}`;
      if (fs.existsSync(src)) {
        fs.renameSync(src, dst);
      }
    }
    fs.renameSync(filePath, `${filePath}.1`);
  } catch {
    // Non-fatal rotation error
  }
}

function sanitizeAttrs(attrs?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!attrs) return undefined;
  try {
    const raw = JSON.stringify(attrs);
    const cleaned = redactSecrets(raw).sanitized;
    return JSON.parse(cleaned) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function appendJsonLine(filePath: string, payload: unknown): void {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    rotateIfNeeded(filePath);
    fs.appendFileSync(filePath, JSON.stringify(payload) + "\n", "utf8");
  } catch {
    // Observability must never crash the main execution path
  }
}

/**
 * Writes a DLP-sanitized structured JSONL log entry to `.ultron/logs/ultron.jsonl`.
 */
export function logStructuredEvent(
  projectRoot: string,
  entry: Omit<StructuredLogEntry, "timestamp"> & { timestamp?: string }
): StructuredLogEntry {
  const safeEntry: StructuredLogEntry = {
    timestamp: entry.timestamp ?? new Date().toISOString(),
    level: entry.level,
    component: entry.component,
    event: entry.event,
    traceId: entry.traceId,
    spanId: entry.spanId,
    provider: entry.provider,
    model: entry.model,
    durationMs: entry.durationMs,
    status: entry.status,
    message: redactSecrets(entry.message).sanitized,
    attrs: sanitizeAttrs(entry.attrs),
  };
  appendJsonLine(getLogFilePath(projectRoot), safeEntry);
  return safeEntry;
}

/**
 * Reads recent structured JSONL logs with optional filtering by level, component, or traceId.
 */
export function readRecentLogs(
  projectRoot: string,
  options: { limit?: number; level?: LogLevel; component?: string; traceId?: string; search?: string } = {}
): StructuredLogEntry[] {
  const filePath = getLogFilePath(projectRoot);
  if (!fs.existsSync(filePath)) return [];
  const limit = Math.max(1, Math.min(500, options.limit ?? 50));
  const searchLower = options.search?.trim().toLowerCase() ?? "";
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const lines = raw.split(/\r?\n/).filter((l) => l.trim().startsWith("{"));
    const out: StructuredLogEntry[] = [];
    for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
      try {
        const parsed = JSON.parse(lines[i]) as StructuredLogEntry;
        if (options.level && parsed.level !== options.level) continue;
        if (options.component && parsed.component !== options.component) continue;
        if (options.traceId && !(parsed.traceId ?? "").startsWith(options.traceId)) continue;
        if (searchLower) {
          const hay = `${parsed.message} ${parsed.event} ${parsed.component} ${parsed.provider ?? ""} ${parsed.traceId ?? ""}`.toLowerCase();
          if (!hay.includes(searchLower)) continue;
        }
        out.push(parsed);
      } catch {
        // skip malformed line
      }
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Clears `.ultron/logs/ultron.jsonl` and any rotated log files for the given project.
 */
export function clearLogs(projectRoot: string): { clearedFiles: number } {
  const base = getLogFilePath(projectRoot);
  let clearedFiles = 0;
  for (const candidate of [base, `${base}.1`, `${base}.2`, `${base}.3`]) {
    try {
      if (fs.existsSync(candidate)) {
        fs.rmSync(candidate, { force: true });
        clearedFiles++;
      }
    } catch {
      // ignore
    }
  }
  return { clearedFiles };
}

/**
 * Best-effort zero-dependency OpenTelemetry OTLP/HTTP JSON span exporter.
 * Activates automatically when `OTEL_EXPORTER_OTLP_ENDPOINT` is configured.
 */
export function exportSpanToOtlp(span: TraceSpanRecord): void {
  const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim();
  if (!endpoint) return;
  const targetUrl = endpoint.endsWith("/v1/traces")
    ? endpoint
    : `${endpoint.replace(/\/+$/, "")}/v1/traces`;

  const otlpAttrs = Object.entries(span.attrs ?? {}).map(([key, value]) => ({
    key,
    value:
      typeof value === "number"
        ? Number.isInteger(value)
          ? { intValue: String(value) }
          : { doubleValue: value }
        : typeof value === "boolean"
          ? { boolValue: value }
          : { stringValue: String(value) },
  }));
  if (span.provider) {
    otlpAttrs.push({ key: "ultron.provider", value: { stringValue: span.provider } });
  }
  if (span.model) {
    otlpAttrs.push({ key: "ultron.model", value: { stringValue: span.model } });
  }

  const body = {
    resourceSpans: [
      {
        resource: {
          attributes: [
            { key: "service.name", value: { stringValue: "ultron" } },
            { key: "service.namespace", value: { stringValue: "auronforge" } },
          ],
        },
        scopeSpans: [
          {
            scope: { name: span.component },
            spans: [
              {
                traceId: span.traceId,
                spanId: span.spanId,
                parentSpanId: span.parentSpanId ?? "",
                name: span.name,
                kind: 1,
                startTimeUnixNano: String(BigInt(span.startTimeMs) * 1_000_000n),
                endTimeUnixNano: String(BigInt(span.endTimeMs) * 1_000_000n),
                attributes: otlpAttrs,
                status: {
                  code: span.status === "ok" ? 1 : 2,
                  message: span.errorMessage ?? "",
                },
              },
            ],
          },
        ],
      },
    ],
  };

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2000);
    fetch(targetUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
      .catch(() => {
        // Non-blocking OTLP best-effort export
      })
      .finally(() => clearTimeout(timer));
  } catch {
    // Ignore OTLP transport errors
  }
}

export interface ActiveSpanHandle {
  traceId: string;
  spanId: string;
  end: (
    status: "ok" | "error",
    extra?: { errorMessage?: string; attrs?: Record<string, unknown>; provider?: ProviderId; model?: string }
  ) => TraceSpanRecord;
}

/**
 * Starts a local trace span (persisted to `.ultron/logs/traces.jsonl` + optional OTLP export).
 */
export function startTraceSpan(
  projectRoot: string,
  params: {
    name: string;
    component: string;
    traceId?: string;
    parentSpanId?: string;
    provider?: ProviderId;
    model?: string;
    attrs?: Record<string, unknown>;
  }
): ActiveSpanHandle {
  const traceId = params.traceId ?? generateTraceId();
  const spanId = generateSpanId();
  const startTimeMs = Date.now();
  let ended = false;

  return {
    traceId,
    spanId,
    end(status, extra = {}) {
      const endTimeMs = Date.now();
      const record: TraceSpanRecord = {
        traceId,
        spanId,
        parentSpanId: params.parentSpanId,
        name: params.name,
        component: params.component,
        startTimeMs,
        endTimeMs,
        durationMs: Math.max(0, endTimeMs - startTimeMs),
        status,
        provider: extra.provider ?? params.provider,
        model: extra.model ?? params.model,
        errorMessage: extra.errorMessage ? redactSecrets(extra.errorMessage).sanitized : undefined,
        attrs: sanitizeAttrs({ ...(params.attrs ?? {}), ...(extra.attrs ?? {}) }),
      };
      if (!ended) {
        ended = true;
        appendJsonLine(getTracesFilePath(projectRoot), record);
        exportSpanToOtlp(record);
      }
      return record;
    },
  };
}

export function readRecentSpans(projectRoot: string, limit = 200): TraceSpanRecord[] {
  const filePath = getTracesFilePath(projectRoot);
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const lines = raw.split(/\r?\n/).filter((l) => l.trim().startsWith("{"));
    const slice = lines.slice(-Math.max(1, Math.min(2000, limit)));
    const spans: TraceSpanRecord[] = [];
    for (const line of slice) {
      try {
        spans.push(JSON.parse(line) as TraceSpanRecord);
      } catch {
        // skip malformed line
      }
    }
    return spans;
  } catch {
    return [];
  }
}

export function computePercentile(sortedValues: number[], p: number): number {
  if (sortedValues.length === 0) return 0;
  const idx = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedValues.length) - 1)
  );
  return Math.round(sortedValues[idx]);
}

/**
 * Aggregates latency percentiles (p50/p95), error/timeout/fallback rates, grouped traces,
 * recent logs, and circuit breaker states into a unified observability snapshot.
 */
export function buildObservabilitySnapshot(
  projectRoot: string,
  circuits: CircuitBreakerStatus[],
  activeChildren: number,
  options: { maxSpans?: number; maxTraces?: number; maxLogs?: number } = {}
): ObservabilitySnapshot {
  const spans = readRecentSpans(projectRoot, options.maxSpans ?? 400);
  const logs = readRecentLogs(projectRoot, { limit: options.maxLogs ?? 40 });

  let okCount = 0;
  let errCount = 0;
  let fallbacks = 0;
  let timeouts = 0;
  let quotaHits = 0;

  const byProvMap = new Map<string, { durations: number[]; ok: number; errors: number }>();
  const traceMap = new Map<string, TraceSpanRecord[]>();

  for (const sp of spans) {
    if (sp.status === "ok") okCount++;
    else errCount++;

    if (sp.attrs?.fallback === true || sp.name.includes("fallback")) fallbacks++;
    if (sp.attrs?.timeout === true || (sp.errorMessage ?? "").toLowerCase().includes("timeout")) timeouts++;
    if (sp.attrs?.quotaExceeded === true) quotaHits++;

    if (sp.provider) {
      let bucket = byProvMap.get(sp.provider);
      if (!bucket) {
        bucket = { durations: [], ok: 0, errors: 0 };
        byProvMap.set(sp.provider, bucket);
      }
      bucket.durations.push(sp.durationMs);
      if (sp.status === "ok") bucket.ok++;
      else bucket.errors++;
    }

    let list = traceMap.get(sp.traceId);
    if (!list) {
      list = [];
      traceMap.set(sp.traceId, list);
    }
    list.push(sp);
  }

  const byProvider: ProviderLatencyMetrics[] = Array.from(byProvMap.entries()).map(([provider, b]) => {
    const sorted = [...b.durations].sort((a, c) => a - c);
    const total = b.ok + b.errors;
    const avgMs = total > 0 ? Math.round(sorted.reduce((acc, v) => acc + v, 0) / total) : 0;
    return {
      provider,
      total,
      ok: b.ok,
      errors: b.errors,
      errorRatePct: total > 0 ? Math.round((b.errors / total) * 100) : 0,
      avgMs,
      p50Ms: computePercentile(sorted, 50),
      p95Ms: computePercentile(sorted, 95),
      maxMs: sorted.length > 0 ? Math.round(sorted[sorted.length - 1]) : 0,
    };
  });

  const recentTraces = Array.from(traceMap.entries())
    .map(([traceId, tSpans]) => {
      const sorted = [...tSpans].sort((a, b) => a.startTimeMs - b.startTimeMs);
      const root = sorted.find((s) => !s.parentSpanId) ?? sorted[0];
      const minStart = sorted[0].startTimeMs;
      const maxEnd = Math.max(...sorted.map((s) => s.endTimeMs));
      const hasErr = sorted.some((s) => s.status === "error") && root.status === "error";
      return {
        traceId,
        startedAt: new Date(minStart).toISOString(),
        rootName: root.name,
        durationMs: Math.max(root.durationMs, maxEnd - minStart),
        status: (hasErr ? "error" : "ok") as "ok" | "error",
        provider: root.provider ?? sorted.find((s) => s.provider)?.provider,
        spanCount: sorted.length,
        spans: sorted,
      };
    })
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .slice(0, options.maxTraces ?? 15);

  const totalSpans = spans.length;
  const otlpEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim() || undefined;

  return {
    generatedAt: new Date().toISOString(),
    projectRoot: path.resolve(projectRoot),
    otlpEnabled: Boolean(otlpEndpoint),
    otlpEndpoint,
    totals: {
      spans: totalSpans,
      ok: okCount,
      errors: errCount,
      errorRatePct: totalSpans > 0 ? Math.round((errCount / totalSpans) * 100) : 0,
      fallbacks,
      timeouts,
      quotaHits,
      activeChildren,
    },
    byProvider,
    circuits,
    recentTraces,
    recentLogs: logs,
  };
}

/**
 * Formats an `ObservabilitySnapshot` in standard Prometheus text exposition format (`text/plain; version=0.0.4`).
 */
export function formatPrometheusMetrics(snapshot: ObservabilitySnapshot): string {
  const lines: string[] = [
    "# HELP ultron_spans_total Total recorded execution spans",
    "# TYPE ultron_spans_total counter",
    `ultron_spans_total{status="ok"} ${snapshot.totals.ok}`,
    `ultron_spans_total{status="error"} ${snapshot.totals.errors}`,
    "# HELP ultron_fallbacks_total Total provider fallbacks triggered",
    "# TYPE ultron_fallbacks_total counter",
    `ultron_fallbacks_total ${snapshot.totals.fallbacks}`,
    "# HELP ultron_timeouts_total Total timeouts triggered",
    "# TYPE ultron_timeouts_total counter",
    `ultron_timeouts_total ${snapshot.totals.timeouts}`,
    "# HELP ultron_quota_hits_total Total provider quota limit hits",
    "# TYPE ultron_quota_hits_total counter",
    `ultron_quota_hits_total ${snapshot.totals.quotaHits}`,
    "# HELP ultron_active_child_processes Current active child processes tracked by ProcessWatchdog",
    "# TYPE ultron_active_child_processes gauge",
    `ultron_active_child_processes ${snapshot.totals.activeChildren}`,
  ];

  if (snapshot.byProvider.length > 0) {
    lines.push("# HELP ultron_provider_latency_p50_ms Provider P50 latency in milliseconds");
    lines.push("# TYPE ultron_provider_latency_p50_ms gauge");
    lines.push("# HELP ultron_provider_latency_p95_ms Provider P95 latency in milliseconds");
    lines.push("# TYPE ultron_provider_latency_p95_ms gauge");
    for (const bp of snapshot.byProvider) {
      lines.push(`ultron_provider_latency_p50_ms{provider="${bp.provider}"} ${bp.p50Ms}`);
      lines.push(`ultron_provider_latency_p95_ms{provider="${bp.provider}"} ${bp.p95Ms}`);
    }
  }

  if (snapshot.circuits.length > 0) {
    lines.push("# HELP ultron_circuit_breaker_state Circuit breaker state (0=CLOSED, 1=HALF_OPEN, 2=OPEN)");
    lines.push("# TYPE ultron_circuit_breaker_state gauge");
    for (const cb of snapshot.circuits) {
      const val = cb.state === "OPEN" ? 2 : cb.state === "HALF_OPEN" ? 1 : 0;
      lines.push(`ultron_circuit_breaker_state{key="${cb.key.replace(/"/g, '\\"')}"} ${val}`);
    }
  }

  return lines.join("\n") + "\n";
}
