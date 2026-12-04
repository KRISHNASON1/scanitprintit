export const AGENT_ONLINE_MS = 120_000;

export function agentIsOnline(agent: { status: string; lastSeenAt: Date | string }, now = Date.now()) {
  return agent.status === 'ONLINE' && new Date(agent.lastSeenAt).getTime() >= now - AGENT_ONLINE_MS;
}
