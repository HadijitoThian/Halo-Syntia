// server.js — Halo Syntia Express app
// - Multi-tenant WhatsApp webhook router
// - Landing page + demo-request capture
// - Admin routes registered from lib/admin.js
//
// Returns 200 to Meta within 5s; actual message processing is deferred via setImmediate.

import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { logger } from './lib/logger.js';
import { resolveTenant } from './lib/tenant.js';
import { parseInboundEntry, normalizeInboundMessage } from './lib/whatsapp.js';
import { pool, countActiveTenants, createDemoRequest } from './lib/db.js';
import { handleInboundMessage } from './lib/handler.js';
import { registerAdminRoutes } from './lib/admin.js';
import { registerAppRoutes } from './lib/app-routes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = parseInt(process.env.PORT || '3000', 10);

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));
app.use('/public', express.static(path.join(__dirname, 'public')));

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

app.post('/demo-request', async (req, res) => {
  const { name, business_name, whatsapp_phone, industry, message } = req.body || {};
  if (!name || !business_name || !whatsapp_phone) {
    return res.status(400).send('Mohon lengkapi nama, bisnis, dan WhatsApp.');
  }
  try {
    const row = await createDemoRequest({ name, business_name, whatsapp_phone, industry, message });
    logger.info('demo_request.created', { id: row.id, industry });
    res.send(`
      <!doctype html><meta charset="utf-8"><title>Terima kasih</title>
      <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;700;800&display=swap" rel="stylesheet">
      <div style="font-family:Inter,system-ui;max-width:560px;margin:80px auto;text-align:center;padding:0 20px">
        <h1 style="color:#059669;font-weight:800;font-size:32px">Terima kasih, ${escapeHtml(name)}!</h1>
        <p style="color:#475569;font-size:17px;margin-top:16px">Tim Halo Syntia akan kontak kamu via WhatsApp dalam 1×24 jam.</p>
        <p style="margin-top:32px"><a href="/" style="color:#059669;font-weight:600;text-decoration:none">← Kembali ke beranda</a></p>
      </div>`);
  } catch (err) {
    logger.error('demo_request.failed', { error: err.message });
    res.status(500).send('Gagal menyimpan. Coba lagi sebentar.');
  }
});

// ---------- WhatsApp webhook ----------------------------------------------

app.get('/webhook', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  if (mode === 'subscribe' && token === process.env.WEBHOOK_VERIFY_TOKEN) {
    return res.status(200).send(challenge);
  }
  return res.sendStatus(403);
});

app.post('/webhook', (req, res) => {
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
});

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
  logger.info('halo-syntia.boot', { port: PORT, node_env: process.env.NODE_ENV || 'development' });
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
