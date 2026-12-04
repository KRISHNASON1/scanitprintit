import crypto from 'node:crypto';
import { prisma } from '@/lib/prisma';

export function agentTokenHash(request: Request) {
  const authorization = request.headers.get('authorization');
  if (!authorization?.startsWith('Bearer ')) return null;
  const token = authorization.slice(7);
  if (!token || token.length > 512) return null;
  return crypto.createHash('sha256').update(token).digest('hex');
}

export async function getAuthenticatedAgent(request: Request) {
  const tokenHash = agentTokenHash(request);
  return tokenHash ? prisma.agent.findFirst({ where: { tokenHash } }) : null;
}
