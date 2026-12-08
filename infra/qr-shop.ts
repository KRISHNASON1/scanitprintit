import { Client } from 'pg';
import { shopPrintInfo, type ShopPrintInfo } from '../src/lib/shop-print-info';

type ShopRow = Pick<ShopPrintInfo, 'id' | 'name' | 'pricingTiers'> & {
  status: string;
  endsAt: Date | null;
  convertedAt: Date | null;
};

const headers = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow, nosnippet' };

export async function qrShop(slug: string, databaseUrl?: string): Promise<Response> {
  if (!slug || slug.length > 200 || slug.includes('/') || slug.includes('\0')) {
    return Response.json({ error: 'Shop not found.' }, { status: 404, headers });
  }

  const client = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 4_000, query_timeout: 4_000 });
  try {
    if (!databaseUrl) throw new Error('Missing database configuration');
    await client.connect();
    // This public read uses one query and keeps the Next.js server off the QR landing path.
    const { rows: [shop] } = await client.query<ShopRow>(`
      SELECT shop.id, shop.name, shop.status,
        trial."endsAt" AT TIME ZONE 'UTC' AS "endsAt",
        trial."convertedAt" AT TIME ZONE 'UTC' AS "convertedAt",
        COALESCE((
          SELECT json_agg(json_build_object('mode', tier.mode, 'minPages', tier."minPages", 'maxPages', tier."maxPages", 'pricePerPage', tier."pricePerPage") ORDER BY tier."minPages")
          FROM "ShopPricingTier" tier WHERE tier."shopId" = shop.id
        ), '[]'::json) AS "pricingTiers"
      FROM "Shop" shop LEFT JOIN "ShopTrial" trial ON trial."shopId" = shop.id
      WHERE shop.slug = $1
    `, [slug]);
    if (!shop) return Response.json({ error: 'Shop not found.' }, { status: 404, headers });

    const trial = shop.endsAt ? { endsAt: shop.endsAt, convertedAt: shop.convertedAt } : null;
    return Response.json(shopPrintInfo({ ...shop, trial }), { headers });
  } catch (error) {
    console.error('QR shop lookup failed', { error: error instanceof Error ? error.name : 'UnknownError' });
    return Response.json({ error: 'Could not load the shop. Please try again.' }, { status: 503, headers });
  } finally {
    await client.end().catch(() => undefined);
  }
}
