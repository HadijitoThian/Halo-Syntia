// lib/admin.js — Admin dashboard routes + HTML render helpers.
//
// Routes:
//   GET  /admin/login                 login form
//   POST /admin/login                 issue JWT cookie
//   GET  /admin/logout                clear cookie
//   GET  /admin/dashboard             list tenants + new demo requests
//   GET  /admin/tenants/new           tenant create wizard
//   POST /admin/tenants/new           create tenant
//   GET  /admin/tenants/:id           tenant edit
//   POST /admin/tenants/:id           save tenant edits
//   GET  /admin/tenants/:id/messages  message viewer
//   GET  /admin/demo-requests         demo request inbox
//   POST /admin/demo-requests/:id/status  update demo request status

import path from 'node:path';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

import { logger } from './logger.js';
import { encrypt } from './crypto.js';
import { invalidateTenantCache } from './tenant.js';
import { createSetupPaymentLink } from './midtrans.js';
import {
  listTenants, getTenantById, createTenant, updateTenant,
  listDemoRequests, listCustomers, getRecentMessages, query, pool,
  listTenantUsers, getTenantUserByEmail, createTenantUser, deleteTenantUser,
} from './db.js';
import crypto from 'node:crypto';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATES_DIR = path.resolve(__dirname, '..', 'industry-templates');

