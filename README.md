# Halo Syntia

**AI Sales Counselor 24/7 untuk SME Indonesia di WhatsApp.**

A multi-tenant, white-label WhatsApp AI sales counsellor platform. Indonesian SMEs subscribe, get a tenant-specific AI counsellor trained on their business (knowledge pack, sales scripts, staff directory, industry-specific rules), connect their Meta WhatsApp Business Cloud API number, and the bot handles inbound leads 24/7 — discovery, sales pitching, objection handling, lead qualification, and warm handover to human staff.

> Domain: `halo.syntegra.co.id` · Hosting: Railway · Owner: Syntegra

---

## What's in this repo

| Path | Purpose |
|---|---|
| `server.js` | Express app (webhook + landing + admin entry) |
| `lib/` | Multi-tenant engine — DB, crypto, tenant resolution, WhatsApp, LLM, handler, sales arc, memory, admin |
| `views/landing.html` | Public landing page (Tailwind CDN + Alpine) |
| `industry-templates/` | 4 starter templates: education, real_estate, automotive, saas |
| `schema.sql` · `migrations/` | Postgres schema (multi-tenant, all child tables `tenant_id` FK + indexes) |
| `public/images/` | FLUX-generated imagery for the landing page |
| `scripts/` | `hash-password.js` for bcrypt admin hash, `gen-images.js` for landing imagery |
| `docs/` | Onboarding, WhatsApp setup, deployment, development guides |

## Quick start (local dev)

> Prereqs: Node 20+, Postgres 14+ (local or Docker), accounts on DeepSeek + Google AI Studio + Meta Developer.

```bash
git clone <repo>
cd halo-syntia
npm install

# 1) Set up Postgres
createdb halo_syntia
psql halo_syntia -f schema.sql

# 2) Configure env
cp .env.local.example .env.local
# Edit .env.local:
#   - DATABASE_URL=postgres://...
#   - ENCRYPTION_KEY  (generate: openssl rand -hex 32)
#   - JWT_SECRET      (>= 32 chars)
#   - ADMIN_EMAIL + ADMIN_PASSWORD_HASH (generate hash via scripts/hash-password.js)
#   - DEEPSEEK_API_KEY, GEMINI_API_KEY
#   - WEBHOOK_VERIFY_TOKEN

# Generate bcrypt for admin password:
node scripts/hash-password.js 'your-admin-password'
# Paste the output as ADMIN_PASSWORD_HASH.

# 3) Run
npm run dev
# → http://localhost:3000  (landing)
# → http://localhost:3000/admin/login  (admin)
# → http://localhost:3000/health       (health)
# → POST http://localhost:3000/webhook (Meta posts here)
```

See [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) for local Meta webhook tunneling with `ngrok`.

## Deployment (Railway)

See [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) for the full Railway setup. TL;DR:

1. Create a Railway project, add a Postgres plugin.
2. Connect this GitHub repo. Railway auto-detects Node + `Procfile`.
3. Set env vars (same list as `.env.local.example`, minus `DATABASE_URL` which Railway injects).
4. Run `schema.sql` against the Railway Postgres (via `railway connect` or the SQL console).
5. Map domain `halo.syntegra.co.id` → Railway service.
6. Point Meta WhatsApp webhook to `https://halo.syntegra.co.id/webhook` with the `WEBHOOK_VERIFY_TOKEN` you set.

## Onboarding a new tenant

See [`docs/ONBOARDING.md`](docs/ONBOARDING.md). The high-level flow:

1. Sales call + demo (30 min)
2. Setup payment **Rp 2.500.000**
3. Knowledge pack interview (60-90 min)
4. WhatsApp Cloud API registration ([`docs/WHATSAPP_SETUP.md`](docs/WHATSAPP_SETUP.md))
5. Tenant created in admin dashboard
6. 1-week test phase + fine-tuning
7. Go-live + 4-week weekly check-ins

## Pricing

| Plan | Price | Includes |
|---|---|---|
| Setup (one-time) | **Rp 2.500.000** | Onboarding, WhatsApp registration assistance, initial training, 2 weeks fine-tuning |
| Basic | **Rp 199.000/mo** | 1 number, 500 conversations/mo, 2 staff seats, all 4 templates |
| Pro | **Rp 399.000/mo** | 1 number, unlimited conversations, 10 staff seats, vision OCR, escalation routing |
| Enterprise | Custom quote | Multi-number, agency, custom integrations |

## Tech stack (locked)

- Node 20+ ESM · Express 4 · `pg` (no ORM) · native `fetch` (no axios, no SDKs)
- DeepSeek `deepseek-chat` (text) · Gemini `gemini-2.5-flash` (vision/OCR)
- Postgres (Railway managed) · WhatsApp Cloud API v21.0
- Server-rendered HTML + Tailwind CDN + Alpine.js · bcryptjs + jsonwebtoken (HS256)

## Multi-tenant safety

**Every Postgres query is filtered by `tenant_id`.** Helpers in `lib/db.js` take `tenantId` as the first argument — no exceptions. Cross-tenant data leaks are catastrophic.

WhatsApp tokens are AES-256-GCM encrypted at rest using `ENCRYPTION_KEY`. Decryption only happens inside `lib/tenant.js` and `lib/whatsapp.js` at send time. The structured logger (`lib/logger.js`) auto-redacts any key containing `token`, `secret`, `password`, `api_key`, or `authorization`.

## License

Proprietary. © Syntegra.
