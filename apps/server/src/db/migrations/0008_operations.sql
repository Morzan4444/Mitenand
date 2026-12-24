-- Entries keep referring to the memberships of a deleted account, so its row stays without anything
-- that says who it was.
alter table users
  alter column email drop not null,
  alter column password_hash drop not null,
  add column deleted_at timestamptz,
  add check (num_nonnulls(email, password_hash) = case when deleted_at is null then 2 else 0 end);
-- Nobody may bring the membership of a deleted account back.
grant select (deleted_at) on users to wgapp_app;

-- Warnings before an inactive household is deleted, since its last activity.
create table inactivity_warnings (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households on delete cascade,
  -- 3 is the last one before the deletion.
  stage integer not null check (stage between 1 and 3),
  queued_at timestamptz not null,
  -- When the first of its mails really went out.
  delivered_at timestamptz,
  unique (household_id, stage)
);
alter table inactivity_warnings enable row level security;
alter table inactivity_warnings force row level security;
create policy household on inactivity_warnings
  using (household_id = nullif(current_setting('app.household_id', true), '')::uuid);

alter table email_outbox
  add column inactivity_warning_id uuid references inactivity_warnings on delete set null;
create index on email_outbox (inactivity_warning_id) where inactivity_warning_id is not null;

-- Which limits the operators were warned about on which day (UTC).
create table operator_warnings (
  limit_name text not null,
  day date not null,
  primary key (limit_name, day)
);
