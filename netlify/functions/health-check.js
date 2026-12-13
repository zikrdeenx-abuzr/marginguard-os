// netlify/functions/health-check.js (v4.0 Full Stack + Intelligence Tables Verifier)
const { corsHeaders, supaHeaders } = require('./_core');

exports.handler = async (event) => {
  const headers = corsHeaders();
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers, body: '' };

  const checks = {
    supabaseEnv: Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_KEY),
    geminiEnv: Boolean(process.env.GEMINI_API_KEY),
    telegramEnv: Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID),
    whatsappEnv: Boolean(process.env.WA_PHONE_NUMBER_ID && process.env.WA_ACCESS_TOKEN),
    authSecretEnabled: Boolean(process.env.MG_ACCESS_SECRET),
    supabaseDbConnected: false,
    schemaTablesReady: false,
    userProfilesReady: false,
    intelligenceTablesReady: false
  };

  if (checks.supabaseEnv) {
    try {
      const [ordRes, histRes, profRes, bayesRes, zoneRes] = await Promise.all([
        fetch(`${process.env.SUPABASE_URL}/rest/v1/orders?select=uid,utm_content,attack_cluster_id&limit=1`, { headers: supaHeaders() }),
        fetch(`${process.env.SUPABASE_URL}/rest/v1/customer_risk_history?select=phone&limit=1`, { headers: supaHeaders() }),
        fetch(`${process.env.SUPABASE_URL}/rest/v1/user_profiles?select=id&limit=1`, { headers: supaHeaders() }),
        fetch(`${process.env.SUPABASE_URL}/rest/v1/bayesian_priors?select=prior_key&limit=1`, { headers: supaHeaders() }),
        fetch(`${process.env.SUPABASE_URL}/rest/v1/courier_zone_stats?select=zone_key&limit=1`, { headers: supaHeaders() })
      ]);
      checks.supabaseDbConnected = ordRes.ok;
      checks.schemaTablesReady = ordRes.ok && histRes.ok;
      checks.userProfilesReady = profRes.ok;
      checks.intelligenceTablesReady = bayesRes.ok && zoneRes.ok;
    } catch {
      checks.supabaseDbConnected = false;
    }
  }

  return {
    statusCode: 200,
    headers,
    body: JSON.stringify({
      ok: checks.supabaseDbConnected && checks.schemaTablesReady && checks.userProfilesReady && checks.intelligenceTablesReady,
      version: '4.0.0',
      timestamp: new Date().toISOString(),
      checks
    })
  };
};
