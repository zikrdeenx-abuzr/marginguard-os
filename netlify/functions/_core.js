// netlify/functions/_core.js (MarginGuard OS v4.0 Autonomous Intelligence Core)
const crypto = require('crypto');

const DEFAULT_HIGH_RISK_PREFIXES = ['110', '201', '244', '302', '452', '800'];
const SHIPPING_RTO_COST = 185;
const BAYESIAN_ALPHA = 10;
const BAYESIAN_BASELINE_MU = 0.25;
const GIBBERISH_WORDS = ['asdf', 'qwerty', 'test', 'testing', 'fake', 'abcd', 'xxxx', 'none', 'na', 'null', 'demo'];
const ADDR_STOP_WORDS = new Set(['near', 'opp', 'opposite', 'behind', 'front', 'road', 'rd', 'street', 'st', 'lane', 'no', 'number', 'india', 'pin', 'sector', 'house', 'flat', 'floor', 'the', 'of', 'in', 'at']);

const COURIER_CATALOG = [
  { code: 'SURFACE_SAVER', name: 'Shiprocket Surface', forwardCost: 65, reverseCost: 110, rtoMultiplier: 1.00 },
  { code: 'DELHIVERY_STD', name: 'Delhivery Standard', forwardCost: 88, reverseCost: 120, rtoMultiplier: 0.80 },
  { code: 'BLUEDART_AIR', name: 'BlueDart Air Express', forwardCost: 135, reverseCost: 145, rtoMultiplier: 0.62 }
];

function corsHeaders() {
  return {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-mg-secret, x-shopify-hmac-sha256'
  };
}

function normalizeSlug(raw) {
  return String(raw || 'demo-brand')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'demo-brand';
}

function makeOrderUid(brandSlug, orderId) {
  return `${normalizeSlug(brandSlug)}::${String(orderId || '').trim()}`;
}

function cleanIndianPhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '').replace(/^0+/, '');
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 12 && digits.startsWith('91')) return digits;
  return digits;
}

function verifyAdminSecret(event) {
  if (!process.env.MG_ACCESS_SECRET) return true;
  const provided = event.headers['x-mg-secret'] || event.headers['X-Mg-Secret'] || '';
  if (!provided || provided.length !== process.env.MG_ACCESS_SECRET.length) return false;
  return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(process.env.MG_ACCESS_SECRET));
}

function verifyShopifyHmac(rawBody, hmacHeader, secret) {
  if (!secret) return true;
  if (!hmacHeader) return false;
  const computed = crypto.createHmac('sha256', secret).update(rawBody || '', 'utf8').digest('base64');
  try {
    return crypto.timingSafeEqual(Buffer.from(computed), Buffer.from(hmacHeader));
  } catch {
    return false;
  }
}

function supaHeaders(extra = {}) {
  return {
    apikey: process.env.SUPABASE_SERVICE_KEY,
    Authorization: `Bearer ${process.env.SUPABASE_SERVICE_KEY}`,
    'Content-Type': 'application/json',
    ...extra
  };
}

function getTokenSecret() {
  return process.env.AUTH_TOKEN_SECRET || process.env.MG_ACCESS_SECRET || process.env.SUPABASE_SERVICE_KEY || 'marginguard-local-dev-secret';
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  const parts = String(storedHash || '').split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto.scryptSync(String(password), salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

function signSessionToken(payload, ttlSeconds = 7 * 24 * 3600) {
  const body = {
    ...payload,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + ttlSeconds
  };
  const encoded = Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getTokenSecret()).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifySessionToken(token) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length !== 2) return null;
    const [encoded, sig] = parts;
    const expected = crypto.createHmac('sha256', getTokenSecret()).update(encoded).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!decoded.exp || decoded.exp < Math.floor(Date.now() / 1000)) return null;
    return decoded;
  } catch {
    return null;
  }
}

