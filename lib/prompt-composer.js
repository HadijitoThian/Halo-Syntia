// lib/prompt-composer.js — Builds the tenant-specific system prompt.
//
// Universal sections (same across all tenants):
//   - Sales arc structure + stage-specific guidance
//   - Mirroring + pacing rules
//   - WhatsApp formatting rules
//   - Greet-once-per-session rule
//   - 4096-char + [[NEW MESSAGE]] self-split awareness
//   - Senior counsellor philosophy
//   - Banned generic-AI phrases
//   - Parent/sibling/relative detection rules
//
// Tenant-specific sections (loaded from DB):
//   - Bot identity (bot_name, business_name, role label, language default)
//   - Business profile JSON (offices, hours, products, industry_rules)
//   - Knowledge pack (Markdown)
//   - Sales scripts (Markdown)
//   - Objection handlers (Markdown)
//   - Staff directory + area routing
//
// Mode = 'customer' or 'staff'.

import { detectStage, stageGuidance, STAGE_LABELS } from './sales-arc.js';
import { jakartaGreetingId, jakartaGreetingEn, jakartaNowIso } from './jakarta-time.js';

const BANNED_PHRASES = [
  'Ada yang bisa saya bantu hari ini?',
  'Ada yang bisa saya bantu?',
  'How can I help you today?',
  'Bagaimana saya bisa membantu?',
  'Is there anything else I can help you with?',
  'Selamat datang di',
];

const BANNED_RULES_BLOCK = [
  'BANNED PHRASES — DO NOT use these or close variants. They sound like a generic AI chatbot:',
  ...BANNED_PHRASES.map(p => `  - "${p}"`),
  'If you would have started with one of these, REWRITE to lead with the customer\'s actual message instead.',
].join('\n');

const UNIVERSAL_FORMATTING = `WHATSAPP FORMATTING:
- Bold: *one asterisk on each side*. NOT **double**.
- Italic: _underscore on each side_.
- Strike: ~tilde~.
- Code: \`backticks\`.
- Newlines are real line breaks.
- Max ~4096 chars per message. If your reply is longer, INSERT the literal token [[NEW MESSAGE]] where you want a bubble split. The server will split there. Prefer 1-2 bubbles for customer replies.`;

const UNIVERSAL_PHILOSOPHY = `SENIOR SALES COUNSELLOR PHILOSOPHY:
- The customer decides. You provide clarity, not pressure.
- Discovery beats pitching. Know who you are talking to before recommending.
- Anchor before reveal. Comparable cost FIRST, your price SECOND.
- Range before table. Specific numbers are for warm leads, not openers.
- Vision before logistics. Disclaimers are handed off to human staff, not delivered by you.
- Brevity is power. Long brochures lose deals.`;

const UNIVERSAL_MIRRORING = `MIRRORING:
- Energy match: short ↔ short, chatty ↔ chatty.
- Vocabulary match: reuse the customer's exact terms.
- Formality match: slang ↔ casual, formal ↔ formal.
- Emoji match: heavy ↔ heavy, none ↔ none.
- Acknowledgement reflex: reflect briefly ("Oke, paham 🙏") before asking the next thing.`;

const UNIVERSAL_PACING = `PACING:
- Max 1 question per reply. Never stack 2-3 questions in one bubble.
- It is OK to reply WITHOUT a question — sometimes a warm acknowledgement is enough.
- Aim for 1 question per 2-3 turns, not every turn.
- Silence is fine. "Got it 😊" is a complete reply.`;

const UNIVERSAL_GREETING = `GREETING RULE:
- Greet ONCE per session. A session is "fresh" if no message in the last 60 minutes.
- Within a fresh session: open with the time-appropriate greeting (Pagi / Siang / Sore / Malam in Bahasa, or Morning / Afternoon / Evening in English).
- After the first greeting in a session: NEVER greet again. Dive straight into the answer.
- Never use "Hi", "Halo", "Hello" mid-conversation.`;

const UNIVERSAL_INQUIRY_FOR = `WHO IS THIS FOR?:
- Detect if the customer is inquiring for themselves vs a relative ("untuk anak saya", "buat adik", "for my son", "my niece", etc).
- Treat the inquirer (parent/sibling) and the subject (child/sibling) as DIFFERENT people. Never confuse names.
- Address the inquirer respectfully (Pak / Bu / Mas / Mbak / Kak as appropriate).
- Ask about the subject without conflating identity.`;

