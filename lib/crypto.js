// lib/crypto.js — AES-256-GCM for WhatsApp token encryption at rest.
// Key: 32-byte hex string in ENCRYPTION_KEY env var (64 hex chars).
// Output format: base64( iv[12] || authTag[16] || ciphertext )

import crypto from 'node:crypto';

const ALG = 'aes-256-gcm';
const IV_LEN = 12;
const TAG_LEN = 16;

let cachedKey = null;
function getKey() {
  if (cachedKey) return cachedKey;
  const hex = process.env.ENCRYPTION_KEY;
  if (!hex || hex.length !== 64) {
    throw new Error('ENCRYPTION_KEY must be 64 hex chars (32 bytes). Generate with: openssl rand -hex 32');
  }
  cachedKey = Buffer.from(hex, 'hex');
  if (cachedKey.length !== 32) throw new Error('ENCRYPTION_KEY decoded length != 32 bytes');
  return cachedKey;
}

export function encrypt(plaintext) {
  if (typeof plaintext !== 'string') throw new TypeError('encrypt: plaintext must be a string');
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv(ALG, getKey(), iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString('base64');
}

export function decrypt(payload) {
  if (typeof payload !== 'string' || !payload) throw new TypeError('decrypt: payload must be a non-empty string');
  const buf = Buffer.from(payload, 'base64');
  if (buf.length < IV_LEN + TAG_LEN + 1) throw new Error('decrypt: payload too short');
  const iv = buf.subarray(0, IV_LEN);
  const tag = buf.subarray(IV_LEN, IV_LEN + TAG_LEN);
  const enc = buf.subarray(IV_LEN + TAG_LEN);
  const decipher = crypto.createDecipheriv(ALG, getKey(), iv);
  decipher.setAuthTag(tag);
  const dec = Buffer.concat([decipher.update(enc), decipher.final()]);
  return dec.toString('utf8');
}

// Quick self-test helper (used by scripts/, not on hot path)
export function selfTest() {
  const sample = 'EAAG-test-token-' + crypto.randomBytes(8).toString('hex');
  const enc = encrypt(sample);
  const dec = decrypt(enc);
  if (dec !== sample) throw new Error('crypto self-test failed: round-trip mismatch');
  return true;
}
