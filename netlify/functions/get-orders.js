// netlify/functions/get-orders.js (v4.0 Multi-Tenant + Ad/Cluster/Cashflow/Bayesian Intelligence)
const {
  corsHeaders, normalizeSlug, verifyAdminSecret, supaHeaders,
  getClientConfig, computeCashflowAndAdIntelligence
} = require('./_core');

exports.handler = async (event) => {
  const headers = corsHeaders();
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers, body: '' };
  if (!verifyAdminSecret(event)) return { statusCode: 401, headers, body: JSON.stringify({ error: 'Unauthorized War-Room key' }) };

  try {
    const brandSlug = normalizeSlug(event.queryStringParameters?.brand);
    const [client, ordersRes, healingRes, priorsRes] = await Promise.all([
      getClientConfig(brandSlug),
      fetch(
        `${process.env.SUPABASE_URL}/rest/v1/orders?brand_slug=eq.${encodeURIComponent(brandSlug)}&order=created_at.desc&limit=60`,
        { headers: supaHeaders() }
      ),
      fetch(
        `${process.env.SUPABASE_URL}/rest/v1/healing_events?brand_slug=eq.${encodeURIComponent(brandSlug)}&order=resolved_at.desc&limit=30`,
        { headers: supaHeaders() }
      ),
      fetch(
        `${process.env.SUPABASE_URL}/rest/v1/bayesian_priors?brand_slug=eq.${encodeURIComponent(brandSlug)}&order=smoothed_rto_prob.desc&limit=12`,
        { headers: supaHeaders() }
      )
    ]);

    if (!ordersRes.ok) throw new Error(`Orders query failed (${ordersRes.status})`);
    const orders = await ordersRes.json();
    const healingEvents = healingRes.ok ? await healingRes.json() : [];
    const bayesianPriors = priorsRes.ok ? await priorsRes.json() : [];

    const safeOrders = Array.isArray(orders) ? orders : [];
    const safeHealing = Array.isArray(healingEvents) ? healingEvents : [];
    const safePriors = Array.isArray(bayesianPriors) ? bayesianPriors : [];

    let totalExposure = 0;
    let highRiskCount = 0;
    for (const o of safeOrders) {
      if (Number(o.risk_score) >= (client.cod_risk_threshold || 68)) highRiskCount++;
      if (o.status === 'PENDING' || o.status === 'VERIFYING') {
        totalExposure += Number(o.expected_rto_loss || 0);
      }
    }

    const preDispatchSaved = safeHealing
      .filter(ev => ev.category === 'PRE_DISPATCH' || ev.category === 'CLUSTER_QUARANTINE')
      .reduce((s, ev) => s + Number(ev.saved_amount || 0), 0);
    const postDispatchSaved = safeHealing
      .filter(ev => ev.category === 'POST_DISPATCH_NDR' || ev.category === 'FAKE_NDR_PROOF')
      .reduce((s, ev) => s + Number(ev.saved_amount || 0), 0);

    const intelligence = computeCashflowAndAdIntelligence(safeOrders, client.gross_margin_pct || 0.45);

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        brandSlug,
        syncedAt: new Date().toISOString(),
        kpis: {
          totalOrders: safeOrders.length,
          highRiskCount,
          totalExposure: Math.round(totalExposure),
          protectedMargin: Math.round(preDispatchSaved + postDispatchSaved),
          preDispatchSaved: Math.round(preDispatchSaved),
          postDispatchSaved: Math.round(postDispatchSaved),
          autoHealedCount: safeHealing.length
        },
        intelligence: {
          ...intelligence,
          bayesianPriors: safePriors
        },
        orders: safeOrders,
        healingEvents: safeHealing
      })
    };
  } catch (err) {
    return { statusCode: 500, headers, body: JSON.stringify({ error: err.message }) };
  }
};
