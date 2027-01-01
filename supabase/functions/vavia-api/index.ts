// Vavia API on Supabase Edge Functions.
//
// The Stellar wallet is the account. Google, X, Discord, and YouTube are
// identity links only and never grant fund authority. Provider secrets and
// the session secret live in Supabase Edge Function secrets, never in GitHub.
//
// This function has verify_jwt = false because OAuth callbacks and wallet
// challenge/login cannot send a Supabase Auth JWT. It does its own auth:
// one-time wallet challenges, database wallet sessions, and one-time OAuth state.

import { createClient } from "jsr:@supabase/supabase-js@2";
import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  nativeToScVal,
  Networks,
  rpc,
  scValToNative,
  TransactionBuilder,
  xdr,
} from "npm:@stellar/stellar-sdk@14.6.1";

type Provider = "google" | "x" | "discord" | "youtube";
type Json = Record<string, unknown>;

const PROVIDERS: Provider[] = ["google", "x", "discord", "youtube"];
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function env(name: string): string {
  return Deno.env.get(name)?.trim() ?? "";
}

function secretKey(): string {
  const modern = env("SUPABASE_SECRET_KEYS");
  if (modern) {
    try {
      const parsed = JSON.parse(modern) as Record<string, string>;
      if (parsed.default) return parsed.default;
    } catch {
      // Fall through to the legacy injected key.
    }
  }
  return env("SUPABASE_SECRET_KEY") || env("SUPABASE_SERVICE_ROLE_KEY");
}

const supabaseUrl = env("SUPABASE_URL").replace(/\/$/, "");
const db = createClient(supabaseUrl, secretKey(), {
  auth: { persistSession: false, autoRefreshToken: false },
});

function allowedOrigins(): Set<string> {
  const configured = env("VAVIA_ALLOWED_ORIGINS")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  return new Set([
    "https://hoce66.github.io",
    "http://127.0.0.1:5173",
    "http://localhost:5173",
    ...configured,
  ]);
}

function corsHeaders(req: Request): HeadersInit {
  const origin = req.headers.get("origin") ?? "";
  const headers: Record<string, string> = {
    "Access-Control-Allow-Headers":
      "authorization, apikey, content-type, x-client-info, x-vavia-request",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
  if (allowedOrigins().has(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Credentials"] = "true";
  }
  return headers;
}

function json(
  req: Request,
  status: number,
  body: Json,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders(req),
      ...extraHeaders,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function fail(req: Request, status: number, error: string): Response {
  return json(req, status, { error });
}

async function readJson(req: Request): Promise<Json> {
  const text = await req.text();
  if (!text) return {};
  if (text.length > 64_000) throw new Error("request too large");
  const parsed = JSON.parse(text) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("JSON object required");
  }
  return parsed as Json;
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_")
    .replace(/=+$/, "");
}

function base64UrlDecode(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replaceAll("-", "+").replaceAll("_", "/");
  const padded = normalized.padEnd(
    Math.ceil(normalized.length / 4) * 4,
    "=",
  );
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0)) as Uint8Array<ArrayBuffer>;
}

function randomToken(bytes = 32): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(bytes)));
}

async function sha256(value: string | Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = typeof value === "string" ? encoder.encode(value) : value;
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource)) as Uint8Array<ArrayBuffer>;
}

function hex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function byteaHex(bytes: Uint8Array): string {
  return `\\x${hex(bytes)}`;
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

const SESSION_TTL_SECONDS = 5 * 60 * 60;
const SESSION_COOKIE = "vavia_session";

type Session = { userId: string; wallet: string; expiresAt: string };

function sessionCookie(token: string, maxAge: number): string {
  return `${SESSION_COOKIE}=${token}; Max-Age=${maxAge}; Path=/functions/v1/vavia-api; HttpOnly; Secure; SameSite=None; Partitioned`;
}

async function issueSession(
  userId: string,
): Promise<{ token: string; expiresAt: string }> {
  const token = randomToken(32);
  const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000)
    .toISOString();
  await db.from("wallet_sessions").delete().eq("user_id", userId)
    .lt("expires_at", new Date().toISOString());
  const { error } = await db.from("wallet_sessions").insert({
    user_id: userId,
    token_hash: byteaHex(await sha256(token)),
    expires_at: expiresAt,
  });
  if (error) throw new Error("session storage unavailable");
  return { token, expiresAt };
}

function sessionTokenFrom(req: Request): { token: string; viaCookie: boolean } {
  const header = req.headers.get("authorization") ?? "";
  if (header.startsWith("Bearer ") && header.slice(7)) {
    return { token: header.slice(7), viaCookie: false };
  }
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === SESSION_COOKIE && rest.length) {
      return { token: rest.join("="), viaCookie: true };
    }
  }
  return { token: "", viaCookie: false };
}

async function requireSession(req: Request): Promise<Session | null> {
  const { token, viaCookie } = sessionTokenFrom(req);
  if (!token) return null;
  // Cookie auth rides along on cross-site requests, so writes must prove
  // they came from our own page code, not a forged form post.
  if (viaCookie && req.method !== "GET") {
    const origin = req.headers.get("origin") ?? "";
    if (
      req.headers.get("x-vavia-request") !== "1" ||
      !allowedOrigins().has(origin)
    ) return null;
  }
  const { data, error } = await db
    .from("wallet_sessions")
    .select("expires_at, revoked_at, users!inner(id, stellar_address)")
    .eq("token_hash", byteaHex(await sha256(token)))
    .maybeSingle();
  if (error || !data || data.revoked_at) return null;
  if (new Date(data.expires_at).getTime() <= Date.now()) return null;
  const user = data.users as unknown as {
    id: string;
    stellar_address: string;
  };
  return {
    userId: user.id,
    wallet: user.stellar_address,
    expiresAt: data.expires_at,
  };
}

async function handleSession(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  return json(req, 200, {
    address: session.wallet,
    expires_at: session.expiresAt,
  });
}

async function handleLogout(req: Request): Promise<Response> {
  const { token, viaCookie } = sessionTokenFrom(req);
  if (viaCookie) {
    const origin = req.headers.get("origin") ?? "";
    if (
      req.headers.get("x-vavia-request") !== "1" ||
      !allowedOrigins().has(origin)
    ) return fail(req, 403, "Logout request rejected.");
  }
  if (token) {
    await db.from("wallet_sessions").delete()
      .eq("token_hash", byteaHex(await sha256(token)));
  }
  return json(req, 200, { ok: true }, {
    "Set-Cookie": sessionCookie("", 0),
  });
}

function clientIp(req: Request): string {
  return (req.headers.get("x-forwarded-for") ?? "unknown")
    .split(",")[0].trim();
}

async function rateLimit(
  bucket: string,
  key: string,
  limit: number,
  windowSeconds: number,
): Promise<boolean> {
  const keyHash = await sha256(`${bucket}:${key}`);
  const { data, error } = await db.rpc("vavia_rate_limit", {
    wanted_bucket: bucket,
    wanted_key_hash: byteaHex(keyHash),
    wanted_limit: limit,
    wanted_window_seconds: windowSeconds,
  });
  // Fail closed for auth endpoints if the limiter is unavailable.
  return !error && data === true;
}

async function rateLimitMany(
  checks: Array<[string, string, number, number]>,
): Promise<boolean> {
  for (const [bucket, key, limit, windowSeconds] of checks) {
    if (!await rateLimit(bucket, key, limit, windowSeconds)) return false;
  }
  return true;
}

// Cloudflare Turnstile is enforced as soon as its secret is installed.
// Before that, wallet login and the rate limits below are the live gate,
// so turning the widget on cannot lock everyone out by accident.
async function verifyTurnstile(
  req: Request,
  body: Json,
  action: string,
): Promise<boolean> {
  const secret = env("VAVIA_TURNSTILE_SECRET_KEY");
  if (!secret) return true;
  const token = typeof body.turnstile_token === "string"
    ? body.turnstile_token
    : "";
  if (!token || token.length > 4096) return false;
  try {
    const form = new URLSearchParams({
      secret,
      response: token,
      remoteip: clientIp(req),
    });
    const response = await fetch(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      { method: "POST", body: form },
    );
    if (!response.ok) return false;
    const result = await response.json() as Json;
    if (result.success !== true) return false;
    if (result.action && result.action !== action) return false;
    const allowedHosts = new Set(
      (env("VAVIA_TURNSTILE_HOSTNAMES") || "hoce66.github.io,localhost")
        .split(",").map((x) => x.trim().toLowerCase()).filter(Boolean),
    );
    return typeof result.hostname === "string" &&
      allowedHosts.has(result.hostname.toLowerCase());
  } catch {
    return false;
  }
}

async function audit(
  actorId: string | null,
  action: string,
  campaignId: number | null = null,
  detail: Json = {},
): Promise<void> {
  await db.from("audit_log").insert({
    actor_id: actorId,
    action,
    campaign_id: campaignId,
    detail,
  });
}

// Stellar StrKey account id: base32(version byte + 32-byte Ed25519 key + CRC).
function stellarPublicKey(address: string): Uint8Array<ArrayBuffer> | null {
  if (!/^G[A-Z2-7]{55}$/.test(address)) return null;
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits: number[] = [];
  for (const char of address) {
    const value = alphabet.indexOf(char);
    if (value < 0) return null;
    for (let shift = 4; shift >= 0; shift--) bits.push((value >> shift) & 1);
  }
  const bytes = new Uint8Array(35);
  for (let i = 0; i < bytes.length; i++) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i * 8 + j];
    bytes[i] = byte;
  }
  if (bytes[0] !== 48) return null; // account id version byte

  let crc = 0;
  for (const byte of bytes.slice(0, 33)) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) {
      crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) : (crc << 1);
      crc &= 0xffff;
    }
  }
  const expected = bytes[33] | (bytes[34] << 8);
  if (crc !== expected) return null;
  return bytes.slice(1, 33) as Uint8Array<ArrayBuffer>;
}

function signatureBytes(value: unknown): Uint8Array<ArrayBuffer> | null {
  if (typeof value !== "string") return null;
  const clean = value.trim();
  try {
    if (/^[0-9a-fA-F]{128}$/.test(clean)) {
      return Uint8Array.from(
        clean.match(/../g)!.map((part) => parseInt(part, 16)),
      ) as Uint8Array<ArrayBuffer>;
    }
    const binary = atob(clean);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0)) as Uint8Array<ArrayBuffer>;
    return bytes.length === 64 ? bytes : null;
  } catch {
    return null;
  }
}

async function verifyWalletSignature(
  address: string,
  message: string,
  signature: Uint8Array<ArrayBuffer>,
): Promise<boolean> {
  const publicKey = stellarPublicKey(address);
  if (!publicKey || signature.length !== 64) return false;
  // Freighter signMessage follows SEP-53.
  const digest = await sha256(
    encoder.encode(`Stellar Signed Message:\n${message}`),
  );
  const key = await crypto.subtle.importKey(
    "raw",
    publicKey,
    { name: "Ed25519" },
    false,
    ["verify"],
  );
  return crypto.subtle.verify("Ed25519", key, signature, digest);
}

type ProviderConfig = {
  clientId: string;
  clientSecret: string;
  authorize: string;
  token: string;
  scope: string;
};

function providerConfig(provider: Provider): ProviderConfig {
  if (provider === "google" || provider === "youtube") {
    return {
      clientId: env("VAVIA_GOOGLE_CLIENT_ID"),
      clientSecret: env("VAVIA_GOOGLE_CLIENT_SECRET"),
      authorize: "https://accounts.google.com/o/oauth2/v2/auth",
      token: "https://oauth2.googleapis.com/token",
      scope: provider === "youtube"
        ? "openid profile https://www.googleapis.com/auth/youtube.readonly"
        : "openid email profile",
    };
  }
  if (provider === "x") {
    return {
      clientId: env("VAVIA_X_CLIENT_ID"),
      clientSecret: env("VAVIA_X_CLIENT_SECRET"),
      authorize: "https://x.com/i/oauth2/authorize",
      token: "https://api.x.com/2/oauth2/token",
      scope: "tweet.read users.read",
    };
  }
  return {
    clientId: env("VAVIA_DISCORD_CLIENT_ID"),
    clientSecret: env("VAVIA_DISCORD_CLIENT_SECRET"),
    authorize: "https://discord.com/oauth2/authorize",
    token: "https://discord.com/api/oauth2/token",
    scope: "identify",
  };
}

function providerConfigured(provider: Provider): boolean {
  const config = providerConfig(provider);
  return Boolean(config.clientId && config.clientSecret);
}

function redirectUri(provider: Provider): string {
  return `${supabaseUrl}/functions/v1/vavia-api/auth/oauth/${provider}/callback`;
}

function validReturnTo(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (!allowedOrigins().has(url.origin)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

async function encryptVerifier(verifier: string): Promise<string> {
  const keyBytes = await sha256(env("VAVIA_SESSION_SECRET"));
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "AES-GCM" },
    false,
    ["encrypt"],
  );
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce },
      key,
      encoder.encode(verifier),
    ),
  );
  const packed = new Uint8Array(nonce.length + ciphertext.length);
  packed.set(nonce);
  packed.set(ciphertext, nonce.length);
  return base64Url(packed);
}

async function decryptVerifier(value: string): Promise<string> {
  const packed = base64UrlDecode(value);
  const keyBytes = await sha256(env("VAVIA_SESSION_SECRET"));
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "AES-GCM" },
    false,
    ["decrypt"],
  );
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: packed.slice(0, 12) },
    key,
    packed.slice(12),
  );
  return decoder.decode(plain);
}

async function fetchJson(
  url: string,
  init: RequestInit,
): Promise<Json> {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(15_000),
  });
  const data = await response.json().catch(() => ({})) as Json;
  if (!response.ok) throw new Error(`provider request failed ${response.status}`);
  return data;
}

type Identity = {
  providerUserId: string;
  handle: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  profileUrl: string | null;
};

async function exchangeAndProfile(
  provider: Provider,
  code: string,
  verifier: string | null,
): Promise<Identity> {
  const config = providerConfig(provider);
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri(provider),
  });
  const headers: Record<string, string> = {
    "Content-Type": "application/x-www-form-urlencoded",
    "Accept": "application/json",
  };

  if (provider === "x") {
    if (!verifier) throw new Error("missing PKCE verifier");
    form.set("code_verifier", verifier);
    headers.Authorization = `Basic ${
      btoa(`${config.clientId}:${config.clientSecret}`)
    }`;
  } else {
    form.set("client_id", config.clientId);
    form.set("client_secret", config.clientSecret);
  }

  const token = await fetchJson(config.token, {
    method: "POST",
    headers,
    body: form,
  });
  const accessToken = String(token.access_token ?? "");
  if (!accessToken) throw new Error("provider returned no access token");
  const auth = { Authorization: `Bearer ${accessToken}` };

  if (provider === "google") {
    const profile = await fetchJson(
      "https://openidconnect.googleapis.com/v1/userinfo",
      { headers: auth },
    );
    return {
      providerUserId: String(profile.sub ?? ""),
      handle: null,
      displayName: String(profile.name ?? "") || null,
      avatarUrl: String(profile.picture ?? "") || null,
      profileUrl: null,
    };
  }

  if (provider === "youtube") {
    const result = await fetchJson(
      "https://youtube.googleapis.com/youtube/v3/channels?part=snippet&mine=true",
      { headers: auth },
    );
    const items = Array.isArray(result.items) ? result.items : [];
    const channel = (items[0] ?? {}) as Json;
    const snippet = (channel.snippet ?? {}) as Json;
    const thumbnails = (snippet.thumbnails ?? {}) as Json;
    const high = (thumbnails.high ?? thumbnails.default ?? {}) as Json;
    const customUrl = String(snippet.customUrl ?? "").replace(/^@/, "");
    const channelId = String(channel.id ?? "");
    return {
      providerUserId: channelId,
      handle: customUrl || null,
      displayName: String(snippet.title ?? "") || null,
      avatarUrl: String(high.url ?? "") || null,
      profileUrl: customUrl
        ? `https://www.youtube.com/@${customUrl}`
        : channelId
        ? `https://www.youtube.com/channel/${channelId}`
        : null,
    };
  }

  if (provider === "x") {
    const result = await fetchJson(
      "https://api.x.com/2/users/me?user.fields=username,name,profile_image_url",
      { headers: auth },
    );
    const profile = (result.data ?? {}) as Json;
    const username = String(profile.username ?? "");
    return {
      providerUserId: String(profile.id ?? ""),
      handle: username || null,
      displayName: String(profile.name ?? "") || null,
      avatarUrl: String(profile.profile_image_url ?? "") || null,
      profileUrl: username ? `https://x.com/${username}` : null,
    };
  }

  const profile = await fetchJson("https://discord.com/api/users/@me", {
    headers: auth,
  });
  const id = String(profile.id ?? "");
  const avatar = String(profile.avatar ?? "");
  return {
    providerUserId: id,
    handle: String(profile.username ?? "") || null,
    displayName: String(profile.global_name ?? profile.username ?? "") || null,
    avatarUrl: id && avatar
      ? `https://cdn.discordapp.com/avatars/${id}/${avatar}.png`
      : null,
    profileUrl: null,
  };
}

function routePath(req: Request): string {
  const pathname = new URL(req.url).pathname;
  const marker = "/vavia-api";
  const index = pathname.indexOf(marker);
  const path = index >= 0 ? pathname.slice(index + marker.length) : pathname;
  return path === "" ? "/" : path;
}

async function handleHealth(req: Request): Promise<Response> {
  const { error } = await db.from("users").select("id", {
    count: "exact",
    head: true,
  });
  return json(req, error ? 503 : 200, {
    ok: !error,
    backend: "supabase",
    database: error ? "unreachable" : "ready",
    wallet_required_for_funds: true,
    social: Object.fromEntries(
      PROVIDERS.map((provider) => [provider, providerConfigured(provider)]),
    ),
  });
}

async function handleChallenge(req: Request): Promise<Response> {
  const body = await readJson(req);
  const address = String(body.address ?? "");
  if (!stellarPublicKey(address)) return fail(req, 400, "Invalid Stellar address.");
  if (!await rateLimit("challenge", `${clientIp(req)}:${address}`, 10, 60)) {
    return fail(req, 429, "Too many login challenges. Try again shortly.");
  }

  const nonce = randomToken(24);
  const expires = new Date(Date.now() + 5 * 60_000);
  const message = [
    "Vavia wants you to sign in with your Stellar account:",
    address,
    "",
    "Purpose: open your Vavia dashboard and link identity accounts.",
    "Signing this message does not send a transaction or cost a fee.",
    "Network: Stellar testnet",
    `Nonce: ${nonce}`,
    `Expiration Time: ${expires.toISOString()}`,
  ].join("\n");

  const { error } = await db.rpc("vavia_store_wallet_challenge", {
    wanted_address: address,
    wanted_message: message,
    wanted_expires_at: expires.toISOString(),
  });
  if (error) return fail(req, 503, "Login challenge storage is unavailable.");
  return json(req, 200, { message, expires_at: expires.toISOString() });
}

async function handleLogin(req: Request): Promise<Response> {
  const body = await readJson(req);
  const address = String(body.address ?? "");
  const signature = signatureBytes(body.signature);
  if (!stellarPublicKey(address) || !signature) {
    return fail(req, 400, "Invalid wallet login.");
  }
  if (!await rateLimit("login", `${clientIp(req)}:${address}`, 10, 60)) {
    return fail(req, 429, "Too many login attempts. Try again shortly.");
  }

  const { data, error } = await db.rpc("vavia_consume_wallet_challenge", {
    wanted_address: address,
  });
  const challenge = Array.isArray(data) ? data[0] : null;
  if (
    error || !challenge ||
    new Date(challenge.expires_at).getTime() <= Date.now()
  ) {
    return fail(req, 401, "Login challenge expired. Connect again.");
  }
  if (!await verifyWalletSignature(address, challenge.message, signature)) {
    return fail(req, 401, "Wallet signature did not verify.");
  }

  const { data: user, error: userError } = await db
    .from("users")
    .upsert({ stellar_address: address }, { onConflict: "stellar_address" })
    .select("id, stellar_address")
    .single();
  if (userError || !user) return fail(req, 503, "Wallet account is unavailable.");

  await audit(user.id, "wallet_login");
  const session = await issueSession(user.id);
  // Remember me keeps the cookie for 5 hours so a refresh stays signed
  // in. Without it the token lives in tab memory only.
  const remember = body.remember !== false;
  return json(req, 200, {
    token: session.token,
    address: user.stellar_address,
    expires_at: session.expiresAt,
    wallet_required_for_funds: true,
  }, remember
    ? { "Set-Cookie": sessionCookie(session.token, SESSION_TTL_SECONDS) }
    : {});
}

async function handleProviders(req: Request): Promise<Response> {
  return json(req, 200, {
    wallet: { provider: "freighter", required_for_funds: true },
    social: Object.fromEntries(PROVIDERS.map((provider) => [provider, {
      configured: providerConfigured(provider),
      purpose: provider === "x" || provider === "youtube"
        ? "creator identity badge only; never fund authority"
        : "identity, notifications, and support only; never fund authority",
      redirect_uri: redirectUri(provider),
    }])),
  });
}

async function handleLinkStart(
  req: Request,
  provider: Provider,
): Promise<Response> {
  const session = await requireSession(req);
  if (!session) {
    return fail(
      req,
      401,
      "Connect and sign in with Freighter first; social identity links to your wallet and never controls funds.",
    );
  }
  if (!providerConfigured(provider)) {
    return json(req, 501, {
      error: `${provider} OAuth needs Supabase Edge Function secrets before it can open.`,
      configured: false,
      wallet_required_for_funds: true,
    });
  }
  if (!await rateLimit("oauth-start", `${clientIp(req)}:${session.wallet}`, 20, 60)) {
    return fail(req, 429, "Too many identity link attempts. Try again shortly.");
  }

  const body = await readJson(req);
  const returnTo = validReturnTo(body.return_to) ??
    `${env("VAVIA_PUBLIC_SITE_URL") || "https://hoce66.github.io/vavia"}/#/support`;
  const state = randomToken(32);
  const stateHash = await sha256(state);
  const verifier = provider === "x" ? randomToken(48) : null;
  const expires = new Date(Date.now() + 10 * 60_000);

  const { error } = await db.rpc("vavia_store_oauth_state", {
    wanted_state_hash: byteaHex(stateHash),
    wanted_provider: provider,
    wanted_user_id: session.userId,
    wanted_wallet_address: session.wallet,
    wanted_verifier_ciphertext: verifier
      ? await encryptVerifier(verifier)
      : null,
    wanted_return_to: returnTo,
    wanted_expires_at: expires.toISOString(),
  });
  if (error) return fail(req, 503, "Identity link storage is unavailable.");

  const config = providerConfig(provider);
  const params = new URLSearchParams({
    response_type: "code",
    client_id: config.clientId,
    redirect_uri: redirectUri(provider),
    scope: config.scope,
    state,
  });
  if (provider === "google" || provider === "youtube") {
    params.set("access_type", "online");
    params.set("prompt", "select_account");
  }
  if (provider === "x" && verifier) {
    params.set("code_challenge", base64Url(await sha256(verifier)));
    params.set("code_challenge_method", "S256");
  }

  return json(req, 200, {
    provider,
    authorize_url: `${config.authorize}?${params}`,
    purpose: "identity only; never fund authority",
  });
}