async function getClientConfig(brandSlug) {
  const slug = normalizeSlug(brandSlug);
  const defaults = {
    brand_slug: slug,
    brand_name: slug.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase()),
    telegram_chat_id: process.env.TELEGRAM_CHAT_ID || null,
    shopify_webhook_secret: process.env.SHOPIFY_WEBHOOK_SECRET || null,
    wa_template_name: process.env.WA_TEMPLATE_NAME || 'cod_order_verify_v1',
    cod_risk_threshold: 68,
    prepaid_discount: 50,
    partial_cod_amount: 199,
    gross_margin_pct: 0.45,
    high_risk_prefixes: DEFAULT_HIGH_RISK_PREFIXES
  };

  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) return defaults;

  try {
    const res = await fetch(
      `${process.env.SUPABASE_URL}/rest/v1/clients?brand_slug=eq.${encodeURIComponent(slug)}&limit=1`,
      { headers: supaHeaders() }
    );
    if (!res.ok) return defaults;
    const rows = await res.json();
    if (Array.isArray(rows) && rows[0]) {
      return {
        ...defaults,
        ...rows[0],
        telegram_chat_id: rows[0].telegram_chat_id || defaults.telegram_chat_id,
        shopify_webhook_secret: rows[0].shopify_webhook_secret || defaults.shopify_webhook_secret,
        gross_margin_pct: Number(rows[0].gross_margin_pct) || defaults.gross_margin_pct,
        high_risk_prefixes: Array.isArray(rows[0].high_risk_prefixes) && rows[0].high_risk_prefixes.length
          ? rows[0].high_risk_prefixes
          : defaults.high_risk_prefixes
      };
    }
  } catch (err) {
    console.warn('Client config fallback:', err.message);
  }
  return defaults;
}

// =========================================================================
// NEW LOGIC #1: UTM & Meta Ad Creative Attribution Extractor
// =========================================================================
function extractUtmAttribution(order) {
  const out = {
    utm_campaign: String(order.utm_campaign || 'organic').trim() || 'organic',
    utm_adset: String(order.utm_adset || 'direct').trim() || 'direct',
    utm_content: String(order.utm_content || 'none').trim() || 'none'
  };

  const candidates = [order.landing_site, order.referring_site].filter(Boolean);
  for (const rawUrl of candidates) {
    try {
      const qIdx = String(rawUrl).indexOf('?');
      if (qIdx === -1) continue;
      const sp = new URLSearchParams(String(rawUrl).slice(qIdx + 1));
      if (sp.get('utm_campaign') && out.utm_campaign === 'organic') out.utm_campaign = sp.get('utm_campaign').slice(0, 80);
      if (sp.get('utm_adset') && out.utm_adset === 'direct') out.utm_adset = sp.get('utm_adset').slice(0, 80);
      if (sp.get('utm_term') && out.utm_adset === 'direct') out.utm_adset = sp.get('utm_term').slice(0, 80);
      if (sp.get('utm_content') && out.utm_content === 'none') out.utm_content = sp.get('utm_content').slice(0, 80);
    } catch {}
  }

  // Also check Shopify note_attributes array if present
  if (Array.isArray(order.note_attributes)) {
    for (const attr of order.note_attributes) {
      const k = String(attr?.name || '').toLowerCase();
      const v = String(attr?.value || '').trim();
      if (!v) continue;
      if (k === 'utm_campaign' && out.utm_campaign === 'organic') out.utm_campaign = v.slice(0, 80);
      if ((k === 'utm_adset' || k === 'adset_name') && out.utm_adset === 'direct') out.utm_adset = v.slice(0, 80);
      if ((k === 'utm_content' || k === 'ad_name') && out.utm_content === 'none') out.utm_content = v.slice(0, 80);
    }
  }
  return out;
}

// =========================================================================
// NEW LOGIC #2: Self-Learning Bayesian Smoothed RTO Probability
// Formula: P(RTO | g) = (rto_orders + alpha * mu) / (total_orders + alpha)
// =========================================================================
function computeBayesianRtoProb(rtoOrders, totalOrders, alpha = BAYESIAN_ALPHA, mu = BAYESIAN_BASELINE_MU) {
  const r = Math.max(0, Number(rtoOrders) || 0);
  const n = Math.max(0, Number(totalOrders) || 0);
  return Number(((r + alpha * mu) / (n + alpha)).toFixed(4));
}

