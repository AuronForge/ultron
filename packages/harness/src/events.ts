import { ProviderId } from "@ultron/shared";

export type AgentEventType =
  | "system"
  | "router"
  | "wave"
  | "command"
  | "subagent_start"
  | "subagent_fallback"
  | "quality_gate"
  | "subagent_done"
  | "error";

export interface AgentStreamEvent {
  id: string;
  timestamp: string;
  type: AgentEventType;
  agentId: string;
  title?: string;
  provider?: ProviderId;
  status?: "running" | "done" | "error" | "warn";
  text: string;
  output?: string;
  score?: number;
  durationMs?: number;
}

let seq = 0;

export function createAgentEvent(
  partial: Omit<AgentStreamEvent, "id" | "timestamp">
): AgentStreamEvent {
  seq += 1;
  return {
    id: `ev_${Date.now().toString(36)}_${seq}`,
    timestamp: new Date().toISOString(),
    ...partial,
  };
}
