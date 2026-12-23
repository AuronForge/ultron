import test from "node:test";
import assert from "node:assert/strict";
import { redactSecrets, isSensitiveFilePath } from "./dlp.js";
import { DEFAULT_GUARDRAIL_CONFIG } from "./types.js";

test("redactSecrets masks API keys, JWTs and secret assignments", () => {
  const sample = [
    "ANTHROPIC_API_KEY=sk-ant-abcdefghijklmnopqrstuvwxyz12345",
    "Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789",
    "PASSWORD=supersecretpassword123",
  ].join("\n");

  const result = redactSecrets(sample);
  assert.ok(result.redactionsCount >= 3);
  assert.ok(!result.sanitized.includes("sk-ant-"));
  assert.ok(!result.sanitized.includes("supersecretpassword123"));
  assert.ok(result.sanitized.includes("[REDACTED:"));
});

test("isSensitiveFilePath blocks .env and private key files", () => {
  assert.equal(isSensitiveFilePath(".env", DEFAULT_GUARDRAIL_CONFIG.sensitiveFilePatterns), true);
  assert.equal(isSensitiveFilePath("config/.env.production", DEFAULT_GUARDRAIL_CONFIG.sensitiveFilePatterns), true);
  assert.equal(isSensitiveFilePath("certs/server.pem", DEFAULT_GUARDRAIL_CONFIG.sensitiveFilePatterns), true);
  assert.equal(isSensitiveFilePath("src/index.ts", DEFAULT_GUARDRAIL_CONFIG.sensitiveFilePatterns), false);
});
