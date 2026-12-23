import test from "node:test";
import assert from "node:assert/strict";
import { GuardrailsEngine } from "./guardrails.js";
import { TaskRouter } from "./router.js";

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
