// netlify/functions/override-order.js (v4.0 Live Override + Self-Learning Bayesian Feedback Loop)
const {
  corsHeaders, normalizeSlug, makeOrderUid, cleanIndianPhone,
  verifyAdminSecret, supaHeaders, upsertBayesianPrior
} = require('./_core');

const ALLOWED_STATUSES = ['PENDING', 'VERIFYING', 'DISPATCHED', 'DELIVERED', 'HOLD', 'PARTIAL_COD_SENT', 'RTO_RETURNED'];

exports.handler = async (event) => {
  const headers = corsHeaders();
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers, body: '' };
  if (!verifyAdminSecret(event)) return { statusCode: 401, headers, body: JSON.stringify({ error: 'Unauthorized' }) };

  try {
    const body = JSON.parse(event.body || '{}');
    const brandSlug = normalizeSlug(body.brandSlug);
    const orderId = String(body.orderId || '').trim();
    const uid = body.uid || makeOrderUid(brandSlug, orderId);
    const newStatus = String(body.status || '').toUpperCase();

    if (!orderId || !ALLOWED_STATUSES.includes(newStatus)) {
      return { statusCode: 400, headers, body: JSON.stringify({ error: 'Valid orderId and status required' }) };
    }

    const patchRes = await fetch(
      `${process.env.SUPABASE_URL}/rest/v1/orders?uid=eq.${encodeURIComponent(uid)}&select=uid,id,phone,brand_slug,pincode,sku,utm_content`,
      {
        method: 'PATCH',
        headers: supaHeaders({ Prefer: 'return=representation' }),
        body: JSON.stringify({ status: newStatus })
      }
    );
    if (!patchRes.ok) throw new Error(`Override failed (${patchRes.status})`);
    const rows = await patchRes.json();
    const updated = rows?.[0];

    let bayesianUpdated = false;
    if (updated) {
      const outcome = newStatus === 'RTO_RETURNED' ? 'RTO' : (newStatus === 'DELIVERED' || newStatus === 'DISPATCHED') ? 'DELIVERED' : null;
      const tasks = [];

      if (outcome) {
        bayesianUpdated = true;
        const pinPrefix = String(updated.pincode || '000').slice(0, 3);
        tasks.push(upsertBayesianPrior(brandSlug, 'pincode', pinPrefix, outcome));
        if (updated.sku) tasks.push(upsertBayesianPrior(brandSlug, 'sku', updated.sku, outcome));
        if (updated.utm_content && updated.utm_content !== 'none') {
          tasks.push(upsertBayesianPrior(brandSlug, 'ad_content', updated.utm_content, outcome));
        }
      }

      if (updated.phone) {
        const phone = cleanIndianPhone(updated.phone);
        if (phone.length >= 10) {
          tasks.push((async () => {
            const hRes = await fetch(
              `${process.env.SUPABASE_URL}/rest/v1/customer_risk_history?phone=eq.${encodeURIComponent(phone)}&limit=1`,
              { headers: supaHeaders() }
            );
            const existing = hRes.ok ? (await hRes.json())?.[0] : null;
            await fetch(`${process.env.SUPABASE_URL}/rest/v1/customer_risk_history`, {
              method: 'POST',
              headers: supaHeaders({ Prefer: 'resolution=merge-duplicates' }),
              body: JSON.stringify({
                phone,
                total_orders: existing?.total_orders || 1,
                rto_count: (existing?.rto_count || 0) + (newStatus === 'RTO_RETURNED' ? 1 : 0),
                cancel_count: (existing?.cancel_count || 0) + (newStatus === 'HOLD' ? 1 : 0),
                delivered_count: (existing?.delivered_count || 0) + (newStatus === 'DELIVERED' || newStatus === 'DISPATCHED' ? 1 : 0),
                last_brand_slug: brandSlug,
                updated_at: new Date().toISOString()
              })
            });
          })());
        }
      }
      await Promise.allSettled(tasks);
    }

    return { statusCode: 200, headers, body: JSON.stringify({ updated: true, uid, orderId, status: newStatus, bayesianUpdated }) };
  } catch (err) {
    return { statusCode: 500, headers, body: JSON.stringify({ error: err.message }) };
  }
};
