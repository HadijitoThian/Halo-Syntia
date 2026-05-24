// lib/admin-notify.js — send platform-level WhatsApp alerts to Hadi.
// Uses PLATFORM_WHATSAPP_PHONE_ID + PLATFORM_WHATSAPP_TOKEN (a dedicated
// platform Meta number, separate from tenant numbers).
//
// Triggers:
//  - new demo request from landing page
//  - (future) tenant token expired, payment failed, etc.
//
// IMPORTANT: Meta requires the recipient to have messaged the platform
// number within the last 24 hours OR you must use an approved template.
// If those conditions don't hold, the send will fail silently — we log
// it but never throw, so the calling flow continues.

import { logger } from './logger.js';

const GRAPH = 'https://graph.facebook.com/v21.0';

export async function notifyAdmin(text) {
  const to = process.env.ADMIN_NOTIFY_PHONE;
  const phoneId = process.env.PLATFORM_WHATSAPP_PHONE_ID;
  const token = process.env.PLATFORM_WHATSAPP_TOKEN;

  if (!to || !phoneId || !token) {
    logger.info('admin_notify.skipped', { reason: 'platform_env_missing' });
    return { sent: false, reason: 'env_missing' };
  }
  if (!text || !text.trim()) {
    return { sent: false, reason: 'empty_text' };
  }

  try {
    const res = await fetch(`${GRAPH}/${phoneId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to,
        type: 'text',
        text: { preview_url: false, body: text.slice(0, 4096) },
      }),
    });
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      logger.warn('admin_notify.failed', { status: res.status, error: t.slice(0, 200) });
      return { sent: false, reason: `http_${res.status}` };
    }
    return { sent: true };
  } catch (err) {
    logger.warn('admin_notify.error', { error: err.message });
    return { sent: false, reason: 'network' };
  }
}

/** Format a demo request into a human-readable WhatsApp message. */
export function formatDemoRequestAlert(d) {
  return [
    '🔔 *Demo request baru — Halo Syntia*',
    '',
    `*Nama:* ${d.name}`,
    `*Bisnis:* ${d.business_name}`,
    `*WhatsApp:* ${d.whatsapp_phone}`,
    `*Industri:* ${d.industry || '-'}`,
    d.message ? `*Pesan:*\n${d.message}` : '',
    '',
    'Buka admin: https://halo.syntegra.co.id/admin/demo-requests',
  ].filter(Boolean).join('\n');
}
