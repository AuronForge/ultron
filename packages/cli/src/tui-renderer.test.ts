import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import {
  ANSI,
  appendCliHistory,
  createMultilineInputController,
  createTuiCompleter,
  extractLastCodeBlock,
  extractMarkdownLinks,
  formatContextWindowMeter,
  formatGitNumstatSummary,
  formatTokenBudgetMeter,
  formatToolActivityLine,
  formatTurnFooter,
  highlightCodeLine,
  loadCliHistory,
  playCompletionSound,
  renderCard,
  renderColoredGitDiff,
  renderCostMeterBar,
  renderDevinModelsPanel,
  renderMarkdownResponse,
  renderPromptHeader,
  renderWelcomeBanner,
  SLASH_MENU_ITEMS,
  stripAnsi,
  visibleLength,
  wrapPromptBufferWithCursor,
  wrapText,
} from "./tui-renderer.js";

test("renderWelcomeBanner renders Orbital Core emblem, version, provider, and MCP summary", () => {
  const banner = stripAnsi(
    renderWelcomeBanner({
      version: "1.0.0",
      workspaceName: "Ultron",
      workspacePath: "D:\\workspace\\git\\projetos\\Ultron",
      branch: "feat/cli-layout",
      activeProvidersCount: 3,
      totalProvidersCount: 3,
      activeProvider: "claude",
      activeModel: "opus",
      autoRoute: true,
      autonomyMode: "assisted",
      planMode: false,
      mcpNames: ["minerva", "ultron-memory-rag", "ultron-meta-harness"],
    })
  );

  assert.ok(banner.includes("Ultron CLI v1.0.0"));
  assert.ok(banner.includes("CLAUDE (auto-route)"));
  assert.ok(banner.includes("feat/cli-layout"));
  assert.ok(banner.includes("3 ativo(s)"));
  assert.ok(banner.includes("minerva"));
});

test("renderCard aligns left and right borders cleanly with word-wrap", () => {
  const card = stripAnsi(
    renderCard("MCP HUB", [
      "Linha curta",
      "Uma linha bem longa para garantir que o algoritmo de word-wrap quebre corretamente sem estourar a borda direita do card no terminal.",
    ])
  );
  const lines = card.split("\n");
  assert.ok(lines[0].startsWith("╭─ MCP HUB "));
  assert.ok(lines[0].endsWith("╮"));
  const topLen = lines[0].length;
  for (const line of lines.slice(1, -1)) {
    assert.ok(line.startsWith("│ "));
    assert.ok(line.endsWith(" │"));
    assert.equal(line.length, topLen);
  }
  assert.ok(lines[lines.length - 1].startsWith("╰"));
  assert.ok(lines[lines.length - 1].endsWith("╯"));
});

test("renderMarkdownResponse formats Claude bullet, headings, lists, code blocks, and Unicode tables", () => {
  const md = [
    "### Resumo Técnico",
    "",
    "- **Cores:** `#00A6E2` e `#71D1F6`",
    "",
    "| Token | Valor |",
    "|---|---|",
    "| `--af-primary` | `#00A6E2` |",
    "",
    "```ts",
    "const ok = true;",
    "```",
  ].join("\n");

  const rendered = stripAnsi(renderMarkdownResponse(md));
  assert.ok(rendered.startsWith("● Resumo Técnico"));
  assert.ok(rendered.includes("• Cores: #00A6E2 e #71D1F6"));
  assert.ok(rendered.includes("┌"));
  assert.ok(rendered.includes("┘"));
  assert.ok(rendered.includes("--af-primary"));
  assert.ok(rendered.includes("┌─ ts"));
  assert.ok(rendered.includes("│ const ok = true;"));
});

test("renderPromptHeader and wrapText produce compact status strip and ANSI-aware widths", () => {
  const header = stripAnsi(
    renderPromptHeader({
      sessionId: "sess_123",
      autonomyMode: "assisted",
      planMode: false,
      interactionStyle: "auto",
      activeProvider: "claude",
      autoRoute: true,
      subagentsCount: 0,
      turnsCount: 2,
    })
  );
  assert.ok(header.includes("⏵⏵ assisted"));
  assert.ok(header.includes("provider: claude(auto)"));
  assert.ok(header.includes("sess: sess_123"));

  const wrapped = wrapText("um dois tres quatro cinco seis", 12);
  assert.ok(wrapped.length >= 2);
  assert.ok(wrapped.every((l) => visibleLength(l) <= 12));
});

