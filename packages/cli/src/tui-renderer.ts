import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { stdin, stdout } from "node:process";
import { emitKeypressEvents, Key } from "node:readline";
import { PassThrough } from "node:stream";
import { MeterMode, ModelInfo, ProviderModelsGroup, redactSecrets } from "@ultron/shared";

export const ANSI = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  italic: "\x1b[3m",
  underline: "\x1b[4m",
  // AuronForge Orbital Core palette
  cyan: "\x1b[38;2;0;166;226m",
  sky: "\x1b[38;2;113;209;246m",
  gold: "\x1b[38;2;255;196;0m",
  green: "\x1b[38;2;16;185;129m",
  red: "\x1b[38;2;239;68;68m",
  purple: "\x1b[38;2;167;139;250m",
  slate: "\x1b[38;2;71;85;105m",
  gray: "\x1b[38;2;136;153;174m",
  white: "\x1b[38;2;245;246;248m",
  codeBg: "\x1b[48;2;18;24;36m",
};

const ANSI_REGEX = /\x1b\[[0-9;]*m|\x1b\]8;;[^\x07\x1b]*(?:\x07|\x1b\\)/g;

export function stripAnsi(str: string): string {
  return str.replace(ANSI_REGEX, "");
}

export function visibleLength(str: string): number {
  return stripAnsi(str).length;
}

export function getTermWidth(): number {
  const cols = stdout.columns || 100;
  return Math.max(64, Math.min(cols, 120));
}

export function renderRule(color = ANSI.slate, char = "─"): string {
  return `${color}${char.repeat(getTermWidth())}${ANSI.reset}`;
}

/**
 * Word-wraps a plain or ANSI-styled line to `maxWidth` visible characters.
 */
export function wrapText(text: string, maxWidth: number): string[] {
  if (maxWidth <= 8) return [text];
  if (visibleLength(text) <= maxWidth) return [text];

  const words = text.split(/(\s+)/);
  const lines: string[] = [];
  let current = "";

  for (const token of words) {
    if (!token) continue;
    const candidate = current + token;
    if (visibleLength(candidate) <= maxWidth) {
      current = candidate;
      continue;
    }
    if (current.trim().length > 0) {
      lines.push(current.trimEnd());
      current = token.trimStart();
    } else {
      // Single long unbreakable token (e.g. URL)
      lines.push(token);
      current = "";
    }
  }
  if (current.length > 0) {
    lines.push(current.trimEnd());
  }
  return lines.length > 0 ? lines : [""];
}

export interface BannerInfo {
  version: string;
  workspaceName: string;
  workspacePath: string;
  branch: string;
  activeProvidersCount: number;
  totalProvidersCount: number;
  activeProvider: string;
  activeModel?: string;
  autoRoute: boolean;
  autonomyMode: string;
  planMode: boolean;
  mcpNames: string[];
}

/**
 * Renders a sleek Claude Code / Devin CLI style welcome banner with the
 * Orbital Core Ultron emblem on the left and live session metadata on the right.
 */
export function renderWelcomeBanner(info: BannerInfo): string {
  const w = getTermWidth();
  const modeLabel = info.planMode
    ? `${ANSI.gold}plan${ANSI.reset}`
    : `${ANSI.cyan}${info.autonomyMode}${ANSI.reset}`;
  const providerLabel = info.autoRoute
    ? `${ANSI.sky}${info.activeProvider.toUpperCase()}${ANSI.reset} ${ANSI.dim}(auto-route)${ANSI.reset}`
    : `${ANSI.sky}${info.activeProvider.toUpperCase()}${ANSI.reset}${info.activeModel ? ` ${ANSI.gray}(${info.activeModel})${ANSI.reset}` : ""}`;
  const mcpPreview =
    info.mcpNames.length === 0
      ? `${ANSI.gray}nenhum${ANSI.reset}`
      : `${ANSI.green}${info.mcpNames.length} ativo(s)${ANSI.reset} ${ANSI.gray}(${info.mcpNames.slice(0, 3).join(", ")}${info.mcpNames.length > 3 ? `, +${info.mcpNames.length - 3}` : ""})${ANSI.reset}`;

  const emblem = [
    ` ${ANSI.cyan}▐▛███▜▌${ANSI.reset} `,
    ` ${ANSI.sky}▝▜${ANSI.gold}◈${ANSI.sky}█${ANSI.gold}◈${ANSI.sky}▛▘${ANSI.reset} `,
    ` ${ANSI.cyan} ▘▘ ▝▝ ${ANSI.reset} `,
  ];

  const meta = [
    `${ANSI.bold}${ANSI.white}Ultron CLI${ANSI.reset} ${ANSI.gray}v${info.version} · by AuronForge${ANSI.reset}`,
    `${providerLabel} ${ANSI.slate}·${ANSI.reset} Modo: ${modeLabel} ${ANSI.slate}·${ANSI.reset} Provedores: ${ANSI.green}${info.activeProvidersCount}/${info.totalProvidersCount}${ANSI.reset}`,
    `${ANSI.gray}${info.workspacePath}${ANSI.reset} ${ANSI.cyan}(${info.branch})${ANSI.reset}`,
  ];

  const lines: string[] = [
    "",
    `${emblem[0]}  ${meta[0]}`,
    `${emblem[1]}  ${meta[1]}`,
    `${emblem[2]}  ${meta[2]}`,
    "",
    `  ${ANSI.slate}MCP Hub:${ANSI.reset} ${mcpPreview}`,
    `  ${ANSI.dim}Dicas: Shift+Enter quebra linha · @arquivo · !<cmd> · /menu · Ctrl+C (2x) sair${ANSI.reset}`,
    renderRule(ANSI.slate),
  ];

  void w;
  return lines.join("\n");
}

/**
 * Renders a crisp, aligned rounded card (used for /shortcuts, /mcp, /agents, guardrails).
 */
export function renderCard(title: string, lines: string[], borderColor = ANSI.cyan): string {
  const width = getTermWidth();
  const innerWidth = width - 4; // "│ " + content + " │"
  const topTitle = ` ${title} `;
  const fillLen = Math.max(2, width - 3 - visibleLength(topTitle));

  const out: string[] = [];
  out.push(
    `${borderColor}╭─${ANSI.bold}${topTitle}${ANSI.reset}${borderColor}${"─".repeat(fillLen)}╮${ANSI.reset}`
  );

  for (const rawLine of lines) {
    const wrapped = wrapText(rawLine, innerWidth);
    for (const part of wrapped) {
      const pad = Math.max(0, innerWidth - visibleLength(part));
      out.push(
        `${borderColor}│${ANSI.reset} ${part}${ANSI.reset}${" ".repeat(pad)} ${borderColor}│${ANSI.reset}`
      );
    }
  }

  out.push(`${borderColor}╰${"─".repeat(width - 2)}╯${ANSI.reset}`);
  return out.join("\n");
}

