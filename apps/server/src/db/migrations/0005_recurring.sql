-- There is no migration 0004: the number was skipped during development, nothing is missing.

-- Templates from which the job runner books expenses.
create table recurring_expenses (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households on delete cascade,
  description text not null,
  -- Highest amount: MAX_AMOUNT in packages/money.
  amount integer not null check (amount between 1 and 100000000),
  payer_id uuid not null,
  -- Like the split of an entry; "memberIds": "all" stands for whoever lives there on the due date.
  split jsonb not null,
  rhythm jsonb not null,
  start_on date not null,
  -- Inclusive.
  end_on date,
  -- The schedule counts only after this day. Everything up to it is booked, skipped or in missed_on.
  last_booked_on date,
  -- Dates that were due but not booked before the schedule changed; the new one could not tell them.
  missed_on date[] not null default '{}',
  paused_reason text check (paused_reason in ('PAYER_LEFT', 'SPLIT_INVALID')),
  created_by uuid not null,
  unique (household_id, id),
  foreign key (household_id, payer_id) references memberships (household_id, id),
  foreign key (household_id, created_by) references memberships (household_id, id),
  check (end_on >= start_on)
);
alter table recurring_expenses enable row level security;
alter table recurring_expenses force row level security;
create policy household on recurring_expenses
  using (household_id = nullif(current_setting('app.household_id', true), '')::uuid);
grant select, insert, update, delete on recurring_expenses to wgapp_app;

-- No "on delete set null": it could not clear recurring_due_on, which must be empty as well then.
-- Whoever deletes a template detaches its entries first.
alter table entries add foreign key (household_id, recurring_id) references recurring_expenses (household_id, id);