async function upsertBayesianPrior(brandSlug, entityType, entityValue, outcome = 'NEW') {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY || !entityValue || entityValue === 'none') return null;
  const slug = normalizeSlug(brandSlug);
  const cleanVal = String(entityValue).trim().toLowerCase().slice(0, 80);
  const priorKey = `${slug}::${entityType}::${cleanVal}`;

  try {
    const res = await fetch(
      `${process.env.SUPABASE_URL}/rest/v1/bayesian_priors?prior_key=eq.${encodeURIComponent(priorKey)}&limit=1`,
      { headers: supaHeaders() }
    );
    const existing = res.ok ? (await res.json())?.[0] : null;
    const totalOrders = (existing?.total_orders || 0) + (outcome === 'NEW' ? 1 : 0);
    const rtoOrders = (existing?.rto_orders || 0) + (outcome === 'RTO' ? 1 : 0);
    const deliveredOrders = (existing?.delivered_orders || 0) + (outcome === 'DELIVERED' ? 1 : 0);
    const effTotal = Math.max(totalOrders, rtoOrders + deliveredOrders);
    const smoothedProb = computeBayesianRtoProb(rtoOrders, effTotal);

    await fetch(`${process.env.SUPABASE_URL}/rest/v1/bayesian_priors`, {
      method: 'POST',
      headers: supaHeaders({ Prefer: 'resolution=merge-duplicates' }),
      body: JSON.stringify({
        prior_key: priorKey,
        brand_slug: slug,
        entity_type: entityType,
        entity_value: cleanVal,
        total_orders: effTotal,
        rto_orders: rtoOrders,
        delivered_orders: deliveredOrders,
        smoothed_rto_prob: smoothedProb,
        updated_at: new Date().toISOString()
      })
    });
    return smoothedProb;
  } catch {
    return null;
  }
}

// =========================================================================
// NEW LOGIC #3: Competitor COD-Attack & Prank Cluster Graph (IP + Fuzzy Jaccard)
// =========================================================================
function tokenizeAddressForSimilarity(addr, city = '') {
  const normalized = `${addr || ''} ${city || ''}`
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\bnagar\b|\bngr\b/g, 'nagar')
    .replace(/\blakshmi\b|\blaxmi\b/g, 'laxmi')
    .replace(/\bcolony\b|\bclny\b/g, 'colony');

  const words = normalized.split(/\s+/).filter(w => w.length >= 2 && !ADDR_STOP_WORDS.has(w));
  const set = new Set(words);
  // Add character trigrams for words >= 5 chars to catch minor typos
  for (const w of words) {
    if (w.length >= 5) {
      for (let i = 0; i <= w.length - 3; i++) set.add(`_${w.slice(i, i + 3)}`);
    }
  }
  return set;
}

function jaccardSimilarity(addrA, cityA, addrB, cityB) {
  const setA = tokenizeAddressForSimilarity(addrA, cityA);
  const setB = tokenizeAddressForSimilarity(addrB, cityB);
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const tok of setA) {
    if (setB.has(tok)) inter++;
  }
  const union = setA.size + setB.size - inter;
  return union === 0 ? 0 : inter / union;
}

function detectAttackCluster(incomingOrder, recentBrandOrders) {
  const inPhone = cleanIndianPhone(incomingOrder.phone);
  const inIp = String(incomingOrder.browser_ip || '').trim();
  const matchedOrders = [];
  let reason = null;
  let maxSim = 0;

  for (const prev of recentBrandOrders || []) {
    if (prev.uid === incomingOrder.uid || prev.id === incomingOrder.id) continue;
    const prevPhone = cleanIndianPhone(prev.phone);
    const sameIpDiffPhone = inIp && prev.browser_ip && inIp === prev.browser_ip && prevPhone !== inPhone;
    const sim = jaccardSimilarity(incomingOrder.address_line, incomingOrder.city, prev.address_line, prev.city);

    if (sameIpDiffPhone) {
      matchedOrders.push(prev);
      reason = `Shared IP (${inIp}) across different burner phones`;
      maxSim = Math.max(maxSim, 1);
    } else if (sim >= 0.72 && prevPhone !== inPhone && String(incomingOrder.payment_mode).toUpperCase() === 'COD') {
      matchedOrders.push(prev);
      if (!reason) reason = `Fuzzy Address Match (${Math.round(sim * 100)}%) across different phones`;
      maxSim = Math.max(maxSim, sim);
    }
  }

  if (matchedOrders.length === 0) return null;

  const existingCluster = matchedOrders.find(m => m.attack_cluster_id)?.attack_cluster_id;
  const clusterId = existingCluster || `ATK-${String(incomingOrder.pincode || '000').slice(0, 3)}-${Math.abs(hashString(inIp || incomingOrder.address_line)).toString(36).slice(0, 4).toUpperCase()}`;

  return {
    clusterId,
    matchedCount: matchedOrders.length,
    matchedUids: matchedOrders.map(m => m.uid || m.id),
    similarity: Number(maxSim.toFixed(2)),
    reason
  };
}