export interface StatusStripInfo {
  sessionId: string | null;
  autonomyMode: string;
  planMode: boolean;
  interactionStyle: string;
  activeProvider: string;
  autoRoute: boolean;
  subagentsCount: number;
  turnsCount: number;
  meterMode?: MeterMode;
  usedTokens?: number;
  tokenBudget?: number;
  contextUsedTokens?: number;
  contextWindowTokens?: number;
}

function formatCompactTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 100_000 || n % 1_000 === 0 ? 0 : 1)}k`;
  return String(Math.round(n));
}

/**
 * Renders the Devin-style right-aligned token usage vs purchased budget meter:
 * e.g. `48.2k/500k 10% ██░░░░░░` in green (<60%), gold (60–84%), or red (>=85%).
 */
export function formatTokenBudgetMeter(usedTokens: number, tokenBudget: number, barWidth = 8): string {
  const safeBudget = Math.max(1, tokenBudget);
  const safeUsed = Math.max(0, usedTokens);
  const pct = Math.min(999, Math.round((safeUsed / safeBudget) * 100));
  const filled = Math.min(barWidth, Math.round((Math.min(safeUsed, safeBudget) / safeBudget) * barWidth));
  const empty = Math.max(0, barWidth - filled);
  const color = pct >= 85 ? ANSI.red : pct >= 60 ? ANSI.gold : ANSI.green;
  const bar = `${color}${"█".repeat(filled)}${ANSI.slate}${"░".repeat(empty)}${ANSI.reset}`;
  return `${ANSI.dim}${formatCompactTokens(safeUsed)}/${formatCompactTokens(safeBudget)}${ANSI.reset} ${color}${pct}%${ANSI.reset} ${bar}`;
}

/**
 * Renders the Claude Code-style session context window meter:
 * e.g. `ctx 18.4k/200k 9% █░░░░░░░` (full) or `ctx 9%` (compact).
 */
export function formatContextWindowMeter(
  contextUsedTokens: number,
  contextWindowTokens: number,
  barWidth = 8
): string {
  const safeWin = Math.max(1, contextWindowTokens);
  const safeUsed = Math.max(0, contextUsedTokens);
  const pct = Math.min(999, Math.round((safeUsed / safeWin) * 100));
  const color = pct >= 85 ? ANSI.red : pct >= 60 ? ANSI.gold : ANSI.cyan;
  if (barWidth <= 0) {
    return `${ANSI.dim}ctx${ANSI.reset} ${color}${pct}%${ANSI.reset}`;
  }
  const filled = Math.min(barWidth, Math.round((Math.min(safeUsed, safeWin) / safeWin) * barWidth));
  const empty = Math.max(0, barWidth - filled);
  const bar = `${color}${"█".repeat(filled)}${ANSI.slate}${"░".repeat(empty)}${ANSI.reset}`;
  return `${ANSI.dim}ctx ${formatCompactTokens(safeUsed)}/${formatCompactTokens(safeWin)}${ANSI.reset} ${color}${pct}%${ANSI.reset} ${bar}`;
}

/**
 * Renders the Claude Code / Devin style subtle status bar & top input rule right above `>`,
 * with the context window and/or per-provider token budget meter right-aligned in the bottom-right corner.
 */
export function renderPromptHeader(info: StatusStripInfo): string {
  const modeIcon = info.planMode ? `${ANSI.gold}⏸ plan` : `${ANSI.cyan}⏵⏵ ${info.autonomyMode}`;
  const provTag = info.autoRoute
    ? `${ANSI.sky}${info.activeProvider}${ANSI.dim}(auto)`
    : `${ANSI.sky}${info.activeProvider}`;
  const sessTag = info.sessionId ? `${ANSI.green}${info.sessionId}` : `${ANSI.gray}nova`;
  const parts = [
    `${modeIcon}${ANSI.reset}`,
    `${ANSI.dim}style:${ANSI.reset} ${ANSI.gold}${info.interactionStyle}${ANSI.reset}`,
    `${ANSI.dim}provider:${ANSI.reset} ${provTag}${ANSI.reset}`,
    `${ANSI.dim}sess:${ANSI.reset} ${sessTag}${ANSI.reset}`,
    `${ANSI.dim}${info.turnsCount}t${info.subagentsCount > 0 ? ` · ${info.subagentsCount}ag` : ""}${ANSI.reset}`,
  ];
  const left = parts.join(` ${ANSI.slate}·${ANSI.reset} `);
  const mode: MeterMode = info.meterMode ?? "context";
  const hasBudget = Boolean(info.tokenBudget && info.tokenBudget > 0);
  const hasContext = Boolean(info.contextWindowTokens && info.contextWindowTokens > 0);

  let right = "";
  if (mode === "context" && hasContext) {
    right = formatContextWindowMeter(info.contextUsedTokens ?? 0, info.contextWindowTokens!, 8);
  } else if (mode === "both" && hasContext && hasBudget) {
    const ctxCompact = formatContextWindowMeter(info.contextUsedTokens ?? 0, info.contextWindowTokens!, 0);
    const budgetMeter = formatTokenBudgetMeter(info.usedTokens ?? 0, info.tokenBudget!, 8);
    right = `${ctxCompact} ${ANSI.slate}·${ANSI.reset} ${budgetMeter}`;
  } else if (hasBudget) {
    right = formatTokenBudgetMeter(info.usedTokens ?? 0, info.tokenBudget!, 8);
  } else if (hasContext) {
    right = formatContextWindowMeter(info.contextUsedTokens ?? 0, info.contextWindowTokens!, 8);
  }

  if (right) {
    const width = getTermWidth();
    const gap = width - visibleLength(left) - visibleLength(right);
    const statusLine = gap >= 2 ? `${left}${" ".repeat(gap)}${right}` : `${left}  ${right}`;
    return `${statusLine}\n${renderRule(ANSI.slate)}`;
  }
  return `${left}\n${renderRule(ANSI.slate)}`;
}

export function renderPromptBottomRule(): string {
  return renderRule(ANSI.slate);
}

/**
 * Formats a live tool call event in Claude Code style: `● WebFetch(https://...)`.
 */
export function formatToolActivityLine(toolName: string, detail?: string): string {
  const prettyName = toolName.startsWith("mcp__")
    ? toolName.replace(/^mcp__/, "").replace(/__/g, " · ")
    : toolName;
  const argPart = detail ? `${ANSI.gray}(${detail})${ANSI.reset}` : "";
  return `  ${ANSI.green}●${ANSI.reset} ${ANSI.bold}${ANSI.white}${prettyName}${ANSI.reset}${argPart}`;
}

export interface TurnFooterInfo {
  elapsedSec: string;
  provider: string;
  model?: string;
  modelTier?: "fast" | "balanced" | "flagship" | "reasoning";
  effort: string;
  sidechain?: boolean;
  inputChars: number;
  outputChars: number;
  toolsUsed?: string[];
}

/**
 * Renders the Claude Code style completion footer with estimated tokens, tools used,
 * and Meta-Harness economy badge.
 */
export function formatTurnFooter(info: TurnFooterInfo): string {
  const approxTokens = Math.max(1, Math.round((info.inputChars + info.outputChars) / 4));
  const economyBadge =
    info.modelTier === "fast" || info.effort === "low"
      ? ` ${ANSI.slate}·${ANSI.reset} ${ANSI.green}⚡ economia Meta-Harness${ANSI.reset}`
      : "";
  const modelPart = info.model ? ` (${info.model})` : "";
  const btwPart = info.sidechain ? " · /btw" : "";
  let toolsPart = "";
  if (info.toolsUsed && info.toolsUsed.length > 0) {
    const unique = Array.from(
      new Set(
        info.toolsUsed.map((t) =>
          t.startsWith("mcp__") ? t.replace(/^mcp__/, "").split("__")[0] : t
        )
      )
    );
    const preview = unique.slice(0, 3).join(", ") + (unique.length > 3 ? `, +${unique.length - 3}` : "");
    toolsPart = ` · ${info.toolsUsed.length} tool(s) (${preview})`;
  }
  return `${ANSI.dim}  ✻ Concluído em ${info.elapsedSec}s · ${info.provider.toUpperCase()}${modelPart}${btwPart} · esforço=${info.effort}${toolsPart} · ~${approxTokens} tokens${ANSI.reset}${economyBadge}`;
}

export function getCliHistoryPath(homeDir = os.homedir()): string {
  return path.join(homeDir, ".ultron", "cli-history.json");
}

/**
 * Loads persisted CLI prompt history (newest first, as expected by Node readline).
 */
export function loadCliHistory(homeDir = os.homedir(), maxItems = 200): string[] {
  const filePath = getCliHistoryPath(homeDir);
  try {
    if (!fs.existsSync(filePath)) return [];
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
      .slice(0, maxItems);
  } catch {
    return [];
  }
}

/**
 * Appends a prompt to `~/.ultron/cli-history.json` after DLP secret redaction.
 */
export function appendCliHistory(prompt: string, homeDir = os.homedir(), maxItems = 200): string[] {
  const clean = redactSecrets(prompt.trim()).sanitized;
  if (!clean) return loadCliHistory(homeDir, maxItems);
  const prev = loadCliHistory(homeDir, maxItems).filter((item) => item !== clean);
  const next = [clean, ...prev].slice(0, maxItems);
  const filePath = getCliHistoryPath(homeDir);
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(next, null, 2) + "\n", "utf8");
  } catch {
    // Non-fatal if history cannot be persisted
  }
  return next;
}

