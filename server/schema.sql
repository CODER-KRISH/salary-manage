-- Salary Manager schema. Safe to run repeatedly (applied on server start).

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

-- Used for password reset. Optional for accounts created before it existed; NULL when not set.
ALTER TABLE users ADD COLUMN IF NOT EXISTS email VARCHAR(254);
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_idx ON users (lower(email));

-- Usernames are unique regardless of case ("Krish" and "krish" clash).
CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower_idx ON users (lower(username));

-- One salary plan per user per salary amount.
CREATE TABLE IF NOT EXISTS plans (
  id         SERIAL PRIMARY KEY,
  user_id    INTEGER     NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name       VARCHAR(100) NOT NULL DEFAULT '',
  salary     INTEGER     NOT NULL CHECK (salary > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, salary)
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

-- One-time links sent by email. Only a SHA-256 hash of the token is stored.
CREATE TABLE IF NOT EXISTS email_tokens (
  id         SERIAL PRIMARY KEY,
  user_id    INTEGER      NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  purpose    VARCHAR(10)  NOT NULL CHECK (purpose IN ('reset', 'verify')),
  token_hash CHAR(64)     NOT NULL UNIQUE,
  email      VARCHAR(254) NOT NULL,  -- address the link was sent to
  expires_at TIMESTAMPTZ  NOT NULL,
  used_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS email_tokens_user_idx ON email_tokens (user_id, purpose);
