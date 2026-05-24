-- ===========================================================================
-- Halo Syntia — multi-tenant schema
-- Run on a fresh Postgres database. Idempotent (uses IF NOT EXISTS).
-- ===========================================================================

-- --- Tenants: each subscribing business -----------------------------------
create table if not exists tenants (
  id                            serial primary key,
  business_name                 text not null,
  slug                          text unique not null,
  industry_template             text not null check (industry_template in ('education','real_estate','automotive','saas','custom')),
  whatsapp_phone_id             text unique not null,
  whatsapp_token                text not null,                  -- AES-GCM encrypted
  whatsapp_business_account_id  text,
  webhook_verify_token          text not null,
  language_default              text default 'id' check (language_default in ('id','en')),
  bot_name                      text default 'Syntia',
  bot_role_label                text default 'Counselor',
  plan                          text not null default 'basic' check (plan in ('basic','pro','enterprise')),
  status                        text not null default 'active' check (status in ('trial','active','suspended','churned')),
  trial_ends_at                 timestamptz,
  setup_paid_at                 timestamptz,
  monthly_subscription_active   boolean default false,
  business_profile_json         jsonb not null default '{}'::jsonb,
  knowledge_pack_md             text default '',
  sales_scripts_md              text default '',
  objection_handlers_md         text default '',
  staff_directory_json          jsonb default '[]'::jsonb,
  area_routing_json             jsonb default '{}'::jsonb,
  bot_enabled                   boolean default true,
  created_at                    timestamptz default now(),
  updated_at                    timestamptz default now()
);

create index if not exists tenants_phone_id_idx on tenants (whatsapp_phone_id);
create index if not exists tenants_slug_idx on tenants (slug);
create index if not exists tenants_status_idx on tenants (status);

-- --- Customers (end users) — PER TENANT ----------------------------------
create table if not exists customers (
  id                    serial primary key,
  tenant_id             integer not null references tenants(id) on delete cascade,
  phone_number          text not null,                -- E.164 without +
  name                  text,
  inquiry_for           text default 'self' check (inquiry_for in ('self','child','sibling','relative','other')),
  subject_name          text,
  language_preference   text check (language_preference in ('id','en')),
  status                text default 'lead' check (status in ('lead','qualified','customer','churned')),
  profile_json          jsonb default '{}'::jsonb,
  notes                 text,
  bot_paused_until      timestamptz,
  created_at            timestamptz default now(),
  last_active_at        timestamptz default now(),
  unique (tenant_id, phone_number)
);

create index if not exists customers_tenant_phone_idx on customers (tenant_id, phone_number);
create index if not exists customers_tenant_status_idx on customers (tenant_id, status);
create index if not exists customers_tenant_active_idx on customers (tenant_id, last_active_at desc);

-- --- Messages — PER TENANT, PER CUSTOMER ---------------------------------
create table if not exists messages (
  id                    bigserial primary key,
  tenant_id             integer not null references tenants(id) on delete cascade,
  customer_phone        text not null,
  direction             text not null check (direction in ('inbound','outbound')),
  content               text not null,
  media_type            text,                          -- 'text','image','document','audio','video','sticker'
  media_id              text,
  whatsapp_message_id   text unique,
  meta                  jsonb default '{}'::jsonb,
  created_at            timestamptz default now(),
  foreign key (tenant_id, customer_phone) references customers(tenant_id, phone_number) on delete cascade
);

create index if not exists messages_tenant_customer_created_idx
  on messages (tenant_id, customer_phone, created_at desc);

-- --- Escalations — PER TENANT --------------------------------------------
create table if not exists escalations (
  id                    serial primary key,
  tenant_id             integer not null references tenants(id) on delete cascade,
  customer_phone        text not null,
  question_summary      text not null,
  media_type            text,
  original_media_id     text,
  staff_media_id        text,
  staff_phone           text not null,
  status                text default 'waiting' check (status in ('waiting','answered','expired','cancelled')),
  staff_reply           text,
  customer_reply        text,
  extracted_preview     text,
  created_at            timestamptz default now(),
  resolved_at           timestamptz
);

create index if not exists escalations_tenant_status_idx
  on escalations (tenant_id, staff_phone, status, created_at desc);

-- --- Admin users (v1 dashboard) ------------------------------------------
create table if not exists admin_users (
  id                    serial primary key,
  email                 text unique not null,
  password_hash         text not null,
  role                  text default 'admin' check (role in ('admin','support','sales')),
  created_at            timestamptz default now(),
  last_login_at         timestamptz
);

-- --- Demo requests from landing page -------------------------------------
create table if not exists demo_requests (
  id                    serial primary key,
  name                  text not null,
  business_name         text not null,
  whatsapp_phone        text not null,
  industry              text,
  message               text,
  status                text default 'new' check (status in ('new','contacted','demo_booked','converted','dropped')),
  created_at            timestamptz default now(),
  contacted_at          timestamptz
);

create index if not exists demo_requests_status_idx on demo_requests (status, created_at desc);

-- --- updated_at trigger for tenants --------------------------------------
create or replace function set_updated_at()
returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

drop trigger if exists tenants_set_updated_at on tenants;
create trigger tenants_set_updated_at
  before update on tenants
  for each row execute function set_updated_at();

-- --- Tenant users (client dashboard login) -------------------------------
create table if not exists tenant_users (
  id              serial primary key,
  tenant_id       integer not null references tenants(id) on delete cascade,
  email           text not null,
  password_hash   text not null,
  name            text,
  role            text not null default 'agent'
                    check (role in ('owner','admin','agent','viewer')),
  phone           text,
  created_at      timestamptz default now(),
  last_login_at   timestamptz,
  unique (tenant_id, email)
);
create index if not exists tenant_users_tenant_idx on tenant_users (tenant_id);

-- --- Quick replies (pre-canned templates per tenant) ---------------------
create table if not exists quick_replies (
  id              serial primary key,
  tenant_id       integer not null references tenants(id) on delete cascade,
  label           text not null,
  body            text not null,
  category        text,
  used_count      integer default 0,
  created_at      timestamptz default now()
);
create index if not exists quick_replies_tenant_idx on quick_replies (tenant_id);

-- --- Knowledge pack edit history (undo / audit trail) --------------------
create table if not exists knowledge_pack_history (
  id              serial primary key,
  tenant_id       integer not null references tenants(id) on delete cascade,
  field           text not null,
  prev_content    text,
  edited_by       integer references tenant_users(id) on delete set null,
  created_at      timestamptz default now()
);
create index if not exists kp_history_tenant_idx on knowledge_pack_history (tenant_id, field, created_at desc);

-- --- Lead notes (free-text per customer per user) ------------------------
create table if not exists lead_notes (
  id              serial primary key,
  tenant_id       integer not null references tenants(id) on delete cascade,
  customer_phone  text not null,
  author_id       integer references tenant_users(id) on delete set null,
  body            text not null,
  created_at      timestamptz default now(),
  foreign key (tenant_id, customer_phone)
    references customers(tenant_id, phone_number) on delete cascade
);
create index if not exists lead_notes_tenant_phone_idx on lead_notes (tenant_id, customer_phone, created_at desc);
