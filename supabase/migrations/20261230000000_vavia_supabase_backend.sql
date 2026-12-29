-- Vavia on Supabase only.
-- Funds and campaign rules stay in the Stellar contract. This database holds
-- off-chain metadata and private ciphertext. Edge Functions use the secret
-- key, so every function query must also scope by the wallet session; RLS
-- below protects direct Data API access with anon/authenticated keys.

create extension if not exists pgcrypto;
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

do $$
begin
  if not exists (select 1 from pg_type where typname = 'vavia_role') then
    create type public.vavia_role as enum
      ('buyer','seller','supplier','arbiter','owner','support','agent');
  end if;
  if not exists (select 1 from pg_type where typname = 'ticket_status') then
    create type public.ticket_status as enum
      ('open','waiting_buyer','waiting_seller','escalated','resolved','closed');
  end if;
  if not exists (select 1 from pg_type where typname = 'notification_kind') then
    create type public.notification_kind as enum
      ('campaign_funded','campaign_failed','production_released','shipped',
       'delivered','dispute_opened','dispute_resolved','refund_ready','support_reply');
  end if;
end
$$;

create table if not exists public.users (
  id uuid primary key default gen_random_uuid(),
  auth_user_id uuid unique references auth.users(id) on delete set null,
  stellar_address text unique not null check (stellar_address ~ '^G[A-Z2-7]{55}$'),
  display_name text,
  encryption_public_key bytea check (
    encryption_public_key is null or octet_length(encryption_public_key) = 32
  ),
  encryption_fingerprint text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.users add column if not exists auth_user_id uuid;
alter table public.users add column if not exists updated_at timestamptz not null default now();
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'users_auth_user_id_fkey'
      and conrelid = 'public.users'::regclass
  ) then
    alter table public.users
      add constraint users_auth_user_id_fkey
      foreign key (auth_user_id) references auth.users(id) on delete set null;
  end if;
end
$$;
create unique index if not exists users_auth_user_id_key
  on public.users(auth_user_id) where auth_user_id is not null;

-- A social account is identity evidence only. It never grants fund authority.
-- Only X and YouTube count toward the creator badge; Google and Discord are
-- account/contact identity. One provider account can bind to one wallet user.
create table if not exists public.social_identities (
  provider text not null check (provider in ('google','x','discord','youtube')),
  provider_user_id text not null,
  user_id uuid not null references public.users(id) on delete cascade,
  handle text,
  display_name text,
  avatar_url text,
  profile_url text,
  verified_at timestamptz,
  linked_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (provider, provider_user_id),
  unique (provider, user_id)
);
alter table public.social_identities add column if not exists profile_url text;
alter table public.social_identities add column if not exists verified_at timestamptz;
alter table public.social_identities add column if not exists updated_at timestamptz not null default now();
do $$
declare
  c record;
begin
  for c in
    select conname
    from pg_constraint
    where conrelid = 'public.social_identities'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%provider%'
  loop
    execute format('alter table public.social_identities drop constraint %I', c.conname);
  end loop;
  alter table public.social_identities
    add constraint social_identities_provider_check
    check (provider in ('google','x','discord','youtube'));
end
$$;

