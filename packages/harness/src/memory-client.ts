import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ULTRON_ROOT = path.resolve(__dirname, "..", "..", "..");
const MEMORY_SERVICE_DIR = path.join(ULTRON_ROOT, "services", "memory-rag");
const EVALUATOR_SERVICE_DIR = path.join(ULTRON_ROOT, "services", "evaluator-meta");

export class McpMemoryClient {
  private readonly dbPath: string;
  private readonly pythonBin: string;

  constructor(projectRoot: string, pythonBin = "python") {
    this.dbPath = path.join(projectRoot, ".ultron", "memory.sqlite");
    this.pythonBin = pythonBin;
  }

  getDbPath(): string {
    return this.dbPath;
  }

  getMcpServerConfig(projectRoot?: string): Record<string, unknown> {
    const resolvedRoot = projectRoot ?? path.dirname(path.dirname(this.dbPath));
    const cliBin = path.join(ULTRON_ROOT, "packages", "cli", "dist", "bin.js");
    return {
      mcpServers: {
        "ultron-memory-rag": {
          command: this.pythonBin,
          args: ["-m", "ultron_memory.mcp_server", "--db", this.dbPath, "--project-root", resolvedRoot],
          env: {
            PYTHONPATH: MEMORY_SERVICE_DIR,
            PYTHONIOENCODING: "utf-8",
            ULTRON_CLI_BIN: cliBin,
            ULTRON_PROJECT_ROOT: resolvedRoot,
          },
        },
        "ultron-meta-harness": {
          command: this.pythonBin,
          args: ["-m", "ultron_eval.mcp_server", "--project-root", resolvedRoot],
          env: {
            PYTHONPATH: EVALUATOR_SERVICE_DIR,
            PYTHONIOENCODING: "utf-8",
            ULTRON_CLI_BIN: cliBin,
            ULTRON_PROJECT_ROOT: resolvedRoot,
          },
        },
      },
    };
  }

  callTool<T = unknown>(toolName: string, args: Record<string, unknown> = {}): T {
    const messages = [
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: toolName, arguments: args },
      }),
    ].join("\n") + "\n";

    const res = spawnSync(
      this.pythonBin,
      ["-m", "ultron_memory.mcp_server", "--db", this.dbPath],
      {
        input: messages,
        encoding: "utf8",
        env: {
          ...process.env,
          PYTHONPATH: MEMORY_SERVICE_DIR,
          PYTHONIOENCODING: "utf-8",
        },
      }
    );

    if (res.error) {
      throw new Error(`Falha ao iniciar servidor MCP Python: ${res.error.message}`);
    }
    if (res.status !== 0) {
      throw new Error(`Servidor MCP Python retornou erro (${res.status}): ${res.stderr}`);
    }

    const lines = res.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const toolResponse = lines
      .map((l) => JSON.parse(l) as { id?: number; result?: { isError?: boolean; content?: Array<{ text: string }> }; error?: { message: string } })
      .find((m) => m.id === 2);

    if (!toolResponse) {
      throw new Error("Resposta MCP inválida para tools/call.");
    }
    if (toolResponse.error) {
      throw new Error(`Erro RPC MCP: ${toolResponse.error.message}`);
    }
    const text = toolResponse.result?.content?.[0]?.text ?? "{}";
    if (toolResponse.result?.isError) {
      throw new Error(text);
    }

    return JSON.parse(text) as T;
  }

  initProjectMeta(projectName: string, description: string): void {
    const script = [
      "import sys",
      "from ultron_memory.store import MemoryStore",
      "store = MemoryStore(sys.argv[1])",
      "store.set_meta('project_name', sys.argv[2])",
      "if sys.argv[3]:",
      "    store.set_meta('description', sys.argv[3])",
      "store.close()",
    ].join("\n");

    const res = spawnSync(
      this.pythonBin,
      ["-c", script, this.dbPath, projectName, description],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PYTHONPATH: MEMORY_SERVICE_DIR,
          PYTHONIOENCODING: "utf-8",
        },
      }
    );

    if (res.status !== 0) {
      throw new Error(`Falha ao inicializar memória do projeto: ${res.stderr}`);
    }
  }
}
