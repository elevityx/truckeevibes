// Newsletter Edge Function logging (Spec Newsletter §0 rule 7, V11). Codes and integer counts only.

const CODE_RE = /^[a-z0-9_]{1,40}$/;
const captured: string[] = [];

function formatLine(code: string, counts?: Record<string, number>): string {
  if (!CODE_RE.test(code)) code = 'bad_code';
  if (!counts || Object.keys(counts).length === 0) return code;
  const parts = Object.entries(counts)
    .filter(([k, v]) => /^[a-z0-9_]+$/.test(k) && Number.isInteger(v))
    .map(([k, v]) => `"${k}":${v}`);
  return `${code} {${parts.join(',')}}`;
}

export function log(code: string, counts?: Record<string, number>, sink?: (line: string) => void): void {
  const line = formatLine(code, counts);
  if (sink) {
    captured.push(line);
    sink(line);
    return;
  }
  console.log(line);
}

export function lines(): string[] { return [...captured]; }
export function resetCapturedLogs(): void { captured.length = 0; }