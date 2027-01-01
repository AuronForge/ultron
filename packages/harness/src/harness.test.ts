import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { analyzePromptAmbiguity, resolveInteractionStyle } from "./ambiguity.js";
import { loadUltronConfig, saveUltronConfig } from "./config.js";
import { decideExecutionPlan } from "./pre-router.js";
import { GuardrailsEngine } from "./guardrails.js";
import { parseJudgeJsonScore, selectCrossModelJudge } from "./judge.js";
import {
  addMcpServerToRegistry,
  callMcpServerTool,
  discoverMcpServers,
  parseCodexMcpToml,
  probeMcpServer,
  removeMcpServerFromRegistry,
  writeUnifiedMcpConfig,
} from "./mcp-hub.js";
import { listAvailableModels, resolveModelForProvider } from "./models.js";
import { buildCliInvocation, parseAgyStreamJsonLine, parseClaudeStreamJsonLine } from "./runner.js";
import {
  buildObservabilitySnapshot,
  formatPrometheusMetrics,
  logStructuredEvent,
  readRecentLogs,
  startTraceSpan,
} from "./observability.js";
import {
  CircuitBreakerRegistry,
  isTransientError,
  ProcessWatchdog,
  retryWithBackoff,
} from "./resilience.js";
import { resolveDagWaves } from "./orchestrator.js";
import { getProviderSetupGuides } from "./provider-setup.js";
import { TaskRouter } from "./router.js";

test("listAvailableModels only returns configured/installed providers", () => {
  const onlyClaudeAndGemini = listAvailableModels({
    detectedStatuses: [
      {
        provider: "claude",
        displayName: "Claude",
        cliName: "claude",
        installed: true,
        installHint: "",
        loginCommand: "",
      },
      {
        provider: "codex",
        displayName: "Codex",
        cliName: "codex",
        installed: false,
        installHint: "",
        loginCommand: "",
      },
      {
        provider: "gemini",
        displayName: "Gemini",
        cliName: "agy",
        installed: false,
        installHint: "",
        loginCommand: "",
      },
    ],
    env: { GEMINI_API_KEY: "test-key" },
  });

  const providers = onlyClaudeAndGemini.map((g) => g.provider);
  assert.deepEqual(providers, ["claude", "gemini"]);
});

test("resolveModelForProvider prefers explicit --model over env var", () => {
  const m1 = resolveModelForProvider("codex", "gpt-5.3-codex", undefined, {
    ULTRON_CODEX_MODEL: "o4-mini",
  });
  assert.equal(m1, "gpt-5.3-codex");

  const m2 = resolveModelForProvider("codex", undefined, undefined, {
    ULTRON_CODEX_MODEL: "o4-mini",
  });
  assert.equal(m2, "o4-mini");
});

test("TaskRouter routes architecture to claude, testing to codex, and large-context to gemini", () => {
  const router = new TaskRouter();

  const arch = router.route("Desenhar arquitetura de microservicos e filas");
  assert.equal(arch.category, "architecture");
  assert.equal(arch.primary.provider, "claude");

  const testing = router.route("Criar testes unitarios e de integracao");
  assert.equal(testing.category, "testing");
  assert.equal(testing.primary.provider, "codex");

  const large = router.route("Analisar logs grandes do monorepo inteiro");
  assert.equal(large.category, "large-context");
  assert.equal(large.primary.provider, "gemini");
});

test("TaskRouter respects excluded providers for fallback", () => {
  const router = new TaskRouter();
  const res = router.route("Refatorar modulo de autenticacao", {
    excludeProviders: ["claude"],
  });
  assert.notEqual(res.primary.provider, "claude");
});

test("GuardrailsEngine blocks hard-deny commands, sensitive files, and low-score merges", () => {
  const guard = new GuardrailsEngine({ autonomyMode: "assisted" });

  assert.equal(guard.checkCommand("git push --force origin main").allowed, false);
  assert.equal(guard.checkCommand("npm test").allowed, true);

  assert.equal(guard.checkFileWrite(".env").allowed, false);
  assert.equal(guard.checkFileWrite("src/other.ts", ["src/auth/"]).allowed, false);
  assert.equal(guard.checkFileWrite("src/auth/jwt.ts", ["src/auth/"]).allowed, true);

  assert.equal(guard.checkMerge(90, false).allowed, false);
  assert.equal(guard.checkMerge(70, true).allowed, false);
  assert.equal(guard.checkMerge(88, true).requiresApproval, true);
});