test("renderMarkdownResponse highlights code syntax, checkboxes, numbered lists, and turn footer", () => {
  const md = [
    "- [x] Sincronizar Minerva",
    "- [ ] Publicar v1.1.0",
    "1. Primeiro passo",
    "2. Segundo passo",
    "",
    "```json",
    '{"theme": "orbital", "ok": true}',
    "```",
  ].join("\n");

  const raw = renderMarkdownResponse(md);
  const plain = stripAnsi(raw);
  assert.ok(plain.includes("☑ Sincronizar Minerva"));
  assert.ok(plain.includes("☐ Publicar v1.1.0"));
  assert.ok(plain.includes("1. Primeiro passo"));
  assert.ok(plain.includes("2. Segundo passo"));

  const highlighted = highlightCodeLine('const x = "ultron"; // ok', "ts");
  assert.ok(highlighted.includes("\x1b["));
  assert.equal(stripAnsi(highlighted), 'const x = "ultron"; // ok');

  const toolLine = stripAnsi(formatToolActivityLine("mcp__minerva__publish_artifact", "Design System"));
  assert.equal(toolLine.trim(), "● minerva · publish_artifact(Design System)");

  const footer = stripAnsi(
    formatTurnFooter({
      elapsedSec: "4.2",
      provider: "claude",
      model: "haiku",
      modelTier: "fast",
      effort: "low",
      inputChars: 400,
      outputChars: 200,
    })
  );
  assert.ok(footer.includes("~150 tokens"));
  assert.ok(footer.includes("economia Meta-Harness"));

  const completer = createTuiCompleter([process.cwd()]);
  const [slashHits] = completer("/mcp");
  assert.ok(slashHits.includes("/mcp test"));
  assert.ok(slashHits.includes("/mcp sync"));
});

test("renderMarkdownResponse wraps wide Markdown table cells without breaking right border alignment", () => {
  const md = [
    "| Provedor | Modelos / acesso | Status |",
    "|---|---|---|",
    "| Anthropic (Claude) | Fable 5.1, Opus 5.5, Sonnet 5.5, Haiku 5.5 — texto muito longo para testar quebra de coluna dentro da tabela | Conectado e ativo |",
  ].join("\n");

  const plainLines = stripAnsi(renderMarkdownResponse(md))
    .split("\n")
    .map((l) => l.replace(/^● /, "  "))
    .filter((l) => l.trim().length > 0);

  const topLen = plainLines[0].length;
  for (const line of plainLines) {
    assert.equal(line.length, topLen);
  }

  // Very wide 3-column table (300+ chars in cells) must NEVER exceed terminal width
  const hugeMd = [
    "| Etapa | Trabalho | Critério de aceite |",
    "|---|---|---|",
    "| 1. Distribuição | Gerar o `.tgz` da tag `v0.6.0` com `npm run build:lib` e `npm pack`. Fixar a versão no lockfile e disponibilizar o pacote por um endereço estável acessível ao CI e ao ambiente de deploy. Registrar capturas desktop, tablet e mobile da página atual. | Um checkout limpo roda `npm ci` e `npm run build` com Node 22, sem depender do checkout vizinho. |",
    "| 2. Tema e piloto | Importar `styles.css` uma vez, ativar `data-af-theme` e migrar os CTAs do hero para `Button` e `ActionGroup`. | Os CTAs mantêm os destinos, o foco visível e o comportamento em telas estreitas. |",
  ].join("\n");
  const hugeLines = stripAnsi(renderMarkdownResponse(hugeMd))
    .split("\n")
    .map((l) => l.replace(/^● /, "  "))
    .filter((l) => l.trim().length > 0);
  const maxAllowed = Math.min(120, Math.max(76, (process.stdout.columns ?? 100) - 2));
  const hugeTopLen = hugeLines[0].length;
  assert.ok(hugeTopLen <= maxAllowed, `table width ${hugeTopLen} exceeded terminal width ${maxAllowed}`);
  for (const line of hugeLines) {
    assert.equal(line.length, hugeTopLen);
  }
  // Multi-line data rows should have a clean divider between row 1 and row 2
  const dividerCount = hugeLines.filter((l) => l.includes("├") && l.includes("┼")).length;
  assert.ok(dividerCount >= 2);
});

