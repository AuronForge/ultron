import { spawnSync } from "node:child_process";
import { ProviderId, ProviderStatus } from "@ultron/shared";
import { detectProviders } from "./providers.js";

export interface EnvVarSpec {
  name: string;
  required: boolean;
  purpose: string;
  isSet: boolean;
  maskedPreview?: string;
}

export interface ProviderSetupGuide {
  provider: ProviderId;
  displayName: string;
  supportsOAuth: boolean;
  oauth: {
    installed: boolean;
    cliName?: string;
    resolvedPath?: string;
    version?: string;
    installCommand?: string;
    loginCommand?: string;
  };
  envVars: EnvVarSpec[];
  modelEnvVar: string;
  apiKeyPortalUrl: string;
  configured: boolean;
  configuredVia: string[];
}

interface ProviderDefinition {
  provider: ProviderId;
  displayName: string;
  supportsOAuth: boolean;
  envVars: Array<{ name: string; required: boolean; purpose: string }>;
  modelEnvVar: string;
  apiKeyPortalUrl: string;
}

const PROVIDER_DEFINITIONS: ProviderDefinition[] = [
  {
    provider: "claude",
    displayName: "Claude (Anthropic)",
    supportsOAuth: true,
    envVars: [
      {
        name: "ANTHROPIC_API_KEY",
        required: true,
        purpose: "Chave de API da Anthropic (alternativa à assinatura via OAuth CLI)",
      },
    ],
    modelEnvVar: "ULTRON_CLAUDE_MODEL",
    apiKeyPortalUrl: "https://console.anthropic.com/settings/keys",
  },
  {
    provider: "codex",
    displayName: "ChatGPT / Codex (OpenAI)",
    supportsOAuth: true,
    envVars: [
      {
        name: "OPENAI_API_KEY",
        required: true,
        purpose: "Chave de API da OpenAI (alternativa à assinatura ChatGPT via OAuth CLI)",
      },
    ],
    modelEnvVar: "ULTRON_CODEX_MODEL",
    apiKeyPortalUrl: "https://platform.openai.com/api-keys",
  },
  {
    provider: "gemini",
    displayName: "Gemini (Google / Antigravity)",
    supportsOAuth: true,
    envVars: [
      {
        name: "GEMINI_API_KEY",
        required: true,
        purpose: "Chave de API do Google AI Studio (alternativa ao login OAuth do agy)",
      },
      {
        name: "GOOGLE_API_KEY",
        required: false,
        purpose: "Alias opcional aceito por clientes Google/Gemini",
      },
    ],
    modelEnvVar: "ULTRON_GEMINI_MODEL",
    apiKeyPortalUrl: "https://aistudio.google.com/apikey",
  },
  {
    provider: "deepseek",
    displayName: "DeepSeek",
    supportsOAuth: false,
    envVars: [
      {
        name: "DEEPSEEK_API_KEY",
        required: true,
        purpose: "Chave de API da DeepSeek (obrigatória para habilitar o provedor)",
      },
    ],
    modelEnvVar: "ULTRON_DEEPSEEK_MODEL",
    apiKeyPortalUrl: "https://platform.deepseek.com/api_keys",
  },
];

function maskEnvValue(val: string): string {
  const trimmed = val.trim();
  if (trimmed.length <= 8) return "****";
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

export function getProviderSetupGuides(options?: {
  detectedStatuses?: ProviderStatus[];
  env?: NodeJS.ProcessEnv;
}): ProviderSetupGuide[] {
  const env = options?.env ?? process.env;
  const statuses = options?.detectedStatuses ?? detectProviders();
  const statusMap = new Map(statuses.map((s) => [s.provider, s]));

  return PROVIDER_DEFINITIONS.map((def) => {
    const cli = statusMap.get(def.provider);
    const configuredVia: string[] = [];

    if (cli?.installed) {
      configuredVia.push(`OAuth CLI (${cli.cliName})`);
    }

    const envVars: EnvVarSpec[] = def.envVars.map((spec) => {
      const raw = env[spec.name];
      const isSet = Boolean(raw && raw.trim().length > 0);
      if (isSet) {
        configuredVia.push(`ENV (${spec.name})`);
      }
      return {
        name: spec.name,
        required: spec.required,
        purpose: spec.purpose,
        isSet,
        maskedPreview: isSet ? maskEnvValue(raw!) : undefined,
      };
    });

    return {
      provider: def.provider,
      displayName: def.displayName,
      supportsOAuth: def.supportsOAuth,
      oauth: {
        installed: Boolean(cli?.installed),
        cliName: cli?.cliName,
        resolvedPath: cli?.resolvedPath,
        version: cli?.version,
        installCommand: cli?.installHint,
        loginCommand: cli?.loginCommand,
      },
      envVars,
      modelEnvVar: def.modelEnvVar,
      apiKeyPortalUrl: def.apiKeyPortalUrl,
      configured: configuredVia.length > 0,
      configuredVia,
    };
  });
}

export function launchProviderOAuthLogin(provider: ProviderId): { ok: boolean; message: string } {
  const guide = getProviderSetupGuides().find((g) => g.provider === provider);
  if (!guide) {
    return { ok: false, message: `Provedor desconhecido: "${provider}".` };
  }
  if (!guide.supportsOAuth) {
    return {
      ok: false,
      message: `${guide.displayName} não usa OAuth CLI. Configure a variável ${guide.envVars[0]?.name}.`,
    };
  }
  if (!guide.oauth.installed || !guide.oauth.resolvedPath) {
    return {
      ok: false,
      message: `CLI do ${guide.displayName} não está instalada. Instale primeiro com:\n  ${guide.oauth.installCommand}`,
    };
  }

  const exe = guide.oauth.resolvedPath;
  const isWinCmd = process.platform === "win32" && exe.toLowerCase().endsWith(".cmd");
  const args = provider === "codex" ? ["login"] : [];

  const proc = isWinCmd
    ? spawnSync("cmd.exe", ["/c", exe, ...args], { stdio: "inherit" })
    : spawnSync(exe, args, { stdio: "inherit" });

  return {
    ok: proc.status === 0,
    message:
      proc.status === 0
        ? `Fluxo OAuth do ${guide.displayName} concluído.`
        : `Fluxo OAuth do ${guide.displayName} finalizado com código ${proc.status ?? 1}.`,
  };
}

export function persistUserEnvVar(varName: string, value: string): { ok: boolean; message: string } {
  if (!/^[A-Z0-9_]+$/.test(varName)) {
    return { ok: false, message: `Nome de variável inválido: ${varName}` };
  }
  if (process.platform === "win32") {
    const res = spawnSync("setx", [varName, value], { encoding: "utf8" });
    if (res.status === 0) {
      process.env[varName] = value;
      return {
        ok: true,
        message: `Variável ${varName} salva no ambiente do usuário Windows (reabra novos terminais para propagar).`,
      };
    }
    return {
      ok: false,
      message: `Falha ao salvar ${varName} via setx: ${res.stderr || res.stdout}`,
    };
  }
  return {
    ok: false,
    message: `Adicione manualmente ao seu shell (~/.bashrc ou ~/.zshrc): export ${varName}="<sua-chave>"`,
  };
}
