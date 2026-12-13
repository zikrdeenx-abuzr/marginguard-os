// netlify/functions/auth-profile.js (v3.1 Zero-Dependency Secure Auth & Profile API)
const {
  corsHeaders, normalizeSlug, supaHeaders,
  hashPassword, verifyPassword, signSessionToken, verifySessionToken
} = require('./_core');

function sanitizeProfile(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    full_name: row.full_name,
    brand_name: row.brand_name,
    brand_slug: row.brand_slug,
    role: row.role || 'Founder',
    phone: row.phone || '',
    default_aov: Number(row.default_aov) || 2199,
    sector: row.sector || 'fashion',
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

function extractBearer(event) {
  const auth = event.headers.authorization || event.headers.Authorization || '';
  return auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
}

exports.handler = async (event) => {
  const headers = corsHeaders();
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers, body: '' };

  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) {
    return { statusCode: 503, headers, body: JSON.stringify({ error: 'Cloud auth not configured yet', fallbackAllowed: true }) };
  }

  try {
    // GET -> Fetch current authenticated profile
    if (event.httpMethod === 'GET') {
      const claims = verifySessionToken(extractBearer(event));
      if (!claims?.uid) return { statusCode: 401, headers, body: JSON.stringify({ error: 'Session expired or invalid' }) };

      const res = await fetch(
        `${process.env.SUPABASE_URL}/rest/v1/user_profiles?id=eq.${encodeURIComponent(claims.uid)}&limit=1`,
        { headers: supaHeaders() }
      );
      if (!res.ok) throw new Error(`Profile lookup failed (${res.status})`);
      const rows = await res.json();
      if (!rows?.[0]) return { statusCode: 404, headers, body: JSON.stringify({ error: 'Account not found' }) };
      return { statusCode: 200, headers, body: JSON.stringify({ ok: true, profile: sanitizeProfile(rows[0]) }) };
    }

    const body = JSON.parse(event.body || '{}');
    const action = String(body.action || '').toLowerCase();

    if (action === 'logout') {
      return { statusCode: 200, headers, body: JSON.stringify({ ok: true, loggedOut: true }) };
    }

    if (action === 'signup') {
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      const fullName = String(body.full_name || '').trim();
      const brandName = String(body.brand_name || 'UrbanThread').trim() || 'UrbanThread';
      const role = String(body.role || 'Founder').trim();
      const phone = String(body.phone || '').trim();
      const defaultAov = Math.max(299, Math.min(50000, Number(body.default_aov) || 2199));
      const sector = String(body.sector || 'fashion').trim();

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return { statusCode: 400, headers, body: JSON.stringify({ error: 'Please enter a valid email address' }) };
      }
      if (password.length < 6) {
        return { statusCode: 400, headers, body: JSON.stringify({ error: 'Password must be at least 6 characters' }) };
      }
      if (fullName.length < 2) {
        return { statusCode: 400, headers, body: JSON.stringify({ error: 'Please enter your full name' }) };
      }

      // Check existing email
      const checkRes = await fetch(
        `${process.env.SUPABASE_URL}/rest/v1/user_profiles?email=eq.${encodeURIComponent(email)}&select=id&limit=1`,
        { headers: supaHeaders() }
      );
      if (checkRes.ok) {
        const existing = await checkRes.json();
        if (Array.isArray(existing) && existing.length > 0) {
          return { statusCode: 409, headers, body: JSON.stringify({ error: 'An account with this email already exists. Please sign in.' }) };
        }
      }

      const brandSlug = normalizeSlug(brandName);
      const insertRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/user_profiles`, {
        method: 'POST',
        headers: supaHeaders({ Prefer: 'return=representation' }),
        body: JSON.stringify({
          email,
          password_hash: hashPassword(password),
          full_name: fullName,
          brand_name: brandName,
          brand_slug: brandSlug,
          role,
          phone,
          default_aov: defaultAov,
          sector
        })
      });

      if (!insertRes.ok) {
        const errTxt = await insertRes.text();
        throw new Error(`Signup failed (${insertRes.status}): ${errTxt}`);
      }
      const created = (await insertRes.json())?.[0];
      const profile = sanitizeProfile(created);
      const token = signSessionToken({ uid: profile.id, email: profile.email, brand_slug: profile.brand_slug });
      return { statusCode: 201, headers, body: JSON.stringify({ ok: true, token, profile }) };
    }

    if (action === 'login') {
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      if (!email || !password) {
        return { statusCode: 400, headers, body: JSON.stringify({ error: 'Email and password are required' }) };
      }

      const res = await fetch(
        `${process.env.SUPABASE_URL}/rest/v1/user_profiles?email=eq.${encodeURIComponent(email)}&limit=1`,
        { headers: supaHeaders() }
      );
      if (!res.ok) throw new Error(`Login lookup failed (${res.status})`);
      const rows = await res.json();
      const user = rows?.[0];
      if (!user || !verifyPassword(password, user.password_hash)) {
        return { statusCode: 401, headers, body: JSON.stringify({ error: 'Invalid email or password' }) };
      }

      const profile = sanitizeProfile(user);
      const token = signSessionToken({ uid: profile.id, email: profile.email, brand_slug: profile.brand_slug });
      return { statusCode: 200, headers, body: JSON.stringify({ ok: true, token, profile }) };
    }

    if (action === 'update_profile') {
      const claims = verifySessionToken(extractBearer(event));
      if (!claims?.uid) return { statusCode: 401, headers, body: JSON.stringify({ error: 'Please sign in to save profile changes' }) };

      const brandName = String(body.brand_name || 'UrbanThread').trim() || 'UrbanThread';
      const patchBody = {
        full_name: String(body.full_name || '').trim() || 'Founder',
        brand_name: brandName,
        brand_slug: normalizeSlug(body.brand_slug || brandName),
        role: String(body.role || 'Founder').trim(),
        phone: String(body.phone || '').trim(),
        default_aov: Math.max(299, Math.min(50000, Number(body.default_aov) || 2199)),
        sector: String(body.sector || 'fashion').trim(),
        updated_at: new Date().toISOString()
      };

      const patchRes = await fetch(
        `${process.env.SUPABASE_URL}/rest/v1/user_profiles?id=eq.${encodeURIComponent(claims.uid)}`,
        {
          method: 'PATCH',
          headers: supaHeaders({ Prefer: 'return=representation' }),
          body: JSON.stringify(patchBody)
        }
      );
      if (!patchRes.ok) throw new Error(`Profile update failed (${patchRes.status})`);
      const updated = (await patchRes.json())?.[0];
      return { statusCode: 200, headers, body: JSON.stringify({ ok: true, profile: sanitizeProfile(updated) }) };
    }

    return { statusCode: 400, headers, body: JSON.stringify({ error: 'Unknown auth action' }) };
  } catch (err) {
    return { statusCode: 500, headers, body: JSON.stringify({ error: err.message }) };
  }
};
