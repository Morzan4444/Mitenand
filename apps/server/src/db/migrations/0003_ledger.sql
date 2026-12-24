-- Expenses, payments and write-offs. `payer_id` is the person whose balance rises with an expense
-- or payment; in a write-off it is the person whose debt or credit is written off.
create table entries (
  -- Chosen by the client, so that a repeated request does not book twice. Unique per household
  -- only: otherwise a clash would reveal that an entry exists in another household.
  id uuid not null,
  household_id uuid not null references households on delete cascade,
  -- Order of creation, also for entries created at the same moment.
  seq bigint not null generated always as identity,
  version integer not null default 1,
  kind text not null check (kind in ('expense', 'payment', 'writeOff')),
  date date not null,
  description text not null,
  -- Highest amount: MAX_AMOUNT in packages/money.
  amount integer not null check (amount between 1 and 100000000),
  payer_id uuid not null,
  to_id uuid,
  direction text check (direction in ('debt', 'credit')),
  split jsonb,
  -- Null: created by the system.
  created_by uuid,
  created_at timestamptz not null,
  deleted_at timestamptz,
  recurring_id uuid,
  recurring_due_on date,
  primary key (household_id, id),
  unique (recurring_id, recurring_due_on),
  foreign key (household_id, payer_id) references memberships (household_id, id),
  foreign key (household_id, to_id) references memberships (household_id, id),
  foreign key (household_id, created_by) references memberships (household_id, id),
  check ((kind = 'payment') = (to_id is not null)),
  check ((kind = 'payment') = (split is null)),
  check ((kind = 'writeOff') = (direction is not null)),
  check (to_id <> payer_id),
  check ((recurring_id is null) = (recurring_due_on is null)),
  check (recurring_id is null or kind = 'expense')
);
create index on entries (household_id, date, seq);
alter table entries enable row level security;
alter table entries force row level security;
create policy household on entries
  using (household_id = nullif(current_setting('app.household_id', true), '')::uuid);
-- Entries are only marked as deleted.
grant select, insert, update on entries to wgapp_app;

-- The direct reference to the household matters: if rows only went with their entry, deleting a
-- household would fail, because its memberships go first and would still be referred to.
create table entry_shares (
  household_id uuid not null references households on delete cascade,
  entry_id uuid not null,
  member_id uuid not null,
  amount integer not null check (amount >= 0),
  primary key (household_id, entry_id, member_id),
  foreign key (household_id, entry_id) references entries (household_id, id) on delete cascade,
  foreign key (household_id, member_id) references memberships (household_id, id)
);
alter table entry_shares enable row level security;
alter table entry_shares force row level security;
create policy household on entry_shares
  using (household_id = nullif(current_setting('app.household_id', true), '')::uuid);
grant select, insert, update, delete on entry_shares to wgapp_app;

create table entry_history (
  id bigint primary key generated always as identity,
  household_id uuid not null references households on delete cascade,
  entry_id uuid not null,
  -- Null: changed by the system.
  actor_id uuid,
  at timestamptz not null,
  before jsonb not null,
  -- Null: the entry was deleted.
  after jsonb,
  foreign key (household_id, entry_id) references entries (household_id, id) on delete cascade,
  foreign key (household_id, actor_id) references memberships (household_id, id)
);
create index on entry_history (household_id, entry_id, id);
alter table entry_history enable row level security;
alter table entry_history force row level security;
create policy household on entry_history
  using (household_id = nullif(current_setting('app.household_id', true), '')::uuid);
-- Nobody rewrites history.
grant select, insert on entry_history to wgapp_app;

-- Balances add up to 0 only if the shares of every entry add up to its amount. Checked at the end
-- of the transaction, because an entry and its shares are written one after the other. Runs with
-- the rights of the owner, so that row-level security cannot hide the rows to be checked.
create function check_entry_shares() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  checked_entry uuid;
begin
  if tg_table_name = 'entries' then
    checked_entry := new.id;
  else
    checked_entry := coalesce(new.entry_id, old.entry_id);
  end if;
  perform from entries e
    where e.household_id = coalesce(new.household_id, old.household_id) and e.id = checked_entry
      and case e.kind when 'payment' then 0 else e.amount end <>
        (select coalesce(sum(s.amount), 0) from entry_shares s
         where s.household_id = e.household_id and s.entry_id = e.id);
  if found then
    raise exception 'the shares of entry % do not add up to its amount', checked_entry
      using errcode = 'check_violation';
  end if;
  return null;
end
$$;
create constraint trigger shares_match_amount after insert or update on entries
  deferrable initially deferred for each row execute function check_entry_shares();
create constraint trigger shares_match_amount after insert or update or delete on entry_shares
  deferrable initially deferred for each row execute function check_entry_shares();
