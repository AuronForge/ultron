import crypto from "node:crypto";
import { AutonomyMode, ProviderId, ValidationScore } from "@ultron/shared";
import { AgentStreamEvent, createAgentEvent } from "./events.js";
import { EvaluatorClient } from "./evaluator-client.js";
import { GuardrailsEngine } from "./guardrails.js";
import { CrossModelJudge } from "./judge.js";
import { McpMemoryClient } from "./memory-client.js";
import { resolveModelForProvider } from "./models.js";
import { TaskRouter } from "./router.js";
import { ProviderRunner } from "./runner.js";
import { GitWorktreeManager, WorktreeHandle } from "./worktree.js";

export interface SubtaskSpec {
  id: string;
  title: string;
  prompt: string;
  mode: "read" | "write";
  dependsOn?: string[];
  provider?: ProviderId;
  model?: string;
  allowedScope?: string[];
  checkCommands?: string[];
}

export interface OrchestratorPlan {
  goal: string;
  subtasks: SubtaskSpec[];
}

export interface SubtaskExecutionResult {
  subtaskId: string;
  title: string;
  mode: "read" | "write";
  providerUsed: ProviderId;
  fallbackUsed: boolean;
  ok: boolean;
  output: string;
  durationMs: number;
  validationScore?: ValidationScore;
  judgeProvider?: ProviderId;
  worktreeBranch?: string;
  merged?: boolean;
  requiresMergeApproval?: boolean;
}

export interface OrchestratorRunReport {
  runId: string;
  goal: string;
  autonomyMode: AutonomyMode;
  wavesCount: number;
  results: SubtaskExecutionResult[];
  totalDurationMs: number;
}

/**
 * Resolves a DAG of subtasks into ordered topological waves (fan-out / fan-in).
 * Throws an error if unknown dependencies or cycles exist.
 */
export function resolveDagWaves(subtasks: SubtaskSpec[]): SubtaskSpec[][] {
  const byId = new Map<string, SubtaskSpec>();
  for (const st of subtasks) {
    if (byId.has(st.id)) {
      throw new Error(`Subtarefa duplicada no DAG: "${st.id}"`);
    }
    byId.set(st.id, st);
  }

  for (const st of subtasks) {
    for (const dep of st.dependsOn ?? []) {
      if (!byId.has(dep)) {
        throw new Error(`Subtarefa "${st.id}" depende de "${dep}", que não existe no DAG.`);
      }
    }
  }

  const remaining = new Map(byId);
  const completed = new Set<string>();
  const waves: SubtaskSpec[][] = [];

  while (remaining.size > 0) {
    const ready: SubtaskSpec[] = [];
    for (const st of remaining.values()) {
      const deps = st.dependsOn ?? [];
      if (deps.every((d) => completed.has(d))) {
        ready.push(st);
      }
    }

    if (ready.length === 0) {
      throw new Error(
        `Ciclo detectado no DAG entre as subtarefas: ${Array.from(remaining.keys()).join(", ")}`
      );
    }

    waves.push(ready);
    for (const st of ready) {
      remaining.delete(st.id);
      completed.add(st.id);
    }
  }

  return waves;
}

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIndex = 0;

  async function spawnWorker(): Promise<void> {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      results[idx] = await worker(items[idx]);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => spawnWorker());
  await Promise.all(workers);
  return results;
}

export interface OrchestratorOptions {
  projectRoot: string;
  autonomyMode?: AutonomyMode;
  maxParallelSubagents?: number;
  enableCrossModelJudge?: boolean;
  onLog?: (msg: string) => void;
  onEvent?: (event: AgentStreamEvent) => void;
}

export class LeadOrchestrator {
  private readonly projectRoot: string;
  private readonly guardrails: GuardrailsEngine;
  private readonly router: TaskRouter;
  private readonly runner: ProviderRunner;
  private readonly memory: McpMemoryClient;
  private readonly evaluator: EvaluatorClient;
  private readonly judge: CrossModelJudge;
  private readonly worktrees: GitWorktreeManager;
  private readonly enableJudge: boolean;
  private readonly log: (msg: string) => void;
  private readonly emitEvent: (event: AgentStreamEvent) => void;

  constructor(options: OrchestratorOptions) {
    this.projectRoot = options.projectRoot;
    this.guardrails = new GuardrailsEngine({
      autonomyMode: options.autonomyMode ?? "assisted",
      maxParallelSubagents: options.maxParallelSubagents ?? 3,
    });
    this.router = new TaskRouter();
    this.runner = new ProviderRunner();
    this.memory = new McpMemoryClient(this.projectRoot);
    this.evaluator = new EvaluatorClient();
    this.judge = new CrossModelJudge(this.runner);
    this.worktrees = new GitWorktreeManager(this.projectRoot);
    this.enableJudge = Boolean(options.enableCrossModelJudge);
    this.log = options.onLog ?? ((m) => console.error(m));
    this.emitEvent = options.onEvent ?? (() => {});
  }

