// Replacement for web/src/lib/api.ts after the Supabase project ref and
// publishable key are known. The publishable key is a public browser key;
// RLS is the protection. Never use a secret/service-role key in the website.

const env = (import.meta as unknown as {
  env?: Record<string, string>;
}).env ?? {};

const supabaseUrl = (env.VITE_SUPABASE_URL || "").replace(/\/$/, "");
const publishableKey = env.VITE_SUPABASE_PUBLISHABLE_KEY || "";
const explicitBase = (env.VITE_VAVIA_API_URL || "").replace(/\/$/, "");

const base = explicitBase ||
  (supabaseUrl ? `${supabaseUrl}/functions/v1/vavia-api` : "");

export const apiConfigured = Boolean(base);
export const apiBase = base;

export type BackendStatus =
  | "loading"
  | "unconfigured"
  | "unreachable"
  | "ready";

async function parse(response: Response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      (data as { error?: string }).error ||
        `Backend API ${response.status}`,
    );
  }
  return data;
}

// Marker for a session restored from the remember-me cookie. The real
// token stays in the HttpOnly cookie, so no Bearer header is sent.
export const COOKIE_SESSION = "cookie";

function headers(token = "", jsonBody = false): HeadersInit {
  return {
    "x-vavia-request": "1",
    ...(jsonBody ? { "Content-Type": "application/json" } : {}),
    ...(publishableKey ? { apikey: publishableKey } : {}),
    ...(token && token !== COOKIE_SESSION
      ? { Authorization: `Bearer ${token}` }
      : {}),
  };
}

export async function apiHealth(): Promise<boolean> {
  if (!base) return false;
  try {
    const response = await fetch(`${base}/health`, {
      headers: headers(),
      credentials: "include",
    });
    return response.ok;
  } catch {
    return false;
  }
}

export async function apiGet(path: string, token = "") {
  if (!base) {
    throw new Error("Backend database is not hosted for this page yet.");
  }
  const response = await fetch(`${base}${path}`, {
    headers: headers(token),
    credentials: "include",
  });
  return parse(response);
}

export async function apiPost(path: string, token: string, data: unknown) {
  if (!base) {
    throw new Error(
      "Backend database is not hosted for this page yet. Nothing was stored in your browser.",
    );
  }
  const response = await fetch(`${base}${path}`, {
    method: "POST",
    headers: headers(token, true),
    credentials: "include",
    body: JSON.stringify(data),
  });
  return parse(response);
}

export async function apiDelete(path: string, token: string) {
  if (!base) throw new Error("Backend database is not hosted for this page yet.");
  const response = await fetch(`${base}${path}`, { method: "DELETE", headers: headers(token), credentials: "include" });
  return parse(response);
}
