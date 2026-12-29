import assert from "node:assert/strict";
import test from "node:test";
import {
  renderCard,
  renderMarkdownResponse,
  renderPromptHeader,
  renderWelcomeBanner,
  stripAnsi,
  visibleLength,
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