function hashString(s) {
  let h = 2166136261;
  const str = String(s || '');
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h;
}

// =========================================================================
// NEW LOGIC #5: Profit-Maximizing Courier Arbitrage + T+7 Cashflow Predictor
// Formula: E[Profit_c] = M * P(Del | c, z) - F_c - R_c * (1 - P(Del | c, z))
// =========================================================================
function selectOptimalCourier(order, riskScore, opts = {}) {
  const amount = Number(order.amount || 0);
  const marginPct = Number(opts.grossMarginPct) || 0.45;
  const grossMargin = amount * marginPct;
  const baseDelivProb = Math.max(0.15, Math.min(0.96, 1 - Number(riskScore || 25) / 100));
  const zoneStatsMap = opts.zoneStatsMap || {};
  const prefix = String(order.pincode || '000').slice(0, 3);

  let best = null;
  const options = [];

  for (const c of COURIER_CATALOG) {
    const stat = zoneStatsMap[`${c.code}::${prefix}`];
    // Penalize delivery probability if rider Fake-NDRs are high in this zone
    const fakeNdrPenalty = stat ? Math.min(0.18, (Number(stat.fake_ndr_count) || 0) * 0.04) : 0;
    const baseRto = Math.max(0.04, 1 - baseDelivProb);
    const effRto = Math.min(0.88, baseRto * c.rtoMultiplier + fakeNdrPenalty);
    const pDel = Math.max(0.12, Math.min(0.97, 1 - effRto));
    const expectedProfit = Math.round(grossMargin * pDel - c.forwardCost - c.reverseCost * (1 - pDel));
    const entry = {
      code: c.code,
      name: c.name,
      pDel: Number((pDel * 100).toFixed(1)),
      forwardCost: c.forwardCost,
      expectedProfit
    };
    options.push(entry);
    if (!best || entry.expectedProfit > best.expectedProfit) best = entry;
  }
  return { best, options };
}

