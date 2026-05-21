// lib/llm.js — DeepSeek wrapper (OpenAI-compatible REST).
// Native fetch only. Tenant-aware via composeSystemPrompt.

import { logger } from './logger.js';
import { composeSystemPrompt, composeExtractorPrompt } from './prompt-composer.js';

const DEFAULT_MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-chat';
const DEFAULT_BASE = process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';

// ---------- Low-level call ------------------------------------------------

export async function callDeepSeek(messages, {
  model = DEFAULT_MODEL,
  maxTokens = 800,
  temperature = 0.7,
  responseFormat = null,    // pass { type: 'json_object' } for extractor
  timeoutMs = 45000,
} = {}) {
  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey) throw new Error('DEEPSEEK_API_KEY not configured');

  const body = {
    model,
    messages,
    max_tokens: maxTokens,
    temperature,
  };
  if (responseFormat) body.response_format = responseFormat;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);

  try {
    const res = await fetch(`${DEFAULT_BASE}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      logger.error('deepseek.error', { status: res.status, error: json?.error?.message });
      throw new Error(`DeepSeek ${res.status}: ${json?.error?.message || 'unknown'}`);
    }
    const text = json?.choices?.[0]?.message?.content || '';
    return { text, usage: json?.usage || null };
  } finally {
    clearTimeout(timer);
  }
}

// ---------- History → OpenAI messages format ------------------------------

function historyToMessages(history = []) {
  // history rows: { direction: 'inbound'|'outbound', content, ... }
  return history
    .filter(m => (m.content || '').trim())
    .map(m => ({
      role: m.direction === 'inbound' ? 'user' : 'assistant',
      content: m.content,
    }));
}

// ---------- Customer reply ------------------------------------------------

export async function generateCustomerReply({ tenantCtx, history, userText, customerProfile, freshSession }) {
  const system = composeSystemPrompt({
    tenantCtx, mode: 'customer', freshSession, history, userText, customerProfile,
  });
  const messages = [
    { role: 'system', content: system },
    ...historyToMessages(history),
    { role: 'user', content: userText },
  ];
  try {
    const { text } = await callDeepSeek(messages, { maxTokens: 600, temperature: 0.75 });
    return text.trim();
  } catch (err) {
    logger.error('llm.customer_reply.failed', { tenant_id: tenantCtx.id, error: err.message });
    return null;
  }
}

// ---------- Staff reply ---------------------------------------------------

export async function generateStaffReply({ tenantCtx, history, userText, staffInfo, freshSession }) {
  let system = composeSystemPrompt({
    tenantCtx, mode: 'staff', freshSession, history, userText,
  });
  if (staffInfo?.name) {
    system += `\n\nSTAFF IDENTITY: You are talking to *${staffInfo.name}*${staffInfo.role ? ` (${staffInfo.role})` : ''}${staffInfo.office_area ? `, area ${staffInfo.office_area}` : ''}. Address them by first name.`;
  }
  const messages = [
    { role: 'system', content: system },
    ...historyToMessages(history),
    { role: 'user', content: userText },
  ];
  try {
    const { text } = await callDeepSeek(messages, { maxTokens: 1200, temperature: 0.6 });
    return text.trim();
  } catch (err) {
    logger.error('llm.staff_reply.failed', { tenant_id: tenantCtx.id, error: err.message });
    return null;
  }
}

// ---------- Profile extraction (silent JSON pass) -------------------------

export async function extractProfileUpdate({ tenantCtx, currentProfile = {}, latestUserMessage }) {
  const system = composeExtractorPrompt({ tenantCtx, currentProfile, latestUserMessage });
  const messages = [
    { role: 'system', content: system },
    { role: 'user', content: latestUserMessage },
  ];
  try {
    const { text } = await callDeepSeek(messages, {
      maxTokens: 400, temperature: 0.1,
      responseFormat: { type: 'json_object' },
    });
    const parsed = safeJson(text);
    if (!parsed || typeof parsed !== 'object') return { profile_patch: {}, meta_patch: {} };
    return {
      profile_patch: parsed.profile_patch && typeof parsed.profile_patch === 'object' ? parsed.profile_patch : {},
      meta_patch:    parsed.meta_patch    && typeof parsed.meta_patch    === 'object' ? parsed.meta_patch    : {},
    };
  } catch (err) {
    logger.warn('llm.extract.failed', { tenant_id: tenantCtx.id, error: err.message });
    return { profile_patch: {}, meta_patch: {} };
  }
}

// ---------- Reformulate staff verdict → customer reply --------------------

export async function reformulateStaffReply({ tenantCtx, history, staffVerdict, contextNote = '' }) {
  const system = composeSystemPrompt({
    tenantCtx, mode: 'customer', freshSession: false, history,
  });
  const extra = [
    '',
    'TASK: A human staff member just provided a VERDICT for the customer. Rephrase it in YOUR voice (warm, on-brand, in the customer\'s language and energy).',
    contextNote ? `CONTEXT NOTE: ${contextNote}` : '',
    '',
    'STAFF VERDICT:',
    staffVerdict,
  ].filter(Boolean).join('\n');
  const messages = [
    { role: 'system', content: system + '\n' + extra },
    ...historyToMessages(history),
    { role: 'user', content: '[staff verdict — please send to customer]' },
  ];
  try {
    const { text } = await callDeepSeek(messages, { maxTokens: 500, temperature: 0.6 });
    return text.trim();
  } catch (err) {
    logger.error('llm.reformulate.failed', { tenant_id: tenantCtx.id, error: err.message });
    return staffVerdict; // fall back to raw verdict
  }
}

// ---------- helpers -------------------------------------------------------

function safeJson(s) {
  if (!s) return null;
  try { return JSON.parse(s); } catch { /* try strip fences */ }
  const m = s.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch { return null; } }
  return null;
}