test("resolveDagWaves groups independent subtasks into parallel waves and detects cycles", () => {
  const waves = resolveDagWaves([
    { id: "a", title: "A", prompt: "A", mode: "read" },
    { id: "b", title: "B", prompt: "B", mode: "read" },
    { id: "c", title: "C", prompt: "C", mode: "write", dependsOn: ["a", "b"] },
  ]);

  assert.equal(waves.length, 2);
  assert.deepEqual(waves[0].map((s) => s.id), ["a", "b"]);
  assert.deepEqual(waves[1].map((s) => s.id), ["c"]);

  assert.throws(() =>
    resolveDagWaves([
      { id: "x", title: "X", prompt: "X", mode: "read", dependsOn: ["y"] },
      { id: "y", title: "Y", prompt: "Y", mode: "read", dependsOn: ["x"] },
    ])
  );
});

test("CrossModelJudge selects a different provider than author and parses JSON score", () => {
  const judge = selectCrossModelJudge("claude", ["claude", "gemini", "codex"]);
  assert.notEqual(judge, "claude");
  assert.equal(judge, "gemini");

  const parsed = parseJudgeJsonScore('```json\n{"score": 91, "summary": "Sólido e completo"}\n```');
  assert.equal(parsed?.score, 91);
  assert.equal(parsed?.summary, "Sólido e completo");
});

test("resolveDagWaves rejects unknown dependency IDs and handles multi-wave fan-in", () => {
  assert.throws(() =>
    resolveDagWaves([
      { id: "a", title: "A", prompt: "A", mode: "read", dependsOn: ["missing"] },
    ])
  );

  const waves = resolveDagWaves([
    { id: "w1a", title: "W1A", prompt: "A", mode: "read" },
    { id: "w1b", title: "W1B", prompt: "B", mode: "read" },
    { id: "w2", title: "W2", prompt: "C", mode: "read", dependsOn: ["w1a", "w1b"] },
    { id: "w3", title: "W3", prompt: "D", mode: "write", dependsOn: ["w2"] },
  ]);
  assert.equal(waves.length, 3);
  assert.deepEqual(waves[0].map((s) => s.id), ["w1a", "w1b"]);
  assert.deepEqual(waves[1].map((s) => s.id), ["w2"]);
  assert.deepEqual(waves[2].map((s) => s.id), ["w3"]);
});

test("getProviderSetupGuides masks env vars and reports required variables per provider", () => {
  const guides = getProviderSetupGuides({
    detectedStatuses: [
      {
        provider: "claude",
        displayName: "Claude",
        cliName: "claude",
        installed: true,
        installHint: "",
        loginCommand: "claude",
      },
    ],
    env: {
      OPENAI_API_KEY: "sk-openai-1234567890abcd",
    },
  });

  assert.equal(guides.length, 3);
  const claude = guides.find((g) => g.provider === "claude");
  const codex = guides.find((g) => g.provider === "codex");

  assert.equal(claude?.configured, true);
  assert.equal(claude?.supportsOAuth, true);
  assert.equal(claude?.envVars[0].name, "ANTHROPIC_API_KEY");
  assert.equal(claude?.envVars[0].isSet, false);

  assert.equal(codex?.configured, true);
  assert.equal(codex?.envVars[0].name, "OPENAI_API_KEY");
  assert.equal(codex?.envVars[0].isSet, true);
  assert.equal(codex?.envVars[0].maskedPreview, "sk-o...abcd");
});

