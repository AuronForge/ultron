import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AutonomyMode, InteractionStyle, ProviderId } from "@ultron/shared";
import {
  AgentStreamEvent,
  createAgentEvent,
  EvaluatorClient,
  GuardrailsEngine,
  LeadOrchestrator,
  loadUltronConfig,
  ProviderRunner,
  resolveInteractionStyle,
  resolveModelForProvider,
  saveUltronConfig,
  SessionManager,
  TaskRouter,
} from "@ultron/harness";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ULTRON_ROOT = path.resolve(__dirname, "..", "..", "..");
const CLI_BIN_PATH = path.join(ULTRON_ROOT, "packages", "cli", "dist", "bin.js");

const ULTRON_SUBCOMMANDS = new Set([
  "init",
  "auth",
  "models",
  "route",
  "decision",
  "checkpoint",
  "handoff",
  "search",
  "index",
  "rag",
  "validate",
  "telemetry",
  "calibrate",
  "orchestrate",
  "run",
  "status",
  "mcp-config",
  "help",
  "--help",
  "-h",
]);

interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

interface TerminalChatSession {
  ultronActive: boolean;
  cwd: string;
  provider: ProviderId;
  model?: string;
  history: ChatTurn[];
  persistentSessionId?: string;
  summary?: string;
}

export interface TerminalExecRequest {
  command: string;
  sessionId: string;
  persistentSessionId?: string;
  ultronActive?: boolean;
  projectRoot: string;
  autonomyMode?: AutonomyMode;
}

export interface TerminalExecResponse {
  ok: boolean;
  output: string;
  stderr?: string;
  blockedByGuardrail?: boolean;
  ultronActive: boolean;
  chatActive: boolean;
  chatProvider?: ProviderId;
  chatModel?: string;
  cwd: string;
  persistentSessionId?: string;
  durationMs: number;
}

function resolveGitBashPath(): string | null {
  if (process.platform !== "win32") return "/bin/bash";
  const candidates = [
    "C:\\Program Files\\Git\\bin\\bash.exe",
    "C:\\Program Files\\Git\\usr\\bin\\bash.exe",
    "C:\\Program Files (x86)\\Git\\bin\\bash.exe",
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

const GIT_BASH_BIN = resolveGitBashPath();

function tokenizeArgs(input: string): string[] {
  const tokens: string[] = [];
  const regex = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(input)) !== null) {
    tokens.push(match[1] ?? match[2] ?? match[3]);
  }
  return tokens;
}

function buildWebChatPrompt(
  history: ChatTurn[],
  style: "direct" | "conversational",
  summary?: string
): string {
  const system = [
    "Você é o Ultron, assistente inteligente multi-provedor no terminal web.",
    "- Responda no mesmo idioma do usuário, de forma clara e direta.",
    style === "direct"
      ? "- MODO DIRETO ATIVO: entregue imediatamente a resposta final pronta para uso, sem fazer perguntas de clarificação."
      : "- MODO CONVERSACIONAL ATIVO: se faltarem detalhes importantes (nome, tom, contexto), faça primeiro de 1 a 3 perguntas curtas antes de entregar a versão final.",
  ].join("\n");

  const summaryBlock = summary && summary.trim()
    ? `\n\n## Resumo Compactado de Turnos Anteriores\n${summary.trim()}`
    : "";

  const transcript = history
    .map((t) => (t.role === "user" ? `Usuário: ${t.content}` : `Ultron: ${t.content}`))
    .join("\n\n");

  return `${system}${summaryBlock}\n\n## Conversa Atual\n${transcript}\n\nUltron:`;
}

const KNOWN_SHELL_BINARIES = new Set([
  "git",
  "npm",
  "npm.cmd",
  "npx",
  "npx.cmd",
  "node",
  "python",
  "py",
  "dir",
  "ls",
  "pwd",
  "cd",
  "echo",
  "cat",
  "type",
  "where",
  "where.exe",
]);

export interface TerminalCompleteResponse {
  completedInput: string;
  candidates: string[];
}