export interface ArrowSelectItem<T> {
  label: string;
  sublabel?: string;
  badge?: string;
  value: T;
}

/**
 * Interactive arrow-key selector (`↑`/`↓` + `Enter` + `Esc`/`q`) for navigating
 * subagents or sessions cleanly in TTY terminals.
 */
export async function runArrowSelect<T>(
  title: string,
  items: ArrowSelectItem<T>[]
): Promise<T | null> {
  if (items.length === 0) return null;
  if (!stdin.isTTY || !stdout.isTTY) {
    return items[0].value;
  }

  return new Promise<T | null>((resolve) => {
    let index = 0;
    let renderedLines = 0;
    const wasRaw = Boolean(stdin.isRaw);

    const draw = () => {
      if (renderedLines > 0) {
        stdout.write(`\x1b[${renderedLines}A\x1b[0J`);
      }
      const lines: string[] = [];
      items.forEach((item, idx) => {
        const selected = idx === index;
        const pointer = selected ? `${ANSI.cyan}❯${ANSI.reset}` : " ";
        const badge = item.badge ? `${item.badge} ` : "";
        const label = selected
          ? `${ANSI.bold}${ANSI.white}${item.label}${ANSI.reset}`
          : `${ANSI.gray}${item.label}${ANSI.reset}`;
        const sub = item.sublabel ? ` ${ANSI.dim}— ${item.sublabel}${ANSI.reset}` : "";
        lines.push(`${pointer} [${idx + 1}] ${badge}${label}${sub}`);
      });
      lines.push(`${ANSI.dim}Use ↑/↓ para navegar · Enter para abrir · Esc ou q para voltar${ANSI.reset}`);
      const card = renderCard(title, lines, ANSI.sky);
      const outputLines = card.split("\n");
      renderedLines = outputLines.length;
      stdout.write(card + "\n");
    };

    const cleanup = (result: T | null) => {
      stdin.off("keypress", onKeypress);
      if (stdin.isTTY && typeof stdin.setRawMode === "function") {
        stdin.setRawMode(wasRaw);
      }
      resolve(result);
    };

    const onKeypress = (str: string, key: Key) => {
      if (key?.name === "up" || str === "k") {
        index = (index - 1 + items.length) % items.length;
        draw();
      } else if (key?.name === "down" || str === "j") {
        index = (index + 1) % items.length;
        draw();
      } else if (key?.name === "return" || key?.name === "enter") {
        cleanup(items[index].value);
      } else if (key?.name === "escape" || str === "q" || (key?.ctrl && key?.name === "c")) {
        cleanup(null);
      }
    };

    emitKeypressEvents(stdin);
    if (stdin.isTTY && typeof stdin.setRawMode === "function") {
      stdin.setRawMode(true);
    }
    stdin.resume();
    draw();
    stdin.on("keypress", onKeypress);
  });
}

/**
 * Sets the terminal window / tab title using OSC 0 (supported in Windows Terminal,
 * Git Bash mintty, ConPTY/xterm.js, macOS Terminal, and Linux terminals).
 */
export function blendedModelCost(model: ModelInfo): number {
  const p = model.pricing;
  if (!p) return 0;
  // Standard blended cost weight: 25% input + 75% output per 1M tokens
  return p.inputPer1M * 0.25 + p.outputPer1M * 0.75;
}

/**
 * Renders a Devin-style colored positioned-dot cost meter bar (logarithmic scale so
 * $0.30..$75/1M spreads intuitively across 10 slots from green -> sky -> gold -> red).
 */
export function renderCostMeterBar(blendedCost: number, maxBlendedCost: number, slots = 10): string {
  const safeMax = Math.max(maxBlendedCost, 1);
  const ratio =
    blendedCost <= 0
      ? 0
      : Math.min(1, Math.log1p(blendedCost) / Math.log1p(safeMax));
  const pos = Math.min(slots - 1, Math.max(0, Math.round(ratio * (slots - 1))));
  const color =
    ratio <= 0.35
      ? ANSI.green
      : ratio <= 0.62
        ? ANSI.sky
        : ratio <= 0.82
          ? ANSI.gold
          : ANSI.red;

  let bar = "";
  for (let i = 0; i < slots; i++) {
    if (i === pos) {
      bar += `${color}●${ANSI.reset}`;
    } else if (i < pos) {
      bar += `${color}━${ANSI.reset}`;
    } else {
      bar += `${ANSI.slate}─${ANSI.reset}`;
    }
  }
  return bar;
}

