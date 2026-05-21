// lib/logger.js — minimal structured logger
// NEVER log: WhatsApp tokens, JWT secrets, encryption keys, passwords, full media buffers.

const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };
const currentLevel = LEVELS[(process.env.LOG_LEVEL || 'info').toLowerCase()] ?? LEVELS.info;

function fmt(level, msg, meta) {
  const entry = {
    t: new Date().toISOString(),
    level,
    msg,
    ...(meta && typeof meta === 'object' ? meta : {}),
  };
  return JSON.stringify(entry);
}

function redact(meta) {
  if (!meta || typeof meta !== 'object') return meta;
  const out = {};
  for (const [k, v] of Object.entries(meta)) {
    const lk = k.toLowerCase();
    if (lk.includes('token') || lk.includes('secret') || lk.includes('password') || lk.includes('api_key') || lk.includes('apikey') || lk === 'authorization') {
      out[k] = '[REDACTED]';
    } else if (Buffer.isBuffer(v)) {
      out[k] = `[Buffer:${v.length}B]`;
    } else {
      out[k] = v;
    }
  }
  return out;
}

export const logger = {
  error: (msg, meta) => { if (currentLevel >= LEVELS.error) console.error(fmt('error', msg, redact(meta))); },
  warn:  (msg, meta) => { if (currentLevel >= LEVELS.warn)  console.warn(fmt('warn', msg, redact(meta))); },
  info:  (msg, meta) => { if (currentLevel >= LEVELS.info)  console.log(fmt('info', msg, redact(meta))); },
  debug: (msg, meta) => { if (currentLevel >= LEVELS.debug) console.log(fmt('debug', msg, redact(meta))); },
};

export default logger;
