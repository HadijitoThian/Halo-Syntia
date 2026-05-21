// lib/memory.js — Profile extraction + merge.
// After every customer text message, run extractor to silently update the
// customer's structured profile in the DB.

import { extractProfileUpdate } from './llm.js';
import { upsertCustomer } from './db.js';
import { logger } from './logger.js';

// Deep-ish merge: shallow keys only, but skip null/empty values.
function mergeProfile(current = {}, patch = {}) {
  const out = { ...current };
  for (const [k, v] of Object.entries(patch)) {
    if (v == null) continue;
    if (typeof v === 'string' && !v.trim()) continue;
    out[k] = v;
  }
  return out;
}

// Sanitise meta patch values against allowed enums.
function sanitizeMeta(meta = {}) {
  const out = {};
  if (typeof meta.name === 'string' && meta.name.trim()) out.name = meta.name.trim().slice(0, 80);
  if (['self','child','sibling','relative','other'].includes(meta.inquiry_for)) out.inquiry_for = meta.inquiry_for;
  if (typeof meta.subject_name === 'string' && meta.subject_name.trim()) out.subject_name = meta.subject_name.trim().slice(0, 80);
  if (['id','en'].includes(meta.language_preference)) out.language_preference = meta.language_preference;
  return out;
}

export async function runProfileExtraction({ tenantCtx, customer, userText }) {
  if (!userText || !userText.trim()) return customer;
  try {
    const { profile_patch, meta_patch } = await extractProfileUpdate({
      tenantCtx,
      currentProfile: customer?.profile_json || {},
      latestUserMessage: userText,
    });
    const cleanMeta = sanitizeMeta(meta_patch);
    const mergedProfile = mergeProfile(customer?.profile_json, profile_patch);
    const updated = await upsertCustomer(tenantCtx.id, customer.phone_number, {
      ...cleanMeta,
      profile_json: mergedProfile,
    });
    return updated;
  } catch (err) {
    logger.warn('memory.extract.failed', { tenant_id: tenantCtx.id, error: err.message });
    return customer;
  }
}