/**
 * Formats a relative cost comparison badge against the currently selected/active model.
 */
export function formatCostComparison(
  modelCost: number,
  activeCost: number | null,
  isCurrent: boolean
): string {
  if (isCurrent) return `${ANSI.bold}${ANSI.cyan}★ selecionado${ANSI.reset}`;
  if (!activeCost || activeCost <= 0 || modelCost <= 0) return `${ANSI.dim}—${ANSI.reset}`;
  const ratio = modelCost / activeCost;
  if (ratio >= 0.9 && ratio <= 1.1) {
    return `${ANSI.gray}≈ equivalente${ANSI.reset}`;
  }
  if (ratio < 1) {
    const pct = Math.max(1, Math.round((1 - ratio) * 100));
    return `${ANSI.green}▼ -${pct}% mais barato${ANSI.reset}`;
  }
  if (ratio >= 2) {
    return `${ANSI.red}▲ ${ratio.toFixed(1)}× mais caro${ANSI.reset}`;
  }
  const pct = Math.round((ratio - 1) * 100);
  return `${ANSI.gold}▲ +${pct}% mais caro${ANSI.reset}`;
}

function formatUsd(val: number): string {
  return val < 1 ? `$${val.toFixed(2)}` : Number.isInteger(val) ? `$${val}` : `$${val.toFixed(2)}`;
}

/**
 * Renders the Devin CLI inspired `/models` panel with input/output pricing per 1M tokens,
 * colored positioned-dot cost meter bars, and direct comparison against the active model.
 */
export function renderDevinModelsPanel(
  groups: ProviderModelsGroup[],
  activeProvider: string,
  activeModel?: string
): string {
  const allModels = groups.flatMap((g) => g.models);
  const maxCost = Math.max(1, ...allModels.map((m) => blendedModelCost(m)));

  // Find active model reference cost
  let refModel: ModelInfo | undefined;
  for (const g of groups) {
    if (g.provider === activeProvider) {
      refModel =
        (activeModel ? g.models.find((m) => m.id === activeModel) : undefined) ??
        g.models.find((m) => m.isDefault) ??
        g.models[0];
    }
  }
  const activeCost = refModel ? blendedModelCost(refModel) : null;
  const activeLabel = refModel
    ? `${activeProvider.toUpperCase()} · ${refModel.id}`
    : `${activeProvider.toUpperCase()} · ${activeModel ?? "auto"}`;

  const lines: string[] = [
    `${ANSI.white}Referência ativa:${ANSI.reset} ${ANSI.bold}${ANSI.cyan}${activeLabel}${ANSI.reset} ${ANSI.dim}(preços ref. USD por 1M tokens: entrada / saída)${ANSI.reset}`,
    "",
  ];

  for (const g of groups) {
    lines.push(`${ANSI.bold}${ANSI.sky}▸ ${g.displayName}${ANSI.reset}`);
    for (const m of g.models) {
      const isCurrent = g.provider === activeProvider && m.id === refModel?.id;
      const cost = blendedModelCost(m);
      const bar = renderCostMeterBar(cost, maxCost, 10);
      const priceTxt = m.pricing
        ? `${formatUsd(m.pricing.inputPer1M)} / ${formatUsd(m.pricing.outputPer1M)}`
        : "—";
      const cmp = formatCostComparison(cost, activeCost, isCurrent);
      const idStyled = isCurrent
        ? `${ANSI.bold}${ANSI.cyan}${m.id.padEnd(28)}${ANSI.reset}`
        : `${ANSI.white}${m.id.padEnd(28)}${ANSI.reset}`;
      lines.push(
        `  ${idStyled} ${ANSI.gray}${priceTxt.padEnd(15)}${ANSI.reset} ${bar}  ${cmp}`
      );
    }
    lines.push("");
  }

  lines.push(
    `${ANSI.dim}Legenda: ${ANSI.green}● econômico${ANSI.dim}  ${ANSI.sky}● balanceado${ANSI.dim}  ${ANSI.gold}● alto${ANSI.dim}  ${ANSI.red}● flagship${ANSI.dim}  ·  Trocar: /model <id|auto>${ANSI.reset}`
  );
  return renderCard("MODELOS DISPONÍVEIS · CUSTO & COMPARAÇÃO (ESTILO DEVIN)", lines, ANSI.cyan);
}

export function setTerminalTitle(title: string): void {
  if (!stdout.isTTY) return;
  const clean = title.replace(/[\x00-\x1f\x7f]/g, " ").trim();
  stdout.write(`\x1b]0;${clean}\x07`);
}

/**
 * Plays a subtle, non-blocking completion sound when a chat turn or subagent finishes.
 * Emits standard terminal BEL (`\x07`) and, on Windows, triggers the native system notification chime.
 */
export function playCompletionSound(kind: "done" | "error" = "done", enabled = true): boolean {
  if (!enabled) return false;
  if (stdout.isTTY) {
    stdout.write("\x07");
  }
  if (process.platform === "win32") {
    try {
      const soundMethod = kind === "error" ? "Hand" : "Asterisk";
      const child = spawn(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `[System.Media.SystemSounds]::${soundMethod}.Play(); Start-Sleep -Milliseconds 350`,
        ],
        { stdio: "ignore", windowsHide: true, detached: true }
      );
      child.unref();
    } catch {
      // Fallback to terminal BEL already written above
    }
  }
  return true;
}

/**
 * Extracts the last fenced code block from a Markdown response (for `/copy code`).
 */
export function extractLastCodeBlock(markdown: string): string | null {
  const re = /```[a-zA-Z0-9_+-]*\r?\n([\s\S]*?)```/g;
  let last: string | null = null;
  let match: RegExpExecArray | null;
  while ((match = re.exec(markdown)) !== null) {
    last = match[1].replace(/\r?\n$/, "");
  }
  return last;
}

/**
 * Renders a unified Git diff with Claude Code / Devin style colors:
 * green `+` additions, red `-` deletions, cyan `@@` hunk headers, bold file headers.
 */
