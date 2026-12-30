#!/usr/bin/env node
/**
 * CI Gate: Validates Semantic Commits (Conventional Commits) and GitFlow branch naming.
 * Usage:
 *   node scripts/ci/check-commits.mjs [--base origin/develop] [--branch feature/foo]
 */
import { execFileSync } from "node:child_process";

const SEMANTIC_RE =
  /^(?:feat|fix|docs|refactor|test|chore|ci|style|perf|build)(?:\([a-zA-Z0-9_./-]+\))?!?:\s+.+|^(?:merge|release):\s+.+|^Merge (?:branch|pull request|remote-tracking branch)\b|^Merge [0-9a-f]{7,40} into [0-9a-f]{7,40}$/;

const ALLOWED_BRANCH_RE = /^(?:main|develop|(?:feature|fix|docs|release)\/[a-z0-9][a-z0-9._/-]*)$/;

const args = process.argv.slice(2);
const baseIdx = args.indexOf("--base");
const branchIdx = args.indexOf("--branch");
const baseRef = baseIdx >= 0 ? args[baseIdx + 1] : undefined;
const branchName =
  (branchIdx >= 0 ? args[branchIdx + 1] : undefined) ||
  process.env.GITHUB_HEAD_REF ||
  process.env.GITHUB_REF_NAME ||
  "";

let failed = false;

// 1. Validate branch name (skip for detached tags v*.*.*)
if (branchName && !/^v\d+\.\d+\.\d+/.test(branchName) && !/^\d+\/merge$/.test(branchName)) {
  if (!ALLOWED_BRANCH_RE.test(branchName)) {
    console.error(
      `[CI][ERROR] Nome de branch fora do padrão GitFlow: "${branchName}".\n` +
        `  Use: feature/<nome>, fix/<nome>, docs/<nome>, release/<versao>, develop ou main.`
    );
    failed = true;
  } else {
    console.log(`[CI][OK] Branch válida: ${branchName}`);
  }
}

// 2. Validate commit messages
let subjects = [];
try {
  const range = baseRef ? `${baseRef}..HEAD` : "-n 5";
  const gitArgs = baseRef ? ["log", range, "--pretty=format:%h %s"] : ["log", "-n", "5", "--pretty=format:%h %s"];
  const raw = execFileSync("git", gitArgs, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  if (raw) {
    subjects = raw.split(/\r?\n/).map((line) => {
      const space = line.indexOf(" ");
      return { hash: line.slice(0, space), subject: line.slice(space + 1).trim() };
    });
  }
} catch {
  console.log("[CI][INFO] Sem range anterior para validar commits (shallow clone ou commit inicial).");
}

for (const { hash, subject } of subjects) {
  if (!SEMANTIC_RE.test(subject)) {
    console.error(
      `[CI][ERROR] Commit "${hash}" fora do padrão Semantic Commits:\n  "${subject}"\n` +
        `  Esperado: feat|fix|docs|refactor|test|chore|ci|style|perf(escopo): descrição`
    );
    failed = true;
  }
}

if (!failed) {
  console.log(`[CI][OK] ${subjects.length} commit(s) verificado(s) em conformidade com Semantic Commits.`);
} else {
  process.exit(1);
}