export function registerAdminRoutes(app) {
  const JWT_SECRET = process.env.JWT_SECRET;
  const ADMIN_EMAIL = process.env.ADMIN_EMAIL;
  const ADMIN_PASSWORD_HASH = process.env.ADMIN_PASSWORD_HASH;

  function adminAuth(req, res, next) {
    if (!JWT_SECRET) return res.status(500).send('JWT_SECRET not configured');
    const token = parseCookie(req.headers.cookie, 'admin_jwt') || extractBearer(req);
    if (!token) return res.redirect('/admin/login');
    try {
      req.admin = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
      next();
    } catch {
      res.redirect('/admin/login');
    }
  }

  // ---- Auth ----
  app.get('/admin/login', (_req, res) => res.send(loginPage('')));

  app.post('/admin/login', async (req, res) => {
    const { email, password } = req.body || {};
    if (!JWT_SECRET || !ADMIN_EMAIL || !ADMIN_PASSWORD_HASH) {
      return res.status(500).send(loginPage('Admin not configured (set ADMIN_EMAIL + ADMIN_PASSWORD_HASH + JWT_SECRET)'));
    }
    if (email !== ADMIN_EMAIL) return res.status(401).send(loginPage('Email atau password salah'));
    const ok = await bcrypt.compare(password || '', ADMIN_PASSWORD_HASH);
    if (!ok) return res.status(401).send(loginPage('Email atau password salah'));
    const token = jwt.sign({ email, role: 'admin' }, JWT_SECRET, { algorithm: 'HS256', expiresIn: '12h' });
    const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
    res.setHeader('Set-Cookie', `admin_jwt=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=43200${secure}`);
    res.redirect('/admin/dashboard');
  });

  app.get('/admin/logout', (_req, res) => {
    res.setHeader('Set-Cookie', 'admin_jwt=; HttpOnly; Path=/; Max-Age=0');
    res.redirect('/admin/login');
  });

  // ---- Dashboard ----
  app.get('/admin/dashboard', adminAuth, async (_req, res) => {
    const [tenants, demos] = await Promise.all([
      listTenants({ limit: 100 }),
      listDemoRequests({ status: 'new', limit: 50 }),
    ]);
    res.send(dashboardPage(tenants, demos));
  });

  // ---- Tenant create ----
  app.get('/admin/tenants/new', adminAuth, async (_req, res) => {
    res.send(tenantFormPage(null, ''));
  });

  app.post('/admin/tenants/new', adminAuth, async (req, res) => {
    try {
      const t = parseTenantForm(req.body);
      const encryptedToken = encrypt(t._raw_whatsapp_token);

      // Load template defaults if no custom content supplied
      let knowledge = t.knowledge_pack_md;
      let scripts   = t.sales_scripts_md;
      let objections = t.objection_handlers_md;
      let profile = t.business_profile_json;

      if (!knowledge || !scripts || !profile || !Object.keys(profile).length) {
        const defaults = await loadTemplateDefaults(t.industry_template);
        if (!knowledge)  knowledge = defaults.knowledge;
        if (!scripts)    scripts = defaults.scripts;
        if (!objections) objections = defaults.objections;
        if (!profile || !Object.keys(profile).length) profile = defaults.profile;
      }

      const row = await createTenant({
        ...t,
        whatsapp_token: encryptedToken,
        knowledge_pack_md: knowledge,
        sales_scripts_md: scripts,
        objection_handlers_md: objections,
        business_profile_json: profile,
      });
      invalidateTenantCache();
      res.redirect(`/admin/tenants/${row.id}`);
    } catch (err) {
      logger.error('admin.tenant.create_failed', { error: err.message });
      res.status(400).send(tenantFormPage(null, err.message));
    }
  });

  // ---- Tenant edit ----
  app.get('/admin/tenants/:id', adminAuth, async (req, res) => {
    const t = await getTenantById(parseInt(req.params.id, 10));
    if (!t) return res.status(404).send('Tenant not found');
    res.send(tenantFormPage(t, '', {
      saved: req.query.saved,
      paylink: req.query.paylink,
      payerr: req.query.payerr,
    }));
  });

  // ---- Midtrans setup payment link ----
  app.post('/admin/tenants/:id/payment-link', adminAuth, async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const t = await getTenantById(id);
    if (!t) return res.status(404).send('Tenant not found');
    try {
      const { redirectUrl } = await createSetupPaymentLink(t);
      res.redirect(`/admin/tenants/${id}?paylink=` + encodeURIComponent(redirectUrl));
    } catch (err) {
      logger.error('admin.payment_link.failed', { tenant_id: id, error: err.message });
      res.redirect(`/admin/tenants/${id}?payerr=` + encodeURIComponent(err.message));
    }
  });

  app.post('/admin/tenants/:id', adminAuth, async (req, res) => {
    const id = parseInt(req.params.id, 10);
    try {
      const patch = parseTenantForm(req.body);
      // Only re-encrypt token if a new one was provided
      if (patch._raw_whatsapp_token) {
        patch.whatsapp_token = encrypt(patch._raw_whatsapp_token);
      } else {
        delete patch.whatsapp_token;
      }
      delete patch._raw_whatsapp_token;
      await updateTenant(id, patch);
      invalidateTenantCache();
      res.redirect(`/admin/tenants/${id}?saved=1`);
    } catch (err) {
      logger.error('admin.tenant.update_failed', { error: err.message });
      const t = await getTenantById(id);
      res.status(400).send(tenantFormPage(t, err.message));
    }
  });

  // ---- Messages viewer ----
  app.get('/admin/tenants/:id/messages', adminAuth, async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const t = await getTenantById(id);
    if (!t) return res.status(404).send('Tenant not found');
    const customers = await listCustomers(id, { limit: 50 });
    const focusPhone = req.query.phone || customers[0]?.phone_number || null;
    let messages = [];
    if (focusPhone) messages = await getRecentMessages(id, focusPhone, 100);
    res.send(messagesPage(t, customers, focusPhone, messages));
  });

  // ---- Tenant users (dashboard logins) ----
  app.get('/admin/tenants/:id/users', adminAuth, async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const t = await getTenantById(id);
    if (!t) return res.status(404).send('Tenant not found');
    const users = await listTenantUsers(id);
    res.send(tenantUsersPage(t, users, req.query.created || '', req.query.err || ''));
  });

  app.post('/admin/tenants/:id/users', adminAuth, async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const t = await getTenantById(id);
    if (!t) return res.status(404).send('Tenant not found');
    const { email, name, role, phone } = req.body || {};
    const allowedRoles = ['owner','admin','agent','viewer'];
    if (!email || !email.includes('@')) {
      return res.redirect(`/admin/tenants/${id}/users?err=` + encodeURIComponent('Email tidak valid'));
    }
    if (!allowedRoles.includes(role)) {
      return res.redirect(`/admin/tenants/${id}/users?err=` + encodeURIComponent('Role tidak valid'));
    }
    const existing = await getTenantUserByEmail(id, email);
    if (existing) {
      return res.redirect(`/admin/tenants/${id}/users?err=` + encodeURIComponent('Email sudah terdaftar di tenant ini'));
    }
    // Seat-limit enforcement based on plan
    const seatLimits = { basic: 2, pro: 10, enterprise: 9999 };
    const limit = seatLimits[t.plan] ?? 2;
    const existingCount = (await listTenantUsers(id)).length;
    if (existingCount >= limit) {
      return res.redirect(`/admin/tenants/${id}/users?err=` + encodeURIComponent(`Plan ${t.plan} dibatasi ${limit} seat. Upgrade dulu.`));
    }
    // Auto-generate a strong temporary password (admin will copy + share via WhatsApp)
    const tempPassword = generateTempPassword();
    const hash = await bcrypt.hash(tempPassword, 12);
    await createTenantUser(id, {
      email: String(email).trim().toLowerCase(),
      password_hash: hash,
      name: name || null,
      role,
      phone: phone || null,
    });
    res.redirect(`/admin/tenants/${id}/users?created=${encodeURIComponent(email + '|' + tempPassword)}`);
  });

  app.post('/admin/tenants/:id/users/:uid/delete', adminAuth, async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const uid = parseInt(req.params.uid, 10);
    await deleteTenantUser(id, uid);
    res.redirect(`/admin/tenants/${id}/users`);
  });

  // ---- Demo requests ----
  app.get('/admin/demo-requests', adminAuth, async (req, res) => {
    const status = req.query.status || null;
    const list = await listDemoRequests({ status, limit: 200 });
    res.send(demoRequestsPage(list, status));
  });

  app.post('/admin/demo-requests/:id/status', adminAuth, async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const status = req.body.status;
    const allowed = ['new','contacted','demo_booked','converted','dropped'];
    if (!allowed.includes(status)) return res.status(400).send('Invalid status');
    await query('update demo_requests set status = $1, contacted_at = now() where id = $2', [status, id]);
    res.redirect('/admin/demo-requests');
  });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function extractBearer(req) {
  const h = req.headers.authorization || '';
  return h.startsWith('Bearer ') ? h.slice(7) : null;
}