export function renderColoredGitDiff(diffText: string, maxLines = 120): string {
  const rawLines = diffText.replace(/\r\n/g, "\n").split("\n");
  const clipped = rawLines.slice(0, maxLines);
  const out = clipped.map((line) => {
    if (line.startsWith("diff --git") || line.startsWith("+++") || line.startsWith("---")) {
      return `  ${ANSI.bold}${ANSI.white}${line}${ANSI.reset}`;
    }
    if (line.startsWith("@@")) {
      return `  ${ANSI.cyan}${line}${ANSI.reset}`;
    }
    if (line.startsWith("+")) {
      return `  ${ANSI.green}${line}${ANSI.reset}`;
    }
    if (line.startsWith("-")) {
      return `  ${ANSI.red}${line}${ANSI.reset}`;
    }
    return `  ${ANSI.gray}${line}${ANSI.reset}`;
  });
  if (rawLines.length > maxLines) {
    out.push(`  ${ANSI.dim}… (+${rawLines.length - maxLines} linhas omitidas; use !git diff para ver tudo)${ANSI.reset}`);
  }
  return out.join("\n");
}

/**
 * Parses `git diff --numstat` output into a compact Claude/Devin style change summary line.
 */
export function formatGitNumstatSummary(numstatText: string): string | null {
  const rows = numstatText
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (rows.length === 0) return null;

  let added = 0;
  let removed = 0;
  const files: string[] = [];
  for (const row of rows) {
    const parts = row.split(/\t+/);
    if (parts.length < 3) continue;
    const a = Number(parts[0]);
    const r = Number(parts[1]);
    if (!Number.isNaN(a)) added += a;
    if (!Number.isNaN(r)) removed += r;
    files.push(parts[2]);
  }
  if (files.length === 0) return null;
  const preview = files.slice(0, 3).join(", ") + (files.length > 3 ? `, +${files.length - 3}` : "");
  return `  ${ANSI.gold}✎${ANSI.reset} ${ANSI.white}${files.length} arquivo(s) alterado(s)${ANSI.reset} (${ANSI.green}+${added}${ANSI.reset} / ${ANSI.red}-${removed}${ANSI.reset}): ${ANSI.gray}${preview}${ANSI.reset} ${ANSI.dim}· use /diff${ANSI.reset}`;
}

export interface SlashMenuEntry {
  command: string;
  description: string;
  category: string;
}

export const SLASH_MENU_ITEMS: SlashMenuEntry[] = [
  { command: "/mcp", description: "Listar MCPs descobertos (stdio + HTTP/SSE)", category: "MCP" },
  { command: "/mcp test", description: "Testar conectividade e tools dos MCPs ao vivo", category: "MCP" },
  { command: "/mcp sync", description: "Sincronizar MCPs entre Claude, Codex e Gemini", category: "MCP" },
  { command: "/providers", description: "Ver status dos provedores (Claude, Codex, Gemini)", category: "IA" },
  { command: "/models", description: "Listar modelos disponíveis por provedor", category: "IA" },
  { command: "/trocar auto", description: "Reativar roteamento automático Meta-Harness", category: "IA" },
  { command: "/agents", description: "Navegar e inspecionar subagentes com ↑/↓", category: "Agentes" },
  { command: "/usage", description: "Ver economia de tokens e alertas do Quota Guard", category: "Métricas" },
  { command: "/budget", description: "Definir cota/orçamento de tokens para a barra de % (ex: /budget 1m)", category: "Métricas" },
  { command: "/health", description: "Observabilidade, latência p50/p95 e Circuit Breakers", category: "Sistema" },
  { command: "/logs", description: "Exibir logs estruturados JSONL (com DLP) da sessão", category: "Sistema" },
  { command: "/trace", description: "Inspecionar traces (traceId/spans) de execução recentes", category: "Sistema" },
  { command: "/status", description: "Painel consolidado de saúde do Ultron (/doctor)", category: "Sistema" },
  { command: "/diff", description: "Visualizar alterações Git coloridas no repo", category: "Git" },
  { command: "/copy", description: "Copiar última resposta do Ultron para clipboard", category: "Utilitário" },
  { command: "/copy code", description: "Copiar apenas o último bloco de código", category: "Utilitário" },
  { command: "/open", description: "Abrir link ou pasta da última resposta no navegador/Explorer", category: "Utilitário" },
  { command: "/sound", description: "Ativar/desativar alerta sonoro ao concluir respostas", category: "Utilitário" },
  { command: "/paste", description: "Entrar no modo multi-linha para colar textos longos", category: "Utilitário" },
  { command: "/resume", description: "Retomar sessão anterior com seletor ↑/↓", category: "Sessão" },
  { command: "/shortcuts", description: "Mostrar guia completo de atalhos", category: "Ajuda" },
];

export interface MultilineInputController {
  stream: PassThrough & { isTTY?: boolean; setRawMode?: (mode: boolean) => unknown };
  expandPastedBlocks: (text: string) => string;
  clearPastedBlocks: () => void;
  setSuspended: (suspended: boolean) => void;
  dispose: () => void;
}

const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

/**
 * Wraps `process.stdin` to enable Git Bash / Windows Terminal native multi-line editing:
 * - Bracketed Paste Mode (`\x1b[?2004h`): multi-line pastes collapse into `[Pasted #1 · N linhas]`
 *   (Claude Code style) and expand back to full multi-line text on Enter without premature submit.
 * - `Shift+Enter` (`\x1b[13;2u` / `\x1b[27;2;13~`), `Alt+Enter` (`\x1b\r`), and `Ctrl+J` (`\n`)
 *   translate cleanly into `\` + Enter for instant `... ` multi-line continuation.
 */
