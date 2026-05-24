# Deployment guide — Railway

## Why Railway

- Single dashboard for Node service + managed Postgres + custom domain + secrets
- Auto-deploy from GitHub on push to `main`
- Hobby tier ~$5/mo covers the platform for v1
- Same provider Hadi already uses for other services

## Initial setup (one-time)

### 1. Create the project

1. Log in to https://railway.app
2. **New Project** → **Deploy from GitHub repo** → select `halo-syntia`
3. Railway auto-detects Node 20 + `Procfile` (`web: node server.js`)
4. **Add → Database → PostgreSQL**. Railway provisions a Postgres instance and injects `DATABASE_URL` automatically.

### 2. Run the schema

Option A — via Railway CLI (recommended):
```bash
railway login
railway link            # link to the project
railway connect Postgres
# now in psql shell:
\i schema.sql
\q
```

Option B — copy the contents of `schema.sql` and paste into Railway's SQL query console (Postgres → Data → Query).

### 3. Set environment variables

In the service settings → **Variables** tab, add:

| Variable | Value |
|---|---|
| `NODE_ENV` | `production` |
| `LOG_LEVEL` | `info` |
| `ENCRYPTION_KEY` | 64 hex chars (`openssl rand -hex 32`) |
| `JWT_SECRET` | random ≥32 chars (`openssl rand -base64 48`) |
| `ADMIN_EMAIL` | your admin email |
| `ADMIN_PASSWORD_HASH` | `node scripts/hash-password.js 'your-pw'` output |
| `ADMIN_NOTIFY_PHONE` | Hadi's WhatsApp (E.164, no `+`), e.g. `62818...` |
| `DEEPSEEK_API_KEY` | from https://platform.deepseek.com |
| `DEEPSEEK_MODEL` | `deepseek-chat` |
| `GEMINI_API_KEY` | from https://aistudio.google.com |
| `GEMINI_MODEL` | `gemini-2.5-flash` |
| `WEBHOOK_VERIFY_TOKEN` | random string (paste this same value into Meta later) |
| `META_APP_SECRET` | **REQUIRED in production** — App Secret from Meta Developer Console → Settings → Basic. Used to verify HMAC-SHA256 signature on every webhook POST. Without it, anyone with the webhook URL can spoof inbound messages. |
| `PLATFORM_WHATSAPP_PHONE_ID` | dedicated Halo Syntia number for admin alerts (demo-request → your WhatsApp). Optional but recommended. |
| `PLATFORM_WHATSAPP_TOKEN` | access token for the above. Encrypted nowhere — kept in Railway env only. |

> ⚠️ **`DATABASE_URL` is injected automatically** by Railway when you reference the Postgres plugin. Do not set it manually.

### 4. Custom domain

Service → **Settings** → **Networking** → **Custom Domain**:
- Add `halo.syntegra.co.id`
- Railway shows a CNAME target — add the CNAME at your DNS provider (Cloudflare / Niagahoster / etc.)
- Wait ~5 min for SSL provisioning
- Verify: `https://halo.syntegra.co.id/health` returns `{"status":"ok"}`

### 5. Configure Meta WhatsApp webhook

In **Meta for Developers** → your App → **WhatsApp** → **Configuration**:
- Callback URL: `https://halo.syntegra.co.id/webhook`
- Verify token: same as `WEBHOOK_VERIFY_TOKEN`
- Click **Verify and save**
- Subscribe to the `messages` webhook field

For each tenant: their phone number is registered separately in Meta Business Manager (see [`WHATSAPP_SETUP.md`](WHATSAPP_SETUP.md)).

## Day-to-day operations

### Deploying changes
- Push to `main` on GitHub → Railway rebuilds and deploys automatically
- ~1-2 minutes from push to live
- Watch logs in Railway dashboard during deploy

### Database migrations
- Add new migration to `migrations/00X_description.sql`
- Apply manually via Railway SQL console or `railway connect Postgres`
- Update `schema.sql` to reflect the current cumulative schema

