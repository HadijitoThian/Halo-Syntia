// lib/app-routes.js — Tenant (client) dashboard.
//
// Routes:
//   GET  /app/login                              login form
//   POST /app/login                              authenticate, issue JWT
//   GET  /app/logout                             clear cookie
//   GET  /app/                                   dashboard (KPIs + recent activity)
//   GET  /app/conversations                      list customers
//   GET  /app/conversations/:phone               conversation detail + reply
//   POST /app/conversations/:phone/reply         send manual reply (whatsapp + bot mute)
//   POST /app/conversations/:phone/status        change customer status
//   POST /app/conversations/:phone/notes         add lead note
//   GET  /app/leads                              filtered customer list
//   GET  /app/settings                           business settings
//   POST /app/settings                           save settings
//   GET  /app/account                            user profile
//   POST /app/account                            change name / password
//
// EVERY query uses req.user.tenant_id. No exceptions.

import {
  getTenantById, getCustomer, listCustomers, getRecentMessages, logMessage,
  upsertCustomer, updateTenant, tenantDashboardKpis,
  pauseBotForCustomer, createLeadNote, listLeadNotes,
  saveKnowledgeFieldWithHistory, listKnowledgeHistory, getKnowledgeHistoryEntry,
  listQuickReplies, getQuickReply, createQuickReply, deleteQuickReply, incrementQuickReplyUse,
  listTenantUsers, getTenantUserByEmail, createTenantUser,
  deleteTenantUser, updateTenantUser, countTenantUsers,
} from './db.js';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';

import { resolveTenantById, invalidateTenantCache } from './tenant.js';
import { sendText } from './whatsapp.js';
import {
  requireAuth, requireRole, authenticate, issueToken, clearAuthCookie,
} from './app-auth.js';
import { logger } from './logger.js';

const MUTE_MS = 5 * 60 * 1000; // 5 minutes after manual reply, bot stays silent

