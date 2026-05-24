// lib/app-auth.js — Tenant (client) dashboard auth.
// Separate from /admin: tenant users get a different JWT cookie (app_jwt)
// scoped to their tenant_id. Every downstream query MUST use req.user.tenant_id.

import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';

import {
  getTenantUserAnyByEmail, getTenantUserById, touchTenantUserLogin,
} from './db.js';

const COOKIE_NAME = 'app_jwt';
const TOKEN_TTL = '12h';

function getSecret() {
  const s = process.env.JWT_SECRET;
  if (!s || s.length < 32) throw new Error('JWT_SECRET must be set (>=32 chars)');
  return s;
}

export function parseCookie(header, name) {
  if (!header) return null;
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

function setAuthCookie(res, token) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie',
    `${COOKIE_NAME}=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=43200${secure}`);
}

export function clearAuthCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; HttpOnly; Path=/; Max-Age=0`);
}

export function requireAuth(req, res, next) {
  const token = parseCookie(req.headers.cookie, COOKIE_NAME);
  if (!token) return res.redirect('/app/login');
  try {
    const payload = jwt.verify(token, getSecret(), { algorithms: ['HS256'] });
    req.user = payload; // { user_id, tenant_id, role, email, name }
    next();
  } catch {
    clearAuthCookie(res);
    res.redirect('/app/login');
  }
}

export function requireRole(allowed) {
  const allowedSet = new Set(Array.isArray(allowed) ? allowed : [allowed]);
  return (req, res, next) => {
    if (!req.user) return res.redirect('/app/login');
    if (!allowedSet.has(req.user.role)) return res.status(403).send('Forbidden');
    next();
  };
}

// Verify password against ALL tenant accounts under this email and return
// the first match. Allows a person to have logins on multiple tenants (rare
// for v1 but architecturally clean).
export async function authenticate(email, password) {
  if (!email || !password) return null;
  const candidates = await getTenantUserAnyByEmail(email);
  for (const u of candidates) {
    try {
      const ok = await bcrypt.compare(password, u.password_hash);
      if (ok) return u;
    } catch { /* skip malformed hash */ }
  }
  return null;
}

export async function issueToken(res, user) {
  const payload = {
    user_id: user.id,
    tenant_id: user.tenant_id,
    role: user.role,
    email: user.email,
    name: user.name || null,
  };
  const token = jwt.sign(payload, getSecret(), { algorithm: 'HS256', expiresIn: TOKEN_TTL });
  setAuthCookie(res, token);
  await touchTenantUserLogin(user.tenant_id, user.id);
  return token;
}

// Helpers exposed for routes
export { getTenantUserById };
