-- A warning belongs to one person now, because it only counts as long as that person has an account.
-- Nobody knows any more who received the earlier ones, so they are sent again.
delete from email_outbox where inactivity_warning_id is not null and sent_at is null;
delete from inactivity_warnings;
alter table inactivity_warnings
  drop constraint inactivity_warnings_household_id_stage_key,
  add column user_id uuid not null references users on delete cascade,
  add unique (household_id, stage, user_id);
create index on inactivity_warnings (user_id);

-- When a job last ran, for those that have to notice that the server was down.
create table job_runs (
  name text primary key,
  ran_at timestamptz not null
);