function redirectWithResult(returnTo: string, key: string, value: string): Response {
  const url = new URL(returnTo);
  if (url.hash) {
    const separator = url.hash.includes("?") ? "&" : "?";
    url.hash = `${url.hash}${separator}${key}=${encodeURIComponent(value)}`;
  } else {
    url.searchParams.set(key, value);
  }
  return Response.redirect(url.toString(), 302);
}

async function handleCallback(
  req: Request,
  provider: Provider,
): Promise<Response> {
  const url = new URL(req.url);
  const code = url.searchParams.get("code") ?? "";
  const state = url.searchParams.get("state") ?? "";
  const fallback = `${env("VAVIA_PUBLIC_SITE_URL") || "https://hoce66.github.io/vavia"}/#/support`;
  if (!code || !state) return redirectWithResult(fallback, "identity_error", provider);
  if (!await rateLimit("oauth-callback", clientIp(req), 30, 60)) {
    return redirectWithResult(fallback, "identity_error", provider);
  }

  const stateHash = await sha256(state);
  const { data, error } = await db.rpc("vavia_consume_oauth_state", {
    wanted_state_hash: byteaHex(stateHash),
  });
  const saved = Array.isArray(data) ? data[0] : null;
  if (
    error || !saved || saved.provider !== provider ||
    new Date(saved.expires_at).getTime() <= Date.now()
  ) {
    return redirectWithResult(fallback, "identity_error", provider);
  }

  try {
    const verifier = saved.verifier_ciphertext
      ? await decryptVerifier(saved.verifier_ciphertext)
      : null;
    const identity = await exchangeAndProfile(provider, code, verifier);
    if (!identity.providerUserId) throw new Error("missing provider user id");

    const { data: existing } = await db
      .from("social_identities")
      .select("user_id")
      .eq("provider", provider)
      .eq("provider_user_id", identity.providerUserId)
      .maybeSingle();
    if (existing && existing.user_id !== saved.user_id) {
      await audit(saved.user_id, "identity_link_conflict", null, { provider });
      return redirectWithResult(saved.return_to, "identity_error", "already_linked");
    }

    // Switching the linked creator account invalidates prior bio confirmation.
    await db.from("social_identities")
      .delete()
      .eq("provider", provider)
      .eq("user_id", saved.user_id);
    const { error: insertError } = await db.from("social_identities").insert({
      provider,
      provider_user_id: identity.providerUserId,
      user_id: saved.user_id,
      handle: identity.handle,
      display_name: identity.displayName,
      avatar_url: identity.avatarUrl,
      profile_url: identity.profileUrl,
      verified_at: new Date().toISOString(),
    });
    if (insertError) throw insertError;

    if (provider === "x" || provider === "youtube") {
      await db.from("campaign_metadata")
        .update({
          official_link_status: "pending",
          official_link_checked_at: null,
          official_link_checked_by: null,
        })
        .eq("seller_id", saved.user_id)
        .eq("official_link_provider", provider)
        .eq("official_link_status", "confirmed");
    }
    await audit(saved.user_id, "identity_linked", null, { provider });
    return redirectWithResult(saved.return_to, "identity_linked", provider);
  } catch {
    await audit(saved.user_id, "identity_link_failed", null, { provider });
    return redirectWithResult(saved.return_to, "identity_error", provider);
  }
}

const AVATAR_COLORS = ["#f04e23", "#d97706", "#15803d", "#0f766e", "#2563eb", "#7c3aed", "#db2777", "#292524"];
const AVATAR_MASCOTS = ["waving", "pointing", "parcel", "guard", "celebrate", "peek", "courier"];
// Avatar is either a built-in mascot id or a small resized gallery photo.
// Anything else is rejected so the public profile can never carry a script
// or an external tracking image.
function cleanAvatarImage(v: unknown): string | null {
  if (v == null || v === "") return "";
  if (typeof v !== "string" || v.length > 90000) return null;
  if (v.startsWith("mascot:") && AVATAR_MASCOTS.includes(v.slice(7))) return v;
  if (/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(v)) return v;
  return null;
}

async function handleMyProfile(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const { data, error } = await db.from("users")
    .select("stellar_address, display_name, avatar_color, avatar_image").eq("id", session.userId).maybeSingle();
  if (error || !data) return fail(req, 503, "Profile is unavailable.");
  return json(req, 200, { profile: {
    wallet: data.stellar_address,
    display_name: data.display_name ?? "",
    avatar_color: AVATAR_COLORS.includes(data.avatar_color) ? data.avatar_color : AVATAR_COLORS[0],
    avatar_image: cleanAvatarImage(data.avatar_image) ?? "",
  } });
}

async function handleProfileSave(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const body = await readJson(req);
  const name = typeof body.display_name === "string" ? body.display_name.trim().replace(/\s+/g, " ") : "";
  const color = typeof body.avatar_color === "string" ? body.avatar_color : "";
  if (!name || name.length > 40 || /[\u0000-\u001f\u007f]/.test(name)) {
    return fail(req, 400, "Display name must be 1 to 40 characters.");
  }
  if (!AVATAR_COLORS.includes(color)) return fail(req, 400, "Pick an avatar color from the list.");
  const image = cleanAvatarImage(body.avatar_image);
  if (image === null) return fail(req, 400, "Pick a mascot picture or a small gallery photo.");
  const { data, error } = await db.from("users")
    .update({ display_name: name, avatar_color: color, avatar_image: image || null, updated_at: new Date().toISOString() })
    .eq("id", session.userId)
    .select("stellar_address, display_name, avatar_color, avatar_image").maybeSingle();
  if (error || !data) return fail(req, 503, "Profile could not be saved.");
  await audit(session.userId, "profile_saved", null, {});
  return json(req, 200, { profile: {
    wallet: data.stellar_address, display_name: data.display_name, avatar_color: data.avatar_color,
    avatar_image: cleanAvatarImage(data.avatar_image) ?? "",
  } });
}

async function handleMyIdentities(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const { data, error } = await db
    .from("social_identities")
    .select("provider, handle, display_name, avatar_url, profile_url, verified_at, linked_at")
    .eq("user_id", session.userId)
    .order("provider");
  if (error) return fail(req, 503, "Identities are unavailable.");
  return json(req, 200, { identities: data ?? [] });
}

async function handleUnlink(
  req: Request,
  provider: Provider,
): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const { error } = await db.from("social_identities")
    .delete()
    .eq("provider", provider)
    .eq("user_id", session.userId);
  if (error) return fail(req, 503, "Identity could not be unlinked.");
  if (provider === "x" || provider === "youtube") {
    await db.from("campaign_metadata")
      .update({
        official_link_status: "pending",
        official_link_checked_at: null,
        official_link_checked_by: null,
      })
      .eq("seller_id", session.userId)
      .eq("official_link_provider", provider);
  }
  await audit(session.userId, "identity_unlinked", null, { provider });
  return json(req, 200, { unlinked: provider });
}

async function handlePublicIdentity(
  req: Request,
  campaignId: number,
): Promise<Response> {
  const { data, error } = await db
    .from("campaign_identity_badges")
    .select("*")
    .eq("campaign_id", campaignId)
    .maybeSingle();
  if (error) return fail(req, 503, "Creator identity is unavailable.");
  const campaign = await fetchCampaign(campaignId);
  if (!data || !campaign?.on_chain_verified) {
    return fail(req, 404, "Campaign not found.");
  }
  return json(req, 200, {
    campaign_id: data.campaign_id,
    seller: data.seller_address,
    seller_identities: Array.isArray(data.seller_identities)
      ? data.seller_identities.filter((x: any) =>
        x.provider === "x" || x.provider === "youtube")
      : [],
    identity_verified: Boolean(data.identity_verified),
    official_link_provider: data.official_link_status === "confirmed"
      ? data.official_link_provider
      : null,
    official_link_url: data.official_link_status === "confirmed"
      ? data.official_link_url
      : null,
    official_link_status: data.official_link_status,
    official_link_checked_at: data.official_link_checked_at,
    badge_meaning:
      "OAuth control of the official account plus a confirmed campaign link in its bio or post. It is not a delivery guarantee.",
  });
}

function validOfficialUrl(provider: Provider, value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return null;
    const hosts = provider === "x"
      ? new Set(["x.com", "www.x.com", "twitter.com", "www.twitter.com"])
      : new Set([
        "youtube.com",
        "www.youtube.com",
        "m.youtube.com",
        "youtu.be",
      ]);
    return hosts.has(url.hostname.toLowerCase()) ? url.toString() : null;
  } catch {
    return null;
  }
}

async function handleOfficialLinkSubmit(
  req: Request,
  campaignId: number,
): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const body = await readJson(req);
  const provider = String(body.provider ?? "") as Provider;
  if (provider !== "x" && provider !== "youtube") {
    return fail(req, 400, "Official link provider must be X or YouTube.");
  }
  const officialUrl = validOfficialUrl(provider, body.official_link_url);
  if (!officialUrl) return fail(req, 400, "Official link must be an HTTPS X or YouTube URL.");

  const { data: campaign } = await db
    .from("campaign_metadata")
    .select("campaign_id, seller_id")
    .eq("campaign_id", campaignId)
    .maybeSingle();
  if (!campaign) return fail(req, 404, "Campaign not found.");
  if (campaign.seller_id !== session.userId) {
    return fail(req, 403, "Only the campaign seller can submit the official link.");
  }

  const { data: identity } = await db
    .from("social_identities")
    .select("provider")
    .eq("provider", provider)
    .eq("user_id", session.userId)
    .not("verified_at", "is", null)
    .maybeSingle();
  if (!identity) {
    return fail(req, 409, `Link ${provider} by OAuth before submitting its official bio or post.`);
  }

  const { error } = await db.from("campaign_metadata")
    .update({
      official_link_provider: provider,
      official_link_url: officialUrl,
      official_link_status: "pending",
      official_link_checked_at: null,
      official_link_checked_by: null,
    })
    .eq("campaign_id", campaignId)
    .eq("seller_id", session.userId);
  if (error) return fail(req, 503, "Official link could not be saved.");
  await audit(session.userId, "official_link_submitted", campaignId, { provider });
  return json(req, 200, {
    campaign_id: campaignId,
    official_link_provider: provider,
    official_link_url: officialUrl,
    official_link_status: "pending",
  });
}

async function handleOfficialLinkReview(
  req: Request,
  campaignId: number,
): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const { data: roles } = await db
    .from("role_memberships")
    .select("role")
    .eq("user_id", session.userId)
    .is("campaign_id", null)
    .in("role", ["owner", "support"]);
  if (!roles?.length) return fail(req, 403, "Owner or support review required.");

  const body = await readJson(req);
  const decision = String(body.decision ?? "");
  if (decision !== "confirmed" && decision !== "rejected") {
    return fail(req, 400, "Decision must be confirmed or rejected.");
  }
  const { data: campaign } = await db
    .from("campaign_metadata")
    .select("seller_id, official_link_provider, official_link_url, official_link_status")
    .eq("campaign_id", campaignId)
    .maybeSingle();
  if (!campaign) return fail(req, 404, "Campaign not found.");
  if (campaign.seller_id === session.userId) {
    return fail(req, 403, "A seller cannot confirm their own official link.");
  }
  if (!campaign.official_link_url || campaign.official_link_status !== "pending") {
    return fail(req, 409, "No pending official link to review.");
  }

  const { error } = await db.from("campaign_metadata")
    .update({
      official_link_status: decision,
      official_link_checked_at: new Date().toISOString(),
      official_link_checked_by: session.userId,
    })
    .eq("campaign_id", campaignId)
    .eq("official_link_status", "pending");
  if (error) return fail(req, 503, "Official link review could not be saved.");
  await audit(session.userId, "official_link_reviewed", campaignId, {
    provider: campaign.official_link_provider,
    decision,
  });
  return json(req, 200, {
    campaign_id: campaignId,
    official_link_status: decision,
  });
}

// Campaign, order, survey, tracking, ticket, owner, and notification routes.
// These mirror the old Python API shapes so the website needs no changes.
// Every query runs with the secret key, so each handler scopes by the wallet
// session itself: seller-only survey ciphertext, buyer/seller-only tracking,
// owner aggregates with no private rows. Counters come from real orders,
// never from client-supplied totals.

// Campaigns created before the 30-combination redeploy keep their
// locked funds on the legacy contract. Each campaign row names its
// contract; only allowlisted contracts can verify terms, so a
// lookalike contract still cannot mint a fake campaign.
const LEGACY_CONTRACT_ID =
  "CD7IMYVQFPSHZHR3URCO6A6GPBB6DZRZA5VVKL6DJO4APVWCSLHMFOLA";
const DEFAULT_CONTRACT_ID =
  "CBHUEQVUBMTWMPFB2RWWVBMPNNP55K6NNRGYQ7E4Q76TCQB4VXBRH6UO";
const PREVIOUS_CONTRACT_ID =
  "CBKE6DH5LCHIHCW7ZIORHEVDDTOFMIBINDAYP2YQPM4EV32G2Y4OCAJ6";
const MAX_VARIANTS = 30;

function asInt(value: unknown, min: number, max: number): number | null {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
}

function asText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text.length > 0 && text.length <= max ? text : null;
}

function hexToBytes(value: unknown): Uint8Array<ArrayBuffer> | null {
  if (typeof value !== "string") return null;
  const clean = value.trim().replace(/^0x/, "");
  if (!/^[0-9a-fA-F]+$/.test(clean) || clean.length % 2 !== 0) return null;
  return Uint8Array.from(
    clean.match(/../g)!.map((part) => parseInt(part, 16)),
  ) as Uint8Array<ArrayBuffer>;
}

