import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ModelInfo, ProviderId, ProviderModelsGroup, ProviderStatus } from "@ultron/shared";
import { detectProviders } from "./providers.js";

const MODEL_CATALOG: Record<ProviderId, Omit<ModelInfo, "provider" | "source" | "isDefault">[]> = {
  claude: [
    {
      id: "opus",
      label: "Claude Opus (Latest)",
      tier: "flagship",
      recommendedFor: ["architecture", "complex refactoring", "code-review"],
    },
    {
      id: "sonnet",
      label: "Claude Sonnet (Latest)",
      tier: "balanced",
      recommendedFor: ["implementation", "debugging", "daily coding"],
    },
    {
      id: "haiku",
      label: "Claude Haiku (Latest)",
      tier: "fast",
      recommendedFor: ["quick edits", "summaries", "classification"],
    },
  ],
  codex: [
    {
      id: "gpt-6.3-astra",
      label: "GPT-6.3 Astra",
      tier: "flagship",
      recommendedFor: ["implementation", "testing", "debugging"],
    },
    {
      id: "gpt-6.2-sol",
      label: "GPT-6.2 Sol",
      tier: "balanced",
      recommendedFor: ["testing", "code-review", "refactoring"],
    },
    {
      id: "gpt-6-luna",
      label: "GPT-6 Luna",
      tier: "fast",
      recommendedFor: ["fast reasoning", "unit tests"],
    },
  ],
  gemini: [
    {
      id: "gemini-4-neon-high",
      label: "Gemini Neon (High)",
      tier: "flagship",
      recommendedFor: ["architecture", "deep reasoning", "large-context"],
    },
    {
      id: "gemini-4-carbon-medium",
      label: "Gemini Carbon (Medium)",
      tier: "balanced",
      recommendedFor: ["implementation", "refactoring", "code-review"],
    },
    {
      id: "gemini-helium-medium",
      label: "Gemini Helium (Medium)",
      tier: "balanced",
      recommendedFor: ["daily coding", "analysis"],
    },
    {
      id: "gemini-4-hydrogen-low",
      label: "Gemini Hydrogen (Low)",
      tier: "fast",
      recommendedFor: ["fast execution", "documentation", "summaries"],
    },
    {
      id: "gemini-pro-orchestrator-neon",
      label: "Orchestrator (Neon)",
      tier: "flagship",
      recommendedFor: ["multi-step orchestration", "planning"],
    },
  ],
};

const PROVIDER_DISPLAY: Record<ProviderId, string> = {
  claude: "Claude (Anthropic)",
  codex: "ChatGPT / Codex (OpenAI)",
  gemini: "Gemini (Google / Antigravity)",
};

const PROVIDER_API_KEY_ENV: Record<ProviderId, string[]> = {
  claude: ["ANTHROPIC_API_KEY"],
  codex: ["OPENAI_API_KEY"],
  gemini: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
};

const PROVIDER_MODEL_ENV: Record<ProviderId, string> = {
  claude: "ULTRON_CLAUDE_MODEL",
  codex: "ULTRON_CODEX_MODEL",
  gemini: "ULTRON_GEMINI_MODEL",
};

interface UltronProjectConfig {
  providers?: Partial<Record<ProviderId, { enabled?: boolean; defaultModel?: string }>>;
}

function readUltronProjectConfig(projectRoot?: string): UltronProjectConfig {
  if (!projectRoot) return {};
  const cfgPath = path.join(projectRoot, ".ultron", "config.json");
  if (!fs.existsSync(cfgPath)) return {};
  try {
    return JSON.parse(fs.readFileSync(cfgPath, "utf8")) as UltronProjectConfig;
  } catch {
    return {};
  }
}

