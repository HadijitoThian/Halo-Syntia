// lib/db.js — Postgres pool + tenant-scoped query helpers.
// EVERY helper takes tenantId as the first arg. Non-negotiable.

import pg from 'pg';
import { logger } from './logger.js';

const { Pool } = pg;

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  logger.warn('DATABASE_URL not set; pool will fail on first query');
}

// Auto-detect SSL: Railway/Heroku/Render require it; local typically does not.
const needsSsl = connectionString && !/localhost|127\.0\.0\.1/i.test(connectionString);

export const pool = new Pool({
  connectionString,
  ssl: needsSsl ? { rejectUnauthorized: false } : false,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
});

pool.on('error', (err) => logger.error('pg pool error', { error: err.message }));

export async function query(text, params) {
  return pool.query(text, params);
}

// ---------- Tenants ---------------------------------------------------------

export async function getTenantById(tenantId) {
  const { rows } = await pool.query('select * from tenants where id = $1', [tenantId]);
  return rows[0] || null;
}

export async function getTenantByPhoneId(phoneNumberId) {
  const { rows } = await pool.query(
    'select * from tenants where whatsapp_phone_id = $1',
    [phoneNumberId]
  );
  return rows[0] || null;
}

export async function getTenantBySlug(slug) {
  const { rows } = await pool.query('select * from tenants where slug = $1', [slug]);
  return rows[0] || null;
}

export async function listTenants({ status = null, limit = 100 } = {}) {
  const params = [];
  let sql = 'select * from tenants';
  if (status) {
    params.push(status);
    sql += ' where status = $1';
  }
  params.push(limit);
  sql += ` order by created_at desc limit $${params.length}`;
  const { rows } = await pool.query(sql, params);
  return rows;
}

export async function createTenant(t) {
  const { rows } = await pool.query(
    `insert into tenants (
        business_name, slug, industry_template,
        whatsapp_phone_id, whatsapp_token, whatsapp_business_account_id, webhook_verify_token,
        language_default, bot_name, bot_role_label,
        plan, status, business_profile_json, knowledge_pack_md, sales_scripts_md,
        objection_handlers_md, staff_directory_json, area_routing_json
     )
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
     returning *`,
    [
      t.business_name, t.slug, t.industry_template,
      t.whatsapp_phone_id, t.whatsapp_token, t.whatsapp_business_account_id || null, t.webhook_verify_token,
      t.language_default || 'id', t.bot_name || 'Syntia', t.bot_role_label || 'Counselor',
      t.plan || 'basic', t.status || 'active',
      t.business_profile_json || {}, t.knowledge_pack_md || '', t.sales_scripts_md || '',
      t.objection_handlers_md || '', t.staff_directory_json || [], t.area_routing_json || {},
    ]
  );
  return rows[0];
}

export async function updateTenant(tenantId, patch) {
  const allowed = [
    'business_name','slug','industry_template','whatsapp_phone_id','whatsapp_token',
    'whatsapp_business_account_id','webhook_verify_token','language_default','bot_name',
    'bot_role_label','plan','status','trial_ends_at','setup_paid_at','monthly_subscription_active',
    'business_profile_json','knowledge_pack_md','sales_scripts_md','objection_handlers_md',
    'staff_directory_json','area_routing_json',
  ];
  const sets = [];
  const params = [];
  for (const [k, v] of Object.entries(patch)) {
    if (!allowed.includes(k)) continue;
    params.push(v);
    sets.push(`${k} = $${params.length}`);
  }
  if (!sets.length) return getTenantById(tenantId);
  params.push(tenantId);
  const sql = `update tenants set ${sets.join(', ')} where id = $${params.length} returning *`;
  const { rows } = await pool.query(sql, params);
  return rows[0];
}

export async function markTenantSetupPaid(tenantId) {
  // Idempotent: keep the first paid timestamp; activate the tenant.
  const { rows } = await query(
    `update tenants
        set setup_paid_at = coalesce(setup_paid_at, now()),
            status = 'active'
      where id = $1
      returning id, setup_paid_at`,
    [tenantId],
  );
  return rows[0] || null;
}

