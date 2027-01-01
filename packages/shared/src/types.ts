export type ProviderId = "claude" | "codex" | "gemini";

export type AutonomyMode = "safe" | "assisted" | "autonomous";

export type InteractionStyle = "auto" | "direct" | "conversational";

export type MeterMode = "both" | "budget" | "context";

export interface UltronConfig {
  interactionStyle: InteractionStyle;
  autonomyMode: AutonomyMode;
  defaultProvider?: ProviderId;
  tokenBudget?: number;
  tokenBudgets?: Partial<Record<ProviderId, number>>;
  meterMode?: MeterMode;
}

export type TaskCategory =
  | "architecture"
  | "implementation"
  | "debugging"
  | "refactoring"
  | "testing"
  | "code-review"
  | "documentation"
  | "large-context"
  | "general";

export interface GuardrailConfig {
  autonomyMode: AutonomyMode;
  maxRetriesPerSubtask: number;
  maxFallbackProviders: number;
  maxParallelSubagents: number;
  subagentTimeoutMs: number;
  minApprovalScore: number;
  autoMergeScore: number;
  enableDlpRedaction: boolean;
  hardDenyPatterns: string[];
  sensitiveFilePatterns: string[];
}

export const DEFAULT_GUARDRAIL_CONFIG: GuardrailConfig = {
  autonomyMode: "assisted",
  maxRetriesPerSubtask: 2,
  maxFallbackProviders: 1,
  maxParallelSubagents: 3,
  subagentTimeoutMs: 300_000,
  minApprovalScore: 80,
  autoMergeScore: 85,
  enableDlpRedaction: true,
  hardDenyPatterns: [
    "git push --force",
    "git push -f",
    "git reset --hard",
    "rm -rf /",
    "rm -rf ~",
    "Remove-Item -Recurse -Force C:\\",
    "DROP DATABASE",
    "DROP TABLE",
  ],
  sensitiveFilePatterns: [
    ".env",
    ".env.*",
    "*.pem",
    "*.key",
    "*.p12",
    "*.pfx",
    "id_rsa",
    "id_ed25519",
  ],
};

export interface ProviderStatus {
  provider: ProviderId;
  displayName: string;
  cliName: string;
  installed: boolean;
  resolvedPath?: string;
  version?: string;
  installHint: string;
  loginCommand: string;
}

export interface ModelPricing {
  inputPer1M: number;
  outputPer1M: number;
}

export interface ModelInfo {
  id: string;
  label: string;
  provider: ProviderId;
  tier: "flagship" | "balanced" | "fast" | "reasoning";
  recommendedFor: string[];
  source: "configured" | "catalog" | "live";
  isDefault?: boolean;
  pricing?: ModelPricing;
  contextWindow?: number;
}

export interface ProviderModelsGroup {
  provider: ProviderId;
  displayName: string;
  configuredVia: string[];
  activeModel?: string;
  models: ModelInfo[];
}

export interface RouteRecommendation {
  primary: {
    provider: ProviderId;
    modelHint: string;
    score: number;
  };
  fallbacks: Array<{
    provider: ProviderId;
    modelHint: string;
    score: number;
  }>;
  category: TaskCategory;
  reasoning: string[];
}

export interface DecisionRecord {
  id: string;
  title: string;
  rationale: string;
  createdAt: string;
  provider?: ProviderId;
}

export interface TaskRecord {
  id: string;
  title: string;
  status: "pending" | "in_progress" | "done" | "blocked";
  assignedProvider?: ProviderId;
  updatedAt: string;
}

export interface CheckpointRecord {
  id: string;
  summary: string;
  provider: ProviderId;
  nextSteps: string[];
  touchedFiles: string[];
  createdAt: string;
}

export interface ProjectMemory {
  projectName: string;
  rootPath: string;
  description: string;
  architectureNotes: string[];
  decisions: DecisionRecord[];
  tasks: TaskRecord[];
  checkpoints: CheckpointRecord[];
  updatedAt: string;
}

export interface ContextPack {
  projectName: string;
  targetProvider: ProviderId;
  task: string;
  generatedAt: string;
  dlpRedactionsCount: number;
  markdown: string;
}

export interface ValidationScore {
  total: number;
  level1Deterministic: number;
  level2Consistency: number;
  level3Judge?: number;
  decision: "approve" | "refine" | "escalate";
  diagnostics: string[];
}

export interface TelemetryEvent {
  id: string;
  timestamp: string;
  provider: ProviderId;
  modelHint: string;
  category: TaskCategory;
  validationScore?: ValidationScore;
  retries: number;
  fallbackUsed: boolean;
  durationMs: number;
}

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface StructuredLogEntry {
  timestamp: string;
  level: LogLevel;
  component: string;
  event: string;
  traceId?: string;
  spanId?: string;
  provider?: ProviderId;
  model?: string;
  durationMs?: number;
  status?: "ok" | "error" | "warn";
  message: string;
  attrs?: Record<string, unknown>;
}

export interface TraceSpanRecord {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  component: string;
  startTimeMs: number;
  endTimeMs: number;
  durationMs: number;
  status: "ok" | "error";
  provider?: ProviderId;
  model?: string;
  errorMessage?: string;
  attrs?: Record<string, unknown>;
}

export type CircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

export interface CircuitBreakerStatus {
  key: string;
  state: CircuitState;
  consecutiveFailures: number;
  totalFailures: number;
  totalSuccesses: number;
  lastFailureAt?: string;
  lastSuccessAt?: string;
  openedAt?: string;
  nextRetryAt?: string;
  lastError?: string;
}

export interface ProviderLatencyMetrics {
  provider: string;
  total: number;
  ok: number;
  errors: number;
  errorRatePct: number;
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
}

export interface ObservabilitySnapshot {
  generatedAt: string;
  projectRoot: string;
  otlpEnabled: boolean;
  otlpEndpoint?: string;
  totals: {
    spans: number;
    ok: number;
    errors: number;
    errorRatePct: number;
    fallbacks: number;
    timeouts: number;
    quotaHits: number;
    activeChildren: number;
  };
  byProvider: ProviderLatencyMetrics[];
  circuits: CircuitBreakerStatus[];
  recentTraces: Array<{
    traceId: string;
    startedAt: string;
    rootName: string;
    durationMs: number;
    status: "ok" | "error";
    provider?: ProviderId;
    spanCount: number;
    spans: TraceSpanRecord[];
  }>;
  recentLogs: StructuredLogEntry[];
}
