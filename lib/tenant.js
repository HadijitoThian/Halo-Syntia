// lib/tenant.js — resolveTenant(phoneNumberId) → full tenant context
// Decrypts the WhatsApp token. Caches the last N tenants in memory (LRU)
// to avoid hitting the DB on every webhook.

import { getTenantByPhoneId, getTenantById } from './db.js';
import { decrypt } from './crypto.js';
import { logger } from './logger.js';

const CACHE_MAX = 50;
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const cache = new Map(); // key -> { value, expiresAt }

function cacheGet(key) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (entry.expiresAt < Date.now()) {
    cache.delete(key);
    return null;
  }
  // refresh LRU order
  cache.delete(key);
  cache.set(key, entry);
  return entry.value;
}

function cacheSet(key, value) {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
  while (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value;
    cache.delete(oldest);
  }
}

export function invalidateTenantCache(phoneNumberId = null) {
  if (!phoneNumberId) { cache.clear(); return; }
  cache.delete(`pid:${phoneNumberId}`);
}

// Returns null if no tenant matches phoneNumberId.
export async function resolveTenant(phoneNumberId) {
  if (!phoneNumberId) return null;
  const cacheKey = `pid:${phoneNumberId}`;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  const row = await getTenantByPhoneId(phoneNumberId);
  if (!row) {
    logger.warn('tenant.resolve.miss', { phone_number_id: phoneNumberId });
    return null;
  }
  const ctx = buildTenantCtx(row);
  cacheSet(cacheKey, ctx);
  return ctx;
}

export async function resolveTenantById(tenantId) {
  const cacheKey = `tid:${tenantId}`;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;
  const row = await getTenantById(tenantId);
  if (!row) return null;
  const ctx = buildTenantCtx(row);
  cacheSet(cacheKey, ctx);
  return ctx;
}

function buildTenantCtx(row) {
  let decryptedToken = '';
  try {
    decryptedToken = decrypt(row.whatsapp_token);
  } catch (err) {
    logger.error('tenant.token.decrypt_failed', { tenant_id: row.id, error: err.message });
    // Leave decryptedToken empty — downstream code MUST check before sending.
  }
  return {
    id: row.id,
    business_name: row.business_name,
    slug: row.slug,
    industry_template: row.industry_template,
    whatsapp_phone_id: row.whatsapp_phone_id,
    whatsapp_token: decryptedToken,
    whatsapp_business_account_id: row.whatsapp_business_account_id,
    webhook_verify_token: row.webhook_verify_token,
    language_default: row.language_default || 'id',
    bot_name: row.bot_name || 'Syntia',
    bot_role_label: row.bot_role_label || 'Counselor',
    bot_enabled: row.bot_enabled !== false,  // default true if column missing/null
    plan: row.plan,
    status: row.status,
    business_profile: row.business_profile_json || {},
    knowledge_pack: row.knowledge_pack_md || '',
    sales_scripts: row.sales_scripts_md || '',
    objection_handlers: row.objection_handlers_md || '',
    staff_directory: row.staff_directory_json || [],
    area_routing: row.area_routing_json || {},
  };
}

// Helper: is a phone number a member of this tenant's staff?
export function isStaffPhone(tenantCtx, phoneNumber) {
  if (!tenantCtx?.staff_directory?.length) return false;
  return tenantCtx.staff_directory.some(s => s.phone === phoneNumber);
}

export function getStaffMember(tenantCtx, phoneNumber) {
  if (!tenantCtx?.staff_directory?.length) return null;
  return tenantCtx.staff_directory.find(s => s.phone === phoneNumber) || null;
}