function byteaToBytes(value: unknown): Uint8Array<ArrayBuffer> | null {
  if (typeof value !== "string") return null;
  return hexToBytes(value.replace(/^\\x/, ""));
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(value: unknown): Uint8Array<ArrayBuffer> | null {
  if (typeof value !== "string" || value.length > 8192) return null;
  try {
    const binary = atob(value);
    return Uint8Array.from(binary, (char) =>
      char.charCodeAt(0)) as Uint8Array<ArrayBuffer>;
  } catch {
    return null;
  }
}

function epochSeconds(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const ms = new Date(value).getTime();
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
}

async function ensureUser(address: string): Promise<string | null> {
  const { data, error } = await db
    .from("users")
    .upsert({ stellar_address: address }, { onConflict: "stellar_address" })
    .select("id")
    .single();
  return error || !data ? null : data.id;
}

async function grantRole(
  userId: string,
  role: string,
  campaignId: number,
): Promise<void> {
  await db.from("role_memberships").upsert(
    { user_id: userId, role, campaign_id: campaignId },
    { onConflict: "user_id,role,campaign_id", ignoreDuplicates: true },
  );
}

async function hasGlobalRole(
  userId: string,
  roles: string[],
): Promise<boolean> {
  const { data } = await db
    .from("role_memberships")
    .select("role")
    .eq("user_id", userId)
    .is("campaign_id", null)
    .in("role", roles);
  return Boolean(data?.length);
}

async function hasCampaignRole(
  userId: string,
  role: string,
  campaignId: number,
): Promise<boolean> {
  const { data } = await db
    .from("role_memberships")
    .select("role")
    .eq("user_id", userId)
    .eq("role", role)
    .or(`campaign_id.eq.${campaignId},campaign_id.is.null`);
  return Boolean(data?.length);
}

async function notify(
  userId: string,
  campaignId: number | null,
  kind: string,
  title: string,
  body: string,
): Promise<void> {
  await db.from("notifications").insert({
    user_id: userId,
    campaign_id: campaignId,
    kind,
    title,
    body,
  });
}

async function purgeExpiredPrivate(): Promise<void> {
  await db.rpc("vavia_delete_expired_private_data");
}

type CampaignRow = Record<string, any>;

const CAMPAIGN_PHASES = new Set([
  "open",
  "cancelled",
  "failed",
  "production",
  "shipped",
  "disputed",
  "resolved",
  "completed",
]);
// The database phase is only a display cache. A seller can cancel, close,
// ship, dispute, or release directly on-chain, so verified campaigns are
// read back from the contract before they are shown. If that
// read cannot be trusted, the phase is unknown rather than stale "open";
// joining and signing actions stay closed until the chain answers again.
async function refreshCampaignPhases(
  rows: CampaignRow[],
  addressOf: Map<string, string>,
): Promise<void> {
  await Promise.all(rows.map(async (row) => {
    const storedPhase = String(row.phase || "open").toLowerCase();
    if (
      !row.on_chain_verified ||
      !row.contract_campaign_id ||
      !isAllowedContractId(row.contract_id)
    ) return;

    const seller = addressOf.get(row.seller_id) ?? "";
    const storedTerms = byteaToBytes(row.terms_hash);
    if (!stellarPublicKey(seller) || !storedTerms) {
      row.phase = "unknown";
      row.on_chain_verified = false;
      return;
    }

    let chain: OnChainCampaign;
    try {
      chain = await fetchOnChainCampaign(
        Number(row.contract_campaign_id),
        seller,
        row.contract_id,
      );
    } catch {
      row.phase = "unknown";
      row.on_chain_verified = false;
      return;
    }
    if (
      chain.seller !== seller ||
      chain.termsHashHex !== hex(storedTerms) ||
      !CAMPAIGN_PHASES.has(chain.status)
    ) {
      row.phase = "unknown";
      row.on_chain_verified = false;
      return;
    }

    const paid = {
      fee_paid_stroops: chain.feePaid,
      production_paid_stroops: chain.productionPaid,
      final_paid_stroops: chain.finalPaid,
      refunded_stroops: chain.refundedTotal,
    };
    const changed = storedPhase !== chain.status ||
      Object.entries(paid).some(([key, value]) =>
        Number(row[key] || 0) !== value
      );
    row.phase = chain.status;
    Object.assign(row, paid);
    if (!changed) return;

    await db.from("campaign_metadata").update({
      phase: chain.status,
      ...paid,
      updated_at: new Date().toISOString(),
    })
      .eq("campaign_id", row.campaign_id)
      .eq("contract_id", row.contract_id)
      .eq("contract_campaign_id", row.contract_campaign_id)
      .eq("on_chain_verified", true);
  }));
}

async function campaignPublic(rows: CampaignRow[]): Promise<Json[]> {
  if (!rows.length) return [];
  const ids = rows.map((row) => row.campaign_id);
  const userIds = [
    ...new Set(
      rows.flatMap((row) => [row.seller_id, row.supplier_id, row.arbiter_id])
        .filter(Boolean),
    ),
  ];
  const [{ data: users }, { data: orders }, { data: badges }] =
    await Promise.all([
      db.from("users").select("id, stellar_address, display_name, avatar_color, avatar_image").in("id", userIds),
      // Counters only ever come from orders verified against a locked
      // on-chain contribution. An unverified row must not move units,
      // buyers, or raised totals.
      db.from("orders")
        .select("campaign_id, buyer_id, variant_id, qty, amount_stroops, shipping_stroops, items_json")
        .eq("on_chain_verified", true)
        .in("campaign_id", ids),
      db.from("campaign_identity_badges").select("*").in("campaign_id", ids),
    ]);
  const addressOf = new Map(
    (users ?? []).map((user: any) => [user.id, user.stellar_address]),
  );
  const userOf = new Map((users ?? []).map((user: any) => [user.id, user]));
  const badgeOf = new Map(
    (badges ?? []).map((badge: any) => [badge.campaign_id, badge]),
  );
  await refreshCampaignPhases(rows, addressOf);
  return rows.map((row) => {
    const own = (orders ?? []).filter((order: any) =>
      order.campaign_id === row.campaign_id
    );
    const badge = badgeOf.get(row.campaign_id);
    const claimedByVariant = new Map<number, number>();
    for (const order of own) {
      const items = Array.isArray(order.items_json) && order.items_json.length
        ? order.items_json
        : [{ variant_id: order.variant_id, qty: order.qty }];
      for (const item of items) {
        claimedByVariant.set(
          Number(item.variant_id),
          (claimedByVariant.get(Number(item.variant_id)) ?? 0) +
            Number(item.qty || 0),
        );
      }
    }
    return {
      campaign_id: row.campaign_id,
      contract_id: row.contract_id,
      contract_campaign_id: row.contract_campaign_id
        ? Number(row.contract_campaign_id)
        : null,
      on_chain_verified: Boolean(row.on_chain_verified),
      seller: addressOf.get(row.seller_id) ?? "",
      seller_name: userOf.get(row.seller_id)?.display_name ?? "",
      seller_avatar_color: AVATAR_COLORS.includes(userOf.get(row.seller_id)?.avatar_color)
        ? userOf.get(row.seller_id).avatar_color : AVATAR_COLORS[0],
      seller_avatar_image: cleanAvatarImage(userOf.get(row.seller_id)?.avatar_image) ?? "",
      supplier: row.supplier_id ? addressOf.get(row.supplier_id) ?? "" : "",
      arbiter: addressOf.get(row.arbiter_id) ?? "",
      title: row.title,
      description: row.description,
      image_url: row.image_url,
      image_urls: Array.isArray(row.image_urls_json) ? row.image_urls_json : row.image_url ? [row.image_url] : [],
      terms_hash: byteaToBytes(row.terms_hash)
        ? hex(byteaToBytes(row.terms_hash)!)
        : "",
      soft_units: row.soft_units,
      soft_funds_stroops: row.soft_funds_stroops,
      hard_units: row.hard_units,
      hard_funds_stroops: row.hard_funds_stroops,
      deadline: epochSeconds(row.deadline),
      ships_by: row.ships_by,
      phase: row.phase || "open",
      variants: (Array.isArray(row.variants_json) ? row.variants_json : [])
        .map((variant: any, index: number) => ({
          ...variant,
          claimed: claimedByVariant.get(index) ?? 0,
        })),
      product_kind: productKindOf(row),
      variant_category: variantCategoryOf(row),
      fulfillment_status: deriveFulfillment(
        row,
        own.reduce((sum: number, order: any) => sum + order.qty, 0),
        // Minimum is product money only. Shipping is locked for delivery,
        // but it must not make an underfunded product look funded.
        own.reduce(
          (sum: number, order: any) =>
            sum + Math.max(0, Number(order.amount_stroops) - Number(order.shipping_stroops || 0)),
          0,
        ),
      ),
      shipping_enabled: row.shipping_enabled,
      shipping_flat: Array.isArray(row.shipping_zones_json)
        ? Number(row.shipping_zones_json[0]?.price || 0)
        : 0,
      shipping_zones: Array.isArray(row.shipping_zones_json)
        ? row.shipping_zones_json
        : [],
      units: own.reduce((sum: number, order: any) => sum + order.qty, 0),
      buyers: new Set(own.map((order: any) => order.buyer_id)).size,
      raised_stroops: own.reduce(
        (sum: number, order: any) => sum + Number(order.amount_stroops),
        0,
      ),
      product_raised_stroops: own.reduce(
        (sum: number, order: any) =>
          sum + Math.max(0, Number(order.amount_stroops) - Number(order.shipping_stroops || 0)),
        0,
      ),
      fee_paid_stroops: Number(row.fee_paid_stroops || 0),
      production_paid_stroops: Number(row.production_paid_stroops || 0),
      final_paid_stroops: Number(row.final_paid_stroops || 0),
      refunded_stroops: Number(row.refunded_stroops || 0),
      review_days: row.review_days,
      seller_identities: Array.isArray(badge?.seller_identities)
        ? badge.seller_identities.filter((x: any) =>
          x.provider === "x" || x.provider === "youtube")
        : [],
      identity_verified: Boolean(badge?.identity_verified),
      official_link_url: row.official_link_status === "confirmed"
        ? row.official_link_url
        : null,
      official_link_status: row.official_link_status || "not_submitted",
      official_link_checked_at: epochSeconds(row.official_link_checked_at),
      source: "backend-database",
    };
  });
}

async function fetchCampaign(campaignId: number): Promise<CampaignRow | null> {
  const { data } = await db
    .from("campaign_metadata")
    .select("*")
    .eq("campaign_id", campaignId)
    .maybeSingle();
  return data ?? null;
}

async function fetchOrder(orderId: string): Promise<Record<string, any> | null> {
  if (!/^[0-9a-fA-F-]{36}$/.test(orderId)) return null;
  const { data } = await db
    .from("orders")
    .select("*")
    .eq("id", orderId)
    .maybeSingle();
  return data ?? null;
}


// Fulfillment is the off-chain delivery story layered on the contract
// phase. The contract still decides money movement; this status only
// decides when addresses, tracking, pickup, chat, and digital delivery
// open. Minimums are counted from verified orders only, so an unverified
// row can never unlock delivery data.
function productKindOf(campaign: CampaignRow | null | undefined): string {
  return campaign?.product_kind === "digital" ? "digital" : "physical";
}

const VARIANT_CATEGORIES = new Set([
  "physical-size-color",
  "physical-no-size",
  "digital",
]);

function variantCategoryOf(campaign: CampaignRow | null | undefined): string {
  const stored = Array.isArray(campaign?.variants_json)
    ? campaign.variants_json[0]?.category
    : null;
  if (VARIANT_CATEGORIES.has(stored)) return stored;
  if (productKindOf(campaign) === "digital") return "digital";
  const variants = Array.isArray(campaign?.variants_json)
    ? campaign.variants_json
    : [];
  return variants.some((v: any) => v?.size) && variants.some((v: any) => v?.color)
    ? "physical-size-color"
    : "physical-no-size";
}

function minimumReached(
  campaign: CampaignRow,
  units: number,
  raisedStroops: number,
): boolean {
  const softUnits = Number(campaign.soft_units || 0);
  const softFunds = Number(campaign.soft_funds_stroops || 0);
  return softUnits > 0 && softFunds > 0 && units >= softUnits &&
    raisedStroops >= softFunds;
}

function deriveFulfillment(
  campaign: CampaignRow,
  units: number,
  raisedStroops: number,
): string {
  const phase = String(campaign.phase || "open").toLowerCase();
  // Terminal and shipped contract phases win over any creator-set status.
  if (
    ["cancelled", "failed", "completed", "disputed", "shipped"].includes(phase)
  ) return phase;
  const stored = String(campaign.fulfillment_status || "open").toLowerCase();
  if (stored === "refunded" || stored === "delivered") return stored;
  const minimum = minimumReached(campaign, units, raisedStroops);
  if (
    minimum &&
    ["in_production", "ready_to_ship", "ready_for_pickup", "digital_ready"]
      .includes(stored)
  ) return stored;
  if (phase === "production") return "in_production";
  if (minimum) return "minimum_reached";
  return "open";
}

type CampaignState = {
  phase: string;
  fulfillment_status: string;
  minimum_reached: boolean;
  units: number;
  raised_stroops: number;
  product_kind: string;
};

async function verifiedOrderTotals(
  campaignIds: number[],
): Promise<Map<number, { units: number; raised: number }>> {
  const totals = new Map<number, { units: number; raised: number }>();
  if (!campaignIds.length) return totals;
  const { data, error } = await db.from("orders")
    .select("campaign_id, qty, amount_stroops, shipping_stroops")
    .eq("on_chain_verified", true)
    .in("campaign_id", campaignIds);
  if (error) throw new Error("verified order totals unavailable");
  for (const order of data ?? []) {
    const entry = totals.get(order.campaign_id) ?? { units: 0, raised: 0 };
    entry.units += Number(order.qty || 0);
    entry.raised += Math.max(0, Number(order.amount_stroops || 0) - Number(order.shipping_stroops || 0));
    totals.set(order.campaign_id, entry);
  }
  return totals;
}

function stateFromTotals(
  campaign: CampaignRow,
  totals: Map<number, { units: number; raised: number }>,
): CampaignState {
  const entry = totals.get(campaign.campaign_id) ?? { units: 0, raised: 0 };
  return {
    phase: String(campaign.phase || "open").toLowerCase(),
    fulfillment_status: deriveFulfillment(campaign, entry.units, entry.raised),
    minimum_reached: minimumReached(campaign, entry.units, entry.raised),
    units: entry.units,
    raised_stroops: entry.raised,
    product_kind: productKindOf(campaign),
  };
}

async function campaignState(
  campaign: CampaignRow,
  refreshPhase = false,
): Promise<CampaignState> {
  if (refreshPhase) {
    const seller = await userAddress(campaign.seller_id);
    if (seller) {
      await refreshCampaignPhases(
        [campaign],
        new Map([[campaign.seller_id, seller]]),
      );
    }
  }
  return stateFromTotals(
    campaign,
    await verifiedOrderTotals([campaign.campaign_id]),
  );
}

async function fulfillmentMap(
  campaigns: CampaignRow[],
): Promise<Map<number, CampaignState>> {
  const totals = await verifiedOrderTotals(
    campaigns.map((campaign) => campaign.campaign_id),
  );
  return new Map(
    campaigns.map((campaign) => [
      campaign.campaign_id,
      stateFromTotals(campaign, totals),
    ]),
  );
}

function deriveOrderStatus(
  order: Record<string, any>,
  fulfillmentStatus: string,
  disputeOpen = false,
): string {
  const own = String(order.status || "joined").toLowerCase();
  if (disputeOpen || own === "disputed" || fulfillmentStatus === "disputed") {
    return "disputed";
  }
  if (
    own === "refunded" || own === "cancelled" ||
    ["refunded", "cancelled", "failed"].includes(fulfillmentStatus)
  ) return "refunded";
  if (fulfillmentStatus === "completed") return "completed";
  if (order.received_at || own === "received" || own === "delivered") {
    return "delivered";
  }
  if (own === "shipped" || fulfillmentStatus === "shipped") return "shipped";
  if (fulfillmentStatus === "open") return "joined";
  if (
    [
      "minimum_reached",
      "in_production",
      "ready_to_ship",
      "ready_for_pickup",
      "digital_ready",
      "delivered",
    ].includes(fulfillmentStatus)
  ) return fulfillmentStatus;
  return "joined";
}

async function notifyVerifiedBuyers(
  campaign: CampaignRow,
  kind: string,
  title: string,
  body: string,
): Promise<void> {
  const { data } = await db.from("orders").select("buyer_id")
    .eq("campaign_id", campaign.campaign_id)
    .eq("on_chain_verified", true);
  const buyerIds = [
    ...new Set((data ?? []).map((order: any) => order.buyer_id)),
  ].filter((buyerId) => buyerId !== campaign.seller_id);
  if (!buyerIds.length) return;
  await db.from("notifications").insert(
    buyerIds.map((buyerId) => ({
      user_id: buyerId,
      campaign_id: campaign.campaign_id,
      kind,
      title,
      body,
    })),
  );
}

async function handlePublicCampaigns(req: Request): Promise<Response> {
  const { data, error } = await db
    .from("campaign_metadata")
    .select("*")
    .eq("on_chain_verified", true)
    .order("campaign_id");
  if (error) return fail(req, 503, "Campaigns are unavailable.");
  const campaigns = (await campaignPublic(data ?? []))
    .filter((campaign) => campaign.on_chain_verified);
  return json(req, 200, {
    campaigns,
    data_source: "backend-database",
  });
}

async function handleFeatured(req: Request): Promise<Response> {
  const { data, error } = await db
    .from("campaign_metadata")
    .select("*")
    .eq("on_chain_verified", true)
    .order("created_at", { ascending: false })
    .limit(20);
  if (error) return fail(req, 503, "Campaigns are unavailable.");
  const campaigns = (await campaignPublic(data ?? []))
    .filter((campaign) => campaign.on_chain_verified);
  return json(req, 200, {
    campaign: campaigns[0] ?? null,
    backend: "supabase",
    data_source: "backend-database",
  });
}

async function handleSellerKey(
  req: Request,
  campaignId: number,
): Promise<Response> {
  const campaign = await fetchCampaign(campaignId);
  if (!campaign?.on_chain_verified) {
    return fail(req, 404, "Campaign not found.");
  }
  const { data: seller } = await db
    .from("users")
    .select("stellar_address, encryption_public_key, encryption_fingerprint")
    .eq("id", campaign.seller_id)
    .maybeSingle();
  const publicKey = byteaToBytes(seller?.encryption_public_key);
  if (!seller || !publicKey) {
    return fail(req, 409, "Seller has not registered an encryption key yet.");
  }
  return json(req, 200, {
    seller: seller.stellar_address,
    public_key: bytesToBase64(publicKey),
    fingerprint: seller.encryption_fingerprint,
    algorithm: "x25519-hkdf-sha256-aes-256-gcm",
  });
}

async function handleAggregate(
  req: Request,
  campaignId: number,
): Promise<Response> {
  const { data } = await db
    .from("aggregate_proofs")
    .select("*")
    .eq("campaign_id", campaignId)
    .maybeSingle();
  const campaign = await fetchCampaign(campaignId);
  if (!data || !campaign?.on_chain_verified) {
    return fail(req, 404, "Aggregate proof not found.");
  }
  const digest = byteaToBytes(data.aggregate_hash);
  return json(req, 200, {
    campaign_id: data.campaign_id,
    buyers: data.buyers,
    units: data.units,
    volume_stroops: Number(data.volume_stroops),
    tx_hashes: data.tx_hashes ?? [],
    completed_at: epochSeconds(data.completed_at),
    aggregate_hash: digest ? hex(digest) : "",
    personal_data_included: false,
  });
}

async function handleEncryptionKey(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const body = await readJson(req);
  const publicKey = base64ToBytes(body.public_key);
  const fingerprint = asText(body.fingerprint, 64);
  if (!publicKey || publicKey.length !== 32 || !fingerprint ||
    fingerprint.length !== 32) {
    return fail(req, 400, "Invalid X25519 public key.");
  }
  const { error } = await db.from("users").update({
    encryption_public_key: byteaHex(publicKey),
    encryption_fingerprint: fingerprint,
  }).eq("id", session.userId);
  if (error) return fail(req, 503, "Encryption key could not be saved.");
  return json(req, 201, {
    registered: true,
    fingerprint,
    private_key_stored: false,
  });
}

// On-chain verification. Metadata in this database is a display copy; the
// Soroban contract is the source of truth for every locked term. A campaign
// row is only marked on_chain_verified after get_campaign matches it field
// by field, and an order row only after get_contribution matches the buyer,
// the cart, and the amount. Flat shipping is charged exactly once per
// buyer: newer contracts lock it as campaign.shipping_flat and include it
// in contribution.amount (contribution.shipping_amount), while the older
// deployed contract has neither field, so there the verified row locks the
// flat amount at creation and the order amount adds it once on top.

const STROOPS_PER_XLM = 10_000_000;

function expectedContractId(): string {
  return env("VAVIA_CONTRACT_ID") || DEFAULT_CONTRACT_ID;
}

function allowedContractIds(): Set<string> {
  const extra = (env("VAVIA_LEGACY_CONTRACT_IDS") || "")
    .split(",").map((x) => x.trim()).filter(Boolean);
  return new Set([expectedContractId(), PREVIOUS_CONTRACT_ID, LEGACY_CONTRACT_ID, ...extra]);
}

function isAllowedContractId(value: unknown): boolean {
  return typeof value === "string" && allowedContractIds().has(value);
}

class OnChainError extends Error {
  kind: "not_found" | "unavailable";
  constructor(kind: "not_found" | "unavailable", message: string) {
    super(message);
    this.kind = kind;
  }
}

// Read-only simulation. The source account only fills the envelope; Soroban
// RPC does not check its sequence or balance for simulateTransaction, so no
// funded operator account or secret is needed to verify public state.
async function simulateRead(
  fn: string,
  args: xdr.ScVal[],
  sourceAddress: string,
  contractId: string = expectedContractId(),
): Promise<Record<string, any>> {
  const server = new rpc.Server(
    env("VAVIA_SOROBAN_RPC_URL") || "https://soroban-testnet.stellar.org",
  );
  const passphrase = env("VAVIA_NETWORK_PASSPHRASE") || Networks.TESTNET;
  const tx = new TransactionBuilder(new Account(sourceAddress, "0"), {
    fee: BASE_FEE,
    networkPassphrase: passphrase,
  })
    .addOperation(new Contract(contractId).call(fn, ...args))
    .setTimeout(60)
    .build();
  let sim;
  try {
    sim = await server.simulateTransaction(tx);
  } catch {
    throw new OnChainError("unavailable", "Stellar RPC is unreachable.");
  }
  if (rpc.Api.isSimulationError(sim)) {
    // Contract error 8 is NotFound in vavia-preorder.
    if (/Error\(Contract, #8\)/.test(sim.error)) {
      throw new OnChainError("not_found", "Not found on the Stellar contract.");
    }
    throw new OnChainError("unavailable", "Stellar simulation failed.");
  }
  if (!sim.result) {
    throw new OnChainError(
      "unavailable",
      "Stellar simulation returned nothing.",
    );
  }
  return scValToNative(sim.result.retval) as Record<string, any>;
}

type OnChainVariant = { priceStroops: number; quota: number; soldUnits: number };

type OnChainCampaign = {
  seller: string;
  arbiter: string;
  supplier: string | null;
  minUnits: number;
  minRaised: number;
  maxUnits: number;
  maxRaised: number;
  variants: OnChainVariant[];
  deadline: number;
  // Null on the older deployed contract, which has no shipping field.
  shippingFlatStroops: number | null;
  reviewSecs: number;
  termsHashHex: string;
  feePaid: number;
  productionPaid: number;
  finalPaid: number;
  refundedTotal: number;
  status: string;
};

type OnChainContribution = {
  buyer: string;
  qty: number;
  amountStroops: number;
  variantQtys: number[];
  // Null on the older deployed contract; there amount is product only.
  shippingAmountStroops: number | null;
  refunded: boolean;
  cancelled: boolean;
};

// i128/u64 arrive as bigint. Amounts beyond the safe-integer range cannot be
// represented in this API's JSON numbers, so they fail verification instead
// of being silently rounded.
function safeNumber(value: unknown): number | null {
  if (typeof value === "bigint") {
    return value >= 0n && value <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(value)
      : null;
  }
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

async function fetchOnChainCampaign(
  contractCampaignId: number,
  sourceAddress: string,
  contractId: string = expectedContractId(),
): Promise<OnChainCampaign> {
  const raw = await simulateRead(
    "get_campaign",
    [nativeToScVal(BigInt(contractCampaignId), { type: "u64" })],
    sourceAddress,
    contractId,
  );
  const variants: OnChainVariant[] = [];
  for (const variant of Array.isArray(raw.variants) ? raw.variants : []) {
    const priceStroops = safeNumber(variant?.price);
    const quota = safeNumber(variant?.max_units);
    const soldUnits = safeNumber(variant?.sold_units);
    if (priceStroops === null || quota === null || soldUnits === null) {
      throw new OnChainError("unavailable", "Contract variant is unreadable.");
    }
    variants.push({ priceStroops, quota, soldUnits });
  }
  const termsHash = raw.terms_hash instanceof Uint8Array
    ? hex(raw.terms_hash)
    : "";
  const campaign: OnChainCampaign = {
    seller: String(raw.seller ?? ""),
    arbiter: String(raw.arbiter ?? ""),
    supplier: typeof raw.supplier === "string" ? raw.supplier : null,
    minUnits: safeNumber(raw.min_units) ?? -1,
    minRaised: safeNumber(raw.min_raised) ?? -1,
    maxUnits: safeNumber(raw.max_units) ?? -1,
    maxRaised: safeNumber(raw.max_raised) ?? -1,
    variants,
    deadline: safeNumber(raw.deadline) ?? -1,
    shippingFlatStroops: raw.shipping_flat === undefined
      ? null
      : safeNumber(raw.shipping_flat) ?? -1,
    reviewSecs: safeNumber(raw.review_secs) ?? -1,
    termsHashHex: termsHash,
    feePaid: safeNumber(raw.fee_paid) ?? -1,
    productionPaid: safeNumber(raw.production_paid) ?? -1,
    finalPaid: safeNumber(raw.final_paid) ?? -1,
    refundedTotal: safeNumber(raw.refunded_total) ?? -1,
    // Contract enums decode as a one-element tag array, e.g. ["Open"].
    status: Array.isArray(raw.status)
      ? String(raw.status[0] ?? "").toLowerCase()
      : String(raw.status ?? "").toLowerCase(),
  };
  if (
    !stellarPublicKey(campaign.seller) || !stellarPublicKey(campaign.arbiter) ||
    (campaign.supplier !== null && !stellarPublicKey(campaign.supplier)) ||
    campaign.minUnits < 0 || campaign.minRaised < 0 || campaign.maxUnits < 0 ||
    campaign.maxRaised < 0 || campaign.deadline < 0 ||
    campaign.shippingFlatStroops === -1 ||
    campaign.reviewSecs < 0 || campaign.feePaid < 0 ||
    campaign.productionPaid < 0 || campaign.finalPaid < 0 ||
    campaign.refundedTotal < 0 || termsHash.length !== 64 ||
    !variants.length
  ) {
    throw new OnChainError("unavailable", "Contract campaign is unreadable.");
  }
  return campaign;
}

async function fetchOnChainContribution(
  contractCampaignId: number,
  buyer: string,
  contractId: string = expectedContractId(),
): Promise<OnChainContribution> {
  const raw = await simulateRead(
    "get_contribution",
    [
      nativeToScVal(BigInt(contractCampaignId), { type: "u64" }),
      new Address(buyer).toScVal(),
    ],
    buyer,
    contractId,
  );
  const qty = safeNumber(raw.qty);
  const amountStroops = safeNumber(raw.amount);
  const shippingAmountStroops = raw.shipping_amount === undefined
    ? null
    : safeNumber(raw.shipping_amount);
  const variantQtys = (Array.isArray(raw.variant_qtys) ? raw.variant_qtys : [])
    .map((value: unknown) => safeNumber(value));
  if (
    qty === null || amountStroops === null ||
    (raw.shipping_amount !== undefined && shippingAmountStroops === null) ||
    variantQtys.some((value: number | null) => value === null)
  ) {
    throw new OnChainError("unavailable", "Contract contribution is unreadable.");
  }
  return {
    buyer: String(raw.buyer ?? ""),
    qty,
    amountStroops,
    variantQtys: variantQtys as number[],
    shippingAmountStroops,
    refunded: raw.refunded === true,
    cancelled: raw.cancelled === true,
  };
}

// Exact XLM decimal to stroops. A price with more than 7 decimal places
// cannot exist on-chain, so it is rejected rather than rounded into a match.
function xlmToStroops(value: unknown): number | null {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 1_000_000) return null;
  const stroops = Math.round(n * STROOPS_PER_XLM);
  return Math.abs(n * STROOPS_PER_XLM - stroops) < 0.01 ? stroops : null;
}

type VariantClaim = { name: string; priceStroops: number; quota: number };

function parseVariantClaims(value: unknown): VariantClaim[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_VARIANTS) {
    return null;
  }
  const claims: VariantClaim[] = [];
  for (let i = 0; i < value.length; i++) {
    const variant = (value[i] ?? {}) as Json;
    if (typeof variant !== "object" || Array.isArray(variant)) return null;
    const fromStroops = variant.price_stroops === undefined
      ? null
      : asInt(variant.price_stroops, 1, 9_007_199_254_740_991);
    const fromXlm = variant.price === undefined
      ? null
      : xlmToStroops(variant.price);
    if (
      (variant.price_stroops !== undefined && fromStroops === null) ||
      (variant.price !== undefined && (fromXlm === null || fromXlm === 0)) ||
      (fromStroops !== null && fromXlm !== null && fromStroops !== fromXlm)
    ) return null;
    const priceStroops = fromStroops ?? fromXlm;
    const quota = asInt(variant.quota ?? variant.max_units, 1, 1_000_000);
    if (!priceStroops || quota === null) return null;
    claims.push({
      name: asText(variant.name, 80) ?? `Variant ${i + 1}`,
      priceStroops,
      quota,
    });
  }
  return claims;
}

function variantMismatchFields(
  claims: VariantClaim[],
  chain: OnChainVariant[],
): string[] {
  if (claims.length !== chain.length) return ["variants"];
  const fields: string[] = [];
  claims.forEach((claim, i) => {
    if (claim.priceStroops !== chain[i].priceStroops) {
      fields.push(`variants[${i}].price`);
    }
    if (claim.quota !== chain[i].quota) fields.push(`variants[${i}].quota`);
  });
  return fields;
}

// Flat shipping locked in a stored row, in stroops, charged once per order.
function storedShippingStroops(campaign: CampaignRow): number | null {
  if (!campaign.shipping_enabled) return 0;
  const zones = Array.isArray(campaign.shipping_zones_json)
    ? campaign.shipping_zones_json
    : [];
  if (!zones.length) return 0;
  return xlmToStroops(zones[0]?.price);
}

async function userAddress(userId: string | null): Promise<string | null> {
  if (!userId) return null;
  const { data } = await db.from("users").select("stellar_address")
    .eq("id", userId).maybeSingle();
  return data?.stellar_address ?? null;
}

function onChainFailure(req: Request, error: unknown, what: string): Response {
  if (error instanceof OnChainError && error.kind === "not_found") {
    return fail(req, 422, `${what} was not found on the Stellar contract.`);
  }
  return fail(
    req,
    503,
    "Stellar verification is unavailable right now. Nothing was saved; try again shortly.",
  );
}

async function handleCampaignUpsert(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const body = await readJson(req);
  if (!await verifyTurnstile(req, body, "create")) {
    return fail(req, 403, "Anti-bot check failed. Try again.");
  }
  if (!await rateLimitMany([
    ["campaign-write", session.wallet, 10, 60],
    ["campaign-write-ip", clientIp(req), 20, 60],
  ])) {
    return fail(req, 429, "Too many campaign writes. Try again shortly.");
  }

  const title = asText(body.title, 200);
  const requestedCampaignId = body.campaign_id === undefined ||
      body.campaign_id === null
    ? null
    : asInt(body.campaign_id, 1, 9_007_199_254_740_991);
  const suppliedContractCampaignId = body.contract_campaign_id === undefined ||
      body.contract_campaign_id === null
    ? null
    : asInt(body.contract_campaign_id, 1, 9_007_199_254_740_991);
  if (
    !title ||
    (body.campaign_id !== undefined && body.campaign_id !== null &&
      requestedCampaignId === null) ||
    (body.contract_campaign_id !== undefined &&
      body.contract_campaign_id !== null &&
      suppliedContractCampaignId === null)
  ) {
    return fail(req, 400, "Campaign details are incomplete or invalid.");
  }
  // Only allowlisted Vavia contracts can verify terms. Accepting any
  // client-chosen contract id would let a lookalike contract "verify"
  // fake terms; legacy campaigns keep their original contract.
  const suppliedContractId = body.contract_id === undefined ||
      body.contract_id === null
    ? null
    : String(body.contract_id);
  if (suppliedContractId !== null && !isAllowedContractId(suppliedContractId)) {
    return fail(req, 400, "contract_id does not match a Vavia contract.");
  }
  const suppliedTermsHash = body.terms_hash ? hexToBytes(body.terms_hash) : null;
  if (body.terms_hash && (!suppliedTermsHash || suppliedTermsHash.length !== 32)) {
    return fail(req, 400, "terms_hash must be 32 bytes of hex.");
  }
  const suppliedArbiter = body.arbiter ? String(body.arbiter) : null;
  const suppliedSupplier = body.supplier === undefined || body.supplier === null
    ? undefined
    : body.supplier === ""
    ? null
    : String(body.supplier);
  if (
    (suppliedArbiter !== null && !stellarPublicKey(suppliedArbiter)) ||
    (typeof suppliedSupplier === "string" && !stellarPublicKey(suppliedSupplier))
  ) {
    return fail(req, 400, "Arbiter or supplier address is invalid.");
  }

  const existingById = requestedCampaignId === null
    ? null
    : await fetchCampaign(requestedCampaignId);
  let existingByContract: CampaignRow | null = null;
  if (suppliedContractCampaignId !== null) {
    const query = db.from("campaign_metadata").select("*")
      .eq("contract_campaign_id", suppliedContractCampaignId);
    const { data } = suppliedContractId
      ? await query.eq("contract_id", suppliedContractId).maybeSingle()
      : await query.in("contract_id", [...allowedContractIds()])
        .order("campaign_id", { ascending: true }).limit(1).maybeSingle();
    existingByContract = data ?? null;
  }
  if (
    existingById && existingByContract &&
    existingById.campaign_id !== existingByContract.campaign_id
  ) {
    return fail(
      req,
      409,
      "campaign_id and contract_campaign_id belong to different campaigns.",
    );
  }
  const existing = existingById ?? existingByContract;
  if (existing && existing.seller_id !== session.userId) {
    return fail(req, 403, "Campaign belongs to another seller.");
  }
  // Editing locked terms before the first buyer means replacing the
  // on-chain campaign: the old one must already be cancelled by the
  // seller and no verified order may exist. After a buyer joins, the
  // contract id and every locked term stay exactly as buyers saw them.
  const replacing = Boolean(
    existing?.contract_campaign_id &&
    suppliedContractCampaignId !== null &&
    (Number(existing.contract_campaign_id) !== suppliedContractCampaignId ||
      (suppliedContractId !== null &&
        suppliedContractId !== existing.contract_id)),
  );
  // New and replaced campaigns land on the current contract; an
  // untouched legacy campaign keeps the contract holding its funds.
  const contractId = suppliedContractId ??
    (replacing || !existing
      ? expectedContractId()
      : existing.contract_id);
  if (replacing && existing) {
    const { count } = await db.from("orders")
      .select("id", { count: "exact", head: true })
      .eq("campaign_id", existing.campaign_id)
      .eq("on_chain_verified", true);
    if ((count ?? 0) > 0) {
      return fail(req, 409, "A buyer has already joined, so this campaign can no longer be edited.");
    }
    let oldChain: OnChainCampaign;
    try {
      oldChain = await fetchOnChainCampaign(
        Number(existing.contract_campaign_id),
        session.wallet,
        existing.contract_id,
      );
    } catch (error) {
      return onChainFailure(req, error, "Campaign");
    }
    if (oldChain.seller !== session.wallet || oldChain.status !== "cancelled") {
      return fail(req, 409, "Cancel the old on-chain campaign first, then save the edited campaign.");
    }
  }
  const contractCampaignId = suppliedContractCampaignId ??
    (existing?.contract_campaign_id
      ? Number(existing.contract_campaign_id)
      : null);
  if (!existing && contractCampaignId === null) {
    return fail(
      req,
      400,
      "contract_campaign_id is required. Create the campaign on the Stellar contract first, then save its page here.",
    );
  }

  // Editable display metadata.
  const rawImages = Array.isArray(body.image_urls) ? body.image_urls.slice(0, 3) : [];
  const imageUrls = rawImages.map((value: unknown) => String(value ?? ""));
  const validImage = (value: string) =>
    (value.startsWith("https://") && value.length <= 500) ||
    (/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(value) &&
      value.length <= 450_000);
  if (imageUrls.some((value: string) => !validImage(value))) {
    return fail(req, 400, "Product photos must be https links or resized image uploads, three maximum.");
  }
  const imageUrl = imageUrls.find((value: string) => value.startsWith("https://")) ??
    asText(body.image_url, 500) ?? existing?.image_url ?? null;
  if (imageUrl && !String(imageUrl).startsWith("https://")) {
    return fail(req, 400, "Image URL must be https.");
  }

  // Locked-term claims. On edit, an omitted field means "keep the stored
  // value", never "reset it"; a supplied field must still match the chain.
  const variantClaims = parseVariantClaims(
    body.variants ?? existing?.variants_json,
  );
  const softUnits = asInt(body.soft_units ?? existing?.soft_units, 1, 1_000_000);
  const hardUnits = asInt(body.hard_units ?? existing?.hard_units, 1, 1_000_000);
  const softFunds = asInt(
    body.soft_funds_stroops ?? existing?.soft_funds_stroops,
    1,
    9_007_199_254_740_991,
  );
  // max_raised 0 on-chain means no funds cap, so 0 is a real claim here.
  const hardFunds = asInt(
    body.hard_funds_stroops ?? existing?.hard_funds_stroops,
    0,
    9_007_199_254_740_991,
  );
  const deadlineSeconds = asInt(
    body.deadline ?? (existing ? epochSeconds(existing.deadline) : null),
    1,
    4_102_444_800,
  );
  if (
    !variantClaims || softUnits === null || hardUnits === null ||
    hardUnits < softUnits || softFunds === null || hardFunds === null ||
    (hardFunds > 0 && hardFunds < softFunds) || deadlineSeconds === null
  ) {
    return fail(
      req,
      400,
      "Use whole units, a maximum at or above the minimum, positive variant prices with quotas, and a deadline.",
    );
  }
  if (
    body.product_kind !== undefined && body.product_kind !== "physical" &&
    body.product_kind !== "digital"
  ) {
    return fail(req, 400, "product_kind must be physical or digital.");
  }
  const productKind = body.product_kind === undefined
    ? (existing?.product_kind ?? "physical")
    : body.product_kind;
  if (
    body.variant_category !== undefined &&
    !VARIANT_CATEGORIES.has(body.variant_category)
  ) {
    return fail(req, 400, "variant_category is invalid.");
  }
  const variantCategory = body.variant_category ??
    (existing ? variantCategoryOf(existing) : productKind === "digital"
      ? "digital"
      : "physical-no-size");
  if (
    (productKind === "digital") !== (variantCategory === "digital")
  ) {
    return fail(
      req,
      400,
      "variant_category does not match product_kind.",
    );
  }

  // Flat shipping, one price for every buyer. Absent on edit keeps the
  // locked stored value.
  const firstVariant = (Array.isArray(body.variants) ? body.variants[0] : null) as
    | Json
    | null;
  const shippingSupplied = body.shipping_flat !== undefined ||
    body.shipping_zones !== undefined || body.shipping_enabled !== undefined ||
    firstVariant?.shipping_flat !== undefined ||
    firstVariant?.shipping_zones !== undefined ||
    firstVariant?.shipping_enabled !== undefined;
  let shippingEnabled: boolean;
  let shippingFlatStroops: number;
  if (shippingSupplied) {
    const zones = Array.isArray(body.shipping_zones)
      ? body.shipping_zones
      : Array.isArray(firstVariant?.shipping_zones)
      ? firstVariant.shipping_zones
      : [];
    const flat = xlmToStroops(
      body.shipping_flat ?? firstVariant?.shipping_flat ?? zones[0]?.price ?? 0,
    );
    if (flat === null) {
      return fail(req, 400, "Flat shipping must be a valid XLM amount up to 1000000.");
    }
    shippingFlatStroops = flat;
    shippingEnabled = typeof body.shipping_enabled === "boolean"
      ? body.shipping_enabled
      : typeof firstVariant?.shipping_enabled === "boolean"
      ? firstVariant.shipping_enabled
      : shippingFlatStroops > 0;
  } else if (existing) {
    shippingEnabled = Boolean(existing.shipping_enabled);
    const stored = storedShippingStroops(existing);
    if (stored === null) {
      return fail(req, 409, "Stored shipping amount is unreadable.");
    }
    shippingFlatStroops = stored;
  } else {
    shippingEnabled = false;
    shippingFlatStroops = 0;
  }
  if (productKind === "digital") {
    shippingEnabled = false;
    shippingFlatStroops = 0;
  }
  const shippingZones = shippingEnabled && shippingFlatStroops > 0
    ? [{ name: "Flat", price: shippingFlatStroops / STROOPS_PER_XLM }]
    : [];

  const existingArbiter = existing ? await userAddress(existing.arbiter_id) : null;
  const existingSupplier = existing
    ? await userAddress(existing.supplier_id)
    : null;

  let arbiter: string;
  let supplier: string | null;
  let termsHashHex: string;
  let phase: string;
  let reviewDays: number;
  let paidFields: Json;
  let onChainVerified: boolean;

  if (contractCampaignId !== null) {
    let chain: OnChainCampaign;
    try {
      chain = await fetchOnChainCampaign(
        contractCampaignId,
        session.wallet,
        contractId,
      );
    } catch (error) {
      return onChainFailure(req, error, "Campaign");
    }
    arbiter = suppliedArbiter ?? existingArbiter ?? chain.arbiter;
    supplier = suppliedSupplier !== undefined
      ? suppliedSupplier
      : existing
      ? existingSupplier
      : chain.supplier;
    const mismatched: string[] = [];
    if (chain.seller !== session.wallet) mismatched.push("seller");
    if (arbiter !== chain.arbiter) mismatched.push("arbiter");
    if (supplier !== chain.supplier) mismatched.push("supplier");
    mismatched.push(...variantMismatchFields(variantClaims, chain.variants));
    if (softUnits !== chain.minUnits) mismatched.push("soft_units");
    if (softFunds !== chain.minRaised) mismatched.push("soft_funds_stroops");
    if (hardUnits !== chain.maxUnits) mismatched.push("hard_units");
    if (hardFunds !== chain.maxRaised) mismatched.push("hard_funds_stroops");
    if (deadlineSeconds !== chain.deadline) mismatched.push("deadline");
    if (suppliedTermsHash && hex(suppliedTermsHash) !== chain.termsHashHex) {
      mismatched.push("terms_hash");
    }
    if (
      chain.shippingFlatStroops !== null &&
      (shippingEnabled ? shippingFlatStroops : 0) !== chain.shippingFlatStroops
    ) {
      mismatched.push("shipping_flat");
    }
    // Product kind is not on-chain, and on the older contract neither is
    // shipping; once a row is verified both are locked so the seller
    // cannot raise shipping after buyers lock.
    if (existing?.on_chain_verified && !replacing) {
      const lockedShipping = storedShippingStroops(existing);
      const claimedShipping = shippingEnabled ? shippingFlatStroops : 0;
      if (lockedShipping === null || claimedShipping !== lockedShipping) {
        mismatched.push("shipping_flat");
      }
      if (productKind !== existing.product_kind) {
        mismatched.push("product_kind");
      }
      if (variantCategory !== variantCategoryOf(existing)) {
        mismatched.push("variant_category");
      }
    }
    if (mismatched.length) {
      return json(req, 422, {
        error:
          "Campaign details do not match the Stellar contract. Nothing was saved.",
        mismatched_fields: mismatched,
        on_chain_verified: false,
      });
    }
    termsHashHex = chain.termsHashHex;
    phase = chain.status || "open";
    reviewDays = Math.min(90, Math.max(0, Math.round(chain.reviewSecs / 86_400)));
    // Paid counters come from the contract, never from the request body.
    paidFields = {
      fee_paid_stroops: chain.feePaid,
      production_paid_stroops: chain.productionPaid,
      final_paid_stroops: chain.finalPaid,
      refunded_stroops: chain.refundedTotal,
    };
    onChainVerified = true;
  } else {
    // Legacy unverified row, metadata edit only. Every locked field must
    // stay exactly as stored; binding a contract_campaign_id is the way to
    // change them, and then the chain decides.
    if (!existing) return fail(req, 400, "contract_campaign_id is required.");
    arbiter = suppliedArbiter ?? existingArbiter ?? "";
    supplier = suppliedSupplier !== undefined
      ? suppliedSupplier
      : existingSupplier;
    const storedClaims = parseVariantClaims(existing.variants_json);
    const mismatched: string[] = [];
    if (arbiter !== existingArbiter) mismatched.push("arbiter");
    if (supplier !== existingSupplier) mismatched.push("supplier");
    if (
      !storedClaims ||
      JSON.stringify(variantClaims.map((v) => [v.priceStroops, v.quota])) !==
        JSON.stringify(storedClaims.map((v) => [v.priceStroops, v.quota]))
    ) mismatched.push("variants");
    if (softUnits !== existing.soft_units) mismatched.push("soft_units");
    if (softFunds !== Number(existing.soft_funds_stroops)) {
      mismatched.push("soft_funds_stroops");
    }
    if (hardUnits !== existing.hard_units) mismatched.push("hard_units");
    if (hardFunds !== Number(existing.hard_funds_stroops)) {
      mismatched.push("hard_funds_stroops");
    }
    if (deadlineSeconds !== epochSeconds(existing.deadline)) {
      mismatched.push("deadline");
    }
    const storedTerms = byteaToBytes(existing.terms_hash);
    if (
      suppliedTermsHash &&
      (!storedTerms || hex(suppliedTermsHash) !== hex(storedTerms))
    ) mismatched.push("terms_hash");
    const lockedShipping = storedShippingStroops(existing);
    if (
      lockedShipping === null ||
      (shippingEnabled ? shippingFlatStroops : 0) !== lockedShipping
    ) mismatched.push("shipping_flat");
    if (productKind !== existing.product_kind) mismatched.push("product_kind");
    if (mismatched.length) {
      return json(req, 409, {
        error:
          "Locked campaign terms cannot be edited. Bind the Stellar campaign with contract_campaign_id to verify them.",
        mismatched_fields: mismatched,
        on_chain_verified: false,
      });
    }
    termsHashHex = storedTerms ? hex(storedTerms) : "";
    phase = existing.phase || "open";
    reviewDays = existing.review_days ?? 7;
    paidFields = {
      fee_paid_stroops: Number(existing.fee_paid_stroops || 0),
      production_paid_stroops: Number(existing.production_paid_stroops || 0),
      final_paid_stroops: Number(existing.final_paid_stroops || 0),
      refunded_stroops: Number(existing.refunded_stroops || 0),
    };
    onChainVerified = false;
  }

  const arbiterId = await ensureUser(arbiter);
  const supplierId = supplier ? await ensureUser(supplier) : null;
  if (!arbiterId || (supplier && !supplierId)) {
    return fail(req, 503, "Campaign roles are unavailable.");
  }
  const suppliedVariants = Array.isArray(body.variants) ? body.variants : [];
  const variantsJson = variantClaims.map((claim, index) => ({
    name: claim.name,
    category: variantCategory,
    color: asText((suppliedVariants[index] as Json)?.color, 40) ??
      asText((existing?.variants_json?.[index] as Json)?.color, 40) ?? "",
    size: asText((suppliedVariants[index] as Json)?.size, 40) ??
      asText((existing?.variants_json?.[index] as Json)?.size, 40) ?? "",
    // Photo per first-tier option (colour), Shopee style. Only resized
    // uploads or https links survive; anything else is dropped, never
    // stored, so a variant photo cannot carry a script or tracker.
    image: (() => {
      const raw = (suppliedVariants[index] as Json)?.image ??
        (existing?.variants_json?.[index] as Json)?.image;
      return typeof raw === "string" && raw.length <= 450000 &&
          (/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(raw) ||
            raw.startsWith("https://"))
        ? raw
        : "";
    })(),
    price: claim.priceStroops / STROOPS_PER_XLM,
    price_stroops: claim.priceStroops,
    quota: claim.quota,
    claimed: 0,
    shipping_enabled: shippingEnabled,
    shipping_flat: shippingEnabled ? shippingFlatStroops / STROOPS_PER_XLM : 0,
    shipping_zones: shippingZones,
  }));
  // Display metadata is part of what buyers relied on. Once a verified
  // order exists, title, description, photos, shipping estimate, and
  // variant labels/photos freeze; locked money terms already freeze above.
  if (existing && !replacing) {
    const { count: verifiedOrders } = await db.from("orders")
      .select("id", { count: "exact", head: true })
      .eq("campaign_id", existing.campaign_id)
      .eq("on_chain_verified", true);
    if ((verifiedOrders ?? 0) > 0) {
      const proposedDescription = typeof body.description === "string"
        ? body.description.trim().slice(0, 4000)
        : existing.description ?? "";
      const proposedImages = imageUrls.length
        ? imageUrls
        : existing.image_urls_json ?? [];
      const proposedShipsBy = asText(body.ships_by, 100) ?? existing.ships_by ??
        "14 days after target";
      const displayOf = (variants: any[]) => variants.map((v: any) => [
        v?.name ?? "", v?.category ?? "", v?.color ?? "", v?.size ?? "",
        v?.image ?? "",
      ]);
      const frozenMismatch =
        title !== existing.title ||
        proposedDescription !== (existing.description ?? "") ||
        (imageUrl ?? null) !== (existing.image_url ?? null) ||
        JSON.stringify(proposedImages) !==
          JSON.stringify(existing.image_urls_json ?? []) ||
        proposedShipsBy !== (existing.ships_by ?? "14 days after target") ||
        JSON.stringify(displayOf(variantsJson)) !==
          JSON.stringify(displayOf(
            Array.isArray(existing.variants_json) ? existing.variants_json : [],
          ));
      if (frozenMismatch) {
        return fail(
          req,
          409,
          "A buyer has already joined, so campaign display details are frozen.",
        );
      }
    }
  }
  const row: Json = {
    contract_id: contractId,
    contract_campaign_id: contractCampaignId,
    on_chain_verified: onChainVerified,
    seller_id: session.userId,
    supplier_id: supplierId,
    arbiter_id: arbiterId,
    title,
    description: typeof body.description === "string"
      ? body.description.trim().slice(0, 4000)
      : existing?.description ?? "",
    image_url: imageUrl,
    image_urls_json: imageUrls.length
      ? imageUrls
      : existing?.image_urls_json ?? [],
    terms_hash: byteaHex(hexToBytes(termsHashHex)!),
    soft_units: softUnits,
    soft_funds_stroops: softFunds,
    hard_units: hardUnits,
    hard_funds_stroops: hardFunds,
    deadline: new Date(deadlineSeconds * 1000).toISOString(),
    ships_by: asText(body.ships_by, 100) ?? existing?.ships_by ??
      "14 days after target",
    phase,
    ...(replacing ? { fulfillment_status: "open" } : {}),
    variants_json: variantsJson,
    product_kind: productKind,
    shipping_enabled: shippingEnabled,
    shipping_zones_json: shippingZones,
    ...paidFields,
    review_days: reviewDays,
    updated_at: new Date().toISOString(),
  };
  // Official link fields only move through the submit and review routes.
  // Accepting one here would let an unreviewed link reach buyers.
  let campaignId = existing?.campaign_id ?? requestedCampaignId;
  let saveError: unknown = null;
  if (existing) {
    const { error } = await db.from("campaign_metadata").update(row)
      .eq("campaign_id", existing.campaign_id)
      .eq("seller_id", session.userId);
    saveError = error;
    campaignId = existing.campaign_id;
  } else {
    for (let attempt = 0; attempt < 5; attempt++) {
      if (campaignId === null) {
        const { data: latest, error: latestError } = await db
          .from("campaign_metadata")
          .select("campaign_id")
          .order("campaign_id", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (latestError) return fail(req, 503, "Campaign could not be saved.");
        campaignId = Number(latest?.campaign_id || 0) + 1;
      }
      const { error } = await db.from("campaign_metadata")
        .insert({ ...row, campaign_id: campaignId });
      saveError = error;
      if (!error) break;
      if (requestedCampaignId !== null) break;
      campaignId = null;
    }
  }
  if (saveError || campaignId === null) {
    return fail(req, 503, "Campaign could not be saved.");
  }
  await grantRole(session.userId, "seller", campaignId);
  if (supplierId) await grantRole(supplierId, "supplier", campaignId);
  await grantRole(arbiterId, "arbiter", campaignId);
  await audit(
    session.userId,
    replacing ? "campaign_replaced" : existing ? "campaign_synced" : "campaign_created",
    campaignId,
    { contract_campaign_id: contractCampaignId, on_chain_verified: onChainVerified },
  );
  const saved = await fetchCampaign(campaignId);
  return json(req, existing ? 200 : 201, {
    campaign_id: campaignId,
    contract_campaign_id: contractCampaignId,
    campaign: saved ? (await campaignPublic([saved]))[0] : null,
    source: "backend-database",
    on_chain_verified: onChainVerified,
  });
}

async function handleMyOrders(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const { data, error } = await db
    .from("orders")
    .select("*")
    .eq("buyer_id", session.userId)
    .eq("on_chain_verified", true)
    .order("created_at", { ascending: false });
  if (error) return fail(req, 503, "Orders are unavailable.");
  const orders = data ?? [];
  const campaignIds = [...new Set(orders.map((o: any) => o.campaign_id))];
  const [{ data: campaigns }, { data: disputes }] = await Promise.all([
    campaignIds.length
      ? db.from("campaign_metadata").select("*").in("campaign_id", campaignIds)
      : Promise.resolve({ data: [] }),
    orders.length
      ? db.from("disputes").select("order_id")
        .in("order_id", orders.map((o: any) => o.id)).eq("status", "open")
      : Promise.resolve({ data: [] }),
  ]);
  const campaignOf = new Map<number, any>(
    (campaigns ?? []).map((c: any) => [c.campaign_id, c]),
  );
  const states = await fulfillmentMap(campaigns ?? []);
  const disputed = new Set((disputes ?? []).map((d: any) => d.order_id));
  return json(req, 200, {
    orders: orders.map((order: any) => {
      const campaign = campaignOf.get(order.campaign_id);
      const state = states.get(order.campaign_id);
      const fulfillment = state?.fulfillment_status ?? "open";
      return {
        id: order.id,
        campaign_id: order.campaign_id,
        buyer: session.wallet,
        variant_id: order.variant_id,
        items: Array.isArray(order.items_json) ? order.items_json : [],
        on_chain_verified: true,
        qty: order.qty,
        amount_stroops: Number(order.amount_stroops),
        shipping_zone: order.shipping_zone,
        shipping_stroops: Number(order.shipping_stroops || 0),
        receipt: order.receipt_code,
        tx_hash: order.tx_hash ?? "",
        created_at: order.created_at ?? "",
        status: order.status,
        order_status: deriveOrderStatus(order, fulfillment, disputed.has(order.id)),
        product_kind: state?.product_kind ?? productKindOf(campaign),
        fulfillment_status: fulfillment,
        title: campaign?.title ?? "",
        received_at: epochSeconds(order.received_at),
        dispute_deadline: epochSeconds(order.dispute_deadline),
      };
    }),
    data_source: "backend-database",
  });
}

async function handleSellerOrders(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const campaignId = Number(new URL(req.url).searchParams.get("campaign_id"));
  if (!Number.isInteger(campaignId) || campaignId < 0) {
    return fail(req, 400, "Campaign number is required.");
  }
  const campaign = await fetchCampaign(campaignId);
  if (!campaign) return fail(req, 404, "Campaign not found.");
  if (campaign.seller_id !== session.userId) {
    return fail(req, 403, "Seller only.");
  }
  const { data, error } = await db.from("orders").select("*")
    .eq("campaign_id", campaignId)
    .eq("on_chain_verified", true)
    .order("created_at", { ascending: false });
  if (error) return fail(req, 503, "Orders are unavailable.");
  const orders = data ?? [];
  const buyerIds = [...new Set(orders.map((o: any) => o.buyer_id))];
  const [{ data: buyers }, { data: disputes }, state] = await Promise.all([
    buyerIds.length
      ? db.from("users").select("id, stellar_address").in("id", buyerIds)
      : Promise.resolve({ data: [] }),
    orders.length
      ? db.from("disputes").select("order_id")
        .in("order_id", orders.map((o: any) => o.id)).eq("status", "open")
      : Promise.resolve({ data: [] }),
    campaignState(campaign, true),
  ]);
  const addressOf = new Map((buyers ?? []).map((u: any) => [u.id, u.stellar_address]));
  const disputed = new Set((disputes ?? []).map((d: any) => d.order_id));
  return json(req, 200, {
    orders: orders.map((order: any) => ({
      id: order.id,
      campaign_id: order.campaign_id,
      buyer: addressOf.get(order.buyer_id) ?? "",
      variant_id: order.variant_id,
      items: Array.isArray(order.items_json) ? order.items_json : [],
      on_chain_verified: true,
      qty: order.qty,
      amount_stroops: Number(order.amount_stroops),
      shipping_zone: order.shipping_zone,
      shipping_stroops: Number(order.shipping_stroops || 0),
      receipt: order.receipt_code,
      tx_hash: order.tx_hash ?? "",
      created_at: order.created_at ?? "",
      status: order.status,
      order_status: deriveOrderStatus(
        order,
        state.fulfillment_status,
        disputed.has(order.id),
      ),
      product_kind: state.product_kind,
      fulfillment_status: state.fulfillment_status,
      title: campaign.title,
      received_at: epochSeconds(order.received_at),
    })),
    product_kind: state.product_kind,
    fulfillment_status: state.fulfillment_status,
  });
}

async function handleCampaignStatus(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const body = await readJson(req);
  const campaignId = asInt(body.campaign_id, 0, 9_007_199_254_740_991);
  const wanted = typeof body.status === "string" ? body.status.trim() : "";
  if (campaignId === null) return fail(req, 400, "Campaign id required.");
  const campaign = await fetchCampaign(campaignId);
  if (!campaign) return fail(req, 404, "Campaign not found.");
  if (campaign.seller_id !== session.userId) {
    return fail(req, 403, "Seller only.");
  }
  const creatorStatuses = [
    "in_production",
    "ready_to_ship",
    "ready_for_pickup",
    "digital_ready",
  ];
  if (!creatorStatuses.includes(wanted)) {
    return fail(
      req,
      409,
      "Creator status must be in_production, ready_to_ship, ready_for_pickup, or digital_ready.",
    );
  }
  const state = await campaignState(campaign, true);
  const current = state.fulfillment_status;
  if (current === wanted) {
    return json(req, 200, {
      campaign_id: campaignId,
      status: wanted,
      fulfillment_status: wanted,
      product_kind: state.product_kind,
      minimum_reached: state.minimum_reached,
    });
  }
  if (
    ["cancelled", "failed", "completed", "disputed", "shipped", "refunded"]
      .includes(current)
  ) {
    return fail(req, 409, `Campaign is ${current}; its status cannot change.`);
  }
  if (state.phase === "unknown") {
    return fail(req, 409, "Stellar verification is unavailable right now. Try again shortly.");
  }
  if (!state.minimum_reached) {
    return fail(
      req,
      409,
      "The minimum has not been reached yet, so production cannot start.",
    );
  }
  if (wanted === "in_production" && current !== "minimum_reached") {
    return fail(req, 409, `Campaign is already ${current}; it cannot go back to production.`);
  }
  if (wanted === "ready_to_ship" || wanted === "ready_for_pickup") {
    if (state.product_kind !== "physical") {
      return fail(req, 409, "Shipping and pickup status are for physical products only.");
    }
    if (current !== "in_production") {
      return fail(req, 409, "Start production before marking orders ready.");
    }
  }
  if (wanted === "digital_ready") {
    if (state.product_kind !== "digital") {
      return fail(req, 409, "Digital delivery status is for digital products only.");
    }
    if (current !== "in_production" && current !== "minimum_reached") {
      return fail(req, 409, "Digital delivery can open after the minimum is reached.");
    }
  }
  const { error } = await db.from("campaign_metadata").update({
    fulfillment_status: wanted,
    updated_at: new Date().toISOString(),
  }).eq("campaign_id", campaignId).eq("seller_id", session.userId);
  if (error) return fail(req, 503, "Campaign status could not be saved.");
  await audit(session.userId, "campaign_status_changed", campaignId, {
    from: current,
    to: wanted,
  });
  const titles: Record<string, string> = {
    in_production: "Production started",
    ready_to_ship: "Orders are ready to ship",
    ready_for_pickup: "Orders are ready for pickup",
    digital_ready: "Digital delivery is ready",
  };
  await notifyVerifiedBuyers(
    campaign,
    "production_released",
    titles[wanted],
    campaign.title,
  );
  return json(req, 200, {
    campaign_id: campaignId,
    status: wanted,
    fulfillment_status: wanted,
    product_kind: state.product_kind,
    minimum_reached: true,
  });
}

async function handleMyRoles(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const { data, error } = await db
    .from("role_memberships")
    .select("role, campaign_id")
    .eq("user_id", session.userId)
    .order("role");
  if (error) return fail(req, 503, "Roles are unavailable.");
  return json(req, 200, { address: session.wallet, roles: data ?? [] });
}


// A separate order is one lock transaction. The cumulative contribution
// proves the total, but only the transaction proves which cart this order
// was, so its envelope must invoke contribute/contribute_cart on this
// campaign contract with this buyer and exactly these items.
async function verifyLockTransaction(
  txHash: string,
  contractId: string,
  contractCampaignId: number,
  buyer: string,
  items: { variant_id: number; qty: number }[],
): Promise<void> {
  const server = new rpc.Server(
    env("VAVIA_SOROBAN_RPC_URL") || "https://soroban-testnet.stellar.org",
  );
  let tx: any;
  try {
    tx = await server.getTransaction(txHash);
  } catch {
    throw new OnChainError("unavailable", "Stellar RPC is unreachable.");
  }
  if (!tx || tx.status === "NOT_FOUND") {
    throw new OnChainError("not_found", "Lock transaction was not found.");
  }
  if (tx.status !== "SUCCESS" || !tx.envelopeXdr) {
    throw new OnChainError("not_found", "Lock transaction did not succeed.");
  }
  let envelope: any;
  try {
    envelope = xdr.TransactionEnvelope.fromXDR(tx.envelopeXdr, "base64");
  } catch {
    throw new OnChainError("unavailable", "Lock transaction is unreadable.");
  }
  const unwrap = (env: any): any =>
    env.switch().name === "envelopeTypeTxV0" ? env.v0().tx() : env.v1().tx();
  const inner = envelope.switch().name === "envelopeTypeTxFeeBump"
    ? unwrap(envelope.feeBump().tx().innerTx())
    : unwrap(envelope);
  const wanted = JSON.stringify(items.map((i) => [i.variant_id, i.qty]));
  for (const operation of inner.operations()) {
    if (operation.body().switch().name !== "invokeHostFunction") continue;
    const hostFunction = operation.body().invokeHostFunctionOp().hostFunction();
    if (hostFunction.switch().name !== "hostFunctionTypeInvokeContract") {
      continue;
    }
    const invoke = hostFunction.invokeContract();
    const invokedContract = Address.fromScAddress(invoke.contractAddress())
      .toString();
    const fn = invoke.functionName().toString();
    const args = invoke.args().map((arg: any) => scValToNative(arg));
    if (
      invokedContract !== contractId ||
      String(args[0] ?? "") !== buyer ||
      Number(args[1]) !== contractCampaignId
    ) continue;
    const txItems = fn === "contribute"
      ? [[Number(args[2]), Number(args[3])]]
      : fn === "contribute_cart" && Array.isArray(args[2])
      ? args[2].map((item: any) => [Number(item[0]), Number(item[1])])
      : null;
    if (txItems && JSON.stringify(txItems) === wanted) return;
  }
  throw new OnChainError(
    "not_found",
    "Lock transaction does not match this order.",
  );
}

async function verifySuccessfulTransaction(txHash: string): Promise<void> {
  const server = new rpc.Server(
    env("VAVIA_SOROBAN_RPC_URL") || "https://soroban-testnet.stellar.org",
  );
  let tx: any;
  try {
    tx = await server.getTransaction(txHash);
  } catch {
    throw new OnChainError("unavailable", "Stellar RPC is unreachable.");
  }
  if (!tx || tx.status !== "SUCCESS") {
    throw new OnChainError("not_found", "Transaction was not successful.");
  }
}

async function handleOrderCreate(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  if (!await rateLimit("order-write", session.wallet, 30, 60)) {
    return fail(req, 429, "Too many order writes. Try again shortly.");
  }
  const body = await readJson(req);
  const campaignId = asInt(body.campaign_id, 0, 9_007_199_254_740_991);
  const amount = asInt(body.amount_stroops, 1, 9_007_199_254_740_991);
  const separateOrder = body.separate_order === true;
  const suppliedShipping = body.shipping_stroops === undefined ||
      body.shipping_stroops === null
    ? null
    : asInt(body.shipping_stroops, 0, 9_007_199_254_740_991);
  if (campaignId === null || amount === null ||
    (body.shipping_stroops !== undefined && body.shipping_stroops !== null &&
      suppliedShipping === null)) {
    return fail(req, 400, "Order needs campaign and amount.");
  }

  // Cart items: [{variant_id, qty}]. The legacy single variant_id/qty pair
  // is a one-item cart; if both are sent they must describe the same cart.
  const parseItems = (value: unknown): Map<number, number> | null => {
    if (!Array.isArray(value) || value.length < 1 || value.length > MAX_VARIANTS) {
      return null;
    }
    const items = new Map<number, number>();
    for (const entry of value) {
      const item = (entry ?? {}) as Json;
      const variantId = asInt(item.variant_id, 0, MAX_VARIANTS - 1);
      const qty = asInt(item.qty, 1, 1_000_000);
      if (variantId === null || qty === null) return null;
      items.set(variantId, (items.get(variantId) ?? 0) + qty);
    }
    return items;
  };
  let itemMap: Map<number, number> | null = null;
  if (body.items !== undefined) itemMap = parseItems(body.items);
  if (body.variant_id !== undefined || body.qty !== undefined) {
    const legacy = parseItems([{ variant_id: body.variant_id, qty: body.qty }]);
    if (!legacy) return fail(req, 400, "Order variant or quantity is invalid.");
    if (
      itemMap &&
      JSON.stringify([...itemMap].sort()) !== JSON.stringify([...legacy].sort())
    ) {
      return fail(req, 400, "items and variant_id/qty describe different carts.");
    }
    itemMap = legacy;
  }
  if (!itemMap) {
    return fail(req, 400, "Order needs cart items with variant and quantity.");
  }
  const items = [...itemMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([variant_id, qty]) => ({ variant_id, qty }));
  const totalQty = items.reduce((sum, item) => sum + item.qty, 0);
  if (totalQty > 1_000_000) return fail(req, 400, "Order quantity is too large.");

  const campaign = await fetchCampaign(campaignId);
  if (!campaign) return fail(req, 404, "Campaign not found.");
  if (!campaign.on_chain_verified || !campaign.contract_campaign_id) {
    return fail(
      req,
      409,
      "This campaign is not verified on the Stellar contract yet, so orders cannot be recorded for it.",
    );
  }
  const variantClaims = parseVariantClaims(campaign.variants_json);
  if (!variantClaims || items.some((item) => item.variant_id >= variantClaims.length)) {
    return fail(req, 400, "Variant does not exist on this campaign.");
  }
  const shippingStroops = storedShippingStroops(campaign);
  if (shippingStroops === null) {
    return fail(req, 409, "Campaign shipping amount is unreadable.");
  }
  if (!separateOrder && suppliedShipping !== null && suppliedShipping !== shippingStroops) {
    return json(req, 422, {
      error: "Shipping must be the campaign flat amount, charged once.",
      mismatched_fields: ["shipping_stroops"],
      on_chain_verified: false,
    });
  }

  const contractCampaignId = Number(campaign.contract_campaign_id);
  let chain: OnChainCampaign;
  let contribution: OnChainContribution;
  try {
    [chain, contribution] = await Promise.all([
      fetchOnChainCampaign(
        contractCampaignId,
        session.wallet,
        campaign.contract_id,
      ),
      fetchOnChainContribution(
        contractCampaignId,
        session.wallet,
        campaign.contract_id,
      ),
    ]);
  } catch (error) {
    return onChainFailure(req, error, "Contribution");
  }

  // Re-check the stored row against the chain on every order, so a tampered
  // or stale metadata row cannot mint counters the contract never saw.
  const [sellerAddress, arbiterAddress, supplierAddress] = await Promise.all([
    userAddress(campaign.seller_id),
    userAddress(campaign.arbiter_id),
    userAddress(campaign.supplier_id),
  ]);
  const storedTerms = byteaToBytes(campaign.terms_hash);
  const campaignMismatched: string[] = [];
  if (!isAllowedContractId(campaign.contract_id)) {
    campaignMismatched.push("contract_id");
  }
  if (sellerAddress !== chain.seller) campaignMismatched.push("seller");
  if (arbiterAddress !== chain.arbiter) campaignMismatched.push("arbiter");
  if (supplierAddress !== chain.supplier) campaignMismatched.push("supplier");
  campaignMismatched.push(...variantMismatchFields(variantClaims, chain.variants));
  if (campaign.soft_units !== chain.minUnits) campaignMismatched.push("soft_units");
  if (Number(campaign.soft_funds_stroops) !== chain.minRaised) {
    campaignMismatched.push("soft_funds_stroops");
  }
  if (campaign.hard_units !== chain.maxUnits) campaignMismatched.push("hard_units");
  if (Number(campaign.hard_funds_stroops) !== chain.maxRaised) {
    campaignMismatched.push("hard_funds_stroops");
  }
  if (epochSeconds(campaign.deadline) !== chain.deadline) {
    campaignMismatched.push("deadline");
  }
  if (!storedTerms || hex(storedTerms) !== chain.termsHashHex) {
    campaignMismatched.push("terms_hash");
  }
  if (
    chain.shippingFlatStroops !== null &&
    shippingStroops !== chain.shippingFlatStroops
  ) {
    campaignMismatched.push("shipping_flat");
  }
  if (campaignMismatched.length) {
    return json(req, 409, {
      error:
        "Campaign page no longer matches the Stellar contract. Order was not recorded.",
      mismatched_fields: campaignMismatched,
      on_chain_verified: false,
    });
  }

  const suppliedTxHashEarly = typeof body.tx_hash === "string" &&
      /^[0-9a-fA-F]{64}$/.test(body.tx_hash.trim())
    ? body.tx_hash.trim().toLowerCase()
    : null;
  if (separateOrder && !suppliedTxHashEarly) {
    return fail(req, 400, "Separate orders require the lock tx_hash.");
  }
  // New locks only record while the contract campaign is open and before
  // its deadline. Replaying an already-recorded lock stays idempotent
  // below even after the phase moves on.
  const { data: replayRows } = suppliedTxHashEarly
    ? await db.from("orders").select("id")
      .eq("campaign_id", campaignId)
      .eq("buyer_id", session.userId)
      .eq("tx_hash", suppliedTxHashEarly)
      .eq("on_chain_verified", true)
      .limit(1)
    : { data: [] };
  if (!replayRows?.length &&
    (chain.status !== "open" || Math.floor(Date.now() / 1000) >= chain.deadline)) {
    return fail(req, 409, "This campaign is no longer open for new orders.");
  }
  if (separateOrder && suppliedTxHashEarly && !replayRows?.length) {
    try {
      await verifyLockTransaction(
        suppliedTxHashEarly,
        campaign.contract_id,
        contractCampaignId,
        session.wallet,
        items,
      );
    } catch (error) {
      return onChainFailure(req, error, "Lock transaction");
    }
  }

  // The contract contribution is cumulative per buyer, but each lock
  // is its own order row with its own receipt code and delivery
  // address. A separate order carries only this purchase; earlier
  // verified orders plus this one must equal the locked contribution.
  // Legacy clients still send the cumulative cart and update one row.
  const { data: existingOrders } = await db.from("orders").select("*")
    .eq("campaign_id", campaignId)
    .eq("buyer_id", session.userId)
    .order("created_at", { ascending: true });
  const verifiedExisting = (existingOrders ?? []).filter((order: any) =>
    order.on_chain_verified
  );
  const existing = verifiedExisting[0] ??
    (existingOrders ?? [])[0] ?? null;
  const suppliedTxHash = typeof body.tx_hash === "string" &&
      /^[0-9a-fA-F]{64}$/.test(body.tx_hash.trim())
    ? body.tx_hash.trim().toLowerCase()
    : null;
  // Replaying one lock transaction returns that order, never a copy.
  const replay = suppliedTxHash
    ? verifiedExisting.find((order: any) =>
      String(order.tx_hash ?? "").toLowerCase() === suppliedTxHash)
    : null;
  if (replay) {
    return json(req, 200, {
      order_id: replay.id,
      receipt: replay.receipt_code,
      items: Array.isArray(replay.items_json) ? replay.items_json : items,
      qty: replay.qty,
      amount_stroops: Number(replay.amount_stroops),
      shipping_stroops: Number(replay.shipping_stroops || 0),
      on_chain_verified: true,
    });
  }
  const priorItems = new Map<number, number>();
  let priorAmount = 0;
  if (separateOrder) {
    for (const order of verifiedExisting) {
      priorAmount += Number(order.amount_stroops || 0);
      const lines = Array.isArray(order.items_json) && order.items_json.length
        ? order.items_json
        : [{ variant_id: order.variant_id, qty: order.qty }];
      for (const line of lines) {
        const vid = Number(line.variant_id);
        priorItems.set(vid, (priorItems.get(vid) ?? 0) + Number(line.qty || 0));
      }
    }
  }
  // Flat shipping is charged once per buyer, on the first order.
  const orderShipping = separateOrder
    ? (verifiedExisting.length ? 0 : shippingStroops)
    : shippingStroops;
  const mismatched: string[] = [];
  if (contribution.buyer !== session.wallet) mismatched.push("buyer");
  if (contribution.cancelled || contribution.refunded) {
    mismatched.push("contribution_status");
  }
  const expectedQtys = contribution.variantQtys.map((qty, variantId) =>
    separateOrder ? qty - (priorItems.get(variantId) ?? 0) : qty
  );
  if (expectedQtys.some((qty) => qty < 0)) mismatched.push("prior_orders");
  if (expectedQtys.reduce((a, b) => a + b, 0) !== totalQty) {
    mismatched.push("qty");
  }
  if (contribution.variantQtys.length !== chain.variants.length) {
    mismatched.push("variant_qtys");
  } else {
    items.forEach((item) => {
      if (expectedQtys[item.variant_id] !== item.qty) {
        mismatched.push(`items[${item.variant_id}].qty`);
      }
    });
    expectedQtys.forEach((qty, variantId) => {
      if (qty > 0 && !itemMap!.has(variantId)) {
        mismatched.push(`items[${variantId}].qty`);
      }
    });
  }
  const itemsAmount = items.reduce(
    (sum, item) => sum + chain.variants[item.variant_id].priceStroops * item.qty,
    0,
  );
  if (suppliedShipping !== null && suppliedShipping !== orderShipping) {
    mismatched.push("shipping_stroops");
  }
  if (contribution.shippingAmountStroops !== null) {
    if (contribution.shippingAmountStroops !== shippingStroops) {
      mismatched.push("shipping_stroops");
    }
    if (amount !== itemsAmount + orderShipping) {
      mismatched.push("amount_stroops");
    }
    if (separateOrder &&
      priorAmount + amount !== contribution.amountStroops) {
      mismatched.push("contribution_amount");
    }
    if (!separateOrder && amount !== contribution.amountStroops) {
      mismatched.push("contribution_amount");
    }
  } else {
    if (amount !== itemsAmount + orderShipping) {
      mismatched.push("amount_stroops");
    }
    if (separateOrder &&
      priorAmount + amount !== contribution.amountStroops + shippingStroops) {
      mismatched.push("contribution_amount");
    }
    if (!separateOrder &&
      amount !== contribution.amountStroops + shippingStroops) {
      mismatched.push("contribution_amount");
    }
  }
  if (mismatched.length) {
    return json(req, 422, {
      error:
        "Order does not match the locked Stellar contribution. Nothing was recorded.",
      mismatched_fields: [...new Set(mismatched)],
      on_chain_verified: false,
    });
  }

  const receipt = !separateOrder && existing?.receipt_code
    ? existing.receipt_code
    : `VV-${randomToken(4).replace(/[^A-Za-z0-9]/g, "X").toUpperCase().slice(0, 8)}`;
  const payload: Json = {
    ...(suppliedTxHash ? { tx_hash: suppliedTxHash } : {}),
    campaign_id: campaignId,
    buyer_id: session.userId,
    variant_id: items[0].variant_id,
    qty: totalQty,
    amount_stroops: amount,
    items_json: items,
    on_chain_verified: true,
    shipping_zone: orderShipping > 0 ? "Flat" : null,
    shipping_stroops: orderShipping,
    receipt_code: receipt,
    status: !separateOrder && existing?.status && existing.status !== "joined"
      ? existing.status
      : "joined",
    updated_at: new Date().toISOString(),
  };
  let saved: Record<string, any> | null = null;
  if (!separateOrder && existing) {
    const { data, error } = await db.from("orders").update(payload)
      .eq("id", existing.id)
      .select("id, receipt_code")
      .single();
    if (!error) saved = data;
  } else if (separateOrder) {
    // Atomic in Postgres: advisory lock per campaign+buyer, prior verified
    // totals rechecked inside the transaction, then insert. Two concurrent
    // copies of one delta cannot both pass the prior-total check.
    const priorItemsJson = [...priorItems.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([variant_id, qty]) => ({ variant_id, qty }));
    const { data, error } = await db.rpc("vavia_insert_separate_order", {
      p_payload: payload,
      p_expected_prior_amount: priorAmount,
      p_expected_prior_items: priorItemsJson,
    });
    if (!error && data) {
      saved = data as Record<string, any>;
    } else if (suppliedTxHash) {
      // Lost a race with the same lock transaction; return the winner.
      const { data: winner } = await db.from("orders").select("*")
        .eq("campaign_id", campaignId)
        .eq("buyer_id", session.userId)
        .eq("tx_hash", suppliedTxHash)
        .maybeSingle();
      if (winner) saved = { id: winner.id, receipt_code: winner.receipt_code };
    }
  } else {
    const { data, error } = await db.from("orders").insert(payload)
      .select("id, receipt_code")
      .single();
    if (!error) saved = data;
  }
  if (!saved) return fail(req, 409, "Order could not be saved or was already recorded.");
  const changed = separateOrder || !existing || existing.qty !== totalQty ||
    Number(existing.amount_stroops) !== amount ||
    JSON.stringify(existing.items_json ?? []) !== JSON.stringify(items);
  await grantRole(session.userId, "buyer", campaignId);
  if (changed) {
    await notify(
      campaign.seller_id,
      campaignId,
      "campaign_funded",
      "New order",
      saved.receipt_code,
    );
  }
  await audit(session.userId, "order_joined", campaignId, {
    order_id: saved.id,
    contract_campaign_id: contractCampaignId,
    on_chain_verified: true,
  });
  return json(req, !separateOrder && existing ? 200 : 201, {
    order_id: saved.id,
    receipt: saved.receipt_code,
    items,
    qty: totalQty,
    amount_stroops: amount,
    shipping_stroops: orderShipping,
    on_chain_verified: true,
  });
}

async function handleSurveySubmit(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const body = await readJson(req);
  const order = await fetchOrder(String(body.order_id ?? ""));
  if (!order || order.buyer_id !== session.userId) {
    return fail(req, 403, "Only the buyer can submit this survey.");
  }
  const campaign = await fetchCampaign(order.campaign_id);
  const surveyState = campaign ? await campaignState(campaign, true) : null;
  if (
    !order.on_chain_verified || !campaign || !surveyState ||
    surveyState.phase === "unknown" ||
    surveyState.product_kind !== "physical" || !surveyState.minimum_reached ||
    !["in_production", "ready_to_ship", "ready_for_pickup"].includes(
      surveyState.fulfillment_status,
    )
  ) {
    return fail(
      req,
      409,
      "Address opens after the minimum is reached and the creator starts production.",
    );
  }
  const encrypted = body.encrypted as Json | undefined;
  if (!encrypted || typeof encrypted !== "object" || "survey" in body) {
    return fail(
      req,
      400,
      "Plaintext survey rejected. Encrypt in the buyer browser for the seller first.",
    );
  }
  const ciphertext = base64ToBytes(encrypted.ciphertext);
  const nonce = base64ToBytes(encrypted.nonce);
  const ephemeral = base64ToBytes(encrypted.ephemeral_public_key);
  const fingerprint = asText(encrypted.seller_key_fingerprint, 64);
  const mode = encrypted.mode === "pickup"
    ? "pickup"
    : encrypted.mode === "delivery"
    ? "delivery"
    : null;
  if (encrypted.algorithm !== "x25519-hkdf-sha256-aes-256-gcm" ||
    !ciphertext || !nonce || nonce.length !== 12 ||
    !ephemeral || ephemeral.length !== 32 || !fingerprint || !mode) {
    return fail(req, 400, "Invalid encrypted survey envelope.");
  }
  const pickupHash = mode === "pickup"
    ? hexToBytes(encrypted.pickup_hash)
    : null;
  if (mode === "pickup" && (!pickupHash || pickupHash.length !== 32)) {
    return fail(req, 400, "pickup_hash required.");
  }
  const { data: seller } = await db.from("users")
    .select("encryption_fingerprint")
    .eq("id", campaign?.seller_id)
    .maybeSingle();
  if (!seller || seller.encryption_fingerprint !== fingerprint) {
    return fail(req, 409, "Survey was not encrypted for the current seller key.");
  }
  const canonical = JSON.stringify(encrypted, Object.keys(encrypted).sort());
  const digest = await sha256(canonical);
  const { error } = await db.from("encrypted_surveys").upsert({
    order_id: order.id,
    ciphertext: byteaHex(ciphertext),
    nonce: byteaHex(nonce),
    ephemeral_public_key: byteaHex(ephemeral),
    seller_key_fingerprint: fingerprint,
    mode,
    pickup_hash: pickupHash ? byteaHex(pickupHash) : null,
    survey_hash: byteaHex(digest),
    delete_after: new Date(Date.now() + 180 * 86_400_000).toISOString(),
  }, { onConflict: "order_id" });
  if (error) return fail(req, 503, "Survey could not be saved.");
  await audit(session.userId, "survey_stored", order.campaign_id, {
    order_id: order.id,
  });
  return json(req, 201, {
    stored: "ciphertext-only",
    server_can_decrypt: false,
    readable_by: "seller-browser-only",
  });
}

async function handleSurveyRead(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  await purgeExpiredPrivate();
  const orderId = new URL(req.url).searchParams.get("order_id") ?? "";
  const order = await fetchOrder(orderId);
  if (!order) return fail(req, 404, "Order not found.");
  const campaign = await fetchCampaign(order.campaign_id);
  if (!order.on_chain_verified || !campaign || campaign.seller_id !== session.userId) {
    return fail(
      req,
      403,
      "Encrypted survey is seller-only. Owner, support, supplier, arbiter, agent, and buyer cannot read it from the server.",
    );
  }
  const { data } = await db.from("encrypted_surveys")
    .select("*")
    .eq("order_id", order.id)
    .maybeSingle();
  if (!data) return fail(req, 404, "Not found or already deleted.");
  await audit(session.userId, "survey_ciphertext_read", order.campaign_id, {
    order_id: order.id,
  });
  return json(req, 200, {
    order_id: order.id,
    encrypted: {
      version: 1,
      algorithm: "x25519-hkdf-sha256-aes-256-gcm",
      ephemeral_public_key: bytesToBase64(
        byteaToBytes(data.ephemeral_public_key)!,
      ),
      nonce: bytesToBase64(byteaToBytes(data.nonce)!),
      ciphertext: bytesToBase64(byteaToBytes(data.ciphertext)!),
      seller_key_fingerprint: data.seller_key_fingerprint,
      mode: data.mode,
      ...(data.pickup_hash
        ? { pickup_hash: hex(byteaToBytes(data.pickup_hash)!) }
        : {}),
    },
    mode: data.mode,
    server_can_decrypt: false,
  });
}

async function markReceived(
  order: Record<string, any>,
): Promise<number> {
  // Receipt starts the dispute clock exactly once. Replays return the
  // original deadline instead of extending it.
  if (order.received_at && order.dispute_deadline) {
    return Math.floor(new Date(order.dispute_deadline).getTime() / 1000);
  }
  const campaign = await fetchCampaign(order.campaign_id);
  const reviewDays = Number(campaign?.review_days ?? 7);
  const now = new Date();
  const deadline = new Date(now.getTime() + reviewDays * 86_400_000);
  const { data: updated, error } = await db.from("orders").update({
    received_at: now.toISOString(),
    dispute_deadline: deadline.toISOString(),
    status: "received",
  }).eq("id", order.id).is("received_at", null)
    .select("dispute_deadline").maybeSingle();
  if (error) throw new Error("receipt could not be saved");
  if (!updated) {
    const current = await fetchOrder(order.id);
    if (current?.dispute_deadline) {
      return Math.floor(new Date(current.dispute_deadline).getTime() / 1000);
    }
    throw new Error("receipt could not be saved");
  }
  await db.from("encrypted_surveys").update({
    delete_after: deadline.toISOString(),
  }).eq("order_id", order.id);
  await db.from("private_tracking").update({
    delete_after: deadline.toISOString(),
    delivered_at: now.toISOString(),
  }).eq("order_id", order.id);
  return Math.floor(deadline.getTime() / 1000);
}

async function handlePickupVerify(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const body = await readJson(req);
  const order = await fetchOrder(String(body.order_id ?? ""));
  if (!order) return fail(req, 404, "Order not found.");
  const campaign = await fetchCampaign(order.campaign_id);
  if (!campaign || campaign.seller_id !== session.userId) {
    return fail(req, 403, "Seller only.");
  }
  const pickupState = await campaignState(campaign, true);
  if (
    !order.on_chain_verified || pickupState.phase === "unknown" ||
    pickupState.product_kind !== "physical" ||
    !pickupState.minimum_reached ||
    !["ready_for_pickup", "in_production"].includes(
      pickupState.fulfillment_status,
    )
  ) {
    return fail(
      req,
      409,
      "Pickup opens after the minimum is reached and the creator marks orders ready for pickup.",
    );
  }
  const { data: survey } = await db.from("encrypted_surveys")
    .select("pickup_hash, mode")
    .eq("order_id", order.id)
    .maybeSingle();
  if (!survey || survey.mode !== "pickup") {
    return fail(req, 404, "Pickup survey not found.");
  }
  const context = `vavia-order:${order.id}:campaign:${order.campaign_id}`;
  const digest = await sha256(`${context}:${String(body.pickup_code ?? "")}`);
  const stored = byteaToBytes(survey.pickup_hash);
  if (!stored || !timingSafeEqual(digest, stored)) {
    return fail(req, 403, "Pickup code does not match.");
  }
  const deadline = await markReceived(order);
  return json(req, 200, {
    pickup_verified: true,
    private_data_deleted: false,
    delete_after_dispute_deadline: deadline,
  });
}

async function handleOrderReceived(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const body = await readJson(req);
  const order = await fetchOrder(String(body.order_id ?? ""));
  if (!order) return fail(req, 404, "Order not found.");
  if (order.buyer_id !== session.userId || !order.on_chain_verified) {
    return fail(req, 403, "Only the buyer of a verified order can confirm receipt.");
  }
  const campaign = await fetchCampaign(order.campaign_id);
  if (!campaign) return fail(req, 404, "Campaign not found.");
  const state = await campaignState(campaign, true);
  const receivable = order.received_at ||
    (state.phase !== "unknown" && state.minimum_reached &&
      (["shipped", "ready_for_pickup", "digital_ready"].includes(
        state.fulfillment_status,
      ) || order.status === "shipped"));
  if (!receivable) {
    return fail(
      req,
      409,
      "Receipt can be confirmed after the order ships or is ready for pickup or digital delivery.",
    );
  }
  const deadline = await markReceived(order);
  return json(req, 200, {
    received: true,
    private_data_deleted: false,
    delete_after_dispute_deadline: deadline,
  });
}

// Tracking numbers are encrypted with a per-order key wrapped by the server
// data key. Buyer and seller read through this function only.
async function trackingMasterKey(): Promise<CryptoKey> {
  const configured = hexToBytes(env("VAVIA_DATA_KEY"));
  const keyBytes = configured && configured.length === 32
    ? configured
    : await sha256(`${env("VAVIA_SESSION_SECRET")}:vavia-tracking-v1`);
  return crypto.subtle.importKey(
    "raw",
    keyBytes as BufferSource,
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"],
  );
}

async function handleTrackingSave(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const body = await readJson(req);
  const order = await fetchOrder(String(body.order_id ?? ""));
  const campaign = order ? await fetchCampaign(order.campaign_id) : null;
  if (!order || !campaign || campaign.seller_id !== session.userId) {
    return fail(req, 403, "Seller only.");
  }
  const trackingState = await campaignState(campaign, true);
  if (
    !order.on_chain_verified || trackingState.phase === "unknown" ||
    trackingState.product_kind !== "physical" ||
    !trackingState.minimum_reached ||
    !["ready_to_ship", "in_production"].includes(
      trackingState.fulfillment_status,
    )
  ) {
    return fail(
      req,
      409,
      "Tracking opens after the minimum is reached and the creator starts production.",
    );
  }
  const carrier = asText(body.carrier, 100);
  const trackingNumber = asText(body.tracking_number, 200);
  const trackingUrl = asText(body.tracking_url, 500);
  if (!carrier || !trackingNumber) {
    return fail(req, 400, "Carrier and tracking number are required.");
  }
  if (trackingUrl && !trackingUrl.startsWith("https://")) {
    return fail(req, 400, "Tracking URL must be https.");
  }
  const dataKeyBytes = crypto.getRandomValues(new Uint8Array(32));
  const dataKey = await crypto.subtle.importKey(
    "raw",
    dataKeyBytes as BufferSource,
    { name: "AES-GCM" },
    false,
    ["encrypt"],
  );
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce as BufferSource },
      dataKey,
      encoder.encode(trackingNumber),
    ),
  );
  const wrapNonce = crypto.getRandomValues(new Uint8Array(12));
  const wrapped = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: wrapNonce as BufferSource },
      await trackingMasterKey(),
      dataKeyBytes as BufferSource,
    ),
  );
  const packedWrapped = new Uint8Array(wrapNonce.length + wrapped.length);
  packedWrapped.set(wrapNonce);
  packedWrapped.set(wrapped, wrapNonce.length);
  const salt = randomToken(16);
  const shipmentHash = await sha256(`${salt}:${carrier}:${trackingNumber}`);
  const { error } = await db.from("private_tracking").upsert({
    order_id: order.id,
    carrier,
    tracking_ciphertext: byteaHex(ciphertext),
    tracking_nonce: byteaHex(nonce),
    wrapped_data_key: byteaHex(packedWrapped),
    key_id: env("VAVIA_DATA_KEY") ? "vavia-data-key-v1" : "session-derived-v1",
    tracking_url: trackingUrl,
    shipment_hash: byteaHex(shipmentHash),
    shipped_at: new Date().toISOString(),
  }, { onConflict: "order_id" });
  if (error) return fail(req, 503, "Tracking could not be saved.");
  await db.from("orders").update({ status: "shipped" }).eq("id", order.id);
  await notify(
    order.buyer_id,
    order.campaign_id,
    "shipped",
    "Your order shipped",
    carrier,
  );
  await audit(session.userId, "tracking_saved", order.campaign_id, {
    order_id: order.id,
  });
  return json(req, 201, { shipment_hash: hex(shipmentHash) });
}