export async function countActiveTenants() {
  const { rows } = await pool.query("select count(*)::int as n from tenants where status in ('active','trial')");
  return rows[0]?.n || 0;
}

// ---------- Customers (tenant-scoped) --------------------------------------

export async function getCustomer(tenantId, phoneNumber) {
  const { rows } = await pool.query(
    'select * from customers where tenant_id = $1 and phone_number = $2',
    [tenantId, phoneNumber]
  );
  return rows[0] || null;
}

export async function upsertCustomer(tenantId, phoneNumber, patch = {}) {
  const existing = await getCustomer(tenantId, phoneNumber);
  if (!existing) {
    const { rows } = await pool.query(
      `insert into customers (tenant_id, phone_number, name, inquiry_for, subject_name,
                              language_preference, status, profile_json, notes)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       returning *`,
      [
        tenantId, phoneNumber,
        patch.name || null,
        patch.inquiry_for || 'self',
        patch.subject_name || null,
        patch.language_preference || null,
        patch.status || 'lead',
        patch.profile_json || {},
        patch.notes || null,
      ]
    );
    return rows[0];
  }
  // Update path
  const allowed = ['name','inquiry_for','subject_name','language_preference','status','profile_json','notes'];
  const sets = ['last_active_at = now()'];
  const params = [];
  for (const [k, v] of Object.entries(patch)) {
    if (!allowed.includes(k)) continue;
    params.push(v);
    sets.push(`${k} = $${params.length}`);
  }
  params.push(tenantId, phoneNumber);
  const sql = `update customers set ${sets.join(', ')}
               where tenant_id = $${params.length - 1} and phone_number = $${params.length}
               returning *`;
  const { rows } = await pool.query(sql, params);
  return rows[0];
}

export async function touchCustomerActive(tenantId, phoneNumber) {
  await pool.query(
    'update customers set last_active_at = now() where tenant_id = $1 and phone_number = $2',
    [tenantId, phoneNumber]
  );
}

export async function listCustomers(tenantId, { status = null, limit = 100 } = {}) {
  const params = [tenantId];
  let sql = 'select * from customers where tenant_id = $1';
  if (status) {
    params.push(status);
    sql += ` and status = $${params.length}`;
  }
  params.push(limit);
  sql += ` order by last_active_at desc limit $${params.length}`;
  const { rows } = await pool.query(sql, params);
  return rows;
}

// ---------- Messages (tenant-scoped) ---------------------------------------

export async function logMessage(tenantId, m) {
  const { rows } = await pool.query(
    `insert into messages (tenant_id, customer_phone, direction, content, media_type, media_id, whatsapp_message_id, meta)
     values ($1,$2,$3,$4,$5,$6,$7,$8)
     on conflict (whatsapp_message_id) do nothing
     returning *`,
    [
      tenantId,
      m.customer_phone,
      m.direction,
      m.content || '',
      m.media_type || 'text',
      m.media_id || null,
      m.whatsapp_message_id || null,
      m.meta || {},
    ]
  );
  return rows[0] || null;
}

export async function getRecentMessages(tenantId, phoneNumber, limit = 20) {
  const { rows } = await pool.query(
    `select direction, content, media_type, created_at
     from messages
     where tenant_id = $1 and customer_phone = $2
     order by created_at desc
     limit $3`,
    [tenantId, phoneNumber, limit]
  );
  return rows.reverse(); // chronological for LLM
}

export async function isFreshSession(tenantId, phoneNumber, minutes = 60) {
  const { rows } = await pool.query(
    `select created_at from messages
     where tenant_id = $1 and customer_phone = $2
     order by created_at desc
     limit 1`,
    [tenantId, phoneNumber]
  );
  if (!rows.length) return true; // never messaged -> fresh
  const lastMs = new Date(rows[0].created_at).getTime();
  return (Date.now() - lastMs) > minutes * 60 * 1000;
}

