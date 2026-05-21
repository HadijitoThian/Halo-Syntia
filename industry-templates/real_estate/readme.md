# Real Estate Template — Customization Guide

For residential / commercial real estate agencies. Focus on lead qualification before site visit.

## Customization checklist
- [ ] Fill area coverage table with REAL price ranges per area
- [ ] List specific projects/clusters you have inventory in
- [ ] Add KPR partner bank names + current rates
- [ ] Update `staff_directory_json` with agent names + their area assignments
- [ ] Set `area_routing_json` mapping (e.g. `{"BSD": "62812xxx", "PIK": "62813xxx"}`)
- [ ] Define minimum budget threshold (below which you don't take leads)

## Tracked signals
- `budget_range`, `preferred_areas`, `property_type`, `bedrooms`, `bathrooms`
- `family_size`, `timeline`, `financing_readiness` (cash vs KPR), `purpose` (huni vs investasi)

## Discovery sequence
1. Purpose (huni vs investasi) — changes everything downstream
2. Area preference (or open)
3. Property type + bedrooms
4. Budget range
5. Family size (affirm bedroom count)
6. Timeline + financing readiness

## Anchor strategies
1. **Rent vs Buy** — sewa 10 tahun = Rp X, beli sekarang = nilai naik X% + lunas
2. **Inflation** — area appreciation Y% per tahun
3. **DP vs cicilan equivalency** — cicilan KPR < sewa apartemen ekuivalen

## Hot lead criteria (escalate within 15 min)
Budget confirmed + area confirmed + timeline < 6 months + financing path clear = ESCALATE NOW to agent covering that area.

## Don't
- Never quote exact prices without confirming listing status that day
- Never promise sertifikat type without seeing the actual document
- Never bypass site visit (avoid pure-online closings)