async function handleTrackingRead(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  await purgeExpiredPrivate();
  const orderId = new URL(req.url).searchParams.get("order_id") ?? "";
  const order = await fetchOrder(orderId);
  if (!order) return fail(req, 404, "Order not found.");
  const campaign = await fetchCampaign(order.campaign_id);
  if (!order.on_chain_verified || (order.buyer_id !== session.userId &&
    campaign?.seller_id !== session.userId)) {
    return fail(req, 403, "Tracking is buyer and seller only.");
  }
  const { data } = await db.from("private_tracking")
    .select("*")
    .eq("order_id", order.id)
    .maybeSingle();
  if (!data) return fail(req, 404, "Not found or already deleted.");
  const packed = byteaToBytes(data.wrapped_data_key)!;
  const dataKeyBytes = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: packed.slice(0, 12) as BufferSource },
    await trackingMasterKey(),
    packed.slice(12) as BufferSource,
  );
  const dataKey = await crypto.subtle.importKey(
    "raw",
    dataKeyBytes,
    { name: "AES-GCM" },
    false,
    ["decrypt"],
  );
  const plain = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: byteaToBytes(data.tracking_nonce)! as BufferSource,
    },
    dataKey,
    byteaToBytes(data.tracking_ciphertext)! as BufferSource,
  );
  await audit(session.userId, "tracking_read", order.campaign_id, {
    order_id: order.id,
  });
  return json(req, 200, {
    order_id: order.id,
    data: decoder.decode(plain),
    carrier: data.carrier,
    tracking_url: data.tracking_url,
  });
}