export function createMultilineInputController(
  source: NodeJS.ReadableStream & { isTTY?: boolean; setRawMode?: (mode: boolean) => unknown } = stdin
): MultilineInputController {
  const pt = new PassThrough() as PassThrough & {
    isTTY?: boolean;
    setRawMode?: (mode: boolean) => unknown;
  };
  pt.isTTY = source.isTTY;
  if (typeof source.setRawMode === "function") {
    pt.setRawMode = (mode: boolean) => source.setRawMode!(mode);
  }

  const pastedBlocks = new Map<string, string>();
  let pasteSeq = 0;
  let inPaste = false;
  let pasteBuf = "";
  let suspended = false;

  const flushPaste = (raw: string): void => {
    const normalized = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const lines = normalized.split("\n");
    if (lines.length > 1 || normalized.length > 180) {
      pasteSeq++;
      const label =
        lines.length > 1
          ? `[Pasted #${pasteSeq} · ${lines.length} linhas]`
          : `[Pasted #${pasteSeq} · ${normalized.length} chars]`;
      pastedBlocks.set(label, normalized);
      pt.write(label, "utf8");
    } else {
      pt.write(normalized, "utf8");
    }
  };

  const transformNormalChunk = (chunkStr: string): string => {
    // Shift+Enter sequences: CSI u (`\x1b[13;2u`), xterm modifyOtherKeys (`\x1b[27;2;13~`),
    // and mintty/application keypad variants -> `\` + `\r` (continuation)
    let out = chunkStr
      .replace(/\x1b\[13;2u/g, "\\\r")
      .replace(/\x1b\[27;2;13~/g, "\\\r")
      .replace(/\x1b\[13;2~/g, "\\\r");

    // Standalone Ctrl+J (`\n` not part of `\r\n`) in TTY mode -> `\` + `\r`
    if (source.isTTY && out === "\n") {
      out = "\\\r";
    }
    return out;
  };

  const onData = (buf: Buffer | string): void => {
    if (suspended) return;
    let text = typeof buf === "string" ? buf : buf.toString("utf8");

    while (text.length > 0) {
      if (inPaste) {
        const endIdx = text.indexOf(PASTE_END);
        if (endIdx === -1) {
          pasteBuf += text;
          return;
        }
        pasteBuf += text.slice(0, endIdx);
        inPaste = false;
        flushPaste(pasteBuf);
        pasteBuf = "";
        text = text.slice(endIdx + PASTE_END.length);
      } else {
        const startIdx = text.indexOf(PASTE_START);
        if (startIdx === -1) {
          pt.write(transformNormalChunk(text), "utf8");
          return;
        }
        if (startIdx > 0) {
          pt.write(transformNormalChunk(text.slice(0, startIdx)), "utf8");
        }
        inPaste = true;
        pasteBuf = "";
        text = text.slice(startIdx + PASTE_START.length);
      }
    }
  };

  const onEnd = (): void => {
    pt.end();
  };

  if (stdout.isTTY) {
    // Enable Bracketed Paste (`?2004h`), xterm modifyOtherKeys level 1 (`>4;1m` for Git Bash mintty),
    // and Kitty keyboard disambiguate (`>1u` for Windows Terminal / modern terminals) so Shift+Enter is distinct from Enter.
    stdout.write("\x1b[?2004h\x1b[>4;1m\x1b[>1u");
  }
  source.on("data", onData);
  source.on("end", onEnd);

  return {
    stream: pt,
    expandPastedBlocks(inputText: string): string {
      let result = inputText;
      for (const [token, content] of pastedBlocks.entries()) {
        if (result.includes(token)) {
          result = result.split(token).join(content);
        }
      }
      return result;
    },
    clearPastedBlocks(): void {
      pastedBlocks.clear();
    },
    setSuspended(next: boolean): void {
      suspended = next;
    },
    dispose(): void {
      source.off("data", onData);
      source.off("end", onEnd);
      if (stdout.isTTY) {
        stdout.write("\x1b[<u\x1b[>4;0m\x1b[?2004l");
      }
    },
  };
}

const CODE_KEYWORDS = new Set([
  "const", "let", "var", "function", "return", "export", "import", "from", "default",
  "async", "await", "if", "else", "for", "while", "switch", "case", "break", "continue",
  "try", "catch", "finally", "throw", "new", "class", "extends", "interface", "type",
  "enum", "public", "private", "readonly", "true", "false", "null", "undefined",
  "def", "None", "True", "False", "self", "with", "as", "pass", "raise", "lambda",
  "SELECT", "FROM", "WHERE", "INSERT", "INTO", "UPDATE", "DELETE", "CREATE", "TABLE",
]);

/**
 * Lightweight zero-dependency ANSI syntax highlighter for fenced code blocks.
 */
export function highlightCodeLine(line: string, lang = ""): string {
  const cleanLang = lang.toLowerCase();
  const trimmed = line.trim();

  // Full-line comments
  if (
    trimmed.startsWith("//") ||
    trimmed.startsWith("--") ||
    ((cleanLang === "py" || cleanLang === "python" || cleanLang === "bash" || cleanLang === "sh" || cleanLang === "shell" || cleanLang === "yaml") &&
      trimmed.startsWith("#"))
  ) {
    return `${ANSI.dim}${ANSI.gray}${line}${ANSI.reset}`;
  }

  // JSON key-value highlighting
  if (cleanLang === "json") {
    return line
      .replace(/"([^"]+)"(\s*:)/g, `${ANSI.sky}"$1"${ANSI.reset}$2`)
      .replace(/:\s*"([^"]*)"/g, `: ${ANSI.green}"$1"${ANSI.reset}`)
      .replace(/:\s*(\d+(?:\.\d+)?|true|false|null)\b/g, `: ${ANSI.gold}$1${ANSI.reset}`);
  }

  // Tokenize strings, inline comments, numbers, and keywords cleanly
  const tokenRe = /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/\/.*$|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;
  return line.replace(tokenRe, (tok) => {
    if (tok.startsWith("//")) return `${ANSI.dim}${ANSI.gray}${tok}${ANSI.reset}`;
    if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith("`")) {
      return `${ANSI.green}${tok}${ANSI.reset}`;
    }
    if (/^\d/.test(tok)) return `${ANSI.gold}${tok}${ANSI.reset}`;
    if (CODE_KEYWORDS.has(tok)) return `${ANSI.purple}${tok}${ANSI.reset}`;
    return `${ANSI.white}${tok}${ANSI.reset}`;
  });
}

export const SLASH_COMMANDS_CATALOG: string[] = [
  "/shortcuts",
  "/help",
  "/mcp",
  "/mcp test",
  "/mcp sync",
  "/trocar auto",
  "/trocar claude",
  "/trocar codex",
  "/trocar gemini",
  "/modelo ",
  "/mode safe",
  "/mode assisted",
  "/mode autonomous",
  "/style auto",
  "/style direct",
  "/style conversational",
  "/plan",
  "/btw ",
  "/sessions",
  "/resume ",
  "/new",
  "/status",
  "/doctor",
  "/diff",
  "/copy",
  "/copy code",
  "/open",
  "/sound",
  "/sound on",
  "/sound off",
  "/sound test",
  "/menu",
  "/usage",
  "/budget ",
  "/quota",
  "/quota clear ",
  "/providers",
  "/models",
  "/agents",
  "/subagent ",
  "/spawn ",
  "/paste",
  "/handoff ",
  "/fork",
  "/revert",
  "/export ",
  "/workspace",
  "/add-dir ",
  "/demo",
  "/clear",
  "/exit",
];

/**
 * Creates a readline completer supporting `/slash` commands and `@file` workspace mentions.
 */
