import { prisma } from '@/lib/prisma';
import { shopQrPoster } from '@/lib/shop-qr-poster';
import { trialAccessSelect } from '@/lib/shop-trial';

export async function GET(request: Request, { params }: { params: Promise<{ shopId: string }> }) {
  const { shopId: slug } = await params;
  if (!slug || slug.length > 180) return new Response('Shop not found', { status: 404 });
  const shop = await prisma.shop.findUnique({ where: { slug }, select: { slug: true, trial: { select: trialAccessSelect } } });
  if (!shop) return new Response('Shop not found', { status: 404 });
  const trialPrint = !!shop.trial && !shop.trial.convertedAt;
  return shopQrPoster(shop.slug, new URL(request.url).searchParams.has('download'), trialPrint);
}
