const base = ((import.meta as unknown as { env?: Record<string, string> }).env?.VITE_VAVIA_API_URL || '').replace(/\/$/, '');
export const apiConfigured = Boolean(base);
export const apiBase = base;

export type BackendStatus = 'loading' | 'unconfigured' | 'unreachable' | 'ready';

async function parse(r: Response) {
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((data as { error?: string }).error || `Backend API ${r.status}`);
  return data;
}

export async function apiHealth(): Promise<boolean> {
  if (!base) return false;
  try { const r = await fetch(`${base}/health`); return r.ok; } catch { return false; }
}

export async function apiGet(path: string, token = '') {
  if (!base) throw new Error('Backend database is not hosted for this page yet.');
  const r = await fetch(`${base}${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
  });
  return parse(r);
}

export async function apiPost(path: string, token: string, data: unknown) {
  if (!base) throw new Error('Backend database is not hosted for this page yet. Nothing was stored in your browser.');
  const r = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(data),
  });
  return parse(r);
}
