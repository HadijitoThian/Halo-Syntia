# Tenant onboarding playbook

This is the human-side process for bringing a new SME tenant onto Halo Syntia. The tech side is just admin form-filling; the value is in the discovery interview that produces a high-quality knowledge pack.

## Sales flow

### 1. Demo call (30 min)
**Goal:** confirm fit, walk through how Halo Syntia works, set expectations.

Agenda:
- 5 min — listen: what's their current sales process, what's broken
- 10 min — demo: send a test WhatsApp to one of our reference tenants, show real-time chat behavior
- 5 min — admin tour: dashboard, messages viewer, escalation routing
- 5 min — pricing + setup process
- 5 min — Q&A + propose next step

**Disqualifiers (politely decline):**
- Team < 1 person (no one to onboard)
- Industry we can't yet template (e.g. regulated healthcare with PII concerns) — defer
- Expects bot to do compliance/legal work (not our scope)

### 2. Setup payment
- Generate the **Rp 2.500.000** setup invoice from Admin → tenant page → **Generate payment link** (Midtrans Snap), then send the link via WhatsApp. Bank transfer remains a fallback.
- The Midtrans notification auto-marks the tenant `setup_paid_at` + `status = active` once paid (per-transaction `X-Override-Notification`, so other Midtrans apps are unaffected).
- Don't start work until paid
- This covers: onboarding session, WhatsApp registration assistance, initial knowledge pack training, 2 weeks fine-tuning

### 3. Industry template selection
Show the 4 templates → pick the closest fit. If none fit cleanly, this becomes a `custom` industry — same flow but we build the knowledge pack from scratch instead of using template defaults.

## Knowledge pack interview (60-90 min)

This is the **most important conversation**. Bot quality is 80% knowledge pack quality.

**Format:** video call with the tenant's owner/founder + their sales head (if different). Record with permission.

### Section 1 — Business identity (10 min)
- Legal name, brand name, tagline
- Office addresses (with neighborhood/area context)
- Office hours
- Years in business
- Key differentiator (what makes them different from 3 nearest competitors)

### Section 2 — Products / services (20 min)
- Full product/service list with pricing tiers
- What's bundled vs upsell
- Inventory model (in stock vs made-to-order vs project-based)
- Common bundles or popular combos
- Promo / discount cadence

### Section 3 — Customer journey (15 min)
For each stage (awareness → interest → consideration → decision → post-purchase):
- What questions do prospects ask?
- What's the typical timeline at each stage?
- Where do prospects drop off?
- What converts them?

### Section 4 — Sales scripts + objection handlers (15 min)
- "Walk me through what your best sales rep says in the first 3 messages of a new lead"
- Top 5 objections you hear weekly + your team's best responses
- Anchor strategies: when prospect says X, you compare to Y
- Banned topics (things the bot must NOT promise — e.g. specific discounts, admission outcomes, delivery dates)

### Section 5 — Staff routing (10 min)
For each staff member who handles WhatsApp leads:
- Name (first name is fine)
- Role (Counselor, Sales Rep, Customer Service)
- WhatsApp number (E.164, no +)
- Area they cover (BSD, PIK, Jakarta Selatan, etc.) — or just "all"
- When should the bot route TO this person specifically?

Compile into `staff_directory_json` + `area_routing_json`.

### Section 6 — Disqualification criteria (5 min)
- "What's a 'bad lead' you don't want to spend time on?"
- These go into the knowledge pack so the bot can gently decline / not push close

### Section 7 — Escalation triggers (5 min)
- What questions MUST go to a human? (pricing discounts, refunds, custom requests, complaints)
- These should trigger immediate escalation, not bot answers

## Output of the interview

Write up into:
- `business_profile.json` (offices, hours, products list, industry_rules — the rules paragraph is critical)
- `knowledge_pack.md` (~1500-2500 words)
- `sales_scripts.md` (10-20 named script patterns)
- `objection_handlers.md` (top 5-8 objections with full response patterns)
- `staff_directory_json` + `area_routing_json` (paste-into-admin format)

Paste these into the tenant's row in the admin.

## WhatsApp registration

Schedule a separate 60-90 min session for WhatsApp Cloud API registration. Use [`WHATSAPP_SETUP.md`](WHATSAPP_SETUP.md) as the script. This requires:
- The tenant's chosen dedicated phone number
- Access to their Meta Business account (or create one)
- An hour of focused time (some Meta steps wait for verification)

After registration completes, paste the `phone_number_id` + `access_token` into their tenant row.

## Test phase (1 week)

1. **Day 1**: Internal test. From a personal WhatsApp, send 10-15 messages to the tenant's number simulating various prospect personas. Verify:
   - Bot responds in correct language (default ID, switches to EN if customer does)
   - Sales arc follows discovery → vision → match → anchor → reveal sequence
   - Bot does NOT lead with pricing
   - Bot does NOT use banned phrases
   - Staff escalation works (#REF-N flow tested)
   - Media OCR works (send a photo of a brochure, customer photo, etc.)

2. **Day 2-5**: Send to tenant for live testing. They send messages from their own customer base (or friends posing as prospects). Capture pain points.

3. **Day 6-7**: Iterate on knowledge pack + sales scripts based on observations. Save changes in admin.

## Go-live

When the tenant is happy with the test phase:
- Update tenant status from `trial` → `active` in admin
- Switch the tenant's main marketing number (Instagram bio, website CTA, business card) to the registered number
- Public launch

## First 4 weeks post-launch — weekly check-ins

Each week:
- Pull last 7 days' conversations from admin → messages viewer
- Look for: bot answered when it shouldn't have, bot didn't escalate when it should have, customers complained about tone
- Adjust prompts / knowledge pack as needed
- Track conversion (chat-to-lead, lead-to-customer) — share with tenant

After week 4: monthly check-ins for the rest of year 1, then quarterly.

## Quarterly business review

For Pro+ tenants, schedule a 30-min QBR each quarter:
- Volume trends (conversations, leads, conversion)
- New products / pricing changes → update knowledge pack
- New staff → update staff directory
- New objection patterns → update objection handlers
- Roadmap items they want from the platform

## Off-boarding (if they cancel)

- Final invoice
- Export their data (`customers`, `messages`, `escalations`) to CSV
- Provide the CSV to them within 7 days
- 30-day grace period during which data stays in DB
- After 30 days: hard delete via `delete from tenants where id = N` (cascade removes children)
- Send a farewell email; offer 25% discount to come back later
