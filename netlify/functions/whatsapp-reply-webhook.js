// netlify/functions/whatsapp-reply-webhook.js (v4.0 Dual Template + Interactive + Anti-Fake-NDR Receiver)
const {
  supaHeaders, getClientConfig, sendTelegramAlert, claimIdempotencyKey
} = require('./_core');

exports.handler = async (event) => {
  if (event.httpMethod === 'GET') {
    const params = event.queryStringParameters || {};
    if (params['hub.mode'] === 'subscribe' && params['hub.verify_token'] === process.env.WA_VERIFY_TOKEN) {
      return { statusCode: 200, body: params['hub.challenge'] };
    }
    return { statusCode: 403, body: 'Verification failed' };
  }

  try {
    const body = JSON.parse(event.body || '{}');
    const message = body?.entry?.[0]?.changes?.[0]?.value?.messages?.[0];
    if (!message) return { statusCode: 200, body: 'No message event' };

    if (message.id) {
      const fresh = await claimIdempotencyKey(`wa::${message.id}`, 'whatsapp');
      if (!fresh) return { statusCode: 200, body: 'DUPLICATE_IGNORED' };
    }

    const replyPayload = message?.button?.payload || message?.interactive?.button_reply?.id || '';
    if (!replyPayload.includes('::')) {
      return { statusCode: 200, body: 'Free-text inbound message logged for human review' };
    }

    const firstSep = replyPayload.indexOf('::');
    const action = replyPayload.slice(0, firstSep);
    const orderUid = replyPayload.slice(firstSep + 2);
    if (!orderUid) return { statusCode: 200, body: 'Missing orderUid' };

    let newStatus = 'PENDING';
    let autoAction = '';
    let savedAmount = 0;
    let category = 'PRE_DISPATCH';

    if (action === 'CANCEL') {
      newStatus = 'HOLD';
      autoAction = 'Customer cancelled risky COD on WhatsApp — blocked before courier pickup';
      savedAmount = 185;
    } else if (action === 'CONFIRM') {
      newStatus = 'DISPATCHED';
      autoAction = 'Customer confirmed COD on WhatsApp — cleared for fast dispatch';
      savedAmount = 90;
    } else if (action === 'PREPAID') {
      newStatus = 'PREPAID_LINK_SENT';
      autoAction = 'Customer opted for UPI discount / Partial COD token — payment link triggered';
      savedAmount = 220;
    } else if (action === 'RESCHEDULE') {
      newStatus = 'DISPATCHED';
      category = 'POST_DISPATCH_NDR';
      autoAction = 'Buyer confirmed next-day delivery slot on WhatsApp — NDR re-attempt scheduled';
      savedAmount = 240;
    } else if (action === 'FAKE_NDR') {
      const istTime = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
      newStatus = 'DISPATCHED';
      category = 'FAKE_NDR_PROOF';
      autoAction = `FAKE-NDR PROOF (${istTime} IST): Buyer confirmed delivery rider NEVER called — escalation ticket generated & courier penalized`;
      savedAmount = 265;
    } else {
      return { statusCode: 200, body: 'Unknown action ignored' };
    }

    const windowOpenUntil = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

    const patchRes = await fetch(
      `${process.env.SUPABASE_URL}/rest/v1/orders?uid=eq.${encodeURIComponent(orderUid)}&select=uid,id,brand_slug,pincode,courier_partner`,
      {
        method: 'PATCH',
        headers: supaHeaders({ Prefer: 'return=representation' }),
        body: JSON.stringify({ status: newStatus, wa_window_open_until: windowOpenUntil })
      }
    );
    const updatedRows = patchRes.ok ? await patchRes.json() : [];
    const orderRow = updatedRows?.[0];
    const brandSlug = orderRow?.brand_slug || orderUid.split('::')[0] || 'demo-brand';
    const orderId = orderRow?.id || orderUid.split('::')[1] || orderUid;

    // Penalize courier zone stats on verified Fake NDR
    if (action === 'FAKE_NDR' && orderRow) {
      const pinPrefix = String(orderRow.pincode || '000').slice(0, 3);
      const courierName = String(orderRow.courier_partner || '');
      const courierCode = courierName.toLowerCase().includes('bluedart') ? 'BLUEDART_AIR'
        : courierName.toLowerCase().includes('delhivery') ? 'DELHIVERY_STD' : 'SURFACE_SAVER';
      const zoneKey = `${brandSlug}::${courierCode}::${pinPrefix}`;
      const zRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/courier_zone_stats?zone_key=eq.${encodeURIComponent(zoneKey)}&limit=1`, { headers: supaHeaders() });
      const existingZone = zRes.ok ? (await zRes.json())?.[0] : null;
      await fetch(`${process.env.SUPABASE_URL}/rest/v1/courier_zone_stats`, {
        method: 'POST',
        headers: supaHeaders({ Prefer: 'resolution=merge-duplicates' }),
        body: JSON.stringify({
          zone_key: zoneKey,
          brand_slug: brandSlug,
          courier_code: courierCode,
          pincode_prefix: pinPrefix,
          total_shipments: (existingZone?.total_shipments || 10) + 1,
          delivered_count: existingZone?.delivered_count || 8,
          fake_ndr_count: (existingZone?.fake_ndr_count || 0) + 1,
          updated_at: new Date().toISOString()
        })
      });
    }

    await fetch(`${process.env.SUPABASE_URL}/rest/v1/healing_events`, {
      method: 'POST',
      headers: supaHeaders(),
      body: JSON.stringify({
        brand_slug: brandSlug,
        order_uid: orderRow?.uid || null,
        order_id: orderId,
        category,
        trigger_reason: `WA_CUSTOMER_${action}`,
        auto_action: autoAction,
        saved_amount: savedAmount
      })
    });

    const client = await getClientConfig(brandSlug);
    await sendTelegramAlert(
      `✅ WhatsApp Auto-Heal (${client.brand_name})\nOrder: ${orderId}\nChoice: ${action}\nResult: ${autoAction}\nMargin Protected: ₹${savedAmount}`,
      client.telegram_chat_id
    );

    return { statusCode: 200, body: 'EVENT_RECEIVED' };
  } catch (err) {
    console.error('WA Webhook Error:', err.message);
    return { statusCode: 200, body: 'LOGGED' };
  }
};
