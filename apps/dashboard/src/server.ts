import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { AutonomyMode, InteractionStyle, ProviderId } from "@ultron/shared";
import {
  buildObservabilitySnapshot,
  CircuitBreakerRegistry,
  clearLogs,
  detectProviders,
  EvaluatorClient,
  formatPrometheusMetrics,
  getLogFilePath,
  getProviderSetupGuides,
  globalProcessWatchdog,
  GuardrailsEngine,
  LeadOrchestrator,
  listAvailableModels,
  loadUltronConfig,
  logStructuredEvent,
  McpMemoryClient,
  persistUserEnvVar,
  ProviderRunner,
  readRecentLogs,
  resolveModelForProvider,
  saveUltronConfig,
  SessionManager,
  TaskRouter,
} from "@ultron/harness";
import { PtyTerminalManager } from "./pty-manager.js";
import { WebTerminalEngine } from "./terminal.js";
import { browseDirectory, WorkspaceRegistry } from "./workspaces.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, "..", "public");
const ULTRON_ROOT = path.resolve(__dirname, "..", "..", "..");

const XTERM_VENDOR_FILES: Record<string, { file: string; mime: string }> = {
  "/vendor/xterm/xterm.css": {
    file: path.join(ULTRON_ROOT, "node_modules", "@xterm", "xterm", "css", "xterm.css"),
    mime: "text/css; charset=utf-8",
  },
  "/vendor/xterm/xterm.js": {
    file: path.join(ULTRON_ROOT, "node_modules", "@xterm", "xterm", "lib", "xterm.js"),
    mime: "application/javascript; charset=utf-8",
  },
  "/vendor/xterm/addon-fit.js": {
    file: path.join(ULTRON_ROOT, "node_modules", "@xterm", "addon-fit", "lib", "addon-fit.js"),
    mime: "application/javascript; charset=utf-8",
  },
};

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
};

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk: Buffer) => {
      data += chunk.toString("utf8");
    });
    req.on("end", () => {
      if (!data.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(data) as Record<string, unknown>);
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

function getGitInfo(projectRoot: string): { branch: string; changedFiles: string[]; diffPreview: string } {
  try {
    const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: projectRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const statusOut = execFileSync("git", ["status", "--short"], {
      cwd: projectRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const changedFiles = statusOut
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const diffPreview = execFileSync("git", ["diff", "--stat"], {
      cwd: projectRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return { branch, changedFiles, diffPreview };
  } catch {
    return { branch: "no-git", changedFiles: [], diffPreview: "" };
  }
}

export interface DashboardServerOptions {
  projectRoot: string;
  port?: number;
  host?: string;
}

export function startDashboardServer(options: DashboardServerOptions): http.Server {
  const initialProjectRoot = path.resolve(options.projectRoot);
  const port = options.port ?? 4301;
  const host = options.host ?? "127.0.0.1";

  const workspaceRegistry = new WorkspaceRegistry(initialProjectRoot);
  let activeWorkspace = workspaceRegistry.getActive();
  let projectRoot = activeWorkspace.path;
  let memory = new McpMemoryClient(projectRoot);
  let sessions = new SessionManager(projectRoot, memory);

  const syncActiveWorkspace = () => {
    activeWorkspace = workspaceRegistry.getActive();
    if (activeWorkspace.path !== projectRoot) {
      projectRoot = activeWorkspace.path;
      memory = new McpMemoryClient(projectRoot);
      sessions = new SessionManager(projectRoot, memory);
    }
  };

  const evaluator = new EvaluatorClient();
  const router = new TaskRouter();
  const guardrails = new GuardrailsEngine();
  const runner = new ProviderRunner();
  const terminalEngine = new WebTerminalEngine();
  const ptyManager = new PtyTerminalManager(projectRoot);
  globalProcessWatchdog.installShutdownHooks();

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://${host}:${port}`);
    const pathname = url.pathname;

    try {
      // --- Vendor xterm.js static files (100% offline) ---
      const vendorEntry = XTERM_VENDOR_FILES[pathname];
      if (vendorEntry && req.method === "GET") {
        if (fs.existsSync(vendorEntry.file)) {
          res.writeHead(200, { "Content-Type": vendorEntry.mime });
          fs.createReadStream(vendorEntry.file).pipe(res);
          return;
        }
      }

      if (pathname === "/api/pty/active" && req.method === "GET") {
        sendJson(res, 200, { ids: ptyManager.listActiveIds() });
        return;
      }

      const ptyDeleteMatch = pathname.match(/^\/api\/pty\/([^/]+)$/);
      if (ptyDeleteMatch && req.method === "DELETE") {
        const ptyId = decodeURIComponent(ptyDeleteMatch[1]);
        const killed = ptyManager.kill(ptyId);
        sendJson(res, 200, { killed, id: ptyId });
        return;
      }

      // --- Workspaces (Multi-Repository) Endpoints ---
      if (pathname === "/api/workspaces" && req.method === "GET") {
        syncActiveWorkspace();
        sendJson(res, 200, {
          activeWorkspace,
          workspaces: workspaceRegistry.list(),
        });
        return;
      }

      if (pathname === "/api/workspaces/browse" && req.method === "GET") {
        const dirParam = url.searchParams.get("dir") || projectRoot;
        const listing = browseDirectory(dirParam);
        sendJson(res, 200, listing);
        return;
      }

      if (pathname === "/api/workspaces" && req.method === "POST") {
        const body = await readJsonBody(req);
        const dirPath = String(body.path ?? "").trim();
        if (!dirPath) {
          sendJson(res, 400, { error: "Campo 'path' é obrigatório." });
          return;
        }
        const added = workspaceRegistry.add(
          dirPath,
          typeof body.name === "string" ? body.name : undefined,
          typeof body.color === "string" ? body.color : undefined
        );
        syncActiveWorkspace();
        sendJson(res, 200, { activeWorkspace: added, workspaces: workspaceRegistry.list() });
        return;
      }

      if (pathname === "/api/workspaces/select" && req.method === "POST") {
        const body = await readJsonBody(req);
        const id = String(body.id ?? "").trim();
        if (!id) {
          sendJson(res, 400, { error: "Campo 'id' é obrigatório." });
          return;
        }
        const selected = workspaceRegistry.select(id);
        syncActiveWorkspace();
        sendJson(res, 200, { activeWorkspace: selected, workspaces: workspaceRegistry.list() });
        return;
      }

      const wsDeleteMatch = pathname.match(/^\/api\/workspaces\/([^/]+)$/);
      if (wsDeleteMatch && req.method === "DELETE") {
        const id = decodeURIComponent(wsDeleteMatch[1]);
        const result = workspaceRegistry.remove(id);
        syncActiveWorkspace();
        sendJson(res, 200, { ...result, workspaces: workspaceRegistry.list() });
        return;
      }

      // --- API Endpoints ---
      if (pathname === "/api/overview" && req.method === "GET") {
        syncActiveWorkspace();
        const providers = detectProviders();
        const models = listAvailableModels({ projectRoot, detectedStatuses: providers });
        let memoryContext: Record<string, unknown> = { meta: {}, decisions: [], tasks: [], checkpoints: [] };
        try {
          memoryContext = memory.callTool<Record<string, unknown>>("get_project_context", { max_items: 12 });
        } catch {
          // Memory not initialized yet
        }
        const telemetry = evaluator.getTelemetrySummary(projectRoot, 15);
        const calibration = evaluator.getRouterCalibration(projectRoot);
        const git = getGitInfo(projectRoot);

        sendJson(res, 200, {
          version: "1.0.0",
          activeWorkspace,
          workspaces: workspaceRegistry.list(),
          project: {
            name: activeWorkspace.name || path.basename(projectRoot),
            rootPath: projectRoot,
            git,
          },
          providers,
          providerGuides: getProviderSetupGuides({ detectedStatuses: providers }),
          models,
          memory: memoryContext,
          sessions: (() => {
            try {
              return sessions.list(30);
            } catch {
              return [];
            }
          })(),
          projects: (() => {
            try {
              return sessions.listProjects();
            } catch {
              return [];
            }
          })(),
          telemetry,
          calibration,
          usage: evaluator.getUsageSummary(projectRoot, 15),
          guardrails: guardrails.getConfig(),
          config: loadUltronConfig(projectRoot),
        });
        return;
      }

      if (pathname === "/api/usage" && req.method === "GET") {
        syncActiveWorkspace();
        sendJson(res, 200, evaluator.getUsageSummary(projectRoot, 20));
        return;
      }

      if (pathname === "/api/usage/quota-alert" && req.method === "POST") {
        syncActiveWorkspace();
        const body = await readJsonBody(req);
        const provider = String(body.provider ?? "").trim().toLowerCase();
        if (!["claude", "codex", "gemini"].includes(provider)) {
          sendJson(res, 400, { error: "Provedor inválido (use claude, codex ou gemini)." });
          return;
        }
        const active = Boolean(body.active);
        const reason = String(body.reason ?? "").trim();
        const updated = evaluator.setQuotaAlert(projectRoot, provider, active, reason);
        sendJson(res, 200, {
          updated,
          usage: evaluator.getUsageSummary(projectRoot, 15),
        });
        return;
      }

      if (pathname === "/api/usage/handoff-now" && req.method === "POST") {
        syncActiveWorkspace();
        const body = await readJsonBody(req);
        const fromProvider = String(body.fromProvider ?? "claude").trim().toLowerCase();
        const fallbackOrder = ["gemini", "codex", "claude"].filter((p) => p !== fromProvider);
        const targetProvider =
          typeof body.targetProvider === "string" && ["claude", "codex", "gemini"].includes(body.targetProvider)
            ? body.targetProvider
            : fallbackOrder[0];
        const task = String(body.task ?? "Continuar desenvolvimento sem perda de contexto após limite de quota").trim();

        try {
          memory.callTool("save_checkpoint", {
            summary: `Quota Guard handoff automático: ${fromProvider} → ${targetProvider}. Tarefa: ${task}`,
            provider: fromProvider,
            next_steps: [`Continuar tarefa no provedor ${targetProvider} usando o Context Pack DLP.`],
          });
        } catch {
          // Non-blocking checkpoint
        }

        const handoff = memory.callTool<{ markdown: string; dlp_redactions_count?: number }>("prepare_handoff", {
          target_provider: targetProvider,
          task,
        });

        const launchCommand =
          targetProvider === "claude" ? "ultron claude" : targetProvider === "codex" ? "codex" : "agy";

        sendJson(res, 200, {
          fromProvider,
          targetProvider,
          launchCommand,
          markdown: handoff.markdown,
          dlp_redactions_count: handoff.dlp_redactions_count ?? 0,
        });
        return;
      }

      if (pathname === "/api/config" && req.method === "GET") {
        sendJson(res, 200, { config: loadUltronConfig(projectRoot) });
        return;
      }

      if (pathname === "/api/config" && req.method === "POST") {
        const body = await readJsonBody(req);
        const scope = body.scope === "project" ? "project" : "global";
        const patch: {
          interactionStyle?: InteractionStyle;
          autonomyMode?: AutonomyMode;
          defaultProvider?: ProviderId;
        } = {};
        if (
          body.interactionStyle === "auto" ||
          body.interactionStyle === "direct" ||
          body.interactionStyle === "conversational"
        ) {
          patch.interactionStyle = body.interactionStyle;
        }
        if (body.autonomyMode === "safe" || body.autonomyMode === "assisted" || body.autonomyMode === "autonomous") {
          patch.autonomyMode = body.autonomyMode;
        }
        if (body.defaultProvider === "claude" || body.defaultProvider === "codex" || body.defaultProvider === "gemini") {
          patch.defaultProvider = body.defaultProvider;
        }
        const saved = saveUltronConfig(patch, { scope, projectRoot });
        sendJson(res, 200, { ok: true, path: saved.path, config: loadUltronConfig(projectRoot) });
        return;
      }

      if (pathname === "/api/bridge/status" && req.method === "GET") {
        const mcpPath = path.join(projectRoot, ".mcp.json");
        let mcpServers: Record<string, unknown> = {};
        if (fs.existsSync(mcpPath)) {
          try {
            const parsed = JSON.parse(fs.readFileSync(mcpPath, "utf8")) as { mcpServers?: Record<string, unknown> };
            mcpServers = parsed.mcpServers ?? {};
          } catch {
            // Ignore malformed JSON
          }
        }
        const settingsPath = path.join(projectRoot, ".claude", "settings.local.json");
        const settingsRaw = fs.existsSync(settingsPath) ? fs.readFileSync(settingsPath, "utf8") : "";

        const runQuiet = (bin: string, args: string[]) => {
          const isCmd = process.platform === "win32" && bin.toLowerCase().endsWith(".cmd");
          const r = spawnSync(bin, args, { cwd: projectRoot, encoding: "utf8", shell: isCmd, timeout: 10000 });
          return r.status === 0 ? r.stdout ?? "" : "";
        };

        const codexBin = process.platform === "win32" ? "codex.cmd" : "codex";
        const codexOut = runQuiet(codexBin, ["mcp", "list"]);

        const localAppData = process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local");
        const agyCandidate = path.join(localAppData, "agy", "bin", "agy.exe");
        const agyBin = process.platform === "win32" && fs.existsSync(agyCandidate) ? agyCandidate : "agy";
        const agyOut = runQuiet(agyBin, ["mcp", "list"]);

        sendJson(res, 200, {
          projectRoot,
          claude: {
            memoryMcp: Boolean(mcpServers["ultron-memory-rag"]),
            metaMcp: Boolean(mcpServers["ultron-meta-harness"]),
            hooks: settingsRaw.includes("bridge hook session-start") && settingsRaw.includes("bridge hook session-end"),
          },
          codex: {
            memoryMcp: codexOut.includes("ultron-memory-rag"),
            metaMcp: codexOut.includes("ultron-meta-harness"),
          },
          gemini: {
            memoryMcp: agyOut.includes("ultron-memory-rag"),
            metaMcp: agyOut.includes("ultron-meta-harness"),
          },
        });
        return;
      }

      if (pathname === "/api/bridge/install" && req.method === "POST") {
        const body = await readJsonBody(req);
        const rawTarget = String(body.target ?? "all").toLowerCase();
        const target =
          rawTarget === "claude" || rawTarget === "codex" || rawTarget === "gemini" || rawTarget === "all"
            ? rawTarget
            : "all";
        const cliBin = path.join(ULTRON_ROOT, "packages", "cli", "dist", "bin.js");
        const r = spawnSync("node", [cliBin, "bridge", "install", target, "--project", projectRoot], {
          cwd: projectRoot,
          encoding: "utf8",
          timeout: 30000,
        });
        sendJson(res, r.status === 0 ? 200 : 500, {
          ok: r.status === 0,
          target,
          output: (r.stdout || r.stderr || "").trim(),
        });
        return;
      }

      if (pathname === "/api/providers/setup" && req.method === "GET") {
        sendJson(res, 200, { guides: getProviderSetupGuides() });
        return;
      }

      if (pathname === "/api/providers/env" && req.method === "POST") {
        const body = await readJsonBody(req);
        const varName = String(body.varName ?? "").trim();
        const value = String(body.value ?? "").trim();
        if (!varName || !value) {
          sendJson(res, 400, { error: "Informe 'varName' e 'value'." });
          return;
        }
        const saved = persistUserEnvVar(varName, value);
        sendJson(res, saved.ok ? 200 : 400, saved);
        return;
      }

      if (pathname === "/api/terminal/stream" && req.method === "GET") {
        const sessionId = url.searchParams.get("sessionId") ?? "default";
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        res.write(`: connected\n\n`);
        const unsubscribe = terminalEngine.subscribe(sessionId, (event) => {
          res.write(`data: ${JSON.stringify(event)}\n\n`);
        });
        req.on("close", () => {
          unsubscribe();
        });
        return;
      }

      if (pathname === "/api/terminal/complete" && req.method === "POST") {
        const body = await readJsonBody(req);
        const result = terminalEngine.complete({
          input: String(body.input ?? ""),
          sessionId: String(body.sessionId ?? "default"),
          projectRoot,
          ultronActive: typeof body.ultronActive === "boolean" ? body.ultronActive : undefined,
        });
        sendJson(res, 200, result);
        return;
      }

      if (pathname === "/api/terminal/exec" && req.method === "POST") {
        const body = await readJsonBody(req);
        const result = await terminalEngine.execute({
          command: String(body.command ?? ""),
          sessionId: String(body.sessionId ?? "default"),
          persistentSessionId:
            typeof body.persistentSessionId === "string" && body.persistentSessionId
              ? body.persistentSessionId
              : undefined,
          ultronActive: typeof body.ultronActive === "boolean" ? body.ultronActive : undefined,
          projectRoot,
          autonomyMode: (body.autonomyMode as AutonomyMode) ?? "assisted",
        });
        sendJson(res, 200, result);
        return;
      }

      if (pathname === "/api/projects" && req.method === "GET") {
        sendJson(res, 200, { projects: sessions.listProjects() });
        return;
      }

      if (pathname === "/api/projects" && req.method === "POST") {
        const body = await readJsonBody(req);
        const name = String(body.name ?? "").trim();
        if (!name) {
          sendJson(res, 400, { error: "Campo 'name' é obrigatório." });
          return;
        }
        const created = sessions.createProject(
          name,
          typeof body.color === "string" ? body.color : "#00A6E2",
          typeof body.description === "string" ? body.description : ""
        );
        sendJson(res, 200, created);
        return;
      }

      const projectMatch = pathname.match(/^\/api\/projects\/([^/]+)$/);
      if (projectMatch) {
        const pid = decodeURIComponent(projectMatch[1]);
        if (req.method === "PATCH") {
          const body = await readJsonBody(req);
          const updated = sessions.updateProject(pid, {
            name: typeof body.name === "string" ? body.name : undefined,
            color: typeof body.color === "string" ? body.color : undefined,
            description: typeof body.description === "string" ? body.description : undefined,
          });
          sendJson(res, 200, updated);
          return;
        }
        if (req.method === "DELETE") {
          const del = sessions.deleteProject(pid);
          sendJson(res, 200, del);
          return;
        }
      }

      if (pathname === "/api/sessions" && req.method === "GET") {
        sendJson(res, 200, { sessions: sessions.list(25) });
        return;
      }

      if (pathname === "/api/sessions" && req.method === "POST") {
        const body = await readJsonBody(req);
        const created = sessions.create(
          String(body.title ?? "Nova Sessão"),
          body.provider as ProviderId | undefined,
          typeof body.model === "string" ? body.model : undefined,
          {
            projectId: typeof body.project_id === "string" ? body.project_id : null,
            isFavorite: Boolean(body.is_favorite),
          }
        );
        sendJson(res, 200, created);
        return;
      }

      const sessionMatch = pathname.match(/^\/api\/sessions\/([^/]+)(\/compact)?$/);
      if (sessionMatch) {
        const sid = decodeURIComponent(sessionMatch[1]);
        const isCompact = Boolean(sessionMatch[2]);
        if (isCompact && req.method === "POST") {
          const result = sessions.compact(sid, 6);
          sendJson(res, 200, result);
          return;
        }
        if (!isCompact && req.method === "GET") {
          const ctx = sessions.getContext(sid, 20, true);
          sendJson(res, 200, ctx);
          return;
        }
        if (!isCompact && req.method === "PATCH") {
          const body = await readJsonBody(req);
          const patch: { title?: string; isFavorite?: boolean; projectId?: string | null } = {};
          if (typeof body.title === "string" && body.title.trim()) {
            patch.title = body.title.trim();
          }
          if (typeof body.is_favorite === "boolean") {
            patch.isFavorite = body.is_favorite;
          }
          if ("project_id" in body) {
            patch.projectId = typeof body.project_id === "string" && body.project_id ? body.project_id : null;
          }
          if (Object.keys(patch).length === 0) {
            sendJson(res, 400, { error: "Informe 'title', 'is_favorite' ou 'project_id'." });
            return;
          }
          const updated = sessions.updateMeta(sid, patch);
          sendJson(res, 200, updated);
          return;
        }
        if (!isCompact && req.method === "DELETE") {
          const del = sessions.delete(sid);
          sendJson(res, 200, del);
          return;
        }
      }

      if (pathname === "/api/route" && req.method === "POST") {
        const body = await readJsonBody(req);
        const task = String(body.task ?? "").trim();
        if (!task) {
          sendJson(res, 400, { error: "Campo 'task' é obrigatório." });
          return;
        }
        const calibration = evaluator.getRouterCalibration(projectRoot);
        const category = router.classify(task, Boolean(body.largeContext));
        const learnedBoosts = calibration.boosts_by_category[category] as
          | Partial<Record<ProviderId, number>>
          | undefined;
        const recommendation = router.route(task, {
          largeContext: Boolean(body.largeContext),
          learnedBoosts,
        });
        sendJson(res, 200, recommendation);
        return;
      }

      if (pathname === "/api/handoff" && req.method === "POST") {
        const body = await readJsonBody(req);
        const target = String(body.targetProvider ?? "gemini");
        const task = String(body.task ?? "Continuar desenvolvimento do projeto");
        const result = memory.callTool("prepare_handoff", {
          target_provider: target,
          task,
        });
        sendJson(res, 200, result);
        return;
      }

      if (pathname === "/api/rag/index" && req.method === "POST") {
        const stats = memory.callTool("index_codebase", { root_dir: projectRoot });
        sendJson(res, 200, stats);
        return;
      }

      if (pathname === "/api/rag/search" && req.method === "POST") {
        const body = await readJsonBody(req);
        const query = String(body.query ?? "").trim();
        const limit = Number(body.limit ?? 6);
        if (!query) {
          sendJson(res, 200, { memoryHits: [], ragHits: [] });
          return;
        }
        const memoryHits = memory.callTool("search_memory", { query, limit });
        const ragHits = memory.callTool("search_codebase_rag", { query, limit });
        sendJson(res, 200, { memoryHits, ragHits });
        return;
      }

      if (pathname === "/api/validate" && req.method === "POST") {
        const body = await readJsonBody(req);
        const task = String(body.task ?? "Validação via Dashboard Ultron");
        const responseText = String(body.responseText ?? `Validação executada via Dashboard para: ${task}`);
        const checkCommands = Array.isArray(body.checkCommands)
          ? body.checkCommands.map(String)
          : [];
        const score = evaluator.evaluate({
          projectRoot,
          task,
          responseText,
          provider: String(body.provider ?? "manual"),
          category: String(body.category ?? "general"),
          checkCommands,
        });
        sendJson(res, 200, score);
        return;
      }

      if (pathname === "/api/run" && req.method === "POST") {
        const body = await readJsonBody(req);
        const task = String(body.task ?? "").trim();
        if (!task) {
          sendJson(res, 400, { error: "Campo 'task' é obrigatório." });
          return;
        }
        const parallel = Boolean(body.parallel);
        const autonomyMode = (body.autonomyMode as AutonomyMode) ?? "assisted";

        if (parallel) {
          const orchestrator = new LeadOrchestrator({
            projectRoot,
            autonomyMode,
            maxParallelSubagents: 3,
            enableCrossModelJudge: Boolean(body.judge),
            onLog: () => {},
          });
          const report = await orchestrator.execute({
            goal: task,
            subtasks: [
              {
                id: "arch-analysis",
                title: "Análise Estrutural",
                prompt: `${task} — Foque na arquitetura e impacto estrutural sem editar arquivos.`,
                mode: "read",
                provider: "claude",
              },
              {
                id: "quality-analysis",
                title: "Qualidade & Edge Cases",
                prompt: `${task} — Foque em testes, edge cases e segurança sem editar arquivos.`,
                mode: "read",
                provider: "gemini",
              },
            ],
          });
          sendJson(res, 200, { mode: "parallel", report });
          return;
        }

        const calibration = evaluator.getRouterCalibration(projectRoot);
        const category = router.classify(task);
        const learnedBoosts = calibration.boosts_by_category[category] as
          | Partial<Record<ProviderId, number>>
          | undefined;
        const rec = router.route(task, { learnedBoosts });
        const chosenProvider = (body.provider as ProviderId) || rec.primary.provider;
        const chosenModel = resolveModelForProvider(
          chosenProvider,
          typeof body.model === "string" && body.model ? body.model : undefined,
          projectRoot
        );

        const handoff = memory.callTool<{ markdown: string }>("prepare_handoff", {
          target_provider: chosenProvider,
          task,
        });
        const runRes = await runner.runAsync(chosenProvider, handoff.markdown, {
          cwd: projectRoot,
          model: chosenModel,
          guardrails,
        });
        try {
          evaluator.recordUsageEvent({
            projectRoot,
            provider: chosenProvider,
            action: runRes.quotaExceeded ? "quota_error" : "cli_run",
            model: chosenModel ?? "",
            inputTokens: Math.max(10, Math.round(handoff.markdown.length / 4)),
            outputTokens: Math.max(0, Math.round((runRes.output || "").length / 4)),
            savedTokens: 0,
            quotaHit: Boolean(runRes.quotaExceeded),
            note: runRes.quotaExceeded ? `Limite de quota detectado em ${chosenProvider}` : `Execução ${category}`,
          });
        } catch {
          // Non-blocking usage tracking
        }
        const score = evaluator.evaluate({
          projectRoot,
          task,
          responseText: runRes.output,
          provider: chosenProvider,
          category,
          durationMs: runRes.durationMs,
        });
        sendJson(res, 200, {
          mode: "single",
          recommendation: rec,
          model: chosenModel,
          run: runRes,
          score,
        });
        return;
      }

      if (pathname === "/api/observability" && req.method === "GET") {
        syncActiveWorkspace();
        const cb = new CircuitBreakerRegistry(projectRoot);
        const snap = buildObservabilitySnapshot(
          projectRoot,
          cb.listStates(),
          globalProcessWatchdog.getActiveCount()
        );
        sendJson(res, 200, snap);
        return;
      }

      if (pathname === "/metrics" && req.method === "GET") {
        syncActiveWorkspace();
        const cb = new CircuitBreakerRegistry(projectRoot);
        const snap = buildObservabilitySnapshot(
          projectRoot,
          cb.listStates(),
          globalProcessWatchdog.getActiveCount()
        );
        res.writeHead(200, { "Content-Type": "text/plain; version=0.0.4; charset=utf-8" });
        res.end(formatPrometheusMetrics(snap));
        return;
      }

      if (pathname === "/api/resilience/reset" && req.method === "POST") {
        syncActiveWorkspace();
        const body = await readJsonBody(req);
        const key = typeof body.key === "string" && body.key.trim() ? body.key.trim() : "all";
        const cb = new CircuitBreakerRegistry(projectRoot);
        cb.reset(key);
        logStructuredEvent(projectRoot, {
          level: "info",
          component: "dashboard",
          event: "circuit_breaker_reset",
          message: `Circuit Breaker resetado via Dashboard: ${key}`,
        });
        sendJson(res, 200, { ok: true, resetKey: key, circuits: cb.listStates() });
        return;
      }

      if (pathname === "/api/logs" && req.method === "GET") {
        syncActiveWorkspace();
        const lvl = url.searchParams.get("level") ?? "";
        const level = ["debug", "info", "warn", "error"].includes(lvl)
          ? (lvl as "debug" | "info" | "warn" | "error")
          : undefined;
        const component = url.searchParams.get("component")?.trim() || undefined;
        const search = url.searchParams.get("search")?.trim() || undefined;
        const limit = Math.max(1, Math.min(200, Number(url.searchParams.get("limit") || 50)));
        const logs = readRecentLogs(projectRoot, { limit, level, component, search });
        sendJson(res, 200, { logs, path: getLogFilePath(projectRoot) });
        return;
      }

      if (pathname === "/api/logs" && req.method === "DELETE") {
        syncActiveWorkspace();
        const cleared = clearLogs(projectRoot);
        sendJson(res, 200, { ok: true, ...cleared });
        return;
      }

      if (pathname === "/api/logs/download" && req.method === "GET") {
        syncActiveWorkspace();
        const logPath = getLogFilePath(projectRoot);
        const content = fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8") : "";
        res.writeHead(200, {
          "Content-Type": "application/x-ndjson; charset=utf-8",
          "Content-Disposition": 'attachment; filename="ultron.jsonl"',
        });
        res.end(content);
        return;
      }

      // --- Static Frontend Assets & SPA Routes (/docs, /settings) ---
      const isSpaRoute =
        pathname === "/" ||
        pathname === "/docs" ||
        pathname.startsWith("/docs/") ||
        pathname === "/settings" ||
        pathname.startsWith("/settings/");
      const safeFile = isSpaRoute ? "index.html" : pathname.replace(/^\/+/, "");
      const fullPath = path.resolve(PUBLIC_DIR, safeFile);
      if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath)) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not Found");
        return;
      }
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, { "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream" });
      fs.createReadStream(fullPath).pipe(res);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      logStructuredEvent(projectRoot, {
        level: "error",
        component: "dashboard",
        event: "http_error",
        status: "error",
        message: `${req.method ?? "GET"} ${pathname} -> 500: ${errMsg}`,
      });
      sendJson(res, 500, {
        error: errMsg,
      });
    }
  });

  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", `http://${host}:${port}`);
    if (url.pathname !== "/ws/pty") {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const termId = url.searchParams.get("id") || `pty_${Date.now()}`;
      const cols = Number(url.searchParams.get("cols") || 100);
      const rows = Number(url.searchParams.get("rows") || 30);
      const requestedCwd = url.searchParams.get("cwd") || projectRoot;
      const managed = ptyManager.getOrCreate(termId, cols, rows, requestedCwd);

      // Replay buffered scrollback so tab/layout switches preserve running TUIs
      if (managed.scrollback) {
        ws.send(JSON.stringify({ type: "output", data: managed.scrollback }));
      }

      const onData = (data: string) => {
        if (ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ type: "output", data }));
        }
      };
      const onExit = (code: number) => {
        if (ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ type: "exit", code }));
        }
      };
      const onQuota = (event: {
        cwd: string;
        provider: string;
        reason: string;
        recommendedFallback: string;
      }) => {
        try {
          evaluator.setQuotaAlert(event.cwd || projectRoot, event.provider, true, event.reason);
        } catch {
          // Non-blocking persistence
        }
        logStructuredEvent(event.cwd || projectRoot, {
          level: "warn",
          component: "dashboard",
          event: "pty_quota_detected",
          status: "warn",
          message: `Quota detectada no terminal ConPTY (${event.provider}): ${event.reason}`,
          attrs: { recommendedFallback: event.recommendedFallback },
        });
        if (ws.readyState === ws.OPEN) {
          ws.send(
            JSON.stringify({
              type: "quota_alert",
              provider: event.provider,
              reason: event.reason,
              recommendedFallback: event.recommendedFallback,
            })
          );
        }
      };

      managed.listeners.add(onData);
      managed.exitListeners.add(onExit);
      managed.quotaListeners.add(onQuota);

      ws.on("message", (raw) => {
        try {
          const msg = JSON.parse(raw.toString("utf8")) as {
            type?: string;
            data?: string;
            cols?: number;
            rows?: number;
          };
          if (msg.type === "input" && typeof msg.data === "string") {
            ptyManager.write(termId, msg.data);
          } else if (msg.type === "resize" && typeof msg.cols === "number" && typeof msg.rows === "number") {
            ptyManager.resize(termId, msg.cols, msg.rows);
          }
        } catch {
          // Ignore malformed WS message
        }
      });

      ws.on("close", () => {
        managed.listeners.delete(onData);
        managed.exitListeners.delete(onExit);
        managed.quotaListeners.delete(onQuota);
      });
    });
  });

  server.on("close", () => {
    ptyManager.killAll();
    wss.close();
  });

  server.listen(port, host, () => {
    console.log(`\n  Ultron Dashboard (by AuronForge v1.0.0)`);
    console.log(`  URL:     http://${host}:${port}`);
    console.log(`  Projeto: ${projectRoot}\n`);
  });

  return server;
}
