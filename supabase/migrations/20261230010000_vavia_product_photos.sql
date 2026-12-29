alter table public.campaign_metadata add column if not exists image_urls_json jsonb not null default '[]'::jsonb;
