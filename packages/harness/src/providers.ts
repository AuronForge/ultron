import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ProviderId, ProviderStatus } from "@ultron/shared";

interface ProviderMeta {
  provider: ProviderId;
  displayName: string;
  cliName: string;
  fallbackCliNames?: string[];
  windowsKnownPaths?: string[];
  installHint: string;
  loginCommand: string;
}

const LOCAL_APP_DATA = process.env.LOCALAPPDATA ?? "";

const PROVIDERS: ProviderMeta[] = [
  {
    provider: "claude",
    displayName: "Claude (Anthropic)",
    cliName: "claude",
    installHint: "npm install -g @anthropic-ai/claude-code",
    loginCommand: "claude.cmd",
  },
  {
    provider: "codex",
    displayName: "ChatGPT / Codex (OpenAI)",
    cliName: "codex",
    installHint: "npm install -g @openai/codex",
    loginCommand: "codex.cmd login",
  },
  {
    provider: "gemini",
    displayName: "Gemini (Google / Antigravity CLI)",
    cliName: "agy",
    fallbackCliNames: ["gemini"],
    windowsKnownPaths: LOCAL_APP_DATA ? [path.join(LOCAL_APP_DATA, "agy", "bin", "agy.exe")] : [],
    installHint: "irm https://antigravity.google/cli/install.ps1 | iex",
    loginCommand: "agy",
  },
];

function resolveCliWindowsSafe(
  cliName: string,
  knownPaths: string[] = []
): { path?: string; executable?: string } {
  const isWin = process.platform === "win32";
  const finder = isWin ? "where.exe" : "which";
  try {
    const out = execFileSync(finder, [cliName], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const candidates = out
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    if (candidates.length > 0) {
      if (isWin) {
        const preferred =
          candidates.find((c) => c.toLowerCase().endsWith(".exe")) ??
          candidates.find((c) => c.toLowerCase().endsWith(".cmd")) ??
          candidates[0];
        return { path: preferred, executable: preferred };
      }
      return { path: candidates[0], executable: candidates[0] };
    }
  } catch {
    // Fall through to known paths
  }

  for (const candidate of knownPaths) {
    if (candidate && fs.existsSync(candidate)) {
      return { path: candidate, executable: candidate };
    }
  }

  return {};
}

function getCliVersion(executable: string): string | undefined {
  const isWinCmd = process.platform === "win32" && executable.toLowerCase().endsWith(".cmd");
  try {
    const out = isWinCmd
      ? execFileSync("cmd.exe", ["/c", executable, "--version"], {
          encoding: "utf8",
          timeout: 5000,
          stdio: ["ignore", "pipe", "pipe"],
        })
      : execFileSync(executable, ["--version"], {
          encoding: "utf8",
          timeout: 5000,
          stdio: ["ignore", "pipe", "pipe"],
        });
    return out.trim().split(/\r?\n/)[0];
  } catch {
    return undefined;
  }
}

export function detectProviders(): ProviderStatus[] {
  return PROVIDERS.map((meta) => {
    let resolved = resolveCliWindowsSafe(meta.cliName, meta.windowsKnownPaths);
    let resolvedCliName = meta.cliName;

    if (!resolved.executable && meta.fallbackCliNames) {
      for (const fallback of meta.fallbackCliNames) {
        const alt = resolveCliWindowsSafe(fallback);
        if (alt.executable) {
          resolved = alt;
          resolvedCliName = fallback;
          break;
        }
      }
    }

    const installed = Boolean(resolved.executable);
    const version = resolved.executable ? getCliVersion(resolved.executable) : undefined;
    return {
      provider: meta.provider,
      displayName: meta.displayName,
      cliName: resolvedCliName,
      installed,
      resolvedPath: resolved.path,
      version,
      installHint: meta.installHint,
      loginCommand: meta.loginCommand,
    };
  });
}
