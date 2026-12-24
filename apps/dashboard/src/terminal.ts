import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AutonomyMode, ProviderId } from "@ultron/shared";
import {
  AgentStreamEvent,
  createAgentEvent,
  EvaluatorClient,
  GuardrailsEngine,
  LeadOrchestrator,
  loadUltronConfig,
  ProviderRunner,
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
  active: boolean;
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
  projectRoot: string;
  autonomyMode?: AutonomyMode;
}

export interface TerminalExecResponse {
  ok: boolean;
  output: string;
  stderr?: string;
  blockedByGuardrail?: boolean;
  chatActive: boolean;
  chatProvider?: ProviderId;
  chatModel?: string;
  persistentSessionId?: string;
  durationMs: number;
}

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

  private getSession(sessionId: string): TerminalChatSession {
    let s = this.sessions.get(sessionId);
    if (!s) {
      s = { active: false, provider: "claude", history: [] };
      this.sessions.set(sessionId, s);
    }
    return s;
  }

  async execute(req: TerminalExecRequest): Promise<TerminalExecResponse> {
    const start = Date.now();
    const raw = req.command.trim();
    const session = this.getSession(req.sessionId || "default");
    if (req.persistentSessionId && session.persistentSessionId !== req.persistentSessionId) {
      try {
        const sm = new SessionManager(req.projectRoot);
        const ctx = sm.getContext(req.persistentSessionId, 6, false);
        session.persistentSessionId = ctx.session.id;
        session.summary = ctx.summary;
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
        chatActive: session.active,
        chatProvider: session.provider,
        chatModel: session.model,
        durationMs: 0,
      };
    }

    // Active conversational chat session handling
    if (session.active) {
      if (/^\/?(?:sair|encerrar|fechar|tchau|exit|quit)[!.\s]*$/i.test(raw)) {
        session.active = false;
        session.history = [];
        return {
          ok: true,
          output: "Sessão conversacional encerrada. Voltando ao prompt do terminal.",
          chatActive: false,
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
            chatActive: true,
            chatProvider: session.provider,
            chatModel: session.model,
            durationMs: Date.now() - start,
          };
        }
        return {
          ok: false,
          output: "Use: /trocar claude | codex | gemini",
          chatActive: true,
          chatProvider: session.provider,
          durationMs: Date.now() - start,
        };
      }
      if (raw.startsWith("/modelo ")) {
        session.model = raw.slice(8).trim() || undefined;
        return {
          ok: true,
          output: `Modelo ativo alterado para: ${session.model ?? "auto"}`,
          chatActive: true,
          chatProvider: session.provider,
          chatModel: session.model,
          durationMs: Date.now() - start,
        };
      }

      return this.runChatTurn(session, raw, req.projectRoot, guardrails, start);
    }

    // Built-in help & slash commands
    if (raw === "help" || raw === "/help") {
      return {
        ok: true,
        output: [
          "Ultron Web Terminal — Comandos disponíveis:",
          "  <qualquer texto>           Envia direto para a IA (estilo configurado: direct/conversational)",
          "  /direct  |  /conversational Alterna e salva o estilo de resposta",
          "  /trocar <claude|codex|gemini> Troca provedor ativo",
          "  ultron orchestrate --demo  Dispara subagentes paralelos com abas ao vivo",
          "  ultron auth status|env     Status OAuth + Variáveis de Ambiente",
          "  ultron models              Lista modelos dos provedores configurados",
          '  ultron route "<tarefa>"    Simula roteamento calibrado pelo Meta-Harness',
          "  !<comando> ou git status   Executa shell protegido pelo GuardrailsEngine",
          "  clear                      Limpa a tela do terminal",
        ].join("\n"),
        chatActive: false,
        durationMs: Date.now() - start,
      };
    }

    if (raw === "/direct" || raw === "/conversational" || raw === "/conv") {
      const style = raw === "/direct" ? "direct" : "conversational";
      saveUltronConfig({ interactionStyle: style }, { scope: "global", projectRoot: req.projectRoot });
      return {
        ok: true,
        output: `Estilo de interação salvo como: ${style}`,
        chatActive: session.active,
        chatProvider: session.provider,
        durationMs: Date.now() - start,
      };
    }

    // Parse Ultron commands
    const tokens = tokenizeArgs(raw);
    const first = tokens[0]?.toLowerCase();

    if (first === "ultron" || first === "ultron.cmd") {
      const subArgs = tokens.slice(1);
      const sub = subArgs[0];

      // Interactive chat shorthand: `ultron "Crie uma mensagem..."` or `ultron chat ...`
      if (!sub || sub === "chat" || (!ULTRON_SUBCOMMANDS.has(sub) && !sub.startsWith("-"))) {
        const promptText = sub === "chat" ? subArgs.slice(1).join(" ").trim() : subArgs.join(" ").trim();
        const cal = this.evaluator.getRouterCalibration(req.projectRoot);
        const cat = this.router.classify(promptText || "conversa geral");
        const rec = this.router.route(promptText || "conversa geral", {
          learnedBoosts: cal.boosts_by_category[cat] as Partial<Record<ProviderId, number>> | undefined,
        });
        session.active = true;
        session.provider = rec.primary.provider;
        session.model = resolveModelForProvider(session.provider, undefined, req.projectRoot);
        session.history = [];

        if (!promptText) {
          return {
            ok: true,
            output: `Chat interativo iniciado (${session.provider.toUpperCase()}). Digite sua mensagem ou 'sair' para encerrar.`,
            chatActive: true,
            chatProvider: session.provider,
            chatModel: session.model,
            durationMs: Date.now() - start,
          };
        }
        return this.runChatTurn(session, promptText, req.projectRoot, guardrails, start);
      }

      if (sub === "ui") {
        return {
          ok: true,
          output: "O Ultron Dashboard já está ativo nesta interface web!",
          chatActive: false,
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
          chatActive: false,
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

      // Standard Ultron CLI subcommand
      const proc = spawnSync(process.execPath, [CLI_BIN_PATH, ...subArgs, "--project", req.projectRoot], {
        cwd: req.projectRoot,
        encoding: "utf8",
        timeout: 60_000,
        env: { ...process.env, NODE_OPTIONS: process.env.NODE_OPTIONS ?? "--use-system-ca" },
      });

      const out = [proc.stdout, proc.stderr].filter(Boolean).join("\n").trim();
      return {
        ok: proc.status === 0,
        output: out || "(sem saída)",
        chatActive: false,
        durationMs: Date.now() - start,
      };
    }

    // Explicit shell command (!cmd) or known shell binary -> checked by GuardrailsEngine
    const isExplicitShell = raw.startsWith("!");
    const isKnownShell = KNOWN_SHELL_BINARIES.has(first ?? "");

    if (!isExplicitShell && !isKnownShell) {
      // Natural language prompt -> route directly to AI!
      const cfg = loadUltronConfig(req.projectRoot);
      const cal = this.evaluator.getRouterCalibration(req.projectRoot);
      const cat = this.router.classify(raw);
      const rec = this.router.route(raw, {
        learnedBoosts: cal.boosts_by_category[cat] as Partial<Record<ProviderId, number>> | undefined,
      });
      session.provider = cfg.defaultProvider ?? rec.primary.provider;
      session.model = resolveModelForProvider(session.provider, undefined, req.projectRoot);
      session.active = cfg.interactionStyle === "conversational";
      this.emit(
        req.sessionId || "default",
        createAgentEvent({
          type: "router",
          agentId: "main",
          provider: session.provider,
          status: "running",
          text: `Roteado para ${session.provider.toUpperCase()} (categoria: ${cat} · estilo: ${cfg.interactionStyle})`,
        })
      );
      return this.runChatTurn(session, raw, req.projectRoot, guardrails, start, cfg.interactionStyle);
    }

    const shellCmd = isExplicitShell ? raw.slice(1).trim() : raw;
    const guardCheck = guardrails.checkCommand(shellCmd);
    if (!guardCheck.allowed || guardCheck.requiresApproval) {
      this.emit(
        req.sessionId || "default",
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
        chatActive: false,
        durationMs: Date.now() - start,
      };
    }

    this.emit(
      req.sessionId || "default",
      createAgentEvent({
        type: "command",
        agentId: "main",
        status: "running",
        text: `$ ${shellCmd}`,
      })
    );

    const shellProc =
      process.platform === "win32"
        ? spawnSync("powershell.exe", ["-NoProfile", "-Command", shellCmd], {
            cwd: req.projectRoot,
            encoding: "utf8",
            timeout: 30_000,
          })
        : spawnSync("sh", ["-c", shellCmd], {
            cwd: req.projectRoot,
            encoding: "utf8",
            timeout: 30_000,
          });

    const combined = [shellProc.stdout, shellProc.stderr].filter(Boolean).join("\n").trim();
    return {
      ok: shellProc.status === 0,
      output: combined || "(comando finalizado sem saída)",
      chatActive: false,
      durationMs: Date.now() - start,
    };
  }

  private async runChatTurn(
    session: TerminalChatSession,
    userText: string,
    projectRoot: string,
    guardrails: GuardrailsEngine,
    start: number,
    styleOverride?: "direct" | "conversational"
  ): Promise<TerminalExecResponse> {
    const style = styleOverride ?? loadUltronConfig(projectRoot).interactionStyle;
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

        if (style === "direct") {
          session.active = false;
        }
        return {
          ok: true,
          output: res.output,
          chatActive: session.active,
          chatProvider: prov,
          chatModel: model,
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
      chatActive: session.active,
      chatProvider: session.provider,
      persistentSessionId: session.persistentSessionId,
      durationMs: Date.now() - start,
    };
  }
}
