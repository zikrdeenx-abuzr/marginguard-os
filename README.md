# MarginGuard OS v4.0 — Autonomous Intelligence + Auth Edition

Self-Learning 14-Signal COD Fraud, Toxic Meta Ad Killer, Competitor Attack Graph, Anti-Fake-NDR & Courier Arbitrage OS for Indian D2C Brands (0% Checkout Commission).

## 5 Breakthrough Autonomous Logics in v4.0
1. **Toxic Meta Ad & "Fake ROAS" Killer (`shopify-ingest.js`, `get-orders.js`, `war-room.html`)**: Automatically extracts `utm_campaign`, `utm_adset`, and `utm_content` from Shopify `landing_site` / `referring_site`, separates Fake COD ROAS from True Net Revenue, calculates wasted ad spend, and flags creatives ≥45% RTO with 1-tap Media Buyer Pause Briefs.
2. **Self-Learning Bayesian Risk Calibrator (`_core.js`, `override-order.js`, `bayesian_priors`)**: Continuously learns per-pincode, per-SKU, and per-ad RTO rates using smoothed Bayesian probability `P(RTO | g) = (RTOs + 10 × 0.25) / (Orders + 10)` whenever orders are marked `RTO_RETURNED` or `DELIVERED`.
3. **Competitor COD-Attack & Prank Cluster Graph (`_core.js`, `quarantine-cluster.js`)**: Detects coordinated burner-phone COD attacks over 48 hours using `browser_ip` + character-trigram **Jaccard Fuzzy Address Similarity (≥72%)** (*"Gali 4 Laxmi Ngr"* vs *"Gali No 4, Lakshmi Nagar"*) and quarantines the entire cluster in 1 tap.
4. **Anti-"Fake NDR" Delivery Boy Catcher (`self-heal-webhook.js`, `whatsapp-reply-webhook.js`, `courier_zone_stats`)**: Verifies courier "Unreachable" marks with the buyer on WhatsApp; generates timestamped **Fake-NDR Escalation Proofs** and automatically penalizes that courier's zone reliability score.
5. **Profit-Maximizing Courier Arbitrage + T+7 Cashflow Cap (`_core.js`, `agent-brain.js`)**: Selects the mathematically highest Expected Net Profit courier (`E[Profit] = Margin × P(Deliv) - Forward - Reverse × (1 - P(Deliv))`) per order and calculates **T+7 Expected Bank Inflow & Safe Daily Meta Ad-Spend Cap**.

## Full Auth, Profile & Continue-as-Guest System Included
- `/login` (`auth.html`): Sign In, Create Account, and 1-click **Continue as Guest**.
- `/app` (`war-room.html`): Avatar profile chip, Slide-Over Profile Drawer, Logout, and zero-friction Guest entry on `?brand=ClientName` pitch links.
- `/test` (`diagnostics.html`): **8-Point Live Stress-Test Console** to verify every single v4.0 endpoint live after deploying.

## 15-Minute Live Deploy
1. **Supabase (`Mumbai ap-south-1`)**: Run `schema.sql` inside SQL Editor (idempotent — safe to re-run over v3.1).
2. **Netlify Deploy**: Push folder to private GitHub repo → Import in Netlify → Add Env Vars:
   - Required: `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `GEMINI_API_KEY`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`
   - Recommended Security: `MG_ACCESS_SECRET`, `AUTH_TOKEN_SECRET`
   - Optional Core Plan (₹55k): `WA_PHONE_NUMBER_ID`, `WA_ACCESS_TOKEN`, `WA_VERIFY_TOKEN`, `WA_TEMPLATE_NAME` (`cod_order_verify_v1`), `SHOPIFY_WEBHOOK_SECRET`
3. **Verify Everything Live**: Visit `https://YOUR-SITE.netlify.app/test` and click **Run All 8 Live v4.0 Verification Tests**.