export function registerAppRoutes(app) {

  // ---- Auth -------------------------------------------------------------

  app.get('/app/login', (req, res) => {
    res.send(loginPage(req.query.err || ''));
  });

  app.post('/app/login', async (req, res) => {
    const { email, password } = req.body || {};
    const user = await authenticate(email, password);
    if (!user) return res.status(401).send(loginPage('Email atau password salah'));
    await issueToken(res, user);
    res.redirect('/app/');
  });

  app.get('/app/logout', (_req, res) => {
    clearAuthCookie(res);
    res.redirect('/app/login');
  });

  // ---- Dashboard --------------------------------------------------------

  app.get('/app/', requireAuth, async (req, res) => {
    const tenant = await getTenantById(req.user.tenant_id);
    if (!tenant) return res.status(404).send('Tenant not found');
    const kpis = await tenantDashboardKpis(req.user.tenant_id);
    const recent = await listCustomers(req.user.tenant_id, { limit: 8 });
    res.send(dashboardPage(req.user, tenant, kpis, recent));
  });

  // ---- Conversations list ----------------------------------------------

  app.get('/app/conversations', requireAuth, async (req, res) => {
    const tenant = await getTenantById(req.user.tenant_id);
    const status = req.query.status || null;
    const customers = await listCustomers(req.user.tenant_id, { status, limit: 200 });
    res.send(conversationsListPage(req.user, tenant, customers, status));
  });

  // ---- Conversation detail ---------------------------------------------

  app.get('/app/conversations/:phone', requireAuth, async (req, res) => {
    const tenantId = req.user.tenant_id;
    const phone = req.params.phone;
    const tenant = await getTenantById(tenantId);
    const customer = await getCustomer(tenantId, phone);
    if (!customer) return res.status(404).send('Customer not found');
    const messages = await getRecentMessages(tenantId, phone, 200);
    const notes = await listLeadNotes(tenantId, phone);
    res.send(conversationDetailPage(req.user, tenant, customer, messages, notes));
  });

  // ---- Manual reply (sent via tenant's WhatsApp token) -----------------

  app.post('/app/conversations/:phone/reply', requireAuth, requireRole(['owner','admin','agent']), async (req, res) => {
    const tenantId = req.user.tenant_id;
    const phone = req.params.phone;
    const body = (req.body?.body || '').trim();
    if (!body) return res.redirect(`/app/conversations/${encodeURIComponent(phone)}?err=empty`);

    const tenantCtx = await resolveTenantById(tenantId);
    if (!tenantCtx) return res.status(500).send('Tenant context unavailable');
    if (!tenantCtx.whatsapp_token) {
      return res.redirect(`/app/conversations/${encodeURIComponent(phone)}?err=no_token`);
    }

    // Variable substitution against customer profile
    const customer = await getCustomer(tenantId, phone);
    const filled = substituteVariables(body, customer);

    try {
      await sendText(tenantCtx, phone, filled);
    } catch (err) {
      logger.error('app.reply.failed', { tenant_id: tenantId, error: err.message });
      return res.redirect(`/app/conversations/${encodeURIComponent(phone)}?err=send_failed`);
    }

    await logMessage(tenantId, {
      customer_phone: phone,
      direction: 'outbound',
      content: filled,
      media_type: 'text',
      meta: { sent_by_user_id: req.user.user_id, via: 'manual_dashboard' },
    });

    // Pause bot for 5 minutes so it doesn't talk over the human
    await pauseBotForCustomer(tenantId, phone, new Date(Date.now() + MUTE_MS));

    res.redirect(`/app/conversations/${encodeURIComponent(phone)}#bottom`);
  });

  // ---- Change customer status ------------------------------------------

  app.post('/app/conversations/:phone/status', requireAuth, requireRole(['owner','admin','agent']), async (req, res) => {
    const tenantId = req.user.tenant_id;
    const phone = req.params.phone;
    const status = req.body?.status;
    const allowed = ['lead','qualified','customer','churned'];
    if (!allowed.includes(status)) return res.status(400).send('Invalid status');
    await upsertCustomer(tenantId, phone, { status });
    res.redirect(`/app/conversations/${encodeURIComponent(phone)}`);
  });

  // ---- Add lead note ----------------------------------------------------

  app.post('/app/conversations/:phone/notes', requireAuth, requireRole(['owner','admin','agent']), async (req, res) => {
    const tenantId = req.user.tenant_id;
    const phone = req.params.phone;
    const body = (req.body?.body || '').trim();
    if (!body) return res.redirect(`/app/conversations/${encodeURIComponent(phone)}`);
    await createLeadNote(tenantId, phone, req.user.user_id, body);
    res.redirect(`/app/conversations/${encodeURIComponent(phone)}#notes`);
  });

  // ---- Leads list -------------------------------------------------------

  app.get('/app/leads', requireAuth, async (req, res) => {
    const tenant = await getTenantById(req.user.tenant_id);
    const status = req.query.status || null;
    const customers = await listCustomers(req.user.tenant_id, { status, limit: 300 });
    res.send(leadsPage(req.user, tenant, customers, status));
  });

  // ---- Knowledge pack editor (with autosave + history) -----------------

  app.get('/app/knowledge', requireAuth, requireRole(['owner','admin']), async (req, res) => {
    const tenantId = req.user.tenant_id;
    const tenant = await getTenantById(tenantId);
    const field = pickKbField(req.query.field) || 'knowledge_pack_md';
    const history = await listKnowledgeHistory(tenantId, field, 20);
    res.send(knowledgeEditorPage(req.user, tenant, field, history));
  });

  app.post('/app/knowledge/save', requireAuth, requireRole(['owner','admin']), async (req, res) => {
    const tenantId = req.user.tenant_id;
    const field = pickKbField(req.body?.field);
    const content = (req.body?.content || '').toString();
    if (!field) return res.status(400).json({ ok: false, error: 'invalid_field' });
    if (content.length > 200000) return res.status(400).json({ ok: false, error: 'too_large' });
    try {
      const result = await saveKnowledgeFieldWithHistory(tenantId, field, content, req.user.user_id);
      invalidateTenantCache();
      res.json({ ok: true, changed: result.changed, saved_at: new Date().toISOString() });
    } catch (err) {
      logger.error('app.knowledge.save_failed', { tenant_id: tenantId, error: err.message });
      res.status(500).json({ ok: false, error: 'save_failed' });
    }
  });

  app.get('/app/knowledge/preview/:historyId', requireAuth, requireRole(['owner','admin']), async (req, res) => {
    const tenantId = req.user.tenant_id;
    const entry = await getKnowledgeHistoryEntry(tenantId, parseInt(req.params.historyId, 10));
    if (!entry) return res.status(404).send('Not found');
    res.send(historyPreviewPage(req.user, entry));
  });

  app.post('/app/knowledge/restore/:historyId', requireAuth, requireRole(['owner','admin']), async (req, res) => {
    const tenantId = req.user.tenant_id;
    const entry = await getKnowledgeHistoryEntry(tenantId, parseInt(req.params.historyId, 10));
    if (!entry) return res.status(404).send('Not found');
    if (!pickKbField(entry.field)) return res.status(400).send('Invalid field');
    await saveKnowledgeFieldWithHistory(tenantId, entry.field, entry.prev_content, req.user.user_id);
    invalidateTenantCache();
    res.redirect(`/app/knowledge?field=${encodeURIComponent(entry.field)}&restored=1`);
  });

  // ---- Sales scripts + objection handlers (same editor pattern) ---------

  app.get('/app/scripts', requireAuth, requireRole(['owner','admin']), async (req, res) => {
    const tenantId = req.user.tenant_id;
    const tenant = await getTenantById(tenantId);
    const field = req.query.field === 'objection_handlers_md' ? 'objection_handlers_md' : 'sales_scripts_md';
    const history = await listKnowledgeHistory(tenantId, field, 20);
    res.send(scriptsEditorPage(req.user, tenant, field, history));
  });

  // ---- Quick replies ----------------------------------------------------

  app.get('/app/quick-replies', requireAuth, async (req, res) => {
    const tenantId = req.user.tenant_id;
    const tenant = await getTenantById(tenantId);
    const list = await listQuickReplies(tenantId);
    res.send(quickRepliesPage(req.user, tenant, list, req.query.saved === '1', req.query.err || ''));
  });

  app.post('/app/quick-replies', requireAuth, requireRole(['owner','admin','agent']), async (req, res) => {
    const tenantId = req.user.tenant_id;
    const { label, body, category } = req.body || {};
    if (!label || !body) return res.redirect('/app/quick-replies?err=' + encodeURIComponent('Label dan body wajib diisi'));
    if (String(label).length > 80) return res.redirect('/app/quick-replies?err=' + encodeURIComponent('Label maks 80 karakter'));
    if (String(body).length > 4000) return res.redirect('/app/quick-replies?err=' + encodeURIComponent('Body maks 4000 karakter'));
    await createQuickReply(tenantId, {
      label: String(label).trim().slice(0, 80),
      body: String(body),
      category: category ? String(category).trim().slice(0, 40) : null,
    });
    res.redirect('/app/quick-replies?saved=1');
  });

  app.post('/app/quick-replies/:id/delete', requireAuth, requireRole(['owner','admin','agent']), async (req, res) => {
    await deleteQuickReply(req.user.tenant_id, parseInt(req.params.id, 10));
    res.redirect('/app/quick-replies');
  });

  // JSON for the chip dropdown in conversation reply box
  app.get('/app/quick-replies.json', requireAuth, async (req, res) => {
    const list = await listQuickReplies(req.user.tenant_id);
    res.json(list.map(q => ({ id: q.id, label: q.label, body: q.body, category: q.category })));
  });

  // ---- Team (tenant invites own users) ---------------------------------

  app.get('/app/team', requireAuth, requireRole(['owner','admin']), async (req, res) => {
    const tenantId = req.user.tenant_id;
    const tenant = await getTenantById(tenantId);
    const users = await listTenantUsers(tenantId);
    res.send(teamPage(req.user, tenant, users, req.query.created || '', req.query.err || ''));
  });

  app.post('/app/team', requireAuth, requireRole(['owner','admin']), async (req, res) => {
    const tenantId = req.user.tenant_id;
    const tenant = await getTenantById(tenantId);
    const { email, name, role, phone } = req.body || {};
    const allowedRoles = req.user.role === 'owner'
      ? ['owner','admin','agent','viewer']
      : ['admin','agent','viewer']; // admins cannot promote to owner
    if (!email || !email.includes('@')) {
      return res.redirect('/app/team?err=' + encodeURIComponent('Email tidak valid'));
    }
    if (!allowedRoles.includes(role)) {
      return res.redirect('/app/team?err=' + encodeURIComponent('Role tidak diizinkan untuk kamu'));
    }
    const existing = await getTenantUserByEmail(tenantId, email);
    if (existing) {
      return res.redirect('/app/team?err=' + encodeURIComponent('Email sudah terdaftar'));
    }
    const seatLimits = { basic: 2, pro: 10, enterprise: 9999 };
    const limit = seatLimits[tenant.plan] ?? 2;
    const count = await countTenantUsers(tenantId);
    if (count >= limit) {
      return res.redirect('/app/team?err=' + encodeURIComponent(`Plan ${tenant.plan} dibatasi ${limit} seat. Upgrade plan dulu.`));
    }
    const tempPassword = generateTempPassword();
    const hash = await bcrypt.hash(tempPassword, 12);
    await createTenantUser(tenantId, {
      email: String(email).trim().toLowerCase(),
      password_hash: hash,
      name: name || null,
      role,
      phone: phone || null,
    });
    res.redirect('/app/team?created=' + encodeURIComponent(email + '|' + tempPassword));
  });

  app.post('/app/team/:uid/delete', requireAuth, requireRole(['owner','admin']), async (req, res) => {
    const tenantId = req.user.tenant_id;
    const uid = parseInt(req.params.uid, 10);
    if (uid === req.user.user_id) {
      return res.redirect('/app/team?err=' + encodeURIComponent('Tidak bisa menghapus diri sendiri'));
    }
    const target = await listTenantUsers(tenantId);
    const found = target.find(u => u.id === uid);
    if (found?.role === 'owner' && req.user.role !== 'owner') {
      return res.redirect('/app/team?err=' + encodeURIComponent('Hanya owner yang bisa menghapus owner lain'));
    }
    await deleteTenantUser(tenantId, uid);
    res.redirect('/app/team');
  });

  // ---- Settings ---------------------------------------------------------

  app.get('/app/settings', requireAuth, requireRole(['owner','admin']), async (req, res) => {
    const tenant = await getTenantById(req.user.tenant_id);
    res.send(settingsPage(req.user, tenant, req.query.saved === '1'));
  });

  app.post('/app/settings', requireAuth, requireRole(['owner','admin']), async (req, res) => {
    const patch = {};
    const allowed = ['business_name','bot_name','bot_role_label','language_default'];
    for (const k of allowed) {
      if (req.body[k] !== undefined) patch[k] = req.body[k];
    }
    if (req.body.bot_enabled !== undefined) {
      patch.bot_enabled = req.body.bot_enabled === 'on' || req.body.bot_enabled === 'true';
    }
    // business_profile_json: update specific safe fields only
    const tenant = await getTenantById(req.user.tenant_id);
    const profile = { ...(tenant.business_profile_json || {}) };
    for (const k of ['tagline','office_hours']) {
      if (req.body[k] !== undefined) profile[k] = req.body[k];
    }
    patch.business_profile_json = profile;

    await updateTenant(req.user.tenant_id, patch);
    invalidateTenantCache();
    res.redirect('/app/settings?saved=1');
  });

  // ---- Account (own profile) -------------------------------------------

  app.get('/app/account', requireAuth, (req, res) => {
    res.send(accountPage(req.user, req.query.saved === '1', req.query.err || ''));
  });

  app.post('/app/account', requireAuth, async (req, res) => {
    const patch = {};
    if (req.body.name) patch.name = String(req.body.name).slice(0, 80);
    if (req.body.phone) patch.phone = String(req.body.phone).slice(0, 20);
    const { current_password, new_password } = req.body || {};
    if (new_password) {
      if (!current_password) return res.redirect('/app/account?err=current_required');
      if (String(new_password).length < 8) return res.redirect('/app/account?err=too_short');
      // Verify current password
      const candidates = await authenticate(req.user.email, current_password);
      if (!candidates) return res.redirect('/app/account?err=wrong_password');
      patch.password_hash = await bcrypt.hash(String(new_password), 12);
    }
    if (Object.keys(patch).length) {
      await updateTenantUser(req.user.tenant_id, req.user.user_id, patch);
    }
    res.redirect('/app/account?saved=1');
  });
}

