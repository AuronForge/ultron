#!/usr/bin/env node
/**
 * CI Gate: Zero-cost End-to-End Smoke Test for Ultron CLI + Python MCP Servers (JSON-RPC 2.0).
 * Runs in an isolated temporary project directory without touching repo state or external AI APIs.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const REPO_ROOT = process.cwd();
const CLI_BIN = path.join(REPO_ROOT, "packages", "cli", "dist", "bin.js");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ultron-e2e-"));

function runStep(label, args, cwd = tmpDir) {
  const res = spawnSync(process.execPath, [CLI_BIN, ...args], {
    cwd,
    encoding: "utf8",
    timeout: 30000,
    env: { ...process.env, PYTHONIOENCODING: "utf-8" },
  });
  if (res.status !== 0) {
    console.error(`[CI][E2E][FAIL] ${label}`);
    console.error("STDOUT:", res.stdout);
    console.error("STDERR:", res.stderr);
    throw new Error(`Smoke step failed: ${label}`);
  }
  console.log(`[CI][E2E][OK] ${label}`);
  return res.stdout ?? "";
}

try {
  // Seed a tiny sample file to test RAG indexing & search
  fs.writeFileSync(
    path.join(tmpDir, "sample.ts"),
    "export function calculateOrbitalScore(value: number): number { return value * 2; }\n",
    "utf8"
  );

  // 1. CLI help
  const helpOut = runStep("ultron --help", ["--help"]);
  if (!helpOut.includes("Ultron CLI")) {
    throw new Error("Saída inesperada em ultron --help");
  }

  // 2. Initialize local SQLite memory
  runStep("ultron init", ["init", "--name", "SmokeRepo", "--desc", "CI E2E verification"]);

  // 3. Generate project .mcp.json so MCP Hub discovers both Python MCP servers
  const mcpConfigJson = runStep("ultron mcp-config", ["mcp-config"]);
  fs.writeFileSync(path.join(tmpDir, ".mcp.json"), mcpConfigJson, "utf8");

  // 4. Hybrid RAG index & search
  runStep("ultron index", ["index"]);
  const ragOut = runStep("ultron rag", ["rag", "calculateOrbitalScore"]);
  if (!ragOut.includes("calculateOrbitalScore")) {
    throw new Error("RAG não retornou o símbolo indexado calculateOrbitalScore");
  }

  // 5. MCP Hub list & live JSON-RPC 2.0 probe of both Python MCP servers
  const listOut = runStep("ultron mcp list", ["mcp", "list"]);
  if (!listOut.includes("ultron-memory-rag") || !listOut.includes("ultron-meta-harness")) {
    throw new Error("ultron mcp list não detectou os 2 servidores MCP do Ultron");
  }
  const testOut = runStep("ultron mcp test", ["mcp", "test", "--json"]);
  const probes = JSON.parse(testOut);
  const memProbe = probes.find((p) => p.name === "ultron-memory-rag");
  const metaProbe = probes.find((p) => p.name === "ultron-meta-harness");
  if (!memProbe?.online || !metaProbe?.online) {
    throw new Error(`Servidores MCP offline no smoke test: ${testOut}`);
  }
  console.log(
    `[CI][E2E][OK] MCP JSON-RPC ao vivo: ultron-memory-rag (${memProbe.tools.length} tools), ultron-meta-harness (${metaProbe.tools.length} tools)`
  );
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
