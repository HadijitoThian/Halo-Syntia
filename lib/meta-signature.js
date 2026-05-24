// lib/meta-signature.js — verify Meta's X-Hub-Signature-256 header.
//
// Meta signs every webhook POST body with HMAC-SHA256 keyed by your App Secret.
// Without this check, anyone with our webhook URL can spoof inbound messages.
//
// Setup: in Meta Developer console → App → Settings → Basic → App Secret.
// Set as META_APP_SECRET env var. Same secret used across all tenants
// (the platform-level Meta app, not per-tenant).

import crypto from 'node:crypto';
import { logger } from './logger.js';

/**
 * Constant-time HMAC-SHA256 verification of a raw request body.
 *
 * @param {Buffer} rawBody     The raw request body bytes (NOT parsed JSON)
 * @param {string} signature   The full header value, e.g. "sha256=abc123..."
 * @param {string} appSecret   The Meta App Secret
 * @returns {boolean} true iff signature matches
 */
export function verifyMetaSignature(rawBody, signature, appSecret) {
  if (!appSecret) return false;
  if (!signature || typeof signature !== 'string') return false;
  if (!signature.startsWith('sha256=')) return false;
  if (!rawBody || !Buffer.isBuffer(rawBody)) return false;

  const provided = signature.slice('sha256='.length);
  const expected = crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');

  // Both must be the same length for timingSafeEqual; otherwise constant-time-false
  if (provided.length !== expected.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(provided, 'hex'), Buffer.from(expected, 'hex'));
  } catch {
    return false;
  }
}

/**
 * Express middleware: requires raw body on req.body (e.g. via express.raw()).
 * On success, parses JSON into req.body. On failure, returns 401 (signature
 * mismatch) or 400 (malformed). In dev (NODE_ENV !== 'production') the check
 * is permissive when META_APP_SECRET is unset, to avoid friction during
 * local Meta webhook testing.
 */
export function metaSignatureMiddleware(req, res, next) {
  const appSecret = process.env.META_APP_SECRET;
  const isProd = process.env.NODE_ENV === 'production';

  // Body should be a Buffer because we mounted express.raw() for this route
  const raw = req.body;
  if (!Buffer.isBuffer(raw)) {
    logger.error('meta_signature.middleware.no_raw_body');
    return res.sendStatus(400);
  }

  if (!appSecret) {
    if (isProd) {
      logger.error('meta_signature.missing_app_secret_in_production');
      return res.sendStatus(500);
    }
    logger.warn('meta_signature.dev_mode_skipped_check');
  } else {
    const sig = req.headers['x-hub-signature-256'];
    if (!verifyMetaSignature(raw, sig, appSecret)) {
      logger.warn('meta_signature.invalid', {
        ip: req.ip,
        has_sig: !!sig,
        body_size: raw.length,
      });
      return res.sendStatus(401);
    }
  }

  // Parse JSON now that signature is good
  try {
    req.body = JSON.parse(raw.toString('utf8'));
  } catch {
    return res.sendStatus(400);
  }
  next();
}
