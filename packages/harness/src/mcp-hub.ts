import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { logStructuredEvent, startTraceSpan } from "./observability.js";
import { CircuitBreakerRegistry, retryWithBackoff } from "./resilience.js";

export type McpTransport = "stdio" | "http" | "sse";

export type McpConfigSource =
  | "project"
  | "ultron-global"
  | "claude"
  | "codex"
  | "gemini"
  | "antigravity";

export interface McpServerEntry {
  name: string;
  transport: McpTransport;
  source: McpConfigSource;
  sourcePath: string;
  enabled: boolean;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
}

export interface McpToolInfo {
  name: string;
  description?: string;
}

export interface McpProbeResult {
  name: string;
  transport: McpTransport;
  source: McpConfigSource;
  online: boolean;
  latencyMs: number;
  serverInfo?: { name?: string; version?: string };
  tools: McpToolInfo[];
  error?: string;
}

export interface McpDiscoverOptions {
  homeDir?: string;
  includeDisabled?: boolean;
}

function readJsonSafe(filePath: string): Record<string, unknown> | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function writeJsonPretty(filePath: string, data: Record<string, unknown>): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + "\n", "utf8");
}

function toStringRecord(val: unknown): Record<string, string> | undefined {
  if (!val || typeof val !== "object" || Array.isArray(val)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    if (v !== undefined && v !== null) {
      out[k] = String(v);
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeServerSpec(
  name: string,
  raw: Record<string, unknown>,
  source: McpConfigSource,
  sourcePath: string
): McpServerEntry | null {
  const disabled = raw.disabled === true || raw.enabled === false;
  const rawUrl =
    typeof raw.url === "string"
      ? raw.url
      : typeof raw.serverUrl === "string"
        ? raw.serverUrl
        : typeof raw.httpUrl === "string"
          ? raw.httpUrl
          : undefined;

  if (rawUrl && rawUrl.trim().length > 0) {
    const cleanUrl = rawUrl.trim();
    const rawType = typeof raw.type === "string" ? raw.type.toLowerCase() : "";
    const transport: McpTransport =
      rawType === "sse" || /\/sse(?:\?|$)/i.test(cleanUrl) ? "sse" : "http";
    return {
      name,
      transport,
      source,
      sourcePath,
      enabled: !disabled,
      url: cleanUrl,
      headers: toStringRecord(raw.headers ?? raw.http_headers),
    };
  }

  if (typeof raw.command === "string" && raw.command.trim().length > 0) {
    const args = Array.isArray(raw.args) ? raw.args.map((a) => String(a)) : [];
    return {
      name,
      transport: "stdio",
      source,
      sourcePath,
      enabled: !disabled,
      command: raw.command.trim(),
      args,
      env: toStringRecord(raw.env),
    };
  }

  return null;
}

function extractMcpServersMap(
  obj: Record<string, unknown> | null,
  source: McpConfigSource,
  sourcePath: string
): McpServerEntry[] {
  if (!obj) return [];
  const rawMap = obj.mcpServers;
  if (!rawMap || typeof rawMap !== "object" || Array.isArray(rawMap)) return [];
  const out: McpServerEntry[] = [];
  for (const [name, spec] of Object.entries(rawMap as Record<string, unknown>)) {
    if (!spec || typeof spec !== "object" || Array.isArray(spec)) continue;
    const entry = normalizeServerSpec(name, spec as Record<string, unknown>, source, sourcePath);
    if (entry) out.push(entry);
  }
  return out;
}

function parseTomlStringValue(raw: string): string {
  const t = raw.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  return t;
}

function parseTomlStringArray(raw: string): string[] {
  const inner = raw.trim().replace(/^\[/, "").replace(/\]$/, "").trim();
  if (!inner) return [];
  const items: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let escape = false;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (escape) {
      current += ch;
      escape = false;
      continue;
    }
    if (ch === "\\" && quote === '"') {
      escape = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ",") {
      if (current.trim().length > 0) items.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim().length > 0) items.push(current.trim());
  return items;
}

/**
 * Lightweight zero-dependency parser for `[mcp_servers.<name>]` tables in `~/.codex/config.toml`.
 */
export function parseCodexMcpToml(content: string, sourcePath: string): McpServerEntry[] {
  const rawServers: Record<string, Record<string, unknown>> = {};
  let currentServer: string | null = null;
  let currentSubtable: "env" | "http_headers" | null = null;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;

    const sectionMatch = line.match(/^\[([^\]]+)\]$/);
    if (sectionMatch) {
      const header = sectionMatch[1].trim();
      const parts = header.split(".").map((p) => p.trim().replace(/^["']|["']$/g, ""));
      if (parts[0] === "mcp_servers" && parts[1]) {
        currentServer = parts[1];
        rawServers[currentServer] = rawServers[currentServer] ?? {};
        if (parts[2] === "env" || parts[2] === "http_headers") {
          currentSubtable = parts[2];
          rawServers[currentServer][currentSubtable] =
            rawServers[currentServer][currentSubtable] ?? {};
        } else {
          currentSubtable = null;
        }
      } else {
        currentServer = null;
        currentSubtable = null;
      }
      continue;
    }

    if (!currentServer) continue;
    const kvMatch = line.match(/^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/);
    if (!kvMatch) continue;
    const key = kvMatch[1].trim();
    const valStr = kvMatch[2].trim();

    if (currentSubtable) {
      const sub = rawServers[currentServer][currentSubtable] as Record<string, string>;
      sub[key] = parseTomlStringValue(valStr);
    } else if (valStr.startsWith("[")) {
      rawServers[currentServer][key] = parseTomlStringArray(valStr);
    } else if (valStr === "true" || valStr === "false") {
      rawServers[currentServer][key] = valStr === "true";
    } else {
      rawServers[currentServer][key] = parseTomlStringValue(valStr);
    }
  }

  const out: McpServerEntry[] = [];
  for (const [name, spec] of Object.entries(rawServers)) {
    const entry = normalizeServerSpec(name, spec, "codex", sourcePath);
    if (entry) out.push(entry);
  }
  return out;
}

export function getUltronGlobalMcpPath(homeDir = os.homedir()): string {
  return path.join(homeDir, ".ultron", "mcp.json");
}

/**
 * Discovers all MCP servers configured across Codex, Gemini, Antigravity, Claude,
 * Ultron global registry (~/.ultron/mcp.json), and project `.mcp.json`.
 * Supports both `stdio` and already-running `http` / `sse` MCP servers.
 */
export function discoverMcpServers(
  projectRoot: string,
  options: McpDiscoverOptions = {}
): McpServerEntry[] {
  const home = options.homeDir ?? os.homedir();
  const merged = new Map<string, McpServerEntry>();

  const addAll = (entries: McpServerEntry[]): void => {
    for (const entry of entries) {
      merged.set(entry.name, entry);
    }
  };

  // 1. Codex (~/.codex/config.toml)
  const codexPath = path.join(home, ".codex", "config.toml");
  try {
    if (fs.existsSync(codexPath)) {
      const tomlText = fs.readFileSync(codexPath, "utf8");
      addAll(parseCodexMcpToml(tomlText, codexPath));
    }
  } catch {
    // ignore unreadable codex config
  }

  // 2. Gemini CLI (~/.gemini/settings.json)
  const geminiSettingsPath = path.join(home, ".gemini", "settings.json");
  addAll(extractMcpServersMap(readJsonSafe(geminiSettingsPath), "gemini", geminiSettingsPath));

  // 3. Antigravity (~/.gemini/antigravity/mcp_config.json)
  const agyMcpPath = path.join(home, ".gemini", "antigravity", "mcp_config.json");
  addAll(extractMcpServersMap(readJsonSafe(agyMcpPath), "antigravity", agyMcpPath));

  // 4. Claude (~/.claude.json — top-level mcpServers + project-scoped mcpServers)
  const claudeJsonPath = path.join(home, ".claude.json");
  const claudeJson = readJsonSafe(claudeJsonPath);
  if (claudeJson) {
    addAll(extractMcpServersMap(claudeJson, "claude", claudeJsonPath));
    const projects = claudeJson.projects;
    if (projects && typeof projects === "object" && !Array.isArray(projects)) {
      const resolvedRoot = path.resolve(projectRoot).toLowerCase().replace(/\\/g, "/");
      for (const [projKey, projVal] of Object.entries(projects as Record<string, unknown>)) {
        const normKey = path.resolve(projKey).toLowerCase().replace(/\\/g, "/");
        if (normKey === resolvedRoot && projVal && typeof projVal === "object") {
          addAll(
            extractMcpServersMap(projVal as Record<string, unknown>, "claude", claudeJsonPath)
          );
        }
      }
    }
  }

  // 5. Ultron global registry (~/.ultron/mcp.json)
  const ultronGlobalPath = getUltronGlobalMcpPath(home);
  addAll(extractMcpServersMap(readJsonSafe(ultronGlobalPath), "ultron-global", ultronGlobalPath));

  // 6. Project .mcp.json (highest precedence)
  const projectMcpPath = path.join(projectRoot, ".mcp.json");
  addAll(extractMcpServersMap(readJsonSafe(projectMcpPath), "project", projectMcpPath));

  const list = Array.from(merged.values());
  return options.includeDisabled ? list : list.filter((s) => s.enabled);
}

export interface AddMcpServerInput {
  name: string;
  url?: string;
  type?: "http" | "sse";
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  scope?: "global" | "project";
  homeDir?: string;
}

export function addMcpServerToRegistry(
  projectRoot: string,
  input: AddMcpServerInput
): { filePath: string; entry: Record<string, unknown> } {
  const filePath =
    input.scope === "project"
      ? path.join(projectRoot, ".mcp.json")
      : getUltronGlobalMcpPath(input.homeDir);

  const existing = readJsonSafe(filePath) ?? {};
  const servers =
    existing.mcpServers && typeof existing.mcpServers === "object"
      ? { ...(existing.mcpServers as Record<string, unknown>) }
      : {};

  let entry: Record<string, unknown>;
  if (input.url) {
    const transportType = input.type ?? (/\/sse(?:\?|$)/i.test(input.url) ? "sse" : "http");
    entry = {
      type: transportType,
      url: input.url,
      ...(input.headers && Object.keys(input.headers).length > 0 ? { headers: input.headers } : {}),
    };
  } else if (input.command) {
    entry = {
      command: input.command,
      args: input.args ?? [],
      ...(input.env && Object.keys(input.env).length > 0 ? { env: input.env } : {}),
    };
  } else {
    throw new Error("Informe --url (servidor HTTP/SSE) ou --cmd (servidor stdio).");
  }

  servers[input.name] = entry;
  existing.mcpServers = servers;
  writeJsonPretty(filePath, existing);
  return { filePath, entry };
}

export function removeMcpServerFromRegistry(
  projectRoot: string,
  name: string,
  scope: "global" | "project" = "global",
  homeDir = os.homedir()
): { filePath: string; removed: boolean } {
  const filePath =
    scope === "project" ? path.join(projectRoot, ".mcp.json") : getUltronGlobalMcpPath(homeDir);
  const existing = readJsonSafe(filePath);
  if (!existing || !existing.mcpServers || typeof existing.mcpServers !== "object") {
    return { filePath, removed: false };
  }
  const servers = { ...(existing.mcpServers as Record<string, unknown>) };
  if (!(name in servers)) {
    return { filePath, removed: false };
  }
  delete servers[name];
  existing.mcpServers = servers;
  writeJsonPretty(filePath, existing);
  return { filePath, removed: true };
}

/**
 * Writes a unified, provider-ready `.ultron/mcp-hub.generated.json` containing all
 * discovered & enabled MCP servers (both stdio and running HTTP/SSE servers).
 * Pass `excludeSources` (e.g. `["claude", "project"]` for Claude CLI) to avoid
 * duplicating MCP servers that the provider CLI already loads natively.
 */
export function writeUnifiedMcpConfig(
  projectRoot: string,
  options: McpDiscoverOptions & { excludeSources?: McpConfigSource[] } = {}
): { configPath: string; servers: McpServerEntry[]; extraServers: McpServerEntry[] } {
  const servers = discoverMcpServers(projectRoot, options);
  const excluded = new Set(options.excludeSources ?? []);
  const extraServers = servers.filter((s) => !excluded.has(s.source));
  const mcpServers: Record<string, Record<string, unknown>> = {};

  for (const s of extraServers) {
    if (s.transport === "http" || s.transport === "sse") {
      mcpServers[s.name] = {
        type: s.transport,
        url: s.url,
        ...(s.headers ? { headers: s.headers } : {}),
      };
    } else if (s.command) {
      mcpServers[s.name] = {
        command: s.command,
        args: s.args ?? [],
        ...(s.env ? { env: s.env } : {}),
      };
    }
  }

  const configPath = path.join(projectRoot, ".ultron", "mcp-hub.generated.json");
  if (extraServers.length > 0) {
    writeJsonPretty(configPath, { mcpServers });
  }
  return { configPath, servers, extraServers };
}

export function formatMcpAwarenessDirective(servers: McpServerEntry[]): string {
  if (servers.length === 0) return "";
  const items = servers.map((s) => `${s.name} (${s.transport})`).join(", ");
  return `MCP HUB ATIVO (${servers.length} servidor(es) conectados): ${items}. Quando o usuário perguntar sobre ou solicitar ações em qualquer um desses MCPs, considere-os disponíveis na sessão.`;
}

function extractJsonRpcPayload(contentType: string, bodyText: string): Record<string, unknown> | null {
  const trimmed = bodyText.trim();
  if (!trimmed) return null;

  if (contentType.includes("text/event-stream") || trimmed.startsWith("event:") || trimmed.startsWith("data:")) {
    const dataLines = trimmed
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trim())
      .filter((l) => l.length > 0 && l !== "[DONE]");
    for (let i = dataLines.length - 1; i >= 0; i--) {
      try {
        const parsed = JSON.parse(dataLines[i]);
        if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>;
      } catch {
        // continue scanning SSE frames
      }
    }
    return null;
  }

  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function decodeChunkedIfValid(rawBody: string): string {
  // Check if body actually starts with a valid hex chunk-size line (`<hex>\r\n`)
  const firstCrLf = rawBody.indexOf("\r\n");
  if (firstCrLf <= 0) return rawBody;
  const sizeToken = rawBody.slice(0, firstCrLf).split(";")[0].trim();
  if (!/^[0-9a-fA-F]+$/.test(sizeToken)) {
    return rawBody; // Not actually chunk-framed (e.g. local proxy injected header without framing)
  }
  let pos = 0;
  let out = "";
  while (pos < rawBody.length) {
    const lineEnd = rawBody.indexOf("\r\n", pos);
    if (lineEnd === -1) return rawBody;
    const hex = rawBody.slice(pos, lineEnd).split(";")[0].trim();
    if (!/^[0-9a-fA-F]+$/.test(hex)) return rawBody;
    const len = parseInt(hex, 16);
    pos = lineEnd + 2;
    if (len === 0) break;
    out += rawBody.slice(pos, pos + len);
    pos += len + 2;
  }
  return out;
}

function rawNetHttpFallback(
  parsed: URL,
  method: "POST" | "GET",
  headers: Record<string, string>,
  body: string | undefined,
  timeoutMs: number,
  stopOnHeaders: boolean
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const port = Number(parsed.port || 80);
    const hostHeader = parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
    const allHeaders: Record<string, string> = {
      Host: hostHeader,
      Connection: "close",
      ...headers,
    };
    const reqLines = [
      `${method} ${parsed.pathname}${parsed.search} HTTP/1.1`,
      ...Object.entries(allHeaders).map(([k, v]) => `${k}: ${v}`),
      "",
      "",
    ].join("\r\n");

    const socket = net.connect({ host: parsed.hostname, port });
    let raw = "";
    let settled = false;

    const finish = (err?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (err) {
        reject(err);
        return;
      }
      const sepIdx = raw.indexOf("\r\n\r\n");
      if (sepIdx === -1) {
        reject(new Error("Resposta HTTP incompleta"));
        return;
      }
      const headPart = raw.slice(0, sepIdx);
      const bodyPart = raw.slice(sepIdx + 4);
      const headLines = headPart.split("\r\n");
      const statusMatch = headLines[0]?.match(/^HTTP\/\d\.\d\s+(\d+)/);
      const status = statusMatch ? Number(statusMatch[1]) : 0;
      const respHeaders: http.IncomingHttpHeaders = {};
      for (const line of headLines.slice(1)) {
        const colon = line.indexOf(":");
        if (colon > 0) {
          respHeaders[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
        }
      }
      const te = String(respHeaders["transfer-encoding"] ?? "").toLowerCase();
      const decodedBody = te.includes("chunked") ? decodeChunkedIfValid(bodyPart) : bodyPart;
      resolve({ status, headers: respHeaders, body: decodedBody });
    };

    const timer = setTimeout(() => finish(new Error(`Timeout após ${timeoutMs}ms`)), timeoutMs);

    socket.on("connect", () => {
      socket.write(reqLines, "utf8");
      if (body !== undefined) socket.write(body, "utf8");
    });
    socket.on("data", (chunk: Buffer) => {
      raw += chunk.toString("utf8");
      if (stopOnHeaders && raw.includes("\r\n\r\n")) {
        finish();
      }
    });
    socket.on("end", () => finish());
    socket.on("error", (err) => finish(err));
  });
}

function rawHttpRequest(
  urlStr: string,
  method: "POST" | "GET",
  headers: Record<string, string>,
  body: string | undefined,
  timeoutMs: number,
  stopOnHeaders = false
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  const parsed = new URL(urlStr);
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>(
    (resolve, reject) => {
      const lib = parsed.protocol === "https:" ? https : http;
      const req = lib.request(
        {
          protocol: parsed.protocol,
          hostname: parsed.hostname,
          port: parsed.port || (parsed.protocol === "https:" ? 443 : 80),
          path: `${parsed.pathname}${parsed.search}`,
          method,
          agent: false,
          headers: { Connection: "close", ...headers },
        },
        (res) => {
          const status = res.statusCode ?? 0;
          if (stopOnHeaders) {
            res.destroy();
            resolve({ status, headers: res.headers, body: "" });
            return;
          }
          let data = "";
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => {
            data += chunk;
          });
          res.on("end", () => {
            resolve({ status, headers: res.headers, body: data });
          });
        }
      );

      const timer = setTimeout(() => {
        req.destroy(new Error(`Timeout após ${timeoutMs}ms`));
      }, timeoutMs);

      req.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      req.on("close", () => {
        clearTimeout(timer);
      });

      if (body !== undefined) {
        req.write(body, "utf8");
      }
      req.end();
    }
  ).catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    if (
      parsed.protocol === "http:" &&
      (/chunk size/i.test(msg) || /HPE_INVALID/i.test(msg) || /Parse Error/i.test(msg))
    ) {
      return rawNetHttpFallback(parsed, method, headers, body, timeoutMs, stopOnHeaders);
    }
    throw err;
  });
}