function computeCashflowAndAdIntelligence(orders, grossMarginPct = 0.45) {
  let prepaidImmediate = 0;
  let expectedCodT7Inflow = 0;
  let heldRiskValue = 0;

  const adMap = {};
  const clusterMap = {};

  for (const o of orders) {
    const amt = Number(o.amount || 0);
    const risk = Number(o.risk_score || 0);
    const status = String(o.status || 'PENDING');

    if (o.payment_mode === 'PREPAID' && status !== 'HOLD' && status !== 'RTO_RETURNED') {
      prepaidImmediate += amt;
    } else if (status === 'DISPATCHED' || status === 'PENDING' || status === 'VERIFYING' || status === 'PARTIAL_COD_SENT') {
      const pDel = Math.max(0.2, 1 - risk / 100);
      expectedCodT7Inflow += amt * pDel;
    } else if (status === 'HOLD') {
      heldRiskValue += amt;
    }

    // Aggregate Toxic Ad Creative table
    const adKey = String(o.utm_content || 'none');
    if (adKey && adKey !== 'none') {
      if (!adMap[adKey]) {
        adMap[adKey] = {
          utm_content: adKey,
          utm_campaign: o.utm_campaign || 'meta_ads',
          totalOrders: 0,
          highRiskOrRto: 0,
          fakeRoasRevenue: 0,
          trueNetRevenue: 0,
          estWastedAdBurn: 0
        };
      }
      const row = adMap[adKey];
      row.totalOrders++;
      row.fakeRoasRevenue += amt;
      const isBad = risk >= 68 || status === 'RTO_RETURNED' || status === 'HOLD';
      if (isBad) {
        row.highRiskOrRto++;
        row.estWastedAdBurn += Math.round(amt * 0.28 + 185); // Est CAC + RTO burn
      } else {
        row.trueNetRevenue += amt;
      }
    }

    // Aggregate Coordinated Attack Clusters
    if (o.attack_cluster_id) {
      if (!clusterMap[o.attack_cluster_id]) {
        clusterMap[o.attack_cluster_id] = {
          clusterId: o.attack_cluster_id,
          orderUids: [],
          orderIds: [],
          totalExposure: 0,
          cities: new Set(),
          status: 'ACTIVE'
        };
      }
      const cl = clusterMap[o.attack_cluster_id];
      cl.orderUids.push(o.uid || o.id);
      cl.orderIds.push(o.id);
      cl.totalExposure += Number(o.expected_rto_loss || 0);
      cl.cities.add(o.city || 'Unknown');
      if (status !== 'HOLD') cl.status = 'ACTIVE';
    }
  }

  const toxicAds = Object.values(adMap)
    .map(a => ({
      ...a,
      toxicRatePct: a.totalOrders ? Math.round((a.highRiskOrRto / a.totalOrders) * 100) : 0,
      verdict: a.totalOrders >= 2 && (a.highRiskOrRto / a.totalOrders) >= 0.45 ? 'PAUSE AD' : 'HEALTHY'
    }))
    .sort((a, b) => b.toxicRatePct - a.toxicRatePct || b.estWastedAdBurn - a.estWastedAdBurn);

  const attackClusters = Object.values(clusterMap).map(c => ({
    clusterId: c.clusterId,
    count: c.orderIds.length,
    orderUids: c.orderUids,
    orderIds: c.orderIds,
    totalExposure: Math.round(c.totalExposure),
    city: Array.from(c.cities)[0] || 'Unknown',
    allHeld: c.orderUids.every(uid => orders.find(o => (o.uid || o.id) === uid)?.status === 'HOLD')
  }));

  const t7TotalCashflow = Math.round(prepaidImmediate + expectedCodT7Inflow);
  const safeDailyAdCap = Math.round((t7TotalCashflow * grossMarginPct * 0.65) / 7);

  return {
    cashflow: {
      prepaidImmediate: Math.round(prepaidImmediate),
      expectedCodT7Inflow: Math.round(expectedCodT7Inflow),
      t7TotalCashflow,
      safeDailyAdCap,
      heldRiskValue: Math.round(heldRiskValue)
    },
    toxicAds,
    attackClusters
  };
}

function isGibberishText(text) {
  const clean = String(text || '').toLowerCase().trim();
  if (clean.length < 4) return true;
  if (/(.)\1{3,}/.test(clean)) return true;
  if (GIBBERISH_WORDS.some(w => new RegExp(`\\b${w}\\b`).test(clean))) return true;
  const letters = clean.replace(/[^a-z]/g, '');
  if (letters.length >= 6) {
    const vowels = (letters.match(/[aeiou]/g) || []).length;
    if (vowels / letters.length < 0.14) return true;
  }
  return false;
}

function isSuspiciousIndianPhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  const ten = digits.length >= 10 ? digits.slice(-10) : digits;
  if (ten.length !== 10) return true;
  if (!/^[6-9]/.test(ten)) return true;
  if (/^(\d)\1{6,}$/.test(ten)) return true;
  if ('1234567890'.includes(ten) || '9876543210'.includes(ten)) return true;
  return false;
}

/**
 * 14-Signal Self-Learning Deterministic Fraud, Bayesian & Attack-Cluster Engine (v4.0)
 */
