// server.js — Halo Syntia Express app
// - Multi-tenant WhatsApp webhook (signature-verified)
// - Landing + demo-request (rate-limited + admin notification)
// - Admin & client dashboard routes
// - Legal pages (/terms, /privacy)
//
// Returns 200 to Meta within 5s; actual message processing is deferred via setImmediate.

import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { logger } from './lib/logger.js';
import { resolveTenant, invalidateTenantCache } from './lib/tenant.js';
import { parseInboundEntry, normalizeInboundMessage } from './lib/whatsapp.js';
import { pool, countActiveTenants, createDemoRequest, markTenantSetupPaid } from './lib/db.js';
import { verifyNotification, isPaidNotification, parseTenantIdFromOrderId } from './lib/midtrans.js';
import { handleInboundMessage } from './lib/handler.js';
import { registerAdminRoutes } from './lib/admin.js';
import { registerAppRoutes } from './lib/app-routes.js';
import { metaSignatureMiddleware } from './lib/meta-signature.js';
import { rateLimit } from './lib/rate-limit.js';
import { notifyAdmin, formatDemoRequestAlert } from './lib/admin-notify.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = parseInt(process.env.PORT || '3000', 10);

const app = express();
app.disable('x-powered-by');

// Behind Railway / Cloudflare → trust X-Forwarded-For so req.ip is real IP.
// Limit to 1 hop to prevent IP spoofing.
app.set('trust proxy', 1);

// ---------- Body parsers --------------------------------------------------
// IMPORTANT: /webhook needs RAW body for signature verification.
// Mount it BEFORE express.json() and use a dedicated raw parser.

app.post('/webhook',
  express.raw({ type: '*/*', limit: '2mb' }),
  metaSignatureMiddleware, // verifies X-Hub-Signature-256, then parses JSON onto req.body
  (req, res) => {
    res.sendStatus(200);

    setImmediate(async () => {
      try {
        const parsed = parseInboundEntry(req.body);
        if (!parsed?.phoneNumberId) return;
        if (parsed.statuses && !parsed.message) return;
        if (!parsed.message) return;

        const tenantCtx = await resolveTenant(parsed.phoneNumberId);
        if (!tenantCtx) {
          logger.warn('webhook.tenant.not_found', { phone_number_id: parsed.phoneNumberId });
          return;
        }

        const normalized = normalizeInboundMessage(parsed.message);
        if (!normalized) return;

        await handleInboundMessage(tenantCtx, normalized, parsed.contact);
      } catch (err) {
        logger.error('webhook.handler.error', { error: err.message, stack: err.stack });
      }
    });
  }
);

// All other routes use parsed body
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));
app.use('/public', express.static(path.join(__dirname, 'public'), { maxAge: '7d' }));

// ---------- Midtrans payment notification ----------------------------------
// Receives notifications ONLY for invoices this app created (per-transaction
// X-Override-Notification). Signature is verified against MIDTRANS_SERVER_KEY.
app.post('/midtrans/notify', (req, res) => {
  const body = req.body || {};
  if (!verifyNotification(body)) {
    logger.warn('midtrans.notify.bad_signature', { order_id: body.order_id });
    return res.sendStatus(403);
  }
  res.sendStatus(200); // ack immediately; Midtrans only needs a 200

  setImmediate(async () => {
    const tenantId = parseTenantIdFromOrderId(body.order_id);
    if (!tenantId) {
      logger.warn('midtrans.notify.unknown_order', { order_id: body.order_id });
      return;
    }
    if (!isPaidNotification(body)) {
      logger.info('midtrans.notify.status', { tenant_id: tenantId, order_id: body.order_id, status: body.transaction_status });
      return;
    }
    try {
      await markTenantSetupPaid(tenantId);
      invalidateTenantCache();
      logger.info('midtrans.notify.paid', { tenant_id: tenantId, order_id: body.order_id });
    } catch (err) {
      logger.error('midtrans.notify.error', { tenant_id: tenantId, error: err.message });
    }
  });
});

// ---------- Health ---------------------------------------------------------

app.get('/health', async (_req, res) => {
  let tenants = -1;
  try { tenants = await countActiveTenants(); } catch { /* db may not be reachable */ }
  res.json({ status: 'ok', tenants_active: tenants, time: new Date().toISOString() });
});

// ---------- Landing --------------------------------------------------------

app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'landing.html'));
});

