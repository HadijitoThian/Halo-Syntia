// lib/rate-limit.js — small in-memory sliding-window rate limiter.
// Zero deps. Resets on process restart (acceptable for Railway).
//
// Usage:
//   import { rateLimit } from './rate-limit.js';
//   app.post('/login', rateLimit({ windowMs: 10*60*1000, max: 10 }), handler);

import { logger } from './logger.js';

const buckets = new Map(); // key -> array of timestamps (ms)

// Hourly cleanup so memory stays bounded if traffic shifts patterns
setInterval(() => {
  const now = Date.now();
  for (const [key, arr] of buckets) {
    const fresh = arr.filter(t => t > now - 24 * 60 * 60 * 1000);
    if (fresh.length) buckets.set(key, fresh);
    else buckets.delete(key);
  }
}, 60 * 60 * 1000).unref();

/**
 * Build a rate-limit middleware.
 * @param {object} opts
 * @param {number} opts.windowMs  Time window in ms (e.g. 10*60*1000)
 * @param {number} opts.max       Max requests in window
 * @param {string} [opts.label]   Tag for logs (e.g. "demo-request")
 * @param {(req)=>string} [opts.keyFn]  Override key. Default = req.ip
 * @param {boolean} [opts.json]   If true, respond JSON; else simple text
 */
export function rateLimit(opts) {
  const { windowMs, max, label = '', json = false, keyFn = (req) => req.ip || 'unknown' } = opts;
  if (!windowMs || !max) throw new Error('rateLimit: windowMs and max required');
  return function rateLimitMw(req, res, next) {
    const key = `${label || req.path}:${keyFn(req)}`;
    const now = Date.now();
    const cutoff = now - windowMs;
    let arr = buckets.get(key) || [];
    arr = arr.filter(t => t > cutoff);
    if (arr.length >= max) {
      const retryMs = (arr[0] + windowMs) - now;
      const retrySec = Math.ceil(retryMs / 1000);
      logger.warn('rate_limit.exceeded', { label, key, retry_sec: retrySec });
      res.setHeader('Retry-After', String(retrySec));
      if (json) return res.status(429).json({ error: 'rate_limited', retry_after_sec: retrySec });
      return res.status(429).send(`Terlalu banyak permintaan. Coba lagi dalam ${retrySec} detik.`);
    }
    arr.push(now);
    buckets.set(key, arr);
    next();
  };
}

// Test helper — exposed so tests can flush state
export function _resetForTests() { buckets.clear(); }
