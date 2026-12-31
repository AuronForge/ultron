import { InteractionStyle, ModelInfo, ProviderId, TaskCategory } from "@ultron/shared";
import { AmbiguityAnalysis, resolveInteractionStyle } from "./ambiguity.js";
import { EvaluatorClient } from "./evaluator-client.js";
import { listAvailableModels, resolveModelForProvider } from "./models.js";
import { TaskRouter } from "./router.js";

export type EffortLevel = "low" | "medium" | "high";

export interface ExecutionDecision {
  provider: ProviderId;
  model?: string;
  modelTier: ModelInfo["tier"];
  effort: EffortLevel;
  interactionStyle: "direct" | "conversational";
  category: TaskCategory;
  idleTimeoutMs: number;
  maxTimeoutMs: number;
  fallbackChain: ProviderId[];
  skippedQuotaProviders: ProviderId[];
  reasons: string[];
  ambiguity?: AmbiguityAnalysis;
}

export interface DecideExecutionOptions {
  prompt: string;
  projectRoot: string;
  configuredStyle: InteractionStyle;
  pinnedProvider?: ProviderId;
  pinnedModel?: string;
  largeContext?: boolean;
  previousAssistantMessage?: string;
  router?: TaskRouter;
  evaluator?: EvaluatorClient;
}

const CONTINUATION_APPROVAL_RE =
  /^(?:sim|de acordo|concordo|aprovado|aprovo|pode(?:\s+(?:fazer|seguir|aplicar|ir|continuar|executar|implementar))?|ok|beleza|fechado|bora|manda\s+bala|segue|continua|prossiga|vamos(?:\s+l[aá])?|yes|go\s+ahead|approved|do\s+it)[!.,\s]*$/i;

export function isContinuationApproval(prompt: string): boolean {
  return CONTINUATION_APPROVAL_RE.test(prompt.trim());
}

export function computeDynamicTimeouts(
  prompt: string,
  category: TaskCategory,
  effort: EffortLevel
): { idleTimeoutMs: number; maxTimeoutMs: number } {
  const lower = prompt.toLowerCase();
  const isHeavyMultiStep =
    /\b(fase\s*\d+|etapa\s*\d+|milestone|sprint|design system|implementar tudo|criar sistema|migra[cç]|refator|arquitetura|reconstruir)\b/i.test(
      lower
    );

  if (effort === "high" || isHeavyMultiStep || category === "large-context") {
    return {
      idleTimeoutMs: 600_000, // 10 min sem atividade (ex: npm install pesado / builds grandes)
      maxTimeoutMs: 1_800_000, // 30 min teto total
    };
  }
  if (effort === "low") {
    return {
      idleTimeoutMs: 180_000, // 3 min sem atividade
      maxTimeoutMs: 600_000, // 10 min teto total
    };
  }
  return {
    idleTimeoutMs: 420_000, // 7 min sem atividade (cobre npm install / storybook / builds)
    maxTimeoutMs: 1_200_000, // 20 min teto total
  };
}

function classifyComplexityAndEffort(
  prompt: string,
  category: TaskCategory
): { tier: ModelInfo["tier"]; effort: EffortLevel; reason: string } {
  const words = prompt.trim().split(/\s+/).filter(Boolean).length;
  const lower = prompt.toLowerCase();

  if (
    category === "architecture" ||
    category === "refactoring" ||
    category === "code-review" ||
    /\b(arquitetura|migra[cç][aã]o|seguran[cç]a|auditar|refator|redesign|escalabilidade)\b/i.test(lower)
  ) {
    return {
      tier: "flagship",
      effort: "high",
      reason: "Tarefa estrutural/crítica → tier flagship + esforço high.",
    };
  }

  const isActionPrompt =
    /\b(implement|criar|construir|bug|erro|corrigir|teste|endpoint|api|vamos|usar|instalar|configurar|adicionar|aplicar|integrar|migrar|ajustar|atualizar|trocar|remover|storybook|typedoc|vite|webpack|docker)\b/i.test(
      lower
    );

  if (
    words <= 14 &&
    (category === "general" || category === "documentation") &&
    !isActionPrompt
  ) {
    return {
      tier: "fast",
      effort: "low",
      reason: "Consulta curta/simples → tier fast + esforço low (máxima economia de tokens).",
    };
  }

  return {
    tier: "balanced",
    effort: "medium",
    reason: `Tarefa de ${category} → tier balanced + esforço medium.`,
  };
}

function pickModelForTier(
  provider: ProviderId,
  desiredTier: ModelInfo["tier"],
  projectRoot: string,
  explicitModel?: string
): string | undefined {
  if (explicitModel && explicitModel.trim()) {
    return explicitModel.trim();
  }

  // Claude CLI accepts clean tier aliases ("haiku", "sonnet", "opus") directly
  if (provider === "claude") {
    if (desiredTier === "fast") return "haiku";
    if (desiredTier === "flagship") return "opus";
    return "sonnet";
  }

  const groups = listAvailableModels({ provider, projectRoot });
  const models = groups[0]?.models ?? [];
  if (models.length > 0) {
    const exact = models.find((m) => m.tier === desiredTier);
    if (exact) return exact.id;
    const balanced = models.find((m) => m.tier === "balanced");
    if (balanced) return balanced.id;
    return models[0].id;
  }

  return resolveModelForProvider(provider, undefined, projectRoot);
}

