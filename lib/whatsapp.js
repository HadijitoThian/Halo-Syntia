// lib/whatsapp.js — Meta WhatsApp Cloud API v21.0 wrapper.
// All functions take tenantCtx (whatsapp_phone_id + decrypted whatsapp_token).
// Native fetch only — no axios, no SDKs.

import { logger } from './logger.js';

const GRAPH_VERSION = 'v21.0';
const GRAPH_BASE = `https://graph.facebook.com/${GRAPH_VERSION}`;

const MAX_BUBBLE_CHARS = 4000; // WhatsApp limit is 4096; leave headroom

function authHeaders(tenantCtx) {
  if (!tenantCtx?.whatsapp_token) {
    throw new Error('whatsapp.send: tenantCtx.whatsapp_token missing or decrypt failed');
  }
  return {
    Authorization: `Bearer ${tenantCtx.whatsapp_token}`,
    'Content-Type': 'application/json',
  };
}

async function graphPost(tenantCtx, path, body) {
  const url = `${GRAPH_BASE}/${tenantCtx.whatsapp_phone_id}${path}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: authHeaders(tenantCtx),
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* keep null */ }
  if (!res.ok) {
    logger.error('whatsapp.graph.error', {
      tenant_id: tenantCtx.id, status: res.status, path,
      error: json?.error?.message || text?.slice(0, 300),
    });
    throw new Error(`Graph API ${res.status}: ${json?.error?.message || text?.slice(0, 200)}`);
  }
  return json;
}

// --- Send text -----------------------------------------------------------

export async function sendText(tenantCtx, to, body) {
  if (!body || !body.trim()) return null;
  return graphPost(tenantCtx, '/messages', {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'text',
    text: { preview_url: false, body: body.slice(0, 4096) },
  });
}

// --- Send media (by Meta media id OR external link) -----------------------

export async function sendImage(tenantCtx, to, { mediaId, link, caption }) {
  const image = mediaId ? { id: mediaId } : { link };
  if (caption) image.caption = caption.slice(0, 1024);
  return graphPost(tenantCtx, '/messages', {
    messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'image', image,
  });
}

export async function sendDocument(tenantCtx, to, { mediaId, link, caption, filename }) {
  const document = mediaId ? { id: mediaId } : { link };
  if (caption) document.caption = caption.slice(0, 1024);
  if (filename) document.filename = filename;
  return graphPost(tenantCtx, '/messages', {
    messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'document', document,
  });
}

export async function sendTemplate(tenantCtx, to, { name, languageCode = 'id', components = [] }) {
  return graphPost(tenantCtx, '/messages', {
    messaging_product: 'whatsapp',
    to,
    type: 'template',
    template: { name, language: { code: languageCode }, components },
  });
}

// --- Mark as read --------------------------------------------------------

export async function markRead(tenantCtx, messageId) {
  if (!messageId) return null;
  try {
    return await graphPost(tenantCtx, '/messages', {
      messaging_product: 'whatsapp',
      status: 'read',
      message_id: messageId,
    });
  } catch (err) {
    // Non-fatal
    logger.warn('whatsapp.markRead.failed', { tenant_id: tenantCtx.id, error: err.message });
    return null;
  }
}

// --- Media download (returns Buffer + mimeType) --------------------------

export async function downloadMedia(tenantCtx, mediaId) {
  // Step 1: fetch the media URL
  const metaRes = await fetch(`${GRAPH_BASE}/${mediaId}`, {
    headers: { Authorization: `Bearer ${tenantCtx.whatsapp_token}` },
  });
  if (!metaRes.ok) {
    const t = await metaRes.text();
    throw new Error(`media meta ${metaRes.status}: ${t.slice(0, 200)}`);
  }
  const meta = await metaRes.json();
  // Step 2: download the binary
  const binRes = await fetch(meta.url, {
    headers: { Authorization: `Bearer ${tenantCtx.whatsapp_token}` },
  });
  if (!binRes.ok) {
    const t = await binRes.text();
    throw new Error(`media bin ${binRes.status}: ${t.slice(0, 200)}`);
  }
  const arrayBuf = await binRes.arrayBuffer();
  return {
    buffer: Buffer.from(arrayBuf),
    mimeType: meta.mime_type || binRes.headers.get('content-type') || 'application/octet-stream',
    filename: meta.filename || null,
    sha256: meta.sha256 || null,
    fileSize: meta.file_size || arrayBuf.byteLength,
  };
}

// --- Media upload (returns Meta media id) --------------------------------

export async function uploadMedia(tenantCtx, { buffer, mimeType, filename }) {
  if (!buffer || !mimeType) throw new Error('uploadMedia: buffer + mimeType required');
  const form = new FormData();
  form.append('messaging_product', 'whatsapp');
  form.append('type', mimeType);
  const blob = new Blob([buffer], { type: mimeType });
  form.append('file', blob, filename || 'upload');
  const res = await fetch(`${GRAPH_BASE}/${tenantCtx.whatsapp_phone_id}/media`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tenantCtx.whatsapp_token}` }, // FormData sets its own content-type
    body: form,
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(`uploadMedia ${res.status}: ${json?.error?.message || 'unknown'}`);
  }
  return json.id;
}