test("appendCliHistory persists deduplicated prompts with DLP redaction and formatTurnFooter summarizes tools", () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "ultron-hist-"));
  try {
    appendCliHistory("primeiro prompt", tmpHome);
    appendCliHistory("api_key=sk-ant-api03-secretvalue1234567890", tmpHome);
    appendCliHistory("primeiro prompt", tmpHome);

    const loaded = loadCliHistory(tmpHome);
    assert.equal(loaded.length, 2);
    assert.equal(loaded[0], "primeiro prompt");
    assert.ok(!loaded[1].includes("secretvalue1234567890"));
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }

  const footer = stripAnsi(
    formatTurnFooter({
      elapsedSec: "9.4",
      provider: "claude",
      model: "sonnet",
      modelTier: "balanced",
      effort: "medium",
      inputChars: 800,
      outputChars: 400,
      toolsUsed: ["WebFetch", "mcp__minerva__publish_artifact", "mcp__minerva__list_projects"],
    })
  );
  assert.ok(footer.includes("3 tool(s) (WebFetch, minerva)"));
});

test("extractLastCodeBlock, renderColoredGitDiff, formatGitNumstatSummary, and SLASH_MENU_ITEMS work cleanly", () => {
  const md = "Texto\n```js\nconst a = 1;\n```\nMais texto\n```ts\nexport const b = 2;\n```";
  assert.equal(extractLastCodeBlock(md), "export const b = 2;");
  assert.equal(extractLastCodeBlock("sem blocos"), null);

  const diff = renderColoredGitDiff(
    "diff --git a/a.ts b/a.ts\n@@ -1,2 +1,2 @@\n-const x = 1;\n+const x = 2;"
  );
  assert.ok(diff.includes("\x1b["));
  assert.ok(stripAnsi(diff).includes("+const x = 2;"));
  assert.ok(stripAnsi(diff).includes("-const x = 1;"));

  const summary = stripAnsi(
    formatGitNumstatSummary("12\t3\tpackages/cli/src/tui.ts\n5\t1\tREADME.md") ?? ""
  );
  assert.ok(summary.includes("2 arquivo(s) alterado(s) (+17 / -4)"));
  assert.ok(summary.includes("packages/cli/src/tui.ts"));

  assert.ok(SLASH_MENU_ITEMS.some((i) => i.command === "/diff"));
  assert.ok(SLASH_MENU_ITEMS.some((i) => i.command === "/copy code"));
  assert.ok(SLASH_MENU_ITEMS.some((i) => i.command === "/status"));
  assert.ok(SLASH_MENU_ITEMS.some((i) => i.command === "/sound"));
  assert.equal(playCompletionSound("done", false), false);
});

test("createMultilineInputController handles Bracketed Paste and Shift+Enter / Alt+Enter / Ctrl+J", () => {
  const fakeIn = new PassThrough() as PassThrough & { isTTY?: boolean };
  fakeIn.isTTY = true;
  const ctrl = createMultilineInputController(fakeIn);
  const chunks: string[] = [];
  ctrl.stream.on("data", (d: Buffer) => chunks.push(d.toString("utf8")));

  try {
    // 1. Multi-line bracketed paste collapses to Claude-style badge and expands back
    fakeIn.write("Analise: \x1b[200~linha 1\nlinha 2\nlinha 3\x1b[201~");
    const out1 = chunks.join("");
    assert.ok(out1.includes("[Pasted #1 · 3 linhas]"));
    const expanded = ctrl.expandPastedBlocks(out1);
    assert.equal(expanded, "Analise: linha 1\nlinha 2\nlinha 3");

    // 2. Shift+Enter (CSI u and xterm modifyOtherKeys) + Ctrl+J translate to native `\n`
    chunks.length = 0;
    fakeIn.write("a\x1b[13;2ub\x1b[27;2;13~c");
    fakeIn.write("\n");
    assert.equal(chunks.join(""), "a\nb\nc\n");

    // 3. Unbracketed long burst paste (Windows ConHost/Git Bash without ?2004h) also collapses cleanly
    chunks.length = 0;
    const longPaste = "A".repeat(240);
    fakeIn.write(longPaste);
    const out3 = chunks.join("");
    assert.ok(out3.includes("[Pasted #2 · 240 chars]"));
    assert.equal(ctrl.expandPastedBlocks(out3), longPaste);
  } finally {
    ctrl.dispose();
  }
});