export function createTuiCompleter(workspaceDirs: string[]) {
  return (line: string): [string[], string] => {
    // 1. Slash command autocomplete
    if (line.startsWith("/")) {
      const hits = SLASH_COMMANDS_CATALOG.filter((cmd) => cmd.startsWith(line.toLowerCase()));
      return [hits.length > 0 ? hits : SLASH_COMMANDS_CATALOG, line];
    }

    // 2. @file mention autocomplete at end of line
    const atMatch = line.match(/@([a-zA-Z0-9_./\\-]*)$/);
    if (atMatch && workspaceDirs.length > 0) {
      const partial = atMatch[1].replace(/\\/g, "/");
      const lastSlash = partial.lastIndexOf("/");
      const dirPart = lastSlash >= 0 ? partial.slice(0, lastSlash + 1) : "";
      const basePart = lastSlash >= 0 ? partial.slice(lastSlash + 1) : partial;
      const root = workspaceDirs[0];
      const searchDir = path.resolve(root, dirPart || ".");
      try {
        if (fs.existsSync(searchDir) && fs.statSync(searchDir).isDirectory()) {
          const entries = fs.readdirSync(searchDir, { withFileTypes: true });
          const matches = entries
            .filter((e) => !e.name.startsWith(".") && e.name !== "node_modules" && e.name !== "dist")
            .filter((e) => e.name.toLowerCase().startsWith(basePart.toLowerCase()))
            .slice(0, 20)
            .map((e) => `@${dirPart}${e.name}${e.isDirectory() ? "/" : ""}`);
          return [matches, `@${partial}`];
        }
      } catch {
        // ignore fs errors during completion
      }
    }

    return [[], line];
  };
}

export function formatOsc8Link(label: string, url: string, style = `${ANSI.underline}${ANSI.sky}`): string {
  const safeUrl = url.trim();
  return `\x1b]8;;${safeUrl}\x1b\\${style}${label}${ANSI.reset}\x1b]8;;\x1b\\`;
}

export interface ExtractedLink {
  label: string;
  url: string;
}

/**
 * Extracts Markdown links `[label](url)` and bare `https://` / `file:///` URLs from a response.
 */
export function extractMarkdownLinks(markdown: string): ExtractedLink[] {
  const seen = new Set<string>();
  const out: ExtractedLink[] = [];

  const mdRe = /\[([^\]]+)\]\(([^)\s]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = mdRe.exec(markdown)) !== null) {
    const label = m[1].trim();
    const url = m[2].trim();
    if (!seen.has(url)) {
      seen.add(url);
      out.push({ label, url });
    }
  }

  const bareRe = /\b((?:https?|file):\/\/[^\s<>)"'`]+)/gi;
  while ((m = bareRe.exec(markdown)) !== null) {
    const url = m[1].replace(/[.,;:]+$/, "");
    if (!seen.has(url)) {
      seen.add(url);
      out.push({ label: url, url });
    }
  }

  return out;
}

