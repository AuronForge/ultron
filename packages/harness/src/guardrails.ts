import {
  DEFAULT_GUARDRAIL_CONFIG,
  GuardrailConfig,
  isSensitiveFilePath,
  redactSecrets,
} from "@ultron/shared";

export interface GuardrailCheckResult {
  allowed: boolean;
  requiresApproval: boolean;
  reason?: string;
}

export class GuardrailsEngine {
  private readonly config: GuardrailConfig;

  constructor(config?: Partial<GuardrailConfig>) {
    this.config = { ...DEFAULT_GUARDRAIL_CONFIG, ...config };
  }

  getConfig(): GuardrailConfig {
    return this.config;
  }

  checkCommand(command: string): GuardrailCheckResult {
    const normalized = command.trim();
    for (const pattern of this.config.hardDenyPatterns) {
      if (normalized.toLowerCase().includes(pattern.toLowerCase())) {
        return {
          allowed: false,
          requiresApproval: true,
          reason: `Comando bloqueado por Hard Deny guardrail: "${pattern}"`,
        };
      }
    }

    if (this.config.autonomyMode === "safe") {
      return {
        allowed: true,
        requiresApproval: true,
        reason: "Modo 'safe' exige aprovação humana antes de executar comandos.",
      };
    }

    return { allowed: true, requiresApproval: false };
  }

  checkFileWrite(filePath: string, allowedScope?: string[]): GuardrailCheckResult {
    if (isSensitiveFilePath(filePath, this.config.sensitiveFilePatterns)) {
      return {
        allowed: false,
        requiresApproval: true,
        reason: `Escrita bloqueada em arquivo sensível: "${filePath}"`,
      };
    }

    if (allowedScope && allowedScope.length > 0) {
      const normFile = filePath.replace(/\\/g, "/");
      const inScope = allowedScope.some((prefix) =>
        normFile.startsWith(prefix.replace(/\\/g, "/"))
      );
      if (!inScope) {
        return {
          allowed: false,
          requiresApproval: true,
          reason: `Arquivo fora do escopo permitido pela subtarefa: "${filePath}"`,
        };
      }
    }

    return {
      allowed: true,
      requiresApproval: this.config.autonomyMode === "safe",
    };
  }

  checkMerge(validationScore: number, level1Passed: boolean): GuardrailCheckResult {
    if (!level1Passed) {
      return {
        allowed: false,
        requiresApproval: true,
        reason: "Merge bloqueado: validação determinística (Nível 1) falhou.",
      };
    }

    if (validationScore < this.config.minApprovalScore) {
      return {
        allowed: false,
        requiresApproval: true,
        reason: `Merge bloqueado: score ${validationScore} abaixo do mínimo (${this.config.minApprovalScore}).`,
      };
    }

    if (
      this.config.autonomyMode === "autonomous" &&
      validationScore >= this.config.autoMergeScore
    ) {
      return { allowed: true, requiresApproval: false };
    }

    return {
      allowed: true,
      requiresApproval: true,
      reason: `Modo '${this.config.autonomyMode}' requer aprovação humana para merge final.`,
    };
  }

  sanitizeForExternalProvider(text: string): { text: string; redactionsCount: number } {
    if (!this.config.enableDlpRedaction) {
      return { text, redactionsCount: 0 };
    }
    const res = redactSecrets(text);
    return { text: res.sanitized, redactionsCount: res.redactionsCount };
  }
}
