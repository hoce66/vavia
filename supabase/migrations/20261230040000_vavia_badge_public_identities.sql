-- Public creator identity is only the X or YouTube account used for the
-- badge. Google and Discord stay private identity/support links.
create or replace view public.campaign_identity_badges
with (security_barrier = true) as
select
  c.campaign_id,
  seller.stellar_address as seller_address,
  c.official_link_provider,
  case when c.official_link_status = 'confirmed'
    then c.official_link_url else null end as official_link_url,
  c.official_link_status,
  c.official_link_checked_at,
  coalesce(
    jsonb_agg(
      jsonb_build_object(
        'provider', si.provider,
        'handle', si.handle,
        'display_name', si.display_name,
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
left join public.social_identities si
  on si.user_id = c.seller_id
  and si.provider in ('x','youtube')
  and si.verified_at is not null
group by
  c.campaign_id, seller.stellar_address, c.official_link_provider,
  c.official_link_url, c.official_link_status, c.official_link_checked_at,
  c.seller_id;

revoke all on public.campaign_identity_badges from public;
grant select on public.campaign_identity_badges to anon, authenticated;
