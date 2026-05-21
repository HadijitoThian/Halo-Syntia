// lib/sales-arc.js — 7-stage universal sales arc.
//
// Stage detection is heuristic based on recent message history.
// The arc is universal across industries (Education, Real Estate, Auto, SaaS);
// industry-specific behaviour is layered in via the prompt composer using
// tenant's business_profile.industry_rules.
//
// Stages (NEVER lead with pricing):
//   1. CURIOSITY & VIBE MATCH — warm acknowledge + ONE discovery question
//   2. DISCOVERY              — 3-7 turns, one question at a time
//   3. VISION CASTING         — paint the dream, NO pricing
//   4. MATCH-MAKING           — specific products that fit
//   5. PRE-PRICE ANCHORING    — compare to the alternative cost customer would face
//   6. PRICE REVEAL           — range first; full table only if asked TWICE
//   7. CLOSE & HANDOVER       — to human staff

export const STAGES = Object.freeze({
  CURIOSITY: 1,
  DISCOVERY: 2,
  VISION: 3,
  MATCH: 4,
  ANCHOR: 5,
  REVEAL: 6,
  CLOSE: 7,
});

export const STAGE_LABELS = {
  1: 'CURIOSITY_VIBE_MATCH',
  2: 'DISCOVERY',
  3: 'VISION_CASTING',
  4: 'MATCH_MAKING',
  5: 'PRE_PRICE_ANCHORING',
  6: 'PRICE_REVEAL',
  7: 'CLOSE_HANDOVER',
};

// Word lists for crude signal detection. Bahasa + English mix on purpose.
const PRICE_WORDS = /\b(harga|berapa|biaya|cost|price|tarif|fee|paket|bayar|cicilan|dp|down ?payment|installment)\b/i;
const READY_TO_BUY = /\b(beli|booking|daftar|sign ?up|pesan|order|tanda ?tangan|teken|book(ing)? ?slot|kapan bisa mulai|mau ambil)\b/i;
const OBJECTION = /\b(mahal|kemahalan|expensive|murah|cheaper|diskon|discount|terlalu|nggak yakin|ragu|maybe later|nanti dulu)\b/i;

// Detects current arc stage from message history + latest user text.
// `history` is chronological array from db.getRecentMessages.
export function detectStage({ history = [], userText = '', customerProfile = null } = {}) {
  const inboundCount = history.filter(m => m.direction === 'inbound').length;
  const outboundCount = history.filter(m => m.direction === 'outbound').length;

  // Stage 7 indicators
  if (READY_TO_BUY.test(userText)) return STAGES.CLOSE;

  // Stage 6 — explicit price ask
  if (PRICE_WORDS.test(userText)) {
    // Count how many times they've asked
    const pricePushes = history.filter(m => m.direction === 'inbound' && PRICE_WORDS.test(m.content || '')).length;
    if (pricePushes >= 1) return STAGES.REVEAL; // they've already asked at least once before
    return STAGES.ANCHOR; // first ask → anchor, then reveal next turn
  }

  // Objection on price after a reveal → back to anchor / reframe
  if (OBJECTION.test(userText) && hasRevealHappened(history)) return STAGES.ANCHOR;

  // Has enough profile to recommend?
  const profile = customerProfile?.profile_json || {};
  const profileKeysFilled = Object.keys(profile).filter(k => profile[k] != null && profile[k] !== '').length;

  // Very early — 0-1 turns
  if (inboundCount <= 1 && outboundCount === 0) return STAGES.CURIOSITY;
  if (inboundCount <= 3 && profileKeysFilled < 3) return STAGES.DISCOVERY;
  if (profileKeysFilled >= 3 && profileKeysFilled < 5) return STAGES.VISION;
  if (profileKeysFilled >= 5) return STAGES.MATCH;

  return STAGES.DISCOVERY;
}

function hasRevealHappened(history) {
  return history.some(m => m.direction === 'outbound' && /\bRp\s?[0-9]/i.test(m.content || ''));
}

export function stageGuidance(stage) {
  switch (stage) {
    case STAGES.CURIOSITY:
      return [
        'STAGE: CURIOSITY & VIBE MATCH.',
        '- Greet warmly (only if fresh session — see greeting rules).',
        '- Acknowledge briefly. Mirror their vibe (energy, formality, emoji).',
        '- Ask ONE open discovery question. Never two. Never pricing yet.',
      ].join('\n');
    case STAGES.DISCOVERY:
      return [
        'STAGE: DISCOVERY.',
        '- One question per reply, max. Reflect what they said before asking next.',
        '- Goal: understand who they are, what they need, timing, constraints.',
        '- Do NOT recommend specific products yet. Do NOT mention pricing.',
      ].join('\n');
    case STAGES.VISION:
      return [
        'STAGE: VISION CASTING.',
        '- Paint a vivid picture of the outcome they want. Emotional + concrete.',
        '- Use language they used. Keep it short and warm.',
        '- Still NO pricing. Optionally one follow-up question.',
      ].join('\n');
    case STAGES.MATCH:
      return [
        'STAGE: MATCH-MAKING.',
        '- Recommend 1-2 specific products/services that fit their profile.',
        '- Explain WHY each fits. Tie back to what they said.',
        '- Still avoid leading with price. If price comes up, transition to ANCHOR.',
      ].join('\n');
    case STAGES.ANCHOR:
      return [
        'STAGE: PRE-PRICE ANCHORING.',
        '- Before revealing price, anchor to a comparable cost they would otherwise pay.',
        '- Use a concrete comparison ("biaya kuliah dalam negeri 4 tahun = Rp X", "sewa rumah setahun = Rp Y", "biaya iklan manual per bulan = Rp Z").',
        '- Then transition into a price range, NOT a full table.',
      ].join('\n');
    case STAGES.REVEAL:
      return [
        'STAGE: PRICE REVEAL.',
        '- Give a clear range first. If they push for specifics, then drill into 1-2 numbers.',
        '- Do NOT dump a full price table unless explicitly requested twice.',
        '- Frame pricing as the next step toward their stated outcome, not a barrier.',
      ].join('\n');
    case STAGES.CLOSE:
      return [
        'STAGE: CLOSE & HANDOVER.',
        '- Acknowledge their interest. Confirm one concrete next step (call slot / visit / form).',
        '- Hand over to a human staff member by name (from staff_directory). NEVER promise specifics the staff has not approved.',
        '- Keep it short and warm. Disclaimers come from human staff, not from you.',
      ].join('\n');
    default:
      return '';
  }
}