test("wrapPromptBufferWithCursor never touches rightmost column and tracks exact cursorRow across wrapped lines", () => {
  const longText = "Agora precisamos fazer o site institucional utilizar o AuronForge Design System. ".repeat(3).trim();
  const cols = 60;
  const promptLen = 2; // "> "

  // Cursor at end
  const endLayout = wrapPromptBufferWithCursor(promptLen, longText, longText.length, cols);
  assert.ok(endLayout.rows.length >= 4);
  // First row: promptLen + row[0].length <= cols - 1 (59), never hitting col 60 (avoids xenl)
  assert.ok(promptLen + endLayout.rows[0].length <= cols - 1);
  for (let r = 1; r < endLayout.rows.length; r++) {
    assert.ok(endLayout.rows[r].length <= cols - 1);
  }
  assert.equal(endLayout.cursorRow, endLayout.rows.length - 1);

  // Cursor at start (Home / Ctrl+A)
  const startLayout = wrapPromptBufferWithCursor(promptLen, longText, 0, cols);
  assert.equal(startLayout.cursorRow, 0);
  assert.equal(startLayout.cursorCol, promptLen);

  // Cursor in the middle of row 1
  const midIdx = (cols - 1 - promptLen) + 5;
  const midLayout = wrapPromptBufferWithCursor(promptLen, longText, midIdx, cols);
  assert.equal(midLayout.cursorRow, 1);
  assert.equal(midLayout.cursorCol, promptLen + 5);

  // Explicit multi-line input (`\n` from Shift+Enter) renders clean aligned rows with no backslashes
  const multi = "Linha 1:\n\nLinha 3";
  const multiLayout = wrapPromptBufferWithCursor(promptLen, multi, multi.length, cols);
  assert.deepEqual(multiLayout.rows, ["Linha 1:", "", "Linha 3"]);
  assert.equal(multiLayout.cursorRow, 2);
  assert.equal(multiLayout.cursorCol, promptLen + "Linha 3".length);
});

test("renderMarkdownResponse emits real OSC 8 hyperlinks and stripAnsi preserves visible width", () => {
  const md = "Veja [Abrir pasta](file:///D:/workspace/demo) e [Site](https://auronforge.dev)";
  const rendered = renderMarkdownResponse(md);
  assert.ok(rendered.includes("\x1b]8;;file:///D:/workspace/demo\x1b\\"));
  assert.ok(rendered.includes("\x1b]8;;https://auronforge.dev\x1b\\"));
  const plain = stripAnsi(rendered);
  assert.ok(plain.includes("Abrir pasta → file:///D:/workspace/demo"));
  assert.ok(!plain.includes("\x1b]8;;"));

  const links = extractMarkdownLinks(md);
  assert.equal(links.length, 2);
  assert.equal(links[0].url, "file:///D:/workspace/demo");
  assert.equal(links[1].url, "https://auronforge.dev");

  // Regression: bold + inline code + link on same line must never leak raw `1m` or `38;2;...m`
  const combo =
    "1. **Configuração única no Vite** ([vite.config.ts](file:///D:/demo/vite.config.ts)) via `marked`";
  const comboPlain = stripAnsi(renderMarkdownResponse(combo));
  assert.ok(!comboPlain.includes("1m"));
  assert.ok(!comboPlain.includes("38;2;"));
  assert.ok(comboPlain.includes("Configuração única no Vite"));
  assert.ok(comboPlain.includes("vite.config.ts → file:///D:/demo/vite.config.ts"));
});

test("renderDevinModelsPanel displays input/output pricing, colored cost bar, and comparison vs active model", () => {
  const barLow = stripAnsi(renderCostMeterBar(1, 60, 10));
  const barHigh = stripAnsi(renderCostMeterBar(60, 60, 10));
  assert.equal(barLow.length, 10);
  assert.equal(barHigh.length, 10);
  assert.ok(barLow.indexOf("●") < barHigh.indexOf("●"));

  const panel = stripAnsi(
    renderDevinModelsPanel(
      [
        {
          provider: "claude",
          displayName: "Claude (Anthropic)",
          configuredVia: ["CLI"],
          activeModel: "sonnet",
          models: [
            { id: "opus", label: "Opus", provider: "claude", tier: "flagship", recommendedFor: [], source: "catalog", pricing: { inputPer1M: 15, outputPer1M: 75 } },
            { id: "sonnet", label: "Sonnet", provider: "claude", tier: "balanced", recommendedFor: [], source: "catalog", isDefault: true, pricing: { inputPer1M: 3, outputPer1M: 15 } },
            { id: "haiku", label: "Haiku", provider: "claude", tier: "fast", recommendedFor: [], source: "catalog", pricing: { inputPer1M: 0.8, outputPer1M: 4 } },
          ],
        },
      ],
      "claude",
      "sonnet"
    )
  );

  assert.ok(panel.includes("★ selecionado"));
  assert.ok(panel.includes("$0.80 / $4"));
  assert.ok(panel.includes("$15 / $75"));
  assert.ok(panel.includes("mais barato"));
  assert.ok(panel.includes("mais caro"));
});

