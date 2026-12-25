-- Whoever moved out only comes back with an invitation made after that, see acceptInvite.
alter table invites add column created_at timestamptz not null default now();
update invites set created_at = expires_at - interval '7 days';

-- Whether an admin entered the exit of somebody else, and when an exit was entered or its date last
-- changed. No reference to users: checking it would lock a person after the household, while
-- everything else locks them the other way round.
alter table memberships
  add column exit_set_by_admin boolean not null default false,
  add column exit_set_at timestamptz;

-- ENTRY_LIMIT: the household has as many entries as the server allows.
alter table recurring_expenses drop constraint recurring_expenses_paused_reason_check;
alter table recurring_expenses add constraint recurring_expenses_paused_reason_check
  check (paused_reason in ('PAYER_LEFT', 'SPLIT_INVALID', 'ENTRY_LIMIT'));
