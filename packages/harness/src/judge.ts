import { ProviderId } from "@ultron/shared";
import { GuardrailsEngine } from "./guardrails.js";
import { ProviderRunner } from "./runner.js";

export interface JudgeReviewResult {
  judgeProvider: ProviderId;
  score: number;
  summary: string;
  rawOutput: string;
}

export function selectCrossModelJudge(
  authorProvider: ProviderId,
  availableProviders: ProviderId[] = ["gemini", "claude", "codex"]
): ProviderId | undefined {
  return availableProviders.find((p) => p !== authorProvider);
}

export function parseJudgeJsonScore(rawText: string): { score: number; summary: string } | null {
  const jsonMatch = rawText.match(/\{[\s\S]*?"score"\s*:\s*(\d+(?:\.\d+)?)[\s\S]*?\}/);
  if (!jsonMatch) {
    return null;
  }
  try {
    const parsed = JSON.parse(jsonMatch[0]) as { score?: number; summary?: string };
    if (typeof parsed.score === "number") {
      return {
        score: Math.max(0, Math.min(100, Math.round(parsed.score))),
        summary: parsed.summary ?? "Avaliação Cross-Model Judge concluída.",
      };
    }
  } catch {
    const num = Number(jsonMatch[1]);
    if (!Number.isNaN(num)) {
      return {
        score: Math.max(0, Math.min(100, Math.round(num))),
        summary: "Score extraído da resposta do Cross-Model Judge.",
      };
    }
  }
  return null;
}

export class CrossModelJudge {
  private readonly runner: ProviderRunner;

  constructor(runner?: ProviderRunner) {
    this.runner = runner ?? new ProviderRunner();
  }

  async review(params: {
    authorProvider: ProviderId;
    task: string;
    responseText: string;
    cwd: string;
    availableProviders?: ProviderId[];
    guardrails?: GuardrailsEngine;
  }): Promise<JudgeReviewResult | null> {
    const judgeProvider = selectCrossModelJudge(
      params.authorProvider,
      params.availableProviders
    );
    if (!judgeProvider) {
      return null;
    }

    const prompt = [
      "Você é o Cross-Model Judge (Nível 3) do Ultron.",
      "Avalie objetivamente a resposta gerada por outro modelo sem editar nenhum arquivo.",
      "Rubrica (0-100): Aderência ao pedido (35), Consistência técnica (25), Completude (25), Edge cases/Segurança (15).",
      'Responda EXCLUSIVAMENTE com um JSON válido no formato: {"score": <0-100>, "summary": "<diagnóstico curto>"}',
      "",
      `TAREFA: ${params.task}`,
      "",
      `RESPOSTA DO AUTOR (${params.authorProvider.toUpperCase()}):`,
      params.responseText.slice(0, 4000),
    ].join("\n");

    const res = await this.runner.runAsync(judgeProvider, prompt, {
      cwd: params.cwd,
      guardrails: params.guardrails,
    });

    if (!res.ok) {
      return null;
    }

    const parsed = parseJudgeJsonScore(res.output);
    if (!parsed) {
      return null;
    }

    return {
      judgeProvider,
      score: parsed.score,
      summary: parsed.summary,
      rawOutput: res.output,
    };
  }
}
