create table if not exists public.campaign_comments (
  id uuid primary key default gen_random_uuid(),
  campaign_id bigint not null references public.campaign_metadata(campaign_id) on delete cascade,
  author_id uuid not null references public.users(id) on delete cascade,
  parent_id uuid references public.campaign_comments(id) on delete cascade,
  body text not null check (char_length(btrim(body)) between 1 and 1000),
  created_at timestamptz not null default now()
);
create index if not exists campaign_comments_campaign_created_idx
  on public.campaign_comments(campaign_id, created_at);
create index if not exists campaign_comments_parent_idx
  on public.campaign_comments(parent_id);
alter table public.campaign_comments enable row level security;
drop policy if exists campaign_comments_public_read on public.campaign_comments;
create policy campaign_comments_public_read on public.campaign_comments
  for select to anon, authenticated using (true);
revoke insert, update, delete on public.campaign_comments from anon, authenticated;
grant select on public.campaign_comments to anon, authenticated;
