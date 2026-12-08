import { Prisma } from '@prisma/client';
import { NextResponse } from 'next/server';
import { getAuthenticatedAgent } from '@/lib/agent-auth';
import { hashPassword } from '@/lib/passwords';
import { prisma } from '@/lib/prisma';
import { generateShopLoginId, ownerPasswordProblem } from '@/lib/shop-owner';

const noStore = { 'Cache-Control': 'no-store' };
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: noStore });

/**
 * Creates the owner's Shop ID and password for a shop that started as a free trial. Trials start
 * without a password; the owner chooses one in the Windows app right after paying for a plan.
 */
export async function POST(request: Request) {
  const agent = await getAuthenticatedAgent(request);
  if (!agent) return fail('Sign in again to continue.', 401);
  const body: { password?: unknown } | null = await request.json().catch(() => null);

  const shop = await prisma.shop.findUnique({
    where: { id: agent.shopId },
    select: { name: true, billingPlan: true, user: { select: { id: true } }, trial: { select: { phone: true, convertedAt: true } } },
  });
  if (!shop) return fail('Shop not found.', 404);
  if (shop.user) return fail('This shop already has a Shop ID and password.', 409);
  // Only a paid shop gets a login: the trial itself runs without one.
  if (!shop.billingPlan || (shop.trial && !shop.trial.convertedAt)) return fail('Pay for a plan first, then create your password.', 403);

  const nameWord = shop.name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const problem = ownerPasswordProblem(body?.password, [nameWord.length >= 4 ? nameWord : null, shop.trial?.phone.replace(/\D/g, '').slice(-10)]);
  if (problem) return fail(problem, 400);
  // Hash outside the transaction: hosted hashing can take longer than a transaction may stay open.
  const passwordHash = await hashPassword(body!.password as string);

  try {
    const username = await prisma.$transaction(async tx => {
      for (let attempt = 0; attempt < 6; attempt++) {
        const candidate = generateShopLoginId(shop.name);
        if (await tx.user.findUnique({ where: { username: candidate }, select: { id: true } })) continue;
        await tx.user.create({ data: { username: candidate, password: passwordHash, role: 'SHOP_OWNER', shopId: agent.shopId } });
        return candidate;
      }
      return null;
    });
    if (!username) return fail('Could not create your Shop ID. Please try again.', 503);
    return NextResponse.json({ success: true, loginShopId: username, shopName: shop.name }, { headers: noStore });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      // Another request created this shop's login first, or two shops drew the same Shop ID at once.
      const owner = await prisma.user.findUnique({ where: { shopId: agent.shopId }, select: { id: true } });
      return owner ? fail('This shop already has a Shop ID and password.', 409) : fail('Could not create your Shop ID. Please try again.', 503);
    }
    console.error('Owner login creation failed', error instanceof Error ? error.name : undefined);
    return fail('Could not create your password. Please try again.', 503);
  }
}
