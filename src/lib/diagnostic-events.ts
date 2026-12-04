const levels = new Set(['info', 'warn', 'error']);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function redactDiagnosticText(value: string, max = 2000): string {
  return value
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[url]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/\b(?:token|password|secret|api[_-]?key)\s*[:=]\s*["']?[^\s,"'}]+/gi, '[credential redacted]')
    .replace(/(?:[A-Za-z]:\\|\/(?:Users|home|private|var|tmp)\/)[^\r\n"'<>]+/g, '[local path]')
    .slice(0, max);
}

// Diagnostics describe execution, never document contents, customer names, or credentials.
export function sanitizeDiagnosticData(value: unknown, depth = 0): object {
  if (!value || typeof value !== 'object' || depth > 3) return {};
  if (Array.isArray(value)) return value.slice(0, 20).map(item =>
    typeof item === 'object' ? sanitizeDiagnosticData(item, depth + 1) : redactDiagnosticText(String(item), 500));
  const output: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value).slice(0, 40)) {
    if (/token|secret|password|authorization|cookie|url|path|document|filename|customer|username|computername/i.test(key)) continue;
    if (item === null || typeof item === 'boolean' || (typeof item === 'number' && Number.isFinite(item))) output[key] = item;
    else if (typeof item === 'string') output[key] = redactDiagnosticText(item, 500);
    else if (typeof item === 'object') output[key] = sanitizeDiagnosticData(item, depth + 1);
  }
  return output;
}

export function parseDiagnosticEvent(value: unknown) {
  if (!value || typeof value !== 'object') throw new Error('Invalid diagnostic event');
  const event = value as Record<string, unknown>;
  const text = (key: string, limit: number) => {
    if (typeof event[key] !== 'string' || !event[key] || event[key].length > limit) throw new Error(`Invalid ${key}`);
    return event[key] as string;
  };
  const id = text('id', 36);
  if (!uuid.test(id) || !levels.has(text('level', 5))) throw new Error('Invalid event ID or level');
  const timestamp = new Date(text('timestamp', 40));
  if (!Number.isFinite(timestamp.getTime())) throw new Error('Invalid event timestamp');
  const optionalId = (key: string) => event[key] == null ? null : text(key, 100);
  return {
    id, timestamp, version: text('version', 40), level: text('level', 5),
    stage: text('stage', 80), code: text('code', 100),
    message: redactDiagnosticText(text('message', 4000)),
    orderId: optionalId('orderId'), attemptId: optionalId('attemptId'), fileId: optionalId('fileId'),
    data: sanitizeDiagnosticData(event.data),
  };
}
