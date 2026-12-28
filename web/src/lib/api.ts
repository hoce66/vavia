const base = (import.meta as unknown as { env?: Record<string,string> }).env?.VITE_VAVIA_API_URL || '';
export const apiConfigured = Boolean(base);
export async function apiHealth(): Promise<boolean> {
  if (!base) return false;
  try { const r = await fetch(`${base}/health`); return r.ok; } catch { return false; }
}
export async function apiPost(path: string, token: string, data: unknown) {
  const r = await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(data) });
  if (!r.ok) throw new Error(`API ${r.status}`);
  return r.json();
}