/**
 * Pre-execution Meta-Harness decision round (<5ms, zero extra LLM tokens).
 * Evaluates prompt complexity, ambiguity, active Quota Guard alerts, and telemetry boosts
 * to select the optimal provider, model tier, effort level, and interaction style BEFORE executing.
 */
export function decideExecutionPlan(options: DecideExecutionOptions): ExecutionDecision {
  const router = options.router ?? new TaskRouter();
  const evaluator = options.evaluator ?? new EvaluatorClient();
  const reasons: string[] = [];

  // 1. Interaction style (auto ambiguity detection vs explicit)
  const resolvedStyle = resolveInteractionStyle(options.configuredStyle, options.prompt);
  if (resolvedStyle.analysis) {
    reasons.push(
      `Modo ${resolvedStyle.style} (auto · ambiguidade=${resolvedStyle.analysis.score}/100).`
    );
  }

  // 2. Category & complexity -> desired model tier + effort
  // If user sends a short approval like "De acordo!" / "Sim, pode fazer" after an assistant plan,
  // inherit complexity & category from the previous assistant message so we don't downgrade to fast/low/3m!
  const isApprovalContinuation =
    isContinuationApproval(options.prompt) && Boolean(options.previousAssistantMessage?.trim());
  const effectivePromptForRouting = isApprovalContinuation
    ? `${options.prompt}\n${options.previousAssistantMessage!.slice(0, 1200)}`
    : options.prompt;

  const category = router.classify(effectivePromptForRouting, Boolean(options.largeContext));
  let { tier, effort, reason: effortReason } = classifyComplexityAndEffort(
    effectivePromptForRouting,
    category
  );
  if (isApprovalContinuation && effort === "low") {
    tier = "balanced";
    effort = "medium";
    effortReason =
      "Aprovação/continuação de plano anterior → promovido para tier balanced + esforço medium + timeout ampliado.";
  } else if (isApprovalContinuation) {
    effortReason = `Aprovação/continuação de plano anterior → ${effortReason}`;
  }
  reasons.push(effortReason);

  // 3. Read active Quota Guard alerts so we skip exhausted providers upfront!
  let skippedQuotaProviders: ProviderId[] = [];
  if (!options.pinnedProvider) {
    try {
      const usage = evaluator.getUsageSummary(options.projectRoot, 5) as {
        active_quota_alerts?: Array<{ provider?: string }>;
      };
      skippedQuotaProviders = (usage.active_quota_alerts ?? [])
        .map((a) => a.provider)
        .filter((p): p is ProviderId => p === "claude" || p === "codex" || p === "gemini");
      if (skippedQuotaProviders.length > 0 && skippedQuotaProviders.length < 3) {
        reasons.push(
          `Quota Guard pulou provedor(es) em limite: ${skippedQuotaProviders.map((p) => p.toUpperCase()).join(", ")}.`
        );
      } else if (skippedQuotaProviders.length >= 3) {
        // All 3 flagged -> don't exclude all so we still attempt execution
        skippedQuotaProviders = [];
      }
    } catch {
      // Non-blocking
    }
  }

  // 4. Meta-Harness calibrated routing
  const calibration = evaluator.getRouterCalibration(options.projectRoot);
  const learnedBoosts = calibration.boosts_by_category[category] as
    | Partial<Record<ProviderId, number>>
    | undefined;

  const rec = router.route(options.prompt, {
    largeContext: Boolean(options.largeContext),
    excludeProviders: skippedQuotaProviders,
    learnedBoosts,
  });

  const chosenProvider: ProviderId = options.pinnedProvider ?? rec.primary.provider;
  if (options.pinnedProvider) {
    reasons.push(`Provedor fixado manualmente pelo usuário: ${options.pinnedProvider.toUpperCase()}.`);
  } else {
    reasons.push(
      `Router escolheu ${chosenProvider.toUpperCase()} (score ${rec.primary.score}/100 para ${category}).`
    );
  }

  // 5. Pick optimal model within chosen provider's available catalog
  const chosenModel = pickModelForTier(chosenProvider, tier, options.projectRoot, options.pinnedModel);

  // 6. Full deduplicated fallback chain (healthy providers first, then skipped ones as last resort)
  const fallbackChain: ProviderId[] = Array.from(
    new Set<ProviderId>([
      chosenProvider,
      rec.primary.provider,
      ...rec.fallbacks.map((f) => f.provider),
      "claude",
      "codex",
      "gemini",
      ...skippedQuotaProviders,
    ])
  );

  const { idleTimeoutMs, maxTimeoutMs } = computeDynamicTimeouts(
    effectivePromptForRouting,
    category,
    effort
  );
  const finalIdleTimeoutMs = isApprovalContinuation ? Math.max(idleTimeoutMs, 480_000) : idleTimeoutMs;
  const finalMaxTimeoutMs = isApprovalContinuation ? Math.max(maxTimeoutMs, 1_500_000) : maxTimeoutMs;

  return {
    provider: chosenProvider,
    model: chosenModel,
    modelTier: tier,
    effort,
    interactionStyle: resolvedStyle.style,
    category,
    idleTimeoutMs: finalIdleTimeoutMs,
    maxTimeoutMs: finalMaxTimeoutMs,
    fallbackChain,
    skippedQuotaProviders,
    reasons,
    ambiguity: resolvedStyle.analysis,
  };
}
