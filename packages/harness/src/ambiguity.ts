import { InteractionStyle } from "@ultron/shared";

export interface AmbiguityAnalysis {
  resolvedStyle: "direct" | "conversational";
  score: number; // 0 = completely unambiguous, 100 = very ambiguous
  ambiguous: boolean;
  reasons: string[];
}

const DIRECT_INTENT_PATTERNS: RegExp[] = [
  /^(?:o que [eé]|what is|como funciona|how does|explique|explain|defina|define)\b/i,
  /^(?:qual (?:o |a )?comando|which command|traduza|translate|converta|convert|liste|list|resuma|summarize|calcule|calculate)\b/i,
  /\b(?:regex|express[aã]o regular|comando git|sql query|stack ?trace|traceback|error:|exception)\b/i,
  /https?:\/\/\S+/i,
  /`[^`]+`/,
];

const OPEN_CREATION_PATTERNS: RegExp[] = [
  /\b(?:crie|escreva|fazer|fa[cç]a|redija|monte|elabore)\s+(?:uma?\s+)?(?:mensagem|e-?mail|carta|discurso|texto|convite|apresenta[cç][aã]o|proposta|post|an[uú]ncio)\b/i,
  /\b(?:parabenizar|felicitar|homenagear|convidar|pedir desculpas)\b/i,
  /\b(?:quero|gostaria de|preciso)\s+(?:criar|construir|desenvolver|montar|fazer)\s+(?:uma?\s+)?(?:ferramenta|sistema|app|aplica[cç][aã]o|site|projeto|plano|arquitetura|produto)\b/i,
  /\b(?:pode me ajudar|me ajuda a|me ajude a|preciso de ajuda para)\b/i,
];

const CONCRETE_DETAIL_PATTERNS: RegExp[] = [
  /\b(?:tom\s+(?:formal|informal|amig[aá]vel|descontra[ií]do|carinhoso|profissional|curto|direto))\b/i,
  /\b(?:para\s+(?:whatsapp|e-?mail|linkedin|slack|cart[aã]o|instagram))\b/i,
  /\b(?:chama(?:da|do)?|nome\s+[eé])\s+[A-ZÁÉÍÓÚÂÊÔÃÕÇ][a-záéíóúâêôãõç]+/i,
  /\b(?:em\s+(?:typescript|javascript|python|java|go|rust|sql|bash|powershell|node|react|angular|nestjs))\b/i,
  /\b(?:\d{1,2}h|\d{1,2}:\d{2}|amanh[aã]|segunda|ter[cç]a|quarta|quinta|sexta)\b/i,
];

/**
 * Fast (<1ms, zero-token) prompt ambiguity analyzer.
 * Decides whether a prompt has enough specifics to answer directly ("direct")
 * or is open-ended/missing key parameters and benefits from 2-3 quick clarifying questions ("conversational").
 */
export function analyzePromptAmbiguity(prompt: string): AmbiguityAnalysis {
  const text = prompt.trim();
  if (!text) {
    return {
      resolvedStyle: "direct",
      score: 0,
      ambiguous: false,
      reasons: ["Prompt vazio."],
    };
  }

  let score = 20;
  const reasons: string[] = [];
  const wordCount = text.split(/\s+/).filter(Boolean).length;

  // 1. Direct factual / technical signals push strongly toward "direct"
  for (const pat of DIRECT_INTENT_PATTERNS) {
    if (pat.test(text)) {
      score -= 30;
      reasons.push("Pedido técnico/factual objetivo detectado.");
      break;
    }
  }

  // 2. Open-ended creation / help-seeking requests push toward "conversational"
  let openHits = 0;
  for (const pat of OPEN_CREATION_PATTERNS) {
    if (pat.test(text)) {
      openHits += 1;
    }
  }
  if (openHits > 0) {
    score += Math.min(55, 38 + (openHits - 1) * 14);
    reasons.push("Pedido aberto de criação/planejamento que pode se beneficiar de detalhes.");
  }

  // 3. Concrete details already provided reduce ambiguity
  let detailHits = 0;
  for (const pat of CONCRETE_DETAIL_PATTERNS) {
    if (pat.test(text)) {
      detailHits += 1;
    }
  }
  if (detailHits >= 2) {
    score -= 30;
    reasons.push("Detalhes concretos (tom, canal, nome ou stack) já informados.");
  } else if (detailHits === 1) {
    score -= 12;
  }

  // 4. Very detailed / multi-sentence prompts usually contain full spec
  if (text.length >= 180 || wordCount >= 32) {
    score -= 18;
    reasons.push("Instrução longa/detalhada com especificações suficientes.");
  } else if (wordCount <= 14 && openHits > 0 && detailHits === 0) {
    score += 14;
    reasons.push("Instrução curta sem detalhes de contexto/público/tom.");
  }

  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const ambiguous = clamped >= 55;
  return {
    resolvedStyle: ambiguous ? "conversational" : "direct",
    score: clamped,
    ambiguous,
    reasons: reasons.length > 0 ? reasons : ["Contexto considerado suficiente para resposta direta."],
  };
}

export function resolveInteractionStyle(
  configuredStyle: InteractionStyle,
  prompt: string
): { style: "direct" | "conversational"; analysis?: AmbiguityAnalysis } {
  if (configuredStyle === "direct" || configuredStyle === "conversational") {
    return { style: configuredStyle };
  }
  const analysis = analyzePromptAmbiguity(prompt);
  return { style: analysis.resolvedStyle, analysis };
}
