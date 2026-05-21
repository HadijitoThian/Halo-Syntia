// lib/vision.js — Gemini 2.5 Flash vision/OCR (Pass 1).
// Pass 2 (interpretation in tenant context) is done by lib/llm.js callers.
//
// STATUS: Phase 4 scaffold. The full two-pass pipeline (with tenant Knowledge
// Pack interpretation) is wired in via lib/handler.js when media arrives.

import { logger } from './logger.js';

const DEFAULT_MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
const GENAI_BASE = 'https://generativelanguage.googleapis.com/v1beta';

const EXTRACTION_PROMPT = `You are a PURE OCR + DATA EXTRACTOR. You DO NOT interpret, recommend, or judge.

Output STRUCTURED PLAIN TEXT describing exactly what you see in the document/image.

Include, where present:
- Document type (transcript, report card, invoice, brochure, ID, receipt, screenshot, etc.)
- All visible text (verbatim)
- Tables (as Markdown-style rows)
- Numbers, dates, prices, scores
- Names of people, schools, companies, products
- Any logos / letterheads / stamps

Do NOT:
- Summarize or interpret meaning
- Recommend next steps
- Mention what is "missing"
- Add commentary

If the image is unclear, say "UNCLEAR" for that section and continue with what is legible.`;

export async function extractFromMedia({ buffer, mimeType }) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('GEMINI_API_KEY not configured');
  if (!buffer || !mimeType) throw new Error('extractFromMedia: buffer + mimeType required');

  const inlineData = {
    mime_type: mimeType,
    data: Buffer.isBuffer(buffer) ? buffer.toString('base64') : Buffer.from(buffer).toString('base64'),
  };

  const body = {
    contents: [{
      role: 'user',
      parts: [
        { text: EXTRACTION_PROMPT },
        { inline_data: inlineData },
      ],
    }],
    generationConfig: {
      temperature: 0.1,
      maxOutputTokens: 2048,
    },
  };

  const url = `${GENAI_BASE}/models/${DEFAULT_MODEL}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    logger.error('gemini.error', { status: res.status, error: json?.error?.message });
    throw new Error(`Gemini ${res.status}: ${json?.error?.message || 'unknown'}`);
  }
  const text = json?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('\n') || '';
  return text.trim();
}
