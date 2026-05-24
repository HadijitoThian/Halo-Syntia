// lib/handler.js — Inbound message orchestration.
//
// CUSTOMER path:
//   1. Persist customer (create on first contact)
//   2. Log inbound + mark read
//   3. If media → two-pass (Gemini OCR → DeepSeek interpret with knowledge pack)
//   4. If text → silent profile extraction → composeSystemPrompt → generateCustomerReply
//   5. Send reply (max 2 bubbles) + log outbound
//
// STAFF path:
//   - Slash commands (/help, /queue, /profile, /leads, /scripts)
//   - "#REF-N <verdict>" → applyStaffVerdict (reformulate + send to customer)
//   - Media → two-pass extract + interpret (staff sees both)
//   - Plain text → generateStaffReply (full knowledge pack, up to 6 bubbles)

import { logger } from './logger.js';
import { isStaffPhone, getStaffMember } from './tenant.js';
import {
  upsertCustomer, getCustomer, logMessage, getRecentMessages, isFreshSession,
  listCustomers, isBotPaused,
} from './db.js';
import {
  markRead, sendReply, downloadMedia,
} from './whatsapp.js';
import {
  generateCustomerReply, generateStaffReply, callDeepSeek,
} from './llm.js';
import { composeSystemPrompt } from './prompt-composer.js';
import { runProfileExtraction } from './memory.js';
import { extractFromMedia } from './vision.js';
import {
  escalate, parseRefReply, applyStaffVerdict, listQueueForStaff,
} from './escalation.js';

// ---------------------------------------------------------------------------

export async function handleInboundMessage(tenantCtx, message, contact) {
  if (!tenantCtx || !message?.from) return;
  const from = message.from;

  // Best-effort: persist customer first so FK on messages holds.
  // Staff numbers also get a customers row (harmless, lets logMessage's FK work
  // for staff threads too).
  const profileName = contact?.profile?.name || null;
  await upsertCustomer(tenantCtx.id, from, {
    ...(profileName ? { name: profileName } : {}),
  });

  await logMessage(tenantCtx.id, {
    customer_phone: from,
    direction: 'inbound',
    content: message.text || (message.media ? `[${message.media.kind}]` : ''),
    media_type: message.type || 'text',
    media_id: message.media?.id || null,
    whatsapp_message_id: message.wamid || null,
  });

  markRead(tenantCtx, message.wamid).catch(() => {});

  try {
    if (isStaffPhone(tenantCtx, from)) {
      await handleStaffMessage(tenantCtx, message);
    } else {
      await handleCustomerMessage(tenantCtx, message);
    }
  } catch (err) {
    logger.error('handler.error', { tenant_id: tenantCtx.id, error: err.message, stack: err.stack });
  }
}

// =====================  CUSTOMER  =========================================

async function handleCustomerMessage(tenantCtx, message) {
  const phone = message.from;
  const freshSession = await isFreshSession(tenantCtx.id, phone, 60);

  // ---- Bot disabled at tenant level → log inbound only, do NOT reply -----
  // (tenant chose to use Halo Syntia as logging+manual reply tool only)
  if (tenantCtx.bot_enabled === false) {
    logger.info('handler.bot_disabled', { tenant_id: tenantCtx.id });
    return;
  }

  // ---- Media path: two-pass extraction + interpretation -----------------
  if (message.media) {
    return handleCustomerMedia(tenantCtx, message, freshSession);
  }

  const text = (message.text || '').trim();
  if (!text) return;

  // ---- Bot paused for this customer (human just replied manually) --------
  let customer = await getCustomer(tenantCtx.id, phone);
  if (isBotPaused(customer)) {
    logger.info('handler.bot_paused', { tenant_id: tenantCtx.id, until: customer.bot_paused_until });
    return; // Inbound already logged. Tenant staff is handling this thread.
  }

  // ---- Silent profile extraction (updates customer row in DB) -----------
  customer = await runProfileExtraction({ tenantCtx, customer, userText: text });

  // ---- Generate reply ---------------------------------------------------
  const history = await getRecentMessages(tenantCtx.id, phone, 20);
  const reply = await generateCustomerReply({
    tenantCtx, history, userText: text, customerProfile: customer, freshSession,
  });

  if (!reply) {
    logger.warn('handler.customer.empty_reply', { tenant_id: tenantCtx.id });
    return;
  }

  await sendReply(tenantCtx, phone, reply, { maxBubbles: 2 });
  await logMessage(tenantCtx.id, {
    customer_phone: phone, direction: 'outbound', content: reply, media_type: 'text',
  });
}

