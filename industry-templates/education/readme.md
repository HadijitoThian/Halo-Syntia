# Education Template — Customization Guide

This template is for **education consultancies** (overseas study agents, IELTS schools, tutoring centers, university preparation services).

## Files in this template

| File | What to customize |
|---|---|
| `business_profile.example.json` | Business name, addresses, hours, products, industry rules |
| `knowledge.example.md` | Country list, packages, pricing ranges, alumni outcomes, differentiators |
| `sales_scripts.example.md` | Real names of counselors, real package names, region-specific anchors |
| `objection_handlers.example.md` | Add objections specific to your market segment |

## Customization checklist

- [ ] Replace EVERY `[FILL IN]` marker
- [ ] Verify pricing ranges (do NOT include exact prices in `knowledge.md` if you want flexibility — use ranges)
- [ ] Add staff names to `staff_directory_json` (in tenants table, not here)
- [ ] Set `language_default` to `id` for Indonesian-first, `en` for international-first
- [ ] Test the bot with parent-inquiring-for-child scenarios — this is your most common case

## Key signals the bot will track per customer

- `grade_level` — kelas 10/11/12, fresh graduate, working professional
- `current_school` — sekolah asal (penting untuk shortlist)
- `target_country` — Australia / UK / US / Singapore / Canada / etc.
- `target_major` — broad field (engineering, business, medicine, arts)
- `target_intake_year` — Feb/Jul of which year
- `ielts_status` — none / preparing / X.X overall
- `budget_range` — annual all-in budget for tuition + living
- `parent_involvement` — solo decision vs family decision

## Discovery sequence (recommended)

1. Grade level + current school
2. Target country (open or specific)
3. Target major / field of interest
4. Intake year + timing
5. English readiness (IELTS / TOEFL)
6. Budget context

Once 4+ of these are known, bot transitions to VISION → MATCH → ANCHOR → REVEAL.

## Anchor strategies (in order of effectiveness)

1. **Indonesian top private university cost** — Rp 600-800 juta over 4 years
2. **Gap year opportunity cost** — Rp 100+ juta lost income + delayed career
3. **IELTS retake cost** — Rp 12-15 juta for 3-4 self-attempts vs Rp 5-7 juta coached

## Common escalation triggers

- Scholarship-specific questions (amount, eligibility)
- Visa rejection history
- Wants in-person meeting
- Comparing 3+ agents with written proposal request
- Postgraduate research (needs supervisor match)
