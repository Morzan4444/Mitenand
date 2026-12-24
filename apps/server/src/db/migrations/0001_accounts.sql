create table users (
  id uuid primary key default gen_random_uuid(),
  -- Stored trimmed and in lower case, so that "unique" compares case-insensitively.
  email text not null unique check (email = lower(email)),
  name text not null,
  password_hash text not null,
  email_verified_at timestamptz,
  created_at timestamptz not null default now()
);

-- Tokens are stored as SHA-256 only.
create table sessions (
  token_hash text primary key,
  user_id uuid not null references users on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index on sessions (user_id);
create index on sessions (expires_at);

create table email_tokens (
  token_hash text primary key,
  user_id uuid not null references users on delete cascade,
  purpose text not null check (purpose in ('verify', 'reset')),
  expires_at timestamptz not null,
  -- What the person entered in the registration that this link confirms.
  name text,
  password_hash text,
  check (purpose <> 'verify' or (name is not null and password_hash is not null))
);
create index on email_tokens (user_id);
create index on email_tokens (expires_at);

-- Recent attempts per key, for example "login:ip:203.0.113.7".
create table throttles (
  key text primary key,
  attempts timestamptz[] not null,
  expires_at timestamptz not null
);
create index on throttles (expires_at);

create table email_outbox (
  id bigint generated always as identity primary key,
  "to" text not null,
  subject text not null,
  -- Contains links with tokens, therefore removed once the mail is sent or given up.
  text text,
  priority text not null check (priority in ('account', 'notice')),
  created_at timestamptz not null default now(),
  attempts int not null default 0,
  -- Reserved by a running sender until then.
  locked_until timestamptz,
  next_attempt_at timestamptz,
  last_error text,
  sent_at timestamptz
);
create index on email_outbox (priority, id) where sent_at is null;
create index on email_outbox (sent_at);
