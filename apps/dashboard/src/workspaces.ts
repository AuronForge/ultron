import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface RegisteredWorkspace {
  id: string;
  name: string;
  path: string;
  color: string;
  lastOpenedAt: string;
}

export interface WorkspaceWithMeta extends RegisteredWorkspace {
  exists: boolean;
  isGitRepo: boolean;
  branch: string;
}

interface WorkspacesStoreFile {
  activeWorkspaceId: string | null;
  workspaces: RegisteredWorkspace[];
}

const DEFAULT_COLORS = ["#00A6E2", "#FFC400", "#10B981", "#C084FC", "#F97316"];

function normalizePath(p: string): string {
  return path.resolve(p).replace(/[\\/]+$/, (m, offset) => (offset === 2 && /^[A-Za-z]:/.test(p) ? "\\" : ""));
}

function samePath(a: string, b: string): boolean {
  if (process.platform === "win32") {
    return normalizePath(a).toLowerCase() === normalizePath(b).toLowerCase();
  }
  return normalizePath(a) === normalizePath(b);
}

function detectGitBranch(dirPath: string): { isGitRepo: boolean; branch: string } {
  if (!fs.existsSync(dirPath)) return { isGitRepo: false, branch: "" };
  try {
    const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: dirPath,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    }).trim();
    return { isGitRepo: true, branch };
  } catch {
    return { isGitRepo: false, branch: "" };
  }
}

export class WorkspaceRegistry {
  private readonly storePath: string;
  private state: WorkspacesStoreFile;

  constructor(initialProjectRoot: string) {
    this.storePath = path.join(os.homedir(), ".ultron", "workspaces.json");
    this.state = this.load();
    this.ensureRegistered(initialProjectRoot, true);
  }