// ===========================================================================
// Helpers
// ===========================================================================

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function pickKbField(v) {
  return ['knowledge_pack_md','sales_scripts_md','objection_handlers_md'].includes(v) ? v : null;
}

function generateTempPassword() {
  // No 0/o/1/l/i to avoid ambiguity over WhatsApp
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(12);
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

function kbFieldLabel(f) {
  return ({
    knowledge_pack_md: 'Knowledge Pack',
    sales_scripts_md: 'Sales Scripts',
    objection_handlers_md: 'Objection Handlers',
  })[f] || f;
}

function substituteVariables(body, customer) {
  if (!customer) return body;
  const vars = {
    name: customer.name || '',
    subject_name: customer.subject_name || customer.name || '',
    phone: customer.phone_number || '',
  };
  return body.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] || '');
}

function fmtDate(d) {
  if (!d) return '—';
  return new Date(d).toLocaleString('id-ID');
}

function fmtRelative(d) {
  if (!d) return '';
  const ms = Date.now() - new Date(d).getTime();
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}d lalu`;
  if (s < 3600) return `${Math.floor(s/60)}m lalu`;
  if (s < 86400) return `${Math.floor(s/3600)}j lalu`;
  return `${Math.floor(s/86400)}h lalu`;
}

function statusPill(status) {
  const map = {
    lead: 'bg-slate-100 text-slate-700',
    qualified: 'bg-amber-100 text-amber-700',
    customer: 'bg-emerald-100 text-emerald-700',
    churned: 'bg-rose-100 text-rose-700',
  };
  const cls = map[status] || map.lead;
  return `<span class="text-xs font-semibold px-2 py-0.5 rounded ${cls}">${escapeHtml(status)}</span>`;
}

// ===========================================================================
// HTML render helpers
// ===========================================================================

function shell(title, body) {
  return `<!doctype html><html lang="id"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(title)} · Halo Syntia</title>
