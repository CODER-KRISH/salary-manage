-- Income Manager schema. Safe to run repeatedly (applied on server start).

CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  username      VARCHAR(30)  NOT NULL,
  password_hash TEXT         NOT NULL,
  created_at    TIMESTAMPTZ  NOT NULL DEFAULT now()
);

-- Login lockout: after too many wrong passwords the account is locked until locked_until.
ALTER TABLE users ADD COLUMN IF NOT EXISTS failed_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;

-- Asked at registration; accounts created before this stay empty and fall back to the username.
ALTER TABLE users ADD COLUMN IF NOT EXISTS first_name VARCHAR(50) NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_name  VARCHAR(50) NOT NULL DEFAULT '';

-- Bumped on password change so login cookies issued before it stop working on other devices.
ALTER TABLE users ADD COLUMN IF NOT EXISTS session_version INTEGER NOT NULL DEFAULT 0;

-- Recovery code for a forgotten password: a hash to check it and an encrypted copy so the
-- owner can view it again (after entering their password). Wrong codes lock recovery for a while.
ALTER TABLE users ADD COLUMN IF NOT EXISTS recovery_hash TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS recovery_enc TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS recovery_failed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS recovery_locked_until TIMESTAMPTZ;
-- HMAC fingerprint of the code, so an account can be found from the code alone
-- ("forgot username"). Filled in automatically for codes created before this column existed.
ALTER TABLE users ADD COLUMN IF NOT EXISTS recovery_lookup CHAR(64);
CREATE UNIQUE INDEX IF NOT EXISTS users_recovery_lookup_idx ON users (recovery_lookup);

