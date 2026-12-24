import { spawnSync } from "node:child_process";
import { stdin as input, stdout as output } from "node:process";
import readline from "node:readline/promises";
import { ProviderId } from "@ultron/shared";
import {
  AgentStreamEvent,
  EvaluatorClient,
  GuardrailsEngine,
  LeadOrchestrator,
  listAvailableModels,
  ProviderRunner,
  resolveModelForProvider,
  TaskRouter,
} from "@ultron/harness";

const ANSI = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  cyan: "\x1b[38;2;0;166;226m",
  sky: "\x1b[38;2;113;209;246m",
  gold: "\x1b[38;2;255;196;0m",
  green: "\x1b[38;2;16;185;129m",
  red: "\x1b[38;2;239;68;68m",
};

interface SubagentRecord {
  id: string;
  title: string;
  provider?: ProviderId;
  status: string;
  score?: number;
  logs: string[];
  output: string;
}

export async function runUltronTui(projectRoot: string): Promise<void> {
  const router = new TaskRouter();
  const runner = new ProviderRunner();
  const guardrails = new GuardrailsEngine({ autonomyMode: "assisted" });
  const evaluator = new EvaluatorClient();

  let activeProvider: ProviderId = "claude";
  let activeModel = resolveModelForProvider(activeProvider, undefined, projectRoot);
  const subagents = new Map<string, SubagentRecord>();
  const subagentOrder: string[] = [];
  const chatHistory: Array<{ role: "user" | "assistant"; content: string }> = [];

  const rl = readline.createInterface({ input, output });
  let lastSigintAt = 0;

  const handleSigint = (): void => {
    const now = Date.now();
    if (now - lastSigintAt <= 3000) {
      console.log(`\n${ANSI.cyan}Encerrando Ultron TUI. Até logo!${ANSI.reset}`);
      rl.close();
      process.exit(0);
    }
    lastSigintAt = now;
    console.log(`\n${ANSI.gold}Se quiser sair, clique novamente em Ctrl + C (ou digite /sair).${ANSI.reset}`);
  };
  rl.on("SIGINT", handleSigint);
  process.on("SIGINT", handleSigint);

  function printBanner(): void {
    console.log(
      `\n${ANSI.cyan}${ANSI.bold}◆ ULTRON TUI v0.4.0${ANSI.reset} ${ANSI.dim}| by AuronForge · assisted mode · provider: ${activeProvider.toUpperCase()}${ANSI.reset}`
    );
    console.log(
      `${ANSI.dim}  Comandos: /demo (DAG paralelo) · /agents · /1../9 (inspecionar subagente) · /trocar <prov> · /models · !<cmd> · /sair${ANSI.reset}\n`
    );
  }

  function handleLiveEvent(ev: AgentStreamEvent): void {
    const color =
      ev.status === "done"
        ? ANSI.green
        : ev.status === "warn"
          ? ANSI.gold
          : ev.status === "error"
            ? ANSI.red
            : ANSI.sky;
    const glyph = ev.status === "done" ? "✓" : ev.status === "warn" ? "▲" : ev.status === "error" ? "✕" : "▸";
    console.log(`  ${color}${glyph} [${ev.agentId}]${ANSI.reset} ${ev.text}`);

    if (ev.agentId !== "main") {
      let rec = subagents.get(ev.agentId);
      if (!rec) {
        rec = {
          id: ev.agentId,
          title: ev.title ?? ev.agentId,
          provider: ev.provider,
          status: ev.status ?? "running",
          logs: [],
          output: "",
        };
        subagents.set(ev.agentId, rec);
        subagentOrder.push(ev.agentId);
      }
      rec.status = ev.status ?? rec.status;
      if (ev.provider) rec.provider = ev.provider;
      if (ev.score !== undefined) rec.score = ev.score;
      rec.logs.push(ev.text);
      if (ev.output) rec.output = ev.output;
    }
  }

  function printSubagentsBar(): void {
    if (subagentOrder.length === 0) {
      console.log(`${ANSI.dim}  Nenhum subagente executado ainda. Rode /demo para disparar em paralelo.${ANSI.reset}\n`);
      return;
    }
    console.log(`\n${ANSI.cyan}Subagentes registrados (digite /1, /2... para inspecionar):${ANSI.reset}`);
    subagentOrder.forEach((id, idx) => {
      const r = subagents.get(id)!;
      const badge = r.status === "done" ? `${ANSI.green}✓` : r.status === "error" ? `${ANSI.red}✕` : `${ANSI.gold}●`;
      const score = r.score !== undefined ? ` · ${r.score}/100` : "";
      console.log(`  [${idx + 1}] ${badge} ${r.id}${ANSI.reset} (${(r.provider ?? "?").toUpperCase()}${score}) — ${r.title}`);
    });
    console.log("");
  }

  printBanner();

  try {
    while (true) {
      let line: string;
      try {
        line = await rl.question(`${ANSI.cyan}ultron (${activeProvider})${ANSI.reset} > `);
      } catch {
        break;
      }

      const trimmed = line.trim();
      lastSigintAt = 0;
      if (!trimmed) continue;

      if (/^\/?(?:sair|encerrar|fechar|tchau|exit|quit)[!.\s]*$/i.test(trimmed)) {
        console.log(`${ANSI.cyan}Encerrando Ultron TUI. Até logo!${ANSI.reset}`);
        break;
      }

      if (trimmed === "/agents") {
        printSubagentsBar();
        continue;
      }

      if (/^\/\d+$/.test(trimmed)) {
        const idx = Number(trimmed.slice(1)) - 1;
        const id = subagentOrder[idx];
        if (!id) {
          console.log(`${ANSI.gold}Subagente #${idx + 1} não encontrado. Use /agents.${ANSI.reset}\n`);
          continue;
        }
        const rec = subagents.get(id)!;
        console.log(`\n${ANSI.cyan}${ANSI.bold}=== Subagente [${idx + 1}] ${rec.id} (${rec.title}) ===${ANSI.reset}`);
        console.log(`${ANSI.dim}Provedor: ${rec.provider?.toUpperCase()} | Status: ${rec.status} | Score: ${rec.score ?? "N/A"}/100${ANSI.reset}`);
        console.log(`\n${rec.output || rec.logs.join("\n")}\n`);
        continue;
      }

      if (trimmed === "/models") {
        const groups = listAvailableModels({ projectRoot });
        for (const g of groups) {
          console.log(`  ${ANSI.sky}${g.displayName}${ANSI.reset}: ${g.models.map((m) => m.id).join(", ")}`);
        }
        console.log("");
        continue;
      }

      if (trimmed.startsWith("/trocar ")) {
        const prov = trimmed.slice(8).trim() as ProviderId;
        if (["claude", "codex", "gemini"].includes(prov)) {
          activeProvider = prov;
          activeModel = resolveModelForProvider(prov, undefined, projectRoot);
          console.log(`${ANSI.green}Provedor ativo: ${prov.toUpperCase()}${activeModel ? ` (${activeModel})` : ""}${ANSI.reset}\n`);
        } else {
          console.log(`${ANSI.gold}Use: /trocar claude | codex | gemini${ANSI.reset}\n`);
        }
        continue;
      }

      if (trimmed === "/demo") {
        console.log(`\n${ANSI.cyan}◆ Disparando DAG paralelo ao vivo...${ANSI.reset}`);
        const orchestrator = new LeadOrchestrator({
          projectRoot,
          autonomyMode: "assisted",
          maxParallelSubagents: 3,
          onLog: () => {},
          onEvent: handleLiveEvent,
        });
        await orchestrator.execute({
          goal: "Auditoria paralela via Ultron TUI",
          subtasks: [
            {
              id: "claude-arch",
              title: "Claude · Guardrails",
              prompt: "Resuma em 2 bullets curtos os guardrails em packages/harness/src/guardrails.ts sem editar arquivos.",
              mode: "read",
              provider: "claude",
            },
            {
              id: "gemini-router",
              title: "Gemini · Router",
              prompt: "Resuma em 2 bullets curtos como o TaskRouter funciona em packages/harness/src/router.ts sem editar arquivos.",
              mode: "read",
              provider: "gemini",
            },
          ],
        });
        printSubagentsBar();
        continue;
      }

      if (trimmed.startsWith("!")) {
        const cmd = trimmed.slice(1).trim();
        const check = guardrails.checkCommand(cmd);
        if (!check.allowed || check.requiresApproval) {
          console.log(`${ANSI.gold}[Guardrail Bloqueado] ${check.reason}${ANSI.reset}\n`);
          continue;
        }
        console.log(`${ANSI.dim}▸ Executando: ${cmd}${ANSI.reset}`);
        const proc =
          process.platform === "win32"
            ? spawnSync("powershell.exe", ["-NoProfile", "-Command", cmd], { cwd: projectRoot, encoding: "utf8" })
            : spawnSync("sh", ["-c", cmd], { cwd: projectRoot, encoding: "utf8" });
        console.log((proc.stdout || proc.stderr || "(sem saída)").trim() + "\n");
        continue;
      }

      // Natural language prompt -> conversational turn with live status
      chatHistory.push({ role: "user", content: trimmed });
      const cal = evaluator.getRouterCalibration(projectRoot);
      const cat = router.classify(trimmed);
      const rec = router.route(trimmed, {
        learnedBoosts: cal.boosts_by_category[cat] as Partial<Record<ProviderId, number>> | undefined,
      });
      console.log(`${ANSI.sky}▸ [${activeProvider.toUpperCase()}] categoria=${cat} · pensando...${ANSI.reset}`);
      const transcript = chatHistory
        .map((t) => (t.role === "user" ? `Usuário: ${t.content}` : `Ultron: ${t.content}`))
        .join("\n\n");
      const prompt = `Você é o Ultron TUI. Se faltarem detalhes importantes, faça 1 a 3 perguntas curtas antes da resposta final.\n\n${transcript}\n\nUltron:`;

      const res = await runner.runAsync(activeProvider, prompt, {
        cwd: projectRoot,
        model: activeModel,
        guardrails,
      });

      if (res.ok && res.output) {
        chatHistory.push({ role: "assistant", content: res.output });
        console.log(`\n${ANSI.bold}Ultron (${activeProvider.toUpperCase()}):${ANSI.reset}\n${res.output}\n`);
      } else {
        console.log(`${ANSI.red}✕ Falha em ${activeProvider.toUpperCase()} (sugestão: /trocar ${rec.fallbacks[0]?.provider ?? "gemini"})${ANSI.reset}\n`);
      }
    }
  } finally {
    process.off("SIGINT", handleSigint);
    rl.close();
  }
}
