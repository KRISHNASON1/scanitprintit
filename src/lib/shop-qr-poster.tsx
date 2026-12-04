import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ImageResponse } from 'next/og';
import QRCode from 'qrcode';
import { SITE_URL } from './marketing';

const width = 1240;
const height = 1754;
const ink = '#241b16';
const orange = '#b83b1c';
const paidSteps = [
  ['01', 'Upload', 'Choose your files'],
  ['02', 'Pay online', 'Confirm your order'],
  ['03', 'Collect', 'Get your prints'],
];
const trialSteps = [
  ['01', 'Upload', 'Choose your files'],
  ['02', 'Print', 'No payment required'],
  ['03', 'Collect', 'Get your test prints'],
];

export async function shopQrPoster(slug: string, download: boolean, trialPrint: boolean) {
  const headers = {
    'Cache-Control': trialPrint ? 'no-store' : 'public, max-age=3600, s-maxage=86400',
    ...(download ? { 'Content-Disposition': 'attachment; filename="scanitprintit-qr-poster.png"' } : {}),
  };
  if (process.env.PRINT_WEB_HOST === 'cloudflare') {
    const { PRINT_PROCESSOR_URL, PRINT_PROCESSOR_SECRET } = process.env;
    if (!PRINT_PROCESSOR_URL || !PRINT_PROCESSOR_SECRET) return new Response('Poster service unavailable', { status: 503 });
    const image = await fetch(new URL('/poster', PRINT_PROCESSOR_URL), {
      method: 'POST', redirect: 'manual', cache: 'no-store',
      headers: { Authorization: `Bearer ${PRINT_PROCESSOR_SECRET}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug, trialPrint }), signal: AbortSignal.timeout(20_000),
    });
    if (!image.ok || image.headers.get('content-type') !== 'image/png') {
      await image.body?.cancel();
      return new Response('Poster service unavailable', { status: 503 });
    }
    return new Response(image.body, { headers: { ...headers, 'Content-Type': 'image/png' } });
  }

  const [logo, qr] = await Promise.all([
    readFile(path.join(process.cwd(), 'public', 'logo-full.png')),
    QRCode.toDataURL(`${SITE_URL}/s/${encodeURIComponent(slug)}`, {
      margin: 4, scale: 24, errorCorrectionLevel: 'M',
      color: { dark: '#151515', light: '#ffffff' },
    }),
  ]);
  const steps = trialPrint ? trialSteps : paidSteps;

  return new ImageResponse(
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width, height, background: '#fff8f0', color: ink, borderTop: '24px solid #fb5d38', padding: '64px 72px 56px' }}>
      <img src={`data:image/png;base64,${logo.toString('base64')}`} width={490} height={163} alt="ScanItPrintIt" />
      <div style={{ display: 'flex', alignItems: 'center', gap: 27, fontSize: 109, letterSpacing: -6, fontWeight: 700, marginTop: 24 }}>
        <span>Scan to</span><span style={{ color: orange }}>print</span>
      </div>
      <div style={{ fontSize: 38, marginTop: 14, color: '#624335' }}>Open your phone camera and scan below.</div>
      <div style={{ display: 'flex', marginTop: 58, padding: 12, background: '#fff', border: '4px solid #f4b39e', borderRadius: 46 }}>
        <img src={qr} width={796} height={796} alt="Scan this shop’s QR code" />
      </div>
      <div style={{ display: 'flex', width: '100%', marginTop: 64, gap: 18 }}>
        {steps.map(([number, title, detail]) =>
          <div key={number} style={{ flex: 1, display: 'flex', flexDirection: 'column', background: '#fbe8dc', padding: '24px 26px', borderRadius: 25 }}>
            <span style={{ color: orange, fontSize: 27, fontWeight: 700 }}>{number}</span>
            <span style={{ fontSize: 43, fontWeight: 700, marginTop: 10 }}>{title}</span>
            <span style={{ fontSize: 25, color: '#624335', marginTop: 4 }}>{detail}</span>
          </div>,
        )}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', marginTop: 'auto', fontSize: 27, color: '#624335' }}>scanitprintit.in</div>
    </div>,
    {
      width, height,
      headers,
    },
  );
}