// Order chat exists only for a verified locked order, between its buyer
// and the campaign seller. It is a delivery channel, not a marketplace:
// links, credentials, and off-platform payment asks are rejected so the
// conversation cannot be used to move buyers outside escrow.
async function orderParticipant(
  session: Session,
  orderId: string,
): Promise<Record<string, any>> {
  const order = await fetchOrder(orderId);
  if (!order || !order.on_chain_verified) {
    return { status: 404, error: "Verified order not found." };
  }
  const campaign = await fetchCampaign(order.campaign_id);
  if (!campaign) return { status: 404, error: "Campaign not found." };
  const role = order.buyer_id === session.userId
    ? "buyer"
    : campaign.seller_id === session.userId
    ? "seller"
    : null;
  if (!role) return { status: 403, error: "Buyer or seller of this order only." };
  return {
    order,
    campaign,
    role,
    otherId: role === "buyer" ? campaign.seller_id : order.buyer_id,
  };
}

async function chatState(
  participant: Record<string, any>,
  session: Session,
  refreshPhase = false,
): Promise<Record<string, any>> {
  const [{ data: blocks }, state] = await Promise.all([
    db.from("order_message_blocks").select("blocker_id, blocked_id")
      .eq("order_id", participant.order.id),
    campaignState(participant.campaign, refreshPhase),
  ]);
  const blockedByMe = (blocks ?? []).some((block: any) =>
    block.blocker_id === session.userId
  );
  const blockedMe = (blocks ?? []).some((block: any) =>
    block.blocked_id === session.userId
  );
  let canSend = true;
  let reason: string | null = null;
  let status = 409;
  if (state.phase === "unknown") {
    canSend = false;
    reason = "Stellar verification is unavailable right now. Try again shortly.";
  } else if (
    ["refunded", "cancelled", "failed", "completed"].includes(
      state.fulfillment_status,
    )
  ) {
    canSend = false;
    reason = `Chat is read-only because this campaign is ${state.fulfillment_status}.`;
  } else if (blockedMe) {
    canSend = false;
    status = 403;
    reason = "You have been blocked in this order chat.";
  } else if (blockedByMe) {
    canSend = false;
    status = 403;
    reason = "You blocked the other party in this order chat.";
  }
  return {
    blocked_by_me: blockedByMe,
    can_send: canSend,
    reason,
    status,
    fulfillment_status: state.fulfillment_status,
  };
}

