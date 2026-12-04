import { Readable } from 'node:stream';
import { OfficeConversionError, printPdfOutput, printWorkDir, readPrintPdfInfo, runLibreOffice } from '@/lib/office-converter';
import { maxPrintFileBytes } from '@/lib/print-formats';

export class PrintPreparationError extends Error {}

const inspectInput = `
import os, sys
from PIL import Image
path, extension, size, office = sys.argv[1:]
if os.stat(path).st_size != int(size):
    sys.exit(2)
with open(path, 'rb') as f:
    header = f.read(8)
if office == 'true':
    signature = bytes.fromhex('504b0304' if extension.endswith('x') else 'd0cf11e0a1b11ae1')
    sys.exit(0 if header.startswith(signature) else 3)
if extension == 'pdf':
    sys.exit(0 if header.startswith(b'%PDF-') else 3)
formats = {'png': 'PNG', 'jpg': 'JPEG', 'jpeg': 'JPEG', 'webp': 'WEBP'}
Image.MAX_IMAGE_PIXELS = 70_000_000
with Image.open(path) as img:
    if formats.get(extension) != img.format or img.width * img.height > Image.MAX_IMAGE_PIXELS:
        sys.exit(3)
    img.load()
`;

type Preparation = {
  source: string;
  extension: string;
  officeExtension: string | null;
  size: number;
  signal: AbortSignal;
  storePdf: (stream: ReadableStream<Uint8Array>, signal: AbortSignal) => Promise<void>;
};

export async function prepareLargePrint({ source, extension, officeExtension, size, signal: requestSignal, storePdf }: Preparation) {
  const snapshotId = process.env.PRINT_FILE_SNAPSHOT_ID;
  if (!snapshotId) throw new Error('Large file preparation is not configured.');
  const sourceHost = new URL(source).hostname;
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(150_000)]);
  const { Sandbox } = await import('@vercel/sandbox');
  const sandbox = await Sandbox.create({
    source: { type: 'snapshot', snapshotId },
    resources: { vcpus: 1 }, persistent: false, networkPolicy: { allow: [sourceHost] },
    timeout: 155_000, signal, tags: { purpose: 'print-file-preparation' },
  });
  const input = `${printWorkDir}/input/document.${extension}`;

  try {
    // The only network access is to the file's private Blob host. Close it
    // before opening document data with LibreOffice, Poppler, or Pillow.
    const download = await sandbox.runCommand({
      cmd: 'curl', args: ['--fail', '--silent', '--show-error', '--create-dirs',
        '--max-time', '45', '--max-filesize', String(maxPrintFileBytes),
        '--output', input, '--url', source],
      signal, timeoutMs: 48_000,
    });
    if (download.exitCode !== 0) throw new Error('Private print download failed.');
    await sandbox.updateNetworkPolicy('deny-all', { signal });

    const inspected = await sandbox.runCommand({
      cmd: '/usr/bin/python3', args: ['-c', inspectInput, input, extension, String(size), String(!!officeExtension)],
      signal, timeoutMs: 12_000,
    });
    if (inspected.exitCode !== 0) throw new PrintPreparationError('The file is unreadable or too large to render. Open it and save a new copy.');

    if (officeExtension) {
      await runLibreOffice(sandbox, input, signal, 72_000);
      const pdf = await readPrintPdfInfo(sandbox, printPdfOutput, signal);
      if (pdf.size > maxPrintFileBytes) {
        throw new PrintPreparationError('The converted PDF is larger than 100 MB. Split the document and try again.');
      }
      const stream = await sandbox.readFile({ path: printPdfOutput }, { signal });
      if (!stream) throw new PrintPreparationError('The converted PDF could not be read.');
      await storePdf(Readable.toWeb(stream as Readable) as ReadableStream<Uint8Array>, signal);
      return pdf.pages;
    }
    return extension === 'pdf' ? (await readPrintPdfInfo(sandbox, input, signal)).pages : 1;
  } catch (error) {
    if (error instanceof OfficeConversionError) throw new PrintPreparationError(error.message);
    throw error;
  } finally {
    await sandbox.stop({ signal: AbortSignal.timeout(3_000) }).catch(() => {});
  }
}