async function handleCustomerMedia(tenantCtx, message, freshSession) {
  const phone = message.from;
  const mediaKind = message.media.kind;

  // Stickers / audio / video → polite acknowledge; no extraction (vision = images + PDFs)
  const extractable = (mediaKind === 'image') ||
                      (mediaKind === 'document' && /pdf/i.test(message.media.mime || ''));
  if (!extractable) {
    await sendReply(tenantCtx, phone,
      `Saya terima ${humanKind(mediaKind)} 🙏 Untuk file jenis ini, tim kami akan bantu cek dan balas sebentar lagi.`,
      { maxBubbles: 1 });
    // Escalate so staff can handle
    const customer = await getCustomer(tenantCtx.id, phone);
    await escalate(tenantCtx, {
      customer_phone: phone,
      question_summary: `Customer mengirim ${mediaKind} (perlu review manual).`,
      media_type: mediaKind,
      original_media_id: message.media.id,
      area: customer?.profile_json?.area || null,
    });
    return;
  }

  // Acknowledge fast (customer doesn't wait silently while we extract)
  await sendReply(tenantCtx, phone,
    `Oke, saya cek dokumennya sebentar ya 🙏`,
    { maxBubbles: 1 });

  // Pass 1: download + Gemini OCR
  let extracted = '';
  try {
    const dl = await downloadMedia(tenantCtx, message.media.id);
    extracted = await extractFromMedia({ buffer: dl.buffer, mimeType: dl.mimeType });
  } catch (err) {
    logger.error('handler.media.extract_failed', { tenant_id: tenantCtx.id, error: err.message });
    await sendReply(tenantCtx, phone,
      'Maaf, dokumennya belum kebaca jelas. Boleh tolong kirim ulang atau ketik ringkasannya?',
      { maxBubbles: 1 });
    return;
  }

  // Pass 2: DeepSeek interprets WITH tenant knowledge pack + conversation context
  let customer = await getCustomer(tenantCtx.id, phone);
  const history = await getRecentMessages(tenantCtx.id, phone, 20);
  const userPretext = (message.text || '').trim();
  const userMsg = [
    userPretext ? `[Customer caption]: ${userPretext}` : '',
    '[Extracted from document]:',
    extracted,
  ].filter(Boolean).join('\n\n');

  const system = composeSystemPrompt({
    tenantCtx, mode: 'customer', freshSession, history,
    userText: userPretext, customerProfile: customer,
  });
  const messages = [
    { role: 'system', content: system + '\n\nThe customer just sent a document/image. Below is the EXTRACTED content (already OCR\'d). Respond to the customer normally — interpret the document in the context of their journey and the knowledge pack. Do NOT mention "OCR" or "extraction" to the customer.' },
    ...historyToMessages(history),
    { role: 'user', content: userMsg },
  ];

  let interpretReply = '';
  try {
    const { text } = await callDeepSeek(messages, { maxTokens: 700, temperature: 0.65 });
    interpretReply = text.trim();
  } catch (err) {
    logger.error('handler.media.interpret_failed', { tenant_id: tenantCtx.id, error: err.message });
  }

  if (!interpretReply) {
    // Fall back to escalation with the extracted preview
    await escalate(tenantCtx, {
      customer_phone: phone,
      question_summary: 'Customer mengirim dokumen; bot gagal menginterpretasi.',
      media_type: mediaKind,
      original_media_id: message.media.id,
      extracted_preview: extracted.slice(0, 1500),
      area: customer?.profile_json?.area || null,
    });
    await sendReply(tenantCtx, phone,
      'Dokumennya sudah saya teruskan ke tim. Kami balas sebentar lagi ya 🙏',
      { maxBubbles: 1 });
    return;
  }

  await sendReply(tenantCtx, phone, interpretReply, { maxBubbles: 2 });
  await logMessage(tenantCtx.id, {
    customer_phone: phone, direction: 'outbound', content: interpretReply, media_type: 'text',
    meta: { extracted_preview: extracted.slice(0, 500) },
  });
}

// =====================  STAFF  ============================================

async function handleStaffMessage(tenantCtx, message) {
  const phone = message.from;
  const staff = getStaffMember(tenantCtx, phone);
  const text = (message.text || '').trim();

  // ---- #REF-N <verdict> → route back to customer ------------------------
  const ref = parseRefReply(text);
  if (ref) {
    const result = await applyStaffVerdict(tenantCtx, ref);
    if (result.ok) {
      await sendReply(tenantCtx, phone,
        `✅ Diteruskan ke customer untuk #REF-${ref.id}.`,
        { maxBubbles: 1 });
    } else {
      await sendReply(tenantCtx, phone,
        `⚠️ Tidak bisa kirim #REF-${ref.id}: ${result.reason || 'unknown'}.`,
        { maxBubbles: 1 });
    }
    return;
  }

  // ---- Slash commands ---------------------------------------------------
  if (text.startsWith('/')) {
    await handleStaffCommand(tenantCtx, phone, staff, text);
    return;
  }

  // ---- Media → extract + show to staff ----------------------------------
  if (message.media) {
    return handleStaffMedia(tenantCtx, message, staff);
  }

  if (!text) return;

  // ---- Plain text → staff chat mode (full knowledge pack) ---------------
  const history = await getRecentMessages(tenantCtx.id, phone, 30);
  const freshSession = await isFreshSession(tenantCtx.id, phone, 60);
  const reply = await generateStaffReply({
    tenantCtx, history, userText: text, staffInfo: staff, freshSession,
  });
  if (!reply) return;

  await sendReply(tenantCtx, phone, reply, { maxBubbles: 6 });
  await logMessage(tenantCtx.id, {
    customer_phone: phone, direction: 'outbound', content: reply, media_type: 'text',
  });
}