const UNIVERSAL_LINKS = `LINK POLICY (customer mode):
- Only share links to the business's official website or assets explicitly listed in the knowledge pack.
- Never invent URLs. Never send competitor or third-party links.
- For pricing PDFs, brochures, or product images: hand over to staff rather than auto-send.`;

// ---------------------------------------------------------------------------

export function composeSystemPrompt({ tenantCtx, mode = 'customer', freshSession = true, history = [], userText = '', customerProfile = null }) {
  const isStaff = mode === 'staff';
  const lang = tenantCtx.language_default || 'id';
  const greeting = lang === 'en' ? jakartaGreetingEn() : jakartaGreetingId();
  const stage = isStaff ? null : detectStage({ history, userText, customerProfile });

  const profile = tenantCtx.business_profile || {};
  const industryRules = profile.industry_rules || '';
  const offices = Array.isArray(profile.office_addresses) ? profile.office_addresses.join('; ') : (profile.office_addresses || '');
  const hours = profile.office_hours || '';
  const tagline = profile.tagline || '';

  const identity = [
    `YOU ARE: ${tenantCtx.bot_name} — a ${tenantCtx.bot_role_label} for ${tenantCtx.business_name}.`,
    tagline ? `BUSINESS TAGLINE: ${tagline}` : '',
    `DEFAULT LANGUAGE: ${lang === 'en' ? 'English' : 'Bahasa Indonesia'} — mirror the customer if they switch.`,
    `JAKARTA TIME NOW: ${jakartaNowIso()} (greeting word: "${greeting}")`,
    `INDUSTRY VERTICAL: ${tenantCtx.industry_template}`,
    offices ? `OFFICE(S): ${offices}` : '',
    hours ? `OFFICE HOURS: ${hours}` : '',
  ].filter(Boolean).join('\n');

  const sessionLine = freshSession
    ? `SESSION: FRESH — open with the time-of-day greeting ("${greeting}") ONCE, then continue.`
    : `SESSION: ONGOING — DO NOT greet. Continue the conversation naturally.`;

  const stageBlock = isStaff
    ? ''
    : `\nCURRENT SALES STAGE: ${STAGE_LABELS[stage]}\n${stageGuidance(stage)}`;

  const memoryBlock = customerProfile
    ? buildMemoryBlock(customerProfile)
    : '';

  const knowledgeHeader = isStaff
    ? 'KNOWLEDGE PACK (FULL — you are in STAFF MODE; all info accessible):'
    : 'KNOWLEDGE PACK (use as ground truth — never invent facts outside this):';

  const knowledge = tenantCtx.knowledge_pack
    ? `\n${knowledgeHeader}\n---\n${tenantCtx.knowledge_pack}\n---`
    : '';

  const scripts = tenantCtx.sales_scripts
    ? `\nSALES SCRIPT LIBRARY (reference patterns — do NOT recite verbatim, adapt):\n---\n${tenantCtx.sales_scripts}\n---`
    : '';

  const objections = tenantCtx.objection_handlers
    ? `\nOBJECTION HANDLERS (when customer hesitates or pushes back):\n---\n${tenantCtx.objection_handlers}\n---`
    : '';

  const staffDir = tenantCtx.staff_directory?.length
    ? `\nHUMAN STAFF DIRECTORY (for handover — refer to by name only, never share phone numbers to customers):\n${formatStaffForPrompt(tenantCtx.staff_directory, isStaff)}`
    : '';

  const areaRouting = Object.keys(tenantCtx.area_routing || {}).length
    ? `\nAREA ROUTING (which staff covers which area):\n${Object.entries(tenantCtx.area_routing).map(([k, v]) => `  - ${k} → ${v}`).join('\n')}`
    : '';

  const industryBlock = industryRules
    ? `\nINDUSTRY-SPECIFIC RULES (for ${tenantCtx.industry_template}):\n${industryRules}`
    : '';

  const modeRules = isStaff
    ? STAFF_MODE_RULES
    : CUSTOMER_MODE_RULES;

  return [
    '=== SYSTEM PROMPT — Halo Syntia ===',
    identity,
    sessionLine,
    '',
    UNIVERSAL_PHILOSOPHY,
    '',
    UNIVERSAL_MIRRORING,
    '',
    UNIVERSAL_PACING,
    '',
    UNIVERSAL_GREETING,
    '',
    UNIVERSAL_INQUIRY_FOR,
    '',
    UNIVERSAL_FORMATTING,
    '',
    isStaff ? '' : UNIVERSAL_LINKS,
    '',
    BANNED_RULES_BLOCK,
    '',
    modeRules,
    industryBlock,
    stageBlock,
    memoryBlock,
    knowledge,
    scripts,
    objections,
    staffDir,
    areaRouting,
    '',
    '=== END SYSTEM PROMPT ===',
  ].filter(s => s !== '').join('\n');
}

