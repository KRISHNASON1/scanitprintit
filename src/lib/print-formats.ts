const officeExtensions = ['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx'];
const printExtensions = ['pdf', 'jpg', 'jpeg', 'png', 'webp', ...officeExtensions];

export const printFileAccept = printExtensions.map(extension => `.${extension}`).join(',');
export const maxPrintFileBytes = 100_000_000;
export const multipartPrintFileBytes = 4 * 1024 * 1024;
export const unsupportedPrintFile = 'Choose a PDF, JPG, PNG, WebP, Word, Excel, or PowerPoint file.';

export function fileExtension(name: string) {
  return name.match(/\.([a-z\d]+)$/i)?.[1].toLowerCase() ?? '';
}

export function officeFileExtension(name: string) {
  const extension = fileExtension(name);
  return officeExtensions.includes(extension) ? extension : null;
}

export function validatePrintFile(file: { name: string; size: number }, limit = maxPrintFileBytes) {
  if (!printExtensions.includes(fileExtension(file.name))) return unsupportedPrintFile;
  if (!Number.isSafeInteger(file.size) || file.size <= 0) return 'This file is empty.';
  if (file.size > limit) return limit === maxPrintFileBytes ? 'Each file must be 100 MB or smaller.' : 'Use the large-file upload for files over 4 MB.';
  return null;
}
