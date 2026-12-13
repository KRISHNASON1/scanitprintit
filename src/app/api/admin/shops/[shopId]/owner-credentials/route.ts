import { Prisma } from '@prisma/client';
import { getPlatformAdmin } from '@/lib/admin-session';
import { adminOwnerPasswordError } from '@/lib/admin-form-validation';
import { hashPassword } from '@/lib/passwords';
import { prisma } from '@/lib/prisma';
import { createShopOwner, generateShopPassword } from '@/lib/shop-owner';

const noStore = { 'Cache-Control': 'no-store' };

function reply(data: object, status = 200) {
  return Response.json(data, { status, headers: noStore });
}

export async function POST(request: Request, { params }: { params: Promise<{ shopId: string }> }) {
  try {
    if (!await getPlatformAdmin()) return reply({ error: 'Unauthorized' }, 401);
    if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
      return reply({ error: 'Send the login request as JSON.' }, 415);
    }
    const body: { action?: unknown; password?: unknown } | null = await request.json().catch(() => null);
    if (body?.action !== 'create' && body?.action !== 'reset') return reply({ error: 'Choose a login action.' }, 400);
    const password = body.password === undefined ? generateShopPassword() : body.password;
    const passwordError = adminOwnerPasswordError(password);
    if (typeof password !== 'string' || passwordError) return reply({ error: passwordError }, 400);
    const { shopId } = await params;
    const shop = await prisma.shop.findUnique({ where: { id: shopId }, select: {
      slug: true, user: { select: { id: true, username: true, role: true, updatedAt: true } },
    } });
    if (!shop) return reply({ error: 'Shop not found.' }, 404);
    const owner = shop.user;
    if (owner && owner.role !== 'SHOP_OWNER') return reply({ error: 'This account cannot be managed as a shop owner.' }, 409);
    if ((body.action === 'reset') !== !!owner) return reply({ error: 'The owner login changed. Refresh and try again.' }, 409);

    const hash = await hashPassword(password);
    if (owner) {
      const changed = await prisma.user.updateMany({
        where: { id: owner.id, shopId, role: 'SHOP_OWNER', updatedAt: owner.updatedAt },
        data: { password: hash },
      });
      if (!changed.count) return reply({ error: 'The owner login changed. Refresh and try again.' }, 409);
      return reply({ username: owner.username, password });
    }

    const { username } = await createShopOwner(prisma, shopId, shop.slug, hash);
    return reply({ username, password }, 201);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return reply({ error: 'An owner login was created or this username is taken. Refresh and try again.' }, 409);
    }
    console.error('Owner login update failed', error instanceof Error ? error.name : 'Unknown error');
    return reply({ error: 'Could not update the owner login. Try again.' }, 500);
  }
}
