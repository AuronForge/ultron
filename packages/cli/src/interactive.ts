import { stdin as input, stdout as output } from "node:process";
import readline from "node:readline/promises";
import { InteractionStyle, ProviderId } from "@ultron/shared";
import {
  EvaluatorClient,
  formatMcpAwarenessDirective,
  GuardrailsEngine,
  loadUltronConfig,
  McpMemoryClient,
  ProviderRunner,
  resolveInteractionStyle,
  resolveModelForProvider,
  TaskRouter,
  writeUnifiedMcpConfig,
} from "@ultron/harness";

interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

export interface InteractiveChatOptions {
  initialPrompt?: string;
  projectRoot: string;
  provider?: ProviderId;
  model?: string;
  includeProjectContext?: boolean;
  interactionStyle?: InteractionStyle;
}

function buildConversationalPrompt(
  history: ChatTurn[],
  style: InteractionStyle,
  projectContextMarkdown?: string
): string {
  const latestUserText = [...history].reverse().find((t) => t.role === "user")?.content ?? "";
  const effective = resolveInteractionStyle(style, latestUserText).style;
  const systemLines = [
    "Você é o Ultron, assistente inteligente multi-provedor no terminal.",
    "Regras de conversa:",
    "- Seja natural, claro e direto, respondendo no mesmo idioma do usuário.",
    effective === "direct"
      ? "- MODO DIRETO ATIVO: entregue imediatamente a resposta final completa e pronta para uso, sem fazer perguntas de clarificação."
      : "- MODO CONVERSACIONAL ATIVO: se faltarem detalhes importantes (nome, tom, contexto), faça primeiro de 1 a 3 perguntas curtas antes de entregar a versão final.",
    "- Não mencione detalhes internos de arquivos, git ou checkpoints a menos que o usuário peça sobre código.",
  ];

  if (projectContextMarkdown) {
    systemLines.push("", "## Contexto do Projeto (solicitado via --context)", projectContextMarkdown);
  }

  const transcript = history
    .map((t) => (t.role === "user" ? `Usuário: ${t.content}` : `Ultron: ${t.content}`))
    .join("\n\n");

  return `${systemLines.join("\n")}\n\n## Conversa Atual\n${transcript}\n\nUltron:`;
}

