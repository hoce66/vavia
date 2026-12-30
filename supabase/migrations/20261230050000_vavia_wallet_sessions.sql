-- Remember-me wallet sessions. Only the SHA-256 hash of the session
-- token is stored, so a database leak does not hand out live sessions.
create table if not exists public.wallet_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  token_hash bytea not null unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz
);
create index if not exists wallet_sessions_user_idx
  on public.wallet_sessions(user_id, expires_at);
alter table public.wallet_sessions enable row level security;
revoke all on public.wallet_sessions from public, anon, authenticated;
