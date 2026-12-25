-- Whoever moved out only comes back with an invitation made after that, see acceptInvite.
alter table invites add column created_at timestamptz not null default now();
update invites set created_at = expires_at - interval '7 days';

-- Who entered the exit. Null: nobody did, or it is from before this column and counts as the
-- person's own.
alter table memberships add column exit_set_by uuid references users;

-- ENTRY_LIMIT: the household has as many entries as the server allows.
alter table recurring_expenses drop constraint recurring_expenses_paused_reason_check;
alter table recurring_expenses add constraint recurring_expenses_paused_reason_check
  check (paused_reason in ('PAYER_LEFT', 'SPLIT_INVALID', 'ENTRY_LIMIT'));
