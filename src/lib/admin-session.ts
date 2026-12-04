import { getSession } from './auth';
import { prisma } from './prisma';

export async function getPlatformAdmin() {
  const session = await getSession();
  if (session?.role !== 'PLATFORM_ADMIN' || typeof session.userId !== 'string') return null;
  return prisma.user.findFirst({
    where: { id: session.userId, role: 'PLATFORM_ADMIN' },
    select: { id: true, username: true },
  });
}
