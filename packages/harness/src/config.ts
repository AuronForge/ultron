import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { UltronConfig } from "@ultron/shared";

export const DEFAULT_ULTRON_CONFIG: UltronConfig = {
  // Adaptive mode: classifies prompt ambiguity to choose direct vs conversational automatically
  interactionStyle: "auto",
  autonomyMode: "assisted",
  tokenBudget: 500_000,
  tokenBudgets: {
    claude: 500_000,
    codex: 500_000,
    gemini: 1_000_000,
  },
  meterMode: "context",
};

export function getGlobalConfigPath(): string {
  return path.join(os.homedir(), ".ultron", "config.json");
}

export function getProjectConfigPath(projectRoot: string): string {
  return path.join(path.resolve(projectRoot), ".ultron", "config.json");
}

function readJsonSafe(filePath: string): Partial<UltronConfig> {
  if (!fs.existsSync(filePath)) return {};
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<UltronConfig>;
  } catch {
    return {};
  }
}

export function loadUltronConfig(projectRoot?: string): UltronConfig {
  const globalCfg = readJsonSafe(getGlobalConfigPath());
  const projectCfg = projectRoot ? readJsonSafe(getProjectConfigPath(projectRoot)) : {};
  return {
    ...DEFAULT_ULTRON_CONFIG,
    ...globalCfg,
    ...projectCfg,
    tokenBudgets: {
      ...DEFAULT_ULTRON_CONFIG.tokenBudgets,
      ...(globalCfg.tokenBudgets ?? {}),
      ...(projectCfg.tokenBudgets ?? {}),
    },
  };
}

export function saveUltronConfig(
  patch: Partial<UltronConfig>,
  options: { scope?: "project" | "global"; projectRoot?: string } = {}
): { path: string; config: UltronConfig } {
  const scope = options.scope ?? "global";
  const targetPath =
    scope === "project" && options.projectRoot
      ? getProjectConfigPath(options.projectRoot)
      : getGlobalConfigPath();

  const existing = readJsonSafe(targetPath);
  const merged: Partial<UltronConfig> = {
    ...existing,
    ...patch,
    ...(existing.tokenBudgets || patch.tokenBudgets
      ? {
          tokenBudgets: {
            ...(existing.tokenBudgets ?? {}),
            ...(patch.tokenBudgets ?? {}),
          },
        }
      : {}),
  };
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, JSON.stringify(merged, null, 2) + "\n", "utf8");

  return {
    path: targetPath,
    config: loadUltronConfig(options.projectRoot),
  };
}
