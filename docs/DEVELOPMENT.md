# Development guide

## Prerequisites

- **Node.js ≥ 20** (uses native fetch, `--env-file`, `--watch`)
- **Postgres ≥ 14** (local install OR Docker)
- **ngrok** (or Cloudflare Tunnel) — to expose local webhook to Meta during dev
- API keys: **DeepSeek**, **Google AI Studio (Gemini)**

## First-time setup

```bash
git clone <repo>
cd halo-syntia
npm install
```

### Postgres

Local install:
```bash
createdb halo_syntia
psql halo_syntia -f schema.sql
```

Or Docker:
```bash
docker run -d --name halo-pg \
  -e POSTGRES_PASSWORD=halo -e POSTGRES_DB=halo_syntia \
  -p 5432:5432 postgres:16
sleep 3
psql postgres://postgres:halo@localhost:5432/halo_syntia -f schema.sql
```

### Env file

```bash
cp .env.local.example .env.local
```

Fill in:

| Var | How to get |
|---|---|
| `DATABASE_URL` | From your local Postgres |
| `ENCRYPTION_KEY` | `openssl rand -hex 32` (64 hex chars) |
| `JWT_SECRET` | `openssl rand -base64 48` (≥32 chars) |
| `ADMIN_EMAIL` | Your email |
| `ADMIN_PASSWORD_HASH` | `node scripts/hash-password.js 'your-password'` |
| `DEEPSEEK_API_KEY` | https://platform.deepseek.com → API keys |
| `GEMINI_API_KEY` | https://aistudio.google.com/app/apikey |
| `WEBHOOK_VERIFY_TOKEN` | Any random string — also paste into Meta webhook config |

## Running locally

```bash
npm run dev
```

This runs `node --watch --env-file=.env.local server.js`. Edits auto-reload.

- Landing: http://localhost:3000
- Admin: http://localhost:3000/admin/login
- Health: http://localhost:3000/health

## Syntax check

```bash
npm run check
```

Runs `node --check` against every `.js` file. Use after editing or before committing.

## Exposing localhost to Meta (for webhook testing)

Meta requires a public HTTPS URL for webhook verification. Use **ngrok** during dev:

```bash
ngrok http 3000
# → Forwarding: https://abc123.ngrok-free.app -> http://localhost:3000
```

Then in your Meta Developer dashboard:
- Webhook callback URL: `https://abc123.ngrok-free.app/webhook`
- Verify token: must match `WEBHOOK_VERIFY_TOKEN` in `.env.local`

Save & verify. Meta hits `GET /webhook?hub.mode=subscribe&hub.verify_token=...&hub.challenge=...`. The server replies with the challenge if the token matches.

Subscribe to `messages` webhook field. Send a test message — you should see logs and a row in `messages` table.

## Creating your first tenant (local)

1. Open `http://localhost:3000/admin/login`. Log in.
2. **+ Tenant Baru** → fill the form:
   - Pick an industry template → leave Knowledge Pack / Scripts blank to auto-load the template defaults
   - Paste your WhatsApp `phone_number_id` and a fresh test `access_token`
   - Set `webhook_verify_token` (same value Meta will send)
   - Add a staff entry to `staff_directory_json`:
     ```json
     [{ "phone": "62812YOURPHONE", "name": "Your Name", "role": "Owner", "office_area": "Jakarta" }]
     ```
3. Save → redirected to the tenant edit page.
4. Test by sending a WhatsApp message to your test number. Check:
   - Logs show `tenant.resolve` hit
   - A row appears in `customers` table
   - A row appears in `messages` table
   - Bot replies back

## Generating landing images

The landing page uses FLUX 1.1 Pro images stored in `public/images/`. They are committed to git so the page renders out of the box. To regenerate:

```bash
DEEPINFRA_API_KEY=your-key node scripts/gen-images.js
```

The script reads the key from env; **never** hard-code it.

## Code layout principles

- **Multi-tenant safety**: every `lib/db.js` helper takes `tenantId` first
- **Plain ESM + native fetch** — no SDKs, no axios, no ORM
- **Server-rendered HTML**: admin pages are template literals in `lib/admin.js`. Tailwind via CDN.
- **Prompt composition** lives in `lib/prompt-composer.js`. Universal rules + tenant-specific blocks. Changes here change every tenant's bot behaviour — be careful.
- **Sales arc detection** in `lib/sales-arc.js`. Heuristic based on history + price keywords + profile completeness.
- **Logging**: use `import { logger } from './logger.js'`. Never `console.log` directly. Logger auto-redacts secrets.

## Common tasks

### Add a new env var
1. Add to `.env.local.example` with a comment
2. Add to `docs/DEPLOYMENT.md` (Railway env vars table)
3. Read it via `process.env.XYZ` at top of the consuming module
4. Validate at boot if required

### Add a new admin page
1. Add route registration inside `registerAdminRoutes(app)` in `lib/admin.js`
2. Add HTML render helper at bottom of the same file
3. Add a nav link via the `adminNav()` helper

### Change the system prompt
Edit `lib/prompt-composer.js`. The universal blocks (`UNIVERSAL_PHILOSOPHY`, `UNIVERSAL_MIRRORING`, `UNIVERSAL_PACING`, etc.) affect every tenant. Test against at least 3 industries before committing.

### Add an industry template
1. `mkdir industry-templates/<name>/`
2. Add 5 files: `business_profile.example.json`, `knowledge.example.md`, `sales_scripts.example.md`, `objection_handlers.example.md`, `readme.md`
3. Add the new option in `lib/admin.js` → `parseTenantForm.allowedIndustries`
4. Add the option to `views/landing.html` demo form
5. Add the option to the DB CHECK constraint in `schema.sql` + a migration

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| `ENCRYPTION_KEY must be 64 hex chars` | Run `openssl rand -hex 32` and paste the full 64-char output |
| Webhook returns 403 | `WEBHOOK_VERIFY_TOKEN` doesn't match what Meta sends |
| `tenant.resolve.miss` in logs | No tenant with that `phone_number_id` — verify the value in the tenants table |
| `Graph API 401` | WhatsApp token expired or wrong. Regenerate, save in admin, save will re-encrypt |
| DeepSeek/Gemini timeout | Network or rate limit. The clients use `AbortController` with 45s timeout. |
| Customer reply is generic | Knowledge pack empty or too short. Edit tenant → fill Knowledge Pack. |
| Same greeting twice | `isFreshSession` returned wrong value. Check messages table timestamps; the 60-min window is in `lib/db.js`. |
