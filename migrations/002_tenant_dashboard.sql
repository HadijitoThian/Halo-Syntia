-- ===========================================================================
-- Migration 002 — Tenant (client) dashboard support
-- - tenant_users: multiple users per tenant with RBAC
-- - quick_replies: pre-canned templates
-- - knowledge_pack_history: undo / audit trail for content edits
-- - lead_notes: free-text notes per customer per user
-- - tenants.bot_enabled: master toggle for AI auto-reply
-- - customers.bot_paused_until: mute window after manual reply
-- ===========================================================================

-- 1) Tenant users (the people who log into the client dashboard)
create table if not exists tenant_users (
  id              serial primary key,
  tenant_id       integer not null references tenants(id) on delete cascade,
  email           text not null,
  password_hash   text not null,
  name            text,
  role            text not null default 'agent'
                    check (role in ('owner','admin','agent','viewer')),
  phone           text,                  -- their WhatsApp (also used as staff routing key)
  created_at      timestamptz default now(),
  last_login_at   timestamptz,
  unique (tenant_id, email)
);
create index if not exists tenant_users_tenant_idx on tenant_users (tenant_id);

-- 2) Quick replies — pre-canned templates with {{name}}, {{subject_name}} variables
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

-- 3) Knowledge pack edit history (one row per field edit, prev value stored)
create table if not exists knowledge_pack_history (
  id              serial primary key,
  tenant_id       integer not null references tenants(id) on delete cascade,
  field           text not null,
  prev_content    text,
  edited_by       integer references tenant_users(id) on delete set null,
  created_at      timestamptz default now()
);
create index if not exists kp_history_tenant_idx on knowledge_pack_history (tenant_id, field, created_at desc);

-- 4) Lead notes (free-text, per customer per user)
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

-- 5) Master AI on/off per tenant
alter table tenants
  add column if not exists bot_enabled boolean default true;

-- 6) Bot mute window after a human manually replies from the dashboard
alter table customers
  add column if not exists bot_paused_until timestamptz;
