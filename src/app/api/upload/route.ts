export async function POST() {
  return Response.json({ error: 'This upload endpoint has been retired. Reopen the shop QR page to upload your files.' }, {
    status: 410,
    headers: { 'Cache-Control': 'no-store' },
  });
}