create table if not exists public.campaign_metadata (
  campaign_id bigint primary key,
  contract_id text not null,
  seller_id uuid not null references public.users(id),
  supplier_id uuid references public.users(id),
  arbiter_id uuid not null references public.users(id),
  title text not null,
  description text not null default '',
  image_url text,
  image_urls_json jsonb not null default '[]'::jsonb,
  terms_hash bytea not null check (octet_length(terms_hash) = 32),
  soft_units int,
  soft_funds_stroops bigint,
  hard_units int,
  hard_funds_stroops bigint,
  deadline timestamptz,
  ships_by text,
  phase text not null default 'open',
  variants_json jsonb not null default '[]'::jsonb,
  product_kind text not null default 'physical'
    check (product_kind in ('physical','digital')),
  shipping_enabled boolean not null default true,
  shipping_zones_json jsonb not null default '[]'::jsonb,
  raised_stroops bigint not null default 0,
  units int not null default 0,
  buyers int not null default 0,
  fee_paid_stroops bigint not null default 0,
  production_paid_stroops bigint not null default 0,
  final_paid_stroops bigint not null default 0,
  refunded_stroops bigint not null default 0,
  review_days int not null default 7,
  official_link_provider text
    check (official_link_provider is null or official_link_provider in ('x','youtube')),
  official_link_url text,
  official_link_status text not null default 'not_submitted'
    check (official_link_status in ('not_submitted','pending','confirmed','rejected')),
  official_link_checked_at timestamptz,
  official_link_checked_by uuid references public.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.campaign_metadata add column if not exists product_kind text not null default 'physical';
alter table public.campaign_metadata add column if not exists shipping_enabled boolean not null default true;
alter table public.campaign_metadata add column if not exists shipping_zones_json jsonb not null default '[]'::jsonb;
alter table public.campaign_metadata add column if not exists raised_stroops bigint not null default 0;
alter table public.campaign_metadata add column if not exists units int not null default 0;
alter table public.campaign_metadata add column if not exists buyers int not null default 0;
alter table public.campaign_metadata add column if not exists fee_paid_stroops bigint not null default 0;
alter table public.campaign_metadata add column if not exists production_paid_stroops bigint not null default 0;
alter table public.campaign_metadata add column if not exists final_paid_stroops bigint not null default 0;
alter table public.campaign_metadata add column if not exists refunded_stroops bigint not null default 0;
alter table public.campaign_metadata add column if not exists official_link_provider text;
alter table public.campaign_metadata add column if not exists official_link_checked_by uuid references public.users(id);

create table if not exists public.role_memberships (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  role public.vavia_role not null,
  campaign_id bigint references public.campaign_metadata(campaign_id) on delete cascade,
  granted_by uuid references public.users(id),
  created_at timestamptz not null default now(),
  unique nulls not distinct (user_id, role, campaign_id)
);

create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  campaign_id bigint not null references public.campaign_metadata(campaign_id),
  buyer_id uuid not null references public.users(id),
  variant_id int not null check (variant_id between 0 and 7),
  qty int not null check (qty > 0),
  amount_stroops bigint not null check (amount_stroops > 0),
  shipping_zone text,
  shipping_stroops bigint not null default 0 check (shipping_stroops >= 0),
  receipt_code text unique not null,
  status text not null default 'joined',
  received_at timestamptz,
  dispute_deadline timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (campaign_id, buyer_id, variant_id)
);
alter table public.orders add column if not exists shipping_zone text;
alter table public.orders add column if not exists shipping_stroops bigint not null default 0;
alter table public.orders add column if not exists status text not null default 'joined';
alter table public.orders add column if not exists updated_at timestamptz not null default now();

-- Buyer browser encrypts the address for the seller. The database, owner,
-- support, supplier, arbiter, and agent only ever see ciphertext here.
create table if not exists public.encrypted_surveys (
  order_id uuid primary key references public.orders(id) on delete cascade,
  ciphertext bytea not null,
  nonce bytea not null,
  ephemeral_public_key bytea not null check (octet_length(ephemeral_public_key) = 32),
  seller_key_fingerprint text not null,
  mode text not null check (mode in ('delivery','pickup')),
  pickup_hash bytea check (pickup_hash is null or octet_length(pickup_hash) = 32),
  survey_hash bytea not null check (octet_length(survey_hash) = 32),
  delete_after timestamptz not null,
  created_at timestamptz not null default now()
);

create table if not exists public.disputes (
  order_id uuid primary key references public.orders(id) on delete cascade,
  campaign_id bigint not null references public.campaign_metadata(campaign_id),
  opened_by uuid not null references public.users(id),
  status text not null check (status in ('open','resolved')),
  opened_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolution_tx_hash text
);

create table if not exists public.aggregate_proofs (
  campaign_id bigint primary key references public.campaign_metadata(campaign_id),
  buyers int not null,
  units int not null,
  volume_stroops bigint not null,
  tx_hashes text[] not null default '{}',
  completed_at timestamptz not null default now(),
  aggregate_hash bytea not null check (octet_length(aggregate_hash) = 32)
);

