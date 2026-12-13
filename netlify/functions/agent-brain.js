// netlify/functions/agent-brain.js (v4.0 Multi-Model Neuro-Symbolic + 14-Signal + Arbitrage Brain)
const {
  corsHeaders, normalizeSlug, verifyAdminSecret, supaHeaders,
  getClientConfig, compute14SignalRisk, selectOptimalCourier
} = require('./_core');

async function parseIntentWithGeminiFallback(command, defaults) {
  if (!process.env.GEMINI_API_KEY) {
    return { intent: defaults, modelUsed: 'local-deterministic-nlp' };
  }

  const models = [
    process.env.GEMINI_MODEL,
    'gemini-3.5-flash-lite',
    'gemini-2.5-flash',
    'gemini-2.0-flash'
  ].filter(Boolean);

  for (const model of models) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${process.env.GEMINI_API_KEY}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{
              parts: [{
                text: `Extract Indian D2C operations parameters from this Hinglish/English founder command: "${command}".
Return ONLY valid JSON:
{
  "intent_summary": string (max 10 words),
  "risk_threshold": number (45 to 88, default ${defaults.risk_threshold}),
  "prepaid_discount": number (INR discount 25 to 250, default ${defaults.prepaid_discount}),
  "partial_cod_amount": number (INR token 99 to 499, default ${defaults.partial_cod_amount}),
  "zone_alert": string or null (Indian city/region if mentioned, else null)
}`
              }]
            }],
            generationConfig: { responseMimeType: 'application/json' }
          })
        }
      );

      if (!res.ok) continue;
      const data = await res.json();
      const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (rawText) {
        const cleaned = rawText.replace(/^```json\s*|\s*```$/g, '').trim();
        return { intent: { ...defaults, ...JSON.parse(cleaned) }, modelUsed: model };
      }
    } catch (e) {
      console.warn(`Model ${model} fallback:`, e.message);
    }
  }
  return { intent: defaults, modelUsed: 'local-deterministic-nlp' };
}

function runMathSolver(orders, intent, client) {
  const threshold = Math.min(92, Math.max(45, Number(intent.risk_threshold) || client.cod_risk_threshold || 68));
  const discountOffer = Math.min(300, Math.max(25, Number(intent.prepaid_discount) || client.prepaid_discount || 50));
  const partialToken = Math.min(500, Math.max(99, Number(intent.partial_cod_amount) || client.partial_cod_amount || 199));

  let totalAtRiskOrders = 0;
  let totalRtoExposure = 0;
  let arbitrageGain = 0;
  const flaggedUids = [];

  for (const order of orders) {
    let score = Number(order.risk_score) || 0;
    if (!score) {
      const calc = compute14SignalRisk(order, {
        highRiskPrefixes: client.high_risk_prefixes,
        zoneAlert: intent.zone_alert
      });
      score = calc.riskScore;
    } else if (intent.zone_alert && String(order.city || '').toLowerCase().includes(String(intent.zone_alert).toLowerCase())) {
      score = Math.min(99, score + 14);
    }

    const expectedLoss = Number(order.expected_rto_loss) || Math.round((score / 100) * (185 + Number(order.amount || 0) * 0.08));
    const arb = selectOptimalCourier(order, score, { grossMarginPct: client.gross_margin_pct });
    const surfaceOpt = arb.options.find(x => x.code === 'SURFACE_SAVER');
    if (surfaceOpt && arb.best.expectedProfit > surfaceOpt.expectedProfit) {
      arbitrageGain += (arb.best.expectedProfit - surfaceOpt.expectedProfit);
    }

    if (score >= threshold) {
      totalAtRiskOrders++;
      totalRtoExposure += expectedLoss;
      flaggedUids.push(order.uid || order.id);
    }
  }

  return {
    flaggedCount: totalAtRiskOrders,
    flaggedIds: flaggedUids,
    totalRtoExposure,
    plans: [
      {
        id: 'PLAN_A',
        name: 'Partial COD Shield (₹' + partialToken + ' Token)',
        action: `Request ₹${partialToken} refundable UPI shipping token on ${totalAtRiskOrders} high-risk COD orders (covers 100% forward+reverse freight)`,
        netSavings: Math.round(totalRtoExposure * 0.84),
        executionCost: Math.max(1, Math.round(totalAtRiskOrders * 0.12)),
        riskDropPercent: 86
      },
      {
        id: 'PLAN_B',
        name: 'UPI Prepaid Conversion (₹' + discountOffer + ' Off)',
        action: `Send Meta Utility template with ₹${discountOffer} instant UPI discount + Confirm/Cancel buttons (silent buyers routed to human review)`,
        netSavings: Math.round(totalRtoExposure * 0.72),
        executionCost: totalAtRiskOrders * 15,
        riskDropPercent: 74
      },
      {
        id: 'PLAN_C',
        name: 'Profit-Arbitrage Courier Router',
        action: `Auto-assign optimal courier per pincode/margin (${totalAtRiskOrders} orders) + arm Anti-Fake-NDR WhatsApp watchdog`,
        netSavings: Math.round(totalRtoExposure * 0.58 + arbitrageGain),
        executionCost: totalAtRiskOrders * 38,
        riskDropPercent: 66
      }
    ]
  };
}

exports.handler = async (event) => {
  const start = Date.now();
  const headers = corsHeaders();
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers, body: '' };
  if (!verifyAdminSecret(event)) return { statusCode: 401, headers, body: JSON.stringify({ error: 'Unauthorized War-Room key' }) };

  try {
    const body = JSON.parse(event.body || '{}');
    const command = String(body.command || '').trim();
    const brandSlug = normalizeSlug(body.brandSlug);
    if (!command) return { statusCode: 400, headers, body: JSON.stringify({ error: 'Command missing' }) };

    const client = await getClientConfig(brandSlug);
    const defaultIntent = {
      intent_summary: '14-Signal Bayesian + Arbitrage balance',
      risk_threshold: client.cod_risk_threshold || 68,
      prepaid_discount: client.prepaid_discount || 50,
      partial_cod_amount: client.partial_cod_amount || 199,
      zone_alert: null
    };

    const [{ intent: parsedIntent, modelUsed }, supaRes] = await Promise.all([
      parseIntentWithGeminiFallback(command, defaultIntent),
      fetch(
        `${process.env.SUPABASE_URL}/rest/v1/orders?brand_slug=eq.${encodeURIComponent(brandSlug)}&status=in.(PENDING,VERIFYING)&select=*`,
        { headers: supaHeaders() }
      )
    ]);

    if (!supaRes.ok) throw new Error(`Supabase fetch failed (${supaRes.status})`);
    const liveOrders = await supaRes.json();

    const simulation = runMathSolver(Array.isArray(liveOrders) ? liveOrders : [], parsedIntent, client);
    const latencyMs = Date.now() - start;

    await fetch(`${process.env.SUPABASE_URL}/rest/v1/agent_runs`, {
      method: 'POST',
      headers: supaHeaders(),
      body: JSON.stringify({
        brand_slug: brandSlug,
        command_text: command,
        parsed_intent: { ...parsedIntent, modelUsed },
        projected_savings: simulation.plans[0].netSavings,
        latency_ms: latencyMs
      })
    });

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({ success: true, brandSlug, modelUsed, latencyMs, parsedIntent, simulation })
    };
  } catch (err) {
    return { statusCode: 500, headers, body: JSON.stringify({ error: 'Engine error', details: err.message }) };
  }
};
