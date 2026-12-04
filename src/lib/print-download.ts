import { v2 as cloudinary, type ConfigOptions } from 'cloudinary';

export function getPrintAsset(source: string) {
  const url = new URL(source);
  const match = url.pathname.match(/^\/([^/]+)\/(image|raw)\/upload\/v\d+\/(.+)$/);
  if (url.protocol !== 'https:' || url.hostname !== 'res.cloudinary.com' || url.port ||
      url.username || url.password || url.search || url.hash || !match || match[1] !== process.env.CLOUDINARY_CLOUD_NAME) {
    throw new Error('Document is not an original upload in the configured print storage.');
  }
  const asset = decodeURIComponent(match[3]);
  if (!asset.startsWith('print-jobs/') || asset.split('/').some(part => !part || part === '.' || part === '..') ||
      /[\\\x00-\x1f\x7f]/.test(asset)) {
    throw new Error('Document is outside the print upload folder.');
  }
  const extension = asset.match(/\.([a-zA-Z0-9]+)$/)?.[1];
  if (!extension) throw new Error('Document format is missing.');
  // Cloudinary raw public IDs include the extension; image public IDs do not.
  const resourceType = match[2] === 'raw' ? 'raw' : 'image';
  const publicId = resourceType === 'raw' ? asset : asset.slice(0, -extension.length - 1);
  return { publicId, extension, resourceType };
}

// Issue links only while serving an authenticated shop's jobs. Never persist
// these expiring URLs or send the Cloudinary API secret to the desktop app.
export function printDownloadUrl(source: string | null, expiresAt: Date, now = Date.now()): string | null {
  if (!source || expiresAt.getTime() <= now) return null;
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;
  if (!cloudName || !apiKey || !apiSecret) throw new Error('Print storage credentials are not configured.');
  const { publicId, extension, resourceType } = getPrintAsset(source);
  const options: Parameters<typeof cloudinary.utils.private_download_url>[2] & ConfigOptions = {
    cloud_name: cloudName, api_key: apiKey, api_secret: apiSecret,
    resource_type: resourceType, type: 'upload',
    expires_at: Math.floor(Math.min(now + 15 * 60 * 1000, expiresAt.getTime()) / 1000),
  };
  return cloudinary.utils.private_download_url(publicId, extension, options);
}
