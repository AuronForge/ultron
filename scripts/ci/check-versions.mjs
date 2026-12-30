#!/usr/bin/env node
/**
 * CI Gate: Verifies SemVer synchronization across all 5 package.json files,
 * ensures internal `@ultron/*` workspace dependencies stay `"*"`,
 * validates CHANGELOG.md entry (`--strict-changelog`), and prevents version overlap
 * against already-published Git tags (`--check-bump`).
 */
import { execFileSync } from "node:child_process";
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
const checkBump = process.argv.includes("--check-bump");
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/;

function parseSemver(ver) {
  const m = SEMVER_RE.exec(ver.replace(/^v/, "").trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function compareSemver(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

const versions = new Map();
let failed = false;

for (const rel of PKG_FILES) {
  const pkg = JSON.parse(fs.readFileSync(path.resolve(rel), "utf8"));
  if (!SEMVER_RE.test(pkg.version ?? "")) {
    console.error(`[CI][VERSION][FAIL] Versão inválida em ${rel}: "${pkg.version}"`);
    failed = true;
  }
  versions.set(rel, pkg.version);

  // Guard internal @ultron/* dependencies against hardcoded stale versions (prevents npm ci E404)
  for (const [dep, range] of Object.entries(pkg.dependencies ?? {})) {
    if (dep.startsWith("@ultron/") && range !== "*") {
      console.error(
        `[CI][VERSION][FAIL] Dependência interna "${dep}" em ${rel} deve ser "*" (atual: "${range}").`
      );
      failed = true;
    }
  }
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
const currentTuple = parseSemver(currentVersion ?? "");
const changelog = fs.readFileSync(path.resolve("CHANGELOG.md"), "utf8");
const hasChangelogEntry = new RegExp(`^##\\s+\\[${currentVersion.replace(/\./g, "\\.")}\\]`, "m").test(changelog);

if (strictChangelog && !hasChangelogEntry) {
  console.error(
    `[CI][VERSION][FAIL] CHANGELOG.md não contém seção "## [${currentVersion}]" obrigatória para release/main.`
  );
  failed = true;
}

// Anti-overlap check against all published Git tags `v*.*.*`
let latestTag = null;
if (checkBump && currentTuple) {
  try {
    const rawTags = execFileSync("git", ["tag", "-l", "v*.*.*"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    const parsedTags = rawTags
      ? rawTags
          .split(/\r?\n/)
          .map((t) => ({ tag: t.trim(), tuple: parseSemver(t.trim()) }))
          .filter((item) => item.tuple !== null)
      : [];

    if (parsedTags.length > 0) {
      parsedTags.sort((a, b) => compareSemver(b.tuple, a.tuple));
      latestTag = parsedTags[0];

      const exactExists = parsedTags.some((t) => t.tag === `v${currentVersion}`);
      if (exactExists || compareSemver(currentTuple, latestTag.tuple) <= 0) {
        console.error(
          `[CI][VERSION][FAIL] Sobreposição de versão detectada!\n` +
            `  package.json atual: v${currentVersion}\n` +
            `  Última tag publicada: ${latestTag.tag}\n` +
            `  Atualize a versão (ex: v${latestTag.tuple[0]}.${latestTag.tuple[1]}.${latestTag.tuple[2] + 1} ou v${latestTag.tuple[0]}.${latestTag.tuple[1] + 1}.0) antes de seguir com a release.`
        );
        failed = true;
      }
    }
  } catch (err) {
    console.error(`[CI][VERSION][WARN] Não foi possível listar tags Git: ${err.message}`);
  }
}

if (failed) {
  process.exit(1);
}

console.log(
  `[CI][VERSION][OK] Todos os 5 workspaces sincronizados na versão v${currentVersion}` +
    (hasChangelogEntry ? " (presente no CHANGELOG.md)" : " (modo dev)") +
    (latestTag ? ` — superior à última tag publicada (${latestTag.tag}).` : ".")
);
