// netlify/functions/execute-plan.js (v3.0 Meta-Compliant Bulk Executor)
const {
  corsHeaders, normalizeSlug, verifyAdminSecret, supaHeaders,
  getClientConfig, sendSmartWhatsApp, sendTelegramAlert
} = require('./_core');

function buildPostgrestInList(uids) {
  return uids.map(u => `"${encodeURIComponent(String(u).replace(/"/g, ''))}"`).join(',');
}

exports.handler = async (event) => {
  const headers = corsHeaders();
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers, body: '' };
  if (!verifyAdminSecret(event)) return { statusCode: 401, headers, body: JSON.stringify({ error: 'Unauthorized' }) };

  try {
    const body = JSON.parse(event.body || '{}');
    const brandSlug = normalizeSlug(body.brandSlug);
    const planId = body.planId || 'PLAN_A';
    const flaggedIds = Array.isArray(body.flaggedIds) ? body.flaggedIds : [];
    const discount = Number(body.discount) || 50;
    const partialCod = Number(body.partialCod) || 199;
    const projectedSavings = Number(body.projectedSavings) || 0;

    if (flaggedIds.length === 0) {
      return { statusCode: 400, headers, body: JSON.stringify({ error: 'No flagged orders to execute' }) };
    }

    const client = await getClientConfig(brandSlug);
    const nextStatus = planId === 'PLAN_C' ? 'DISPATCHED' : planId === 'PLAN_A' ? 'PARTIAL_COD_SENT' : 'VERIFYING';
    
    // Support both composite uid (brand::#1001) and raw order id
    const usesUid = String(flaggedIds[0]).includes('::');
    const filterCol = usesUid ? 'uid' : 'id';
    const inList = buildPostgrestInList(flaggedIds);

    const patchRes = await fetch(
      `${process.env.SUPABASE_URL}/rest/v1/orders?brand_slug=eq.${encodeURIComponent(brandSlug)}&${filterCol}=in.(${inList})`,
      {
        method: 'PATCH',
        headers: supaHeaders(),
        body: JSON.stringify({ status: nextStatus })
      }
    );
    if (!patchRes.ok) throw new Error(`Bulk order update failed (${patchRes.status})`);

    let waSentCount = 0;
    let waModeUsed = 'none';
    if (planId !== 'PLAN_C' && process.env.WA_PHONE_NUMBER_ID && process.env.WA_ACCESS_TOKEN) {
      const orderFetch = await fetch(
        `${process.env.SUPABASE_URL}/rest/v1/orders?brand_slug=eq.${encodeURIComponent(brandSlug)}&${filterCol}=in.(${inList})&select=uid,id,customer_name,phone,amount,wa_window_open_until`,
        { headers: supaHeaders() }
      );
      const targets = orderFetch.ok ? await orderFetch.json() : [];
      if (Array.isArray(targets)) {
        const results = await Promise.allSettled(
          targets.map(order => sendSmartWhatsApp({ order, clientConfig: client, discount, partialCod }))
        );
        const sentOnes = results.filter(r => r.status === 'fulfilled' && r.value?.sent);
        waSentCount = sentOnes.length;
        waModeUsed = sentOnes[0]?.value?.mode || 'template_or_disabled';
      }
    }

    await sendTelegramAlert(
      `⚡ Plan Executed (${client.brand_name})\nStrategy: ${planId}\nOrders Balanced: ${flaggedIds.length}\nWhatsApp Pings Sent: ${waSentCount} (${waModeUsed})\nProjected Margin Protected: ₹${Math.round(projectedSavings)}`,
      client.telegram_chat_id
    );

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({ executed: true, planId, updatedOrders: flaggedIds.length, waSentCount, waModeUsed, nextStatus })
    };
  } catch (err) {
    return { statusCode: 500, headers, body: JSON.stringify({ error: err.message }) };
  }
};
