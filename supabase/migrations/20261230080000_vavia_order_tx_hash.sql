-- Lock transaction hash per order, shown to the buyer as a clickable
-- explorer link in the order detail. Public chain data only.
alter table public.orders
  add column if not exists tx_hash text;
