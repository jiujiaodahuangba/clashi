import { AI_GROUP_NAME } from './ai-rules';

export type ConnScope = 'ai' | 'non-ai';

export interface RawChainConn {
  id: string;
  chains?: string[];
}

/**
 * Pick connection ids by whether their outbound chain passes through the dedicated AI group.
 * - 'ai'     -> only connections routed through AI 专用 (Codex / OpenAI / Antigravity streams)
 * - 'non-ai' -> every other connection (so long-lived AI SSE / WebSocket streams survive node switches)
 */
export function selectConnectionIds(
  conns: RawChainConn[],
  scope: ConnScope,
  aiGroupName: string = AI_GROUP_NAME
): string[] {
  return conns
    .filter((c) => {
      const viaAi = Array.isArray(c.chains) && c.chains.includes(aiGroupName);
      return scope === 'ai' ? viaAi : !viaAi;
    })
    .map((c) => c.id);
}
