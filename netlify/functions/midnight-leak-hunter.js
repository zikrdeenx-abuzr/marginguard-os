// netlify/functions/midnight-leak-hunter.js (v4.0 Per-Brand 8:00 AM IST Leak + Toxic Ad + Cashflow Brief)
const { supaHeaders, getClientConfig, computeCashflowAndAdIntelligence, sendTelegramAlert } = require('./_core');

exports.handler = async () => {
  try {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const res = await fetch(
      `${process.env.SUPABASE_URL}/rest/v1/orders?created_at=gte.${encodeURIComponent(since)}&select=*`,
      { headers: supaHeaders() }
    );
    if (!res.ok) throw new Error(`Supabase fetch failed (${res.status})`);
    const orders = await res.json();
    if (!Array.isArray(orders) || orders.length === 0) {
      return { statusCode: 200, body: 'No orders in last 24h' };
    }

    const byBrand = {};
    for (const o of orders) {
      const slug = o.brand_slug || 'demo-brand';
      if (!byBrand[slug]) byBrand[slug] = [];
      byBrand[slug].push(o);
    }

    for (const [brandSlug, brandOrders] of Object.entries(byBrand)) {
      const client = await getClientConfig(brandSlug);
      let stuckVerifying = 0;
      let totalSilentExposure = 0;
      const pincodeMap = {};

      for (const o of brandOrders) {
        if (o.status === 'VERIFYING' || o.status === 'HOLD') stuckVerifying++;
        if (Number(o.risk_score) >= (client.cod_risk_threshold || 68)) {
          totalSilentExposure += Number(o.expected_rto_loss || 0);
          const prefix = String(o.pincode || '000').slice(0, 3);
          pincodeMap[prefix] = (pincodeMap[prefix] || 0) + 1;
        }
      }

      const worstZone = Object.entries(pincodeMap).sort((a, b) => b[1] - a[1])[0];
      const worstZoneText = worstZone ? `${worstZone[0]}xxx (${worstZone[1]} risky orders)` : 'None';
      const intel = computeCashflowAndAdIntelligence(brandOrders, client.gross_margin_pct || 0.45);
      const worstAd = intel.toxicAds.find(a => a.verdict === 'PAUSE AD');
      const toxicAdLine = worstAd
        ? `🔥 Toxic Meta Ad: ${worstAd.utm_content} (${worstAd.toxicRatePct}% RTO, ~₹${worstAd.estWastedAdBurn} wasted)`
        : `✅ Meta Ads Health: All creatives within safe RTO bounds`;

      const report = [
        `☀️ MarginGuard v4.0 Morning Brief (${client.brand_name})`,
        `Orders Scanned (24h): ${brandOrders.length}`,
        `High-Risk Exposure Caught: ₹${Math.round(totalSilentExposure)}`,
        `Pending Review / Hold: ${stuckVerifying} orders`,
        `Top RTO Hotspot: ${worstZoneText}`,
        toxicAdLine,
        `💰 Est. T+7 Safe Daily Ad Cap: ₹${intel.cashflow.safeDailyAdCap}/day`,
        `\nSilent buyers are never auto-cancelled—open War-Room to review.`
      ].join('\n');

      await sendTelegramAlert(report, client.telegram_chat_id);
    }

    return { statusCode: 200, body: `Dispatched v4.0 briefs for ${Object.keys(byBrand).length} brand(s)` };
  } catch (err) {
    return { statusCode: 500, body: err.message };
  }
};
