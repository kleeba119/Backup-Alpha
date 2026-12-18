-- D1 schema for the Cloudflare version of the panel. Safe to run more than once.
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  pw_salt TEXT NOT NULL,
  pw_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',          -- admin | agent | user
  parent_id INTEGER,                          -- agent id for team users
  balance REAL NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_users_parent ON users(parent_id);

CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT);          -- big internal state (seen Lamix message ids)

CREATE TABLE IF NOT EXISTS ranges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  country TEXT NOT NULL DEFAULT '',
  operator TEXT NOT NULL DEFAULT '',
  price REAL NOT NULL DEFAULT 0,              -- base payout per OTP
  lamix_id TEXT,
  requested_at INTEGER,
  pool_avail INTEGER NOT NULL DEFAULT 0       -- free numbers in the master pool (kept up to date, never counted per request)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ranges_lid ON ranges(lamix_id);

CREATE TABLE IF NOT EXISTS numbers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  range_id INTEGER NOT NULL,
  phone TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'available',   -- available | allocated
  allocated_to INTEGER,
  agent_id INTEGER,                           -- set while the number belongs to an agent's stock / team
  lamix_ref TEXT,
  sms_count INTEGER NOT NULL DEFAULT 0,
  last_sms_at INTEGER,
  seen_at INTEGER                             -- last time a full Lamix sync listed this number
);
CREATE INDEX IF NOT EXISTS idx_numbers_pool ON numbers(range_id, status, agent_id);
CREATE INDEX IF NOT EXISTS idx_numbers_owner ON numbers(allocated_to, range_id);

CREATE TABLE IF NOT EXISTS user_rates (user_id INTEGER NOT NULL, range_id INTEGER NOT NULL, price REAL NOT NULL, PRIMARY KEY (user_id, range_id));  -- range_id 0 = every range

CREATE TABLE IF NOT EXISTS sms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ext TEXT UNIQUE,
  number_id INTEGER, user_id INTEGER NOT NULL, agent_id INTEGER NOT NULL DEFAULT 0, range_id INTEGER,
  phone TEXT NOT NULL, cli TEXT NOT NULL DEFAULT '-', content TEXT NOT NULL,
  ts INTEGER NOT NULL,                         -- REAL receive time (unix seconds) - never shifted
  day TEXT NOT NULL,                           -- panel day (05:00 -> 05:00) the OTP belongs to
  rate REAL NOT NULL DEFAULT 0, margin REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_sms_user ON sms(user_id, id);
CREATE INDEX IF NOT EXISTS idx_sms_agent ON sms(agent_id, id);
CREATE INDEX IF NOT EXISTS idx_sms_userday ON sms(user_id, day);
CREATE INDEX IF NOT EXISTS idx_sms_day ON sms(day, id);
CREATE INDEX IF NOT EXISTS idx_sms_phone ON sms(phone);
CREATE INDEX IF NOT EXISTS idx_sms_cli ON sms(cli);

-- per panel-day counters: the 5-second poll reads ONE row here instead of counting thousands of OTPs
CREATE TABLE IF NOT EXISTS daily (day TEXT NOT NULL, user_id INTEGER NOT NULL, cnt INTEGER NOT NULL DEFAULT 0, earn REAL NOT NULL DEFAULT 0, margin REAL NOT NULL DEFAULT 0, PRIMARY KEY (day, user_id));

-- CLI Lookup: which ranges receive SMS from which sender (CLI), fed by every message of the Lamix feed
CREATE TABLE IF NOT EXISTS lamix_cli (
  cli TEXT NOT NULL, range_name TEXT NOT NULL, day TEXT NOT NULL,
  cnt INTEGER NOT NULL DEFAULT 0, last_at INTEGER NOT NULL, last_msg TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (cli, range_name, day)
);
CREATE INDEX IF NOT EXISTS idx_cli_day ON lamix_cli(day);

CREATE TABLE IF NOT EXISTS payout_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  agent_id INTEGER NOT NULL DEFAULT 0,
  day TEXT NOT NULL,
  range_id INTEGER,
  range_name TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',
  price REAL NOT NULL DEFAULT 0,
  qty INTEGER NOT NULL DEFAULT 0,
  earn REAL NOT NULL DEFAULT 0,
  margin REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_ph_userday ON payout_history(user_id, day);
CREATE INDEX IF NOT EXISTS idx_ph_day ON payout_history(day);
