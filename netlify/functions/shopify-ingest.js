// netlify/functions/shopify-ingest.js (v4.0 Autonomous 14-Signal + Bayesian + Attack Cluster + Courier Arbitrage)
const {
  corsHeaders, normalizeSlug, makeOrderUid, cleanIndianPhone,
  verifyShopifyHmac, supaHeaders, getClientConfig,
  extractUtmAttribution, upsertBayesianPrior, detectAttackCluster,
  selectOptimalCourier, compute14SignalRisk, sendTelegramAlert, claimIdempotencyKey
} = require('./_core');

exports.handler = async (event) => {
  const headers = corsHeaders();
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers, body: '' };

  try {
    const brandSlug = normalizeSlug(event.queryStringParameters?.brand);
    const client = await getClientConfig(brandSlug);

    const hmac = event.headers['x-shopify-hmac-sha256'] || event.headers['X-Shopify-Hmac-Sha256'];
    if (!verifyShopifyHmac(event.body || '', hmac, client.shopify_webhook_secret)) {
      return { statusCode: 401, headers, body: JSON.stringify({ error: 'Invalid Shopify HMAC signature' }) };
    }

    const order = JSON.parse(event.body || '{}');
    const orderId = order.name || `#ORD-${order.id || Date.now()}`;
    const uid = makeOrderUid(brandSlug, orderId);

    const webhookId = event.headers['x-shopify-webhook-id'] || event.headers['X-Shopify-Webhook-Id'];
    if (webhookId) {
      const fresh = await claimIdempotencyKey(`shopify::${webhookId}`, 'shopify');
      if (!fresh) return { statusCode: 200, headers, body: JSON.stringify({ duplicateIgnored: true, uid }) };
    }

    const amount = Number(order.total_price || 0);
    const gateway = String(order.gateway || (order.payment_gateway_names || []).join(' ')).toLowerCase();
    const isPartial = order.financial_status === 'partially_paid';
    const isCOD = !isPartial && (order.financial_status === 'pending' || gateway.includes('cod') || gateway.includes('cash'));
    const paymentMode = isPartial ? 'PARTIAL_COD' : isCOD ? 'COD' : 'PREPAID';

    const shipping = order.shipping_address || {};
    const customerName = `${shipping.first_name || order.customer?.first_name || 'Guest'} ${shipping.last_name || ''}`.trim();
    const phone = cleanIndianPhone(shipping.phone || order.phone || order.customer?.phone || '');
    const addressLine = [shipping.address1, shipping.address2].filter(Boolean).join(', ').trim();
    const city = shipping.city || 'Unknown';
    const pincode = String(shipping.zip || '000000').replace(/\s+/g, '');
    const sku = String(order.sku || order.line_items?.[0]?.sku || order.line_items?.[0]?.title || 'GENERAL-SKU').trim().slice(0, 60);
    const browserIp = String(order.browser_ip || order.client_details?.browser_ip || '').trim();
    const utm = extractUtmAttribution(order);

    const since48h = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
    const pinPrefix = pincode.slice(0, 3);
    const pinKey = `${brandSlug}::pincode::${pinPrefix}`;
    const skuKey = `${brandSlug}::sku::${sku.toLowerCase()}`;
    const adKey = `${brandSlug}::ad_content::${utm.utm_content.toLowerCase()}`;
    const priorKeysIn = [pinKey, skuKey, adKey].map(k => `"${encodeURIComponent(k)}"`).join(',');

    // Parallel intelligence lookups: Repeat buyer history + 48h orders (velocity + attack cluster) + Bayesian priors + Courier zone stats
    const [histRes, recentRes, priorsRes, zoneRes] = await Promise.all([
      phone.length >= 10
        ? fetch(`${process.env.SUPABASE_URL}/rest/v1/customer_risk_history?phone=eq.${encodeURIComponent(phone)}&limit=1`, { headers: supaHeaders() })
        : Promise.resolve({ ok: false }),
      fetch(`${process.env.SUPABASE_URL}/rest/v1/orders?brand_slug=eq.${encodeURIComponent(brandSlug)}&created_at=gte.${encodeURIComponent(since48h)}&select=uid,id,phone,address_line,city,pincode,browser_ip,attack_cluster_id,payment_mode,created_at&limit=100`, { headers: supaHeaders() }),
      fetch(`${process.env.SUPABASE_URL}/rest/v1/bayesian_priors?prior_key=in.(${priorKeysIn})`, { headers: supaHeaders() }),
      fetch(`${process.env.SUPABASE_URL}/rest/v1/courier_zone_stats?brand_slug=eq.${encodeURIComponent(brandSlug)}&pincode_prefix=eq.${encodeURIComponent(pinPrefix)}`, { headers: supaHeaders() })
    ]);

    const customerHistory = histRes.ok ? (await histRes.json())?.[0] || null : null;
    const recentOrders = recentRes.ok ? (await recentRes.json()) || [] : [];
    const priorRows = priorsRes.ok ? (await priorsRes.json()) || [] : [];
    const zoneRows = zoneRes.ok ? (await zoneRes.json()) || [] : [];

    // 24h same-phone velocity count
    const cutoff24h = Date.now() - 24 * 60 * 60 * 1000;
    const duplicateCount24h = phone.length >= 10
      ? recentOrders.filter(r => r.uid !== uid && cleanIndianPhone(r.phone) === phone && new Date(r.created_at).getTime() >= cutoff24h).length
      : 0;

    // Parse Bayesian Priors map
    const bayesianPriors = {};
    for (const p of priorRows) {
      if (p.entity_type === 'pincode' && Number(p.total_orders) >= 3) bayesianPriors.pincodeProb = Number(p.smoothed_rto_prob);
      if (p.entity_type === 'sku' && Number(p.total_orders) >= 3) bayesianPriors.skuProb = Number(p.smoothed_rto_prob);
      if (p.entity_type === 'ad_content' && Number(p.total_orders) >= 3) bayesianPriors.adProb = Number(p.smoothed_rto_prob);
    }

    // Parse Courier Zone Reliability Stats
    const zoneStatsMap = {};
    for (const z of zoneRows) {
      zoneStatsMap[`${z.courier_code}::${z.pincode_prefix}`] = z;
    }

    // Detect Coordinated COD-Attack / Prank Cluster (IP + Fuzzy Jaccard Address)
    const incomingObj = {
      uid, id: orderId, amount, payment_mode: paymentMode, pincode,
      address_line: addressLine, customer_name: customerName, phone, city,
      sku, browser_ip: browserIp, ...utm
    };
    const attackCluster = detectAttackCluster(incomingObj, recentOrders);

    // Run 14-Signal Self-Learning Engine
    const { riskScore, bayesianRtoProb, expectedRtoLoss, breakdown } = compute14SignalRisk(incomingObj, {
      highRiskPrefixes: client.high_risk_prefixes,
      customerHistory,
      duplicateCount24h,
      bayesianPriors,
      attackCluster
    });

    // Run Profit-Maximizing Courier Arbitrage
    const courierPick = selectOptimalCourier(incomingObj, riskScore, {
      grossMarginPct: client.gross_margin_pct,
      zoneStatsMap
    });

    const threshold = Number(client.cod_risk_threshold) || 68;
    const initialStatus = attackCluster ? 'HOLD' : riskScore >= threshold ? 'VERIFYING' : 'PENDING';

    // Upsert Order
    const saveRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/orders`, {
      method: 'POST',
      headers: supaHeaders({ Prefer: 'resolution=merge-duplicates' }),
      body: JSON.stringify({
        uid,
        id: orderId,
        brand_slug: brandSlug,
        customer_name: customerName,
        phone: phone || 'Not Provided',
        address_line: addressLine,
        city,
        pincode,
        amount,
        payment_mode: paymentMode,
        sku,
        utm_campaign: utm.utm_campaign,
        utm_adset: utm.utm_adset,
        utm_content: utm.utm_content,
        browser_ip: browserIp,
        attack_cluster_id: attackCluster ? attackCluster.clusterId : null,
        risk_score: riskScore,
        bayesian_rto_prob: bayesianRtoProb,
        risk_breakdown: breakdown,
        expected_rto_loss: expectedRtoLoss,
        courier_partner: courierPick.best.name,
        courier_expected_profit: courierPick.best.expectedProfit,
        status: initialStatus
      })
    });

    if (!saveRes.ok) {
      const errTxt = await saveRes.text();
      throw new Error(`Supabase order save failed (${saveRes.status}): ${errTxt}`);
    }

    // Back-tag matched orders with the same attack_cluster_id if a new attack cluster formed
    if (attackCluster && attackCluster.matchedUids.length > 0) {
      const inList = attackCluster.matchedUids.map(u => `"${encodeURIComponent(String(u))}"`).join(',');
      await fetch(`${process.env.SUPABASE_URL}/rest/v1/orders?uid=in.(${inList})`, {
        method: 'PATCH',
        headers: supaHeaders(),
        body: JSON.stringify({ attack_cluster_id: attackCluster.clusterId })
      });
    }

    // Update Customer History & Bayesian Order Counters asynchronously
    const bgTasks = [
      upsertBayesianPrior(brandSlug, 'pincode', pinPrefix, 'NEW'),
      upsertBayesianPrior(brandSlug, 'sku', sku, 'NEW')
    ];
    if (utm.utm_content !== 'none') bgTasks.push(upsertBayesianPrior(brandSlug, 'ad_content', utm.utm_content, 'NEW'));
    if (phone.length >= 10) {
      bgTasks.push(
        fetch(`${process.env.SUPABASE_URL}/rest/v1/customer_risk_history`, {
          method: 'POST',
          headers: supaHeaders({ Prefer: 'resolution=merge-duplicates' }),
          body: JSON.stringify({
            phone,
            total_orders: (customerHistory?.total_orders || 0) + 1,
            rto_count: customerHistory?.rto_count || 0,
            cancel_count: customerHistory?.cancel_count || 0,
            delivered_count: customerHistory?.delivered_count || 0,
            last_brand_slug: brandSlug,
            updated_at: new Date().toISOString()
          })
        })
      );
    }
    await Promise.allSettled(bgTasks);

    // High-Risk / Coordinated Attack Alert to Brand's Telegram
    if (attackCluster || riskScore >= threshold) {
      const topReasons = breakdown.filter(b => b.pts >= 14).map(b => `• ${b.signal} (+${b.pts})`).join('\n');
      const banner = attackCluster
        ? `🕸️ COORDINATED COD ATTACK [${attackCluster.clusterId}] (${client.brand_name})`
        : `🚨 High-Risk COD Caught (${client.brand_name})`;
      await sendTelegramAlert(
        `${banner}\nOrder: ${orderId} | ₹${amount} (${paymentMode})\nCity: ${city} (${pincode}) | Ad: ${utm.utm_content}\nRisk: ${riskScore}/100 | Best Courier: ${courierPick.best.name} (E[Profit]: ₹${courierPick.best.expectedProfit})\nSignals:\n${topReasons}\nStatus: ${initialStatus}`,
        client.telegram_chat_id
      );
    }

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        received: true,
        uid,
        brandSlug,
        orderId,
        riskScore,
        bayesianRtoProb,
        expectedRtoLoss,
        attackCluster,
        optimalCourier: courierPick.best,
        utm,
        breakdown
      })
    };
  } catch (err) {
    return { statusCode: 500, headers, body: JSON.stringify({ error: err.message }) };
  }
};
