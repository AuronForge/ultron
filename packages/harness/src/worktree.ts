import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export interface WorktreeHandle {
  subtaskId: string;
  branchName: string;
  worktreePath: string;
}

export class GitWorktreeManager {
  private readonly repoRoot: string;
  private readonly baseDir: string;

  constructor(repoRoot: string) {
    this.repoRoot = path.resolve(repoRoot);
    this.baseDir = path.join(this.repoRoot, ".ultron", "worktrees");
  }

  create(runId: string, subtaskId: string): WorktreeHandle {
    const safeSubtask = subtaskId.replace(/[^a-zA-Z0-9_-]/g, "_");
    const branchName = `ultron/${runId}/${safeSubtask}`;
    const worktreePath = path.join(this.baseDir, `${runId}_${safeSubtask}`);

    fs.mkdirSync(this.baseDir, { recursive: true });
    execFileSync("git", ["worktree", "add", "-b", branchName, worktreePath, "HEAD"], {
      cwd: this.repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });

    return { subtaskId, branchName, worktreePath };
  }

  getChangedFiles(worktreePath: string): string[] {
    const out = execFileSync("git", ["status", "--porcelain"], {
      cwd: worktreePath,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return out
      .split(/\r?\n/)
      .filter((l) => l.length > 3)
      .map((l) => l.slice(3).trim());
  }

  commitChanges(handle: WorktreeHandle, message: string): boolean {
    const changed = this.getChangedFiles(handle.worktreePath);
    if (changed.length === 0) {
      return false;
    }
    execFileSync("git", ["add", "-A"], { cwd: handle.worktreePath, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", message], {
      cwd: handle.worktreePath,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return true;
  }

  mergeIntoCurrentBranch(handle: WorktreeHandle): void {
    execFileSync("git", ["merge", "--no-ff", handle.branchName, "-m", `ultron: merge ${handle.subtaskId}`], {
      cwd: this.repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  }

  cleanup(handle: WorktreeHandle, deleteBranch = true): void {
    try {
      execFileSync("git", ["worktree", "remove", "--force", handle.worktreePath], {
        cwd: this.repoRoot,
        stdio: "ignore",
      });
    } catch {
      // Ignore if already removed
    }
    if (deleteBranch) {
      try {
        execFileSync("git", ["branch", "-D", handle.branchName], {
          cwd: this.repoRoot,
          stdio: "ignore",
        });
      } catch {
        // Ignore if branch was already deleted
      }
    }
  }
}