async function handleStaffCommand(tenantCtx, phone, staff, text) {
  const [cmd, ...rest] = text.split(/\s+/);
  const arg = rest.join(' ').trim();

  switch (cmd.toLowerCase()) {
    case '/help': {
      await sendReply(tenantCtx, phone, helpText(tenantCtx), { maxBubbles: 2 });
      return;
    }
    case '/queue': {
      const queue = await listQueueForStaff(tenantCtx, phone);
      if (!queue.length) {
        await sendReply(tenantCtx, phone, '✅ Antrian kosong. Mantap.', { maxBubbles: 1 });
        return;
      }
      const lines = ['*Antrian eskalasi untuk kamu:*', ''];
      for (const e of queue) {
        lines.push(`#REF-${e.id} · ${e.customer_phone}`);
        lines.push(`  ${truncate(e.question_summary, 120)}`);
        lines.push('');
      }
      lines.push('Balas dengan format: `#REF-<n> <jawaban>` untuk diteruskan ke customer.');
      await sendReply(tenantCtx, phone, lines.join('\n'), { maxBubbles: 3 });
      return;
    }
    case '/profile': {
      if (!arg) {
        await sendReply(tenantCtx, phone, 'Format: `/profile <nomor>` (contoh: /profile 628123456789)', { maxBubbles: 1 });
        return;
      }
      const cust = await getCustomer(tenantCtx.id, arg);
      if (!cust) {
        await sendReply(tenantCtx, phone, `Belum ada customer dengan nomor ${arg}.`, { maxBubbles: 1 });
        return;
      }
      await sendReply(tenantCtx, phone, formatCustomerProfile(cust), { maxBubbles: 3 });
      return;
    }
    case '/leads': {
      const recent = await listCustomers(tenantCtx.id, { status: 'lead', limit: 15 });
      if (!recent.length) {
        await sendReply(tenantCtx, phone, 'Belum ada lead baru.', { maxBubbles: 1 });
        return;
      }
      const lines = ['*Lead terbaru:*', ''];
      for (const c of recent) {
        lines.push(`• ${c.name || '(tanpa nama)'} · ${c.phone_number}`);
        lines.push(`   ${new Date(c.last_active_at).toLocaleString('id-ID')}`);
      }
      await sendReply(tenantCtx, phone, lines.join('\n'), { maxBubbles: 3 });
      return;
    }
    case '/scripts': {
      if (!tenantCtx.sales_scripts) {
        await sendReply(tenantCtx, phone, 'Belum ada sales script di knowledge base.', { maxBubbles: 1 });
        return;
      }
      // List script headings
      const headings = tenantCtx.sales_scripts.match(/^#{1,3}\s+.+$/gm) || [];
      const lines = ['*Sales scripts tersedia:*', ''];
      for (const h of headings.slice(0, 30)) lines.push(`• ${h.replace(/^#+\s+/, '')}`);
      lines.push('', 'Pakai `/script <nama>` untuk ambil isi script.');
      await sendReply(tenantCtx, phone, lines.join('\n'), { maxBubbles: 3 });
      return;
    }
    case '/script': {
      if (!arg) {
        await sendReply(tenantCtx, phone, 'Format: `/script <nama>` (contoh: /script discovery)', { maxBubbles: 1 });
        return;
      }
      const found = findScriptSection(tenantCtx.sales_scripts || '', arg);
      if (!found) {
        await sendReply(tenantCtx, phone, `Script "${arg}" tidak ditemukan.`, { maxBubbles: 1 });
        return;
      }
      await sendReply(tenantCtx, phone, found, { maxBubbles: 6 });
      return;
    }
    default: {
      await sendReply(tenantCtx, phone, `Perintah tidak dikenal: ${cmd}. Ketik /help untuk daftar.`, { maxBubbles: 1 });
    }
  }
}

async function handleStaffMedia(tenantCtx, message, staff) {
  const phone = message.from;
  const mediaKind = message.media.kind;
  const extractable = (mediaKind === 'image') ||
                      (mediaKind === 'document' && /pdf/i.test(message.media.mime || ''));
  if (!extractable) {
    await sendReply(tenantCtx, phone,
      `Media ${mediaKind} diterima tapi tidak bisa di-extract otomatis (hanya image/PDF).`,
      { maxBubbles: 1 });
    return;
  }
  await sendReply(tenantCtx, phone, 'Lagi ekstrak dokumennya...', { maxBubbles: 1 });

  let extracted = '';
  try {
    const dl = await downloadMedia(tenantCtx, message.media.id);
    extracted = await extractFromMedia({ buffer: dl.buffer, mimeType: dl.mimeType });
  } catch (err) {
    logger.error('handler.staff.media.extract_failed', { tenant_id: tenantCtx.id, error: err.message });
    await sendReply(tenantCtx, phone, `Gagal ekstrak: ${err.message}`, { maxBubbles: 1 });
    return;
  }

  // Interpret in staff mode with full knowledge pack
  const history = await getRecentMessages(tenantCtx.id, phone, 20);
  const freshSession = false; // staff chat is always ongoing internal session
  const system = composeSystemPrompt({
    tenantCtx, mode: 'staff', freshSession, history,
  });
  const messages = [
    { role: 'system', content: system + '\n\nA staff member just sent you a document for analysis. Below is the EXTRACTED content. Provide a structured staff-mode summary: what the document is, key data points, and what it implies for the customer/lead context. Be precise and use the knowledge pack as ground truth.' },
    { role: 'user', content: `[Extracted]:\n${extracted}\n\n${staff?.name ? `Staff ${staff.name} requested analysis.` : ''}` },
  ];

  let interpretation = '';
  try {
    const { text } = await callDeepSeek(messages, { maxTokens: 1200, temperature: 0.4 });
    interpretation = text.trim();
  } catch (err) {
    interpretation = `Ekstraksi mentah:\n\n${extracted.slice(0, 2000)}`;
  }

  await sendReply(tenantCtx, phone, interpretation || 'Tidak ada hasil.', { maxBubbles: 6 });
  await logMessage(tenantCtx.id, {
    customer_phone: phone, direction: 'outbound', content: interpretation, media_type: 'text',
    meta: { extracted_preview: extracted.slice(0, 500) },
  });
}

// =====================  Helpers  ==========================================

function historyToMessages(history = []) {
  return history
    .filter(m => (m.content || '').trim())
    .map(m => ({
      role: m.direction === 'inbound' ? 'user' : 'assistant',
      content: m.content,
    }));
}

function humanKind(k) {
  switch (k) {
    case 'image': return 'gambarnya';
    case 'document': return 'dokumennya';
    case 'audio': return 'voice note-nya';
    case 'video': return 'videonya';
    case 'sticker': return 'stickernya';
    default: return 'filenya';
  }
}

function truncate(s, n) {
  if (!s) return '';
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function formatCustomerProfile(c) {
  const p = c.profile_json || {};
  const lines = [
    `*Profil — ${c.name || '(tanpa nama)'}*`,
    `Nomor: ${c.phone_number}`,
    `Status: ${c.status}`,
    `Bahasa: ${c.language_preference || '(belum)'}`,
    c.inquiry_for !== 'self' ? `Tanya untuk: ${c.inquiry_for}${c.subject_name ? ` (${c.subject_name})` : ''}` : '',
    `Last active: ${new Date(c.last_active_at).toLocaleString('id-ID')}`,
    '',
    '*Data terkumpul:*',
  ].filter(Boolean);
  const entries = Object.entries(p).filter(([, v]) => v != null && v !== '');
  if (entries.length) {
    for (const [k, v] of entries) lines.push(`• ${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`);
  } else {
    lines.push('(belum ada data terstruktur)');
  }
  if (c.notes) {
    lines.push('', '*Notes:*', c.notes);
  }
  return lines.join('\n');
}

function findScriptSection(md, name) {
  if (!md) return null;
  const lower = name.toLowerCase();
  // Split by H1/H2/H3 headings, find one whose heading text contains `name`
  const sections = md.split(/(?=^#{1,3}\s+)/m);
  for (const s of sections) {
    const firstLine = s.split('\n')[0] || '';
    if (firstLine.toLowerCase().includes(lower)) return s.trim();
  }
  return null;
}

function helpText(tenantCtx) {
  return [
    `*${tenantCtx.bot_name} — Staff Mode*`,
    '',
    'Perintah:',
    '• /help — menu ini',
    '• /queue — eskalasi yang menunggu kamu',
    '• /profile <nomor> — lihat profil customer',
    '• /leads — lead terbaru',
    '• /scripts — daftar sales scripts',
    '• /script <nama> — ambil isi script',
    '',
    'Reply eskalasi: `#REF-<n> <jawaban>`',
    '',
    'Atau ngobrol biasa — saya jawab pakai knowledge pack lengkap.',
  ].join('\n');
}
