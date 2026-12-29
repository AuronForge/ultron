import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { analyzePromptAmbiguity, resolveInteractionStyle } from "./ambiguity.js";
import { loadUltronConfig, saveUltronConfig } from "./config.js";
import { decideExecutionPlan } from "./pre-router.js";
import { GuardrailsEngine } from "./guardrails.js";
import { parseJudgeJsonScore, selectCrossModelJudge } from "./judge.js";
import { listAvailableModels, resolveModelForProvider } from "./models.js";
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
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
