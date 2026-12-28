export function toCsv(rows: (string | number)[][]): string {
  const cell = (v: string | number) => {
    let t = String(v);
    if (/^\s*[=+\-@|%\t\r]/.test(t)) t = `'${t}`; // formula-injection guard
    return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  return rows.map((r) => r.map(cell).join(',')).join('\n');
}
export const safeHttps = (u: string) => {
  try { return new URL(u).protocol === 'https:' ? u : ''; } catch { return ''; }
};