export async function runInteractiveChat(options: InteractiveChatOptions): Promise<void> {
  const router = new TaskRouter();
  const runner = new ProviderRunner();
  const guardrails = new GuardrailsEngine();
  const evaluator = new EvaluatorClient();
  const memory = new McpMemoryClient(options.projectRoot);

  const calibration = evaluator.getRouterCalibration(options.projectRoot);
  const firstText = options.initialPrompt?.trim() ?? "";
  const category = router.classify(firstText || "conversa geral");
  const learnedBoosts = calibration.boosts_by_category[category] as
    | Partial<Record<ProviderId, number>>
    | undefined;
  const rec = router.route(firstText || "conversa geral", { learnedBoosts });

  const cfg = loadUltronConfig(options.projectRoot);
  const style: InteractionStyle = options.interactionStyle ?? cfg.interactionStyle;
  let activeProvider: ProviderId = options.provider ?? cfg.defaultProvider ?? rec.primary.provider;
  let activeModel: string | undefined = resolveModelForProvider(
    activeProvider,
    options.model,
    options.projectRoot
  );
  const fallbackOrder: ProviderId[] = Array.from(
    new Set<ProviderId>([
      activeProvider,
      rec.primary.provider,
      ...rec.fallbacks.map((f) => f.provider),
      "claude",
      "codex",
      "gemini",
    ])
  );

  const history: ChatTurn[] = [];
  const rl = readline.createInterface({ input, output });

  let lastSigintAt = 0;
  const handleSigint = (): void => {
    const now = Date.now();
    if (now - lastSigintAt <= 3000) {
      console.log("\nEncerrando Ultron. Até logo!");
      rl.close();
      process.exit(0);
    }
    lastSigintAt = now;
    console.log("\nSe quiser sair, clique novamente em Ctrl + C (ou digite /sair).");
    rl.prompt(true);
  };

  rl.on("SIGINT", handleSigint);
  process.on("SIGINT", handleSigint);

  console.log(
    `\nUltron Chat Interativo · Provedor: ${activeProvider.toUpperCase()}${activeModel ? ` (${activeModel})` : ""}`
  );
  console.log(`Comandos: /trocar <claude|codex|gemini> | /modelo <id> | /sair | Ctrl+C (2x para sair)\n`);

  async function sendTurn(userText: string): Promise<void> {
    history.push({ role: "user", content: userText });

    let projectContextMarkdown: string | undefined;
    if (options.includeProjectContext) {
      try {
        const handoff = memory.callTool<{ markdown: string }>("prepare_handoff", {
          target_provider: activeProvider,
          task: userText,
        });
        projectContextMarkdown = handoff.markdown;
      } catch {
        // Ignore if project memory is not initialized
      }
    }

    const mcpHub = writeUnifiedMcpConfig(options.projectRoot, {
      excludeSources: ["claude", "project"],
    });
    const mcpNotice = formatMcpAwarenessDirective(mcpHub.servers);
    const prompt = [
      mcpNotice,
      buildConversationalPrompt(history, style, projectContextMarkdown),
    ]
      .filter(Boolean)
      .join("\n\n");
    const providersToTry: ProviderId[] = [
      activeProvider,
      ...fallbackOrder.filter((p) => p !== activeProvider),
    ];

    for (let i = 0; i < providersToTry.length; i++) {
      const prov = providersToTry[i];
      const model =
        prov === activeProvider
          ? activeModel
          : resolveModelForProvider(prov, undefined, options.projectRoot);

      process.stdout.write(`\n[Ultron · ${prov.toUpperCase()}] pensando...\r`);
      const res = await runner.runAsync(prov, prompt, {
        cwd: options.projectRoot,
        model,
        mcpConfigPath: mcpHub.extraServers.length > 0 ? mcpHub.configPath : undefined,
        mcpServerNames: mcpHub.servers.map((s) => s.name),
        guardrails,
      });

      if (res.ok && res.output) {
        activeProvider = prov;
        activeModel = model;
        history.push({ role: "assistant", content: res.output });
        console.log(`\nUltron (${prov.toUpperCase()}):\n${res.output}\n`);
        return;
      }

      if (i < providersToTry.length - 1) {
        console.error(
          `\n[Ultron Fallback] ${prov.toUpperCase()} indisponível; mantendo contexto e continuando em ${providersToTry[i + 1].toUpperCase()}...`
        );
      } else {
        console.error(`\n[Ultron Erro] Nenhum provedor respondeu: ${res.stderr || res.output}\n`);
      }
    }
  }

  try {
    if (firstText) {
      await sendTurn(firstText);
      // In direct mode with an initial prompt, return immediately without entering a chat loop
      if (style === "direct") {
        return;
      }
    }

    while (true) {
      let line: string;
      try {
        line = await rl.question("Você > ");
      } catch {
        break;
      }

      const trimmed = line.trim();
      lastSigintAt = 0;
      if (!trimmed) {
        continue;
      }
      if (/^\/?(?:sair|encerrar|fechar|tchau|exit|quit)[!.\s]*$/i.test(trimmed)) {
        console.log("Encerrando Ultron. Até logo!");
        break;
      }
      if (trimmed.startsWith("/trocar ")) {
        const nextProv = trimmed.slice(8).trim() as ProviderId;
        if (["claude", "codex", "gemini"].includes(nextProv)) {
          activeProvider = nextProv;
          activeModel = resolveModelForProvider(activeProvider, undefined, options.projectRoot);
          console.log(
            `Provedor alterado para ${activeProvider.toUpperCase()}${activeModel ? ` (${activeModel})` : ""} (contexto preservado).\n`
          );
        } else {
          console.log("Use: /trocar claude | codex | gemini\n");
        }
        continue;
      }
      if (trimmed.startsWith("/modelo ")) {
        activeModel = trimmed.slice(8).trim() || undefined;
        console.log(`Modelo ativo alterado para: ${activeModel ?? "auto"}\n`);
        continue;
      }

      await sendTurn(trimmed);
    }
  } finally {
    process.off("SIGINT", handleSigint);
    rl.close();
  }
}
