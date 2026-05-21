# Automotive Template — Customization Guide

For authorized dealers (Toyota, Honda, Suzuki, Mitsubishi, etc.) and used car businesses with light adaptation.

## Customization checklist
- [ ] Replace lineup with your actual models + OTR ranges
- [ ] List financing partners (BCA Finance, TAF, MTF, dll.) with current rates
- [ ] Add `staff_directory_json` with sales names + assigned brands/segments
- [ ] Set `area_routing_json` if multiple showrooms
- [ ] Update consumption / spec numbers per varian
- [ ] Decide trade-in policy (accept all brands? specific brands only?)

## Tracked signals
`preferred_brand`, `preferred_model`, `budget_range`, `financing_path` (cash/credit/leasing), `current_car`, `family_size`, `primary_use_case`, `timeline`, `trade_in_interest`

## Discovery sequence
1. Use case (daily commute / family / business / off-road)
2. Family size (affirms MPV vs SUV vs city car)
3. Brand/model preference (or open)
4. Budget total + financing path
5. Current car (trade-in lead)
6. Timeline

## Anchor strategies
1. **Grab/taksi online comparison** — monthly ride-hailing vs cicilan
2. **TCO 5 years** — purchase + BBM + service + depreciation, per month equivalent
3. **Resale value** — your brand vs competitor at 5 years

## Conversion lever: TEST DRIVE
The single most powerful conversion tool. Always offer. Hot leads (budget + model confirmed) should be invited to test drive WITHIN 24 hours.

## Don't
- Don't quote final promo discount amounts — sales human approves
- Don't trash competitors
- Don't promise delivery dates without checking inventory
- Don't quote service costs without confirming current price list