function longestCommonPrefix(items: string[]): string {
  if (items.length === 0) return "";
  let prefix = items[0];
  for (let i = 1; i < items.length; i++) {
    while (!items[i].toLowerCase().startsWith(prefix.toLowerCase()) && prefix.length > 0) {
      prefix = prefix.slice(0, -1);
    }
  }
  return prefix;
}

const SHELL_COMMAND_COMPLETIONS = [
  "ultron",
  "cd",
  "ls",
  "git",
  "cat",
  "grep",
  "find",
  "head",
  "tail",
  "pwd",
  "mkdir",
  "rm",
  "cp",
  "mv",
  "echo",
  "npm",
  "node",
  "python",
  "clear",
];

const ULTRON_SLASH_COMPLETIONS = [
  "/help",
  "/direct",
  "/conversational",
  "/trocar",
  "/modelo",
  "/exit",
  "/sair",
];

const ULTRON_SUBCOMMAND_COMPLETIONS = [
  "auth",
  "models",
  "route",
  "run",
  "orchestrate",
  "index",
  "rag",
  "validate",
  "telemetry",
  "calibrate",
  "sessions",
  "resume",
  "rm-session",
  "handoff",
  "checkpoint",
  "decision",
  "config",
  "status",
  "mcp-config",
];

export type StreamListener = (event: AgentStreamEvent) => void;

export class WebTerminalEngine {
  private readonly sessions = new Map<string, TerminalChatSession>();
  private readonly listeners = new Map<string, Set<StreamListener>>();
  private readonly router = new TaskRouter();
  private readonly runner = new ProviderRunner();
  private readonly evaluator = new EvaluatorClient();