test("saveUltronConfig and loadUltronConfig persist project interactionStyle", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ultron-cfg-"));
  try {
    saveUltronConfig({ interactionStyle: "auto", autonomyMode: "safe" }, { scope: "project", projectRoot: tmpDir });
    const loaded = loadUltronConfig(tmpDir);
    assert.equal(loaded.interactionStyle, "auto");
    assert.equal(loaded.autonomyMode, "safe");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("analyzePromptAmbiguity classifies vague creative requests as conversational and concrete technical prompts as direct", () => {
  const vague1 = analyzePromptAmbiguity("Crie uma mensagem de natal para a minha esposa");
  assert.equal(vague1.resolvedStyle, "conversational");
  assert.equal(vague1.ambiguous, true);

  const vague2 = analyzePromptAmbiguity("Preciso parabenizar um colega por seu aniversário, pode me ajudar?");
  assert.equal(vague2.resolvedStyle, "conversational");

  const vague3 = analyzePromptAmbiguity("Quero criar uma ferramenta de leitura de commits");
  assert.equal(vague3.resolvedStyle, "conversational");

  const direct1 = analyzePromptAmbiguity("Qual o comando git para desfazer o último commit mantendo as alterações?");
  assert.equal(direct1.resolvedStyle, "direct");
  assert.equal(direct1.ambiguous, false);

  const direct2 = analyzePromptAmbiguity("Crie um regex para validar placas Mercosul em TypeScript");
  assert.equal(direct2.resolvedStyle, "direct");

  const direct3 = analyzePromptAmbiguity(
    "Escreva um email formal para o diretor João cancelando a reunião de amanhã às 10h para email corporativo"
  );
  assert.equal(direct3.resolvedStyle, "direct");

  const resolvedAuto = resolveInteractionStyle("auto", "Crie uma mensagem de natal para a minha esposa");
  assert.equal(resolvedAuto.style, "conversational");
  assert.ok(resolvedAuto.analysis);

  const resolvedForced = resolveInteractionStyle("direct", "Crie uma mensagem de natal para a minha esposa");
  assert.equal(resolvedForced.style, "direct");
});

test("decideExecutionPlan selects provider, model tier, effort, and mode before execution", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ultron-plan-"));
  try {
    const shortQ = decideExecutionPlan({
      prompt: "O que é um MCP?",
      projectRoot: tmpDir,
      configuredStyle: "auto",
    });
    assert.equal(shortQ.effort, "low");
    assert.equal(shortQ.modelTier, "fast");
    assert.equal(shortQ.interactionStyle, "direct");
    assert.equal(shortQ.fallbackChain.length, 3);

    const archQ = decideExecutionPlan({
      prompt: "Planejar a arquitetura distribuída de microsserviços com alta escalabilidade",
      projectRoot: tmpDir,
      configuredStyle: "auto",
    });
    assert.equal(archQ.effort, "high");
    assert.equal(archQ.modelTier, "flagship");
    assert.equal(archQ.provider, "claude");
    assert.equal(archQ.model, "opus");

    const testQ = decideExecutionPlan({
      prompt: "Criar suite de testes unitários com cobertura para o módulo de auth",
      projectRoot: tmpDir,
      configuredStyle: "auto",
    });
    assert.equal(testQ.provider, "codex");
    assert.equal(testQ.effort, "medium");
    assert.equal(testQ.idleTimeoutMs, 420_000);
    assert.equal(testQ.maxTimeoutMs, 1_200_000);

    const phaseQ = decideExecutionPlan({
      prompt: "Vamos implementar a fase 2",
      projectRoot: tmpDir,
      configuredStyle: "auto",
    });
    assert.equal(phaseQ.idleTimeoutMs, 600_000);
    assert.equal(phaseQ.maxTimeoutMs, 1_800_000);

    const storybookQ = decideExecutionPlan({
      prompt: "Vamos usar typedoc e storybook, por favor!",
      projectRoot: tmpDir,
      configuredStyle: "auto",
    });
    assert.equal(storybookQ.effort, "medium");
    assert.equal(storybookQ.idleTimeoutMs, 420_000);

    const approvalQ = decideExecutionPlan({
      prompt: "De acordo!",
      projectRoot: tmpDir,
      configuredStyle: "auto",
      previousAssistantMessage:
        "Se estiver de acordo com esse desenho, já aplico a estrutura src/ -> dist/ + site/, o plugin local e o vite.config.ts no projeto.",
    });
    assert.notEqual(approvalQ.effort, "low");
    assert.ok(approvalQ.idleTimeoutMs >= 480_000);
    assert.ok(approvalQ.maxTimeoutMs >= 1_500_000);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("MCP Hub discovers stdio & HTTP/SSE servers across providers with proper precedence", () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "ultron-home-"));
  const tmpProj = fs.mkdtempSync(path.join(os.tmpdir(), "ultron-proj-"));
  try {
    // Codex TOML
    fs.mkdirSync(path.join(tmpHome, ".codex"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpHome, ".codex", "config.toml"),
      `[mcp_servers.codex-http]\nurl = "http://127.0.0.1:9001/mcp"\n\n[mcp_servers.shared-srv]\ncommand = "python"\nargs = ["-m", "from_codex"]\n`,
      "utf8"
    );

    // Antigravity mcp_config.json (with serverUrl)
    fs.mkdirSync(path.join(tmpHome, ".gemini", "antigravity"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpHome, ".gemini", "antigravity", "mcp_config.json"),
      JSON.stringify({
        mcpServers: {
          minerva: { serverUrl: "http://127.0.0.1:8787/sse" },
        },
      }),
      "utf8"
    );

    // Ultron global registry via helper
    addMcpServerToRegistry(tmpProj, {
      name: "shared-srv",
      url: "http://127.0.0.1:7777/mcp",
      scope: "global",
      homeDir: tmpHome,
    });

    // Project .mcp.json
    fs.writeFileSync(
      path.join(tmpProj, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          "ultron-memory-rag": { command: "python", args: ["-m", "ultron_memory.mcp_server"] },
        },
      }),
      "utf8"
    );

    const discovered = discoverMcpServers(tmpProj, { homeDir: tmpHome });
    const byName = new Map(discovered.map((s) => [s.name, s]));

    assert.equal(byName.get("codex-http")?.transport, "http");
    assert.equal(byName.get("minerva")?.transport, "sse");
    assert.equal(byName.get("minerva")?.source, "antigravity");
    // Ultron global overrides Codex for shared-srv
    assert.equal(byName.get("shared-srv")?.source, "ultron-global");
    assert.equal(byName.get("shared-srv")?.transport, "http");
    assert.equal(byName.get("ultron-memory-rag")?.transport, "stdio");

    // Unified config written
    const unified = writeUnifiedMcpConfig(tmpProj, { homeDir: tmpHome });
    assert.ok(fs.existsSync(unified.configPath));
    const parsedUnified = JSON.parse(fs.readFileSync(unified.configPath, "utf8"));
    assert.equal(parsedUnified.mcpServers.minerva.type, "sse");
    assert.equal(parsedUnified.mcpServers.minerva.url, "http://127.0.0.1:8787/sse");

    // Removal from registry
    const rm = removeMcpServerFromRegistry(tmpProj, "shared-srv", "global", tmpHome);
    assert.equal(rm.removed, true);

    // Direct TOML parser check
    const tomlParsed = parseCodexMcpToml(
      `[mcp_servers.alpha]\ncommand = "node"\nargs = ["server.js", "--port", "3000"]\n`,
      "config.toml"
    );
    assert.equal(tomlParsed.length, 1);
    assert.deepEqual(tomlParsed[0].args, ["server.js", "--port", "3000"]);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
    fs.rmSync(tmpProj, { recursive: true, force: true });
  }
});