  async execute(plan: OrchestratorPlan): Promise<OrchestratorRunReport> {
    const startAll = Date.now();
    const runId = crypto.randomBytes(3).toString("hex");
    const waves = resolveDagWaves(plan.subtasks);
    const calibration = this.evaluator.getRouterCalibration(this.projectRoot);
    const maxParallel = this.guardrails.getConfig().maxParallelSubagents;
    const allResults: SubtaskExecutionResult[] = [];
    const resultsById = new Map<string, SubtaskExecutionResult>();

    this.log(
      `[Ultron Orchestrator] Run ${runId} — ${plan.subtasks.length} subtarefa(s) em ${waves.length} onda(s) (paralelismo máx: ${maxParallel}, modo: ${this.guardrails.getConfig().autonomyMode}).`
    );
    this.emitEvent(
      createAgentEvent({
        type: "system",
        agentId: "main",
        status: "running",
        text: `Orchestrator Run ${runId}: ${plan.goal} (${plan.subtasks.length} subtarefas em ${waves.length} onda(s))`,
      })
    );

    for (let wIdx = 0; wIdx < waves.length; wIdx++) {
      const wave = waves[wIdx];
      this.log(
        `[Ultron Wave ${wIdx + 1}/${waves.length}] Disparando em paralelo: ${wave.map((s) => s.id).join(", ")}`
      );
      this.emitEvent(
        createAgentEvent({
          type: "wave",
          agentId: "main",
          status: "running",
          text: `Onda ${wIdx + 1}/${waves.length} — disparando em paralelo: ${wave.map((s) => s.id).join(", ")}`,
        })
      );

      const waveResults = await runWithConcurrency(wave, maxParallel, (subtask) =>
        this.executeSubtask(runId, subtask, calibration.boosts_by_category, resultsById)
      );

      for (const res of waveResults) {
        allResults.push(res);
        resultsById.set(res.subtaskId, res);
      }
    }

    // Save consolidated checkpoint to shared MCP memory
    try {
      const summary = `Orchestrator run ${runId} (${plan.goal}): ${allResults.filter((r) => r.ok).length}/${allResults.length} subtarefas concluídas.`;
      this.memory.callTool("save_checkpoint", {
        summary,
        provider: allResults[0]?.providerUsed ?? "gemini",
        next_steps: allResults
          .filter((r) => r.requiresMergeApproval && r.worktreeBranch)
          .map((r) => `Revisar e aprovar merge da branch ${r.worktreeBranch}`),
        touched_files: [],
      });
    } catch {
      // Non-fatal if memory DB was not initialized
    }

    return {
      runId,
      goal: plan.goal,
      autonomyMode: this.guardrails.getConfig().autonomyMode,
      wavesCount: waves.length,
      results: allResults,
      totalDurationMs: Date.now() - startAll,
    };
  }

