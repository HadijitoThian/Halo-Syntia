# CLAUDE.md — context for future Claude sessions

## What this is
**Halo Syntia** is a **multi-tenant, white-label WhatsApp AI sales counsellor platform** for Indonesian SMEs. One Railway deploy + one Postgres serves N tenant businesses. Each tenant brings their own Meta WhatsApp Cloud API number; inbound webhooks are routed by `phone_number_id` → tenant config in DB → tenant-specific system prompt → DeepSeek reply (with optional Gemini OCR for media).

This is **NOT** SpecTa Education AI. SpecTa was the single-tenant predecessor. Halo Syntia generalises the architecture so any SME (education, real estate, automotive, SaaS) can subscribe and be onboarded with their own knowledge pack, sales scripts, and staff directory.

Domain: `halo.syntegra.co.id` · Owner: Hadi · Hosting: Railway (Hobby) · DB: Railway Postgres.

## Locked tech decisions (do not deviate without asking)
- Node 20+ **ESM only** (`"type": "module"`)
- Express 4
- Raw `pg` (no ORM)
- **Native `fetch` only** — no axios, no openai SDK, no Gemini SDK
- DeepSeek `deepseek-chat` for text (customer + staff + extractor + reformulator)
- Gemini `gemini-2.5-flash` for vision/OCR pass 1; DeepSeek interprets pass 2
- Server-rendered HTML + Tailwind CDN + Alpine.js (no React/Next.js)
- bcryptjs + jsonwebtoken (HS256) for admin auth
- WhatsApp Cloud API v21.0

## Critical multi-tenant rule
**Every Postgres query is filtered by `tenant_id`.** Cross-tenant data leaks are catastrophic. Bake this into every helper. `lib/db.js` helpers take `tenantId` as the first arg — no exceptions.

WhatsApp tokens are AES-GCM encrypted at rest using `ENCRYPTION_KEY`. Decrypt only at call time. Never log decrypted tokens.

## Tenant routing flow
```
inbound POST /webhook
  → extract entry.changes[0].value.metadata.phone_number_id
  → tenants WHERE whatsapp_phone_id = $1
  → build tenantCtx (decrypted token, business_profile, knowledge, scripts, staff, area_routing, bot_name, language_default)
  → handleInboundMessage(tenantCtx, message)
  → all DB queries scoped by tenant_id
  → outbound via tenantCtx.whatsapp_token
```

## Default language
**Bahasa Indonesia** unless the customer or staff explicitly chooses English. Tenant override via `tenants.language_default`.

## Embedded sales philosophy (from SpecTa, battle-tested — see MASTER_PROMPT.md §7)
- 7-stage sales arc; **never lead with pricing**
- Anchor (comparable cost) BEFORE reveal (your price)
- Range first; full price table only when asked twice or warm-qualified
- Mirroring: energy / vocabulary / formality / emoji match
- Pacing: max 1 question per 2-3 turns
- Greet once per session (60-min freshness window) with Jakarta-time-of-day (Pagi/Siang/Sore/Malam)
- Banned generic-AI phrases ("Ada yang bisa saya bantu hari ini?")
- Parent/sibling/relative inquiry detection
- 4096-char WhatsApp limit auto-split + `[[NEW MESSAGE]]` self-split token
- Staff mode lifts customer-mode constraints; full knowledge pack access
- Vision two-pass: Gemini extracts → DeepSeek interprets with tenant knowledge

## Build phases (see MASTER_PROMPT.md §5)
0. Skeleton → 1. DB+tenancy → 2. WhatsApp+webhook → 3. Prompt+LLM → 4. Vision → 5. Handler → 6. Industry templates → 7. Landing → 8. Admin → 9. Docs.

## Hard nos
- ❌ TypeScript · ❌ axios · ❌ ORM · ❌ React/Vue/Next
- ❌ Skipping `tenant_id` filter on any query
- ❌ Logging tokens, passwords, or PII
- ❌ Hard-coded SpecTa references (this is white-label)
- ❌ `npm install` / deploys — Hadi handles that
- ❌ Creating GitHub repo — Hadi does that
- ❌ Leading with pricing in any sales arc behaviour

## Hadi's preferences
Honest gap analysis > optimistic reports. Options with trade-offs. Indonesian timezone (Asia/Jakarta). He pushes to GitHub manually and deploys to Railway manually. Default language for chat output is Bahasa Indonesia; English tech terms OK on the landing page.

## Where to read more
- `MASTER_PROMPT.md` — full build spec (single source of truth)
- `docs/ONBOARDING.md` — tenant onboarding playbook
- `docs/INDUSTRY_TEMPLATES.md` — how templates work
- `docs/WHATSAPP_SETUP.md` — Meta Cloud API registration
- `docs/DEPLOYMENT.md` — Railway setup
- `docs/DEVELOPMENT.md` — local dev workflow