<script src="https://cdn.tailwindcss.com"></script>
<script defer src="https://cdn.jsdelivr.net/npm/alpinejs@3.x.x/dist/cdn.min.js"></script>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
<style>body{font-family:'Inter',ui-sans-serif,system-ui,sans-serif}
.scrollbar-thin::-webkit-scrollbar{width:6px;height:6px}
.scrollbar-thin::-webkit-scrollbar-thumb{background:#cbd5e1;border-radius:3px}
</style></head>
<body class="bg-slate-50 text-slate-900">${body}</body></html>`;
}

function loginPage(err) {
  return shell('Masuk Dashboard', `
<div class="min-h-screen flex items-center justify-center px-6">
  <div class="w-full max-w-sm bg-white p-8 rounded-2xl shadow-xl ring-1 ring-slate-200/60">
    <div class="flex items-center gap-2 mb-1">
      <span class="inline-flex items-center justify-center w-8 h-8 rounded-lg bg-emerald-500 text-white">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M12 2L2 7l10 5 10-5-10-5z"/></svg>
      </span>
      <span class="font-extrabold text-lg"><span class="text-emerald-600">Halo</span> Syntia</span>
    </div>
    <h1 class="text-2xl font-extrabold mt-4">Masuk Dashboard</h1>
    <p class="text-slate-500 text-sm mb-6">Dashboard untuk tim bisnismu.</p>
    ${err ? `<div class="bg-rose-50 text-rose-700 text-sm rounded p-3 mb-4">${escapeHtml(err)}</div>` : ''}
    <form method="POST" action="/app/login" class="space-y-3">
      <input name="email" type="email" placeholder="Email" required class="w-full border border-slate-300 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 rounded-lg px-3 py-2.5 outline-none" />
      <input name="password" type="password" placeholder="Password" required class="w-full border border-slate-300 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 rounded-lg px-3 py-2.5 outline-none" />
      <button class="w-full bg-emerald-500 hover:bg-emerald-600 text-white font-semibold py-2.5 rounded-lg">Masuk</button>
    </form>
    <p class="text-xs text-slate-400 mt-6 text-center">Belum punya akun? Hubungi admin Halo Syntia.</p>
  </div>
  <div class="mt-6 text-xs text-slate-400 flex gap-4">
    <a href="/terms" class="hover:text-slate-700">Syarat &amp; Ketentuan</a>
    <a href="/privacy" class="hover:text-slate-700">Kebijakan Privasi</a>
  </div>
</div>`);
}

function sidebar(user, active = '') {
  const link = (href, label, key, badge = '') => {
    const cls = active === key
      ? 'bg-emerald-50 text-emerald-700 font-semibold'
      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900';
    return `<a href="${href}" class="flex items-center justify-between px-3 py-2 rounded-lg text-sm ${cls}">
      <span>${label}</span>${badge ? `<span class="text-xs ${active===key?'bg-emerald-200':'bg-slate-200'} px-1.5 py-0.5 rounded">${badge}</span>` : ''}
    </a>`;
  };
  const initials = (user.name || user.email || '?').trim().split(/\s+/).map(s=>s[0]).slice(0,2).join('').toUpperCase();
  return `<aside class="w-60 shrink-0 border-r border-slate-200 bg-white flex flex-col" style="height:100vh;position:sticky;top:0">
    <div class="px-5 py-5 border-b border-slate-200">
      <div class="flex items-center gap-2 font-extrabold">
        <span class="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-emerald-500 text-white">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M12 2L2 7l10 5 10-5-10-5z"/></svg>
        </span>
        <span class="text-sm"><span class="text-emerald-600">Halo</span> Syntia</span>
      </div>
    </div>
    <nav class="px-3 py-3 space-y-1 flex-1 overflow-y-auto scrollbar-thin">
      ${link('/app/', 'Dashboard', 'dashboard')}
      ${link('/app/conversations', 'Percakapan', 'conversations')}
      ${link('/app/leads', 'Leads', 'leads')}
      ${link('/app/quick-replies', 'Quick Replies', 'quick-replies')}
      ${['owner','admin'].includes(user.role) ? link('/app/knowledge', 'Knowledge Pack', 'knowledge') : ''}
      ${['owner','admin'].includes(user.role) ? link('/app/scripts', 'Sales Scripts', 'scripts') : ''}
      ${['owner','admin'].includes(user.role) ? `<div class="border-t border-slate-200 my-2"></div>` : ''}
      ${['owner','admin'].includes(user.role) ? link('/app/team', 'Team', 'team') : ''}
      ${['owner','admin'].includes(user.role) ? link('/app/settings', 'Pengaturan', 'settings') : ''}
    </nav>
    <div class="border-t border-slate-200 p-3">
      <a href="/app/account" class="flex items-center gap-2 px-2 py-2 rounded-lg hover:bg-slate-100">
        <span class="w-8 h-8 rounded-full bg-emerald-500 text-white font-bold text-xs flex items-center justify-center">${escapeHtml(initials)}</span>
        <span class="flex-1 min-w-0">
          <span class="block text-sm font-medium truncate">${escapeHtml(user.name || user.email)}</span>
          <span class="block text-[10px] uppercase tracking-wide text-slate-400">${escapeHtml(user.role)}</span>
        </span>
      </a>
      <a href="/app/logout" class="block text-center text-xs text-slate-400 hover:text-slate-700 mt-2">Logout</a>
    </div>
  </aside>`;
}

function appLayout(user, active, inner) {
  return `<div class="flex">${sidebar(user, active)}<main class="flex-1 min-w-0">${inner}</main></div>`;
}

function dashboardPage(user, tenant, kpis, recent) {
  const cards = [
    ['Lead baru hari ini', kpis.new_leads_today || 0, 'bg-emerald-500'],
    ['Lead baru (7 hari)', kpis.new_leads_7d || 0, 'bg-amber-500'],
    ['Aktif sekarang', kpis.active_now || 0, 'bg-sky-500'],
    ['Manual reply (30 hari)', kpis.manual_replies_30d || 0, 'bg-slate-700'],
  ];
  const kpiBlocks = cards.map(([label, num, bg]) => `
    <div class="bg-white p-5 rounded-2xl ring-1 ring-slate-200/70">
      <div class="text-xs uppercase tracking-widest font-bold text-slate-400">${escapeHtml(label)}</div>
      <div class="mt-2 text-3xl font-extrabold">${num}</div>
      <div class="mt-3 h-1 ${bg} rounded-full"></div>
    </div>`).join('');

  const recentRows = recent.map(c => `
    <li class="flex items-center justify-between py-2.5 border-b border-slate-100 last:border-b-0">
      <a href="/app/conversations/${encodeURIComponent(c.phone_number)}" class="flex-1 min-w-0 hover:text-emerald-600">
        <div class="text-sm font-medium truncate">${escapeHtml(c.name || '(tanpa nama)')}</div>
        <div class="text-xs text-slate-500 font-mono">${escapeHtml(c.phone_number)}</div>
      </a>
      <div class="text-right">
        ${statusPill(c.status)}
        <div class="text-[10px] text-slate-400 mt-1">${fmtRelative(c.last_active_at)}</div>
      </div>
    </li>`).join('') || '<li class="py-6 text-center text-slate-400 text-sm">Belum ada percakapan.</li>';

  const conversion = (kpis.qualified_total || 0) + (kpis.customer_total || 0);
  const totalCustomers = (kpis.customers_total || 0) || 1;
  const convRate = Math.min(100, Math.round((conversion / totalCustomers) * 100));

  // Plan quota: Basic = 500 conv/mo, Pro = unlimited, Enterprise = unlimited
  const quotas = { basic: 500, pro: null, enterprise: null };
  const limit = quotas[tenant.plan];
  const used = kpis.conversations_this_month || 0;
  const pct = limit ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  const quotaColor = pct >= 90 ? 'bg-rose-500' : pct >= 70 ? 'bg-amber-500' : 'bg-emerald-500';

  return shell('Dashboard', appLayout(user, 'dashboard', `
    <div class="px-8 py-7">
      <div class="flex items-center justify-between mb-1">
        <h1 class="text-2xl font-extrabold">Halo, ${escapeHtml((user.name || '').split(' ')[0] || user.email.split('@')[0])} 👋</h1>
        <div class="text-xs text-slate-500">${escapeHtml(tenant.business_name)} · <span class="font-semibold uppercase">${escapeHtml(tenant.plan)}</span></div>
      </div>
      <p class="text-sm text-slate-500 mb-7">Ringkasan aktivitas Syntia hari ini.</p>

      <div class="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-8">${kpiBlocks}</div>

      <div class="grid lg:grid-cols-3 gap-6">
        <div class="lg:col-span-2 bg-white rounded-2xl ring-1 ring-slate-200/70 p-5">
          <div class="flex items-center justify-between mb-3">
            <h2 class="font-bold">Percakapan terbaru</h2>
            <a href="/app/conversations" class="text-xs text-emerald-600 hover:underline">Lihat semua →</a>
          </div>
          <ul>${recentRows}</ul>
        </div>
        <div class="space-y-6">
          <div class="bg-white rounded-2xl ring-1 ring-slate-200/70 p-5">
            <div class="text-xs uppercase tracking-widest font-bold text-slate-400">Conversion all-time</div>
            <div class="mt-2 text-3xl font-extrabold">${convRate}%</div>
            <div class="text-xs text-slate-500 mt-1">${conversion} qualified+customer dari ${kpis.customers_total || 0} total lead</div>
          </div>

          ${limit ? `
          <div class="bg-white rounded-2xl ring-1 ring-slate-200/70 p-5">
            <div class="flex items-center justify-between">
              <div class="text-xs uppercase tracking-widest font-bold text-slate-400">Quota bulan ini</div>
              <div class="text-xs text-slate-500">${used}/${limit}</div>
            </div>
            <div class="mt-3 h-2 bg-slate-100 rounded-full overflow-hidden">
              <div class="h-full ${quotaColor} transition-all" style="width:${pct}%"></div>
            </div>
            <div class="text-xs text-slate-500 mt-2">${pct >= 90 ? '⚠️ Hampir penuh — upgrade ke Pro untuk unlimited.' : `Plan ${tenant.plan} = ${limit} percakapan/bulan`}</div>
          </div>` : `
          <div class="bg-white rounded-2xl ring-1 ring-slate-200/70 p-5">
            <div class="text-xs uppercase tracking-widest font-bold text-slate-400">Bulan ini</div>
            <div class="mt-2 text-3xl font-extrabold">${used}</div>
            <div class="text-xs text-slate-500 mt-1">percakapan · plan ${tenant.plan} (unlimited)</div>
          </div>`}

          <div class="bg-emerald-500 text-white rounded-2xl p-5">
            <div class="text-xs uppercase tracking-widest font-bold text-emerald-50/80">Status AI Bot</div>
            <div class="mt-2 text-xl font-extrabold">${tenant.bot_enabled !== false ? 'Aktif 🟢' : 'Mati 🔴'}</div>
            <div class="text-xs text-emerald-50/80 mt-2">${tenant.bot_enabled !== false ? 'Syntia jawab otomatis 24/7.' : 'Tim kamu reply manual saja.'}</div>
            ${['owner','admin'].includes(user.role) ? `<a href="/app/settings" class="inline-block mt-3 text-xs font-semibold bg-white/20 hover:bg-white/30 px-3 py-1 rounded-full">Atur →</a>` : ''}
          </div>
        </div>
      </div>
    </div>
  `));
}

function conversationsListPage(user, tenant, customers, status) {
  const filter = (val, label) => `<a href="/app/conversations${val?'?status='+val:''}" class="px-3 py-1.5 rounded-full text-xs font-semibold ${status===val||(!status&&!val)?'bg-slate-900 text-white':'bg-white ring-1 ring-slate-200 text-slate-600 hover:bg-slate-50'}">${label}</a>`;

  const rows = customers.map(c => `
    <a href="/app/conversations/${encodeURIComponent(c.phone_number)}" class="block px-5 py-3 border-b border-slate-100 hover:bg-slate-50">
      <div class="flex items-center justify-between gap-3">
        <div class="min-w-0 flex-1">
          <div class="text-sm font-semibold truncate">${escapeHtml(c.name || '(tanpa nama)')}</div>
          <div class="text-xs text-slate-500 font-mono">${escapeHtml(c.phone_number)}</div>
        </div>
        <div class="text-right shrink-0">
          ${statusPill(c.status)}
          <div class="text-[10px] text-slate-400 mt-0.5">${fmtRelative(c.last_active_at)}</div>
        </div>
      </div>
    </a>`).join('') || '<div class="px-5 py-12 text-center text-slate-400 text-sm">Belum ada percakapan.</div>';

  return shell('Percakapan', appLayout(user, 'conversations', `
    <div class="px-8 py-7">
      <h1 class="text-2xl font-extrabold mb-1">Percakapan</h1>
      <p class="text-sm text-slate-500 mb-5">${customers.length} customer · ${escapeHtml(tenant.business_name)}</p>
      <div class="flex flex-wrap gap-2 mb-5">
        ${filter('', 'Semua')}
        ${filter('lead', 'Lead')}
        ${filter('qualified', 'Qualified')}
        ${filter('customer', 'Customer')}
        ${filter('churned', 'Churned')}
      </div>
      <div class="bg-white rounded-2xl ring-1 ring-slate-200/70 overflow-hidden">${rows}</div>
    </div>
  `));
}

function conversationDetailPage(user, tenant, customer, messages, notes) {
  const msgHtml = messages.map(m => {
    const inbound = m.direction === 'inbound';
    const bubble = inbound
      ? 'bg-white border border-slate-200 self-start rounded-tl-sm'
      : 'bg-emerald-500 text-white self-end rounded-tr-sm';
    const wrapCls = inbound ? 'self-start max-w-[80%]' : 'self-end max-w-[80%] ml-auto';
    return `<div class="flex flex-col ${wrapCls}">
      <div class="${bubble} rounded-2xl px-4 py-2 text-sm whitespace-pre-wrap">${escapeHtml(m.content || '')}</div>
      <div class="text-[10px] ${inbound?'text-slate-400':'text-emerald-100/70'} mt-1 ${inbound?'':'text-right'}">${fmtRelative(m.created_at)}${m.media_type && m.media_type!=='text'?' · '+escapeHtml(m.media_type):''}</div>
    </div>`;
  }).join('') || '<div class="text-center text-slate-400 text-sm py-10">Belum ada pesan.</div>';

  const notesHtml = notes.map(n => `
    <div class="bg-amber-50 rounded-lg p-3 mb-2 ring-1 ring-amber-100">
      <div class="text-sm whitespace-pre-wrap">${escapeHtml(n.body)}</div>
      <div class="text-[10px] text-slate-500 mt-1">${escapeHtml(n.author_name || 'Tim')} · ${fmtDate(n.created_at)}</div>
    </div>`).join('') || '<div class="text-xs text-slate-400 italic">Belum ada catatan.</div>';

  const profileEntries = Object.entries(customer.profile_json || {}).filter(([, v]) => v != null && v !== '');
  const profileHtml = profileEntries.length
    ? profileEntries.map(([k, v]) => `<div class="flex justify-between gap-2 text-xs py-1 border-b border-slate-100"><span class="text-slate-500">${escapeHtml(k)}</span><span class="font-medium text-right">${escapeHtml(typeof v === 'object' ? JSON.stringify(v) : v)}</span></div>`).join('')
    : '<div class="text-xs text-slate-400 italic">(belum ada data terstruktur)</div>';

  const canReply = ['owner','admin','agent'].includes(user.role);
  const botPaused = customer.bot_paused_until && new Date(customer.bot_paused_until).getTime() > Date.now();

  return shell(customer.name || customer.phone_number, appLayout(user, 'conversations', `
    <div class="flex" style="height:100vh">
      <!-- Center: chat -->
      <section class="flex-1 flex flex-col min-w-0 border-r border-slate-200">
        <header class="px-6 py-4 border-b border-slate-200 bg-white flex items-center justify-between">
          <div>
            <a href="/app/conversations" class="text-xs text-slate-500 hover:text-slate-900">← Semua percakapan</a>
            <h1 class="font-bold text-lg">${escapeHtml(customer.name || '(tanpa nama)')}</h1>
            <div class="text-xs text-slate-500 font-mono">${escapeHtml(customer.phone_number)}</div>
          </div>
          <div class="flex items-center gap-3">
            ${statusPill(customer.status)}
            <form method="POST" action="/app/conversations/${encodeURIComponent(customer.phone_number)}/status" class="flex gap-1">
              <select name="status" class="text-xs border border-slate-300 rounded px-2 py-1">
                ${['lead','qualified','customer','churned'].map(s => `<option value="${s}"${customer.status===s?' selected':''}>${s}</option>`).join('')}
              </select>
              <button class="text-xs bg-slate-900 text-white px-2 py-1 rounded">Ubah</button>
            </form>
          </div>
        </header>

        <div class="flex-1 overflow-y-auto p-6 flex flex-col gap-3 bg-slate-50 scrollbar-thin">
          ${msgHtml}
          <div id="bottom"></div>
        </div>

        ${canReply ? `
        <div class="border-t border-slate-200 bg-white p-4" x-data="replyBox()">
          ${botPaused ? `<div class="text-xs text-amber-700 bg-amber-50 px-3 py-2 rounded mb-2">⏸️ Bot dijeda sampai ${fmtDate(customer.bot_paused_until)} — tim kamu yang reply.</div>` : ''}

          <!-- Quick reply chips -->
          <div class="flex flex-wrap gap-1.5 mb-2" x-show="chips.length">
            <template x-for="q in chips" :key="q.id">
              <button type="button" @click="insertChip(q)" :title="q.body" class="text-[11px] bg-slate-100 hover:bg-emerald-100 hover:text-emerald-700 text-slate-700 font-medium px-2.5 py-1 rounded-full">
                <span x-text="q.label"></span>
              </button>
            </template>
            <a href="/app/quick-replies" class="text-[11px] text-slate-400 hover:text-slate-700 px-2 py-1">+ kelola</a>
          </div>

          <form method="POST" action="/app/conversations/${encodeURIComponent(customer.phone_number)}/reply" class="flex gap-2">
            <textarea name="body" x-ref="ta" rows="2" required placeholder="Ketik reply… (variabel: {{name}}, {{subject_name}})" class="flex-1 border border-slate-300 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 rounded-lg px-3 py-2 text-sm outline-none resize-none"></textarea>
            <button class="bg-emerald-500 hover:bg-emerald-600 text-white font-semibold px-5 py-2 rounded-lg text-sm self-end">Kirim →</button>
          </form>
          <p class="text-[11px] text-slate-400 mt-2">Reply manual akan kirim via WhatsApp tenant + jeda bot 5 menit untuk thread ini.</p>
        </div>
        <script>
          function replyBox() {
            return {
              chips: [],
              async init() {
                try {
                  const r = await fetch('/app/quick-replies.json');
                  this.chips = (await r.json()).slice(0, 12);
                } catch {}
              },
              insertChip(q) {
                const ta = this.$refs.ta;
                ta.value = q.body;
                ta.focus();
              }
            };
          }
        </script>
        ` : '<div class="border-t border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-500 text-center">Viewer role tidak bisa reply.</div>'}
      </section>

      <!-- Right: profile + notes -->
      <aside class="w-80 shrink-0 bg-white overflow-y-auto scrollbar-thin">
        <div class="p-5 border-b border-slate-200">
          <div class="text-xs uppercase tracking-widest font-bold text-slate-400 mb-3">Profil Customer</div>
          <div class="text-sm space-y-1">
            <div class="flex justify-between"><span class="text-slate-500">Bahasa</span><span class="font-medium">${escapeHtml(customer.language_preference || '—')}</span></div>
            <div class="flex justify-between"><span class="text-slate-500">Inquiry untuk</span><span class="font-medium">${escapeHtml(customer.inquiry_for)}${customer.subject_name?' ('+escapeHtml(customer.subject_name)+')':''}</span></div>
            <div class="flex justify-between"><span class="text-slate-500">Sejak</span><span class="font-medium">${fmtRelative(customer.created_at)}</span></div>
            <div class="flex justify-between"><span class="text-slate-500">Last active</span><span class="font-medium">${fmtRelative(customer.last_active_at)}</span></div>
          </div>
        </div>

        <div class="p-5 border-b border-slate-200">
          <div class="text-xs uppercase tracking-widest font-bold text-slate-400 mb-3">Data terkumpul</div>
          <div>${profileHtml}</div>
        </div>

        <div class="p-5" id="notes">
          <div class="text-xs uppercase tracking-widest font-bold text-slate-400 mb-3">Catatan tim</div>
          ${notesHtml}
          ${canReply ? `
          <form method="POST" action="/app/conversations/${encodeURIComponent(customer.phone_number)}/notes" class="mt-3">
            <textarea name="body" rows="2" placeholder="Tambah catatan internal…" class="w-full border border-slate-300 rounded px-3 py-2 text-sm outline-none focus:border-emerald-500"></textarea>
            <button class="mt-2 w-full bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold py-2 rounded">Simpan catatan</button>
          </form>` : ''}
        </div>
      </aside>
    </div>
    <script>
      // Auto-scroll to bottom on load + every 15s poll for new messages (Phase A: full reload)
      window.location.hash === '#bottom' && document.getElementById('bottom')?.scrollIntoView();
      document.querySelector('.flex-1.overflow-y-auto')?.scrollTo(0, 9e6);
      setTimeout(() => { if (!document.hidden && !document.querySelector('textarea:focus')) location.reload(); }, 15000);
    </script>
  `));
}

function leadsPage(user, tenant, customers, status) {
  const filter = (val, label, color = 'slate') => `<a href="/app/leads${val?'?status='+val:''}" class="px-3 py-1.5 rounded-full text-xs font-semibold ${status===val||(!status&&!val)?'bg-slate-900 text-white':'bg-white ring-1 ring-slate-200 text-slate-600 hover:bg-slate-50'}">${label}</a>`;
  const grouped = { lead: [], qualified: [], customer: [], churned: [] };
  for (const c of customers) {
    (grouped[c.status] || grouped.lead).push(c);
  }
  const col = (key, label, accent) => `
    <div class="flex flex-col bg-slate-100 rounded-xl p-3 min-w-0" style="min-height:60vh">
      <div class="flex items-center justify-between mb-3">
        <h3 class="font-bold text-sm">${label}</h3>
        <span class="text-xs bg-white ring-1 ring-slate-200 px-2 py-0.5 rounded-full">${grouped[key].length}</span>
      </div>
      <div class="space-y-2 overflow-y-auto scrollbar-thin">
        ${grouped[key].map(c => `
          <a href="/app/conversations/${encodeURIComponent(c.phone_number)}" class="block bg-white rounded-lg p-3 shadow-sm hover:shadow ring-1 ring-slate-200/70">
            <div class="text-sm font-semibold truncate">${escapeHtml(c.name || '(tanpa nama)')}</div>
            <div class="text-[11px] text-slate-500 font-mono">${escapeHtml(c.phone_number)}</div>
            <div class="text-[10px] text-slate-400 mt-1">${fmtRelative(c.last_active_at)}</div>
          </a>`).join('') || `<div class="text-xs text-slate-400 italic text-center py-6">Kosong</div>`}
      </div>
    </div>`;

  return shell('Leads', appLayout(user, 'leads', `
    <div class="px-8 py-7">
      <h1 class="text-2xl font-extrabold mb-1">Leads pipeline</h1>
      <p class="text-sm text-slate-500 mb-5">${customers.length} customer · ${escapeHtml(tenant.business_name)}</p>
      <div class="grid grid-cols-4 gap-4">
        ${col('lead', 'Lead', 'slate')}
        ${col('qualified', 'Qualified', 'amber')}
        ${col('customer', 'Customer', 'emerald')}
        ${col('churned', 'Churned', 'rose')}
      </div>
    </div>
  `));
}

function settingsPage(user, tenant, saved) {
  const v = (k, dflt='') => escapeHtml(tenant[k] ?? dflt);
  const profile = tenant.business_profile_json || {};
  const langs = ['id','en'].map(l => `<option value="${l}"${tenant.language_default===l?' selected':''}>${l}</option>`).join('');
  return shell('Pengaturan', appLayout(user, 'settings', `
    <div class="px-8 py-7 max-w-3xl">
      <h1 class="text-2xl font-extrabold mb-1">Pengaturan</h1>
      <p class="text-sm text-slate-500 mb-6">Atur identitas bot, bahasa default, dan toggle AI.</p>
      ${saved ? '<div class="bg-emerald-50 text-emerald-700 text-sm rounded p-3 mb-4">Tersimpan ✓</div>' : ''}

      <form method="POST" action="/app/settings" class="space-y-6">
        <section class="bg-white p-6 rounded-2xl ring-1 ring-slate-200/70">
          <h2 class="font-bold mb-4">Identitas bisnis</h2>
          <div class="grid md:grid-cols-2 gap-4">
            <div><label class="text-sm font-semibold">Business name</label>
              <input name="business_name" value="${v('business_name')}" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" /></div>
            <div><label class="text-sm font-semibold">Tagline</label>
              <input name="tagline" value="${escapeHtml(profile.tagline || '')}" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" /></div>
            <div class="md:col-span-2"><label class="text-sm font-semibold">Jam operasional</label>
              <input name="office_hours" value="${escapeHtml(profile.office_hours || '')}" placeholder="Senin-Jumat 09:00-18:00 WIB" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" /></div>
          </div>
        </section>

        <section class="bg-white p-6 rounded-2xl ring-1 ring-slate-200/70">
          <h2 class="font-bold mb-4">Bot</h2>
          <div class="grid md:grid-cols-2 gap-4">
            <div><label class="text-sm font-semibold">Nama bot</label>
              <input name="bot_name" value="${v('bot_name','Syntia')}" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" /></div>
            <div><label class="text-sm font-semibold">Role label</label>
              <input name="bot_role_label" value="${v('bot_role_label','Counselor')}" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" /></div>
            <div><label class="text-sm font-semibold">Bahasa default</label>
              <select name="language_default" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 text-sm">${langs}</select></div>
          </div>
          <label class="flex items-start gap-3 mt-4 cursor-pointer">
            <input type="checkbox" name="bot_enabled" ${tenant.bot_enabled !== false ? 'checked' : ''} class="mt-1" />
            <span>
              <span class="font-semibold text-sm block">AI Bot aktif</span>
              <span class="text-xs text-slate-500">Kalau dimatikan, Syntia tidak auto-reply. Tim kamu reply manual dari dashboard.</span>
            </span>
          </label>
        </section>

        <div class="flex justify-end">
          <button class="bg-emerald-500 hover:bg-emerald-600 text-white font-semibold px-6 py-2.5 rounded-full">Simpan</button>
        </div>
      </form>
    </div>
  `));
}

// ===========================================================================
// Knowledge editor + Scripts editor (shared component)
// ===========================================================================

function knowledgeEditorPage(user, tenant, field, history) {
  return editorShell(user, tenant, field, history, {
    activeNav: 'knowledge',
    tabs: [
      { key: 'knowledge_pack_md', label: 'Knowledge Pack', href: '/app/knowledge?field=knowledge_pack_md' },
    ],
    title: 'Knowledge Pack',
    description: 'Pengetahuan dasar bot tentang bisnis kamu — produk, harga, jam, FAQ. Berubah di sini = berubah di prompt setiap balasan customer.',
    base: '/app/knowledge',
  });
}

function scriptsEditorPage(user, tenant, field, history) {
  return editorShell(user, tenant, field, history, {
    activeNav: 'scripts',
    tabs: [
      { key: 'sales_scripts_md', label: 'Sales Scripts', href: '/app/scripts?field=sales_scripts_md' },
      { key: 'objection_handlers_md', label: 'Objection Handlers', href: '/app/scripts?field=objection_handlers_md' },
    ],
    title: 'Sales Scripts & Objection Handlers',
    description: 'Pattern reply yang bot pakai. Bot tidak menghafal verbatim — dia adaptasi. Format Markdown dengan heading per pattern.',
    base: '/app/scripts',
  });
}

function editorShell(user, tenant, field, history, opts) {
  const content = tenant[field] || '';
  const chars = content.length;
  const words = (content.match(/\S+/g) || []).length;

  const tabs = opts.tabs.length > 1 ? `<div class="flex gap-1 mb-4">
    ${opts.tabs.map(t => `<a href="${t.href}" class="px-3 py-1.5 rounded-full text-xs font-semibold ${field===t.key?'bg-slate-900 text-white':'bg-white ring-1 ring-slate-200 text-slate-600 hover:bg-slate-50'}">${escapeHtml(t.label)}</a>`).join('')}
  </div>` : '';

  const historyRows = history.map(h => `
    <div class="border-b border-slate-100 py-2 last:border-b-0">
      <div class="flex items-center justify-between gap-2">
        <div class="min-w-0">
          <div class="text-xs font-medium truncate">${escapeHtml(h.editor_name || h.editor_email || 'system')}</div>
          <div class="text-[10px] text-slate-400">${fmtRelative(h.created_at)} · ${(h.size||0).toLocaleString()}b</div>
        </div>
        <div class="flex gap-1 shrink-0">
          <a href="/app/knowledge/preview/${h.id}" class="text-[10px] text-slate-500 hover:text-slate-900 underline">lihat</a>
          <form method="POST" action="/app/knowledge/restore/${h.id}" onsubmit="return confirm('Restore versi ini? Versi sekarang akan masuk history sebagai backup.')" style="display:inline">
            <button class="text-[10px] text-emerald-600 hover:underline">restore</button>
          </form>
        </div>
      </div>
    </div>`).join('') || '<div class="text-xs text-slate-400 italic py-4 text-center">Belum ada history.</div>';

  return shell(`${opts.title}`, appLayout(user, opts.activeNav, `
    <div class="px-8 py-7"
         x-data="kbEditor({
           field: '${field}',
           initial: ${JSON.stringify(content)}
         })">
      <div class="flex items-center justify-between mb-1">
        <h1 class="text-2xl font-extrabold">${escapeHtml(opts.title)}</h1>
        <div class="flex items-center gap-3 text-xs">
          <span x-show="status==='saving'" class="text-amber-600">⏳ Menyimpan...</span>
          <span x-show="status==='saved'" class="text-emerald-600">✓ Tersimpan <span x-text="savedAgo"></span></span>
          <span x-show="status==='dirty'" class="text-slate-500">Belum tersimpan</span>
          <span x-show="status==='error'" class="text-rose-600">⚠ Gagal save</span>
        </div>
      </div>
      <p class="text-sm text-slate-500 mb-5">${escapeHtml(opts.description)}</p>

      ${tabs}

      <div class="grid lg:grid-cols-4 gap-5">
        <div class="lg:col-span-3">
          <textarea
            x-model="content"
            x-init="autosaveLoop()"
            @input="onInput()"
            class="w-full font-mono text-xs leading-relaxed border border-slate-300 focus:border-emerald-500 rounded-2xl p-5 outline-none bg-white scrollbar-thin"
            style="height:68vh"
            spellcheck="false"
          ></textarea>
          <div class="flex items-center justify-between text-xs text-slate-500 mt-2 px-1">
            <span>${words.toLocaleString()} kata · ${chars.toLocaleString()} karakter</span>
            <button @click="saveNow()" class="bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-semibold px-4 py-2 rounded-full">Simpan sekarang</button>
          </div>
        </div>

        <aside class="bg-white rounded-2xl ring-1 ring-slate-200/70 p-4 max-h-[68vh] overflow-y-auto scrollbar-thin">
          <div class="text-xs uppercase tracking-widest font-bold text-slate-400 mb-3">History (20 terakhir)</div>
          ${historyRows}
        </aside>
      </div>
    </div>

    <script>
    function kbEditor(opts) {
      return {
        content: opts.initial,
        original: opts.initial,
        status: 'saved',
        savedAt: Date.now(),
        savedAgo: 'baru saja',
        debounceT: null,
        onInput() {
          this.status = 'dirty';
          clearTimeout(this.debounceT);
          this.debounceT = setTimeout(() => this.saveNow(), 8000); // autosave 8s after last keystroke
        },
        async saveNow() {
          if (this.content === this.original && this.status !== 'dirty') return;
          this.status = 'saving';
          try {
            const r = await fetch('/app/knowledge/save', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ field: opts.field, content: this.content })
            });
            const j = await r.json();
            if (!r.ok || !j.ok) throw new Error(j.error || 'save failed');
            this.original = this.content;
            this.status = 'saved';
            this.savedAt = Date.now();
            this.updateSavedAgo();
          } catch (e) {
            this.status = 'error';
            console.error(e);
          }
        },
        updateSavedAgo() {
          const ms = Date.now() - this.savedAt;
          const s = Math.floor(ms/1000);
          if (s < 5) this.savedAgo = 'baru saja';
          else if (s < 60) this.savedAgo = s + 'd lalu';
          else if (s < 3600) this.savedAgo = Math.floor(s/60) + 'm lalu';
          else this.savedAgo = Math.floor(s/3600) + 'j lalu';
        },
        autosaveLoop() {
          setInterval(() => this.updateSavedAgo(), 10000);
          window.addEventListener('beforeunload', (e) => {
            if (this.status === 'dirty' || this.status === 'saving') {
              e.preventDefault();
              e.returnValue = '';
            }
          });
        }
      };
    }
    </script>
  `));
}

function historyPreviewPage(user, entry) {
  return shell('Preview history', appLayout(user, '', `
    <div class="px-8 py-7">
      <a href="/app/knowledge?field=${encodeURIComponent(entry.field)}" class="text-sm text-slate-500 hover:text-slate-900">← Kembali ke editor</a>
      <h1 class="mt-3 text-2xl font-extrabold">Preview history</h1>
      <p class="text-sm text-slate-500 mb-5">Field: <code>${escapeHtml(entry.field)}</code> · disimpan ${fmtDate(entry.created_at)}</p>
      <pre class="bg-white rounded-2xl ring-1 ring-slate-200/70 p-5 text-xs leading-relaxed overflow-auto whitespace-pre-wrap scrollbar-thin" style="max-height:75vh">${escapeHtml(entry.prev_content || '(empty)')}</pre>
      <form method="POST" action="/app/knowledge/restore/${entry.id}" class="mt-4" onsubmit="return confirm('Restore versi ini sebagai current?')">
        <button class="bg-emerald-500 hover:bg-emerald-600 text-white font-semibold px-6 py-2.5 rounded-full">Restore ke versi ini →</button>
      </form>
    </div>
  `));
}

// ===========================================================================
// Quick replies page
// ===========================================================================

function quickRepliesPage(user, tenant, list, saved, err) {
  const canEdit = ['owner','admin','agent'].includes(user.role);
  const grouped = {};
  for (const q of list) {
    const cat = q.category || 'Umum';
    (grouped[cat] = grouped[cat] || []).push(q);
  }
  const cats = Object.keys(grouped).sort();

  const cardsHtml = cats.length ? cats.map(cat => `
    <section class="mb-7">
      <h2 class="text-xs uppercase tracking-widest font-bold text-slate-500 mb-3">${escapeHtml(cat)}</h2>
      <div class="grid md:grid-cols-2 gap-3">
        ${grouped[cat].map(q => `
          <div class="bg-white rounded-2xl ring-1 ring-slate-200/70 p-4 flex flex-col">
            <div class="flex items-start justify-between gap-2 mb-2">
              <div class="font-semibold text-sm">${escapeHtml(q.label)}</div>
              <div class="text-[10px] text-slate-400 shrink-0">used ${q.used_count}×</div>
            </div>
            <div class="text-xs text-slate-600 whitespace-pre-wrap leading-relaxed flex-1">${escapeHtml(q.body)}</div>
            ${canEdit ? `<form method="POST" action="/app/quick-replies/${q.id}/delete" onsubmit="return confirm('Hapus quick reply ini?')" class="mt-3 text-right">
              <button class="text-[11px] text-rose-600 hover:underline">Hapus</button>
            </form>` : ''}
          </div>`).join('')}
      </div>
    </section>`).join('') : '<div class="bg-white rounded-2xl p-10 text-center text-slate-400 text-sm ring-1 ring-slate-200/70">Belum ada quick reply. Buat satu di bawah.</div>';

  return shell('Quick Replies', appLayout(user, 'quick-replies', `
    <div class="px-8 py-7 max-w-5xl">
      <h1 class="text-2xl font-extrabold mb-1">Quick Replies</h1>
      <p class="text-sm text-slate-500 mb-5">Template balasan siap kirim — dukung variabel <code>{{name}}</code>, <code>{{subject_name}}</code>. Klik chip di kotak reply percakapan untuk pakai.</p>
      ${saved ? '<div class="bg-emerald-50 text-emerald-700 text-sm rounded p-3 mb-4">Tersimpan ✓</div>' : ''}
      ${err ? `<div class="bg-rose-50 text-rose-700 text-sm rounded p-3 mb-4">${escapeHtml(err)}</div>` : ''}

      ${cardsHtml}

      ${canEdit ? `
      <section class="bg-white p-6 rounded-2xl ring-1 ring-slate-200/70">
        <h2 class="font-bold text-lg mb-1">+ Tambah quick reply</h2>
        <p class="text-xs text-slate-500 mb-4">Tip: pisahkan per kategori (Discovery, Objection, Closing) supaya mudah dicari.</p>
        <form method="POST" action="/app/quick-replies" class="space-y-3">
          <div class="grid md:grid-cols-2 gap-3">
            <div><label class="text-sm font-semibold">Label (judul tombol)</label>
              <input required name="label" placeholder="Tanya budget" maxlength="80" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" /></div>
            <div><label class="text-sm font-semibold">Kategori</label>
              <input name="category" placeholder="Discovery" maxlength="40" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" /></div>
          </div>
          <div><label class="text-sm font-semibold">Body</label>
            <textarea required name="body" rows="4" maxlength="4000" placeholder="Halo {{name}}, boleh tahu budget untuk ini di range berapa? Bukan untuk fixed angka — saya bantu shortlist supaya nggak buang waktu." class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 text-sm font-mono"></textarea></div>
          <div class="flex justify-end">
            <button class="bg-emerald-500 hover:bg-emerald-600 text-white font-semibold px-6 py-2.5 rounded-full">+ Buat quick reply</button>
          </div>
        </form>
      </section>` : ''}
    </div>
  `));
}

// ===========================================================================
// Team page (tenant invites own users)
// ===========================================================================

function teamPage(currentUser, tenant, users, createdParam, err) {
  let createdBanner = '';
  if (createdParam) {
    const [email, password] = createdParam.split('|');
    createdBanner = `
      <div class="bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-2xl p-5 mb-6">
        <div class="font-bold text-sm mb-2">✅ User dibuat. Kirim credential ini via WhatsApp ke user:</div>
        <div class="grid md:grid-cols-2 gap-3 text-sm">
          <div class="bg-white border border-emerald-200 rounded-lg p-3">
            <div class="text-xs uppercase tracking-widest text-slate-500">Email</div>
            <div class="font-mono font-semibold">${escapeHtml(email)}</div>
          </div>
          <div class="bg-white border border-emerald-200 rounded-lg p-3">
            <div class="text-xs uppercase tracking-widest text-slate-500">Password sementara</div>
            <div class="font-mono font-semibold">${escapeHtml(password)}</div>
          </div>
        </div>
        <p class="text-xs text-slate-600 mt-3">Password hanya tampil sekali — copy sekarang. User WAJIB ganti setelah login.</p>
      </div>`;
  }

  const seatLimits = { basic: 2, pro: 10, enterprise: 9999 };
  const limit = seatLimits[tenant.plan] ?? 2;
  const atLimit = users.length >= limit;

  const rows = users.map(u => {
    const isSelf = u.id === currentUser.user_id;
    const canDelete = !isSelf && (currentUser.role === 'owner' || u.role !== 'owner');
    return `<tr class="border-b">
      <td class="py-3 px-4 font-medium">${escapeHtml(u.name || '—')}${isSelf ? ' <span class="text-[10px] bg-emerald-100 text-emerald-700 px-1.5 py-0.5 rounded">kamu</span>' : ''}</td>
      <td class="py-3 px-4 font-mono text-xs">${escapeHtml(u.email)}</td>
      <td class="py-3 px-4"><span class="text-xs bg-slate-100 px-2 py-1 rounded uppercase">${escapeHtml(u.role)}</span></td>
      <td class="py-3 px-4 font-mono text-xs">${escapeHtml(u.phone || '—')}</td>
      <td class="py-3 px-4 text-xs text-slate-400">${u.last_login_at ? fmtRelative(u.last_login_at) : 'Belum pernah'}</td>
      <td class="py-3 px-4 text-right">
        ${canDelete ? `<form method="POST" action="/app/team/${u.id}/delete" onsubmit="return confirm('Hapus user ${escapeHtml(u.email)}?')" style="display:inline">
          <button class="text-xs text-rose-600 hover:underline">Hapus</button>
        </form>` : '<span class="text-xs text-slate-300">—</span>'}
      </td>
    </tr>`;
  }).join('') || '<tr><td colspan="6" class="py-10 text-center text-slate-400">Belum ada anggota tim. Tambah satu di bawah.</td></tr>';

  // Role options vary by current user's role
  const roleOpts = currentUser.role === 'owner'
    ? '<option value="admin" selected>Admin (full akses)</option><option value="agent">Agent (reply + edit lead)</option><option value="viewer">Viewer (read-only)</option><option value="owner">Owner (+ billing)</option>'
    : '<option value="admin" selected>Admin (full akses)</option><option value="agent">Agent (reply + edit lead)</option><option value="viewer">Viewer (read-only)</option>';

  return shell('Team', appLayout(currentUser, 'team', `
    <div class="px-8 py-7 max-w-4xl">
      <h1 class="text-2xl font-extrabold mb-1">Team</h1>
      <p class="text-sm text-slate-500 mb-5">Atur siapa saja yang bisa login dashboard ini. Plan <strong>${escapeHtml(tenant.plan)}</strong> = ${limit} seat.</p>

      ${createdBanner}
      ${err ? `<div class="bg-rose-50 text-rose-700 text-sm rounded p-3 mb-6">${escapeHtml(err)}</div>` : ''}

      <div class="bg-white rounded-2xl shadow-sm overflow-hidden mb-8">
        <div class="px-4 py-3 border-b border-slate-200 text-xs text-slate-500">
          ${users.length} dari ${limit} seat terpakai
        </div>
        <table class="w-full text-sm">
          <thead class="bg-slate-50 text-left text-xs uppercase text-slate-500 tracking-wider">
            <tr><th class="py-3 px-4">Nama</th><th class="py-3 px-4">Email</th><th class="py-3 px-4">Role</th><th class="py-3 px-4">WhatsApp</th><th class="py-3 px-4">Last login</th><th class="py-3 px-4"></th></tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>

      ${atLimit ? `<div class="bg-amber-50 text-amber-800 text-sm rounded p-3 mb-6">⚠️ Sudah penuh. Upgrade plan untuk menambah seat.</div>` : `
      <section class="bg-white p-6 rounded-2xl shadow-sm">
        <h2 class="font-bold text-lg mb-1">+ Invite anggota baru</h2>
        <p class="text-xs text-slate-500 mb-4">Sistem generate password sementara. Kamu copy + share ke user via WhatsApp.</p>
        <form method="POST" action="/app/team" class="grid md:grid-cols-2 gap-4">
          <div><label class="text-sm font-semibold">Email <span class="text-rose-500">*</span></label>
            <input required name="email" type="email" placeholder="agent@bisnis.co.id" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" /></div>
          <div><label class="text-sm font-semibold">Nama</label>
            <input name="name" placeholder="Agen Pertama" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" /></div>
          <div><label class="text-sm font-semibold">Role <span class="text-rose-500">*</span></label>
            <select required name="role" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 text-sm">${roleOpts}</select></div>
          <div><label class="text-sm font-semibold">WhatsApp (opsional)</label>
            <input name="phone" placeholder="628123456789" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 text-sm font-mono" /></div>
          <div class="md:col-span-2 flex justify-end">
            <button class="bg-emerald-500 hover:bg-emerald-600 text-white font-semibold px-6 py-2.5 rounded-full">+ Invite</button>
          </div>
        </form>
      </section>`}
    </div>
  `));
}

function accountPage(user, saved, err) {
  const errMap = {
    current_required: 'Password sekarang harus diisi untuk ganti password.',
    too_short: 'Password baru minimal 8 karakter.',
    wrong_password: 'Password sekarang salah.',
  };
  return shell('Akun saya', appLayout(user, 'account', `
    <div class="px-8 py-7 max-w-xl">
      <h1 class="text-2xl font-extrabold mb-1">Akun saya</h1>
      <p class="text-sm text-slate-500 mb-6">Update nama, telepon, dan password.</p>
      ${saved ? '<div class="bg-emerald-50 text-emerald-700 text-sm rounded p-3 mb-4">Tersimpan ✓</div>' : ''}
      ${err && errMap[err] ? `<div class="bg-rose-50 text-rose-700 text-sm rounded p-3 mb-4">${escapeHtml(errMap[err])}</div>` : ''}

      <form method="POST" action="/app/account" class="bg-white p-6 rounded-2xl ring-1 ring-slate-200/70 space-y-4">
        <div><label class="text-sm font-semibold">Email</label>
          <input value="${escapeHtml(user.email)}" disabled class="mt-1 w-full border border-slate-200 bg-slate-50 rounded-lg px-3 py-2 text-sm text-slate-500" /></div>
        <div><label class="text-sm font-semibold">Nama</label>
          <input name="name" value="${escapeHtml(user.name || '')}" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" /></div>
        <div><label class="text-sm font-semibold">WhatsApp (E.164 tanpa +)</label>
          <input name="phone" placeholder="628123456789" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 text-sm font-mono" /></div>

        <hr class="border-slate-200" />

        <div><label class="text-sm font-semibold">Password sekarang</label>
          <input name="current_password" type="password" autocomplete="current-password" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" /></div>
        <div><label class="text-sm font-semibold">Password baru (min 8 karakter)</label>
          <input name="new_password" type="password" autocomplete="new-password" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" /></div>

        <div class="flex justify-end">
          <button class="bg-emerald-500 hover:bg-emerald-600 text-white font-semibold px-6 py-2.5 rounded-full">Simpan</button>
        </div>
      </form>
    </div>
  `));
}
