// netlify/functions/whatsapp-verify.js (v3.0 Meta 24h-Window Compliant Verifier)
const {
  corsHeaders, normalizeSlug, makeOrderUid, verifyAdminSecret,
  getClientConfig, sendSmartWhatsApp
} = require('./_core');

exports.handler = async (event) => {
  const headers = corsHeaders();
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers, body: '' };
  if (!verifyAdminSecret(event)) return { statusCode: 401, headers, body: JSON.stringify({ error: 'Unauthorized' }) };

  try {
    const body = JSON.parse(event.body || '{}');
    const brandSlug = normalizeSlug(body.brandSlug);
    const client = await getClientConfig(brandSlug);

    const order = {
      uid: body.uid || makeOrderUid(brandSlug, body.orderId),
      id: body.orderId,
      customer_name: body.customerName || 'Customer',
      phone: body.phone,
      amount: Number(body.amount || 0),
      wa_window_open_until: body.waWindowOpenUntil || null
    };

    const result = await sendSmartWhatsApp({
      order,
      clientConfig: client,
      discount: Number(body.discount) || client.prepaid_discount || 50,
      partialCod: Number(body.partialCod) || client.partial_cod_amount || 199
    });

    if (!result.sent) {
      return { statusCode: 400, headers, body: JSON.stringify(result) };
    }
    return { statusCode: 200, headers, body: JSON.stringify(result) };
  } catch (err) {
    return { statusCode: 500, headers, body: JSON.stringify({ error: err.message }) };
  }
};