// Legal pages
app.get('/terms', (_req, res) => res.sendFile(path.join(__dirname, 'views', 'terms.html')));
app.get('/privacy', (_req, res) => res.sendFile(path.join(__dirname, 'views', 'privacy.html')));

// ---------- Demo request (rate-limited + admin alert) ---------------------

const demoLimiter = rateLimit({
  windowMs: 10 * 60 * 1000, // 10 minutes
  max: 5,                    // 5 submits per IP per window
  label: 'demo-request',
});

app.post('/demo-request', demoLimiter, async (req, res) => {
  const { name, business_name, whatsapp_phone, industry, message } = req.body || {};
  if (!name || !business_name || !whatsapp_phone) {
    return res.status(400).send('Mohon lengkapi nama, bisnis, dan WhatsApp.');
  }
  if (!/^[0-9]{8,15}$/.test(String(whatsapp_phone))) {
    return res.status(400).send('Format WhatsApp tidak valid (E.164 tanpa tanda +).');
  }
  // Basic length caps to keep DB clean
  const clean = {
    name: String(name).slice(0, 80),
    business_name: String(business_name).slice(0, 120),
    whatsapp_phone: String(whatsapp_phone),
    industry: industry ? String(industry).slice(0, 40) : null,
    message: message ? String(message).slice(0, 2000) : null,
  };
  try {
    const row = await createDemoRequest(clean);
    logger.info('demo_request.created', { id: row.id, industry: clean.industry });

    // Fire-and-forget: notify Hadi via WhatsApp (uses platform creds)
    notifyAdmin(formatDemoRequestAlert(clean))
      .then(r => logger.info('admin_notify.demo', { sent: r.sent, reason: r.reason || null }))
      .catch(() => {});

    res.send(`
      <!doctype html><meta charset="utf-8"><title>Terima kasih</title>
      <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;700;800&display=swap" rel="stylesheet">
      <div style="font-family:Inter,system-ui;max-width:560px;margin:80px auto;text-align:center;padding:0 20px">
        <h1 style="color:#059669;font-weight:800;font-size:32px">Terima kasih, ${escapeHtml(clean.name)}!</h1>
        <p style="color:#475569;font-size:17px;margin-top:16px">Tim Halo Syntia akan kontak kamu via WhatsApp dalam 1×24 jam.</p>
        <p style="margin-top:32px"><a href="/" style="color:#059669;font-weight:600;text-decoration:none">← Kembali ke beranda</a></p>
      </div>`);
  } catch (err) {
    logger.error('demo_request.failed', { error: err.message });
    res.status(500).send('Gagal menyimpan. Coba lagi sebentar.');
  }
});

// ---------- WhatsApp webhook (GET verification handshake) -----------------

app.get('/webhook', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  if (mode === 'subscribe' && token === process.env.WEBHOOK_VERIFY_TOKEN) {
    return res.status(200).send(challenge);
  }
  return res.sendStatus(403);
});

// ---------- Rate limits for login endpoints (mounted as middleware) ------
// We apply these BEFORE registering admin/app routes so the limiter wraps them.

const loginLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 10,
  label: 'login',
});
app.post('/admin/login', loginLimiter, (req, res, next) => next());
app.post('/app/login', loginLimiter, (req, res, next) => next());

// ---------- Admin routes (Syntegra super-admin) ---------------------------

registerAdminRoutes(app);

// ---------- App routes (tenant client dashboard) --------------------------

registerAppRoutes(app);

// ---------- 404 ------------------------------------------------------------

app.use((req, res) => {
  if (req.path.startsWith('/admin')) return res.redirect('/admin/login');
  if (req.path.startsWith('/app')) return res.redirect('/app/login');
  res.status(404).send('Not found');
});

// ---------- Start ---------------------------------------------------------

app.listen(PORT, () => {
  logger.info('halo-syntia.boot', {
    port: PORT,
    node_env: process.env.NODE_ENV || 'development',
    signature_verification: process.env.META_APP_SECRET ? 'enforced' : 'dev_mode_skipped',
    admin_notify: process.env.ADMIN_NOTIFY_PHONE && process.env.PLATFORM_WHATSAPP_TOKEN ? 'configured' : 'not_configured',
  });
});

// ---------- Helpers --------------------------------------------------------

function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

// Graceful shutdown
process.on('SIGTERM', async () => {
  logger.info('halo-syntia.shutdown', { signal: 'SIGTERM' });
  await pool.end().catch(() => {});
  process.exit(0);
});
