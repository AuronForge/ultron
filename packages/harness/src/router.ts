import { ProviderId, RouteRecommendation, TaskCategory } from "@ultron/shared";

interface ProviderProfile {
  provider: ProviderId;
  defaultModel: string;
  weights: Record<TaskCategory, number>;
}

const PROVIDER_PROFILES: ProviderProfile[] = [
  {
    provider: "claude",
    defaultModel: "Claude Sonnet / Opus (via Claude CLI)",
    weights: {
      architecture: 95,
      implementation: 94,
      debugging: 93,
      refactoring: 95,
      testing: 88,
      "code-review": 94,
      documentation: 89,
      "large-context": 84,
      general: 90,
    },
  },
  {
    provider: "codex",
    defaultModel: "GPT-5 / Codex (via Codex CLI)",
    weights: {
      architecture: 91,
      implementation: 92,
      debugging: 92,
      refactoring: 90,
      testing: 94,
      "code-review": 91,
      documentation: 86,
      "large-context": 82,
      general: 89,
    },
  },
  {
    provider: "gemini",
    defaultModel: "Gemini 2.5 Pro (via Gemini CLI)",
    weights: {
      architecture: 89,
      implementation: 88,
      debugging: 87,
      refactoring: 88,
      testing: 87,
      "code-review": 89,
      documentation: 94,
      "large-context": 97,
      general: 88,
    },
  },
];

const CATEGORY_KEYWORDS: Array<{ category: TaskCategory; patterns: RegExp[] }> = [
  {
    category: "large-context",
    patterns: [/reposit[oó]rio inteiro/i, /logs? grandes?/i, /muitos arquivos/i, /large context/i, /codebase/i, /monorepo/i],
  },
  {
    category: "architecture",
    patterns: [/arquitetura/i, /design/i, /sistema/i, /rfc/i, /planejar/i, /blueprint/i, /escalabilidade/i, /filas?/i],
  },
  {
    category: "debugging",
    patterns: [/bug/i, /erro/i, /corrigir/i, /fix/i, /crash/i, /stack ?trace/i, /debug/i, /falha/i],
  },
  {
    category: "refactoring",
    patterns: [/refator/i, /migra[cç][aã]o/i, /limpar/i, /reestrutur/i, /otimiz/i],
  },
  {
    category: "testing",
    patterns: [/teste/i, /test/i, /unit[aá]rio/i, /integra[cç][aã]o/i, /e2e/i, /coverage/i, /cobertura/i],
  },
  {
    category: "code-review",
    patterns: [/review/i, /revis[aã]o/i, /auditar/i, /seguran[cç]a/i, /pr\b/i],
  },
  {
    category: "documentation",
    patterns: [/doc/i, /readme/i, /explicar/i, /resumir/i, /guia/i, /tutorial/i],
  },
  {
    category: "implementation",
    patterns: [/implement/i, /criar/i, /construir/i, /endpoint/i, /feature/i, /componente/i, /api/i],
  },
];

export interface RouteOptions {
  largeContext?: boolean;
  excludeProviders?: ProviderId[];
  learnedBoosts?: Partial<Record<ProviderId, number>>;
}

export class TaskRouter {
  classify(taskDescription: string, largeContext = false): TaskCategory {
    if (largeContext) {
      return "large-context";
    }
    for (const entry of CATEGORY_KEYWORDS) {
      if (entry.patterns.some((p) => p.test(taskDescription))) {
        return entry.category;
      }
    }
    return "general";
  }

  route(taskDescription: string, options: RouteOptions = {}): RouteRecommendation {
    const category = this.classify(taskDescription, options.largeContext);
    const excluded = new Set(options.excludeProviders ?? []);

    const ranked = PROVIDER_PROFILES.filter((p) => !excluded.has(p.provider))
      .map((profile) => {
        const base = profile.weights[category];
        const boost = options.learnedBoosts?.[profile.provider] ?? 0;
        return {
          provider: profile.provider,
          modelHint: profile.defaultModel,
          score: Math.min(100, Math.max(0, base + boost)),
        };
      })
      .sort((a, b) => b.score - a.score);

    const [primary, ...fallbacks] = ranked;
    const reasoning: string[] = [
      `Categoria detectada: "${category}".`,
      `Melhor aderência inicial: ${primary.provider.toUpperCase()} (score ${primary.score}/100).`,
    ];

    if (category === "large-context") {
      reasoning.push("Gemini priorizado por janela de contexto massiva para análise ampla.");
    } else if (category === "testing") {
      reasoning.push("Codex priorizado para geração e verificação sistemática de testes.");
    } else if (category === "architecture" || category === "refactoring" || category === "implementation") {
      reasoning.push("Claude priorizado para raciocínio estrutural e edições multi-arquivo.");
    }

    if (excluded.size > 0) {
      reasoning.push(`Provedores excluídos/em cooldown: ${Array.from(excluded).join(", ")}.`);
    }

    return {
      primary,
      fallbacks,
      category,
      reasoning,
    };
  }
}