function readLocalCliDefaultModel(provider: ProviderId): string | undefined {
  const home = os.homedir();
  try {
    if (provider === "codex") {
      const tomlPath = path.join(home, ".codex", "config.toml");
      if (fs.existsSync(tomlPath)) {
        const content = fs.readFileSync(tomlPath, "utf8");
        const match = content.match(/^\s*model\s*=\s*["']([^"']+)["']/m);
        return match?.[1];
      }
    }
    if (provider === "claude") {
      const settingsPath = path.join(home, ".claude", "settings.json");
      if (fs.existsSync(settingsPath)) {
        const parsed = JSON.parse(fs.readFileSync(settingsPath, "utf8")) as { model?: string };
        return parsed.model;
      }
    }
    if (provider === "gemini") {
      const agyPath = path.join(home, ".gemini", "antigravity-cli", "settings.json");
      if (fs.existsSync(agyPath)) {
        const parsed = JSON.parse(fs.readFileSync(agyPath, "utf8")) as { model?: string };
        return parsed.model;
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function readCodexLiveCachedModels(): ModelInfo[] {
  const cachePath = path.join(os.homedir(), ".codex", "models_cache.json");
  if (!fs.existsSync(cachePath)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(cachePath, "utf8")) as
      | { models?: Array<{ slug?: string; id?: string; display_name?: string; description?: string }> }
      | Array<{ slug?: string; id?: string; display_name?: string; description?: string }>;
    const list = Array.isArray(raw) ? raw : raw.models ?? [];
    const results: ModelInfo[] = [];
    for (const m of list) {
      const id = m.slug ?? m.id;
      if (!id) continue;
      const tier: ModelInfo["tier"] = id.includes("astra")
        ? "flagship"
        : id.includes("luna")
          ? "fast"
          : "balanced";
      results.push({
        id,
        label: m.display_name ?? id,
        provider: "codex",
        tier,
        recommendedFor: m.description ? [m.description.slice(0, 70)] : ["codex subscription"],
        source: "live",
        isDefault: false,
      });
    }
    return results;
  } catch {
    return [];
  }
}

export function resolveModelForProvider(
  provider: ProviderId,
  explicitModel?: string,
  projectRoot?: string,
  env: NodeJS.ProcessEnv = process.env
): string | undefined {
  if (explicitModel && explicitModel.trim()) {
    return explicitModel.trim();
  }
  const envVar = env[PROVIDER_MODEL_ENV[provider]];
  if (envVar && envVar.trim()) {
    return envVar.trim();
  }
  const projectCfg = readUltronProjectConfig(projectRoot);
  const cfgModel = projectCfg.providers?.[provider]?.defaultModel;
  if (cfgModel && cfgModel.trim()) {
    return cfgModel.trim();
  }
  const localDefault = readLocalCliDefaultModel(provider);
  if (provider === "codex") {
    const liveModels = readCodexLiveCachedModels();
    if (liveModels.length > 0) {
      if (localDefault && liveModels.some((m) => m.id === localDefault)) {
        return localDefault;
      }
      // Prefer balanced fast coding model if config.toml points to an unsupported legacy slug
      const preferred =
        liveModels.find((m) => m.id.includes("sol")) ??
        liveModels.find((m) => m.tier === "flagship") ??
        liveModels[0];
      return preferred?.id;
    }
  }
  return localDefault;
}

export interface ListModelsOptions {
  provider?: ProviderId;
  projectRoot?: string;
  detectedStatuses?: ProviderStatus[];
  env?: NodeJS.ProcessEnv;
}

export function listAvailableModels(options: ListModelsOptions = {}): ProviderModelsGroup[] {
  const env = options.env ?? process.env;
  const statuses = options.detectedStatuses ?? detectProviders();
  const statusMap = new Map(statuses.map((s) => [s.provider, s]));
  const projectCfg = readUltronProjectConfig(options.projectRoot);

  const allProviders: ProviderId[] = ["claude", "codex", "gemini"];
  const targetProviders = options.provider ? [options.provider] : allProviders;
  const groups: ProviderModelsGroup[] = [];

  for (const provider of targetProviders) {
    const configuredVia: string[] = [];

    const cliStatus = statusMap.get(provider);
    if (cliStatus?.installed) {
      configuredVia.push(`CLI (${cliStatus.cliName})`);
    }

    for (const envKey of PROVIDER_API_KEY_ENV[provider]) {
      if (env[envKey] && env[envKey]!.trim().length > 0) {
        configuredVia.push(`ENV (${envKey})`);
      }
    }

    if (projectCfg.providers?.[provider]?.enabled) {
      configuredVia.push("config (.ultron/config.json)");
    }

    // Only include providers that are actually installed or configured
    if (configuredVia.length === 0) {
      continue;
    }

    const activeModel = resolveModelForProvider(provider, undefined, options.projectRoot, env);
    const liveCodex = provider === "codex" ? readCodexLiveCachedModels() : [];
    const models: ModelInfo[] =
      liveCodex.length > 0
        ? liveCodex.map((item) => ({
            ...item,
            isDefault: activeModel ? item.id === activeModel : false,
          }))
        : (MODEL_CATALOG[provider] ?? []).map((item) => ({
            ...item,
            provider,
            source: "catalog",
            isDefault: activeModel ? item.id === activeModel : false,
          }));

    if (activeModel && !models.some((m) => m.id === activeModel)) {
      models.unshift({
        id: activeModel,
        label: `${activeModel} (configurado localmente)`,
        provider,
        tier: "balanced",
        recommendedFor: ["custom / configured default"],
        source: "configured",
        isDefault: true,
      });
    }

    groups.push({
      provider,
      displayName: PROVIDER_DISPLAY[provider],
      configuredVia,
      activeModel,
      models,
    });
  }

  return groups;
}
