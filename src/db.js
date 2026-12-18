// Database (PostgreSQL). Kila kitu cha mpangaji kina tenant_id: mpangaji mmoja haoni data za mwingine.
const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL || 'postgres://billing:billing@localhost:5432/billing',
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
  max: Number(process.env.DB_POOL || 10),
});

const schema = `
-- Wapangaji: biashara zinazokodisha mfumo (wamiliki wa hotspot)
CREATE TABLE IF NOT EXISTS tenants (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  region TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','suspended')),
  commission_pct NUMERIC(5,2) NOT NULL DEFAULT 10 CHECK (commission_pct >= 0 AND commission_pct <= 100),
  support_phone TEXT,
  portal_title TEXT,
  portal_color TEXT,
  pay_provider TEXT NOT NULL DEFAULT 'none',
  pay_config TEXT NOT NULL DEFAULT '',
  callback_key TEXT NOT NULL,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_at TIMESTAMPTZ
);

-- Watumiaji: admin wa Myunani (tenant_id NULL), mmiliki (owner) na wauzaji (staff) wa mpangaji
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  tenant_id INTEGER REFERENCES tenants(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('admin','owner','staff')),
  name TEXT NOT NULL,
  email TEXT,
  phone TEXT UNIQUE,
  password_hash TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  last_login TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((role = 'admin') = (tenant_id IS NULL))
);

-- Vifaa (routers/controllers). code = NAS-Identifier na sehemu ya URL ya portal; secret = RADIUS secret yake peke yake
CREATE TABLE IF NOT EXISTS devices (
  id SERIAL PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  vendor TEXT NOT NULL CHECK (vendor IN ('mikrotik','omada','ruijie')),
  name TEXT NOT NULL,
  location TEXT,
  code TEXT NOT NULL UNIQUE,
  secret TEXT NOT NULL,
  setup_token TEXT NOT NULL UNIQUE,
  options JSONB NOT NULL DEFAULT '{}',
  radius_seen_at TIMESTAMPTZ,
  portal_seen_at TIMESTAMPTZ,
  last_ip TEXT,
  last_portal_query JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS devices_tenant ON devices (tenant_id);
CREATE INDEX IF NOT EXISTS devices_ip ON devices (last_ip);

CREATE TABLE IF NOT EXISTS packages (
  id SERIAL PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  price INTEGER NOT NULL CHECK (price > 0),
  minutes INTEGER NOT NULL CHECK (minutes > 0),
  data_mb INTEGER CHECK (data_mb > 0),
  rate_up TEXT,
  rate_down TEXT,
  devices_max INTEGER NOT NULL DEFAULT 1 CHECK (devices_max BETWEEN 1 AND 10),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS packages_tenant ON packages (tenant_id);

-- Vocha: muda unaanza mara ya kwanza inapotumika (RADIUS Accept). price = bei ya kifurushi siku ilipotengenezwa
CREATE TABLE IF NOT EXISTS vouchers (
  id BIGSERIAL PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  package_id INTEGER NOT NULL REFERENCES packages(id),
  price INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'unused' CHECK (status IN ('unused','active','expired','void')),
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','payment')),
  batch TEXT,
  macs TEXT[] NOT NULL DEFAULT '{}',
  device_id INTEGER REFERENCES devices(id) ON DELETE SET NULL,
  bytes_used BIGINT NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  activated_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  UNIQUE (tenant_id, code)
);
CREATE INDEX IF NOT EXISTS vouchers_activated ON vouchers (tenant_id, activated_at);
CREATE INDEX IF NOT EXISTS vouchers_status ON vouchers (tenant_id, status);

-- Malipo ya simu (yanaingia kwenye akaunti ya mpangaji mwenyewe)
CREATE TABLE IF NOT EXISTS payments (
  id BIGSERIAL PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  reference TEXT NOT NULL UNIQUE,
  phone TEXT NOT NULL,
  amount INTEGER NOT NULL,
  package_id INTEGER NOT NULL REFERENCES packages(id),
  device_id INTEGER REFERENCES devices(id) ON DELETE SET NULL,
  provider TEXT NOT NULL,
  provider_ref TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','failed')),
  error TEXT,
  voucher_id BIGINT REFERENCES vouchers(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS payments_tenant ON payments (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS payments_pending ON payments (created_at) WHERE status = 'pending';

-- Vikao vya RADIUS (accounting): nani yuko hewani, data aliyotumia
CREATE TABLE IF NOT EXISTS sessions (
  id BIGSERIAL PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  device_id INTEGER REFERENCES devices(id) ON DELETE SET NULL,
  voucher_id BIGINT REFERENCES vouchers(id) ON DELETE SET NULL,
  acct_id TEXT NOT NULL,
  username TEXT,
  mac TEXT,
  ip TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  stopped_at TIMESTAMPTZ,
  bytes_in BIGINT NOT NULL DEFAULT 0,
  bytes_out BIGINT NOT NULL DEFAULT 0,
  UNIQUE (device_id, acct_id)
);
CREATE INDEX IF NOT EXISTS sessions_open ON sessions (tenant_id) WHERE stopped_at IS NULL;

-- Ankara za kamisheni (kila mwezi): asilimia ya thamani ya vocha zilizoanza kutumika mwezi huo
CREATE TABLE IF NOT EXISTS invoices (
  id SERIAL PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  month DATE NOT NULL,
  sales INTEGER NOT NULL,
  vouchers INTEGER NOT NULL,
  pct NUMERIC(5,2) NOT NULL,
  amount INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'due' CHECK (status IN ('due','paid','waived')),
  paid_note TEXT,
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, month)
);

CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- Mabadiliko ya baadaye (yanaendeshwa kila mara; hayaharibu data iliyopo)
-- 1) Kuingia kwa barua pepe
ALTER TABLE users ADD COLUMN IF NOT EXISTS email TEXT;
ALTER TABLE users ALTER COLUMN phone DROP NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS users_email_key ON users (email);
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS email TEXT;
-- 2) Aina ya ada kwa kila mpangaji: asilimia ya mauzo au kiasi maalum kila mwezi
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS billing_mode TEXT NOT NULL DEFAULT 'percent';
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS fixed_fee INTEGER NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'percent';
-- Ujumbe kutoka kwa wateja kwenye portal (shida ya kuunganisha): mmiliki/muuzaji anaona na kumpigia mteja
CREATE TABLE IF NOT EXISTS portal_messages (
  id BIGSERIAL PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  device_id INTEGER REFERENCES devices(id) ON DELETE SET NULL,
  phone TEXT NOT NULL,
  voucher TEXT,
  body TEXT NOT NULL,
  mac TEXT,
  error TEXT,
  diagnosis TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','done')),
  done_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  done_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS portal_messages_tenant ON portal_messages (tenant_id, status, created_at DESC);
-- malipo yaliyothibitishwa/kukataliwa kwa mkono na mmiliki (pesa imeonekana kwenye taarifa yake ila jibu la mtoa huduma halikufika)
ALTER TABLE payments ADD COLUMN IF NOT EXISTS manual_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS manual_note TEXT;
-- Maeneo / roaming groups: vifaa vya eneo moja; kifurushi kinaweza kufungwa kwa eneo (NULL = maeneo yote)
CREATE TABLE IF NOT EXISTS roaming_groups (
  id SERIAL PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);
ALTER TABLE devices ADD COLUMN IF NOT EXISTS group_id INTEGER REFERENCES roaming_groups(id) ON DELETE SET NULL;
ALTER TABLE packages ADD COLUMN IF NOT EXISTS group_id INTEGER REFERENCES roaming_groups(id) ON DELETE SET NULL;
-- AP zinazogunduliwa zenyewe (Omada/Ruijie): kutoka RADIUS (Called-Station-Id = MAC ya AP : SSID) na vigezo vya portal
CREATE TABLE IF NOT EXISTS access_points (
  id SERIAL PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  mac TEXT NOT NULL,
  name TEXT,
  ssid TEXT,
  ip TEXT,
  first_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (device_id, mac)
);
CREATE INDEX IF NOT EXISTS access_points_tenant ON access_points (tenant_id, last_seen DESC);
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS ap_mac TEXT;
-- kasi ya sasa ya kila kikao (byte kwa sekunde), kutoka tofauti ya Interim-Update mbili; up = upload ya mteja
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS rate_up BIGINT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS rate_down BIGINT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS rate_at TIMESTAMPTZ;
DO $$ BEGIN
  ALTER TABLE tenants ADD CONSTRAINT tenants_billing_mode CHECK (billing_mode IN ('percent','fixed') AND fixed_fee >= 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
-- 3) Msaidizi wa AI: mazungumzo (historia inaongezwa tu, haibadilishwi) na vitendo vinavyosubiri "Thibitisha"
CREATE TABLE IF NOT EXISTS ai_threads (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id INTEGER REFERENCES tenants(id) ON DELETE CASCADE,
  messages JSONB NOT NULL DEFAULT '[]',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_threads_user ON ai_threads (user_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS ai_actions (
  id SERIAL PRIMARY KEY,
  thread_id INTEGER NOT NULL REFERENCES ai_threads(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id INTEGER REFERENCES tenants(id) ON DELETE CASCADE,
  tool TEXT NOT NULL,
  input JSONB NOT NULL,
  summary TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done','failed','cancelled','expired')),
  result TEXT,
  link TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS ai_actions_thread ON ai_actions (thread_id, id);
-- Muonekano wa portal unaobadilishwa na mmiliki, na nembo yake
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS portal JSONB NOT NULL DEFAULT '{}';
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS portal_logo BYTEA;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS portal_logo_type TEXT;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS portal_logo_at TIMESTAMPTZ;
`;

async function migrate() {
  await pool.query(schema);
}

module.exports = { pool, migrate };