  subscribe(sessionId: string, listener: StreamListener): () => void {
    let set = this.listeners.get(sessionId);
    if (!set) {
      set = new Set();
      this.listeners.set(sessionId, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
    };
  }

  private emit(sessionId: string, event: AgentStreamEvent): void {
    const set = this.listeners.get(sessionId);
    if (!set) return;
    for (const listener of set) {
      try {
        listener(event);
      } catch {
        // Ignore broken SSE client
      }
    }
  }

  private getSession(sessionId: string, projectRoot: string): TerminalChatSession {
    let s = this.sessions.get(sessionId);
    if (!s) {
      s = { ultronActive: false, cwd: path.resolve(projectRoot), provider: "claude", history: [] };
      this.sessions.set(sessionId, s);
    }
    return s;
  }

  async execute(req: TerminalExecRequest): Promise<TerminalExecResponse> {
    const start = Date.now();
    const raw = req.command.trim();
    const session = this.getSession(req.sessionId || "default", req.projectRoot);
    if (typeof req.ultronActive === "boolean") {
      session.ultronActive = req.ultronActive;
    }
    if (req.persistentSessionId && session.persistentSessionId !== req.persistentSessionId) {
      try {
        const sm = new SessionManager(req.projectRoot);
        const ctx = sm.getContext(req.persistentSessionId, 6, false);
        session.persistentSessionId = ctx.session.id;
        session.summary = ctx.summary;
        session.ultronActive = true;
        session.history = ctx.recent_messages.map((m) => ({
          role: m.role === "assistant" ? "assistant" : "user",
          content: m.content,
        }));
      } catch {
        session.persistentSessionId = undefined;
      }
    }
    const guardrails = new GuardrailsEngine({
      autonomyMode: req.autonomyMode ?? "assisted",
    });

    if (!raw) {
      return {
        ok: true,
        output: "",
        ultronActive: session.ultronActive,
        chatActive: session.ultronActive,
        chatProvider: session.provider,
        chatModel: session.model,
        cwd: session.cwd,
        persistentSessionId: session.persistentSessionId,
        durationMs: 0,
      };
    }

    // --- MODE A: INSIDE ULTRON TOOL ---
    if (session.ultronActive) {
      if (/^\/?(?:sair|encerrar|fechar|tchau|exit|quit)[!.\s]*$/i.test(raw)) {
        session.ultronActive = false;
        return {
          ok: true,
          output: "Saindo do Ultron. Voltando ao terminal shell.",
          ultronActive: false,
          chatActive: false,
          cwd: session.cwd,
          persistentSessionId: session.persistentSessionId,
          durationMs: Date.now() - start,
        };
      }
      if (raw === "/help" || raw === "help") {
        return {
          ok: true,
          output: [
            "Ultron Interativo — Comandos dentro da ferramenta:",
            "  <qualquer texto>              Envia direto para a IA (auto-save na sessão)",
            "  /direct  |  /conversational   Alterna estilo de resposta",
            "  /trocar <claude|codex|gemini> Troca provedor mantendo contexto",
            "  /modelo <id>                  Define modelo específico",
            "  !<comando>                    Executa comando de shell sem sair do Ultron",
            "  sair  |  /exit                Sai do Ultron e volta ao shell",
          ].join("\n"),
          ultronActive: true,
          chatActive: true,
          chatProvider: session.provider,
          chatModel: session.model,
          cwd: session.cwd,
          persistentSessionId: session.persistentSessionId,
          durationMs: Date.now() - start,
        };
      }
      if (raw === "/direct" || raw === "/conversational" || raw === "/conv") {
        const style = raw === "/direct" ? "direct" : "conversational";
        saveUltronConfig({ interactionStyle: style }, { scope: "global", projectRoot: req.projectRoot });
        return {
          ok: true,
          output: `Estilo de interação salvo como: ${style}`,
          ultronActive: true,
          chatActive: true,
          chatProvider: session.provider,
          cwd: session.cwd,
          persistentSessionId: session.persistentSessionId,
          durationMs: Date.now() - start,
        };
      }
      if (raw.startsWith("/trocar ")) {
        const nextProv = raw.slice(8).trim() as ProviderId;
        if (["claude", "codex", "gemini"].includes(nextProv)) {
          session.provider = nextProv;
          session.model = resolveModelForProvider(nextProv, undefined, req.projectRoot);
          return {
            ok: true,
            output: `Provedor alterado para ${nextProv.toUpperCase()}${session.model ? ` (${session.model})` : ""} (histórico preservado).`,
            ultronActive: true,
            chatActive: true,
            chatProvider: session.provider,
            chatModel: session.model,
            cwd: session.cwd,
            persistentSessionId: session.persistentSessionId,
            durationMs: Date.now() - start,
          };
        }
        return {
          ok: false,
          output: "Use: /trocar claude | codex | gemini",
          ultronActive: true,
          chatActive: true,
          chatProvider: session.provider,
          cwd: session.cwd,
          durationMs: Date.now() - start,
        };
      }
      if (raw.startsWith("/modelo ")) {
        session.model = raw.slice(8).trim() || undefined;
        return {
          ok: true,
          output: `Modelo ativo alterado para: ${session.model ?? "auto"}`,
          ultronActive: true,
          chatActive: true,
          chatProvider: session.provider,
          chatModel: session.model,
          cwd: session.cwd,
          persistentSessionId: session.persistentSessionId,
          durationMs: Date.now() - start,
        };
      }
      if (raw.startsWith("!")) {
        return this.runShellCommand(raw.slice(1).trim(), session, req.sessionId || "default", guardrails, start);
      }

      const cfg = loadUltronConfig(req.projectRoot);
      const cal = this.evaluator.getRouterCalibration(req.projectRoot);
      const cat = this.router.classify(raw);
      const rec = this.router.route(raw, {
        learnedBoosts: cal.boosts_by_category[cat] as Partial<Record<ProviderId, number>> | undefined,
      });
      if (!session.provider) {
        session.provider = cfg.defaultProvider ?? rec.primary.provider;
      }
      this.emit(
        req.sessionId || "default",
        createAgentEvent({
          type: "router",
          agentId: "main",
          provider: session.provider,
          status: "running",
          text: `Ultron (${session.provider.toUpperCase()}) · categoria: ${cat} · estilo: ${cfg.interactionStyle}`,
        })
      );
      return this.runChatTurn(session, raw, req.projectRoot, guardrails, start, cfg.interactionStyle);
    }

    // --- MODE B: REAL SHELL TERMINAL (DEFAULT) ---
    const tokens = tokenizeArgs(raw);
    const first = tokens[0]?.toLowerCase();

    if (first === "cd") {
      const target = tokens.slice(1).join(" ").trim();
      if (!target) {
        return {
          ok: true,
          output: session.cwd,
          ultronActive: false,
          chatActive: false,
          cwd: session.cwd,
          durationMs: Date.now() - start,
        };
      }
      const nextDir = path.resolve(session.cwd, target);
      if (fs.existsSync(nextDir) && fs.statSync(nextDir).isDirectory()) {
        session.cwd = nextDir;
        return {
          ok: true,
          output: "",
          ultronActive: false,
          chatActive: false,
          cwd: session.cwd,
          durationMs: Date.now() - start,
        };
      }
      return {
        ok: false,
        output: `Diretório não encontrado: ${nextDir}`,
        ultronActive: false,
        chatActive: false,
        cwd: session.cwd,
        durationMs: Date.now() - start,
      };
    }

    // Bare provider CLI names (`claude`, `codex`, `gemini`, `agy`) -> enter Ultron pinned to that provider
    const bareProviderMap: Record<string, ProviderId> = {
      claude: "claude",
      "claude.cmd": "claude",
      codex: "codex",
      "codex.cmd": "codex",
      gemini: "gemini",
      agy: "gemini",
    };
    if (tokens.length === 1 && first && bareProviderMap[first]) {
      const chosen = bareProviderMap[first];
      const cfg = loadUltronConfig(req.projectRoot);
      session.ultronActive = true;
      session.provider = chosen;
      session.model = resolveModelForProvider(chosen, undefined, req.projectRoot);
      return {
        ok: true,
        output: [
          `◆ Sessão ${chosen.toUpperCase()} iniciada via Ultron${session.model ? ` (${session.model})` : ""} · estilo: ${cfg.interactionStyle}.`,
          `Digite sua instrução, /trocar <claude|codex|gemini>, /help ou 'sair' para voltar ao Git Bash.`,
        ].join("\n"),
        ultronActive: true,
        chatActive: true,
        chatProvider: session.provider,
        chatModel: session.model,
        cwd: session.cwd,
        persistentSessionId: session.persistentSessionId,
        durationMs: Date.now() - start,
      };
    }

    if (first === "ultron" || first === "ultron.cmd") {
      const subArgs = tokens.slice(1);
      const sub = subArgs[0];

      // Bare `ultron` or `ultron tui` or `ultron chat` -> enter Ultron interactive tool!
      if (!sub || sub === "tui" || sub === "chat") {
        const cfg = loadUltronConfig(req.projectRoot);
        session.ultronActive = true;
        session.provider = cfg.defaultProvider ?? "claude";
        session.model = resolveModelForProvider(session.provider, undefined, req.projectRoot);
        const promptText = sub === "chat" ? subArgs.slice(1).join(" ").trim() : "";
        if (promptText) {
          return this.runChatTurn(session, promptText, req.projectRoot, guardrails, start, cfg.interactionStyle);
        }
        return {
          ok: true,
          output: [
            `◆ ULTRON v0.4.0 ativado neste terminal (${session.provider.toUpperCase()} · estilo: ${cfg.interactionStyle}).`,
            `Digite sua instrução normalmente, /help para comandos ou 'sair' para voltar ao shell.`,
          ].join("\n"),
          ultronActive: true,
          chatActive: true,
          chatProvider: session.provider,
          chatModel: session.model,
          cwd: session.cwd,
          persistentSessionId: session.persistentSessionId,
          durationMs: Date.now() - start,
        };
      }

      // Direct shorthand `ultron "sua pergunta"`
      if (!ULTRON_SUBCOMMANDS.has(sub) && !sub.startsWith("-")) {
        const promptText = subArgs.join(" ").trim();
        const cfg = loadUltronConfig(req.projectRoot);
        const cal = this.evaluator.getRouterCalibration(req.projectRoot);
        const cat = this.router.classify(promptText);
        const rec = this.router.route(promptText, {
          learnedBoosts: cal.boosts_by_category[cat] as Partial<Record<ProviderId, number>> | undefined,
        });
        session.provider = cfg.defaultProvider ?? rec.primary.provider;
        session.model = resolveModelForProvider(session.provider, undefined, req.projectRoot);
        session.ultronActive = cfg.interactionStyle === "conversational";
        return this.runChatTurn(session, promptText, req.projectRoot, guardrails, start, cfg.interactionStyle);
      }

      if (sub === "ui") {
        return {
          ok: true,
          output: "O Ultron Dashboard já está ativo nesta interface web!",
          ultronActive: false,
          chatActive: false,
          cwd: session.cwd,
          durationMs: Date.now() - start,
        };
      }

      if (sub === "orchestrate" && subArgs.includes("--demo")) {
        const orchestrator = new LeadOrchestrator({
          projectRoot: req.projectRoot,
          autonomyMode: req.autonomyMode ?? "assisted",
          maxParallelSubagents: 3,
          onLog: () => {},
          onEvent: (ev) => this.emit(req.sessionId || "default", ev),
        });
        const report = await orchestrator.execute({
          goal: "Auditoria paralela multi-provedor ao vivo",
          subtasks: [
            {
              id: "claude-arch",
              title: "Claude · Arquitetura",
              prompt: "Resuma em 2 bullets curtos os guardrails em packages/harness/src/guardrails.ts sem editar arquivos.",
              mode: "read",
              provider: "claude",
            },
            {
              id: "gemini-router",
              title: "Gemini · TaskRouter",
              prompt: "Resuma em 2 bullets curtos como o TaskRouter decide o provedor em packages/harness/src/router.ts sem editar arquivos.",
              mode: "read",
              provider: "gemini",
            },
          ],
        });
        return {
          ok: report.results.every((r) => r.ok),
          output: `Orchestrator Run ${report.runId} concluído (${report.results.length} subagentes em ${report.totalDurationMs}ms). Clique nas abas acima para inspecionar cada subagente!`,
          ultronActive: false,
          chatActive: false,
          cwd: session.cwd,
          durationMs: report.totalDurationMs,
        };
      }

      this.emit(
        req.sessionId || "default",
        createAgentEvent({
          type: "command",
          agentId: "main",
          status: "running",
          text: `$ ${raw}`,
        })
      );

      const proc = spawnSync(process.execPath, [CLI_BIN_PATH, ...subArgs, "--project", req.projectRoot], {
        cwd: session.cwd,
        encoding: "utf8",
        timeout: 60_000,
        env: { ...process.env, NODE_OPTIONS: process.env.NODE_OPTIONS ?? "--use-system-ca" },
      });

      const out = [proc.stdout, proc.stderr].filter(Boolean).join("\n").trim();
      return {
        ok: proc.status === 0,
        output: out || "(sem saída)",
        ultronActive: false,
        chatActive: false,
        cwd: session.cwd,
        durationMs: Date.now() - start,
      };
    }

    // Any other command in shell mode -> execute in real shell (protected by GuardrailsEngine)
    return this.runShellCommand(raw, session, req.sessionId || "default", guardrails, start);
  }

  private runShellCommand(
    shellCmd: string,
    session: TerminalChatSession,
    sessionId: string,
    guardrails: GuardrailsEngine,
    start: number
  ): TerminalExecResponse {
    const guardCheck = guardrails.checkCommand(shellCmd);
    if (!guardCheck.allowed || guardCheck.requiresApproval) {
      this.emit(
        sessionId,
        createAgentEvent({
          type: "error",
          agentId: "main",
          status: "warn",
          text: `[Guardrail] ${guardCheck.reason ?? "Bloqueado"}`,
        })
      );
      return {
        ok: false,
        output: `[Guardrail Bloqueado] ${guardCheck.reason ?? "Comando não autorizado pelo modo de autonomia atual."}`,
        blockedByGuardrail: true,
        ultronActive: session.ultronActive,
        chatActive: session.ultronActive,
        chatProvider: session.provider,
        cwd: session.cwd,
        durationMs: Date.now() - start,
      };
    }

    if (session.ultronActive) {
      this.emit(
        sessionId,
        createAgentEvent({
          type: "command",
          agentId: "main",
          status: "running",
          text: `$ ${shellCmd}`,
        })
      );
    }

    const shellProc = GIT_BASH_BIN
      ? spawnSync(GIT_BASH_BIN, ["-lc", shellCmd], {
          cwd: session.cwd,
          encoding: "utf8",
          timeout: 30_000,
          env: { ...process.env, MSYS_NO_PATHCONV: "1" },
        })
      : process.platform === "win32"
        ? spawnSync("powershell.exe", ["-NoProfile", "-Command", shellCmd], {
            cwd: session.cwd,
            encoding: "utf8",
            timeout: 30_000,
          })
        : spawnSync("sh", ["-c", shellCmd], {
            cwd: session.cwd,
            encoding: "utf8",
            timeout: 30_000,
          });

    const combined = [shellProc.stdout, shellProc.stderr].filter(Boolean).join("\n").trim();
    return {
      ok: shellProc.status === 0,
      output: combined || "(comando finalizado sem saída)",
      ultronActive: session.ultronActive,
      chatActive: session.ultronActive,
      chatProvider: session.provider,
      cwd: session.cwd,
      durationMs: Date.now() - start,
    };
  }

  private async runChatTurn(
    session: TerminalChatSession,
    userText: string,
    projectRoot: string,
    guardrails: GuardrailsEngine,
    start: number,
    styleOverride?: InteractionStyle
  ): Promise<TerminalExecResponse> {
    const configuredStyle = styleOverride ?? loadUltronConfig(projectRoot).interactionStyle;
    const style = resolveInteractionStyle(configuredStyle, userText).style;
    const sm = new SessionManager(projectRoot);
    session.history.push({ role: "user", content: userText });
    const prompt = buildWebChatPrompt(session.history, style, session.summary);
    const providersToTry: ProviderId[] = [
      session.provider,
      ...(["claude", "gemini", "codex"] as ProviderId[]).filter((p) => p !== session.provider),
    ];

    const errors: string[] = [];
    for (const prov of providersToTry) {
      const model =
        prov === session.provider
          ? session.model
          : resolveModelForProvider(prov, undefined, projectRoot);
      const res = await this.runner.runAsync(prov, prompt, {
        cwd: projectRoot,
        model,
        guardrails,
      });
      if (res.ok && res.output) {
        session.provider = prov;
        session.model = model;
        session.history.push({ role: "assistant", content: res.output });

        // Auto-save persistent session to SQLite MCP
        try {
          if (!session.persistentSessionId) {
            const created = sm.create(userText.slice(0, 80), prov, model);
            session.persistentSessionId = created.id;
          }
          sm.appendMessage({
            sessionId: session.persistentSessionId,
            role: "user",
            content: userText,
            provider: prov,
            model,
          });
          const savedReply = sm.appendMessage({
            sessionId: session.persistentSessionId,
            role: "assistant",
            content: res.output,
            provider: prov,
            model,
          });
          if (savedReply.auto_compacted) {
            const refreshed = sm.getContext(session.persistentSessionId, 6, false);
            session.summary = refreshed.summary;
            session.history = refreshed.recent_messages.map((m) => ({
              role: m.role === "assistant" ? "assistant" : "user",
              content: m.content,
            }));
          }
        } catch {
          // Non-fatal
        }

        return {
          ok: true,
          output: res.output,
          ultronActive: session.ultronActive,
          chatActive: session.ultronActive,
          chatProvider: prov,
          chatModel: model,
          cwd: session.cwd,
          persistentSessionId: session.persistentSessionId,
          durationMs: Date.now() - start,
        };
      }
      const reason = (res.stderr || res.output || "sem saída").split(/\r?\n/)[0].slice(0, 140);
      errors.push(`${prov.toUpperCase()}: ${reason}`);
    }

    return {
      ok: false,
      output: `[Ultron Erro] Nenhum provedor respondeu ao turno.\nDetalhes:\n- ${errors.join("\n- ")}`,
      ultronActive: session.ultronActive,
      chatActive: session.ultronActive,
      chatProvider: session.provider,
      cwd: session.cwd,
      persistentSessionId: session.persistentSessionId,
      durationMs: Date.now() - start,
    };
  }

  complete(params: {
    input: string;
    sessionId: string;
    projectRoot: string;
    ultronActive?: boolean;
  }): TerminalCompleteResponse {
    const raw = params.input;
    const session = this.getSession(params.sessionId || "default", params.projectRoot);
    const inUltron = typeof params.ultronActive === "boolean" ? params.ultronActive : session.ultronActive;

    // 1. Ultron slash commands completion
    if (inUltron && raw.startsWith("/") && !raw.includes(" ")) {
      const matches = ULTRON_SLASH_COMPLETIONS.filter((c) => c.startsWith(raw.toLowerCase()));
      if (matches.length === 1) {
        return { completedInput: `${matches[0]} `, candidates: matches };
      }
      const lcp = longestCommonPrefix(matches);
      return { completedInput: lcp || raw, candidates: matches };
    }

    // Split preserving prefix before last space
    const lastSpace = raw.lastIndexOf(" ");
    const beforeToken = lastSpace === -1 ? "" : raw.slice(0, lastSpace + 1);
    const currentToken = lastSpace === -1 ? raw : raw.slice(lastSpace + 1);
    const firstWord = raw.trim().split(/\s+/)[0]?.toLowerCase() ?? "";

    // 2. First token in shell -> complete common POSIX/Ultron commands
    if (!inUltron && lastSpace === -1) {
      const matches = SHELL_COMMAND_COMPLETIONS.filter((c) =>
        c.toLowerCase().startsWith(currentToken.toLowerCase())
      );
      if (matches.length === 1) {
        return { completedInput: `${matches[0]} `, candidates: matches };
      }
      if (matches.length > 1) {
        return { completedInput: longestCommonPrefix(matches) || raw, candidates: matches };
      }
      return { completedInput: raw, candidates: [] };
    }

    // 3. `ultron <subcommand>` completion
    if (!inUltron && (firstWord === "ultron" || firstWord === "ultron.cmd") && raw.trim().split(/\s+/).length <= 2 && !raw.endsWith(" ")) {
      const matches = ULTRON_SUBCOMMAND_COMPLETIONS.filter((c) =>
        c.toLowerCase().startsWith(currentToken.toLowerCase())
      );
      if (matches.length === 1) {
        return { completedInput: `${beforeToken}${matches[0]} `, candidates: matches };
      }
      if (matches.length > 1) {
        return { completedInput: `${beforeToken}${longestCommonPrefix(matches) || currentToken}`, candidates: matches };
      }
    }

    // 4. Filesystem path completion (Git Bash style, dirs-only for `cd`)
    const dirsOnly = firstWord === "cd";
    const normToken = currentToken.replace(/\\/g, "/");
    const lastSlash = normToken.lastIndexOf("/");
    const dirPart = lastSlash === -1 ? "" : normToken.slice(0, lastSlash + 1);
    const namePrefix = lastSlash === -1 ? normToken : normToken.slice(lastSlash + 1);

    // Support POSIX drive prefix `/d/...` -> `D:/...`
    let searchDir = session.cwd;
    if (dirPart) {
      const posixDrive = dirPart.match(/^\/([a-zA-Z])\/(.*)$/);
      const resolvedPart = posixDrive ? `${posixDrive[1].toUpperCase()}:/${posixDrive[2]}` : dirPart;
      searchDir = path.resolve(session.cwd, resolvedPart);
    }

    if (!fs.existsSync(searchDir) || !fs.statSync(searchDir).isDirectory()) {
      return { completedInput: raw, candidates: [] };
    }

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(searchDir, { withFileTypes: true });
    } catch {
      return { completedInput: raw, candidates: [] };
    }

    const candidates = entries
      .filter((e) => {
        if (dirsOnly && !e.isDirectory()) return false;
        if (!namePrefix && e.name.startsWith(".")) return false;
        return e.name.toLowerCase().startsWith(namePrefix.toLowerCase());
      })
      .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
      .sort((a, b) => a.localeCompare(b));

    if (candidates.length === 0) {
      return { completedInput: raw, candidates: [] };
    }

    if (candidates.length === 1) {
      const completed = `${beforeToken}${dirPart}${candidates[0]}`;
      return { completedInput: completed, candidates };
    }

    const lcp = longestCommonPrefix(candidates);
    const completed = lcp.length > namePrefix.length ? `${beforeToken}${dirPart}${lcp}` : raw;
    return { completedInput: completed, candidates };
  }
}
