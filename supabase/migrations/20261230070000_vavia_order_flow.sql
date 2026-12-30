-- Order flow hardening: creator fulfillment status, verified-order-only
-- delivery surfaces, per-order chat, and encrypted digital delivery.
--
-- Unverified order rows are display-cache leftovers that never matched a
-- locked on-chain contribution. They are removed with their dependent
-- rows so they cannot unlock addresses, tracking, chat, or delivery, and
-- cannot inflate counters. Notifications carry no order reference, so
-- there is nothing order-scoped to remove there.

alter table public.campaign_metadata
  add column if not exists fulfillment_status text not null default 'open';

do $$
begin
  alter table public.campaign_metadata
    add constraint campaign_metadata_fulfillment_status_check
    check (fulfillment_status in (
      'open', 'minimum_reached', 'in_production', 'ready_to_ship',
      'ready_for_pickup', 'digital_ready', 'shipped', 'delivered',
      'completed', 'refunded', 'disputed', 'cancelled', 'failed'
    ));
exception
  when duplicate_object then null;
end
$$;

-- Explicit dependent cleanup first. encrypted_surveys, disputes, and
-- private_tracking cascade from orders in the base schema, but deleting
-- them here keeps the cleanup correct even if a live FK was altered.
-- support_tickets.order_id has no cascade, so fake-order tickets (and
-- their messages, which cascade from tickets) go before the orders.
delete from public.encrypted_surveys
  where order_id in (
    select id from public.orders where not on_chain_verified
  );
delete from public.private_tracking
  where order_id in (
    select id from public.orders where not on_chain_verified
  );
delete from public.disputes
  where order_id in (
    select id from public.orders where not on_chain_verified
  );
delete from public.support_tickets
  where order_id in (
    select id from public.orders where not on_chain_verified
  );
delete from public.orders where not on_chain_verified;

create table if not exists public.order_messages (
  id uuid primary key default gen_random_uuid(),
  campaign_id bigint not null
    references public.campaign_metadata(campaign_id) on delete cascade,
  order_id uuid not null references public.orders(id) on delete cascade,
  sender_id uuid not null references public.users(id) on delete cascade,
  sender_role text not null check (sender_role in ('buyer', 'seller')),
  body text not null check (char_length(btrim(body)) between 1 and 1000),
  created_at timestamptz not null default now()
);

create table if not exists public.order_message_reports (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null
    references public.order_messages(id) on delete cascade,
  reporter_id uuid not null references public.users(id) on delete cascade,
  reason text not null check (char_length(btrim(reason)) between 1 and 500),
  created_at timestamptz not null default now(),
  unique (message_id, reporter_id)
);

create table if not exists public.order_message_blocks (
  order_id uuid not null references public.orders(id) on delete cascade,
  blocker_id uuid not null references public.users(id) on delete cascade,
  blocked_id uuid not null references public.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (order_id, blocker_id),
  check (blocker_id <> blocked_id)
);

-- Secret and code plaintext never lands in the database. The Edge
-- Function encrypts with the server data key (AES-GCM) and only the
-- owning verified buyer receives a decrypted value after release.
create table if not exists public.digital_deliveries (
  campaign_id bigint primary key
    references public.campaign_metadata(campaign_id) on delete cascade,
  method text not null check (method in ('link', 'instructions', 'unique_code')),
  title text not null check (char_length(btrim(title)) between 1 and 200),
  instructions text not null default ''
    check (char_length(instructions) <= 4000),
  secret_ciphertext bytea,
  secret_nonce bytea,
  released_at timestamptz,
  updated_at timestamptz not null default now(),
  check (
    (secret_ciphertext is null and secret_nonce is null)
    or (secret_ciphertext is not null and secret_nonce is not null)
  )
);

create table if not exists public.digital_codes (
  id uuid primary key default gen_random_uuid(),
  campaign_id bigint not null
    references public.campaign_metadata(campaign_id) on delete cascade,
  code_ciphertext bytea not null,
  code_nonce bytea not null,
  -- Unique so one order holds at most one code. Cascade on order delete
  -- so a code a buyer may already have seen is never recycled.
  assigned_order_id uuid unique
    references public.orders(id) on delete cascade,
  created_at timestamptz not null default now()
);

create index if not exists orders_verified_campaign_idx
  on public.orders (campaign_id) where on_chain_verified;
create index if not exists order_messages_order_created_idx
  on public.order_messages (order_id, created_at);
create index if not exists order_messages_sender_order_created_idx
  on public.order_messages (sender_id, order_id, created_at desc);
create index if not exists order_message_reports_message_idx
  on public.order_message_reports (message_id);
create index if not exists order_message_blocks_blocked_idx
  on public.order_message_blocks (blocked_id);
create index if not exists digital_codes_campaign_unassigned_idx
  on public.digital_codes (campaign_id, created_at)
  where assigned_order_id is null;

-- Edge Function service role only: RLS on, no client policies, no
-- Data API grants for anon or authenticated.
do $$
declare
  t text;
begin
  foreach t in array array[
    'order_messages', 'order_message_reports', 'order_message_blocks',
    'digital_deliveries', 'digital_codes'
  ]
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format(
      'revoke all on table public.%I from public, anon, authenticated', t
    );
  end loop;
end
$$;

do $$
begin
  if exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'private' and p.proname = 'touch_updated_at'
  ) then
    drop trigger if exists touch_updated_at on public.digital_deliveries;
    create trigger touch_updated_at before update on public.digital_deliveries
      for each row execute function private.touch_updated_at();
  end if;
end
$$;

comment on column public.campaign_metadata.fulfillment_status is
  'Creator-set fulfillment status. The API derives the public value from contract phase, this column, and verified-order minimums; terminal contract phases win.';
comment on table public.order_messages is
  'Buyer/seller chat for one verified order. Edge Function service role only.';
comment on table public.digital_deliveries is
  'Encrypted digital delivery content. Seller endpoints never return the secret.';
comment on table public.digital_codes is
  'Encrypted unique delivery codes, one assigned order each.';