test("formatTokenBudgetMeter and renderPromptHeader render Devin-style right-aligned token budget %", () => {
  const lowRaw = formatTokenBudgetMeter(48_200, 500_000, 8);
  const lowPlain = stripAnsi(lowRaw);
  assert.ok(lowPlain.includes("48.2k/500k"));
  assert.ok(lowPlain.includes("10%"));
  assert.ok(lowRaw.includes(ANSI.green)); // green (<60%)

  const midRaw = formatTokenBudgetMeter(350_000, 500_000, 8);
  assert.ok(stripAnsi(midRaw).includes("70%"));
  assert.ok(midRaw.includes(ANSI.gold)); // gold (60–84%)

  const highRaw = formatTokenBudgetMeter(450_000, 500_000, 8);
  assert.ok(stripAnsi(highRaw).includes("90%"));
  assert.ok(highRaw.includes(ANSI.red)); // red (>=85%)

  const header = stripAnsi(
    renderPromptHeader({
      sessionId: "sess_1",
      autonomyMode: "assisted",
      planMode: false,
      interactionStyle: "auto",
      activeProvider: "claude",
      autoRoute: true,
      subagentsCount: 0,
      turnsCount: 2,
      meterMode: "budget",
      usedTokens: 48_200,
      tokenBudget: 500_000,
    })
  );
  const firstLine = header.split("\n")[0];
  assert.ok(firstLine.includes("assisted"));
  assert.ok(firstLine.includes("48.2k/500k 10%"));
  assert.ok(SLASH_MENU_ITEMS.some((i) => i.command === "/budget"));

  // Default meterMode is "context" when contextWindowTokens is provided
  const defaultHeader = stripAnsi(
    renderPromptHeader({
      sessionId: "sess_1",
      autonomyMode: "assisted",
      planMode: false,
      interactionStyle: "auto",
      activeProvider: "claude",
      autoRoute: true,
      subagentsCount: 0,
      turnsCount: 2,
      usedTokens: 48_200,
      tokenBudget: 500_000,
      contextUsedTokens: 18_400,
      contextWindowTokens: 200_000,
    })
  ).split("\n")[0];
  assert.ok(defaultHeader.includes("ctx 18.4k/200k 9%"));
  assert.ok(!defaultHeader.includes("48.2k/500k"));

  // Context window meter & dual mode ("both" and "context")
  const ctxFull = stripAnsi(formatContextWindowMeter(18_400, 200_000, 8));
  assert.ok(ctxFull.includes("ctx 18.4k/200k 9%"));

  const bothHeader = stripAnsi(
    renderPromptHeader({
      sessionId: "sess_1",
      autonomyMode: "assisted",
      planMode: false,
      interactionStyle: "auto",
      activeProvider: "claude",
      autoRoute: true,
      subagentsCount: 0,
      turnsCount: 2,
      meterMode: "both",
      usedTokens: 48_200,
      tokenBudget: 500_000,
      contextUsedTokens: 18_400,
      contextWindowTokens: 200_000,
    })
  ).split("\n")[0];
  assert.ok(bothHeader.includes("ctx 9%"));
  assert.ok(bothHeader.includes("48.2k/500k 10%"));

  const ctxOnlyHeader = stripAnsi(
    renderPromptHeader({
      sessionId: "sess_1",
      autonomyMode: "assisted",
      planMode: false,
      interactionStyle: "auto",
      activeProvider: "gemini",
      autoRoute: true,
      subagentsCount: 0,
      turnsCount: 2,
      meterMode: "context",
      contextUsedTokens: 100_000,
      contextWindowTokens: 1_000_000,
    })
  ).split("\n")[0];
  assert.ok(ctxOnlyHeader.includes("ctx 100k/1M 10%"));
});
