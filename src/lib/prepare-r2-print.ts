import { maxPrintFileBytes } from '@/lib/print-formats';

export class R2PrintPreparationError extends Error {}

export async function prepareR2Print(input: {
  source: string;
  upload?: string;
  extension: string;
  size: number;
  signal: AbortSignal;
}) {
  const { PRINT_PROCESSOR_URL, PRINT_PROCESSOR_SECRET } = process.env;
  if (!PRINT_PROCESSOR_URL || !PRINT_PROCESSOR_SECRET) throw new Error('The print processor is not configured.');
  const { signal, ...body } = input;
  const response = await fetch(new URL('/prepare', PRINT_PROCESSOR_URL), {
    method: 'POST', redirect: 'manual', cache: 'no-store',
    headers: { Authorization: 'Bearer ' + PRINT_PROCESSOR_SECRET, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(145_000)]),
  });
  if (response.status === 422) {
    throw new R2PrintPreparationError('This file could not be prepared. Check that it opens without a password and fits the 100 MB limit.');
  }
  if (!response.ok) throw new Error('The print processor is unavailable.');
  const result = await response.json() as { pages: number; size: number };
  if (!Number.isSafeInteger(result.pages) || result.pages < 1 || !Number.isSafeInteger(result.size) ||
      result.size < 1 || result.size > maxPrintFileBytes) {
    throw new Error('The print processor returned invalid document information.');
  }
  return result;
}