function chatBodyProblem(body: string): string | null {
  if (/(https?:\/\/|www\.)/i.test(body)) {
    return "Links are not allowed in order chat.";
  }
  if (
    /\b(seed phrase|recovery phrase|mnemonic|private key|secret key|password|passcode|one[- ]time (code|password)|otp)\b/i
      .test(body) || /\bS[A-Z2-7]{55}\b/.test(body)
  ) {
    return "Never share a seed phrase, password, OTP, or private key.";
  }
  if (
    /\b(outside vavia|off[- ]platform|bayar di luar|pembayaran di luar|transfer langsung|bayar langsung|direct transfer|bank transfer|wire transfer)\b/i
      .test(body) ||
    /\b(pay|payment|transfer|send (money|payment|funds))\b.{0,40}\b(directly|direct|bank|wallet|whatsapp|telegram|outside)\b/i
      .test(body)
  ) {
    return "Keep payment inside Vavia escrow. Off-platform payment is not allowed.";
  }
  return null;
}

async function handleOrderMessagesList(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const orderId = new URL(req.url).searchParams.get("order_id") ?? "";
  const participant = await orderParticipant(session, orderId);
  if (participant.error) return fail(req, participant.status, participant.error);
  const [{ data, error }, state] = await Promise.all([
    db.from("order_messages")
      .select("id, sender_id, sender_role, body, created_at")
      .eq("order_id", participant.order.id)
      .order("created_at", { ascending: false })
      .limit(500),
    chatState(participant, session),
  ]);
  if (error) return fail(req, 503, "Order chat is unavailable.");
  return json(req, 200, {
    order_id: participant.order.id,
    messages: [...(data ?? [])].reverse().map((message: any) => ({
      id: message.id,
      sender_role: message.sender_role,
      body: message.body,
      created_at: epochSeconds(message.created_at),
      mine: message.sender_id === session.userId,
    })),
    blocked_by_me: state.blocked_by_me,
    blocked: state.blocked_by_me,
    can_send: state.can_send,
    reason: state.reason,
    fulfillment_status: state.fulfillment_status,
  });
}

async function handleOrderMessageCreate(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const body = await readJson(req);
  const participant = await orderParticipant(
    session,
    String(body.order_id ?? ""),
  );
  if (participant.error) return fail(req, participant.status, participant.error);
  const text = typeof body.body === "string" ? body.body.trim() : "";
  if (!text || text.length > 1000) {
    return fail(req, 400, "Write 1 to 1000 characters.");
  }
  const problem = chatBodyProblem(text);
  if (problem) return fail(req, 400, problem);
  const state = await chatState(participant, session, true);
  if (!state.can_send) return fail(req, state.status, state.reason);

  const now = Date.now();
  const countSince = async (sinceMs: number) => {
    const { count, error } = await db.from("order_messages")
      .select("id", { count: "exact", head: true })
      .eq("order_id", participant.order.id)
      .eq("sender_id", session.userId)
      .gte("created_at", new Date(now - sinceMs).toISOString());
    if (error) throw new Error("chat rate limit unavailable");
    return count ?? 0;
  };
  const [lastMinute, lastDay, recent] = await Promise.all([
    countSince(60_000),
    countSince(86_400_000),
    db.from("order_messages").select("body")
      .eq("order_id", participant.order.id)
      .eq("sender_id", session.userId)
      .gte("created_at", new Date(now - 600_000).toISOString()),
  ]);
  if (lastMinute >= 5) {
    return fail(req, 429, "Too many messages. Wait a minute before sending more.");
  }
  if (lastDay >= 60) {
    return fail(req, 429, "Daily order chat limit reached. Try again tomorrow.");
  }
  const normalized = text.toLowerCase().replace(/\s+/g, " ");
  if (
    (recent.data ?? []).some((message: any) =>
      String(message.body).trim().toLowerCase().replace(/\s+/g, " ") ===
        normalized
    )
  ) {
    return fail(req, 429, "That exact message was already sent in the last 10 minutes.");
  }
  const { data, error } = await db.from("order_messages").insert({
    campaign_id: participant.campaign.campaign_id,
    order_id: participant.order.id,
    sender_id: session.userId,
    sender_role: participant.role,
    body: text,
  }).select("id, sender_role, body, created_at").single();
  if (error || !data) return fail(req, 503, "Message could not be sent.");
  return json(req, 201, {
    ok: true,
    message: {
      ...data,
      created_at: epochSeconds(data.created_at),
      mine: true,
    },
  });
}