### Adding a new tenant in production
1. Help the tenant register their WhatsApp Cloud API number (see [`WHATSAPP_SETUP.md`](WHATSAPP_SETUP.md))
2. Log in to `https://halo.syntegra.co.id/admin/login`
3. **+ Tenant Baru** → fill the form
4. Save → verify the bot replies to a test message from the tenant's number

### Scaling

- **Vertical**: Railway service settings → adjust CPU/memory
- **Horizontal**: Railway doesn't auto-scale on Hobby tier. For v2, switch to Pro tier for replicas.

### Backups

- Railway Postgres has automatic daily backups (retained 7 days on Hobby, 30 days on Pro)
- Manual export: `railway connect Postgres` then `pg_dump > backup-YYYY-MM-DD.sql`

## Security hardening (already enforced)

### Webhook signature verification
Every `POST /webhook` checks the `X-Hub-Signature-256` header against HMAC-SHA256 of the raw body, keyed by `META_APP_SECRET`. In production (`NODE_ENV=production`), missing secret = 500 error. In dev, missing secret logs a warning and skips the check.

If you see `meta_signature.invalid` in logs in production, the most common causes are:
- `META_APP_SECRET` env var doesn't match the App Secret in Meta Developer console (rotate one, mismatch happens)
- Someone is actively trying to spoof your webhook URL (good — we blocked them)

### Rate limits
In-memory sliding window, per IP per endpoint. Resets on Railway redeploy.

| Endpoint | Window | Max requests |
|---|---|---|
| `POST /demo-request` | 10 min | 5 |
| `POST /admin/login` | 10 min | 10 |
| `POST /app/login` | 10 min | 10 |

Excess returns `429 Too Many Requests` with `Retry-After` header.

### Multi-tenant isolation
Every `lib/db.js` helper takes `tenantId` as the first argument. Every `/app/*` and `/admin/tenants/:id/*` route extracts tenant ID from JWT or URL, NOT from request body. Direct DB enforcement: child tables have FK on `tenant_id` with `on delete cascade`.

### Token encryption
WhatsApp access tokens are AES-256-GCM encrypted at rest. `ENCRYPTION_KEY` must be 64 hex chars (32 bytes). **Losing this key permanently bricks all tenant tokens.** Back it up in a password manager + offline copy.

## Monitoring

### Health checks
- `GET /health` returns `{status:"ok", tenants_active:N}`
- Set up Better Uptime / UptimeRobot to hit this every 1-5 min

### Logs
- Railway dashboard → service → **Logs** tab
- Structured JSON output (one line per log event)
- Filter by `level:error` to find issues
- All logs auto-redact tokens/secrets via `lib/logger.js`

### Key metrics to watch
- `webhook.tenant.not_found` — incoming message for a phone_number_id we don't have a tenant for (misconfig)
- `tenant.token.decrypt_failed` — encrypted token can't be decrypted (ENCRYPTION_KEY changed?)
- `deepseek.error` / `gemini.error` — LLM provider issues
- `whatsapp.graph.error` — Meta API issues (token expired, rate limit, etc.)

## Rollback

- Railway → service → **Deployments** → click a previous deployment → **Redeploy**
- DB migrations are not auto-rolled back; manage forward-only

## Cost expectations

| Item | Hobby tier estimate |
|---|---|
| Railway service | $5/mo |
| Railway Postgres | included |
| DeepSeek API | ~$0.27 per 1M tokens (very cheap for chat) |
| Gemini API | ~$0.30 per 1M tokens (only when media arrives) |
| Meta WhatsApp | First 1000 conversations/mo free per tenant; pricing varies |
| Domain | ~Rp 200rb/year (already owned via syntegra.co.id) |

For 5 tenants at Pro tier averaging 1000 conversations/mo each, expect total infra cost < $15/mo. Revenue at 5 × Rp 399k = Rp ~2M/mo. Healthy unit economics.
