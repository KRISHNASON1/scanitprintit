import { NextResponse } from 'next/server';
import { adminShopStats } from '@/lib/admin-shop-stats';
import { getPlatformAdmin } from '@/lib/admin-session';

export async function GET(_request: Request, { params }: { params: Promise<{ shopId: string }> }) {
  if (!await getPlatformAdmin()) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { shopId } = await params;
  return NextResponse.json({ success: true, ...await adminShopStats(shopId) });
}
