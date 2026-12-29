#!/usr/bin/env node
/**
 * CI Gate: Verifies SemVer synchronization across all 5 package.json files and CHANGELOG.md.
 * Pass `--strict-changelog` on release/* and main branches.
 */
import fs from "node:fs";
import path from "node:path";

const PKG_FILES = [
  "package.json",
  "packages/shared/package.json",
  "packages/harness/package.json",
  "packages/cli/package.json",
  "apps/dashboard/package.json",
];

const strictChangelog = process.argv.includes("--strict-changelog");
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

const versions = new Map();
let failed = false;

for (const rel of PKG_FILES) {
  const pkg = JSON.parse(fs.readFileSync(path.resolve(rel), "utf8"));
  if (!SEMVER_RE.test(pkg.version ?? "")) {
    console.error(`[CI][VERSION][FAIL] Versão inválida em ${rel}: "${pkg.version}"`);
    failed = true;
  }
  versions.set(rel, pkg.version);
}

const uniqueVersions = new Set(versions.values());
if (uniqueVersions.size !== 1) {
  console.error("[CI][VERSION][FAIL] Versões divergentes entre os workspaces:");
  for (const [file, ver] of versions.entries()) {
    console.error(`  - ${file}: ${ver}`);
  }
  failed = true;
}

const currentVersion = versions.get("package.json");
const changelog = fs.readFileSync(path.resolve("CHANGELOG.md"), "utf8");
const hasChangelogEntry = new RegExp(`^##\\s+\\[${currentVersion.replace(/\./g, "\\.")}\\]`, "m").test(changelog);

if (strictChangelog && !hasChangelogEntry) {
  console.error(
    `[CI][VERSION][FAIL] CHANGELOG.md não contém seção "## [${currentVersion}]" obrigatória para release/main.`
  );
  failed = true;
}

if (failed) {
  process.exit(1);
}

console.log(
  `[CI][VERSION][OK] Todos os 5 workspaces sincronizados na versão v${currentVersion}` +
    (hasChangelogEntry ? " (presente no CHANGELOG.md)." : " (modo dev — CHANGELOG opcional).")
);