async function handleOrderMessageBlock(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const body = await readJson(req);
  const participant = await orderParticipant(
    session,
    String(body.order_id ?? ""),
  );
  if (participant.error) return fail(req, participant.status, participant.error);
  if (participant.otherId === session.userId) {
    return fail(req, 409, "You cannot block yourself.");
  }
  if (body.blocked === false) {
    const { error } = await db.from("order_message_blocks").delete()
      .eq("order_id", participant.order.id)
      .eq("blocker_id", session.userId);
    if (error) return fail(req, 503, "Block could not be removed.");
    await audit(session.userId, "order_chat_unblocked", participant.campaign.campaign_id, {
      order_id: participant.order.id,
    });
    const state = await chatState(participant, session);
    return json(req, 200, {
      ok: true,
      blocked: false,
      blocked_by_me: false,
      can_send: state.can_send,
      reason: state.reason,
    });
  }
  const { error } = await db.from("order_message_blocks").upsert({
    order_id: participant.order.id,
    blocker_id: session.userId,
    blocked_id: participant.otherId,
  }, { onConflict: "order_id,blocker_id", ignoreDuplicates: true });
  if (error) return fail(req, 503, "Block could not be saved.");
  await audit(session.userId, "order_chat_blocked", participant.campaign.campaign_id, {
    order_id: participant.order.id,
  });
  return json(req, 200, {
    ok: true,
    blocked: true,
    blocked_by_me: true,
    can_send: false,
  });
}

async function handleOrderMessageReport(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const body = await readJson(req);
  const messageId = typeof body.message_id === "string" ? body.message_id : "";
  const reason = body.reason === undefined || body.reason === null ||
      body.reason === ""
    ? "Reported from order chat"
    : asText(body.reason, 500);
  if (!/^[0-9a-fA-F-]{36}$/.test(messageId) || !reason) {
    return fail(req, 400, "Message and a short reason are required.");
  }
  const { data: message } = await db.from("order_messages")
    .select("id, order_id, campaign_id, sender_id")
    .eq("id", messageId).maybeSingle();
  if (!message) return fail(req, 404, "Message not found.");
  const participant = await orderParticipant(session, message.order_id);
  if (participant.error) return fail(req, participant.status, participant.error);
  if (message.sender_id === session.userId) {
    return fail(req, 400, "You cannot report your own message.");
  }
  const { error } = await db.from("order_message_reports").upsert({
    message_id: message.id,
    reporter_id: session.userId,
    reason,
  }, { onConflict: "message_id,reporter_id", ignoreDuplicates: true });
  if (error) return fail(req, 503, "Report could not be saved.");
  await audit(session.userId, "order_chat_reported", message.campaign_id, {
    order_id: message.order_id,
    message_id: message.id,
  });
  return json(req, 201, { ok: true, reported: true });
}

// Digital delivery secrets and unique codes are encrypted with the same
// server data key as tracking numbers. The seller can replace or add to
// them, but no seller endpoint ever returns a stored secret or code.
async function encryptDigitalSecret(
  campaignId: number,
  plain: string,
): Promise<{ ciphertext: string; nonce: string }> {
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv: nonce as BufferSource,
        additionalData: encoder.encode(`vavia-digital:${campaignId}`) as BufferSource,
      },
      await trackingMasterKey(),
      encoder.encode(plain),
    ),
  );
  return { ciphertext: byteaHex(ciphertext), nonce: byteaHex(nonce) };
}

async function decryptDigitalSecret(
  campaignId: number,
  ciphertextValue: unknown,
  nonceValue: unknown,
): Promise<string> {
  const ciphertext = byteaToBytes(ciphertextValue);
  const nonce = byteaToBytes(nonceValue);
  if (!ciphertext || !nonce) throw new Error("digital secret unreadable");
  const plain = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: nonce as BufferSource,
      additionalData: encoder.encode(`vavia-digital:${campaignId}`) as BufferSource,
    },
    await trackingMasterKey(),
    ciphertext as BufferSource,
  );
  return decoder.decode(plain);
}

async function digitalDeliveryStatus(
  campaignId: number,
): Promise<Record<string, any>> {
  const [{ data: delivery }, total, assigned] = await Promise.all([
    db.from("digital_deliveries").select("*")
      .eq("campaign_id", campaignId).maybeSingle(),
    db.from("digital_codes").select("id", { count: "exact", head: true })
      .eq("campaign_id", campaignId),
    db.from("digital_codes").select("id", { count: "exact", head: true })
      .eq("campaign_id", campaignId).not("assigned_order_id", "is", null),
  ]);
  return {
    campaign_id: campaignId,
    exists: Boolean(delivery),
    method: delivery?.method ?? null,
    title: delivery?.title ?? null,
    instructions: delivery?.instructions ?? "",
    released: Boolean(delivery?.released_at),
    released_at: delivery?.released_at ?? null,
    codes_total: total.count ?? 0,
    codes_count: total.count ?? 0,
    codes_assigned: assigned.count ?? 0,
    saved: Boolean(delivery),
    delivery: delivery ?? null,
  };
}

function publicDigitalStatus(status: Record<string, any>): Json {
  const { delivery: _delivery, ...rest } = status;
  return rest;
}

async function sellerDigitalCampaign(
  session: Session,
  campaignId: number | null,
): Promise<Record<string, any>> {
  if (campaignId === null) return { status: 400, error: "Campaign id required." };
  const campaign = await fetchCampaign(campaignId);
  if (!campaign) return { status: 404, error: "Campaign not found." };
  if (campaign.seller_id !== session.userId) {
    return { status: 403, error: "Seller only." };
  }
  if (productKindOf(campaign) !== "digital") {
    return { status: 409, error: "Digital delivery is for digital products only." };
  }
  return { campaign };
}

async function handleDigitalDeliverySave(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const body = await readJson(req);
  const found = await sellerDigitalCampaign(
    session,
    asInt(body.campaign_id, 0, 9_007_199_254_740_991),
  );
  if (found.error) return fail(req, found.status, found.error);
  const campaign = found.campaign;
  const method = typeof body.method === "string" ? body.method : "";
  if (!["link", "instructions", "unique_code"].includes(method)) {
    return fail(req, 400, "method must be link, instructions, or unique_code.");
  }
  const status = await digitalDeliveryStatus(campaign.campaign_id);
  const existing = status.delivery;
  const title = body.title === undefined
    ? (existing?.title ?? "Digital delivery")
    : asText(body.title, 200);
  if (!title) return fail(req, 400, "A delivery title is required.");
  if (
    body.instructions !== undefined &&
    (typeof body.instructions !== "string" || body.instructions.length > 4000)
  ) return fail(req, 400, "Instructions must be 4000 characters or less.");
  const instructions = body.instructions === undefined
    ? (existing?.instructions ?? "")
    : String(body.instructions).trim();
  if (
    body.secret !== undefined && body.secret !== null &&
    (typeof body.secret !== "string" || body.secret.trim().length > 4000)
  ) return fail(req, 400, "Secret must be 4000 characters or less.");
  const suppliedSecret = typeof body.secret === "string" && body.secret.trim()
    ? body.secret.trim()
    : null;
  if (body.codes !== undefined && !Array.isArray(body.codes)) {
    return fail(req, 400, "codes must be a list.");
  }
  const rawCodes = Array.isArray(body.codes) ? body.codes : [];
  if (rawCodes.length > 1000) return fail(req, 400, "Add at most 1000 codes at a time.");
  const codes: string[] = [];
  for (const value of rawCodes) {
    if (typeof value !== "string" || !value.trim() || value.trim().length > 500) {
      return fail(req, 400, "Each code must be 1 to 500 characters.");
    }
    if (!codes.includes(value.trim())) codes.push(value.trim());
  }
  if (method !== "unique_code" && codes.length) {
    return fail(req, 400, "Codes only apply to unique_code delivery.");
  }
  if (existing?.released_at && (existing.method !== method || suppliedSecret || codes.length)) {
    return fail(
      req,
      409,
      "Delivery is already released. Only the title and instructions can change.",
    );
  }
  const keepSecret = !suppliedSecret && existing?.method === method
    ? existing
    : null;
  if (method === "link" && !suppliedSecret && !keepSecret?.secret_ciphertext) {
    return fail(req, 400, "A delivery link is required.");
  }
  if (method === "instructions" && !suppliedSecret && !keepSecret?.secret_ciphertext && !instructions) {
    return fail(req, 400, "Add instructions or delivery content.");
  }

  // Codes are append-only and deduplicated against stored plaintext
  // server-side, so one code can never be handed to two buyers.
  let newCodes = codes;
  if (codes.length && status.codes_total > 0) {
    const { data: storedCodes, error } = await db.from("digital_codes")
      .select("code_ciphertext, code_nonce")
      .eq("campaign_id", campaign.campaign_id);
    if (error) return fail(req, 503, "Delivery codes are unavailable.");
    const known = new Set<string>();
    try {
      for (const row of storedCodes ?? []) {
        known.add(
          await decryptDigitalSecret(
            campaign.campaign_id,
            row.code_ciphertext,
            row.code_nonce,
          ),
        );
      }
    } catch {
      return fail(req, 503, "Delivery codes are unavailable.");
    }
    newCodes = codes.filter((code) => !known.has(code));
  }

  let secretCiphertext: string | null = keepSecret?.secret_ciphertext ?? null;
  let secretNonce: string | null = keepSecret?.secret_nonce ?? null;
  if (suppliedSecret && method !== "unique_code") {
    const encrypted = await encryptDigitalSecret(
      campaign.campaign_id,
      suppliedSecret,
    );
    secretCiphertext = encrypted.ciphertext;
    secretNonce = encrypted.nonce;
  }
  if (method === "unique_code") {
    secretCiphertext = null;
    secretNonce = null;
  }
  if (existing && existing.method === "unique_code" && method !== "unique_code") {
    await db.from("digital_codes").delete()
      .eq("campaign_id", campaign.campaign_id)
      .is("assigned_order_id", null);
  }
  const { error } = await db.from("digital_deliveries").upsert({
    campaign_id: campaign.campaign_id,
    method,
    title,
    instructions,
    secret_ciphertext: secretCiphertext,
    secret_nonce: secretNonce,
    released_at: existing?.released_at ?? null,
    updated_at: new Date().toISOString(),
  }, { onConflict: "campaign_id" });
  if (error) return fail(req, 503, "Digital delivery could not be saved.");
  if (newCodes.length) {
    const rows = [];
    for (const code of newCodes) {
      const encrypted = await encryptDigitalSecret(campaign.campaign_id, code);
      rows.push({
        campaign_id: campaign.campaign_id,
        code_ciphertext: encrypted.ciphertext,
        code_nonce: encrypted.nonce,
      });
    }
    const { error: codeError } = await db.from("digital_codes").insert(rows);
    if (codeError) return fail(req, 503, "Delivery codes could not be saved.");
  }
  await audit(session.userId, "digital_delivery_saved", campaign.campaign_id, {
    method,
    codes_added: newCodes.length,
  });
  return json(req, 200, {
    ok: true,
    ...publicDigitalStatus(
      await digitalDeliveryStatus(campaign.campaign_id),
    ),
  });
}

async function handleDigitalDeliverySellerStatus(
  req: Request,
): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const campaignId = asInt(
    new URL(req.url).searchParams.get("campaign_id"),
    0,
    9_007_199_254_740_991,
  );
  const found = await sellerDigitalCampaign(session, campaignId);
  if (found.error) return fail(req, found.status, found.error);
  return json(
    req,
    200,
    publicDigitalStatus(
      await digitalDeliveryStatus(found.campaign.campaign_id),
    ),
  );
}

async function handleDigitalDeliveryRelease(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const body = await readJson(req);
  const found = await sellerDigitalCampaign(
    session,
    asInt(body.campaign_id, 0, 9_007_199_254_740_991),
  );
  if (found.error) return fail(req, found.status, found.error);
  const campaign = found.campaign;
  const state = await campaignState(campaign, true);
  if (state.phase === "unknown") {
    return fail(req, 409, "Stellar verification is unavailable right now. Try again shortly.");
  }
  if (!state.minimum_reached) {
    return fail(req, 409, "The minimum has not been reached yet, so digital delivery cannot open.");
  }
  if (
    ["cancelled", "failed", "completed", "disputed", "refunded"].includes(
      state.fulfillment_status,
    )
  ) {
    return fail(req, 409, `Campaign is ${state.fulfillment_status}; digital delivery cannot open.`);
  }
  const status = await digitalDeliveryStatus(campaign.campaign_id);
  const delivery = status.delivery;
  if (!delivery) {
    return fail(req, 409, "Set up digital delivery before releasing it.");
  }
  if (delivery.method === "unique_code" && status.codes_total < 1) {
    return fail(req, 409, "Add at least one delivery code before releasing.");
  }
  if (
    delivery.method !== "unique_code" && !delivery.secret_ciphertext &&
    !delivery.instructions
  ) {
    return fail(req, 409, "Add delivery content before releasing it.");
  }
  const firstRelease = !delivery.released_at;
  const { error } = await db.from("digital_deliveries").update({
    released_at: delivery.released_at ?? new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }).eq("campaign_id", campaign.campaign_id);
  if (error) return fail(req, 503, "Digital delivery could not be released.");
  const { error: statusError } = await db.from("campaign_metadata").update({
    fulfillment_status: "digital_ready",
    updated_at: new Date().toISOString(),
  }).eq("campaign_id", campaign.campaign_id).eq("seller_id", session.userId);
  if (statusError) return fail(req, 503, "Campaign status could not be saved.");
  await audit(session.userId, "digital_delivery_released", campaign.campaign_id, {
    method: delivery.method,
    codes_total: status.codes_total,
  });
  if (firstRelease) {
    await notifyVerifiedBuyers(
      campaign,
      "production_released",
      "Digital delivery is ready",
      campaign.title,
    );
  }
  const { count: verifiedBuyers } = await db.from("orders")
    .select("id", { count: "exact", head: true })
    .eq("campaign_id", campaign.campaign_id)
    .eq("on_chain_verified", true);
  return json(req, 200, {
    ok: true,
    fulfillment_status: "digital_ready",
    codes_shortfall: delivery.method === "unique_code" &&
      status.codes_total < (verifiedBuyers ?? 0),
    ...publicDigitalStatus(
      await digitalDeliveryStatus(campaign.campaign_id),
    ),
  });
}

async function handleOrderDigitalDelivery(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const orderId = new URL(req.url).searchParams.get("order_id") ?? "";
  const order = await fetchOrder(orderId);
  if (!order || !order.on_chain_verified || order.buyer_id !== session.userId) {
    return fail(req, 403, "Only the buyer of a verified order can open digital delivery.");
  }
  const campaign = await fetchCampaign(order.campaign_id);
  if (!campaign) return fail(req, 404, "Campaign not found.");
  const state = await campaignState(campaign);
  const unavailable = (reason: string) =>
    json(req, 200, {
      available: false,
      status: state.fulfillment_status,
      fulfillment_status: state.fulfillment_status,
      product_kind: state.product_kind,
      reason,
    });
  if (state.product_kind !== "digital") {
    return unavailable("This is a physical product, so there is no digital delivery.");
  }
  if (["refunded", "cancelled", "failed"].includes(state.fulfillment_status)) {
    return unavailable("Digital delivery is closed because this campaign did not complete.");
  }
  const status = await digitalDeliveryStatus(campaign.campaign_id);
  const delivery = status.delivery;
  if (!delivery?.released_at) {
    return unavailable("Digital delivery is not released yet.");
  }
  if (delivery.method !== "unique_code") {
    let secret: string | null = null;
    if (delivery.secret_ciphertext) {
      try {
        secret = await decryptDigitalSecret(
          campaign.campaign_id,
          delivery.secret_ciphertext,
          delivery.secret_nonce,
        );
      } catch {
        return fail(req, 503, "Digital delivery is unavailable right now.");
      }
    }
    return json(req, 200, {
      available: true,
      status: state.fulfillment_status,
      fulfillment_status: state.fulfillment_status,
      method: delivery.method,
      title: delivery.title,
      instructions: delivery.instructions ?? "",
      secret,
      link: delivery.method === "link" && secret?.startsWith("https://")
        ? secret
        : null,
    });
  }

  const assignedToOrder = async () => {
    const { data } = await db.from("digital_codes")
      .select("id, code_ciphertext, code_nonce")
      .eq("assigned_order_id", order.id).maybeSingle();
    return data ?? null;
  };
  let assigned = await assignedToOrder();
  let newlyAssigned = false;
  for (let attempt = 0; attempt < 10 && !assigned; attempt++) {
    const { data: candidate } = await db.from("digital_codes")
      .select("id, code_ciphertext, code_nonce")
      .eq("campaign_id", campaign.campaign_id)
      .is("assigned_order_id", null)
      .order("created_at", { ascending: true })
      .limit(1).maybeSingle();
    if (!candidate) break;
    // The conditional update is the claim: two buyers racing for the
    // same code cannot both win, and the unique assigned_order_id
    // stops one order collecting a second code.
    const { data: claimed } = await db.from("digital_codes")
      .update({ assigned_order_id: order.id })
      .eq("id", candidate.id)
      .is("assigned_order_id", null)
      .select("id, code_ciphertext, code_nonce")
      .maybeSingle();
    if (claimed) {
      assigned = claimed;
      newlyAssigned = true;
    } else {
      assigned = await assignedToOrder();
    }
  }
  if (!assigned) assigned = await assignedToOrder();
  if (!assigned) {
    return unavailable("No delivery codes are left. Contact the creator in order chat.");
  }
  let secret: string;
  try {
    secret = await decryptDigitalSecret(
      campaign.campaign_id,
      assigned.code_ciphertext,
      assigned.code_nonce,
    );
  } catch {
    return fail(req, 503, "Digital delivery is unavailable right now.");
  }
  if (newlyAssigned) {
    await audit(session.userId, "digital_code_assigned", campaign.campaign_id, {
      order_id: order.id,
    });
  }
  return json(req, 200, {
    available: true,
    status: state.fulfillment_status,
    fulfillment_status: state.fulfillment_status,
    method: delivery.method,
    title: delivery.title,
    instructions: delivery.instructions ?? "",
    secret,
    code: secret,
  });
}

async function handleDisputeOpen(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const body = await readJson(req);
  const order = await fetchOrder(String(body.order_id ?? ""));
  if (!order) return fail(req, 404, "Order not found.");
  const campaign = await fetchCampaign(order.campaign_id);
  if (!order.on_chain_verified || (order.buyer_id !== session.userId &&
    campaign?.seller_id !== session.userId)) {
    return fail(req, 403, "Buyer or seller of a verified order only.");
  }
  if (order.dispute_deadline &&
    new Date(order.dispute_deadline).getTime() < Date.now()) {
    return fail(req, 409, "Dispute window has ended.");
  }
  const { error } = await db.from("disputes").upsert({
    order_id: order.id,
    campaign_id: order.campaign_id,
    opened_by: session.userId,
    status: "open",
    opened_at: new Date().toISOString(),
    resolved_at: null,
    resolution_tx_hash: null,
  }, { onConflict: "order_id" });
  if (error) return fail(req, 503, "Dispute could not be opened.");
  await notify(
    campaign!.seller_id === session.userId
      ? order.buyer_id
      : campaign!.seller_id,
    order.campaign_id,
    "dispute_opened",
    "Dispute opened",
    "Private data stays encrypted until the arbiter resolves it.",
  );
  return json(req, 201, {
    dispute: "open",
    private_data_retained_until_resolution: true,
  });
}

async function handleDisputeResolve(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const body = await readJson(req);
  const order = await fetchOrder(String(body.order_id ?? ""));
  if (!order) return fail(req, 404, "Order not found.");
  const { data: dispute } = await db.from("disputes")
    .select("*")
    .eq("order_id", order.id)
    .maybeSingle();
  if (!dispute) return fail(req, 404, "Dispute not found.");
  if (!await hasCampaignRole(session.userId, "arbiter", dispute.campaign_id)) {
    return fail(req, 403, "Arbiter only.");
  }
  if (dispute.status !== "open") {
    return fail(req, 409, "Dispute is already resolved.");
  }
  const txHash = typeof body.tx_hash === "string" &&
      /^[0-9a-fA-F]{64}$/.test(body.tx_hash.trim())
    ? body.tx_hash.trim().toLowerCase()
    : null;
  if (!txHash) return fail(req, 400, "tx_hash must be a 64 character hex hash.");
  const campaign = await fetchCampaign(dispute.campaign_id);
  if (!campaign?.on_chain_verified || !campaign.contract_campaign_id) {
    return fail(req, 409, "Campaign is not verified on-chain.");
  }
  const arbiterAddress = await userAddress(campaign.arbiter_id);
  if (arbiterAddress !== session.wallet) {
    return fail(req, 403, "Only the campaign arbiter wallet can resolve.");
  }
  let chain: OnChainCampaign;
  try {
    chain = await fetchOnChainCampaign(
      Number(campaign.contract_campaign_id),
      session.wallet,
      campaign.contract_id,
    );
    await verifySuccessfulTransaction(txHash);
  } catch (error) {
    return onChainFailure(req, error, "Dispute resolution");
  }
  if (!["resolved", "completed"].includes(chain.status)) {
    return fail(
      req,
      409,
      "Resolve the dispute on-chain first; the contract is not resolved yet.",
    );
  }
  const { data: resolved, error: resolveError } = await db.from("disputes").update({
    status: "resolved",
    resolved_at: new Date().toISOString(),
    resolution_tx_hash: txHash,
  }).eq("order_id", order.id).eq("status", "open")
    .select("order_id").maybeSingle();
  if (resolveError || !resolved) {
    return fail(req, 409, "Dispute is already resolved.");
  }
  await db.from("encrypted_surveys").delete().eq("order_id", order.id);
  await db.from("private_tracking").delete().eq("order_id", order.id);
  await audit(session.userId, "dispute_resolved", dispute.campaign_id, {
    order_id: order.id,
  });
  return json(req, 200, {
    dispute: "resolved",
    private_data_deleted: true,
  });
}