// ---------- Escalations ----------------------------------------------------

export async function createEscalation(tenantId, e) {
  const { rows } = await pool.query(
    `insert into escalations (tenant_id, customer_phone, question_summary, media_type,
                              original_media_id, staff_phone, extracted_preview, status)
     values ($1,$2,$3,$4,$5,$6,$7,'waiting')
     returning *`,
    [tenantId, e.customer_phone, e.question_summary, e.media_type || null,
     e.original_media_id || null, e.staff_phone, e.extracted_preview || null]
  );
  return rows[0];
}

export async function getEscalation(tenantId, escalationId) {
  const { rows } = await pool.query(
    'select * from escalations where tenant_id = $1 and id = $2',
    [tenantId, escalationId]
  );
  return rows[0] || null;
}

export async function listOpenEscalations(tenantId, staffPhone) {
  const { rows } = await pool.query(
    `select * from escalations
     where tenant_id = $1 and staff_phone = $2 and status = 'waiting'
     order by created_at desc`,
    [tenantId, staffPhone]
  );
  return rows;
}

export async function resolveEscalation(tenantId, escalationId, { staff_reply, customer_reply, status = 'answered' }) {
  const { rows } = await pool.query(
    `update escalations
     set staff_reply = $1, customer_reply = $2, status = $3, resolved_at = now()
     where tenant_id = $4 and id = $5
     returning *`,
    [staff_reply, customer_reply, status, tenantId, escalationId]
  );
  return rows[0] || null;
}

// ---------- Admin users ----------------------------------------------------

export async function getAdminByEmail(email) {
  const { rows } = await pool.query('select * from admin_users where email = $1', [email]);
  return rows[0] || null;
}

export async function touchAdminLogin(adminId) {
  await pool.query('update admin_users set last_login_at = now() where id = $1', [adminId]);
}

// ---------- Tenant users (client dashboard auth) ---------------------------

export async function getTenantUserByEmail(tenantId, email) {
  const { rows } = await pool.query(
    'select * from tenant_users where tenant_id = $1 and lower(email) = lower($2)',
    [tenantId, email]
  );
  return rows[0] || null;
}

export async function getTenantUserAnyByEmail(email) {
  // Used at login to find tenant_id given email (then verify password)
  const { rows } = await pool.query(
    'select * from tenant_users where lower(email) = lower($1) order by id asc',
    [email]
  );
  return rows; // can be multiple if a person has accounts on different tenants
}

export async function getTenantUserById(tenantId, userId) {
  const { rows } = await pool.query(
    'select * from tenant_users where tenant_id = $1 and id = $2',
    [tenantId, userId]
  );
  return rows[0] || null;
}

export async function listTenantUsers(tenantId) {
  const { rows } = await pool.query(
    'select id, tenant_id, email, name, role, phone, created_at, last_login_at from tenant_users where tenant_id = $1 order by created_at asc',
    [tenantId]
  );
  return rows;
}

export async function countTenantUsers(tenantId) {
  const { rows } = await pool.query(
    'select count(*)::int as n from tenant_users where tenant_id = $1', [tenantId]
  );
  return rows[0]?.n || 0;
}

export async function createTenantUser(tenantId, u) {
  const { rows } = await pool.query(
    `insert into tenant_users (tenant_id, email, password_hash, name, role, phone)
     values ($1, $2, $3, $4, $5, $6)
     returning *`,
    [tenantId, u.email, u.password_hash, u.name || null, u.role || 'agent', u.phone || null]
  );
  return rows[0];
}

export async function updateTenantUser(tenantId, userId, patch) {
  const allowed = ['name','role','phone','password_hash'];
  const sets = [];
  const params = [];
  for (const [k, v] of Object.entries(patch)) {
    if (!allowed.includes(k)) continue;
    params.push(v);
    sets.push(`${k} = $${params.length}`);
  }
  if (!sets.length) return getTenantUserById(tenantId, userId);
  params.push(tenantId, userId);
  const sql = `update tenant_users set ${sets.join(', ')}
               where tenant_id = $${params.length - 1} and id = $${params.length}
               returning *`;
  const { rows } = await pool.query(sql, params);
  return rows[0];
}

