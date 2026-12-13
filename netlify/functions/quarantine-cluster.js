// netlify/functions/quarantine-cluster.js (v4.0 1-Tap Attack Cluster Quarantine)
const {
  corsHeaders, normalizeSlug, verifyAdminSecret, supaHeaders,
  getClientConfig, sendTelegramAlert
} = require('./_core');

exports.handler = async (event) => {
  const headers = corsHeaders();
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers, body: '' };
  if (!verifyAdminSecret(event)) return { statusCode: 401, headers, body: JSON.stringify({ error: 'Unauthorized' }) };

  try {
    const body = JSON.parse(event.body || '{}');
    const brandSlug = normalizeSlug(body.brandSlug);
    const clusterId = String(body.clusterId || '').trim();
    if (!clusterId) return { statusCode: 400, headers, body: JSON.stringify({ error: 'clusterId required' }) };

    const client = await getClientConfig(brandSlug);

    const patchRes = await fetch(
      `${process.env.SUPABASE_URL}/rest/v1/orders?brand_slug=eq.${encodeURIComponent(brandSlug)}&attack_cluster_id=eq.${encodeURIComponent(clusterId)}&select=uid,id,expected_rto_loss`,
      {
        method: 'PATCH',
        headers: supaHeaders({ Prefer: 'return=representation' }),
        body: JSON.stringify({ status: 'HOLD' })
      }
    );
    if (!patchRes.ok) throw new Error(`Cluster quarantine failed (${patchRes.status})`);
    const heldRows = await patchRes.json();
    const count = Array.isArray(heldRows) ? heldRows.length : 0;
    const totalSaved = (heldRows || []).reduce((s, r) => s + Number(r.expected_rto_loss || 185), 0);

    if (count > 0) {
      await fetch(`${process.env.SUPABASE_URL}/rest/v1/healing_events`, {
        method: 'POST',
        headers: supaHeaders(),
        body: JSON.stringify({
          brand_slug: brandSlug,
          order_uid: heldRows[0].uid,
          order_id: clusterId,
          category: 'CLUSTER_QUARANTINE',
          trigger_reason: `COORDINATED_ATTACK_${clusterId}`,
          auto_action: `Quarantined ${count} linked burner-phone COD orders in cluster ${clusterId}`,
          saved_amount: Math.round(totalSaved)
        })
      });

      await sendTelegramAlert(
        `🛡️ Attack Cluster Quarantined (${client.brand_name})\nCluster: ${clusterId}\nLinked COD Orders Held: ${count}\nRTO Loss Blocked: ₹${Math.round(totalSaved)}`,
        client.telegram_chat_id
      );
    }

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({ quarantined: true, clusterId, ordersHeld: count, savedAmount: Math.round(totalSaved) })
    };
  } catch (err) {
    return { statusCode: 500, headers, body: JSON.stringify({ error: err.message }) };
  }
};