function compute14SignalRisk(order, opts = {}) {
  const prefixes = opts.highRiskPrefixes || DEFAULT_HIGH_RISK_PREFIXES;
  const history = opts.customerHistory || null;
  const duplicateCount24h = Number(opts.duplicateCount24h || 0);
  const zoneAlert = opts.zoneAlert ? String(opts.zoneAlert).toLowerCase() : null;
  const bayesianPriors = opts.bayesianPriors || {}; // { pincodeProb, skuProb, adProb }
  const attackCluster = opts.attackCluster || null;

  const amount = Number(order.amount || 0);
  const paymentMode = String(order.payment_mode || 'COD').toUpperCase();
  const pincode = String(order.pincode || '').replace(/\s+/g, '');
  const address = String(order.address_line || '').trim();
  const name = String(order.customer_name || '').trim();
  const phone = String(order.phone || '');
  const city = String(order.city || '');

  let score = 10;
  const breakdown = [{ signal: 'Base Fulfillment Risk', pts: 10 }];

  // Signal 1: Payment Mode
  if (paymentMode === 'COD') { score += 26; breakdown.push({ signal: 'Cash on Delivery (COD) Mode', pts: 26 }); }
  else if (paymentMode === 'PARTIAL_COD') { score += 8; breakdown.push({ signal: 'Partial COD (Token Paid)', pts: 8 }); }

  // Signal 2: Tiered High-AOV Exposure
  if (amount >= 4500 && paymentMode === 'COD') { score += 20; breakdown.push({ signal: 'Ultra High-AOV COD (≥ ₹4,500)', pts: 20 }); }
  else if (amount >= 1999 && paymentMode === 'COD') { score += 14; breakdown.push({ signal: 'High-AOV COD (≥ ₹1,999)', pts: 14 }); }

  // Signal 3: Brand High-RTO Pincode Zone
  if (prefixes.some(p => pincode.startsWith(String(p)))) {
    score += 15;
    breakdown.push({ signal: `High-RTO Pincode Zone (${pincode.slice(0, 3)}xxx)`, pts: 15 });
  }

  // Signal 4: Invalid 6-Digit Indian Pincode
  if (!/^[1-9][0-9]{5}$/.test(pincode)) {
    score += 18;
    breakdown.push({ signal: 'Invalid / Malformed Indian Pincode', pts: 18 });
  }

  // Signal 5: Incomplete or Gibberish Address / Name
  if (address.length < 15 || isGibberishText(address) || isGibberishText(name)) {
    score += 18;
    breakdown.push({ signal: 'Incomplete / Gibberish Address or Name', pts: 18 });
  } else if (!/\d/.test(address)) {
    score += 7;
    breakdown.push({ signal: 'Missing House/Flat Number in Address', pts: 7 });
  }

  // Signal 6: Fake / Pattern Indian Mobile Number
  if (isSuspiciousIndianPhone(phone)) {
    score += 22;
    breakdown.push({ signal: 'Invalid / Pattern Mobile Number', pts: 22 });
  }

  // Signal 7: Repeat RTO / Cancellation Memory
  if (history && (Number(history.rto_count) > 0 || Number(history.cancel_count) >= 2)) {
    const histPts = Math.min(35, Number(history.rto_count) * 25 + Number(history.cancel_count) * 10);
    score += histPts;
    breakdown.push({ signal: `Repeat Risk Buyer (${history.rto_count} RTO, ${history.cancel_count} Cancels)`, pts: histPts });
  } else if (history && Number(history.delivered_count) >= 2) {
    score = Math.max(5, score - 20);
    breakdown.push({ signal: `Verified Repeat Buyer (${history.delivered_count} Delivered)`, pts: -20 });
  }

  // Signal 8: Same-Phone 24h Velocity
  if (duplicateCount24h >= 1 && paymentMode === 'COD') {
    score += 20;
    breakdown.push({ signal: `Duplicate Phone Velocity (${duplicateCount24h + 1} orders/24h)`, pts: 20 });
  }

  // Signal 9: Late-Night Impulse COD (11 PM - 4 AM IST)
  const istHour = (new Date(order.created_at || Date.now()).getUTCHours() + 5.5) % 24;
  if ((istHour >= 23 || istHour < 4) && paymentMode === 'COD' && amount >= 1200) {
    score += 9;
    breakdown.push({ signal: 'Late-Night Impulse COD (11 PM–4 AM IST)', pts: 9 });
  }

  // Signal 10: Active Courier Zone Delay
  if (zoneAlert && city.toLowerCase().includes(zoneAlert)) {
    score += 14;
    breakdown.push({ signal: `Active Courier Congestion (${city})`, pts: 14 });
  }

  // Signal 11 (NEW v4.0): Coordinated COD-Attack / Prank Cluster Graph (IP + Fuzzy Address)
  if (attackCluster) {
    score += 30;
    breakdown.push({ signal: `Coordinated Attack Cluster [${attackCluster.clusterId}]: ${attackCluster.reason}`, pts: 30 });
  }

  // Signal 12 (NEW v4.0): Self-Learning Bayesian Pincode Calibration
  let combinedBayesProb = BAYESIAN_BASELINE_MU;
  if (typeof bayesianPriors.pincodeProb === 'number') {
    combinedBayesProb = bayesianPriors.pincodeProb;
    const delta = Math.round((bayesianPriors.pincodeProb - BAYESIAN_BASELINE_MU) * 60);
    if (Math.abs(delta) >= 3) {
      const clamped = Math.max(-15, Math.min(25, delta));
      score += clamped;
      breakdown.push({
        signal: `Bayesian Learned Pincode Prior (${Math.round(bayesianPriors.pincodeProb * 100)}% RTO)`,
        pts: clamped
      });
    }
  }

  // Signal 13 (NEW v4.0): Self-Learning Bayesian SKU Sizing/Return Calibration
  if (typeof bayesianPriors.skuProb === 'number') {
    combinedBayesProb = Math.max(combinedBayesProb, bayesianPriors.skuProb);
    const delta = Math.round((bayesianPriors.skuProb - BAYESIAN_BASELINE_MU) * 50);
    if (Math.abs(delta) >= 4) {
      const clamped = Math.max(-10, Math.min(20, delta));
      score += clamped;
      breakdown.push({
        signal: `Bayesian SKU Return Prior [${order.sku || 'SKU'}] (${Math.round(bayesianPriors.skuProb * 100)}%)`,
        pts: clamped
      });
    }
  }

  // Signal 14 (NEW v4.0): Toxic Meta Ad Creative Attribution Prior
  if (typeof bayesianPriors.adProb === 'number' && bayesianPriors.adProb >= 0.42) {
    const adPts = Math.min(18, Math.round((bayesianPriors.adProb - 0.25) * 45));
    score += adPts;
    breakdown.push({
      signal: `Toxic Meta Ad Creative [${order.utm_content}] (${Math.round(bayesianPriors.adProb * 100)}% RTO)`,
      pts: adPts
    });
  }

  score = Math.max(5, Math.min(99, Math.round(score)));
  const expectedRtoLoss = Math.round((score / 100) * (SHIPPING_RTO_COST + amount * 0.08));

  return {
    riskScore: score,
    bayesianRtoProb: Number(combinedBayesProb.toFixed(4)),
    expectedRtoLoss,
    breakdown
  };
}