test("MCP Hub probes and invokes tools on an already-running HTTP MCP server", async () => {
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const msg = JSON.parse(body || "{}");
      res.setHeader("Content-Type", "application/json");
      res.setHeader("Mcp-Session-Id", "sess-test-1");
      if (msg.method === "initialize") {
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              protocolVersion: "2024-11-05",
              serverInfo: { name: "mock-minerva", version: "1.0.0" },
              capabilities: { tools: {} },
            },
          })
        );
      } else if (msg.method === "tools/list") {
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              tools: [{ name: "ping_minerva", description: "Health check tool" }],
            },
          })
        );
      } else if (msg.method === "tools/call") {
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: { content: [{ type: "text", text: `pong:${msg.params?.arguments?.who ?? ""}` }] },
          })
        );
      } else {
        res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id ?? null, result: {} }));
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  try {
    const entry = {
      name: "mock-minerva",
      transport: "http" as const,
      source: "ultron-global" as const,
      sourcePath: "test",
      enabled: true,
      url: `http://127.0.0.1:${port}/mcp`,
    };
    const probe = await probeMcpServer(entry, process.cwd(), 4000);
    assert.equal(probe.online, true);
    assert.equal(probe.serverInfo?.name, "mock-minerva");
    assert.equal(probe.tools.length, 1);
    assert.equal(probe.tools[0].name, "ping_minerva");

    const callRes = (await callMcpServerTool(
      entry,
      "ping_minerva",
      { who: "ultron" },
      process.cwd(),
      4000
    )) as { content: Array<{ text: string }> };
    assert.equal(callRes.content[0].text, "pong:ultron");
  } finally {
    server.close();
  }
});