  private async executeSubtask(
    runId: string,
    subtask: SubtaskSpec,
    boostsByCategory: Record<string, Record<string, number>>,
    priorResults: Map<string, SubtaskExecutionResult>
  ): Promise<SubtaskExecutionResult> {
    const category = this.router.classify(subtask.prompt);
    const learnedBoosts = boostsByCategory[category] as Partial<Record<ProviderId, number>> | undefined;
    const rec = this.router.route(subtask.prompt, { learnedBoosts });

    const orderedProviders: ProviderId[] = subtask.provider
      ? [subtask.provider, ...rec.fallbacks.map((f) => f.provider).filter((p) => p !== subtask.provider)]
      : [rec.primary.provider, ...rec.fallbacks.map((f) => f.provider)];

    let worktreeHandle: WorktreeHandle | undefined;
    let execCwd = this.projectRoot;
    let finalProvider: ProviderId = orderedProviders[0];
    let finalOutput = "";
    let finalOk = false;
    let fallbackUsed = false;
    let durationMs = 0;

    try {
      if (subtask.mode === "write") {
        worktreeHandle = this.worktrees.create(runId, subtask.id);
        execCwd = worktreeHandle.worktreePath;
        this.log(`[Subagent ${subtask.id}] Worktree isolada criada: ${worktreeHandle.branchName}`);
      }

      // Inject dependency outputs into prompt context
      const depContext = (subtask.dependsOn ?? [])
        .map((depId) => {
          const depRes = priorResults.get(depId);
          return depRes
            ? `### Resultado da dependência "${depId}" (${depRes.providerUsed}):\n${depRes.output.slice(0, 1500)}`
            : "";
        })
        .filter(Boolean)
        .join("\n\n");

      for (let i = 0; i < orderedProviders.length; i++) {
        const prov = orderedProviders[i];
        const model = resolveModelForProvider(prov, i === 0 ? subtask.model : undefined, this.projectRoot);
        const handoff = this.memory.callTool<{ markdown: string }>("prepare_handoff", {
          target_provider: prov,
          task: subtask.prompt,
        });

        const fullPrompt = depContext
          ? `${handoff.markdown}\n\n## Contexto de Subtarefas Anteriores\n${depContext}`
          : handoff.markdown;

        this.log(`[Subagent ${subtask.id}] Executando via ${prov.toUpperCase()}...`);
        this.emitEvent(
          createAgentEvent({
            type: "subagent_start",
            agentId: subtask.id,
            title: subtask.title,
            provider: prov,
            status: "running",
            text: `Executando "${subtask.title}" via ${prov.toUpperCase()}${model ? ` (${model})` : ""}...`,
          })
        );
        const res = await this.runner.runAsync(prov, fullPrompt, {
          cwd: execCwd,
          model,
          guardrails: this.guardrails,
        });

        finalProvider = prov;
        finalOutput = res.output || res.stderr;
        finalOk = res.ok;
        durationMs += res.durationMs;

        if (res.ok) {
          break;
        }
        if (i < orderedProviders.length - 1) {
          fallbackUsed = true;
          this.log(`[Subagent ${subtask.id}] ${prov.toUpperCase()} falhou; acionando fallback...`);
          this.emitEvent(
            createAgentEvent({
              type: "subagent_fallback",
              agentId: subtask.id,
              title: subtask.title,
              provider: prov,
              status: "warn",
              text: `${prov.toUpperCase()} falhou; acionando fallback para ${orderedProviders[i + 1].toUpperCase()}...`,
            })
          );
        }
      }

      // Quality Gate: Level 1 + Level 2 (+ optional Level 3 Cross-Model Judge) without duplicate telemetry
      const changedFiles = worktreeHandle
        ? this.worktrees.getChangedFiles(worktreeHandle.worktreePath)
        : [];

      const preScore = this.evaluator.evaluate({
        projectRoot: execCwd,
        task: subtask.prompt,
        responseText: finalOutput,
        provider: finalProvider,
        category,
        checkCommands: subtask.checkCommands ?? [],
        allowedScope: subtask.allowedScope ?? [],
        changedFiles,
        fallbackUsed,
        durationMs,
        recordTelemetry: false,
      });

      let judgeProvider: ProviderId | undefined;
      let level3JudgeScore: number | undefined;
      if (finalOk && (this.enableJudge || (preScore.total >= 50 && preScore.total < 80))) {
        const judgeRes = await this.judge.review({
          authorProvider: finalProvider,
          task: subtask.prompt,
          responseText: finalOutput,
          cwd: this.projectRoot,
          guardrails: this.guardrails,
        });
        if (judgeRes) {
          judgeProvider = judgeRes.judgeProvider;
          level3JudgeScore = judgeRes.score;
        }
      }

      const score = this.evaluator.evaluate({
        projectRoot: execCwd,
        task: subtask.prompt,
        responseText: finalOutput,
        provider: finalProvider,
        category,
        checkCommands: subtask.checkCommands ?? [],
        allowedScope: subtask.allowedScope ?? [],
        changedFiles,
        level3Judge: level3JudgeScore,
        fallbackUsed,
        durationMs,
        recordTelemetry: true,
      });

      let merged = false;
      let requiresMergeApproval = false;

      if (worktreeHandle) {
        const hasChanges = this.worktrees.commitChanges(
          worktreeHandle,
          `ultron(${subtask.id}): ${subtask.title}`
        );
        if (!hasChanges) {
          this.worktrees.cleanup(worktreeHandle, true);
        } else {
          const mergeCheck = this.guardrails.checkMerge(
            score.total,
            score.level1Deterministic >= 50
          );
          if (mergeCheck.allowed && !mergeCheck.requiresApproval) {
            this.worktrees.mergeIntoCurrentBranch(worktreeHandle);
            this.worktrees.cleanup(worktreeHandle, true);
            merged = true;
          } else {
            requiresMergeApproval = true;
          }
        }
      }

      this.log(
        `[Subagent ${subtask.id}] Concluído (${finalProvider.toUpperCase()}) -> Score ${score.total}/100 (${score.decision.toUpperCase()})`
      );
      this.emitEvent(
        createAgentEvent({
          type: "subagent_done",
          agentId: subtask.id,
          title: subtask.title,
          provider: finalProvider,
          status: finalOk ? "done" : "error",
          score: score.total,
          durationMs,
          text: `Concluído (${finalProvider.toUpperCase()}) -> Score ${score.total}/100 (${score.decision.toUpperCase()}) em ${durationMs}ms`,
          output: finalOutput,
        })
      );

      return {
        subtaskId: subtask.id,
        title: subtask.title,
        mode: subtask.mode,
        providerUsed: finalProvider,
        fallbackUsed,
        ok: finalOk,
        output: finalOutput,
        durationMs,
        validationScore: score,
        judgeProvider,
        worktreeBranch: worktreeHandle?.branchName,
        merged,
        requiresMergeApproval,
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      this.log(`[Subagent ${subtask.id}] Erro isolado: ${errMsg}`);
      if (worktreeHandle) {
        this.worktrees.cleanup(worktreeHandle, true);
      }
      return {
        subtaskId: subtask.id,
        title: subtask.title,
        mode: subtask.mode,
        providerUsed: finalProvider,
        fallbackUsed,
        ok: false,
        output: `Erro isolado na subtarefa "${subtask.id}": ${errMsg}`,
        durationMs,
      };
    }
  }
}
