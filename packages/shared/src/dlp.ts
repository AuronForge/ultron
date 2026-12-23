export interface DlpMatch {
  rule: string;
  count: number;
}

export interface DlpResult {
  sanitized: string;
  redactionsCount: number;
  matches: DlpMatch[];
}

interface SecretRule {
  name: string;
  pattern: RegExp;
  replacement: string;
}

const SECRET_RULES: SecretRule[] = [
  {
    name: "private_key_block",
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: "[REDACTED:PRIVATE_KEY]",
  },
  {
    name: "anthropic_api_key",
    pattern: /\bsk-ant-[a-zA-Z0-9_-]{20,}\b/g,
    replacement: "[REDACTED:ANTHROPIC_KEY]",
  },
  {
    name: "openai_api_key",
    pattern: /\bsk-(?:proj-)?[a-zA-Z0-9_-]{20,}\b/g,
    replacement: "[REDACTED:OPENAI_KEY]",
  },
  {
    name: "google_api_key",
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g,
    replacement: "[REDACTED:GOOGLE_API_KEY]",
  },
  {
    name: "aws_access_key",
    pattern: /\bAKIA[0-9A-Z]{16}\b/g,
    replacement: "[REDACTED:AWS_ACCESS_KEY]",
  },
  {
    name: "github_token",
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/g,
    replacement: "[REDACTED:GITHUB_TOKEN]",
  },
  {
    name: "jwt_token",
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    replacement: "[REDACTED:JWT]",
  },
  {
    name: "bearer_token",
    pattern: /(Bearer\s+)[A-Za-z0-9._~+/-]{20,}=*/gi,
    replacement: "$1[REDACTED:BEARER_TOKEN]",
  },
  {
    name: "generic_secret_assignment",
    pattern: /((?:API_KEY|SECRET_KEY|ACCESS_TOKEN|PRIVATE_KEY|PASSWORD|DB_PASSWORD)\s*[:=]\s*["']?)([^\s"']{8,})(["']?)/gi,
    replacement: "$1[REDACTED:SECRET]$3",
  },
];

export function redactSecrets(input: string): DlpResult {
  let sanitized = input;
  const matches: DlpMatch[] = [];
  let redactionsCount = 0;

  for (const rule of SECRET_RULES) {
    const found = sanitized.match(rule.pattern);
    if (found && found.length > 0) {
      redactionsCount += found.length;
      matches.push({ rule: rule.name, count: found.length });
      sanitized = sanitized.replace(rule.pattern, rule.replacement);
    }
  }

  return { sanitized, redactionsCount, matches };
}

export function isSensitiveFilePath(filePath: string, patterns: string[]): boolean {
  const normalized = filePath.replace(/\\/g, "/");
  const baseName = normalized.split("/").pop() ?? normalized;

  for (const pattern of patterns) {
    const escaped = pattern
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*/g, ".*");
    const regex = new RegExp(`^${escaped}$`, "i");
    if (regex.test(baseName) || regex.test(normalized)) {
      return true;
    }
  }
  return false;
}
