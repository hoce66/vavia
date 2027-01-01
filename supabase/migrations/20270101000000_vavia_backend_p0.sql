-- Atomic separate-order insert. The Edge Function verifies the chain
-- contribution delta first; this function rechecks the prior verified
-- totals under an advisory lock so concurrent copies of the same delta
-- cannot both insert. Service-role only: buyers never call it directly.
create or replace function public.vavia_insert_separate_order(
  p_payload jsonb,
  p_expected_prior_amount bigint,
  p_expected_prior_items jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_campaign bigint := (p_payload->>'campaign_id')::bigint;
  v_buyer uuid := (p_payload->>'buyer_id')::uuid;
  v_prior_amount bigint;
  v_prior_items jsonb;
  v_saved public.orders%rowtype;
begin
  if p_payload->>'tx_hash' is null
     or p_payload->>'tx_hash' !~ '^[0-9a-f]{64}$'
     or coalesce((p_payload->>'on_chain_verified')::boolean, false) is not true then
    raise exception 'separate order payload is not verified' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_campaign::text || ':' || v_buyer::text, 0));

  select coalesce(sum(amount_stroops), 0) into v_prior_amount
  from public.orders
  where campaign_id = v_campaign and buyer_id = v_buyer and on_chain_verified;
  if v_prior_amount <> p_expected_prior_amount then
    raise exception 'prior verified total changed' using errcode = 'P0001';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('variant_id', variant_id, 'qty', qty) order by variant_id), '[]'::jsonb)
  into v_prior_items
  from (
    select (item->>'variant_id')::int as variant_id,
           sum((item->>'qty')::int) as qty
    from public.orders o
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(o.items_json) = 'array' and jsonb_array_length(o.items_json) > 0
           then o.items_json
           else jsonb_build_array(jsonb_build_object('variant_id', o.variant_id, 'qty', o.qty))
      end
    ) as item
    where o.campaign_id = v_campaign and o.buyer_id = v_buyer and o.on_chain_verified
    group by (item->>'variant_id')::int
  ) totals;
  if v_prior_items <> coalesce(p_expected_prior_items, '[]'::jsonb) then
    raise exception 'prior verified items changed' using errcode = 'P0001';
  end if;

  insert into public.orders (
    campaign_id, buyer_id, variant_id, qty, amount_stroops, items_json,
    on_chain_verified, shipping_zone, shipping_stroops, receipt_code,
    status, tx_hash, updated_at
  ) values (
    v_campaign, v_buyer,
    (p_payload->>'variant_id')::int,
    (p_payload->>'qty')::int,
    (p_payload->>'amount_stroops')::bigint,
    p_payload->'items_json',
    true,
    p_payload->>'shipping_zone',
    coalesce((p_payload->>'shipping_stroops')::bigint, 0),
    p_payload->>'receipt_code',
    coalesce(p_payload->>'status', 'joined'),
    p_payload->>'tx_hash',
    now()
  ) returning * into v_saved;

  return jsonb_build_object('id', v_saved.id, 'receipt_code', v_saved.receipt_code);
end;
$$;

revoke all on function public.vavia_insert_separate_order(jsonb, bigint, jsonb)
  from public, anon, authenticated;
grant execute on function public.vavia_insert_separate_order(jsonb, bigint, jsonb)
  to service_role;