export async function deleteTenantUser(tenantId, userId) {
  await pool.query('delete from tenant_users where tenant_id = $1 and id = $2', [tenantId, userId]);
}

export async function touchTenantUserLogin(tenantId, userId) {
  await pool.query(
    'update tenant_users set last_login_at = now() where tenant_id = $1 and id = $2',
    [tenantId, userId]
  );
}

// ---------- Bot pause window (manual reply mute) --------------------------

export async function pauseBotForCustomer(tenantId, phoneNumber, untilDate) {
  await pool.query(
    'update customers set bot_paused_until = $1 where tenant_id = $2 and phone_number = $3',
    [untilDate, tenantId, phoneNumber]
  );
}

export function isBotPaused(customer) {
  if (!customer?.bot_paused_until) return false;
  return new Date(customer.bot_paused_until).getTime() > Date.now();
}

// ---------- Lead notes ----------------------------------------------------

export async function createLeadNote(tenantId, customerPhone, authorId, body) {
  const { rows } = await pool.query(
    `insert into lead_notes (tenant_id, customer_phone, author_id, body)
     values ($1, $2, $3, $4) returning *`,
    [tenantId, customerPhone, authorId, body]
  );
  return rows[0];
}

export async function listLeadNotes(tenantId, customerPhone) {
  const { rows } = await pool.query(
    `select n.*, u.name as author_name
     from lead_notes n
     left join tenant_users u on u.id = n.author_id
     where n.tenant_id = $1 and n.customer_phone = $2
     order by n.created_at desc limit 100`,
    [tenantId, customerPhone]
  );
  return rows;
}

// ---------- Quick replies -------------------------------------------------

export async function listQuickReplies(tenantId) {
  const { rows } = await pool.query(
    'select * from quick_replies where tenant_id = $1 order by category nulls last, label asc',
    [tenantId]
  );
  return rows;
}

export async function getQuickReply(tenantId, id) {
  const { rows } = await pool.query(
    'select * from quick_replies where tenant_id = $1 and id = $2', [tenantId, id]
  );
  return rows[0] || null;
}

export async function createQuickReply(tenantId, q) {
  const { rows } = await pool.query(
    `insert into quick_replies (tenant_id, label, body, category)
     values ($1, $2, $3, $4) returning *`,
    [tenantId, q.label, q.body, q.category || null]
  );
  return rows[0];
}

export async function deleteQuickReply(tenantId, id) {
  await pool.query('delete from quick_replies where tenant_id = $1 and id = $2', [tenantId, id]);
}

export async function incrementQuickReplyUse(tenantId, id) {
  await pool.query(
    'update quick_replies set used_count = used_count + 1 where tenant_id = $1 and id = $2',
    [tenantId, id]
  );
}

// ---------- Knowledge pack history (autosave + undo) ----------------------

const KP_FIELDS = new Set(['knowledge_pack_md','sales_scripts_md','objection_handlers_md','staff_directory_json','area_routing_json','business_profile_json']);

export async function saveKnowledgeFieldWithHistory(tenantId, field, newValue, editedBy = null) {
  if (!KP_FIELDS.has(field)) throw new Error('saveKnowledgeFieldWithHistory: invalid field');
  // Fetch current value, save to history, then write the new one — single connection.
  const client = await pool.connect();
  try {
    await client.query('begin');
    const cur = await client.query(`select ${field} as v from tenants where id = $1 for update`, [tenantId]);
    if (!cur.rows.length) throw new Error('tenant not found');
    const prev = cur.rows[0].v;
    // Skip if no actual change (avoids history spam from autosave on idle)
    const prevStr = typeof prev === 'string' ? prev : JSON.stringify(prev || null);
    const newStr  = typeof newValue === 'string' ? newValue : JSON.stringify(newValue || null);
    if (prevStr === newStr) {
      await client.query('commit');
      return { changed: false };
    }
    await client.query(
      `insert into knowledge_pack_history (tenant_id, field, prev_content, edited_by)
       values ($1, $2, $3, $4)`,
      [tenantId, field, prevStr, editedBy]
    );
    await client.query(`update tenants set ${field} = $1 where id = $2`, [newValue, tenantId]);
    await client.query('commit');
    return { changed: true };
  } catch (err) {
    await client.query('rollback');
    throw err;
  } finally {
    client.release();
  }
}

