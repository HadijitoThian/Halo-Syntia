// scripts/gen-images.js — generate landing page imagery via DeepInfra FLUX 1.1 Pro.
//
// USAGE:  DEEPINFRA_API_KEY=xxx node scripts/gen-images.js
//
// NEVER hard-code the API key here. It must come from the environment so this
// file stays safe to commit to git.
//
// Outputs JPEG files to public/images/.

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(__dirname, '..', 'public', 'images');

const API_KEY = process.env.DEEPINFRA_API_KEY;
if (!API_KEY) {
  console.error('DEEPINFRA_API_KEY env var is required (do not hard-code it in this file)');
  process.exit(1);
}

const MODEL_URL = 'https://api.deepinfra.com/v1/inference/black-forest-labs/FLUX-1.1-pro';

const IMAGES = [
  {
    name: 'hero.jpg',
    width: 1344, height: 768,
    prompt: `Photorealistic editorial photograph of a happy young Indonesian small business owner in her early 30s, smiling warmly while looking at her smartphone. She is in a bright modern minimalist Jakarta café with greenery and warm golden afternoon light. On her phone screen, a WhatsApp chat is clearly visible with a green notification badge. She holds a cup of coffee in the other hand. Shot on Sony A7IV, 50mm lens, shallow depth of field, cinematic lighting, vibrant but natural colors, candid feel, no logos, magazine quality. Background slightly blurred. She wears a stylish casual modern outfit. Mood: confident, modern, optimistic, professional but warm.`,
  },
  {
    name: 'industry-education.jpg',
    width: 1024, height: 1024,
    prompt: `Photorealistic candid photo of an Indonesian mother and her teenage daughter sitting together at a clean modern home dining table, both smiling and looking at a laptop screen. University brochures and a notebook are visible on the table. Soft natural window light, warm tones, modern Indonesian home interior. Shot on 35mm, shallow depth of field. Mother in her early 40s, daughter around 17, both well-dressed casual. Mood: warm, hopeful, planning the future together. Editorial photography style.`,
  },
  {
    name: 'industry-property.jpg',
    width: 1024, height: 1024,
    prompt: `Photorealistic editorial photo of a young Indonesian real estate agent (woman, late 20s, professional smart-casual blazer) showing a smartphone to an Indonesian couple in front of a modern minimalist two-story cluster house in BSD City Jakarta suburb. Bright sunny day, neat landscaping, contemporary architecture, palm trees. The agent is smiling and gesturing toward the house. Shot on 50mm, slight zoom, photojournalism style. Mood: aspirational, modern Indonesian middle-class lifestyle.`,
  },
  {
    name: 'industry-automotive.jpg',
    width: 1024, height: 1024,
    prompt: `Photorealistic editorial photo inside a sleek modern Indonesian car dealership showroom. A friendly Indonesian salesman in a crisp shirt is showing a tablet to an Indonesian family (couple in their 30s plus a young child) standing next to a modern silver SUV. Bright LED ceiling lights, polished floor, glass walls. The family looks engaged and excited. Shot on 35mm, photojournalism style. Mood: trustworthy, modern retail experience.`,
  },
  {
    name: 'industry-saas.jpg',
    width: 1024, height: 1024,
    prompt: `Photorealistic editorial photo of a small diverse Indonesian startup team (3-4 people, 20s-30s, mixed gender) collaborating around a large monitor showing a colorful analytics dashboard in a modern bright co-working space in Jakarta. One person is gesturing toward the screen, others are nodding and smiling. Modern minimalist desks, plants, exposed concrete and wood interior. Shot on 35mm, shallow depth of field, candid. Mood: dynamic, innovative, modern Indonesian tech startup vibe.`,
  },
  {
    name: 'chat-mockup.jpg',
    width: 1024, height: 1344,
    prompt: `Photorealistic close-up photograph of an Indonesian person's hands holding a modern smartphone vertically. The phone screen shows a WhatsApp conversation interface clearly visible. Warm wood desk background slightly blurred, indoor café ambient lighting, golden hour. Shot on 85mm, shallow depth of field. Realistic skin tone, manicured nails. The phone has a sleek modern case. Mood: intimate, modern messaging culture, premium feel. No text legible on screen — just the recognizable WhatsApp green-and-white chat layout.`,
  },
];

async function generateOne({ name, prompt, width, height }) {
  const dest = path.join(OUT_DIR, name);
  process.stdout.write(`→ ${name} (${width}x${height}) ... `);

  const body = {
    prompt,
    width,
    height,
    num_inference_steps: 28,
    guidance_scale: 3.5,
    num_images: 1,
    safety_tolerance: 5,
    seed: Math.floor(Math.random() * 1_000_000),
  };

  const res = await fetch(MODEL_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  const text = await res.text();
  if (!res.ok) {
    console.log('FAIL');
    console.error(`HTTP ${res.status}: ${text.slice(0, 500)}`);
    return false;
  }

  let json;
  try { json = JSON.parse(text); }
  catch {
    console.log('FAIL (non-JSON response)');
    console.error(text.slice(0, 500));
    return false;
  }

  // Response shape variants
  let imgPayload = null;
  if (Array.isArray(json.images) && json.images[0]) imgPayload = json.images[0];
  else if (json.image_url) imgPayload = json.image_url;
  else if (json.image && typeof json.image === 'string') imgPayload = json.image;

  if (!imgPayload) {
    console.log('FAIL (no image in response)');
    console.error(JSON.stringify(json).slice(0, 500));
    return false;
  }

  let buf;
  if (imgPayload.startsWith('data:')) {
    const m = imgPayload.match(/^data:[^;]+;base64,(.+)$/);
    if (!m) { console.log('FAIL (bad data URL)'); return false; }
    buf = Buffer.from(m[1], 'base64');
  } else if (imgPayload.startsWith('http')) {
    const r = await fetch(imgPayload);
    if (!r.ok) { console.log(`FAIL (image fetch ${r.status})`); return false; }
    buf = Buffer.from(await r.arrayBuffer());
  } else {
    // Bare base64
    try { buf = Buffer.from(imgPayload, 'base64'); }
    catch { console.log('FAIL (cannot decode)'); return false; }
  }

  await fs.writeFile(dest, buf);
  console.log(`OK (${(buf.length / 1024).toFixed(1)} KB)`);
  return true;
}

await fs.mkdir(OUT_DIR, { recursive: true });

let ok = 0, fail = 0;
for (const img of IMAGES) {
  // Sequential to be polite to the API
  const success = await generateOne(img);
  if (success) ok++; else fail++;
}

console.log(`\nDone. ${ok} succeeded, ${fail} failed. Output: ${OUT_DIR}`);
