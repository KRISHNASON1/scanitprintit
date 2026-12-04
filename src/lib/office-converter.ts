import type { Sandbox } from '@vercel/sandbox';

export const printWorkDir = '/vercel/sandbox';
export const printPdfOutput = `${printWorkDir}/document.pdf`;
const profile = `${printWorkDir}/office-profile`;
const officeProfile = Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry">
  <item oor:path="/org.openoffice.Office.Common/Security/Scripting">
    <prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop>
    <prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop>
  </item>
</oor:items>`);

export class OfficeConversionError extends Error {}

export async function runLibreOffice(sandbox: Sandbox, input: string, signal: AbortSignal, timeoutMs: number) {
  await sandbox.writeFiles([{ path: `${profile}/user/registrymodifications.xcu`, content: officeProfile }], { signal });
  const result = await sandbox.runCommand({
    cmd: '/usr/bin/libreoffice',
    args: [`-env:UserInstallation=file://${profile}`, '--headless', '--norestore',
      '--convert-to', 'pdf', '--outdir', printWorkDir, input],
    env: { SAL_USE_VCLPLUGIN: 'svp' }, signal, timeoutMs,
  });
  if (result.exitCode !== 0) {
    throw new OfficeConversionError('This Office file could not be converted. Check that it opens without a password.');
  }
}

export async function readPrintPdfInfo(sandbox: Sandbox, pathname: string, signal: AbortSignal) {
  const info = await sandbox.runCommand({
    cmd: 'pdfinfo', args: [pathname], env: { LC_ALL: 'C' }, signal, timeoutMs: 6_000,
  });
  if (info.exitCode !== 0) {
    throw new OfficeConversionError('The file could not be opened as a PDF. Save an unlocked copy and try again.');
  }
  const metadata = await info.stdout({ signal });
  const pages = Number(metadata.match(/^Pages:\s+(\d+)\s*$/m)?.[1]);
  const size = Number(metadata.match(/^File size:\s+(\d+) bytes\s*$/m)?.[1]);
  if (!Number.isSafeInteger(pages) || pages < 1 || !Number.isSafeInteger(size) || size < 5 ||
      /^Encrypted:\s+yes/m.test(metadata)) {
    throw new OfficeConversionError('The file does not contain a readable, unlocked PDF.');
  }
  return { pages, size };
}

export async function convertOfficeToPdf(bytes: Buffer, extension: string, requestSignal?: AbortSignal) {
  const signature = bytes.subarray(0, extension.endsWith('x') ? 4 : 8).toString('hex');
  if (signature !== (extension.endsWith('x') ? '504b0304' : 'd0cf11e0a1b11ae1')) {
    throw new OfficeConversionError('The file does not match its Office extension. Open it and save a new copy before uploading.');
  }

  const snapshotId = process.env.OFFICE_SNAPSHOT_ID;
  if (!snapshotId) throw new Error('Office converter snapshot is not configured.');
  const deadline = AbortSignal.timeout(40_000);
  const signal = requestSignal ? AbortSignal.any([deadline, requestSignal]) : deadline;
  const { Sandbox } = await import('@vercel/sandbox');
  const sandbox = await Sandbox.create({
    source: { type: 'snapshot', snapshotId }, resources: { vcpus: 1 },
    persistent: false, networkPolicy: 'deny-all', timeout: 45_000, signal,
    tags: { purpose: 'office-conversion' },
  });

  try {
    const input = `${printWorkDir}/document.${extension}`;
    await sandbox.writeFiles([{ path: input, content: bytes }], { signal });
    await runLibreOffice(sandbox, input, signal, 28_000);
    const { pages, size } = await readPrintPdfInfo(sandbox, printPdfOutput, signal);
    if (size > 10_000_000) {
      throw new OfficeConversionError('The converted PDF is over 10 MB. Try compressing the images or splitting the document.');
    }
    const pdf = await sandbox.readFileToBuffer({ path: printPdfOutput }, { signal });
    if (!pdf || pdf.length !== size || pdf.subarray(0, 5).toString('ascii') !== '%PDF-') {
      throw new OfficeConversionError('The converted file does not contain a readable PDF. Try saving it as a PDF first.');
    }
    return { pdf, pages };
  } finally {
    await sandbox.stop({ signal: AbortSignal.timeout(3_000) }).catch(() => {});
  }
}