async function handleArbiterEvidence(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const body = await readJson(req);
  const campaignId = asInt(body.campaign_id, 0, 9_007_199_254_740_991);
  if (campaignId === null ||
    !await hasCampaignRole(session.userId, "arbiter", campaignId)) {
    return fail(req, 403, "Arbiter role required for this campaign.");
  }
  const { data } = await db.from("orders")
    .select("id, buyer_id, variant_id, qty, amount_stroops, receipt_code")
    .eq("campaign_id", campaignId)
    .eq("on_chain_verified", true);
  const buyerIds = [...new Set((data ?? []).map((o: any) => o.buyer_id))];
  const { data: buyers } = buyerIds.length
    ? await db.from("users").select("id, stellar_address").in("id", buyerIds)
    : { data: [] };
  const addressOf = new Map(
    (buyers ?? []).map((b: any) => [b.id, b.stellar_address]),
  );
  return json(req, 200, {
    orders: (data ?? []).map((order: any) => ({
      id: order.id,
      buyer: addressOf.get(order.buyer_id) ?? "",
      variant_id: order.variant_id,
      items: Array.isArray(order.items_json) ? order.items_json : [],
      on_chain_verified: Boolean(order.on_chain_verified),
      qty: order.qty,
      amount_stroops: Number(order.amount_stroops),
      receipt: order.receipt_code,
    })),
    private_survey_included: false,
  });
}

async function handleCampaignComplete(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const body = await readJson(req);
  const campaignId = asInt(body.campaign_id, 0, 9_007_199_254_740_991);
  if (campaignId === null) return fail(req, 400, "Campaign id required.");
  const campaign = await fetchCampaign(campaignId);
  if (!campaign) return fail(req, 404, "Campaign not found.");
  if (campaign.seller_id !== session.userId &&
    !await hasGlobalRole(session.userId, ["owner"])) {
    return fail(req, 403, "Seller or owner only.");
  }
  const hashes = Array.isArray(body.tx_hashes) ? body.tx_hashes : null;
  if (!hashes || !hashes.length || hashes.some((hash: unknown) =>
    typeof hash !== "string" || !/^[0-9a-fA-F]{64}$/.test(hash))) {
    return fail(req, 400, "tx_hashes must be 64 character hex hashes.");
  }
  if (!campaign.on_chain_verified || !campaign.contract_campaign_id) {
    return fail(req, 409, "Campaign is not verified on-chain.");
  }
  let chain: OnChainCampaign;
  try {
    chain = await fetchOnChainCampaign(
      Number(campaign.contract_campaign_id),
      session.wallet,
      campaign.contract_id,
    );
    for (const hash of hashes as string[]) {
      await verifySuccessfulTransaction(hash.toLowerCase());
    }
  } catch (error) {
    return onChainFailure(req, error, "Campaign completion");
  }
  if (chain.status !== "completed") {
    return fail(
      req,
      409,
      "Complete the campaign on-chain first; the contract is not completed yet.",
    );
  }
  const { data: orders } = await db.from("orders")
    .select("buyer_id, qty, amount_stroops")
    .eq("campaign_id", campaignId)
    .eq("on_chain_verified", true);
  const buyers = new Set((orders ?? []).map((o: any) => o.buyer_id)).size;
  const units = (orders ?? []).reduce(
    (sum: number, o: any) => sum + o.qty,
    0,
  );
  const volume = (orders ?? []).reduce(
    (sum: number, o: any) => sum + Number(o.amount_stroops),
    0,
  );
  const completedAt = new Date();
  const payload = {
    campaign_id: campaignId,
    buyers,
    units,
    volume_stroops: volume,
    tx_hashes: hashes,
    completed_at: Math.floor(completedAt.getTime() / 1000),
  };
  const digest = await sha256(JSON.stringify(payload));
  const { error } = await db.from("aggregate_proofs").upsert({
    campaign_id: campaignId,
    buyers,
    units,
    volume_stroops: volume,
    tx_hashes: hashes,
    completed_at: completedAt.toISOString(),
    aggregate_hash: byteaHex(digest),
  }, { onConflict: "campaign_id" });
  if (error) return fail(req, 503, "Aggregate proof could not be saved.");
  await db.from("campaign_metadata").update({ phase: "completed" })
    .eq("campaign_id", campaignId);
  await purgeExpiredPrivate();
  return json(req, 201, {
    ...payload,
    aggregate_hash: hex(digest),
    personal_data_included: false,
  });
}

async function handleNotifications(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const { data, error } = await db.from("notifications")
    .select("*")
    .eq("user_id", session.userId)
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) return fail(req, 503, "Notifications are unavailable.");
  return json(req, 200, {
    notifications: (data ?? []).map((row: any) => ({
      id: row.id,
      address: session.wallet,
      campaign_id: row.campaign_id,
      kind: row.kind,
      title: row.title,
      body: row.body,
      read_at: epochSeconds(row.read_at),
      created_at: epochSeconds(row.created_at),
    })),
  });
}

async function handleNotificationsRead(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const body = await readJson(req);
  let query = db.from("notifications")
    .update({ read_at: new Date().toISOString() })
    .eq("user_id", session.userId)
    .is("read_at", null);
  if (typeof body.id === "string" && /^[0-9a-fA-F-]{36}$/.test(body.id)) {
    query = query.eq("id", body.id);
  }
  const { error } = await query;
  if (error) return fail(req, 503, "Notifications could not be updated.");
  return json(req, 200, { ok: true });
}

async function ticketVisible(
  session: Session,
  ticket: Record<string, any>,
): Promise<boolean> {
  return ticket.opener_id === session.userId ||
    await hasGlobalRole(session.userId, ["support", "owner"]);
}

async function handleTicketsList(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const staff = await hasGlobalRole(session.userId, ["support", "owner"]);
  let query = db.from("support_tickets")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(100);
  if (!staff) query = query.eq("opener_id", session.userId);
  const { data, error } = await query;
  if (error) return fail(req, 503, "Tickets are unavailable.");
  const openerIds = [...new Set((data ?? []).map((t: any) => t.opener_id))];
  const { data: openers } = openerIds.length
    ? await db.from("users").select("id, stellar_address").in("id", openerIds)
    : { data: [] };
  const addressOf = new Map(
    (openers ?? []).map((o: any) => [o.id, o.stellar_address]),
  );
  return json(req, 200, {
    tickets: (data ?? []).map((ticket: any) => ({
      id: ticket.id,
      opener: addressOf.get(ticket.opener_id) ?? "",
      campaign_id: ticket.campaign_id,
      order_id: ticket.order_id,
      subject: ticket.subject,
      status: ticket.status,
      created_at: epochSeconds(ticket.created_at),
    })),
  });
}

async function handleTicketCreate(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const body = await readJson(req);
  if (!await verifyTurnstile(req, body, "support")) {
    return fail(req, 403, "Anti-bot check failed. Try again.");
  }
  if (!await rateLimitMany([
    ["ticket-write", session.wallet, 5, 600],
    ["ticket-write-ip", clientIp(req), 10, 600],
  ])) {
    return fail(req, 429, "Too many tickets. Try again shortly.");
  }
  const subject = asText(body.subject, 200);
  const message = asText(body.message, 4000);
  if (!subject || !message) {
    return fail(req, 400, "Subject and message are required.");
  }
  const campaignId = asInt(body.campaign_id, 0, 9_007_199_254_740_991);
  if (campaignId !== null && !await fetchCampaign(campaignId)) {
    return fail(req, 404, "Campaign not found.");
  }
  const orderId = typeof body.order_id === "string" &&
      /^[0-9a-fA-F-]{36}$/.test(body.order_id)
    ? body.order_id
    : null;
  const { data, error } = await db.from("support_tickets").insert({
    opener_id: session.userId,
    campaign_id: campaignId,
    order_id: orderId,
    subject,
    status: "open",
  }).select("id").single();
  if (error || !data) return fail(req, 503, "Ticket could not be saved.");
  await db.from("support_messages").insert({
    ticket_id: data.id,
    author_id: session.userId,
    author_role: "buyer",
    body: message,
  });
  return json(req, 201, { ticket_id: data.id, status: "open" });
}

async function handleTicketReply(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const body = await readJson(req);
  if (!await verifyTurnstile(req, body, "support")) {
    return fail(req, 403, "Anti-bot check failed. Try again.");
  }
  if (!await rateLimitMany([
    ["ticket-reply", session.wallet, 20, 60],
    ["ticket-reply-ip", clientIp(req), 40, 60],
  ])) {
    return fail(req, 429, "Too many replies. Try again shortly.");
  }
  const ticketId = String(body.ticket_id ?? "");
  if (!/^[0-9a-fA-F-]{36}$/.test(ticketId)) {
    return fail(req, 404, "Ticket not found.");
  }
  const { data: ticket } = await db.from("support_tickets")
    .select("*")
    .eq("id", ticketId)
    .maybeSingle();
  if (!ticket) return fail(req, 404, "Ticket not found.");
  if (!await ticketVisible(session, ticket)) {
    return fail(req, 403, "Ticket is private.");
  }
  const message = asText(body.message, 4000);
  if (!message) return fail(req, 400, "Message is required.");
  const staff = await hasGlobalRole(session.userId, ["support", "owner"]);
  const { error } = await db.from("support_messages").insert({
    ticket_id: ticket.id,
    author_id: session.userId,
    author_role: staff ? "support" : "buyer",
    body: message,
  });
  if (error) return fail(req, 503, "Reply could not be saved.");
  if (staff && ticket.opener_id !== session.userId) {
    await notify(
      ticket.opener_id,
      ticket.campaign_id,
      "support_reply",
      "Support replied",
      message.slice(0, 120),
    );
  }
  return json(req, 201, { ok: true });
}

async function handleTicketMessages(
  req: Request,
  ticketId: string,
): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const { data: ticket } = await db.from("support_tickets")
    .select("*")
    .eq("id", ticketId)
    .maybeSingle();
  if (!ticket) return fail(req, 404, "Ticket not found.");
  if (!await ticketVisible(session, ticket)) {
    return fail(req, 403, "Ticket is private.");
  }
  const { data } = await db.from("support_messages")
    .select("*")
    .eq("ticket_id", ticket.id)
    .order("created_at");
  return json(req, 200, {
    messages: (data ?? []).map((row: any) => ({
      id: row.id,
      ticket_id: row.ticket_id,
      role: row.author_role,
      body: row.body,
      created_at: epochSeconds(row.created_at),
    })),
  });
}

async function handleOwnerSummary(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  if (!await hasGlobalRole(session.userId, ["owner"])) {
    return fail(req, 403, "Owner role required.");
  }
  const [campaigns, orders, tickets] = await Promise.all([
    db.from("campaign_metadata").select("campaign_id", {
      count: "exact",
      head: true,
    }),
    db.from("orders").select("id", { count: "exact", head: true }),
    db.from("support_tickets").select("id", { count: "exact", head: true })
      .eq("status", "open"),
  ]);
  return json(req, 200, {
    campaigns: campaigns.count ?? 0,
    orders: orders.count ?? 0,
    tickets_open: tickets.count ?? 0,
    private_data_included: false,
  });
}

async function handleOwnerCampaigns(req: Request): Promise<Response> {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  if (!await hasGlobalRole(session.userId, ["owner"])) {
    return fail(req, 403, "Owner role required.");
  }
  const { data, error } = await db.from("campaign_metadata")
    .select("*")
    .order("campaign_id");
  if (error) return fail(req, 503, "Campaigns are unavailable.");
  return json(req, 200, {
    campaigns: await campaignPublic(data ?? []),
    private_data_included: false,
  });
}

async function commentRows(campaignId: number) {
  const { data: campaign } = await db.from("campaign_metadata")
    .select("campaign_id, seller_id, on_chain_verified").eq("campaign_id", campaignId).maybeSingle();
  if (!campaign?.on_chain_verified) return null;
  const { data, error } = await db.from("campaign_comments")
    .select("id, campaign_id, author_id, parent_id, body, created_at")
    .eq("campaign_id", campaignId).order("created_at", { ascending: true }).limit(300);
  if (error) throw error;
  const authorIds = [...new Set((data ?? []).map((x) => x.author_id))];
  const [{ data: users }, { data: identities }] = authorIds.length ? await Promise.all([
    db.from("users").select("id, stellar_address, display_name, avatar_color, avatar_image").in("id", authorIds),
    db.from("social_identities").select("user_id, provider, handle, display_name")
      .in("user_id", authorIds).in("provider", ["x", "youtube"]),
  ]) : [{ data: [] }, { data: [] }];
  const userById = new Map((users ?? []).map((x) => [x.id, x]));
  const identityByUser = new Map((identities ?? []).map((x) => [x.user_id, x]));
  return (data ?? []).map((x) => {
    const user = userById.get(x.author_id);
    const identity = identityByUser.get(x.author_id);
    return {
      id: x.id, campaign_id: x.campaign_id, parent_id: x.parent_id,
      body: x.body, created_at: x.created_at,
      author_wallet: user?.stellar_address ?? "",
      author_name: user?.display_name || identity?.display_name ||
        (identity?.handle ? `@${String(identity.handle).replace(/^@/, "")}`
          : user?.stellar_address ? `${user.stellar_address.slice(0, 6)}...${user.stellar_address.slice(-4)}` : "Creator"),
      author_avatar_color: AVATAR_COLORS.includes(user?.avatar_color ?? "") ? user!.avatar_color : AVATAR_COLORS[0],
      author_avatar_image: cleanAvatarImage(user?.avatar_image) ?? "",
      author_handle: identity?.handle ?? null,
      author_provider: identity?.provider ?? null,
      is_creator: x.author_id === campaign.seller_id,
    };
  });
}

async function handleCommentsList(req: Request, campaignId: number) {
  const comments = await commentRows(campaignId);
  if (!comments) return fail(req, 404, "Campaign not found.");
  return json(req, 200, { comments });
}

async function handleCommentCreate(req: Request, campaignId: number) {
  const session = await requireSession(req);
  if (!session) return fail(req, 401, "Wallet login required.");
  const body = await readJson(req);
  if (!await verifyTurnstile(req, body, "comment")) {
    return fail(req, 403, "Anti-bot check failed. Try again.");
  }
  if (!await rateLimitMany([
    ["comment-write", session.wallet, 10, 60],
    ["comment-write-ip", clientIp(req), 30, 60],
  ])) {
    return fail(req, 429, "Too many comments. Wait a minute and try again.");
  }
  const text = typeof body.body === "string" ? body.body.trim() : "";
  if (!text || text.length > 1000) return fail(req, 400, "Write 1 to 1000 characters.");
  const parentId = typeof body.parent_id === "string" && body.parent_id ? body.parent_id : null;
  if (parentId && !/^[0-9a-fA-F-]{36}$/.test(parentId)) return fail(req, 400, "Reply target is invalid.");
  const { data: campaign } = await db.from("campaign_metadata")
    .select("campaign_id, on_chain_verified").eq("campaign_id", campaignId).maybeSingle();
  if (!campaign?.on_chain_verified) return fail(req, 404, "Campaign not found.");
  if (parentId) {
    const { data: parent } = await db.from("campaign_comments")
      .select("id, campaign_id, parent_id").eq("id", parentId).maybeSingle();
    if (!parent || parent.campaign_id !== campaignId) return fail(req, 400, "Reply target is not in this campaign.");
    if (parent.parent_id) return fail(req, 400, "Reply to the main comment so the thread stays readable.");
  }
  const { error } = await db.from("campaign_comments").insert({
    campaign_id: campaignId, author_id: session.userId, parent_id: parentId, body: text,
  });
  if (error) return fail(req, 503, "Comment could not be saved.");
  await audit(session.userId, parentId ? "comment_replied" : "comment_posted", campaignId, {});
  return json(req, 201, { comments: await commentRows(campaignId) });
}


Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(req) });
  }

  const path = routePath(req);
  try {
    if (req.method === "GET" && path === "/health") {
      return handleHealth(req);
    }
    if (req.method === "GET" && path === "/auth/providers") {
      return handleProviders(req);
    }
    if (req.method === "POST" && path === "/auth/challenge") {
      return handleChallenge(req);
    }
    if (req.method === "POST" && path === "/auth/login") {
      return handleLogin(req);
    }
    if (req.method === "GET" && path === "/auth/session") {
      return handleSession(req);
    }
    if (req.method === "POST" && path === "/auth/logout") {
      return handleLogout(req);
    }
    if (req.method === "GET" && path === "/me/profile") {
      return handleMyProfile(req);
    }
    if (req.method === "POST" && path === "/me/profile") {
      return handleProfileSave(req);
    }
    if (req.method === "GET" && path === "/me/identities") {
      return handleMyIdentities(req);
    }
    if (req.method === "GET" && path === "/public/featured") {
      return handleFeatured(req);
    }
    if (req.method === "GET" && path === "/public/campaigns") {
      return handlePublicCampaigns(req);
    }
    if (req.method === "GET" && path === "/campaigns") {
      return handlePublicCampaigns(req);
    }
    if (req.method === "POST" &&
      (path === "/campaigns" || path === "/campaigns/sync")) {
      return handleCampaignUpsert(req);
    }
    if (req.method === "POST" && path === "/campaigns/complete") {
      return handleCampaignComplete(req);
    }
    if (req.method === "POST" && path === "/campaigns/status") {
      return handleCampaignStatus(req);
    }
    if (req.method === "GET" && path === "/campaigns/digital-delivery") {
      return handleDigitalDeliverySellerStatus(req);
    }
    if (req.method === "POST" && path === "/campaigns/digital-delivery") {
      return handleDigitalDeliverySave(req);
    }
    if (req.method === "POST" && path === "/campaigns/digital-delivery/release") {
      return handleDigitalDeliveryRelease(req);
    }
    if (req.method === "POST" && path === "/me/encryption-key") {
      return handleEncryptionKey(req);
    }
    if (req.method === "GET" && path === "/me/orders") {
      return handleMyOrders(req);
    }
    if (req.method === "GET" && path === "/seller/orders") {
      return handleSellerOrders(req);
    }
    if (req.method === "GET" && path === "/me/roles") {
      return handleMyRoles(req);
    }
    if (req.method === "POST" && path === "/orders") {
      return handleOrderCreate(req);
    }
    if (req.method === "POST" && path === "/orders/received") {
      return handleOrderReceived(req);
    }
    if (req.method === "GET" && path === "/orders/messages") {
      return handleOrderMessagesList(req);
    }
    if (req.method === "POST" && path === "/orders/messages") {
      return handleOrderMessageCreate(req);
    }
    if (req.method === "POST" && path === "/orders/messages/block") {
      return handleOrderMessageBlock(req);
    }
    if (req.method === "POST" && path === "/orders/messages/report") {
      return handleOrderMessageReport(req);
    }
    if (req.method === "GET" && path === "/orders/digital-delivery") {
      return handleOrderDigitalDelivery(req);
    }
    if (req.method === "POST" && path === "/survey") {
      return handleSurveySubmit(req);
    }
    if (req.method === "GET" && path === "/survey") {
      return handleSurveyRead(req);
    }
    if (req.method === "POST" && path === "/pickup/verify") {
      return handlePickupVerify(req);
    }
    if (req.method === "POST" && path === "/tracking") {
      return handleTrackingSave(req);
    }
    if (req.method === "GET" && path === "/tracking") {
      return handleTrackingRead(req);
    }
    if (req.method === "POST" && path === "/disputes") {
      return handleDisputeOpen(req);
    }
    if (req.method === "POST" && path === "/disputes/resolve") {
      return handleDisputeResolve(req);
    }
    if (req.method === "POST" && path === "/arbiter/evidence") {
      return handleArbiterEvidence(req);
    }
    if (req.method === "GET" && path === "/notifications") {
      return handleNotifications(req);
    }
    if (req.method === "POST" && path === "/notifications/read") {
      return handleNotificationsRead(req);
    }
    if (req.method === "GET" && path === "/tickets") {
      return handleTicketsList(req);
    }
    if (req.method === "POST" && path === "/tickets") {
      return handleTicketCreate(req);
    }
    if (req.method === "POST" && path === "/tickets/reply") {
      return handleTicketReply(req);
    }
    if (req.method === "GET" && path === "/owner/summary") {
      return handleOwnerSummary(req);
    }
    if (req.method === "GET" && path === "/owner/campaigns") {
      return handleOwnerCampaigns(req);
    }

    const comments = path.match(/^\/campaigns\/(\d+)\/comments$/);
    if (req.method === "GET" && comments) {
      return handleCommentsList(req, Number(comments[1]));
    }
    if (req.method === "POST" && comments) {
      return handleCommentCreate(req, Number(comments[1]));
    }
    const sellerKey = path.match(/^\/public\/campaigns\/(\d+)\/seller-key$/);
    if (req.method === "GET" && sellerKey) {
      return handleSellerKey(req, Number(sellerKey[1]));
    }
    const aggregate = path.match(/^\/public\/aggregate\/(\d+)$/);
    if (req.method === "GET" && aggregate) {
      return handleAggregate(req, Number(aggregate[1]));
    }
    const ticketMessages = path.match(
      /^\/tickets\/([0-9a-fA-F-]{36})\/messages$/,
    );
    if (req.method === "GET" && ticketMessages) {
      return handleTicketMessages(req, ticketMessages[1]);
    }

    const linkStart = path.match(/^\/auth\/oauth\/(google|x|discord|youtube)\/link-start$/);
    if (req.method === "POST" && linkStart) {
      return handleLinkStart(req, linkStart[1] as Provider);
    }
    const callback = path.match(/^\/auth\/oauth\/(google|x|discord|youtube)\/callback$/);
    if (req.method === "GET" && callback) {
      return handleCallback(req, callback[1] as Provider);
    }
    const unlink = path.match(/^\/me\/identities\/(google|x|discord|youtube)$/);
    if (req.method === "DELETE" && unlink) {
      return handleUnlink(req, unlink[1] as Provider);
    }
    const publicIdentity = path.match(/^\/public\/campaigns\/(\d+)\/identity$/);
    if (req.method === "GET" && publicIdentity) {
      return handlePublicIdentity(req, Number(publicIdentity[1]));
    }
    const officialSubmit = path.match(/^\/campaigns\/(\d+)\/official-link$/);
    if (req.method === "POST" && officialSubmit) {
      return handleOfficialLinkSubmit(req, Number(officialSubmit[1]));
    }
    const officialReview = path.match(
      /^\/campaigns\/(\d+)\/official-link\/review$/,
    );
    if (req.method === "POST" && officialReview) {
      return handleOfficialLinkReview(req, Number(officialReview[1]));
    }

    return fail(req, 404, "Not found.");
  } catch {
    return fail(req, 500, "Vavia backend request failed.");
  }
});