function formatInlineMarkdown(text: string): string {
  let out = text;
  // 1. Links [label](url) MUST run BEFORE injecting ANSI `\x1b[...m` codes,
  // otherwise `[` inside `\x1b[1m` or `\x1b[38;2;...m` gets matched as part of `[label]`!
  out = out.replace(
    /\[([^\]\x1b]+)\]\(([^)\s]+)\)/g,
    (_m, label: string, url: string) =>
      `${formatOsc8Link(label, url)} ${ANSI.slate}→${ANSI.reset} ${formatOsc8Link(url, url, ANSI.dim)}`
  );
  // 2. Inline code `...`
  out = out.replace(/`([^`]+)`/g, (_m, code: string) => `${ANSI.sky}${code}${ANSI.reset}`);
  // 3. Bold **...**
  out = out.replace(/\*\*([^*]+)\*\*/g, (_m, bold: string) => `${ANSI.bold}${ANSI.white}${bold}${ANSI.reset}`);
  return out;
}

function renderMarkdownTable(tableLines: string[], maxWidth: number): string[] {
  const rows = tableLines
    .map((line) =>
      line
        .trim()
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map((c) => c.trim())
    )
    .filter((cells) => !cells.every((c) => /^:?-+:?$/.test(c)));

  if (rows.length === 0) return [];
  const colCount = Math.max(...rows.map((r) => r.length));
  const widths = new Array<number>(colCount).fill(3);
  for (const r of rows) {
    for (let i = 0; i < colCount; i++) {
      const cellLen = visibleLength(formatInlineMarkdown(r[i] ?? ""));
      widths[i] = Math.max(widths[i], cellLen);
    }
  }

  // Cap total table width to terminal width if needed
  const overhead = colCount * 3 + 1;
  const totalContent = widths.reduce((a, b) => a + b, 0);
  if (totalContent + overhead > maxWidth) {
    const scale = Math.max(0.35, (maxWidth - overhead) / Math.max(1, totalContent));
    for (let i = 0; i < colCount; i++) {
      widths[i] = Math.max(6, Math.floor(widths[i] * scale));
    }
  }

  const hLine = (left: string, mid: string, right: string) =>
    `  ${ANSI.slate}${left}${widths.map((w) => "─".repeat(w + 2)).join(mid)}${right}${ANSI.reset}`;

  const out: string[] = [hLine("┌", "┬", "┐")];
  rows.forEach((row, rIdx) => {
    // Wrap each formatted cell cleanly to its column width so wide cells never overflow the right border
    const wrappedCells = widths.map((w, i) => {
      const raw = row[i] ?? "";
      const styled =
        rIdx === 0 ? `${ANSI.bold}${ANSI.white}${raw}${ANSI.reset}` : formatInlineMarkdown(raw);
      return wrapText(styled, w).map((part) => {
        if (visibleLength(part) > w) {
          const plain = stripAnsi(part);
          return `${plain.slice(0, Math.max(1, w - 1))}…`;
        }
        return part;
      });
    });

    const rowHeight = Math.max(1, ...wrappedCells.map((c) => c.length));
    for (let lineIdx = 0; lineIdx < rowHeight; lineIdx++) {
      const cells = widths.map((w, i) => {
        const styled = wrappedCells[i][lineIdx] ?? "";
        const vis = visibleLength(styled);
        const pad = Math.max(0, w - vis);
        return ` ${styled}${" ".repeat(pad)} `;
      });
      out.push(`  ${ANSI.slate}│${ANSI.reset}${cells.join(`${ANSI.slate}│${ANSI.reset}`)}${ANSI.slate}│${ANSI.reset}`);
    }

    if (rIdx === 0 && rows.length > 1) {
      out.push(hLine("├", "┼", "┤"));
    }
  });
  out.push(hLine("└", "┴", "┘"));
  return out;
}

/**
 * Renders Markdown response text cleanly in Claude Code / Devin CLI style:
 * leading `● ` indicator, highlighted headings/bold/inline-code, left-barred code blocks,
 * and box-drawn Markdown tables (preserving easy copy-paste).
 */
export function renderMarkdownResponse(markdown: string): string {
  const maxWidth = getTermWidth() - 4;
  const rawLines = markdown.replace(/\r\n/g, "\n").split("\n");
  const rendered: string[] = [];

  let inCodeBlock = false;
  let codeLang = "";
  let i = 0;

  while (i < rawLines.length) {
    const line = rawLines[i];

    // Fenced code blocks
    const fenceMatch = line.trim().match(/^```([a-zA-Z0-9_+-]*)$/);
    if (fenceMatch) {
      if (!inCodeBlock) {
        inCodeBlock = true;
        codeLang = fenceMatch[1] || "code";
        rendered.push(`  ${ANSI.slate}┌─ ${ANSI.dim}${codeLang}${ANSI.reset}`);
      } else {
        inCodeBlock = false;
        codeLang = "";
        rendered.push(`  ${ANSI.slate}└─${ANSI.reset}`);
      }
      i++;
      continue;
    }

    if (inCodeBlock) {
      rendered.push(`  ${ANSI.slate}│${ANSI.reset} ${highlightCodeLine(line, codeLang)}`);
      i++;
      continue;
    }

    // Markdown table block
    if (line.trim().startsWith("|") && i + 1 < rawLines.length && rawLines[i + 1].trim().startsWith("|")) {
      const tableLines: string[] = [];
      while (i < rawLines.length && rawLines[i].trim().startsWith("|")) {
        tableLines.push(rawLines[i]);
        i++;
      }
      rendered.push(...renderMarkdownTable(tableLines, maxWidth));
      continue;
    }

    // Horizontal rule
    if (/^\s*([-*_]){3,}\s*$/.test(line)) {
      rendered.push(`  ${ANSI.slate}${"─".repeat(Math.min(60, maxWidth))}${ANSI.reset}`);
      i++;
      continue;
    }

    // Headings
    const hMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      const level = hMatch[1].length;
      const color = level === 1 ? ANSI.cyan : level === 2 ? ANSI.sky : ANSI.white;
      rendered.push(`  ${ANSI.bold}${color}${formatInlineMarkdown(hMatch[2])}${ANSI.reset}`);
      i++;
      continue;
    }

    // Blockquotes
    if (line.trim().startsWith("> ")) {
      const content = formatInlineMarkdown(line.trim().slice(2));
      for (const wLine of wrapText(content, maxWidth - 4)) {
        rendered.push(`  ${ANSI.slate}▎${ANSI.reset} ${ANSI.gray}${wLine}${ANSI.reset}`);
      }
      i++;
      continue;
    }

    // Checkbox task items `- [x]` / `- [ ]`
    const checkMatch = line.match(/^(\s*)[-*]\s+\[([ xX])\]\s+(.+)$/);
    if (checkMatch) {
      const indent = checkMatch[1];
      const checked = checkMatch[2].toLowerCase() === "x";
      const icon = checked ? `${ANSI.green}☑${ANSI.reset}` : `${ANSI.gray}☐${ANSI.reset}`;
      const content = formatInlineMarkdown(checkMatch[3]);
      const wrapped = wrapText(content, maxWidth - indent.length - 4);
      wrapped.forEach((wLine, idx) => {
        const prefix = idx === 0 ? `${indent}${icon} ` : `${indent}  `;
        rendered.push(`  ${prefix}${wLine}`);
      });
      i++;
      continue;
    }

    // Numbered lists `1. ...`
    const numMatch = line.match(/^(\s*)(\d+)\.\s+(.+)$/);
    if (numMatch) {
      const indent = numMatch[1];
      const num = numMatch[2];
      const content = formatInlineMarkdown(numMatch[3]);
      const wrapped = wrapText(content, maxWidth - indent.length - num.length - 4);
      wrapped.forEach((wLine, idx) => {
        const prefix =
          idx === 0
            ? `${indent}${ANSI.bold}${ANSI.cyan}${num}.${ANSI.reset} `
            : `${indent}${" ".repeat(num.length + 2)}`;
        rendered.push(`  ${prefix}${wLine}`);
      });
      i++;
      continue;
    }

    // Bullet lists
    const bulletMatch = line.match(/^(\s*)[-*]\s+(.+)$/);
    if (bulletMatch) {
      const indent = bulletMatch[1];
      const content = formatInlineMarkdown(bulletMatch[2]);
      const wrapped = wrapText(content, maxWidth - indent.length - 4);
      wrapped.forEach((wLine, idx) => {
        const prefix = idx === 0 ? `${indent}${ANSI.cyan}•${ANSI.reset} ` : `${indent}  `;
        rendered.push(`  ${prefix}${wLine}`);
      });
      i++;
      continue;
    }

    // Empty line
    if (line.trim() === "") {
      rendered.push("");
      i++;
      continue;
    }

    // Normal paragraph
    const formatted = formatInlineMarkdown(line);
    for (const wLine of wrapText(formatted, maxWidth)) {
      rendered.push(`  ${wLine}`);
    }
    i++;
  }

  // Attach Claude-style `●` bullet on the first non-empty line
  const firstIdx = rendered.findIndex((l) => l.trim().length > 0);
  if (firstIdx >= 0) {
    rendered[firstIdx] = `${ANSI.cyan}●${ANSI.reset} ${rendered[firstIdx].replace(/^ {2}/, "")}`;
  }

  return rendered.join("\n");
}

export interface LiveSpinner {
  update(label: string): void;
  logAbove(line: string): void;
  stop(finalLine?: string): void;
}

const SPINNER_FRAMES = ["✻", "✦", "✶", "✷", "✸", "✹"];

/**
 * Starts a Claude Code style animated live spinner with elapsed timer on a single TTY line.
 * Supports `logAbove(line)` to print live tool calls cleanly above the active spinner!
 */
export function startLiveSpinner(initialLabel: string): LiveSpinner {
  const startTime = Date.now();
  let label = initialLabel;
  let frame = 0;
  let stopped = false;

  if (!stdout.isTTY) {
    stdout.write(`  ${ANSI.cyan}✻${ANSI.reset} ${label}\n`);
    return {
      update(next: string) {
        label = next;
      },
      logAbove(line: string) {
        stdout.write(`${line}\n`);
      },
      stop(finalLine?: string) {
        if (finalLine) stdout.write(`${finalLine}\n`);
      },
    };
  }

  const renderTick = () => {
    if (stopped) return;
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    const glyph = SPINNER_FRAMES[frame % SPINNER_FRAMES.length];
    frame++;
    const line = `  ${ANSI.cyan}${glyph}${ANSI.reset} ${label} ${ANSI.dim}${elapsed}s${ANSI.reset}`;
    stdout.write(`\r\x1b[2K${line}`);
  };

  renderTick();
  const interval = setInterval(renderTick, 140);

  return {
    update(next: string) {
      label = next;
    },
    logAbove(line: string) {
      if (stopped) {
        stdout.write(`${line}\n`);
        return;
      }
      stdout.write(`\r\x1b[2K${line}\n`);
      renderTick();
    },
    stop(finalLine?: string) {
      if (stopped) return;
      stopped = true;
      clearInterval(interval);
      stdout.write("\r\x1b[2K");
      if (finalLine) {
        stdout.write(`${finalLine}\n`);
      }
    },
  };
}
