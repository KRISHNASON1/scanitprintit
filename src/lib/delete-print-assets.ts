import { del } from '@vercel/blob';
import { v2 as cloudinary } from 'cloudinary';
import { storedPrintBlobPath } from '@/lib/print-blob';
import { getPrintAsset } from '@/lib/print-download';
import { deletePrintR2, storedPrintR2Path } from '@/lib/print-r2';

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

export async function deletePrintAssets(file: { cloudinaryUrl: string | null; convertedPdfUrl: string | null }) {
  for (const source of new Set([file.cloudinaryUrl, file.convertedPdfUrl])) {
    if (!source) continue;
    const r2Path = storedPrintR2Path(source);
    if (r2Path) {
      await deletePrintR2(r2Path);
      continue;
    }
    const pathname = storedPrintBlobPath(source);
    if (pathname) {
      await del(pathname);
      continue;
    }
    const { publicId, resourceType } = getPrintAsset(source);
    const deleted = await cloudinary.uploader.destroy(publicId, { resource_type: resourceType, invalidate: true });
    if (deleted.result !== 'ok' && deleted.result !== 'not found') {
      throw new Error('Cloudinary did not confirm print file deletion.');
    }
  }
}