-- Wrong codes entered on "forgot username", per IP address (there is no account to lock).
CREATE TABLE IF NOT EXISTS recovery_attempts (
  id         SERIAL PRIMARY KEY,
  ip         VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS recovery_attempts_ip_idx ON recovery_attempts (ip, created_at);

-- Profile photo: a small square image as a data URL (resized in the browser, checked on save).
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar TEXT;

-- Usernames are unique regardless of case ("Krish" and "krish" clash).
CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower_idx ON users (lower(username));

-- Plans: a user may not have two plans with the same salary on the same plan_date (see below).
CREATE TABLE IF NOT EXISTS plans (
  id         SERIAL PRIMARY KEY,
  user_id    INTEGER     NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name       VARCHAR(100) NOT NULL DEFAULT '',
  salary     INTEGER     NOT NULL CHECK (salary > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS plan_items (
  id       SERIAL PRIMARY KEY,
  plan_id  INTEGER      NOT NULL REFERENCES plans (id) ON DELETE CASCADE,
  position INTEGER      NOT NULL,
  purpose  VARCHAR(100) NOT NULL,
  category VARCHAR(20)  NOT NULL
           CHECK (category IN ('fixed', 'investment', 'savings', 'consumption', 'buffer')),
  bank     VARCHAR(100) NOT NULL DEFAULT '',
  amount   INTEGER      NOT NULL CHECK (amount >= 0)
);

CREATE INDEX IF NOT EXISTS plan_items_plan_id_idx ON plan_items (plan_id);

-- Extra money credited with the salary (bonus, reimbursement, ...). The split is checked
-- against salary + other_amount (the gross credit). plan_date is the date the plan is for.
ALTER TABLE plans ADD COLUMN IF NOT EXISTS other_amount INTEGER NOT NULL DEFAULT 0 CHECK (other_amount >= 0);
ALTER TABLE plans ADD COLUMN IF NOT EXISTS plan_date DATE NOT NULL DEFAULT CURRENT_DATE;

-- One-time migration from "one plan per salary" to "one plan per salary per date".
-- Existing plans get their creation date (India time) as plan_date, then the old rule is dropped.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'plans_user_id_salary_key') THEN
    UPDATE plans SET plan_date = (created_at AT TIME ZONE 'Asia/Kolkata')::date;
    ALTER TABLE plans DROP CONSTRAINT plans_user_id_salary_key;
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS plans_user_salary_date_idx ON plans (user_id, salary, plan_date);

-- Bank accounts: a user can have several. Only a name is stored for now (other details such as
-- bank, account number or IFSC are still to be confirmed). Every account starts at ₹0.
CREATE TABLE IF NOT EXISTS bank_accounts (
  id         SERIAL PRIMARY KEY,
  user_id    INTEGER      NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name       VARCHAR(60)  NOT NULL,
  created_at TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bank_accounts_user_id_idx ON bank_accounts (user_id);
CREATE UNIQUE INDEX IF NOT EXISTS bank_accounts_user_name_idx ON bank_accounts (user_id, lower(name));

-- Everything that changes an account's balances, all entered by hand by the user:
--   CR = credit (money in), DR = debit (money out),
--   HOLD = set money aside (it stays in the account but can't be used), RELEASE = make it usable again.
-- Balances are always computed from these rows:
--   on hold   = HOLD - RELEASE
--   available = CR - DR             (everything in the account)
--   clear     = available - on hold (usable right now)
CREATE TABLE IF NOT EXISTS bank_entries (
  id         SERIAL PRIMARY KEY,
  account_id INTEGER     NOT NULL REFERENCES bank_accounts (id) ON DELETE CASCADE,
  kind       VARCHAR(7)  NOT NULL CHECK (kind IN ('CR', 'DR', 'HOLD', 'RELEASE')),
  amount     BIGINT      NOT NULL CHECK (amount > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bank_entries_account_id_idx ON bank_entries (account_id, created_at);

-- Transfers between two of the user's own accounts: a pair of entries, TR_OUT on the account the
-- money leaves and TR_IN on the one it arrives in. counterpart_id is the other account.
--   available = CR + TR_IN - DR - TR_OUT   (CR / DR totals stay the manual entries only)
ALTER TABLE bank_entries ADD COLUMN IF NOT EXISTS counterpart_id INTEGER REFERENCES bank_accounts (id) ON DELETE SET NULL;
ALTER TABLE bank_entries DROP CONSTRAINT IF EXISTS bank_entries_kind_check;
ALTER TABLE bank_entries ADD CONSTRAINT bank_entries_kind_check
  CHECK (kind IN ('CR', 'DR', 'HOLD', 'RELEASE', 'TR_OUT', 'TR_IN', 'OPENING', 'OP_HOLD'));
-- OPENING / OP_HOLD: written by the server when old years are deleted (see carry_forward in app.py).
-- They hold the closing available balance and the amount on hold of the deleted years.

-- The two halves of a transfer point at each other, so deleting one deletes the other.
-- Transfers made before this column existed are paired up once: same accounts (swapped),
-- same amount and the same timestamp (both halves are written in one transaction).
ALTER TABLE bank_entries ADD COLUMN IF NOT EXISTS pair_id INTEGER REFERENCES bank_entries (id) ON DELETE SET NULL;
UPDATE bank_entries t SET pair_id = o.id
  FROM bank_entries o
 WHERE t.pair_id IS NULL AND t.kind IN ('TR_OUT', 'TR_IN') AND o.kind IN ('TR_OUT', 'TR_IN')
   AND o.kind <> t.kind AND o.account_id = t.counterpart_id AND o.counterpart_id = t.account_id
   AND o.amount = t.amount AND o.created_at = t.created_at;

-- Bank amounts carry paise (e.g. 6700.89), stored exactly. Existing whole-rupee amounts keep their value.
DO $$
BEGIN
  IF (SELECT data_type FROM information_schema.columns
       WHERE table_name = 'bank_entries' AND column_name = 'amount') <> 'numeric' THEN
    ALTER TABLE bank_entries ALTER COLUMN amount TYPE NUMERIC(14, 2);
  END IF;
END $$;