test("buildCliInvocation maps autonomyMode to provider permission flags for Claude, Codex, and Gemini", () => {
  const claudeStatus = {
    provider: "claude" as const,
    displayName: "Claude",
    cliName: "claude",
    installed: true,
    resolvedPath: "C:\\claude.cmd",
    installHint: "",
    loginCommand: "",
  };
  const codexStatus = {
    provider: "codex" as const,
    displayName: "Codex",
    cliName: "codex",
    installed: true,
    resolvedPath: "C:\\codex.cmd",
    installHint: "",
    loginCommand: "",
  };
  const agyStatus = {
    provider: "gemini" as const,
    displayName: "Gemini",
    cliName: "agy",
    installed: true,
    resolvedPath: "C:\\agy.exe",
    installHint: "",
    loginCommand: "",
  };

  // Assisted (default): allows WebFetch + explicit mcp__<server>__* rules in Claude, --skip-git-repo-check + --approve-for-me in Codex, --mode auto in Agy
  const claudeAssisted = buildCliInvocation(
    claudeStatus,
    "hi",
    "haiku",
    "low",
    "hub.json",
    "assisted",
    ["minerva", "ultron-memory-rag"]
  );
  assert.ok(claudeAssisted.args.includes("--permission-mode"));
  assert.ok(claudeAssisted.args.includes("auto"));
  assert.ok(claudeAssisted.args.includes("--allowedTools"));
  assert.ok(
    claudeAssisted.args.some(
      (a) =>
        a.includes("WebFetch") &&
        a.includes("mcp__minerva__*") &&
        a.includes("mcp__ultron-memory-rag__*") &&
        !a.includes(",mcp__*")
    )
  );
  assert.ok(claudeAssisted.args.includes("--mcp-config"));

  const codexAssisted = buildCliInvocation(codexStatus, "hi", "gpt-6.2-sol", "low", undefined, "assisted");
  assert.ok(codexAssisted.args.includes("--skip-git-repo-check"));
  assert.ok(codexAssisted.args.includes("--approve-for-me"));

  const agyAssisted = buildCliInvocation(
    agyStatus,
    "hi",
    "gemini-4-hydrogen-low",
    "low",
    undefined,
    "assisted",
    ["minerva", "ultron-memory-rag"]
  );
  assert.ok(agyAssisted.args.includes("--mode"));
  assert.ok(agyAssisted.args.includes("auto"));
  assert.ok(agyAssisted.args.includes("--settings"));
  assert.ok(
    agyAssisted.args.some(
      (a) =>
        a.includes("write_file(*)") &&
        a.includes("edit_file(*)") &&
        a.includes("mcp(minerva/*)") &&
        a.includes("mcp(ultron-memory-rag/*)")
    )
  );

  // Safe: read-only
  const claudeSafe = buildCliInvocation(claudeStatus, "hi", "haiku", "low", undefined, "safe");
  assert.ok(!claudeSafe.args.includes("--permission-mode"));
  assert.ok(claudeSafe.args.includes("--allowedTools"));

  const codexSafe = buildCliInvocation(codexStatus, "hi", undefined, undefined, undefined, "safe");
  assert.ok(codexSafe.args.includes("--sandbox"));
  assert.ok(codexSafe.args.includes("read-only"));

  const agySafe = buildCliInvocation(agyStatus, "hi", undefined, undefined, undefined, "safe");
  assert.ok(agySafe.args.includes("plan"));

  // Autonomous: full bypass
  const claudeAuto = buildCliInvocation(claudeStatus, "hi", "sonnet", "medium", undefined, "autonomous");
  assert.ok(claudeAuto.args.includes("bypassPermissions"));

  const codexAuto = buildCliInvocation(codexStatus, "hi", undefined, undefined, undefined, "autonomous");
  assert.ok(codexAuto.args.includes("--dangerously-bypass-approvals-and-sandbox"));

  const agyAuto = buildCliInvocation(agyStatus, "hi", undefined, undefined, undefined, "autonomous");
  assert.ok(agyAuto.args.includes("--dangerously-skip-permissions"));
});

