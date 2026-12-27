import fs from "node:fs";
import * as pty from "node-pty";

export type DetectedProvider = "claude" | "codex" | "gemini";

export interface LiveQuotaEvent {
  termId: string;
  cwd: string;
  provider: DetectedProvider;
  reason: string;
  recommendedFallback: DetectedProvider;
}

export interface ManagedPty {
  id: string;
  cwd: string;
  process: pty.IPty;
  scrollback: string;
  activeProvider: DetectedProvider | null;
  inputLineBuffer: string;
  lastQuotaAlertAt: Map<DetectedProvider, number>;
  listeners: Set<(data: string) => void>;
  exitListeners: Set<(code: number) => void>;
  quotaListeners: Set<(event: LiveQuotaEvent) => void>;
}

const MAX_SCROLLBACK_CHARS = 65_536;
const QUOTA_COOLDOWN_MS = 60_000;

const QUOTA_PATTERNS: Record<DetectedProvider, RegExp> = {
  claude: /hit your limit|usage limit reached|rate_limit_error|you['’]ve reached your.{0,40}limit|overloaded_error|\bHTTP\s*429\b/i,
  codex: /insufficient_quota|usage_limit_reached|rate limit reached|429 Too Many Requests|quota exceeded/i,
  gemini: /RESOURCE_EXHAUSTED|quota exceeded|out of quota|rate limit exceeded|\bHTTP\s*429\b/i,
};

function stripAnsi(input: string): string {
  return input
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
}

function pickFallback(provider: DetectedProvider): DetectedProvider {
  if (provider === "claude") return "gemini";
  if (provider === "gemini") return "codex";
  return "claude";
}

function resolveDefaultShell(): { shell: string; args: string[] } {
  if (process.platform === "win32") {
    const gitBashCandidates = [
      "C:\\Program Files\\Git\\bin\\bash.exe",
      "C:\\Program Files\\Git\\usr\\bin\\bash.exe",
      "C:\\Program Files (x86)\\Git\\bin\\bash.exe",
    ];
    for (const candidate of gitBashCandidates) {
      if (fs.existsSync(candidate)) {
        return { shell: candidate, args: ["--login", "-i"] };
      }
    }
    return { shell: "powershell.exe", args: ["-NoLogo"] };
  }
  return { shell: process.env.SHELL || "/bin/bash", args: ["-i"] };
}

export class PtyTerminalManager {
  private readonly ptys = new Map<string, ManagedPty>();
  private readonly defaultCwd: string;

  constructor(defaultCwd: string) {
    this.defaultCwd = defaultCwd;
  }

  getOrCreate(id: string, cols = 100, rows = 30, cwd?: string): ManagedPty {
    const existing = this.ptys.get(id);
    if (existing) {
      try {
        existing.process.resize(Math.max(20, cols), Math.max(5, rows));
      } catch {
        // Ignore transient resize errors
      }
      return existing;
    }

    const { shell, args } = resolveDefaultShell();
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (typeof v === "string") env[k] = v;
    }
    env.TERM = "xterm-256color";
    env.COLORTERM = "truecolor";
    env.TERM_PROGRAM = "ultron";
    if (!env.NODE_OPTIONS) {
      env.NODE_OPTIONS = "--use-system-ca";
    }

    const targetCwd = cwd && fs.existsSync(cwd) && fs.statSync(cwd).isDirectory() ? cwd : this.defaultCwd;
    const proc = pty.spawn(shell, args, {
      name: "xterm-256color",
      cols: Math.max(20, cols),
      rows: Math.max(5, rows),
      cwd: targetCwd,
      env,
      useConpty: process.platform === "win32",
    });

    const managed: ManagedPty = {
      id,
      cwd: targetCwd,
      process: proc,
      scrollback: "",
      activeProvider: null,
      inputLineBuffer: "",
      lastQuotaAlertAt: new Map(),
      listeners: new Set(),
      exitListeners: new Set(),
      quotaListeners: new Set(),
    };

    proc.onData((data) => {
      managed.scrollback += data;
      if (managed.scrollback.length > MAX_SCROLLBACK_CHARS) {
        managed.scrollback = managed.scrollback.slice(-MAX_SCROLLBACK_CHARS);
      }

      // Live provider banner detection + ANSI-stripped Quota Guard scanner
      const clean = stripAnsi(data);
      if (/Claude Code v\d/i.test(clean)) {
        managed.activeProvider = "claude";
      } else if (/OpenAI Codex|codex-cli/i.test(clean)) {
        managed.activeProvider = "codex";
      } else if (/Antigravity CLI|agy\s+v\d/i.test(clean)) {
        managed.activeProvider = "gemini";
      } else if (/(?:UCRT64|MINGW64|MINGW32)\s+\/[^\r\n]*\r?\n\$\s*$/.test(clean)) {
        // Returned to Git Bash top-level prompt
        managed.activeProvider = null;
      }

      if (managed.activeProvider) {
        const provider = managed.activeProvider;
        const match = clean.match(QUOTA_PATTERNS[provider]);
        if (match) {
          const now = Date.now();
          const lastAt = managed.lastQuotaAlertAt.get(provider) ?? 0;
          if (now - lastAt >= QUOTA_COOLDOWN_MS) {
            managed.lastQuotaAlertAt.set(provider, now);
            const matchedLine =
              clean
                .split(/\r?\n/)
                .map((l) => l.trim())
                .find((l) => QUOTA_PATTERNS[provider].test(l)) || match[0];
            const event: LiveQuotaEvent = {
              termId: id,
              cwd: managed.cwd,
              provider,
              reason: matchedLine.slice(0, 180),
              recommendedFallback: pickFallback(provider),
            };
            for (const qListener of managed.quotaListeners) {
              try {
                qListener(event);
              } catch {
                // Ignore broken subscriber
              }
            }
          }
        }
      }

      for (const listener of managed.listeners) {
        try {
          listener(data);
        } catch {
          // Ignore broken subscriber
        }
      }
    });

    proc.onExit(({ exitCode }) => {
      for (const cb of managed.exitListeners) {
        try {
          cb(exitCode);
        } catch {
          // Ignore
        }
      }
      this.ptys.delete(id);
    });

    this.ptys.set(id, managed);
    return managed;
  }

  write(id: string, data: string): void {
    const managed = this.ptys.get(id);
    if (!managed) return;

    // Track typed commands so we know which AI CLI is active in this pane
    for (const ch of data) {
      if (ch === "\r" || ch === "\n") {
        const cmd = managed.inputLineBuffer.trim();
        managed.inputLineBuffer = "";
        if (/^(?:ultron(?:\.cmd)?\s+)?claude(?:\.cmd)?(?:\s|$)/i.test(cmd)) {
          managed.activeProvider = "claude";
        } else if (/^codex(?:\.cmd)?(?:\s|$)/i.test(cmd)) {
          managed.activeProvider = "codex";
        } else if (/^agy(?:\.exe)?(?:\s|$)/i.test(cmd)) {
          managed.activeProvider = "gemini";
        } else if (/^(?:exit|quit|\/exit)$/i.test(cmd)) {
          managed.activeProvider = null;
        }
      } else if (ch === "\x7f" || ch === "\b") {
        managed.inputLineBuffer = managed.inputLineBuffer.slice(0, -1);
      } else if (ch === "\x03") {
        managed.inputLineBuffer = "";
      } else if (ch >= " ") {
        managed.inputLineBuffer = (managed.inputLineBuffer + ch).slice(-120);
      }
    }

    managed.process.write(data);
  }

  resize(id: string, cols: number, rows: number): void {
    const managed = this.ptys.get(id);
    if (managed) {
      try {
        managed.process.resize(Math.max(20, cols), Math.max(5, rows));
      } catch {
        // Ignore resize race
      }
    }
  }

  kill(id: string): boolean {
    const managed = this.ptys.get(id);
    if (!managed) return false;
    try {
      managed.process.kill();
    } catch {
      // Ignore already exited
    }
    this.ptys.delete(id);
    return true;
  }

  listActiveIds(): string[] {
    return Array.from(this.ptys.keys());
  }

  killAll(): void {
    for (const id of Array.from(this.ptys.keys())) {
      this.kill(id);
    }
  }
}