export async function listKnowledgeHistory(tenantId, field, limit = 20) {
  const { rows } = await pool.query(
    `select h.id, h.field, h.created_at, length(coalesce(h.prev_content,'')) as size,
            u.name as editor_name, u.email as editor_email
     from knowledge_pack_history h
     left join tenant_users u on u.id = h.edited_by
     where h.tenant_id = $1 and h.field = $2
     order by h.created_at desc limit $3`,
    [tenantId, field, limit]
  );
  return rows;
}

export async function getKnowledgeHistoryEntry(tenantId, historyId) {
  const { rows } = await pool.query(
    'select * from knowledge_pack_history where tenant_id = $1 and id = $2',
    [tenantId, historyId]
  );
  return rows[0] || null;
}

// ---------- Tenant dashboard KPIs -----------------------------------------

export async function tenantDashboardKpis(tenantId) {
  const { rows } = await pool.query(
    `select
       (select count(*)::int from customers where tenant_id = $1 and created_at > now() - interval '7 days') as new_leads_7d,
       (select count(*)::int from customers where tenant_id = $1 and created_at::date = current_date) as new_leads_today,
       (select count(*)::int from customers where tenant_id = $1 and last_active_at > now() - interval '30 minutes') as active_now,
       (select count(*)::int from messages where tenant_id = $1 and created_at > now() - interval '30 days') as messages_30d,
       (select count(distinct customer_phone)::int from messages where tenant_id = $1 and created_at > now() - interval '30 days') as conversations_30d,
       (select count(distinct customer_phone)::int from messages where tenant_id = $1 and created_at >= date_trunc('month', now())) as conversations_this_month,
       (select count(*)::int from customers where tenant_id = $1 and status = 'qualified') as qualified_total,
       (select count(*)::int from customers where tenant_id = $1 and status = 'customer') as customer_total,
       (select count(*)::int from customers where tenant_id = $1) as customers_total,
       (select count(*)::int from messages where tenant_id = $1 and direction = 'outbound' and meta->>'via' = 'manual_dashboard' and created_at > now() - interval '30 days') as manual_replies_30d`,
    [tenantId]
  );
  return rows[0] || {};
}

// ---------- Demo requests --------------------------------------------------

export async function createDemoRequest(d) {
  const { rows } = await pool.query(
    `insert into demo_requests (name, business_name, whatsapp_phone, industry, message)
     values ($1,$2,$3,$4,$5)
     returning *`,
    [d.name, d.business_name, d.whatsapp_phone, d.industry || null, d.message || null]
  );
  return rows[0];
}

export async function listDemoRequests({ status = null, limit = 100 } = {}) {
  const params = [];
  let sql = 'select * from demo_requests';
  if (status) {
    params.push(status);
    sql += ' where status = $1';
  }
  params.push(limit);
  sql += ` order by created_at desc limit $${params.length}`;
  const { rows } = await pool.query(sql, params);
  return rows;
}

export default {
  pool, query,
  getTenantById, getTenantByPhoneId, getTenantBySlug, listTenants, createTenant, updateTenant, markTenantSetupPaid, countActiveTenants,
  getCustomer, upsertCustomer, touchCustomerActive, listCustomers,
  logMessage, getRecentMessages, isFreshSession,
  createEscalation, getEscalation, listOpenEscalations, resolveEscalation,
  getAdminByEmail, touchAdminLogin,
  createDemoRequest, listDemoRequests,
};