  private load(): WorkspacesStoreFile {
    if (!fs.existsSync(this.storePath)) {
      return { activeWorkspaceId: null, workspaces: [] };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.storePath, "utf8")) as Partial<WorkspacesStoreFile>;
      return {
        activeWorkspaceId: typeof parsed.activeWorkspaceId === "string" ? parsed.activeWorkspaceId : null,
        workspaces: Array.isArray(parsed.workspaces) ? parsed.workspaces : [],
      };
    } catch {
      return { activeWorkspaceId: null, workspaces: [] };
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
    fs.writeFileSync(this.storePath, JSON.stringify(this.state, null, 2) + "\n", "utf8");
  }

  ensureRegistered(dirPath: string, setActiveIfNone = false): RegisteredWorkspace {
    const resolved = normalizePath(dirPath);
    const existing = this.state.workspaces.find((w) => samePath(w.path, resolved));
    if (existing) {
      if (setActiveIfNone && !this.state.activeWorkspaceId) {
        this.state.activeWorkspaceId = existing.id;
        this.save();
      }
      return existing;
    }

    const id = `ws_${crypto.randomBytes(3).toString("hex")}`;
    const color = DEFAULT_COLORS[this.state.workspaces.length % DEFAULT_COLORS.length];
    const ws: RegisteredWorkspace = {
      id,
      name: path.basename(resolved) || resolved,
      path: resolved,
      color,
      lastOpenedAt: new Date().toISOString(),
    };
    this.state.workspaces.unshift(ws);
    if (setActiveIfNone || !this.state.activeWorkspaceId) {
      this.state.activeWorkspaceId = ws.id;
    }
    this.save();
    return ws;
  }

  list(): WorkspaceWithMeta[] {
    return this.state.workspaces.map((w) => {
      const exists = fs.existsSync(w.path) && fs.statSync(w.path).isDirectory();
      const git = exists ? detectGitBranch(w.path) : { isGitRepo: false, branch: "" };
      return {
        ...w,
        exists,
        isGitRepo: git.isGitRepo,
        branch: git.branch,
      };
    });
  }

  getActive(): WorkspaceWithMeta {
    const all = this.list();
    const found = all.find((w) => w.id === this.state.activeWorkspaceId && w.exists);
    if (found) return found;
    const firstValid = all.find((w) => w.exists) ?? all[0];
    if (firstValid) {
      this.state.activeWorkspaceId = firstValid.id;
      this.save();
      return firstValid;
    }
    const fallback = this.ensureRegistered(process.cwd(), true);
    return { ...fallback, exists: true, ...detectGitBranch(fallback.path) };
  }

  add(inputPath: string, customName?: string, color?: string): WorkspaceWithMeta {
    const resolved = normalizePath(inputPath.trim());
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error(`Diretório não encontrado: ${resolved}`);
    }

    const existing = this.state.workspaces.find((w) => samePath(w.path, resolved));
    if (existing) {
      if (customName && customName.trim()) existing.name = customName.trim().slice(0, 60);
      if (color && /^#[0-9a-fA-F]{3,6}$/.test(color)) existing.color = color;
      existing.lastOpenedAt = new Date().toISOString();
      this.state.activeWorkspaceId = existing.id;
      this.save();
      return this.getActive();
    }

    const id = `ws_${crypto.randomBytes(3).toString("hex")}`;
    const safeColor =
      color && /^#[0-9a-fA-F]{3,6}$/.test(color)
        ? color
        : DEFAULT_COLORS[this.state.workspaces.length % DEFAULT_COLORS.length];

    const ws: RegisteredWorkspace = {
      id,
      name: (customName && customName.trim() ? customName.trim() : path.basename(resolved) || resolved).slice(0, 60),
      path: resolved,
      color: safeColor,
      lastOpenedAt: new Date().toISOString(),
    };
    this.state.workspaces.unshift(ws);
    this.state.activeWorkspaceId = ws.id;
    this.save();
    return this.getActive();
  }

  select(id: string): WorkspaceWithMeta {
    const found = this.state.workspaces.find((w) => w.id === id);
    if (!found) {
      throw new Error(`Workspace não encontrado: ${id}`);
    }
    if (!fs.existsSync(found.path) || !fs.statSync(found.path).isDirectory()) {
      throw new Error(`O diretório deste workspace não existe mais: ${found.path}`);
    }
    found.lastOpenedAt = new Date().toISOString();
    this.state.activeWorkspaceId = found.id;
    this.save();
    return this.getActive();
  }

  remove(id: string): { deleted: boolean; activeWorkspace: WorkspaceWithMeta } {
    if (this.state.workspaces.length <= 1) {
      throw new Error("Pelo menos 1 workspace deve permanecer cadastrado.");
    }
    const idx = this.state.workspaces.findIndex((w) => w.id === id);
    if (idx === -1) {
      return { deleted: false, activeWorkspace: this.getActive() };
    }
    this.state.workspaces.splice(idx, 1);
    if (this.state.activeWorkspaceId === id) {
      this.state.activeWorkspaceId = this.state.workspaces[0]?.id ?? null;
    }
    this.save();
    return { deleted: true, activeWorkspace: this.getActive() };
  }
}

export function browseDirectory(targetDir?: string): {
  current: string;
  parent: string | null;
  directories: Array<{ name: string; path: string; isGitRepo: boolean }>;
} {
  const resolved = targetDir && targetDir.trim() ? normalizePath(targetDir.trim()) : normalizePath(process.cwd());
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error(`Diretório inválido: ${resolved}`);
  }
  const parentDir = path.dirname(resolved);
  const parent = samePath(parentDir, resolved) ? null : parentDir;

  const entries = fs.readdirSync(resolved, { withFileTypes: true });
  const directories: Array<{ name: string; path: string; isGitRepo: boolean }> = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith(".") && entry.name !== ".gemini") continue;
    if (entry.name === "node_modules" || entry.name === "$RECYCLE.BIN" || entry.name === "System Volume Information") {
      continue;
    }
    const full = path.join(resolved, entry.name);
    let isGitRepo = false;
    try {
      isGitRepo = fs.existsSync(path.join(full, ".git"));
    } catch {
      // Ignore permission errors
    }
    directories.push({ name: entry.name, path: full, isGitRepo });
  }
  directories.sort((a, b) => Number(b.isGitRepo) - Number(a.isGitRepo) || a.name.localeCompare(b.name));
  return { current: resolved, parent, directories: directories.slice(0, 120) };
}
