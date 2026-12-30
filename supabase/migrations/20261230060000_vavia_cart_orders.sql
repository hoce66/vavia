-- Cart orders: one order can mix variants (sizes, colors) with flat
-- shipping charged once. items_json keeps the per-variant lines;
-- variant_id and qty stay as the first line and the total units.
alter table public.orders
  add column if not exists items_json jsonb not null default '[]'::jsonb;

-- Repeat orders must append, not overwrite the earlier order row.
alter table public.orders
  drop constraint if exists orders_campaign_id_buyer_id_variant_id_key;