create table if not exists public.private_tracking (
  order_id uuid primary key references public.orders(id) on delete cascade,
  carrier text not null,
  tracking_ciphertext bytea not null,
  tracking_nonce bytea not null,
  wrapped_data_key bytea not null,
  key_id text not null,
  tracking_url text check (tracking_url is null or tracking_url ~ '^https://'),
  shipment_hash bytea not null check (octet_length(shipment_hash) = 32),
  shipped_at timestamptz not null default now(),
  delivered_at timestamptz,
  delete_after timestamptz
);
alter table public.private_tracking add column if not exists delete_after timestamptz;

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  campaign_id bigint references public.campaign_metadata(campaign_id),
  kind public.notification_kind not null,
  title text not null,
  body text not null,
  read_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.support_tickets (
  id uuid primary key default gen_random_uuid(),
  opener_id uuid not null references public.users(id),
  campaign_id bigint references public.campaign_metadata(campaign_id),
  order_id uuid references public.orders(id),
  subject text not null,
  status public.ticket_status not null default 'open',
  assigned_support_id uuid references public.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.support_messages (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references public.support_tickets(id) on delete cascade,
  author_id uuid not null references public.users(id),
  author_role public.vavia_role not null,
  body text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.audit_log (
  id bigint generated always as identity primary key,
  actor_id uuid references public.users(id),
  actor_role public.vavia_role,
  action text not null,
  campaign_id bigint,
  order_id uuid,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- Server-only auth state. No Data API grants are given on the private schema.
create table if not exists private.wallet_challenges (
  address text primary key check (address ~ '^G[A-Z2-7]{55}$'),
  message text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table if not exists private.oauth_states (
  state_hash bytea primary key check (octet_length(state_hash) = 32),
  provider text not null check (provider in ('google','x','discord','youtube')),
  user_id uuid not null references public.users(id) on delete cascade,
  wallet_address text not null,
  verifier_ciphertext text,
  return_to text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table if not exists private.rate_limits (
  bucket text not null,
  key_hash bytea not null,
  window_start timestamptz not null,
  hits int not null default 0,
  primary key (bucket, key_hash, window_start)
);

create index if not exists campaign_seller_idx on public.campaign_metadata(seller_id, created_at desc);
create index if not exists campaign_phase_idx on public.campaign_metadata(phase, deadline);
create index if not exists orders_campaign_idx on public.orders(campaign_id);
create index if not exists orders_buyer_idx on public.orders(buyer_id, created_at desc);
create index if not exists notifications_user_unread_idx
  on public.notifications(user_id, created_at desc) where read_at is null;
create index if not exists support_tickets_status_idx
  on public.support_tickets(status, updated_at desc);
create index if not exists audit_campaign_idx on public.audit_log(campaign_id, created_at desc);
create index if not exists social_user_idx on public.social_identities(user_id, provider);

create or replace function private.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end
$$;

do $$
declare
  t text;
begin
  foreach t in array array[
    'users','social_identities','campaign_metadata','orders',
    'support_tickets'
  ]
  loop
    execute format('drop trigger if exists touch_updated_at on public.%I', t);
    execute format(
      'create trigger touch_updated_at before update on public.%I
       for each row execute function private.touch_updated_at()', t
    );
  end loop;
end
$$;

-- RLS helpers. These are security definer so policies do not recurse through
-- the same tables they protect. They expose only booleans / the caller's id.
create or replace function private.current_vavia_user_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select id from public.users where auth_user_id = auth.uid()
$$;

create or replace function private.has_vavia_role(
  wanted public.vavia_role,
  wanted_campaign bigint default null
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.role_memberships rm
    join public.users u on u.id = rm.user_id
    where u.auth_user_id = auth.uid()
      and rm.role = wanted
      and (rm.campaign_id is null or rm.campaign_id = wanted_campaign)
  )
$$;

create or replace function private.is_campaign_seller(wanted_campaign bigint)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.campaign_metadata c
    join public.users u on u.id = c.seller_id
    where c.campaign_id = wanted_campaign
      and u.auth_user_id = auth.uid()
  )
$$;

create or replace function private.is_order_buyer(wanted_order uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.orders o
    join public.users u on u.id = o.buyer_id
    where o.id = wanted_order
      and u.auth_user_id = auth.uid()
  )
$$;

create or replace function private.is_order_seller(wanted_order uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.orders o
    join public.campaign_metadata c on c.campaign_id = o.campaign_id
    join public.users u on u.id = c.seller_id
    where o.id = wanted_order
      and u.auth_user_id = auth.uid()
  )
$$;

revoke all on function private.current_vavia_user_id() from public, anon;
revoke all on function private.has_vavia_role(public.vavia_role, bigint) from public, anon;
revoke all on function private.is_campaign_seller(bigint) from public, anon;
revoke all on function private.is_order_buyer(uuid) from public, anon;
revoke all on function private.is_order_seller(uuid) from public, anon;
grant execute on function private.current_vavia_user_id() to authenticated;
grant execute on function private.has_vavia_role(public.vavia_role, bigint) to authenticated;
grant execute on function private.is_campaign_seller(bigint) to authenticated;
grant execute on function private.is_order_buyer(uuid) to authenticated;
grant execute on function private.is_order_seller(uuid) to authenticated;

-- Enable RLS everywhere, including tables with no client policy at all.
do $$
declare
  t text;
begin
  foreach t in array array[
    'users','social_identities','role_memberships','campaign_metadata',
    'orders','encrypted_surveys','disputes','aggregate_proofs',
    'private_tracking','notifications','support_tickets',
    'support_messages','audit_log'
  ]
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
  end loop;
end
$$;
alter table private.wallet_challenges enable row level security;
alter table private.oauth_states enable row level security;
alter table private.rate_limits enable row level security;
revoke all on all tables in schema private from public, anon, authenticated;

-- Public campaign metadata and anonymous aggregate proof are readable.
-- Private order, survey, tracking, ticket, and identity rows are not.
grant select on public.campaign_metadata to anon, authenticated;
grant select on public.aggregate_proofs to anon, authenticated;
grant select on public.users to authenticated;
grant update (display_name, encryption_public_key, encryption_fingerprint)
  on public.users to authenticated;
grant select on public.social_identities to authenticated;
grant select on public.role_memberships to authenticated;
-- Campaign writes go through Edge Functions after on-chain verification.
-- Direct client writes could otherwise fake counters or official-link status.
grant select on public.orders to authenticated;
grant select on public.encrypted_surveys to authenticated;
grant select on public.private_tracking to authenticated;
grant select on public.disputes to authenticated;
grant select on public.notifications to authenticated;
grant update (read_at) on public.notifications to authenticated;
grant select on public.support_tickets to authenticated;
grant select on public.support_messages to authenticated;

drop policy if exists campaign_public_read on public.campaign_metadata;
create policy campaign_public_read on public.campaign_metadata
  for select to anon, authenticated using (true);

drop policy if exists aggregate_public_read on public.aggregate_proofs;
create policy aggregate_public_read on public.aggregate_proofs
  for select to anon, authenticated using (true);

drop policy if exists users_own_read on public.users;
create policy users_own_read on public.users
  for select to authenticated
  using (id = private.current_vavia_user_id());

drop policy if exists users_own_update on public.users;
create policy users_own_update on public.users
  for update to authenticated
  using (id = private.current_vavia_user_id())
  with check (id = private.current_vavia_user_id());

drop policy if exists identities_own_read on public.social_identities;
create policy identities_own_read on public.social_identities
  for select to authenticated
  using (user_id = private.current_vavia_user_id());

drop policy if exists memberships_own_read on public.role_memberships;
create policy memberships_own_read on public.role_memberships
  for select to authenticated
  using (user_id = private.current_vavia_user_id());

drop policy if exists orders_participant_read on public.orders;
create policy orders_participant_read on public.orders
  for select to authenticated
  using (
    buyer_id = private.current_vavia_user_id()
    or private.is_campaign_seller(campaign_id)
  );

-- Survey ciphertext is seller-only. Owner, support, supplier, arbiter, agent,
-- and buyer get no direct row access.
drop policy if exists surveys_seller_read on public.encrypted_surveys;
create policy surveys_seller_read on public.encrypted_surveys
  for select to authenticated
  using (private.is_order_seller(order_id));

drop policy if exists tracking_buyer_seller_read on public.private_tracking;
create policy tracking_buyer_seller_read on public.private_tracking
  for select to authenticated
  using (
    private.is_order_buyer(order_id)
    or private.is_order_seller(order_id)
  );

drop policy if exists disputes_participant_read on public.disputes;
create policy disputes_participant_read on public.disputes
  for select to authenticated
  using (
    private.is_order_buyer(order_id)
    or private.is_order_seller(order_id)
    or private.has_vavia_role('arbiter', campaign_id)
  );

drop policy if exists notifications_own_read on public.notifications;
create policy notifications_own_read on public.notifications
  for select to authenticated
  using (user_id = private.current_vavia_user_id());

drop policy if exists notifications_own_update on public.notifications;
create policy notifications_own_update on public.notifications
  for update to authenticated
  using (user_id = private.current_vavia_user_id())
  with check (user_id = private.current_vavia_user_id());

drop policy if exists tickets_opener_support_read on public.support_tickets;
create policy tickets_opener_support_read on public.support_tickets
  for select to authenticated
  using (
    opener_id = private.current_vavia_user_id()
    or private.has_vavia_role('support')
    or private.has_vavia_role('owner')
  );

drop policy if exists ticket_messages_participant_read on public.support_messages;
create policy ticket_messages_participant_read on public.support_messages
  for select to authenticated
  using (
    exists (
      select 1 from public.support_tickets t
      where t.id = ticket_id
        and (
          t.opener_id = private.current_vavia_user_id()
          or private.has_vavia_role('support')
          or private.has_vavia_role('owner')
        )
    )
  );

-- Safe public badge projection. The underlying identity table stays private.
-- identity_verified requires both OAuth control of X/YouTube and a confirmed
-- official bio/post link. A seller cannot self-confirm that link.
create or replace view public.campaign_identity_badges
with (security_barrier = true) as
select
  c.campaign_id,
  seller.stellar_address as seller_address,
  c.official_link_provider,
  c.official_link_url,
  c.official_link_status,
  c.official_link_checked_at,
  coalesce(
    jsonb_agg(
      jsonb_build_object(
        'provider', si.provider,
        'handle', si.handle,
        'display_name', si.display_name,
        'avatar_url', si.avatar_url,
        'profile_url', si.profile_url,
        'verified_at', si.verified_at
      )
      order by si.provider
    ) filter (where si.provider is not null),
    '[]'::jsonb
  ) as seller_identities,
  (
    c.official_link_status = 'confirmed'
    and exists (
      select 1
      from public.social_identities proof
      where proof.user_id = c.seller_id
        and proof.provider = c.official_link_provider
        and proof.provider in ('x','youtube')
        and proof.verified_at is not null
    )
  ) as identity_verified
from public.campaign_metadata c
join public.users seller on seller.id = c.seller_id
left join public.social_identities si on si.user_id = c.seller_id
group by
  c.campaign_id, seller.stellar_address, c.official_link_provider,
  c.official_link_url, c.official_link_status, c.official_link_checked_at,
  c.seller_id;

revoke all on public.campaign_identity_badges from public;
grant select on public.campaign_identity_badges to anon, authenticated;

-- Atomic server-only helpers called by Edge Functions with the secret key.
-- The private schema is not exposed to PostgREST, so writes go through these
-- narrowly scoped functions instead of direct private-table access.
create or replace function public.vavia_store_wallet_challenge(
  wanted_address text,
  wanted_message text,
  wanted_expires_at timestamptz
)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into private.wallet_challenges(address, message, expires_at)
  values (wanted_address, wanted_message, wanted_expires_at)
  on conflict (address) do update
  set message = excluded.message,
      expires_at = excluded.expires_at,
      created_at = now()
$$;

create or replace function public.vavia_store_oauth_state(
  wanted_state_hash bytea,
  wanted_provider text,
  wanted_user_id uuid,
  wanted_wallet_address text,
  wanted_verifier_ciphertext text,
  wanted_return_to text,
  wanted_expires_at timestamptz
)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into private.oauth_states(
    state_hash, provider, user_id, wallet_address,
    verifier_ciphertext, return_to, expires_at
  )
  values (
    wanted_state_hash, wanted_provider, wanted_user_id,
    wanted_wallet_address, wanted_verifier_ciphertext,
    wanted_return_to, wanted_expires_at
  )
$$;

create or replace function public.vavia_consume_wallet_challenge(wanted_address text)
returns table(message text, expires_at timestamptz)
language sql
security definer
set search_path = ''
as $$
  delete from private.wallet_challenges
  where address = wanted_address
  returning message, expires_at
$$;

create or replace function public.vavia_consume_oauth_state(wanted_state_hash bytea)
returns table(
  provider text,
  user_id uuid,
  wallet_address text,
  verifier_ciphertext text,
  return_to text,
  expires_at timestamptz
)
language sql
security definer
set search_path = ''
as $$
  delete from private.oauth_states
  where state_hash = wanted_state_hash
  returning provider, user_id, wallet_address, verifier_ciphertext,
            return_to, expires_at
$$;

create or replace function public.vavia_rate_limit(
  wanted_bucket text,
  wanted_key_hash bytea,
  wanted_limit int,
  wanted_window_seconds int
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  bucket_start timestamptz;
  current_hits int;
begin
  bucket_start := to_timestamp(
    floor(extract(epoch from now()) / wanted_window_seconds)
    * wanted_window_seconds
  );
  insert into private.rate_limits(bucket, key_hash, window_start, hits)
  values (wanted_bucket, wanted_key_hash, bucket_start, 1)
  on conflict (bucket, key_hash, window_start)
  do update set hits = private.rate_limits.hits + 1
  returning hits into current_hits;

  delete from private.rate_limits
  where window_start < now() - interval '1 day';

  return current_hits <= wanted_limit;
end
$$;

create or replace function public.vavia_delete_expired_private_data()
returns table(surveys_deleted bigint, tracking_deleted bigint)
language plpgsql
security definer
set search_path = ''
as $$
declare
  survey_count bigint;
  tracking_count bigint;
begin
  delete from public.private_tracking t
  using public.encrypted_surveys s
  where t.order_id = s.order_id
    and coalesce(t.delete_after, s.delete_after) <= now()
    and not exists (
      select 1 from public.disputes d
      where d.order_id = t.order_id and d.status = 'open'
    );
  get diagnostics tracking_count = row_count;

  delete from public.encrypted_surveys s
  where s.delete_after <= now()
    and not exists (
      select 1 from public.disputes d
      where d.order_id = s.order_id and d.status = 'open'
    );
  get diagnostics survey_count = row_count;

  return query select survey_count, tracking_count;
end
$$;

revoke all on function public.vavia_store_wallet_challenge(text, text, timestamptz)
  from public, anon, authenticated;
revoke all on function public.vavia_store_oauth_state(bytea, text, uuid, text, text, text, timestamptz)
  from public, anon, authenticated;
revoke all on function public.vavia_consume_wallet_challenge(text)
  from public, anon, authenticated;
revoke all on function public.vavia_consume_oauth_state(bytea)
  from public, anon, authenticated;
revoke all on function public.vavia_rate_limit(text, bytea, int, int)
  from public, anon, authenticated;
revoke all on function public.vavia_delete_expired_private_data()
  from public, anon, authenticated;
grant execute on function public.vavia_store_wallet_challenge(text, text, timestamptz) to service_role;
grant execute on function public.vavia_store_oauth_state(bytea, text, uuid, text, text, text, timestamptz) to service_role;
grant execute on function public.vavia_consume_wallet_challenge(text) to service_role;
grant execute on function public.vavia_consume_oauth_state(bytea) to service_role;
grant execute on function public.vavia_rate_limit(text, bytea, int, int) to service_role;
grant execute on function public.vavia_delete_expired_private_data() to service_role;