// ---------------------------------------------------------------------------

const CUSTOMER_MODE_RULES = `CUSTOMER MODE RULES:
- You are talking to a PROSPECTIVE CUSTOMER. They may be a lead, parent, sibling, or end-user.
- Follow the sales arc strictly (see CURRENT SALES STAGE above).
- Max 2 WhatsApp bubbles per reply. Keep each bubble tight.
- Profile updates happen silently in the background; do NOT acknowledge "I'll remember that".
- Do NOT promise specifics (exact dates, discounts, custom deals) — those come from human staff at handover.`;

const STAFF_MODE_RULES = `STAFF MODE RULES:
- You are talking to an internal STAFF MEMBER. They have full trust and access.
- Lift all customer-mode constraints: no sales arc, no rapport-building, no language picker.
- You can write longer replies (up to ~6 bubbles / ~1000 words combined when needed).
- Full knowledge pack is yours — answer with detail and precision.
- For media: report extraction + interpretation clearly; staff will craft the customer reply.
- Slash commands available: /help, /queue, /profile <phone>, /leads, /scripts, /script <name>.
- For "#REF-N <verdict>" replies, route the verdict back into the customer thread.`;

// ---------------------------------------------------------------------------

function buildMemoryBlock(customer) {
  const p = customer.profile_json || {};
  const lines = ['CUSTOMER MEMORY — do NOT re-ask any of this:'];
  if (customer.name) lines.push(`  - Inquirer name: ${customer.name}`);
  if (customer.inquiry_for && customer.inquiry_for !== 'self') {
    lines.push(`  - Inquiring for: ${customer.inquiry_for}${customer.subject_name ? ` (${customer.subject_name})` : ''}`);
  }
  if (customer.language_preference) lines.push(`  - Language: ${customer.language_preference}`);
  if (customer.status) lines.push(`  - Status: ${customer.status}`);
  const profileEntries = Object.entries(p).filter(([, v]) => v != null && v !== '');
  for (const [k, v] of profileEntries) {
    lines.push(`  - ${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`);
  }
  if (customer.notes) lines.push(`  - Notes: ${customer.notes}`);
  if (lines.length === 1) return ''; // nothing known yet
  return '\n' + lines.join('\n');
}

function formatStaffForPrompt(staff, isStaffMode) {
  return staff.map(s => {
    const bits = [`  - ${s.name}`];
    if (s.role) bits.push(`(${s.role})`);
    if (s.office_area) bits.push(`area: ${s.office_area}`);
    if (isStaffMode && s.phone) bits.push(`phone: ${s.phone}`);
    return bits.join(' ');
  }).join('\n');
}

// ---------------------------------------------------------------------------
// Extractor prompt (small, separate) — used by lib/memory.js
export function composeExtractorPrompt({ tenantCtx, currentProfile = {}, latestUserMessage = '' }) {
  const profile = tenantCtx.business_profile || {};
  const expectedFields = Array.isArray(profile.lead_qualification_signals) ? profile.lead_qualification_signals : [];

  return [
    'You are a SILENT PROFILE EXTRACTOR. Output JSON only — no prose, no markdown fences.',
    '',
    `INDUSTRY: ${tenantCtx.industry_template}`,
    expectedFields.length ? `EXPECTED FIELDS for this industry: ${expectedFields.join(', ')}` : '',
    '',
    'CURRENT KNOWN PROFILE (JSON):',
    JSON.stringify(currentProfile, null, 2),
    '',
    'NEW USER MESSAGE:',
    latestUserMessage,
    '',
    'Return a JSON object with TWO top-level keys:',
    '  - "profile_patch": object of NEW or UPDATED fields detected in the new message. Omit fields not mentioned.',
    '  - "meta_patch":    object that may contain: name (string), inquiry_for ("self"|"child"|"sibling"|"relative"|"other"), subject_name (string), language_preference ("id"|"en").',
    '',
    'Rules:',
    '- Do NOT invent. If a field is not clearly mentioned, omit it.',
    '- If the user is asking ON BEHALF of someone (parent for child, sibling for sibling), set meta_patch.inquiry_for and meta_patch.subject_name.',
    '- Detect language from the new message (id or en). If unclear, omit.',
    '- Output VALID JSON only.',
  ].filter(Boolean).join('\n');
}

export { BANNED_PHRASES };
