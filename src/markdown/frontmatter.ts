export type FrontmatterValue = string | number | boolean | string[] | undefined;

function yamlString(value: string): string {
  // JSON é um subconjunto válido de string YAML entre aspas duplas.
  return JSON.stringify(value);
}

function yamlValue(value: Exclude<FrontmatterValue, undefined>): string {
  if (Array.isArray(value)) return `[${value.map(yamlString).join(', ')}]`;
  if (typeof value === 'string') return yamlString(value);
  return String(value);
}

/** Monta o bloco `---` do frontmatter, omitindo chaves sem valor. */
export function renderFrontmatter(fields: Record<string, FrontmatterValue>): string {
  const lines = ['---'];
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    lines.push(`${key}: ${yamlValue(value)}`);
  }
  lines.push('---');
  return lines.join('\n');
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** ISO 8601 no fuso local, com offset (ex.: 2026-12-10T14:02:00-03:00). */
export function toLocalIso(date: Date): string {
  const offsetMin = -date.getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMin);
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}

/** AAAA-MM-DD no fuso local. */
export function toLocalDate(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