function parseCookie(header, name) {
  if (!header) return null;
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

function parseTenantForm(body = {}) {
  const required = ['business_name','slug','industry_template','whatsapp_phone_id','webhook_verify_token'];
  for (const k of required) {
    if (!body[k] || !String(body[k]).trim()) throw new Error(`Field '${k}' wajib diisi.`);
  }
  const slug = String(body.slug).trim().toLowerCase().replace(/[^a-z0-9-]/g, '-');
  const allowedIndustries = ['education','real_estate','automotive','saas','custom'];
  if (!allowedIndustries.includes(body.industry_template)) {
    throw new Error('Invalid industry_template');
  }

  let staffDir = [];
  if (body.staff_directory_json) {
    try { staffDir = JSON.parse(body.staff_directory_json); }
    catch { throw new Error('staff_directory_json bukan JSON valid'); }
  }
  let areaRouting = {};
  if (body.area_routing_json) {
    try { areaRouting = JSON.parse(body.area_routing_json); }
    catch { throw new Error('area_routing_json bukan JSON valid'); }
  }
  let businessProfile = {};
  if (body.business_profile_json) {
    try { businessProfile = JSON.parse(body.business_profile_json); }
    catch { throw new Error('business_profile_json bukan JSON valid'); }
  }

  return {
    business_name: String(body.business_name).trim(),
    slug,
    industry_template: body.industry_template,
    whatsapp_phone_id: String(body.whatsapp_phone_id).trim(),
    _raw_whatsapp_token: body.whatsapp_token ? String(body.whatsapp_token).trim() : '',
    whatsapp_business_account_id: body.whatsapp_business_account_id ? String(body.whatsapp_business_account_id).trim() : null,
    webhook_verify_token: String(body.webhook_verify_token).trim(),
    language_default: ['id','en'].includes(body.language_default) ? body.language_default : 'id',
    bot_name: String(body.bot_name || 'Syntia').trim(),
    bot_role_label: String(body.bot_role_label || 'Counselor').trim(),
    plan: ['basic','pro','enterprise'].includes(body.plan) ? body.plan : 'basic',
    status: ['trial','active','suspended','churned'].includes(body.status) ? body.status : 'active',
    business_profile_json: businessProfile,
    knowledge_pack_md: body.knowledge_pack_md ? String(body.knowledge_pack_md) : '',
    sales_scripts_md: body.sales_scripts_md ? String(body.sales_scripts_md) : '',
    objection_handlers_md: body.objection_handlers_md ? String(body.objection_handlers_md) : '',
    staff_directory_json: staffDir,
    area_routing_json: areaRouting,
  };
}

async function loadTemplateDefaults(industry) {
  if (industry === 'custom') return { profile: {}, knowledge: '', scripts: '', objections: '' };
  const dir = path.join(TEMPLATES_DIR, industry);
  const read = async (f) => { try { return await fs.readFile(path.join(dir, f), 'utf8'); } catch { return ''; } };
  const [profileRaw, knowledge, scripts, objections] = await Promise.all([
    read('business_profile.example.json'),
    read('knowledge.example.md'),
    read('sales_scripts.example.md'),
    read('objection_handlers.example.md'),
  ]);
  let profile = {};
  try { profile = profileRaw ? JSON.parse(profileRaw) : {}; } catch { profile = {}; }
  return { profile, knowledge, scripts, objections };
}

// ---------------------------------------------------------------------------
// HTML render helpers
// ---------------------------------------------------------------------------

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function shell(title, inner) {
  return `<!doctype html><html lang="id"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(title)} · Halo Syntia</title>
<script src="https://cdn.tailwindcss.com"></script>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
<style>body{font-family:'Inter',ui-sans-serif,system-ui,sans-serif}</style></head>
<body class="bg-slate-50 text-slate-900">${inner}</body></html>`;
}

function adminNav(active = '') {
  const link = (href, label, key) => {
    const cls = active === key
      ? 'text-emerald-600 font-semibold'
      : 'text-slate-600 hover:text-slate-900';
    return `<a href="${href}" class="${cls}">${label}</a>`;
  };
  return `<header class="border-b border-slate-200 bg-white">
  <div class="max-w-6xl mx-auto px-6 py-4 flex items-center justify-between">
    <a href="/admin/dashboard" class="font-extrabold text-lg"><span class="text-emerald-600">Halo</span> Syntia · Admin</a>
    <nav class="flex items-center gap-6 text-sm">
      ${link('/admin/dashboard','Dashboard','dashboard')}
      ${link('/admin/tenants/new','+ Tenant','new')}
      ${link('/admin/demo-requests','Demo Requests','demo')}
      <a href="/admin/logout" class="text-slate-400 hover:text-slate-700">Logout</a>
    </nav>
  </div>
</header>`;
}

function loginPage(err) {
  return shell('Login', `
<div class="max-w-sm mx-auto mt-24 bg-white p-8 rounded-2xl shadow">
  <h1 class="text-2xl font-extrabold mb-1"><span class="text-emerald-600">Halo</span> Syntia</h1>
  <p class="text-slate-500 text-sm mb-6">Admin login</p>
  ${err ? `<div class="bg-rose-50 text-rose-700 text-sm rounded p-3 mb-4">${escapeHtml(err)}</div>` : ''}
  <form method="POST" action="/admin/login" class="space-y-3">
    <input name="email" type="email" placeholder="Email" required class="w-full border border-slate-300 rounded px-3 py-2" />
    <input name="password" type="password" placeholder="Password" required class="w-full border border-slate-300 rounded px-3 py-2" />
    <button class="w-full bg-emerald-500 hover:bg-emerald-600 text-white font-semibold py-2 rounded">Masuk</button>
  </form>
  <p class="text-[10px] text-slate-400 mt-4 text-center">
    <a href="/terms" class="hover:text-slate-700">Syarat</a> · <a href="/privacy" class="hover:text-slate-700">Privasi</a>
  </p>
</div>`);
}

function dashboardPage(tenants, demos) {
  const tenantRows = tenants.map(t => `
    <tr class="border-b hover:bg-slate-50">
      <td class="py-3 px-4 font-medium"><a class="hover:text-emerald-600" href="/admin/tenants/${t.id}">${escapeHtml(t.business_name)}</a></td>
      <td class="py-3 px-4 text-slate-500 text-xs font-mono">${escapeHtml(t.slug)}</td>
      <td class="py-3 px-4"><span class="text-xs bg-slate-100 px-2 py-1 rounded">${escapeHtml(t.industry_template)}</span></td>
      <td class="py-3 px-4">${escapeHtml(t.plan)}</td>
      <td class="py-3 px-4"><span class="text-xs px-2 py-1 rounded ${t.status==='active'?'bg-emerald-100 text-emerald-700':'bg-slate-100 text-slate-600'}">${escapeHtml(t.status)}</span></td>
      <td class="py-3 px-4 text-right">
        <a class="text-xs text-emerald-600 hover:underline" href="/admin/tenants/${t.id}">Edit</a> ·
        <a class="text-xs text-slate-500 hover:underline" href="/admin/tenants/${t.id}/messages">Messages</a>
      </td>
    </tr>`).join('') || '<tr><td colspan="6" class="py-10 text-center text-slate-400">Belum ada tenant. <a href="/admin/tenants/new" class="text-emerald-600 font-semibold">+ Tambah tenant</a></td></tr>';

  const demoRows = demos.map(d => `
    <tr class="border-b hover:bg-slate-50">
      <td class="py-3 px-4 font-medium">${escapeHtml(d.name)}</td>
      <td class="py-3 px-4">${escapeHtml(d.business_name)}</td>
      <td class="py-3 px-4 text-slate-500 font-mono text-xs">${escapeHtml(d.whatsapp_phone)}</td>
      <td class="py-3 px-4"><span class="text-xs bg-slate-100 px-2 py-1 rounded">${escapeHtml(d.industry || '-')}</span></td>
      <td class="py-3 px-4 text-xs text-slate-400">${new Date(d.created_at).toLocaleString('id-ID')}</td>
    </tr>`).join('') || '<tr><td colspan="5" class="py-10 text-center text-slate-400">Belum ada demo request.</td></tr>';

  return shell('Dashboard', `
${adminNav('dashboard')}
<main class="max-w-6xl mx-auto p-8">
  <div class="flex items-center justify-between mb-6">
    <h1 class="text-2xl font-extrabold">Tenants <span class="text-slate-400 font-medium text-base">(${tenants.length})</span></h1>
    <a href="/admin/tenants/new" class="bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-semibold px-4 py-2 rounded-full">+ Tenant Baru</a>
  </div>
  <div class="bg-white rounded-2xl shadow-sm overflow-hidden mb-10">
    <table class="w-full text-sm">
      <thead class="bg-slate-50 text-left text-xs uppercase text-slate-500 tracking-wider">
        <tr><th class="py-3 px-4">Business</th><th class="py-3 px-4">Slug</th><th class="py-3 px-4">Industry</th><th class="py-3 px-4">Plan</th><th class="py-3 px-4">Status</th><th class="py-3 px-4"></th></tr>
      </thead>
      <tbody>${tenantRows}</tbody>
    </table>
  </div>

  <div class="flex items-center justify-between mb-6">
    <h2 class="text-xl font-extrabold">Demo Requests Baru <span class="text-slate-400 font-medium text-base">(${demos.length})</span></h2>
    <a href="/admin/demo-requests" class="text-sm text-slate-500 hover:text-emerald-600">Lihat semua →</a>
  </div>
  <div class="bg-white rounded-2xl shadow-sm overflow-hidden">
    <table class="w-full text-sm">
      <thead class="bg-slate-50 text-left text-xs uppercase text-slate-500 tracking-wider">
        <tr><th class="py-3 px-4">Nama</th><th class="py-3 px-4">Bisnis</th><th class="py-3 px-4">WhatsApp</th><th class="py-3 px-4">Industri</th><th class="py-3 px-4">Diterima</th></tr>
      </thead>
      <tbody>${demoRows}</tbody>
    </table>
  </div>
</main>`);
}

function tenantFormPage(t, err, opts = {}) {
  const isNew = !t;
  const v = (k, dflt = '') => escapeHtml(t?.[k] ?? dflt);
  const json = (k) => escapeHtml(JSON.stringify(t?.[k] ?? (k === 'staff_directory_json' ? [] : {}), null, 2));
  const saved = !isNew && !!opts.saved;
  const industries = ['education','real_estate','automotive','saas','custom'];
  const industryOpts = industries.map(i => `<option value="${i}"${t?.industry_template===i?' selected':''}>${i}</option>`).join('');
  const plans = ['basic','pro','enterprise'].map(p => `<option value="${p}"${t?.plan===p?' selected':''}>${p}</option>`).join('');
  const statuses = ['trial','active','suspended','churned'].map(s => `<option value="${s}"${t?.status===s?' selected':''}>${s}</option>`).join('');
  const langs = ['id','en'].map(l => `<option value="${l}"${t?.language_default===l?' selected':''}>${l}</option>`).join('');

  const action = isNew ? '/admin/tenants/new' : `/admin/tenants/${t.id}`;

  const payCard = isNew ? '' : `
  <section class="mt-6 bg-white p-6 rounded-2xl shadow-sm space-y-4">
    <div class="flex items-start justify-between gap-4">
      <div>
        <h2 class="font-bold text-lg">Setup payment (Midtrans)</h2>
        <p class="text-xs text-slate-500">Buat link invoice setup Rp 2.500.000 untuk dikirim ke tenant via WhatsApp.</p>
      </div>
      <span class="text-xs px-2 py-1 rounded whitespace-nowrap ${t.setup_paid_at ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}">
        ${t.setup_paid_at ? '✅ Lunas · ' + escapeHtml(new Date(t.setup_paid_at).toLocaleString('id-ID')) : 'Belum bayar'}
      </span>
    </div>
    ${opts.payerr ? `<div class="bg-rose-50 text-rose-700 text-sm rounded p-3">${escapeHtml(opts.payerr)}</div>` : ''}
    ${opts.paylink ? `
      <div class="bg-emerald-50 border border-emerald-200 rounded-lg p-4">
        <div class="text-xs uppercase tracking-widest text-slate-500 mb-1">Payment link (copy + kirim ke tenant)</div>
        <a href="${escapeHtml(opts.paylink)}" target="_blank" rel="noopener" class="font-mono text-sm text-emerald-700 break-all hover:underline">${escapeHtml(opts.paylink)}</a>
      </div>` : ''}
    <form method="POST" action="/admin/tenants/${t.id}/payment-link">
      <button class="bg-slate-900 hover:bg-slate-700 text-white text-sm font-semibold px-5 py-2.5 rounded-full">Generate payment link</button>
    </form>
  </section>`;

  return shell(isNew ? 'Tenant Baru' : t.business_name, `
${adminNav(isNew ? 'new' : '')}
<main class="max-w-4xl mx-auto p-8">
  <a href="/admin/dashboard" class="text-sm text-slate-500 hover:text-slate-900">← Kembali ke dashboard</a>
  <div class="mt-3 flex items-center justify-between">
    <h1 class="text-2xl font-extrabold">${isNew ? 'Tenant Baru' : escapeHtml(t.business_name)}</h1>
    ${!isNew ? `<div class="flex gap-4">
      <a href="/admin/tenants/${t.id}/users" class="text-sm text-emerald-600 hover:underline">Kelola user dashboard →</a>
      <a href="/admin/tenants/${t.id}/messages" class="text-sm text-emerald-600 hover:underline">Lihat percakapan →</a>
    </div>` : ''}
  </div>
  ${err ? `<div class="mt-4 bg-rose-50 text-rose-700 text-sm rounded p-3">${escapeHtml(err)}</div>` : ''}
  ${saved ? '<div class="mt-4 bg-emerald-50 text-emerald-700 text-sm rounded p-3">Tersimpan.</div>' : ''}
  ${payCard}

  <form method="POST" action="${action}" class="mt-6 space-y-6">
    <section class="bg-white p-6 rounded-2xl shadow-sm space-y-4">
      <h2 class="font-bold text-lg">Business identity</h2>
      <div class="grid md:grid-cols-2 gap-4">
        <div><label class="text-sm font-semibold">Business name</label>
          <input required name="business_name" value="${v('business_name')}" class="mt-1 w-full border border-slate-300 rounded px-3 py-2" /></div>
        <div><label class="text-sm font-semibold">Slug (a-z, 0-9, dash)</label>
          <input required name="slug" value="${v('slug')}" class="mt-1 w-full border border-slate-300 rounded px-3 py-2 font-mono text-sm" /></div>
        <div><label class="text-sm font-semibold">Industry template</label>
          <select name="industry_template" class="mt-1 w-full border border-slate-300 rounded px-3 py-2">${industryOpts}</select></div>
        <div><label class="text-sm font-semibold">Language default</label>
          <select name="language_default" class="mt-1 w-full border border-slate-300 rounded px-3 py-2">${langs}</select></div>
        <div><label class="text-sm font-semibold">Bot name</label>
          <input name="bot_name" value="${v('bot_name','Syntia')}" class="mt-1 w-full border border-slate-300 rounded px-3 py-2" /></div>
        <div><label class="text-sm font-semibold">Bot role label</label>
          <input name="bot_role_label" value="${v('bot_role_label','Counselor')}" class="mt-1 w-full border border-slate-300 rounded px-3 py-2" /></div>
        <div><label class="text-sm font-semibold">Plan</label>
          <select name="plan" class="mt-1 w-full border border-slate-300 rounded px-3 py-2">${plans}</select></div>
        <div><label class="text-sm font-semibold">Status</label>
          <select name="status" class="mt-1 w-full border border-slate-300 rounded px-3 py-2">${statuses}</select></div>
      </div>
    </section>

    <section class="bg-white p-6 rounded-2xl shadow-sm space-y-4">
      <h2 class="font-bold text-lg">WhatsApp credentials</h2>
      <p class="text-xs text-slate-500">Token will be AES-256-GCM encrypted at rest. Leave blank to keep existing token when editing.</p>
      <div class="grid md:grid-cols-2 gap-4">
        <div><label class="text-sm font-semibold">WhatsApp phone_number_id</label>
          <input required name="whatsapp_phone_id" value="${v('whatsapp_phone_id')}" class="mt-1 w-full border border-slate-300 rounded px-3 py-2 font-mono text-sm" /></div>
        <div><label class="text-sm font-semibold">WhatsApp business_account_id</label>
          <input name="whatsapp_business_account_id" value="${v('whatsapp_business_account_id')}" class="mt-1 w-full border border-slate-300 rounded px-3 py-2 font-mono text-sm" /></div>
        <div class="md:col-span-2"><label class="text-sm font-semibold">WhatsApp permanent access token ${isNew ? '<span class="text-rose-500">*</span>' : '<span class="text-slate-400">(kosongkan untuk pertahankan yang ada)</span>'}</label>
          <input ${isNew?'required':''} name="whatsapp_token" type="password" autocomplete="off" class="mt-1 w-full border border-slate-300 rounded px-3 py-2 font-mono text-sm" /></div>
        <div class="md:col-span-2"><label class="text-sm font-semibold">Webhook verify token</label>
          <input required name="webhook_verify_token" value="${v('webhook_verify_token')}" class="mt-1 w-full border border-slate-300 rounded px-3 py-2 font-mono text-sm" /></div>
      </div>
    </section>

    <section class="bg-white p-6 rounded-2xl shadow-sm space-y-4">
      <h2 class="font-bold text-lg">Business profile (JSON)</h2>
      <p class="text-xs text-slate-500">Edit langsung sebagai JSON. Kosong + industry template terpilih → akan auto-load dari template saat create.</p>
      <textarea name="business_profile_json" rows="12" class="w-full border border-slate-300 rounded px-3 py-2 font-mono text-xs">${json('business_profile_json') === '{}' ? '' : json('business_profile_json')}</textarea>
    </section>

    <section class="bg-white p-6 rounded-2xl shadow-sm space-y-4">
      <h2 class="font-bold text-lg">Knowledge pack (Markdown)</h2>
      <textarea name="knowledge_pack_md" rows="14" class="w-full border border-slate-300 rounded px-3 py-2 font-mono text-xs">${v('knowledge_pack_md')}</textarea>
    </section>

    <section class="bg-white p-6 rounded-2xl shadow-sm space-y-4">
      <h2 class="font-bold text-lg">Sales scripts (Markdown)</h2>
      <textarea name="sales_scripts_md" rows="14" class="w-full border border-slate-300 rounded px-3 py-2 font-mono text-xs">${v('sales_scripts_md')}</textarea>
    </section>

    <section class="bg-white p-6 rounded-2xl shadow-sm space-y-4">
      <h2 class="font-bold text-lg">Objection handlers (Markdown)</h2>
      <textarea name="objection_handlers_md" rows="12" class="w-full border border-slate-300 rounded px-3 py-2 font-mono text-xs">${v('objection_handlers_md')}</textarea>
    </section>

    <section class="bg-white p-6 rounded-2xl shadow-sm space-y-4">
      <h2 class="font-bold text-lg">Staff directory (JSON array)</h2>
      <p class="text-xs text-slate-500">Format: <code>[{"phone":"62812xxx","name":"Hari","role":"Head Counselor","office_area":"BSD"}]</code></p>
      <textarea name="staff_directory_json" rows="8" class="w-full border border-slate-300 rounded px-3 py-2 font-mono text-xs">${json('staff_directory_json') === '[]' ? '' : json('staff_directory_json')}</textarea>
    </section>

    <section class="bg-white p-6 rounded-2xl shadow-sm space-y-4">
      <h2 class="font-bold text-lg">Area routing (JSON object)</h2>
      <p class="text-xs text-slate-500">Map area → staff phone. Format: <code>{"BSD":"62812xxx","PIK":"62813yyy"}</code></p>
      <textarea name="area_routing_json" rows="5" class="w-full border border-slate-300 rounded px-3 py-2 font-mono text-xs">${json('area_routing_json') === '{}' ? '' : json('area_routing_json')}</textarea>
    </section>

    <div class="flex justify-end gap-3">
      <a href="/admin/dashboard" class="px-5 py-2.5 rounded-full border border-slate-300 text-sm font-semibold hover:bg-slate-100">Cancel</a>
      <button class="bg-emerald-500 hover:bg-emerald-600 text-white font-semibold px-6 py-2.5 rounded-full">${isNew ? 'Buat Tenant' : 'Simpan Perubahan'}</button>
    </div>
  </form>
</main>`);
}

function messagesPage(tenant, customers, focusPhone, messages) {
  const custList = customers.map(c => `
    <a href="/admin/tenants/${tenant.id}/messages?phone=${encodeURIComponent(c.phone_number)}"
       class="block px-4 py-3 border-b border-slate-100 hover:bg-slate-50 ${c.phone_number === focusPhone ? 'bg-emerald-50/50 border-l-4 border-l-emerald-500' : ''}">
      <div class="font-medium text-sm">${escapeHtml(c.name || '(tanpa nama)')}</div>
      <div class="text-xs text-slate-500 font-mono">${escapeHtml(c.phone_number)}</div>
      <div class="text-[10px] text-slate-400 mt-0.5">${new Date(c.last_active_at).toLocaleString('id-ID')}</div>
    </a>`).join('') || '<div class="p-6 text-center text-slate-400 text-sm">Belum ada customer.</div>';

  const msgs = messages.map(m => {
    const inbound = m.direction === 'inbound';
    const bubbleCls = inbound
      ? 'bg-white border border-slate-200 self-start rounded-tl-sm'
      : 'bg-emerald-500 text-white self-end rounded-tr-sm';
    const meta = `<div class="text-[10px] ${inbound?'text-slate-400':'text-emerald-50/70'} mt-1">${new Date(m.created_at).toLocaleString('id-ID')} · ${escapeHtml(m.media_type || 'text')}</div>`;
    return `<div class="flex flex-col max-w-[78%] ${inbound?'self-start':'self-end ml-auto'}">
      <div class="${bubbleCls} rounded-2xl px-4 py-2 text-sm whitespace-pre-wrap">${escapeHtml(m.content || '')}</div>
      ${meta}
    </div>`;
  }).join('') || '<div class="text-center text-slate-400 text-sm py-10">Belum ada pesan untuk customer ini.</div>';

  return shell(`Messages · ${tenant.business_name}`, `
${adminNav('')}
<main class="max-w-6xl mx-auto p-8">
  <a href="/admin/tenants/${tenant.id}" class="text-sm text-slate-500 hover:text-slate-900">← Kembali ke ${escapeHtml(tenant.business_name)}</a>
  <h1 class="mt-3 text-2xl font-extrabold">Percakapan</h1>
  <p class="text-sm text-slate-500 mb-6">Tenant: <strong>${escapeHtml(tenant.business_name)}</strong></p>

  <div class="grid grid-cols-12 gap-0 bg-white rounded-2xl shadow-sm overflow-hidden" style="height:70vh">
    <aside class="col-span-4 lg:col-span-3 border-r border-slate-200 overflow-y-auto">
      <div class="px-4 py-3 text-xs uppercase tracking-widest text-slate-500 font-bold border-b border-slate-200">Customers</div>
      ${custList}
    </aside>
    <section class="col-span-8 lg:col-span-9 flex flex-col">
      <div class="px-5 py-3 border-b border-slate-200 bg-slate-50">
        <div class="font-semibold">${focusPhone ? escapeHtml(focusPhone) : '(pilih customer)'}</div>
      </div>
      <div class="flex-1 overflow-y-auto p-5 flex flex-col gap-3">
        ${msgs}
      </div>
    </section>
  </div>
</main>`);
}

function demoRequestsPage(list, currentStatus) {
  const filter = (val, label) => `<a href="/admin/demo-requests${val?'?status='+val:''}" class="px-3 py-1.5 rounded-full text-xs font-semibold ${currentStatus===val||(!currentStatus&&!val)?'bg-slate-900 text-white':'bg-slate-100 text-slate-600 hover:bg-slate-200'}">${label}</a>`;
  const rows = list.map(d => `
    <tr class="border-b">
      <td class="py-3 px-4 font-medium">${escapeHtml(d.name)}</td>
      <td class="py-3 px-4">${escapeHtml(d.business_name)}</td>
      <td class="py-3 px-4 font-mono text-xs">${escapeHtml(d.whatsapp_phone)}</td>
      <td class="py-3 px-4"><span class="text-xs bg-slate-100 px-2 py-1 rounded">${escapeHtml(d.industry || '-')}</span></td>
      <td class="py-3 px-4 text-xs text-slate-500 max-w-xs">${escapeHtml((d.message||'').slice(0,140))}</td>
      <td class="py-3 px-4 text-xs text-slate-400">${new Date(d.created_at).toLocaleString('id-ID')}</td>
      <td class="py-3 px-4">
        <form method="POST" action="/admin/demo-requests/${d.id}/status" class="flex gap-2">
          <select name="status" class="border border-slate-300 rounded px-2 py-1 text-xs">
            ${['new','contacted','demo_booked','converted','dropped'].map(s=>`<option value="${s}"${d.status===s?' selected':''}>${s}</option>`).join('')}
          </select>
          <button class="text-xs bg-emerald-500 text-white px-2 py-1 rounded">Save</button>
        </form>
      </td>
    </tr>`).join('') || '<tr><td colspan="7" class="py-10 text-center text-slate-400">Tidak ada request.</td></tr>';

  return shell('Demo Requests', `
${adminNav('demo')}
<main class="max-w-6xl mx-auto p-8">
  <h1 class="text-2xl font-extrabold mb-2">Demo Requests</h1>
  <div class="flex flex-wrap gap-2 mb-6">
    ${filter('','Semua')}
    ${filter('new','Baru')}
    ${filter('contacted','Sudah dikontak')}
    ${filter('demo_booked','Demo dijadwalkan')}
    ${filter('converted','Converted')}
    ${filter('dropped','Dropped')}
  </div>
  <div class="bg-white rounded-2xl shadow-sm overflow-hidden">
    <table class="w-full text-sm">
      <thead class="bg-slate-50 text-left text-xs uppercase text-slate-500 tracking-wider">
        <tr><th class="py-3 px-4">Nama</th><th class="py-3 px-4">Bisnis</th><th class="py-3 px-4">WhatsApp</th><th class="py-3 px-4">Industri</th><th class="py-3 px-4">Pesan</th><th class="py-3 px-4">Diterima</th><th class="py-3 px-4">Status</th></tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  </div>
</main>`);
}

function generateTempPassword() {
  // 12 chars: lowercase + digits, easy to read aloud / WhatsApp without ambiguity
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789'; // no 0/o/1/l/i to avoid confusion
  const bytes = crypto.randomBytes(12);
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

function tenantUsersPage(t, users, createdParam, err) {
  // createdParam is "email|password" from redirect after successful create
  let createdBanner = '';
  if (createdParam) {
    const [email, password] = createdParam.split('|');
    createdBanner = `
      <div class="bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-2xl p-5 mb-6">
        <div class="font-bold text-sm mb-2">✅ User dibuat. Kirim credential ini ke user via WhatsApp / email:</div>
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
        <p class="text-xs text-slate-600 mt-3">User WAJIB ganti password setelah login pertama. Halaman ini hanya tampil sekali — copy sekarang!</p>
      </div>`;
  }

  const userRows = users.map(u => `
    <tr class="border-b">
      <td class="py-3 px-4 font-medium">${escapeHtml(u.name || '—')}</td>
      <td class="py-3 px-4 font-mono text-xs">${escapeHtml(u.email)}</td>
      <td class="py-3 px-4"><span class="text-xs bg-slate-100 px-2 py-1 rounded uppercase">${escapeHtml(u.role)}</span></td>
      <td class="py-3 px-4 font-mono text-xs">${escapeHtml(u.phone || '—')}</td>
      <td class="py-3 px-4 text-xs text-slate-400">${u.last_login_at ? new Date(u.last_login_at).toLocaleString('id-ID') : 'Belum pernah'}</td>
      <td class="py-3 px-4 text-right">
        <form method="POST" action="/admin/tenants/${t.id}/users/${u.id}/delete" onsubmit="return confirm('Hapus user ${escapeHtml(u.email)}?')" style="display:inline">
          <button class="text-xs text-rose-600 hover:underline">Hapus</button>
        </form>
      </td>
    </tr>`).join('') || '<tr><td colspan="6" class="py-10 text-center text-slate-400">Belum ada user dashboard. Tambah satu di bawah.</td></tr>';

  const seatLimits = { basic: 2, pro: 10, enterprise: 9999 };
  const limit = seatLimits[t.plan] ?? 2;
  const atLimit = users.length >= limit;

  return shell(`Users · ${t.business_name}`, `
${adminNav('')}
<main class="max-w-4xl mx-auto p-8">
  <a href="/admin/tenants/${t.id}" class="text-sm text-slate-500 hover:text-slate-900">← Kembali ke ${escapeHtml(t.business_name)}</a>
  <h1 class="mt-3 text-2xl font-extrabold">User Dashboard</h1>
  <p class="text-sm text-slate-500 mb-6">Akun yang bisa login ke <code>/app/login</code> untuk tenant <strong>${escapeHtml(t.business_name)}</strong>.</p>

  ${createdBanner}
  ${err ? `<div class="bg-rose-50 text-rose-700 text-sm rounded p-3 mb-6">${escapeHtml(err)}</div>` : ''}

  <div class="bg-white rounded-2xl shadow-sm overflow-hidden mb-8">
    <div class="px-4 py-3 border-b border-slate-200 text-xs text-slate-500 flex justify-between">
      <span>${users.length} dari ${limit} seat terpakai (plan <strong>${escapeHtml(t.plan)}</strong>)</span>
    </div>
    <table class="w-full text-sm">
      <thead class="bg-slate-50 text-left text-xs uppercase text-slate-500 tracking-wider">
        <tr><th class="py-3 px-4">Nama</th><th class="py-3 px-4">Email</th><th class="py-3 px-4">Role</th><th class="py-3 px-4">WhatsApp</th><th class="py-3 px-4">Last login</th><th class="py-3 px-4"></th></tr>
      </thead>
      <tbody>${userRows}</tbody>
    </table>
  </div>

  ${atLimit ? `<div class="bg-amber-50 text-amber-800 text-sm rounded p-3 mb-6">⚠️ Plan ${escapeHtml(t.plan)} dibatasi ${limit} seat. Upgrade dulu untuk menambah user.</div>` : `
  <section class="bg-white p-6 rounded-2xl shadow-sm">
    <h2 class="font-bold text-lg mb-1">+ Tambah user baru</h2>
    <p class="text-xs text-slate-500 mb-4">Sistem otomatis generate password sementara. Kamu copy + share ke user via WhatsApp.</p>
    <form method="POST" action="/admin/tenants/${t.id}/users" class="grid md:grid-cols-2 gap-4">
      <div><label class="text-sm font-semibold">Email <span class="text-rose-500">*</span></label>
        <input required name="email" type="email" placeholder="maya@bisnis.co.id" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" /></div>
      <div><label class="text-sm font-semibold">Nama</label>
        <input name="name" placeholder="Maya Wulandari" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" /></div>
      <div><label class="text-sm font-semibold">Role <span class="text-rose-500">*</span></label>
        <select required name="role" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 text-sm">
          <option value="owner">Owner (full akses + billing)</option>
          <option value="admin" selected>Admin (full kecuali billing)</option>
          <option value="agent">Agent (reply + edit lead)</option>
          <option value="viewer">Viewer (read-only)</option>
        </select></div>
      <div><label class="text-sm font-semibold">WhatsApp (opsional)</label>
        <input name="phone" placeholder="628123456789" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 text-sm font-mono" /></div>
      <div class="md:col-span-2 flex justify-end">
        <button class="bg-emerald-500 hover:bg-emerald-600 text-white font-semibold px-6 py-2.5 rounded-full">+ Buat user</button>
      </div>
    </form>
  </section>`}
</main>`);
}

// Suppress unused warning on pool import (kept for future use)
export const _pool = pool;
