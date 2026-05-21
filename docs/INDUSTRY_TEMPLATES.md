# Industry templates — how they work

## What is an industry template

A starter pack of 5 files that gets the bot from cold start to "70% useful" quickly. The remaining 30% is the tenant-specific customization done during onboarding (real names, real prices, real differentiators).

| File | Purpose |
|---|---|
| `business_profile.example.json` | Structured config: offices, hours, products list, **industry-specific behavioural rules** that go into the system prompt |
| `knowledge.example.md` | Long-form Markdown: about the business, products, pricing philosophy, common questions, anchor strategies, escalation triggers |
| `sales_scripts.example.md` | 10-20 labeled script patterns the bot can reference (cold-intro, discovery, vision-cast, anchor, soft-close, handover) |
| `objection_handlers.example.md` | Top objections + multi-step response patterns |
| `readme.md` | Customization guide for this specific industry |

## How templates load

When a tenant is created via admin → **+ Tenant Baru**:
- If the form's Knowledge Pack / Scripts / Objection Handlers / Business Profile fields are LEFT BLANK, `lib/admin.js → loadTemplateDefaults()` reads the chosen industry's `.example.*` files from `industry-templates/<industry>/` and uses them as the starting content.
- Once saved, the content lives in the tenant's row (`knowledge_pack_md`, `sales_scripts_md`, etc.). Changing the template files later does NOT auto-update existing tenants. Each tenant is independent.

## Industries shipped in v1

| Slug | Template covers |
|---|---|
| `education` | Overseas study consultancies, IELTS schools, university preparation |
| `real_estate` | Residential agents, developers, ruko, apartemen |
| `automotive` | Authorized dealers (Toyota/Honda/etc.), used cars with light adaptation |
| `saas` | B2B software, martech, salestech, opstech, agencies |
| `custom` | No template loads — knowledge pack built from scratch during onboarding |

## What makes industry templates DIFFERENT from each other

Same universal sales arc + same mirroring + same pacing rules — but the **discovery questions**, **anchor strategies**, and **objection patterns** are industry-specific:

| Dimension | Education | Real Estate | Automotive | SaaS B2B |
|---|---|---|---|---|
| Discovery focus | Grade, country, IELTS, budget | Area, type, bedrooms, financing | Use case, family, budget, financing | Team size, current stack, pain, DM |
| Common inquirer | Parent (for child) | Couple / individual | Family head | IC, manager, or DM |
| Anchor strategy | Indonesian uni cost / gap year | Rent-vs-buy / inflation | TCO 5yr / Grab equiv | Labour cost / lost deals |
| Hot lead signal | Profile complete + IELTS pegang | Budget + area + timeline | Budget + model + test drive yes | Pain confirmed + DM identified |
| Escalate trigger | Scholarship amount, visa | Custom property, offer letter | Discount approval, trade-in | Custom integration, Enterprise |

## Adding a new industry template

1. Create the directory: `industry-templates/<slug>/`
2. Copy the 5 file structure from an existing template
3. Fill in:
   - `business_profile.example.json` with realistic defaults and a strong `industry_rules` paragraph (this goes directly into the system prompt)
   - `knowledge.example.md` with the 9 standard sections (About, Products, Pricing Philosophy, Anchor Comparisons, Common Questions, Red Flags, Escalation Triggers, Links)
   - `sales_scripts.example.md` with at least 10 named scripts
   - `objection_handlers.example.md` with 5+ objection patterns
   - `readme.md` with discovery signals, anchor strategies, escalation triggers
4. Update `lib/admin.js → parseTenantForm` → `allowedIndustries` array
5. Update `views/landing.html` demo form `<select name="industry">` options
6. Update `schema.sql` `tenants.industry_template` CHECK constraint + add a migration
7. Add a card to the landing page's `#industri` section with a representative image

## Quality bar for templates

A template is "good" when:
- A real SME owner reading the `knowledge.md` can recognise 60-70% of it as accurate for their business (just needs `[FILL IN]` replaced)
- The `industry_rules` paragraph captures the 3-5 most important industry-specific behaviours
- The `sales_scripts.md` has at least one anchor strategy + at least one objection handler script
- The `readme.md` lists discovery signals in the recommended order

## Don't

- ❌ Don't bake exact prices into the template — use `[FILL IN]` markers
- ❌ Don't reference SpecTa (the SpecTa-derived patterns are baked into `prompt-composer.js`, not into templates)
- ❌ Don't include real customer names / testimonials (those are per-tenant)
- ❌ Don't make templates too long — > 3000 words and the system prompt blows past token budgets
- ❌ Don't add industry-specific behaviour to `prompt-composer.js` — that's universal-only. Industry rules live in `business_profile.industry_rules`.
