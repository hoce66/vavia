-- Vavia off-chain database. Funds and rules stay in the Stellar contract.
-- Private data lives here, encrypted where it can identify a buyer.
create extension if not exists pgcrypto;

create type vavia_role as enum ('buyer','seller','supplier','arbiter','owner','support','agent');
create type ticket_status as enum ('open','waiting_buyer','waiting_seller','escalated','resolved','closed');
create type notification_kind as enum ('campaign_funded','campaign_failed','production_released','shipped','delivered','dispute_opened','dispute_resolved','refund_ready','support_reply');

create table users (
  id uuid primary key default gen_random_uuid(),
  stellar_address text unique not null check (stellar_address ~ '^G[A-Z2-7]{55}$'),
  display_name text,
  created_at timestamptz not null default now()
);

create table role_memberships (
  user_id uuid not null references users(id) on delete cascade,
  role vavia_role not null,
  campaign_id bigint,
  granted_by uuid references users(id),
  created_at timestamptz not null default now(),
  primary key (user_id, role, campaign_id)
);

create table campaign_metadata (
  campaign_id bigint primary key,
  contract_id text not null,
  seller_id uuid not null references users(id),
  supplier_id uuid references users(id),
  arbiter_id uuid not null references users(id),
  title text not null,
  description text not null default '',
  image_url text,
  terms_hash bytea not null check (octet_length(terms_hash) = 32),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table orders (
  id uuid primary key default gen_random_uuid(),
  campaign_id bigint not null references campaign_metadata(campaign_id),
  buyer_id uuid not null references users(id),
  variant_id int not null check (variant_id between 0 and 7),
  qty int not null check (qty > 0),
  amount_stroops bigint not null check (amount_stroops > 0),
  receipt_code text unique not null,
  created_at timestamptz not null default now(),
  unique (campaign_id, buyer_id, variant_id)
);

-- Address survey: ciphertext only. The API encrypts with a per-order data key
-- wrapped by KMS; plaintext never reaches logs, analytics, MCP, or owner views.
create table encrypted_surveys (
  order_id uuid primary key references orders(id) on delete cascade,
  ciphertext bytea not null,
  nonce bytea not null,
  wrapped_data_key bytea not null,
  key_id text not null,
  survey_hash bytea not null check (octet_length(survey_hash) = 32),
  delete_after timestamptz not null,
  created_at timestamptz not null default now()
);

create table private_tracking (
  order_id uuid primary key references orders(id) on delete cascade,
  carrier text not null,
  tracking_ciphertext bytea not null,
  tracking_nonce bytea not null,
  wrapped_data_key bytea not null,
  key_id text not null,
  tracking_url text check (tracking_url is null or tracking_url ~ '^https://'),
  shipment_hash bytea not null check (octet_length(shipment_hash) = 32),
  shipped_at timestamptz not null default now(),
  delivered_at timestamptz
);

create table notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  campaign_id bigint references campaign_metadata(campaign_id),
  kind notification_kind not null,
  title text not null,
  body text not null,
  read_at timestamptz,
  created_at timestamptz not null default now()
);

create table support_tickets (
  id uuid primary key default gen_random_uuid(),
  opener_id uuid not null references users(id),
  campaign_id bigint references campaign_metadata(campaign_id),
  order_id uuid references orders(id),
  subject text not null,
  status ticket_status not null default 'open',
  assigned_support_id uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table support_messages (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references support_tickets(id) on delete cascade,
  author_id uuid not null references users(id),
  author_role vavia_role not null,
  body text not null,
  created_at timestamptz not null default now()
);

create table audit_log (
  id bigint generated always as identity primary key,
  actor_id uuid references users(id),
  actor_role vavia_role,
  action text not null,
  campaign_id bigint,
  order_id uuid,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index notifications_user_unread on notifications(user_id, created_at desc) where read_at is null;
create index support_tickets_status on support_tickets(status, updated_at desc);
create index orders_campaign on orders(campaign_id);
create index audit_campaign on audit_log(campaign_id, created_at desc);

-- Row level security is enabled in the hosted deployment. Policies must grant:
-- buyer: own orders, survey, tracking, notifications, tickets
-- seller/supplier: campaign orders needed for fulfillment, never other campaigns
-- arbiter: dispute evidence for assigned campaigns only
-- owner: public aggregates only, no survey or tracking rows
-- support: tickets and order status, survey only with logged buyer consent
-- agent: public campaign data and prepare-only actions, no private rows
alter table encrypted_surveys enable row level security;
alter table private_tracking enable row level security;
alter table notifications enable row level security;
alter table support_tickets enable row level security;
alter table support_messages enable row level security;
