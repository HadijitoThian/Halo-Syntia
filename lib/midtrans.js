// lib/midtrans.js — Midtrans Snap integration for one-time tenant setup invoices.
//
// Per-transaction X-Override-Notification points Midtrans at THIS app only,
// leaving the platform's other (separate) Midtrans dashboard notification URL
// untouched. Native fetch only; no Midtrans SDK.

import crypto from 'node:crypto';
import { logger } from './logger.js';

export const SETUP_FEE_IDR = 2500000;

function isProduction() {
  return String(process.env.MIDTRANS_IS_PRODUCTION || '').toLowerCase() === 'true';
}

function snapBaseUrl() {
  return isProduction()
    ? 'https://app.midtrans.com/snap/v1'
    : 'https://app.sandbox.midtrans.com/snap/v1';
}

function serverKey() {
  const key = process.env.MIDTRANS_SERVER_KEY;
  if (!key) throw new Error('MIDTRANS_SERVER_KEY not configured');
  return key;
}

function authHeader() {
  // HTTP Basic with the server key as username and an empty password.
  return 'Basic ' + Buffer.from(serverKey() + ':').toString('base64');
}

// order_id scheme: halo-setup-<tenantId>-<timestamp>
export function parseTenantIdFromOrderId(orderId) {
  const m = /^halo-setup-(\d+)-\d+$/.exec(String(orderId || ''));
  return m ? parseInt(m[1], 10) : null;
}

export async function createSetupPaymentLink(tenant, { amount = SETUP_FEE_IDR } = {}) {
  const notifyUrl = process.env.MIDTRANS_NOTIFY_URL;
  if (!notifyUrl) throw new Error('MIDTRANS_NOTIFY_URL not configured');

  const orderId = `halo-setup-${tenant.id}-${Date.now()}`;
  const payload = {
    transaction_details: { order_id: orderId, gross_amount: amount },
    item_details: [{ id: 'halo-setup', price: amount, quantity: 1, name: 'Halo Syntia — Setup & Onboarding' }],
    customer_details: { first_name: String(tenant.business_name || 'Tenant').slice(0, 50) },
    credit_card: { secure: true },
  };

  const res = await fetch(`${snapBaseUrl()}/transactions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'Authorization': authHeader(),
      'X-Override-Notification': notifyUrl,
    },
    body: JSON.stringify(payload),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.redirect_url) {
    const reason = data.error_messages?.join(', ') || data.status_message || `HTTP ${res.status}`;
    logger.error('midtrans.create.failed', { tenant_id: tenant.id, status: res.status, reason });
    throw new Error('Gagal membuat payment link Midtrans: ' + reason);
  }

  logger.info('midtrans.create.ok', { tenant_id: tenant.id, order_id: orderId });
  return { orderId, token: data.token, redirectUrl: data.redirect_url };
}

export function verifyNotification(body) {
  const { order_id, status_code, gross_amount, signature_key } = body || {};
  if (!order_id || !status_code || gross_amount == null || !signature_key) return false;
  const expected = crypto
    .createHash('sha512')
    .update(`${order_id}${status_code}${gross_amount}${serverKey()}`)
    .digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signature_key));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function isPaidNotification(body) {
  const status = body?.transaction_status;
  if (status === 'settlement') return true;
  if (status === 'capture' && (body?.fraud_status === 'accept' || body?.fraud_status == null)) return true;
  return false;
}
