-- On-chain verification binding.
--
-- campaign_metadata stays a display copy of the Soroban campaign. The row
-- records which contract campaign it mirrors (contract_campaign_id) and is
-- only marked on_chain_verified after the Edge Function matched seller,
-- arbiter, supplier, variant price/quota, min/max units and funds, deadline,
-- and terms_hash against get_campaign. Existing rows stay unverified until
-- the seller re-saves them with their contract_campaign_id; nothing is
-- backfilled on trust.
--
-- orders mirror one cumulative on-chain contribution per buyer, cart items
-- included. An order is only marked on_chain_verified after
-- get_contribution matched buyer, per-variant quantities, and amount
-- (contribution plus flat shipping charged once). Public counters read
-- verified orders only.

alter table public.campaign_metadata
  add column if not exists contract_campaign_id bigint
    check (contract_campaign_id is null or contract_campaign_id >= 1);
alter table public.campaign_metadata
  add column if not exists on_chain_verified boolean not null default false;

alter table public.orders
  add column if not exists items_json jsonb not null default '[]'::jsonb;
alter table public.orders
  add column if not exists on_chain_verified boolean not null default false;

-- One metadata row per contract campaign: a second page cannot squat or
-- double-count the same on-chain campaign.
create unique index if not exists campaign_metadata_contract_campaign_uidx
  on public.campaign_metadata (contract_id, contract_campaign_id)
  where contract_campaign_id is not null;

-- One verified order per buyer per campaign: replaying a contribution
-- updates the row instead of inflating counters. Legacy unverified rows do
-- not block this index.
create unique index if not exists orders_verified_buyer_campaign_uidx
  on public.orders (campaign_id, buyer_id)
  where on_chain_verified;

do $$
begin
  alter table public.campaign_metadata
    add constraint campaign_metadata_verified_has_contract_campaign
    check (not on_chain_verified or contract_campaign_id is not null);
exception
  when duplicate_object then null;
end
$$;

comment on column public.campaign_metadata.contract_campaign_id is
  'Campaign id inside the Soroban contract named by contract_id. Null only for legacy unverified rows.';
comment on column public.campaign_metadata.on_chain_verified is
  'True only after the Edge Function matched every locked term against get_campaign.';
comment on column public.orders.items_json is
  'Cart items [{variant_id, qty}] mirroring the on-chain contribution variant_qtys.';
comment on column public.orders.on_chain_verified is
  'True only after the Edge Function matched the order against get_contribution.';
