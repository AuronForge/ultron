import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ValidationScore } from "@ultron/shared";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ULTRON_ROOT = path.resolve(__dirname, "..", "..", "..");
const EVAL_SERVICE_DIR = path.join(ULTRON_ROOT, "services", "evaluator-meta");

export interface EvaluationRequest {
  projectRoot: string;
  task: string;
  responseText: string;
  provider?: string;
  category?: string;
  checkCommands?: string[];
  allowedScope?: string[];
  changedFiles?: string[];
  level3Judge?: number;
  retries?: number;
  fallbackUsed?: boolean;
  durationMs?: number;
  recordTelemetry?: boolean;
}

export interface CalibrationResult {
  boosts_by_category: Record<string, Record<string, number>>;
  provider_stats: Array<{
    category: string;
    provider: string;
    runs: number;
    avg_score: number;
    approval_rate: number;
    recommended_boost: number;
  }>;
}

export interface EvaluationResponse extends ValidationScore {
  telemetryEventId?: string | null;
}

export class EvaluatorClient {
  private readonly pythonBin: string;

  constructor(pythonBin = "python") {
    this.pythonBin = pythonBin;
  }

  evaluate(req: EvaluationRequest): EvaluationResponse {
    const payload = {
      project_root: req.projectRoot,
      task: req.task,
      response_text: req.responseText,
      provider: req.provider ?? "unknown",
      category: req.category ?? "general",
      check_commands: req.checkCommands ?? [],
      allowed_scope: req.allowedScope ?? [],
      changed_files: req.changedFiles,
      level3_judge: req.level3Judge,
      retries: req.retries ?? 0,
      fallback_used: req.fallbackUsed ?? false,
      duration_ms: req.durationMs ?? 0,
      record_telemetry: req.recordTelemetry ?? true,
    };

    const res = spawnSync(this.pythonBin, ["-m", "ultron_eval.cli"], {
      input: JSON.stringify(payload),
      encoding: "utf8",
      env: {
        ...process.env,
        PYTHONPATH: EVAL_SERVICE_DIR,
        PYTHONIOENCODING: "utf-8",
      },
    });

    if (res.error) {
      throw new Error(`Falha ao invocar Evaluator Python: ${res.error.message}`);
    }
    if (res.status !== 0) {
      throw new Error(`Evaluator retornou erro (${res.status}): ${res.stderr}`);
    }

    const parsed = JSON.parse(res.stdout) as {
      total: number;
      level1_deterministic: number;
      level2_consistency: number;
      level3_judge?: number | null;
      decision: "approve" | "refine" | "escalate";
      diagnostics: string[];
      telemetry_event_id?: string | null;
    };

    return {
      total: parsed.total,
      level1Deterministic: parsed.level1_deterministic,
      level2Consistency: parsed.level2_consistency,
      level3Judge: parsed.level3_judge ?? undefined,
      decision: parsed.decision,
      diagnostics: parsed.diagnostics,
      telemetryEventId: parsed.telemetry_event_id,
    };
  }

  getTelemetrySummary(projectRoot: string, limit = 10): Record<string, unknown> {
    const dbPath = path.join(projectRoot, ".ultron", "telemetry.sqlite");
    const res = spawnSync(
      this.pythonBin,
      ["-m", "ultron_eval.telemetry_cli", "--db", dbPath, "--limit", String(limit)],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PYTHONPATH: EVAL_SERVICE_DIR,
          PYTHONIOENCODING: "utf-8",
        },
      }
    );

    if (res.error) {
      throw new Error(`Falha ao consultar telemetria: ${res.error.message}`);
    }
    if (res.status !== 0) {
      throw new Error(`Erro ao consultar telemetria (${res.status}): ${res.stderr}`);
    }
    return JSON.parse(res.stdout) as Record<string, unknown>;
  }

  getRouterCalibration(projectRoot: string): CalibrationResult {
    const dbPath = path.join(projectRoot, ".ultron", "telemetry.sqlite");
    const res = spawnSync(
      this.pythonBin,
      ["-m", "ultron_eval.calibrator", "--db", dbPath],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PYTHONPATH: EVAL_SERVICE_DIR,
          PYTHONIOENCODING: "utf-8",
        },
      }
    );

    if (res.error || res.status !== 0) {
      return { boosts_by_category: {}, provider_stats: [] };
    }
    return JSON.parse(res.stdout) as CalibrationResult;
  }
}
