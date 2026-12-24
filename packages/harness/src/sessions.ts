import { ProviderId } from "@ultron/shared";
import { McpMemoryClient } from "./memory-client.js";

export interface SessionMeta {
  id: string;
  title: string;
  status: string;
  last_provider?: string | null;
  last_model?: string | null;
  summary: string;
  compacted_until_turn: number;
  message_count: number;
  created_at: string;
  updated_at: string;
}

export interface SessionMessage {
  id: string;
  session_id: string;
  turn_index: number;
  role: "user" | "assistant" | "system";
  content: string;
  provider?: string | null;
  model?: string | null;
  created_at: string;
}

export interface SessionContextPayload {
  session: SessionMeta;
  summary: string;
  recent_messages: SessionMessage[];
  total_messages: number;
}

export class SessionManager {
  private readonly memory: McpMemoryClient;

  constructor(projectRoot: string, memory?: McpMemoryClient) {
    this.memory = memory ?? new McpMemoryClient(projectRoot);
  }

  create(title = "Nova Sessão", provider?: ProviderId, model?: string): SessionMeta {
    return this.memory.callTool<SessionMeta>("create_session", {
      title,
      provider,
      model,
    });
  }

  list(limit = 20): SessionMeta[] {
    return this.memory.callTool<SessionMeta[]>("list_sessions", { limit });
  }

  getContext(sessionId: string, recentWindow = 6, includeAll = false): SessionContextPayload {
    return this.memory.callTool<SessionContextPayload>("get_session_context", {
      session_id: sessionId,
      recent_window: recentWindow,
      include_all: includeAll,
    });
  }

  appendMessage(params: {
    sessionId: string;
    role: "user" | "assistant" | "system";
    content: string;
    provider?: ProviderId;
    model?: string;
  }): SessionMessage & { auto_compacted?: boolean } {
    return this.memory.callTool<SessionMessage & { auto_compacted?: boolean }>("append_session_message", {
      session_id: params.sessionId,
      role: params.role,
      content: params.content,
      provider: params.provider,
      model: params.model,
    });
  }

  compact(sessionId: string, keepRecent = 6, customSummary?: string): {
    session_id: string;
    compacted_messages: number;
    summary: string;
  } {
    return this.memory.callTool("compact_session", {
      session_id: sessionId,
      keep_recent: keepRecent,
      custom_summary: customSummary,
    });
  }

  rename(sessionId: string, title: string): SessionMeta {
    return this.memory.callTool<SessionMeta>("rename_session", {
      session_id: sessionId,
      title,
    });
  }

  delete(sessionId: string): { deleted: boolean; session_id: string } {
    return this.memory.callTool("delete_session", { session_id: sessionId });
  }

  search(query: string, limit = 8): Array<{
    session_id: string;
    title: string;
    message_id: string;
    role: string;
    content: string;
  }> {
    return this.memory.callTool("search_sessions", { query, limit });
  }

  /**
   * Builds a clean, context-rot-resistant prompt section combining
   * the compacted rolling summary + the recent exact window.
   */
  formatContextForPrompt(sessionId: string, recentWindow = 6): string {
    const ctx = this.getContext(sessionId, recentWindow, false);
    const parts: string[] = [];
    if (ctx.summary && ctx.summary.trim()) {
      parts.push(`## Resumo Compactado de Turnos Anteriores\n${ctx.summary.trim()}`);
    }
    if (ctx.recent_messages.length > 0) {
      const recent = ctx.recent_messages
        .map((m) =>
          m.role === "user"
            ? `Usuário: ${m.content}`
            : `Ultron (${(m.provider || "IA").toUpperCase()}): ${m.content}`
        )
        .join("\n\n");
      parts.push(`## Turnos Recentes da Sessão (${ctx.session.title})\n${recent}`);
    }
    return parts.join("\n\n");
  }
}