test("parseClaudeStreamJsonLine extracts live tool_use events and final result text", () => {
  const toolLine = JSON.stringify({
    type: "assistant",
    message: {
      content: [
        { type: "tool_use", name: "WebFetch", input: { url: "https://auronforge-ai-hub-site.vercel.app/" } },
        { type: "tool_use", name: "mcp__minerva__publish_artifact", input: { title: "AuronForge DS" } },
      ],
    },
  });
  const parsedTool = parseClaudeStreamJsonLine(toolLine);
  assert.equal(parsedTool.toolUses.length, 2);
  assert.equal(parsedTool.toolUses[0].toolName, "WebFetch");
  assert.equal(parsedTool.toolUses[0].detail, "https://auronforge-ai-hub-site.vercel.app/");
  assert.equal(parsedTool.toolUses[1].toolName, "mcp__minerva__publish_artifact");
  assert.equal(parsedTool.toolUses[1].detail, "AuronForge DS");

  const resultLine = JSON.stringify({ type: "result", result: "Artefato publicado com sucesso!" });
  const parsedResult = parseClaudeStreamJsonLine(resultLine);
  assert.equal(parsedResult.finalResult, "Artefato publicado com sucesso!");

  const agyStep = JSON.stringify({
    event: "step_update",
    step_update: {
      step_index: 2,
      state: "ACTIVE",
      step_type: "tool",
      tool_name: "read_file",
      tool_info: {
        name: "read_file",
        parameters: { Path: "D:\\workspace\\git\\projetos\\Ultron\\package.json" },
      },
    },
  });
  const parsedAgyStep = parseAgyStreamJsonLine(agyStep);
  assert.equal(parsedAgyStep.toolUses.length, 1);
  assert.equal(parsedAgyStep.toolUses[0].toolName, "read_file");
  assert.equal(parsedAgyStep.toolUses[0].detail, "D:\\workspace\\git\\projetos\\Ultron\\package.json");

  const agyCmdStep = JSON.stringify({
    event: "step_update",
    step_update: {
      step_index: 3,
      state: "ACTIVE",
      step_type: "tool",
      tool_name: "run_command",
      tool_info: {
        name: "run_command",
        parameters: { CommandLine: "npm run build" },
      },
    },
  });
  const parsedAgyCmd = parseAgyStreamJsonLine(agyCmdStep);
  assert.equal(parsedAgyCmd.toolUses[0].toolName, "run_command");
  assert.equal(parsedAgyCmd.toolUses[0].detail, "npm run build");

  const agyRes = JSON.stringify({ event: "result", result: { status: "SUCCESS", response: "Migração Vite concluída!" } });
  assert.equal(parseAgyStreamJsonLine(agyRes).finalResult, "Migração Vite concluída!");
});