async function sendTelegramAlert(text, chatIdOverride = null) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = chatIdOverride || process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text })
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function sendSmartWhatsApp({ order, clientConfig, discount = 50, partialCod = 199, purpose = 'VERIFY' }) {
  if (!process.env.WA_PHONE_NUMBER_ID || !process.env.WA_ACCESS_TOKEN) {
    return { sent: false, mode: 'disabled', reason: 'WhatsApp credentials not configured' };
  }

  const waNumber = cleanIndianPhone(order.phone);
  if (waNumber.length < 10) return { sent: false, mode: 'skipped', reason: 'Invalid phone number' };

  const windowOpen = order.wa_window_open_until && new Date(order.wa_window_open_until).getTime() > Date.now();
  const orderUid = order.uid || makeOrderUid(clientConfig.brand_slug, order.id);

  let payload;
  let mode;

  if (purpose === 'FAKE_NDR_CHECK' && windowOpen) {
    mode = 'interactive_fake_ndr_check';
    payload = {
      messaging_product: 'whatsapp',
      to: waNumber,
      type: 'interactive',
      interactive: {
        type: 'button',
        header: { type: 'text', text: `${clientConfig.brand_name} — Delivery Check ${order.id}` },
        body: {
          text: `Hi ${order.customer_name}, our courier partner marked your order as "Customer Unreachable". Did the delivery agent actually call you today?`
        },
        footer: { text: 'MarginGuard Anti-Fake-NDR Shield' },
        action: {
          buttons: [
            { type: 'reply', reply: { id: `RESCHEDULE::${orderUid}`, title: 'Yes, Deliver Tomorrow' } },
            { type: 'reply', reply: { id: `FAKE_NDR::${orderUid}`, title: 'No, Never Called Me!' } }
          ]
        }
      }
    };
  } else if (windowOpen) {
    mode = 'interactive_session';
    payload = {
      messaging_product: 'whatsapp',
      to: waNumber,
      type: 'interactive',
      interactive: {
        type: 'button',
        header: { type: 'text', text: `${clientConfig.brand_name} — ${order.id}` },
        body: {
          text: `Hi ${order.customer_name}, confirm your ₹${order.amount} COD order for priority dispatch.\n\nPay ₹${partialCod} UPI token (or full UPI for ₹${discount} OFF) or confirm COD below:`
        },
        footer: { text: 'Verified by MarginGuard Autopilot' },
        action: {
          buttons: [
            { type: 'reply', reply: { id: `PREPAID::${orderUid}`, title: `Pay & Save ₹${discount}` } },
            { type: 'reply', reply: { id: `CONFIRM::${orderUid}`, title: 'Confirm COD Order' } },
            { type: 'reply', reply: { id: `CANCEL::${orderUid}`, title: 'Cancel Order' } }
          ]
        }
      }
    };
  } else {
    mode = 'utility_template';
    payload = {
      messaging_product: 'whatsapp',
      to: waNumber,
      type: 'template',
      template: {
        name: clientConfig.wa_template_name || 'cod_order_verify_v1',
        language: { code: 'en' },
        components: [
          {
            type: 'body',
            parameters: [
              { type: 'text', text: String(order.customer_name || 'Customer') },
              { type: 'text', text: String(clientConfig.brand_name) },
              { type: 'text', text: String(order.id) },
              { type: 'text', text: String(order.amount) },
              { type: 'text', text: String(discount) }
            ]
          },
          { type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: `PREPAID::${orderUid}` }] },
          { type: 'button', sub_type: 'quick_reply', index: '1', parameters: [{ type: 'payload', payload: `CONFIRM::${orderUid}` }] },
          { type: 'button', sub_type: 'quick_reply', index: '2', parameters: [{ type: 'payload', payload: `CANCEL::${orderUid}` }] }
        ]
      }
    };
  }

  const res = await fetch(`https://graph.facebook.com/v21.0/${process.env.WA_PHONE_NUMBER_ID}/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.WA_ACCESS_TOKEN}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload)
  });

  const data = await res.json();
  if (!res.ok) return { sent: false, mode, reason: data?.error?.message || `HTTP ${res.status}`, code: data?.error?.code };
  return { sent: true, mode, messageId: data?.messages?.[0]?.id };
}

async function claimIdempotencyKey(eventKey, source) {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) return true;
  const res = await fetch(`${process.env.SUPABASE_URL}/rest/v1/webhook_idempotency`, {
    method: 'POST',
    headers: supaHeaders({ Prefer: 'resolution=ignore-duplicates,return=representation' }),
    body: JSON.stringify({ event_key: eventKey, source })
  });
  if (!res.ok) return true;
  const rows = await res.json();
  return Array.isArray(rows) && rows.length > 0;
}

module.exports = {
  DEFAULT_HIGH_RISK_PREFIXES,
  SHIPPING_RTO_COST,
  COURIER_CATALOG,
  corsHeaders,
  normalizeSlug,
  makeOrderUid,
  cleanIndianPhone,
  verifyAdminSecret,
  verifyShopifyHmac,
  supaHeaders,
  hashPassword,
  verifyPassword,
  signSessionToken,
  verifySessionToken,
  getClientConfig,
  extractUtmAttribution,
  computeBayesianRtoProb,
  upsertBayesianPrior,
  jaccardSimilarity,
  detectAttackCluster,
  selectOptimalCourier,
  computeCashflowAndAdIntelligence,
  compute14SignalRisk,
  compute10SignalRisk: compute14SignalRisk, // Backward-compat alias
  sendTelegramAlert,
  sendSmartWhatsApp,
  claimIdempotencyKey
};
