import fs from "node:fs";
import * as pty from "node-pty";

export interface ManagedPty {
  id: string;
  process: pty.IPty;
  scrollback: string;
  listeners: Set<(data: string) => void>;
  exitListeners: Set<(code: number) => void>;
}

const MAX_SCROLLBACK_CHARS = 65_536;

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
      process: proc,
      scrollback: "",
      listeners: new Set(),
      exitListeners: new Set(),
    };

    proc.onData((data) => {
      managed.scrollback += data;
      if (managed.scrollback.length > MAX_SCROLLBACK_CHARS) {
        managed.scrollback = managed.scrollback.slice(-MAX_SCROLLBACK_CHARS);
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
    if (managed) {
      managed.process.write(data);
    }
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