async function httpJsonRpc(
  url: string,
  payload: Record<string, unknown>,
  headers: Record<string, string> | undefined,
  sessionId: string | undefined,
  timeoutMs: number
): Promise<{
  status: number;
  sessionId?: string;
  json: Record<string, unknown> | null;
  rawText: string;
}> {
  const bodyStr = JSON.stringify(payload);
  const reqHeaders: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "Content-Length": String(Buffer.byteLength(bodyStr, "utf8")),
    ...(headers ?? {}),
  };
  if (sessionId) {
    reqHeaders["Mcp-Session-Id"] = sessionId;
  }
  const res = await rawHttpRequest(url, "POST", reqHeaders, bodyStr, timeoutMs);
  const headerSess = res.headers["mcp-session-id"];
  const nextSessionId = Array.isArray(headerSess) ? headerSess[0] : (headerSess ?? sessionId);
  const ctHeader = res.headers["content-type"];
  const contentType = Array.isArray(ctHeader) ? ctHeader.join("; ") : (ctHeader ?? "");
  return {
    status: res.status,
    sessionId: nextSessionId ?? undefined,
    json: extractJsonRpcPayload(contentType, res.body),
    rawText: res.body,
  };
}

async function probeHttpMcp(entry: McpServerEntry, timeoutMs: number): Promise<McpProbeResult> {
  const start = Date.now();
  const url = entry.url!;
  try {
    const initRes = await httpJsonRpc(
      url,
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "ultron-mcp-hub", version: "1.0.0" },
        },
      },
      entry.headers,
      undefined,
      timeoutMs
    );

    if (initRes.status >= 200 && initRes.status < 300 && initRes.json?.result) {
      const resultObj = initRes.json.result as Record<string, unknown>;
      const serverInfo =
        resultObj.serverInfo && typeof resultObj.serverInfo === "object"
          ? (resultObj.serverInfo as { name?: string; version?: string })
          : undefined;

      // Best-effort initialized notification
      try {
        await httpJsonRpc(
          url,
          { jsonrpc: "2.0", method: "notifications/initialized", params: {} },
          entry.headers,
          initRes.sessionId,
          Math.min(2000, timeoutMs)
        );
      } catch {
        // ignore notification errors
      }

      // Fetch tools/list
      const toolsRes = await httpJsonRpc(
        url,
        { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
        entry.headers,
        initRes.sessionId,
        timeoutMs
      );
      const rawTools = ((toolsRes.json?.result as Record<string, unknown> | undefined)?.tools ??
        []) as Array<{ name?: string; description?: string }>;
      const tools: McpToolInfo[] = rawTools
        .filter((t) => typeof t?.name === "string")
        .map((t) => ({ name: t.name!, description: t.description }));

      return {
        name: entry.name,
        transport: entry.transport,
        source: entry.source,
        online: true,
        latencyMs: Date.now() - start,
        serverInfo,
        tools,
      };
    }

    // Legacy SSE-only endpoint fallback (GET with Accept: text/event-stream)
    if (entry.transport === "sse" || initRes.status === 405) {
      try {
        const getRes = await rawHttpRequest(
          url,
          "GET",
          { Accept: "text/event-stream", ...(entry.headers ?? {}) },
          undefined,
          Math.min(3000, timeoutMs),
          true
        );
        if (getRes.status >= 200 && getRes.status < 300) {
          return {
            name: entry.name,
            transport: "sse",
            source: entry.source,
            online: true,
            latencyMs: Date.now() - start,
            tools: [],
          };
        }
      } catch {
        // fall through to offline report
      }
    }

    return {
      name: entry.name,
      transport: entry.transport,
      source: entry.source,
      online: false,
      latencyMs: Date.now() - start,
      tools: [],
      error: `HTTP ${initRes.status}: ${initRes.rawText.slice(0, 140) || "sem resposta JSON-RPC"}`,
    };
  } catch (err) {
    return {
      name: entry.name,
      transport: entry.transport,
      source: entry.source,
      online: false,
      latencyMs: Date.now() - start,
      tools: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function runStdioJsonRpcSession(
  entry: McpServerEntry,
  projectRoot: string,
  requests: Array<Record<string, unknown>>,
  waitForId: number,
  timeoutMs: number
): Promise<{ responses: Map<number, Record<string, unknown>>; stderr: string }> {
  return new Promise((resolve, reject) => {
    const isWinCmd =
      process.platform === "win32" &&
      (entry.command!.toLowerCase().endsWith(".cmd") || entry.command!.toLowerCase().endsWith(".bat"));

    const cmd = isWinCmd ? "cmd.exe" : entry.command!;
    const args = isWinCmd ? ["/c", entry.command!, ...(entry.args ?? [])] : (entry.args ?? []);

    const child = spawn(cmd, args, {
      cwd: projectRoot,
      env: { ...process.env, ...(entry.env ?? {}) },
      stdio: ["pipe", "pipe", "pipe"],
    });

    const responses = new Map<number, Record<string, unknown>>();
    let buffer = "";
    let stderr = "";
    let settled = false;

    const finish = (err?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.kill();
      } catch {
        // ignore
      }
      if (err) reject(err);
      else resolve({ responses, stderr });
    };

    const timer = setTimeout(() => {
      finish(new Error(`Timeout após ${timeoutMs}ms aguardando resposta MCP (${entry.name})`));
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const t = line.trim();
        if (!t.startsWith("{")) continue;
        try {
          const msg = JSON.parse(t) as Record<string, unknown>;
          if (typeof msg.id === "number") {
            responses.set(msg.id, msg);
            if (msg.id === waitForId) {
              finish();
              return;
            }
          }
        } catch {
          // ignore non-JSON log lines
        }
      }
    });

    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    child.on("error", (err) => finish(err));
    child.on("close", () => {
      if (!settled) {
        finish(
          responses.has(waitForId)
            ? undefined
            : new Error(stderr.trim() || `Processo MCP "${entry.name}" encerrou sem responder.`)
        );
      }
    });

    for (const req of requests) {
      child.stdin.write(JSON.stringify(req) + "\n", "utf8");
    }
  });
}

