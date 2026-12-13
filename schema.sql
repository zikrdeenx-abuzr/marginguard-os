-- MarginGuard OS v4.0 — Production Multi-Tenant + Self-Learning Intelligence Schema
-- Safe to run multiple times (idempotent) inside Supabase SQL Editor (Region: Mumbai ap-south-1)

-- 1. Multi-Client Registry
CREATE TABLE IF NOT EXISTS clients (
  brand_slug TEXT PRIMARY KEY,
  brand_name TEXT NOT NULL,
  telegram_chat_id TEXT,
  shopify_webhook_secret TEXT,
  wa_template_name TEXT DEFAULT 'cod_order_verify_v1',
  cod_risk_threshold INT DEFAULT 68,
  prepaid_discount INT DEFAULT 50,
  partial_cod_amount INT DEFAULT 199,
  gross_margin_pct NUMERIC DEFAULT 0.45,
  high_risk_prefixes TEXT[] DEFAULT ARRAY['110','201','244','302','452','800'],
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE clients ADD COLUMN IF NOT EXISTS gross_margin_pct NUMERIC DEFAULT 0.45;

-- 2. Live D2C Orders Ledger (v4.0: UTM Attribution, IP, SKU, Attack Cluster, Optimal Courier)
CREATE TABLE IF NOT EXISTS orders (
  uid TEXT PRIMARY KEY, -- Format: brand_slug::#1001
  id TEXT NOT NULL,
  brand_slug TEXT NOT NULL DEFAULT 'demo-brand',
  customer_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  address_line TEXT DEFAULT '',
  city TEXT NOT NULL,
  pincode TEXT NOT NULL,
  amount NUMERIC NOT NULL,
  payment_mode TEXT CHECK (payment_mode IN ('COD', 'PREPAID', 'PARTIAL_COD')) NOT NULL,
  sku TEXT DEFAULT 'GENERAL-SKU',
  utm_campaign TEXT DEFAULT 'organic',
  utm_adset TEXT DEFAULT 'direct',
  utm_content TEXT DEFAULT 'none',
  browser_ip TEXT DEFAULT '',
  attack_cluster_id TEXT DEFAULT NULL,
  risk_score INT DEFAULT 0,
  bayesian_rto_prob NUMERIC DEFAULT 0.25,
  risk_breakdown JSONB DEFAULT '[]'::jsonb,
  expected_rto_loss NUMERIC DEFAULT 0,
  courier_partner TEXT DEFAULT 'Shiprocket Surface',
  courier_expected_profit NUMERIC DEFAULT 0,
  status TEXT DEFAULT 'PENDING', -- PENDING, VERIFYING, DISPATCHED, HOLD, PREPAID_LINK_SENT, PARTIAL_COD_SENT, AUTO_HEALED, RTO_RETURNED, DELIVERED
  wa_window_open_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (brand_slug, id)
);

-- Safe migrations if upgrading from v3.1
ALTER TABLE orders ADD COLUMN IF NOT EXISTS sku TEXT DEFAULT 'GENERAL-SKU';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS utm_campaign TEXT DEFAULT 'organic';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS utm_adset TEXT DEFAULT 'direct';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS utm_content TEXT DEFAULT 'none';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS browser_ip TEXT DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS attack_cluster_id TEXT DEFAULT NULL;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS bayesian_rto_prob NUMERIC DEFAULT 0.25;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS courier_expected_profit NUMERIC DEFAULT 0;

-- 3. Repeat RTO & Buyer Risk Memory
CREATE TABLE IF NOT EXISTS customer_risk_history (
  phone TEXT PRIMARY KEY,
  total_orders INT DEFAULT 1,
  rto_count INT DEFAULT 0,
  cancel_count INT DEFAULT 0,
  delivered_count INT DEFAULT 0,
  last_brand_slug TEXT,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- 4. Self-Learning Bayesian Priors (Auto-Calibrates Pincode, SKU & Ad Creative RTO Probabilities)
CREATE TABLE IF NOT EXISTS bayesian_priors (
  prior_key TEXT PRIMARY KEY, -- Format: brand_slug::entity_type::entity_key
  brand_slug TEXT NOT NULL,
  entity_type TEXT CHECK (entity_type IN ('pincode', 'sku', 'ad_content')) NOT NULL,
  entity_value TEXT NOT NULL,
  total_orders INT DEFAULT 0,
  rto_orders INT DEFAULT 0,
  delivered_orders INT DEFAULT 0,
  smoothed_rto_prob NUMERIC DEFAULT 0.25,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- 5. Courier Zone Reliability & Fake-NDR Tracker (Powers Courier Arbitrage + Anti-Fake-NDR)
CREATE TABLE IF NOT EXISTS courier_zone_stats (
  zone_key TEXT PRIMARY KEY, -- Format: brand_slug::courier_code::pincode_prefix
  brand_slug TEXT NOT NULL,
  courier_code TEXT NOT NULL,
  pincode_prefix TEXT NOT NULL,
  total_shipments INT DEFAULT 10,
  delivered_count INT DEFAULT 8,
  fake_ndr_count INT DEFAULT 0,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- 6. AI War-Room Command & Plan Audit Trail
CREATE TABLE IF NOT EXISTS agent_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_slug TEXT NOT NULL,
  command_text TEXT NOT NULL,
  parsed_intent JSONB NOT NULL,
  selected_plan TEXT,
  projected_savings NUMERIC DEFAULT 0,
  latency_ms INT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 7. Closed-Loop Self-Healing & Fake-NDR Proof Logs
CREATE TABLE IF NOT EXISTS healing_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_slug TEXT NOT NULL DEFAULT 'demo-brand',
  order_uid TEXT REFERENCES orders(uid) ON DELETE CASCADE,
  order_id TEXT NOT NULL,
  category TEXT DEFAULT 'PRE_DISPATCH', -- PRE_DISPATCH | POST_DISPATCH_NDR | FAKE_NDR_PROOF | CLUSTER_QUARANTINE
  trigger_reason TEXT NOT NULL,
  auto_action TEXT NOT NULL,
  saved_amount NUMERIC DEFAULT 0,
  resolved_at TIMESTAMPTZ DEFAULT NOW()
);

-- 8. Webhook Idempotency Lock
CREATE TABLE IF NOT EXISTS webhook_idempotency (
  event_key TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 9. User Accounts & Profiles
CREATE TABLE IF NOT EXISTS user_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  brand_name TEXT NOT NULL DEFAULT 'UrbanThread',
  brand_slug TEXT NOT NULL DEFAULT 'urbanthread',
  role TEXT NOT NULL DEFAULT 'Founder',
  phone TEXT DEFAULT '',
  default_aov INT DEFAULT 2199,
  sector TEXT DEFAULT 'fashion',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_orders_brand_created ON orders(brand_slug, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_phone_recent ON orders(phone, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_ip_recent ON orders(browser_ip, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_utm_content ON orders(brand_slug, utm_content);
CREATE INDEX IF NOT EXISTS idx_bayesian_brand ON bayesian_priors(brand_slug, entity_type);
CREATE INDEX IF NOT EXISTS idx_healing_brand_resolved ON healing_events(brand_slug, resolved_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_profiles_email ON user_profiles(email);

-- Seed default demo client
INSERT INTO clients (brand_slug, brand_name)
VALUES ('urbanthread', 'UrbanThread India')
ON CONFLICT (brand_slug) DO NOTHING;

-- Idempotent Realtime Sync
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND tablename = 'orders'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE orders;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND tablename = 'healing_events'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE healing_events;
  END IF;
END $$;
