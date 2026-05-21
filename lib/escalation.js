// lib/escalation.js — Staff handover routing.
//
// STATUS: Phase 5 scaffold. The full flow (#REF-N reply routing, area-based
// staff selection, customer notification, escalation lifecycle) lands when
// the handler is fleshed out.

import {
  createEscalation, getEscalation, resolveEscalation, listOpenEscalations,
} from './db.js';
import { sendReply } from './whatsapp.js';
import { reformulateStaffReply } from './llm.js';
import { logger } from './logger.js';

// Decide which staff phone to escalate to. Priority:
//   1. Area-based routing if the customer's area is known
//   2. First staff in directory with role matching "counselor"/"sales" etc.
//   3. First staff in directory
export function selectStaffPhone(tenantCtx, { area = null } = {}) {
  if (area && tenantCtx.area_routing && tenantCtx.area_routing[area]) {
    return tenantCtx.area_routing[area];
  }
  const dir = tenantCtx.staff_directory || [];
  if (!dir.length) return null;
  return dir[0].phone;
}

export async function escalate(tenantCtx, {
  customer_phone, question_summary, media_type = null, original_media_id = null,
  extracted_preview = null, area = null,
}) {
  const staffPhone = selectStaffPhone(tenantCtx, { area });
  if (!staffPhone) {
    logger.warn('escalation.no_staff', { tenant_id: tenantCtx.id });
    return null;
  }
  const row = await createEscalation(tenantCtx.id, {
    customer_phone, question_summary, media_type, original_media_id,
    staff_phone: staffPhone, extracted_preview,
  });
  // Notify staff with a reply-routing reference token
  const ref = `#REF-${row.id}`;
  const lines = [
    `*Eskalasi baru ${ref}*`,
    `Customer: ${customer_phone}`,
    `Pertanyaan: ${question_summary}`,
  ];
  if (extracted_preview) {
    lines.push('', 'Ekstraksi (preview):', extracted_preview.slice(0, 1200));
  }
  lines.push('', `Balas "${ref} <jawaban>" untuk diteruskan ke customer.`);
  await sendReply(tenantCtx, staffPhone, lines.join('\n'), { maxBubbles: 6 });
  return row;
}

// Parse "#REF-N rest of reply" from staff text. Returns { id, verdict } or null.
export function parseRefReply(text) {
  if (!text) return null;
  const m = text.match(/^#REF-(\d+)\s+([\s\S]+)$/i);
  if (!m) return null;
  return { id: parseInt(m[1], 10), verdict: m[2].trim() };
}

export async function applyStaffVerdict(tenantCtx, { id, verdict }) {
  const row = await getEscalation(tenantCtx.id, id);
  if (!row) return { ok: false, reason: 'not_found' };
  if (row.status !== 'waiting') return { ok: false, reason: `status_${row.status}` };

  // Reformulate verdict into a customer-tone reply via DeepSeek
  const customerReply = await reformulateStaffReply({
    tenantCtx, history: [], staffVerdict: verdict,
    contextNote: `Original question: ${row.question_summary}`,
  });
  await sendReply(tenantCtx, row.customer_phone, customerReply, { maxBubbles: 2 });
  await resolveEscalation(tenantCtx.id, id, {
    staff_reply: verdict, customer_reply: customerReply, status: 'answered',
  });
  return { ok: true, customer_reply: customerReply };
}

export async function listQueueForStaff(tenantCtx, staffPhone) {
  return listOpenEscalations(tenantCtx.id, staffPhone);
}
