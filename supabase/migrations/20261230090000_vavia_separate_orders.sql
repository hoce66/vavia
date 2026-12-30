-- Each purchase is its own order: a buyer who locks again at a
-- different time gets a new order row, a new receipt code, and its
-- own delivery address, instead of merging into the earlier order.
drop index if exists public.orders_verified_buyer_campaign_uidx;

-- One lock transaction can only ever create one order, so replaying
-- the same purchase cannot duplicate it.
create unique index if not exists orders_tx_hash_uidx
  on public.orders (tx_hash)
  where tx_hash is not null;

comment on column public.orders.receipt_code is
  'Unique order code per purchase. Repeat purchases get a new code.';