async function probeStdioMcp(
  entry: McpServerEntry,
  projectRoot: string,
  timeoutMs: number
): Promise<McpProbeResult> {
  const start = Date.now();
  try {
    const { responses } = await runStdioJsonRpcSession(
      entry,
      projectRoot,
      [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2024-11-05",
            capabilities: {},
            clientInfo: { name: "ultron-mcp-hub", version: "1.0.0" },
          },
        },
        { jsonrpc: "2.0", method: "notifications/initialized", params: {} },
        { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
      ],
      2,
      timeoutMs
    );

    const initMsg = responses.get(1);
    const listMsg = responses.get(2);
    const serverInfo = ((initMsg?.result as Record<string, unknown> | undefined)?.serverInfo ??
      undefined) as { name?: string; version?: string } | undefined;
    const rawTools = ((listMsg?.result as Record<string, unknown> | undefined)?.tools ?? []) as Array<{
      name?: string;
      description?: string;
    }>;
    const tools: McpToolInfo[] = rawTools
      .filter((t) => typeof t?.name === "string")
      .map((t) => ({ name: t.name!, description: t.description }));

    return {
      name: entry.name,
      transport: "stdio",
      source: entry.source,
      online: true,
      latencyMs: Date.now() - start,
      serverInfo,
      tools,
    };
  } catch (err) {
    return {
      name: entry.name,
      transport: "stdio",
      source: entry.source,
      online: false,
      latencyMs: Date.now() - start,
      tools: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Probes any MCP server (either an already-running HTTP/SSE server or a stdio server)
 * and returns its online status, latency, and discovered tool list.
 */
export async function probeMcpServer(
  entry: McpServerEntry,
  projectRoot: string,
  timeoutMs = 8000
): Promise<McpProbeResult> {
  if (entry.transport === "http" || entry.transport === "sse") {
    return probeHttpMcp(entry, timeoutMs);
  }
  return probeStdioMcp(entry, projectRoot, timeoutMs);
}

/**
 * Calls a tool directly on any MCP server (HTTP/Streamable-HTTP or stdio)
 * without requiring the Ultron Web Dashboard server to be running.
 */
export async function callMcpServerTool(
  entry: McpServerEntry,
  toolName: string,
  args: Record<string, unknown>,
  projectRoot: string,
  timeoutMs = 15000
): Promise<unknown> {
  const circuitKey = `mcp:${entry.name}`;
  const cb = new CircuitBreakerRegistry(projectRoot);
  const check = cb.canExecute(circuitKey);
  if (!check.allowed) {
    const waitSec = Math.max(1, Math.ceil((check.retryAfterMs ?? 0) / 1000));
    throw new Error(`Circuit Breaker OPEN para MCP "${entry.name}" (retentativa em ${waitSec}s)`);
  }

  const span = startTraceSpan(projectRoot, {
    name: `mcp.call.${entry.name}.${toolName}`,
    component: "mcp-hub",
    attrs: { server: entry.name, tool: toolName, transport: entry.transport },
  });

  try {
    const result = await retryWithBackoff(
      async () => {
        if (entry.transport === "http" || entry.transport === "sse") {
          const url = entry.url!;
          const initRes = await httpJsonRpc(
            url,
            {
              jsonrpc: "2.0",
              id: 1,
              method: "initialize",
              params: {
                protocolVersion: "2024-11-05",
                capabilities: {},
                clientInfo: { name: "ultron-mcp-hub", version: "1.0.0" },
              },
            },
            entry.headers,
            undefined,
            timeoutMs
          );
          const callRes = await httpJsonRpc(
            url,
            {
              jsonrpc: "2.0",
              id: 2,
              method: "tools/call",
              params: { name: toolName, arguments: args },
            },
            entry.headers,
            initRes.sessionId,
            timeoutMs
          );
          if (callRes.json?.error) {
            throw new Error(JSON.stringify(callRes.json.error));
          }
          return callRes.json?.result ?? callRes.rawText;
        }

        const { responses } = await runStdioJsonRpcSession(
          entry,
          projectRoot,
          [
            {
              jsonrpc: "2.0",
              id: 1,
              method: "initialize",
              params: {
                protocolVersion: "2024-11-05",
                capabilities: {},
                clientInfo: { name: "ultron-mcp-hub", version: "1.0.0" },
              },
            },
            { jsonrpc: "2.0", method: "notifications/initialized", params: {} },
            {
              jsonrpc: "2.0",
              id: 2,
              method: "tools/call",
              params: { name: toolName, arguments: args },
            },
          ],
          2,
          timeoutMs
        );
        const callMsg = responses.get(2);
        if (callMsg?.error) {
          throw new Error(JSON.stringify(callMsg.error));
        }
        return callMsg?.result ?? null;
      },
      {
        maxAttempts: 2,
        baseDelayMs: 250,
        onRetry: (err, attempt, delayMs) => {
          logStructuredEvent(projectRoot, {
            level: "warn",
            component: "mcp-hub",
            event: "mcp_transient_retry",
            traceId: span.traceId,
            spanId: span.spanId,
            status: "warn",
            message: `Retry transitório MCP ${entry.name}.${toolName} (tentativa ${attempt}, ${delayMs}ms): ${err instanceof Error ? err.message : String(err)}`,
          });
        },
      }
    );

    cb.recordSuccess(circuitKey);
    span.end("ok");
    return result;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    cb.recordFailure(circuitKey, msg);
    span.end("error", { errorMessage: msg });
    logStructuredEvent(projectRoot, {
      level: "error",
      component: "mcp-hub",
      event: "mcp_call_error",
      traceId: span.traceId,
      spanId: span.spanId,
      status: "error",
      message: `MCP ${entry.name}.${toolName} falhou: ${msg.slice(0, 180)}`,
    });
    throw err;
  }
}

export type McpSyncTarget = "claude" | "codex" | "gemini" | "all";

export interface McpSyncItemResult {
  server: string;
  provider: "claude" | "codex" | "gemini";
  ok: boolean;
  skipped?: boolean;
  message: string;
}

function resolveProviderBin(provider: "claude" | "codex" | "gemini"): string {
  if (provider === "claude") {
    return process.platform === "win32" ? "claude.cmd" : "claude";
  }
  if (provider === "codex") {
    return process.platform === "win32" ? "codex.cmd" : "codex";
  }
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local");
    const candidate = path.join(localAppData, "agy", "bin", "agy.exe");
    if (fs.existsSync(candidate)) return candidate;
  }
  return "agy";
}

function runProviderMcpCli(
  bin: string,
  args: string[],
  cwd: string
): { ok: boolean; stdout: string; stderr: string } {
  const isWinCmd = process.platform === "win32" && bin.toLowerCase().endsWith(".cmd");
  const res = isWinCmd
    ? spawnSync("cmd.exe", ["/c", bin, ...args], { cwd, encoding: "utf8", timeout: 15000 })
    : spawnSync(bin, args, { cwd, encoding: "utf8", timeout: 15000 });
  return {
    ok: !res.error && res.status === 0,
    stdout: (res.stdout ?? "").trim(),
    stderr: (res.stderr ?? (res.error ? res.error.message : "")).trim(),
  };
}

function isProviderInternalMcp(entry: McpServerEntry): boolean {
  const cmd = (entry.command ?? "").toLowerCase();
  return cmd.includes("windowsapps\\openai.codex") || cmd.includes("windowsapps/openai.codex");
}

/**
 * Synchronizes discovered MCP servers across Claude, Codex, and Gemini/Antigravity (`agy`)
 * so every provider has access to the same MCPs (e.g. Minerva), including during fallback.
 */
export function syncMcpServersToProviders(
  projectRoot: string,
  options: { target?: McpSyncTarget; nameFilter?: string; homeDir?: string } = {}
): McpSyncItemResult[] {
  const target = options.target ?? "all";
  const providers: Array<"claude" | "codex" | "gemini"> =
    target === "all" ? ["claude", "codex", "gemini"] : [target];

  const all = discoverMcpServers(projectRoot, { homeDir: options.homeDir });
  const selected = options.nameFilter
    ? all.filter((s) => s.name === options.nameFilter)
    : all.filter((s) => !isProviderInternalMcp(s));

  const results: McpSyncItemResult[] = [];

  for (const srv of selected) {
    for (const prov of providers) {
      const bin = resolveProviderBin(prov);

      if (prov === "claude") {
        if (srv.source === "claude") {
          results.push({
            server: srv.name,
            provider: prov,
            ok: true,
            skipped: true,
            message: "já registrado no Claude (~/.claude.json)",
          });
          continue;
        }
        runProviderMcpCli(bin, ["mcp", "remove", "-s", "user", srv.name], projectRoot);
        const args: string[] = ["mcp", "add", "--scope", "user"];
        if (srv.transport === "http" || srv.transport === "sse") {
          args.push("--transport", srv.transport, srv.name, srv.url!);
          for (const [k, v] of Object.entries(srv.headers ?? {})) {
            args.push("-H", `${k}: ${v}`);
          }
        } else {
          args.push(srv.name);
          for (const [k, v] of Object.entries(srv.env ?? {})) {
            args.push("-e", `${k}=${v}`);
          }
          args.push("--", srv.command!, ...(srv.args ?? []));
        }
        const res = runProviderMcpCli(bin, args, projectRoot);
        results.push({
          server: srv.name,
          provider: prov,
          ok: res.ok,
          message: res.ok ? "sincronizado (--scope user)" : res.stderr || "falha ao registrar no Claude",
        });
        continue;
      }

      if (prov === "codex") {
        if (srv.source === "codex") {
          results.push({
            server: srv.name,
            provider: prov,
            ok: true,
            skipped: true,
            message: "já registrado no Codex (~/.codex/config.toml)",
          });
          continue;
        }
        runProviderMcpCli(bin, ["mcp", "remove", srv.name], projectRoot);
        const args: string[] = ["mcp", "add", srv.name];
        if (srv.transport === "http" || srv.transport === "sse") {
          args.push("--url", srv.url!);
        } else {
          for (const [k, v] of Object.entries(srv.env ?? {})) {
            args.push("--env", `${k}=${v}`);
          }
          args.push("--", srv.command!, ...(srv.args ?? []));
        }
        const res = runProviderMcpCli(bin, args, projectRoot);
        results.push({
          server: srv.name,
          provider: prov,
          ok: res.ok,
          message: res.ok ? "sincronizado (~/.codex/config.toml)" : res.stderr || "falha ao registrar no Codex",
        });
        continue;
      }

      // Gemini / Antigravity (`agy`)
      if (srv.source === "antigravity" || srv.source === "gemini") {
        results.push({
          server: srv.name,
          provider: prov,
          ok: true,
          skipped: true,
          message: "já registrado no Antigravity (agy)",
        });
        continue;
      }
      runProviderMcpCli(bin, ["mcp", "remove", srv.name], projectRoot);
      const args: string[] = ["mcp", "add"];
      if (srv.transport === "http" || srv.transport === "sse") {
        args.push("--transport", srv.transport);
        for (const [k, v] of Object.entries(srv.headers ?? {})) {
          args.push("--header", `${k}: ${v}`);
        }
        args.push(srv.name, srv.url!);
      } else {
        for (const [k, v] of Object.entries(srv.env ?? {})) {
          args.push("--env", `${k}=${v}`);
        }
        args.push(srv.name, "--", srv.command!, ...(srv.args ?? []));
      }
      const res = runProviderMcpCli(bin, args, projectRoot);
      results.push({
        server: srv.name,
        provider: prov,
        ok: res.ok,
        message: res.ok ? "sincronizado (agy mcp)" : res.stderr || "falha ao registrar no Antigravity",
      });
    }
  }

  return results;
}