// --- Auto-split + multi-bubble send --------------------------------------
// Customer mode: max 2 bubbles. Staff mode: up to 6.
// Supports a [[NEW MESSAGE]] split token the LLM can emit.

export function splitForWhatsapp(text, { maxBubbles = 2, maxChars = MAX_BUBBLE_CHARS } = {}) {
  if (!text) return [];
  // 1) Honour explicit split token
  let parts = text.split(/\[\[NEW MESSAGE\]\]/i).map(s => s.trim()).filter(Boolean);
  // 2) For any part still exceeding maxChars, split at paragraph -> sentence boundaries
  const out = [];
  for (const part of parts) {
    if (part.length <= maxChars) { out.push(part); continue; }
    let remaining = part;
    while (remaining.length > maxChars) {
      const slice = remaining.slice(0, maxChars);
      // Prefer a paragraph break, then sentence, then space
      let cut = slice.lastIndexOf('\n\n');
      if (cut < maxChars * 0.5) cut = slice.lastIndexOf('. ');
      if (cut < maxChars * 0.5) cut = slice.lastIndexOf(' ');
      if (cut <= 0) cut = maxChars;
      out.push(remaining.slice(0, cut).trim());
      remaining = remaining.slice(cut).trim();
    }
    if (remaining) out.push(remaining);
  }
  return out.slice(0, maxBubbles);
}

export async function sendReply(tenantCtx, to, text, { maxBubbles = 2 } = {}) {
  const bubbles = splitForWhatsapp(text, { maxBubbles });
  const sent = [];
  for (const bubble of bubbles) {
    try {
      const res = await sendText(tenantCtx, to, bubble);
      sent.push(res);
    } catch (err) {
      logger.error('whatsapp.sendReply.failed', { tenant_id: tenantCtx.id, error: err.message });
      break;
    }
  }
  return sent;
}

// --- Webhook payload helpers ---------------------------------------------

// Pulls the phone_number_id, message, and contact out of an inbound webhook payload.
// Returns null if the payload isn't a message event we can act on.
export function parseInboundEntry(body) {
  try {
    const entry = body?.entry?.[0];
    const change = entry?.changes?.[0];
    const value = change?.value;
    if (!value) return null;
    const phoneNumberId = value.metadata?.phone_number_id;
    const message = value.messages?.[0];
    const contact = value.contacts?.[0];
    const statuses = value.statuses; // delivery / read receipts (we just ack)
    return { phoneNumberId, message, contact, statuses, raw: value };
  } catch {
    return null;
  }
}

// Extract a normalized text + media descriptor from an inbound message object.
export function normalizeInboundMessage(message) {
  if (!message) return null;
  const base = {
    wamid: message.id,
    from: message.from,
    timestamp: message.timestamp,
    type: message.type,
    text: null,
    media: null,
  };
  switch (message.type) {
    case 'text':
      base.text = message.text?.body || '';
      break;
    case 'image':
      base.media = { kind: 'image', id: message.image?.id, mime: message.image?.mime_type, caption: message.image?.caption || '' };
      base.text = message.image?.caption || '';
      break;
    case 'document':
      base.media = { kind: 'document', id: message.document?.id, mime: message.document?.mime_type, filename: message.document?.filename, caption: message.document?.caption || '' };
      base.text = message.document?.caption || '';
      break;
    case 'audio':
      base.media = { kind: 'audio', id: message.audio?.id, mime: message.audio?.mime_type };
      break;
    case 'video':
      base.media = { kind: 'video', id: message.video?.id, mime: message.video?.mime_type, caption: message.video?.caption || '' };
      base.text = message.video?.caption || '';
      break;
    case 'sticker':
      base.media = { kind: 'sticker', id: message.sticker?.id, mime: message.sticker?.mime_type };
      break;
    case 'button':
      base.text = message.button?.text || '';
      break;
    case 'interactive':
      base.text = message.interactive?.button_reply?.title
               || message.interactive?.list_reply?.title
               || '';
      break;
    default:
      // unknown type — keep base
      break;
  }
  return base;
}
