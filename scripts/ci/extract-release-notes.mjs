#!/usr/bin/env node
/**
 * Extracts the release notes section for a given version/tag (e.g. `v1.2.1` or `1.2.1`)
 * from CHANGELOG.md for automated GitHub Releases.
 */
import fs from "node:fs";
import path from "node:path";

const rawTag = process.argv[2] || process.env.GITHUB_REF_NAME || "";
const version = rawTag.replace(/^v/, "").trim();
if (!version) {
  console.error("Uso: node scripts/ci/extract-release-notes.mjs <vX.Y.Z>");
  process.exit(1);
}

const changelog = fs.readFileSync(path.resolve("CHANGELOG.md"), "utf8").replace(/\r\n/g, "\n");
const escaped = version.replace(/\./g, "\\.");
const headerRe = new RegExp(`^##\\s+\\[${escaped}\\][^\\n]*$`, "m");
const match = headerRe.exec(changelog);

if (!match) {
  console.log(`Release **v${version}** do Ultron.\n\nConsulte o \`CHANGELOG.md\` para detalhes completos.`);
  process.exit(0);
}

const startIdx = match.index + match[0].length;
const rest = changelog.slice(startIdx);
const nextHeader = rest.search(/^##\s+\[/m);
const body = (nextHeader >= 0 ? rest.slice(0, nextHeader) : rest)
  .replace(/^---\s*$/gm, "")
  .trim();

console.log(body || `Release **v${version}** do Ultron.`);