test("Observability: JSONL logger with DLP redaction, trace spans, p50/p95 metrics, and Prometheus format", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ultron-obs-"));
  try {
    logStructuredEvent(tmpDir, {
      level: "warn",
      component: "runner",
      event: "secret_test",
      message: "Falha com token sk-ant-api03-supersecret1234567890",
      attrs: { apiKey: "sk-proj-anothersecret9876543210" },
    });
    const logs = readRecentLogs(tmpDir, { limit: 5 });
    assert.equal(logs.length, 1);
    assert.ok(!logs[0].message.includes("supersecret1234567890"));
    assert.ok(!JSON.stringify(logs[0].attrs).includes("anothersecret9876543210"));

    const rootSpan = startTraceSpan(tmpDir, {
      name: "tui.turn",
      component: "tui",
      provider: "claude",
      model: "sonnet",
    });
    const childSpan = startTraceSpan(tmpDir, {
      name: "provider.run.claude",
      component: "runner",
      traceId: rootSpan.traceId,
      parentSpanId: rootSpan.spanId,
      provider: "claude",
      model: "sonnet",
    });
    childSpan.end("ok", { attrs: { usageTokens: 420 } });
    rootSpan.end("ok");

    const snap = buildObservabilitySnapshot(tmpDir, [], 0);
    assert.equal(snap.totals.spans, 2);
    assert.equal(snap.totals.ok, 2);
    assert.equal(snap.byProvider.length, 1);
    assert.equal(snap.byProvider[0].provider, "claude");
    assert.equal(snap.recentTraces.length, 1);
    assert.equal(snap.recentTraces[0].spanCount, 2);

    const prom = formatPrometheusMetrics(snap);
    assert.ok(prom.includes('ultron_spans_total{status="ok"} 2'));
    assert.ok(prom.includes('ultron_provider_latency_p50_ms{provider="claude"}'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Resilience: CircuitBreakerRegistry transitions, transient backoff retry, and ProcessWatchdog cleanup", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ultron-res-"));
  try {
    const cb = new CircuitBreakerRegistry(tmpDir, { failureThreshold: 2, cooldownMs: 5_000 });
    const t0 = 1_000_000;
    assert.equal(cb.canExecute("provider:codex", t0).allowed, true);

    cb.recordFailure("provider:codex", "ECONNRESET", { nowMs: t0 });
    assert.equal(cb.canExecute("provider:codex", t0 + 100).state, "CLOSED");

    cb.recordFailure("provider:codex", "ECONNRESET", { nowMs: t0 + 200 });
    const blocked = cb.canExecute("provider:codex", t0 + 500);
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.state, "OPEN");

    // After cooldown expires -> HALF_OPEN probe allowed -> success closes circuit
    const halfOpen = cb.canExecute("provider:codex", t0 + 6_000);
    assert.equal(halfOpen.allowed, true);
    assert.equal(halfOpen.state, "HALF_OPEN");
    cb.recordSuccess("provider:codex", t0 + 6_100);
    assert.equal(cb.canExecute("provider:codex", t0 + 6_200).state, "CLOSED");

    // Transient vs permanent error classification + retryWithBackoff
    assert.equal(isTransientError("connect ECONNRESET 127.0.0.1"), true);
    assert.equal(isTransientError("HTTP 503 Service Unavailable"), true);
    assert.equal(isTransientError("You've hit your weekly limit"), false);
    assert.equal(isTransientError("401 Unauthorized"), false);

    let attempts = 0;
    const val = await retryWithBackoff(
      async () => {
        attempts++;
        if (attempts < 2) throw new Error("socket hang up");
        return "recovered";
      },
      { maxAttempts: 3, baseDelayMs: 15, maxDelayMs: 40 }
    );
    assert.equal(val, "recovered");
    assert.equal(attempts, 2);

    // Watchdog temp file cleanup
    const watchdog = new ProcessWatchdog();
    const tmpFile = path.join(tmpDir, "orphan.tmp");
    fs.writeFileSync(tmpFile, "temp", "utf8");
    watchdog.registerTempFile(tmpFile);
    const cleaned = watchdog.cleanupAll();
    assert.equal(cleaned.removedTempFiles, 1);
    assert.equal(fs.existsSync(tmpFile), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
