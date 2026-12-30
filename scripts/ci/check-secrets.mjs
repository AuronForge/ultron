#!/usr/bin/env node
/**
 * CI Gate: DLP Secret Scanner & Sensitive File Guard over all Git-tracked files.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const SENSITIVE_FILE_RE = /(?:^|\/)(?:\.env(?:\.[^/]+)?|id_rsa|id_ed25519|.*\.(?:pem|key|p12|pfx))$/i;

const SECRET_RULES = [
  { name: "Anthropic API Key", re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  { name: "OpenAI API Key", re: /\bsk-(?:proj-|live-)?[A-Za-z0-9_-]{24,}\b/g },
  { name: "Google API Key", re: /\bAIza[0-9A-Za-z_-]{30,}\b/g },
  { name: "GitHub Token", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/g },
  { name: "AWS Access Key", re: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: "Private Key Block", re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g },
];

const IGNORE_TEST_FILES_RE = /(?:\.test\.(?:ts|js)|tests\/.*test_.*\.py|dlp\.(?:ts|py)|check-secrets\.mjs)$/;
const BINARY_EXT_RE = /\.(?:png|jpg|jpeg|gif|ico|xlsx|sqlite|db|pdf|zip|woff2?)$/i;

const tracked = execFileSync("git", ["ls-files"], { encoding: "utf8" })
  .split(/\r?\n/)
  .map((f) => f.trim())
  .filter(Boolean);

const issues = [];

for (const relPath of tracked) {
  const norm = relPath.replace(/\\/g, "/");
  if (SENSITIVE_FILE_RE.test(norm) && !norm.endsWith(".env.example")) {
    issues.push(`Arquivo sensível rastreado no Git: ${norm}`);
    continue;
  }
  if (BINARY_EXT_RE.test(norm) || IGNORE_TEST_FILES_RE.test(norm)) {
    continue;
  }
  const abs = path.resolve(relPath);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
  const content = fs.readFileSync(abs, "utf8");
  for (const rule of SECRET_RULES) {
    rule.re.lastIndex = 0;
    if (rule.re.test(content)) {
      issues.push(`Possível segredo (${rule.name}) detectado em: ${norm}`);
    }
  }
}

if (issues.length > 0) {
  console.error("[CI][DLP][FAIL] Problemas de segurança encontrados:");
  for (const issue of issues) {
    console.error(`  - ${issue}`);
  }
  process.exit(1);
}

console.log(`[CI][DLP][OK] ${tracked.length} arquivo(s) rastreado(s) verificado(s) — zero segredos ou arquivos sensíveis.`);
