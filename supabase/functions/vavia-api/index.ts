// Vavia API on Supabase Edge Functions.
//
// The Stellar wallet is the account. Google, X, Discord, and YouTube are
// identity links only and never grant fund authority. Provider secrets and
// the session secret live in Supabase Edge Function secrets, never in GitHub.
//
// This function has verify_jwt = false because OAuth callbacks and wallet
// challenge/login cannot send a Supabase Auth JWT. It does its own auth:
// one-time wallet challenges, HMAC wallet sessions, and one-time OAuth state.

import { createClient } from "jsr:@supabase/supabase-js@2";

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
      "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
  if (allowedOrigins().has(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

function json(req: Request, status: number, body: Json): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders(req),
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

async function hmacKey(): Promise<CryptoKey> {
  const secret = env("VAVIA_SESSION_SECRET");
  if (secret.length < 32) {
    throw new Error("VAVIA_SESSION_SECRET must be at least 32 characters");
  }
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

async function issueSession(userId: string, wallet: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const payload = base64Url(encoder.encode(JSON.stringify({
    sub: userId,
    wallet,
    iat: now,
    exp: now + 12 * 60 * 60,
    jti: randomToken(16),
  })));
  const signature = new Uint8Array(
    await crypto.subtle.sign("HMAC", await hmacKey(), encoder.encode(payload)),
  );
  return `${payload}.${base64Url(signature)}`;
}

type Session = { userId: string; wallet: string };

async function requireSession(req: Request): Promise<Session | null> {
  const header = req.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra) return null;

  let valid = false;
  try {
    valid = await crypto.subtle.verify(
      "HMAC",
      await hmacKey(),
      base64UrlDecode(signature),
      encoder.encode(payload),
    );
  } catch {
    return null;
  }
  if (!valid) return null;

  try {
    const claims = JSON.parse(decoder.decode(base64UrlDecode(payload))) as Json;
    const now = Math.floor(Date.now() / 1000);
    if (
      typeof claims.sub !== "string" ||
      typeof claims.wallet !== "string" ||
      typeof claims.exp !== "number" ||
      claims.exp <= now
    ) return null;

    const { data, error } = await db
      .from("users")
      .select("id, stellar_address")
      .eq("id", claims.sub)
      .eq("stellar_address", claims.wallet)
      .maybeSingle();
    if (error || !data) return null;
    return { userId: data.id, wallet: data.stellar_address };
  } catch {
    return null;
  }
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
  return json(req, 200, {
    token: await issueSession(user.id, user.stellar_address),
    address: user.stellar_address,
    wallet_required_for_funds: true,
  });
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
  if (!data) return fail(req, 404, "Campaign not found.");
  return json(req, 200, {
    campaign_id: data.campaign_id,
    seller: data.seller_address,
    seller_identities: data.seller_identities ?? [],
    identity_verified: Boolean(data.identity_verified),
    official_link_provider: data.official_link_provider,
    official_link_url: data.official_link_url,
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
    if (req.method === "GET" && path === "/me/identities") {
      return handleMyIdentities(req);
    }
    if (req.method === "GET" && path === "/public/featured") {
      // Campaign write/read endpoints are a separate migration step. Returning
      // null is honest and lets the site show backend-ready without inventing
      // a campaign. Identity and wallet auth below are live once deployed.
      return json(req, 200, { campaign: null, backend: "supabase" });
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

    return json(req, 501, {
      error: "This Vavia endpoint has not been migrated to Supabase Edge Functions yet.",
      backend: "supabase",
      path,
    });
  } catch {
    return fail(req, 500, "Vavia backend request failed.");
  }
});
